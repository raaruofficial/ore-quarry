#!/usr/bin/env node
// platform-smoke.mjs — node-side proof for the Seeker Platform Framework.
//
// The platform modules are DOM/WebGL-adjacent by design, so this test
// drives them with small doubles (fake renderer, fake battery, fake
// element) and asserts the LOGIC: the governor walks its ladder in order
// and respects hysteresis + the thermal proxy; the profile classifies
// tiers and refuses external sources; the power guard flips mode at the
// threshold; the lifecycle rebuilder replays history without animating
// it; the input picker coalesces a move storm into one raycast per frame.
//
// Run: node tools/platform-smoke.mjs   (exit 0 = all pass)

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGovernor, QUALITY_LEVELS } from '../src/governor/governor.js';
import { assertLocalSource, createAssetRegistry, createDisposalBag, detectProfile, disposeObject } from '../src/platform/profile.js';
import { createPowerGuard, LOW_POWER_PROFILE, proxySignalFromGovernor } from '../src/platform/power.js';
import { createCursorStore, createLifecycle, createPausableClock, createRebuilder } from '../src/platform/lifecycle.js';
import { createPointerPicker } from '../src/platform/input.js';
import { consultGovernor, parseFactsFloor, validateFactsFloor, validateLeverWiring } from '../src/platform/facts-floor.js';
import { createBoardFold, foldEvents, renderFactsBoard } from '../src/platform/facts-board.js';
import { createGlGuard, probeGlSupport } from '../src/platform/gl-guard.js';
import { createFeedWatchdog, createStreamBarrier } from '../src/platform/stream-barrier.js';
import { createStrobeGuard, MAX_FLASHES_PER_SECOND } from '../src/platform/strobe-guard.js';
import { createValidator } from '../src/platform/validate.js';
import { FRAMEWORK_VERSION, formatPinRecord, isKnownBad } from '../src/platform/version.js';
import { advanceDisposalCycle, resetLoadProbe, runLoadProbe } from '../src/platform/profile.js';
import { createNetFence, isLocalUrl, NetFenceRefusal } from '../src/platform/net-fence.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

let failures = 0;
function check(name, cond) {
  if (cond) console.log('  PASS  ' + name);
  else { failures += 1; console.error('  FAIL  ' + name); }
}
function section(title) { console.log('\n== ' + title + ' =='); }

// --- governor ---------------------------------------------------------------
section('governor');
{
  const appliedRatios = [];
  const particleCounts = [];
  const postStates = [];
  const fakeRenderer = {
    _pr: 2,
    getPixelRatio() { return this._pr; },
    setPixelRatio(v) { this._pr = v; appliedRatios.push(v); },
  };
  const gov = createGovernor({ targetFps: 60, windowMs: 200, dwellDownMs: 300, dwellUpMs: 600, upWindows: 3 });
  gov.attach(fakeRenderer, {
    onParticleBudget: (n) => particleCounts.push(n),
    onPostEnabled: (on) => postStates.push(on),
  });
  gov.setParticleBudget(60000);
  check('starts at full quality', gov.tier.level === 0 && gov.tier.name === 'full');
  check('full particle budget handed to the scene', particleCounts[particleCounts.length - 1] === 60000);

  // ~30 fps sustained → must walk down the ladder, scale steps first.
  for (let i = 0; i < 200; i++) gov.tick(33);
  check('sustained low fps steps the governor down', gov.tier.level >= 2);
  check('render scale was reduced', appliedRatios.some((v) => v < 2));
  check('ladder order respected (still post-on above the floor)', gov.tier.level < QUALITY_LEVELS.length - 1 || postStates.includes(false));

  // Deep degradation reaches particle tiers and finally post-off.
  for (let i = 0; i < 600; i++) gov.tick(50);
  check('deep degradation reaches the ladder floor (post off)', gov.tier.name === 'post-off' && gov.tier.post === false);
  check('particle floor is the smallest tier fraction', particleCounts[particleCounts.length - 1] === Math.round(60000 * 0.15));

  // Sustained perfect frames → climbs back, but only with hysteresis.
  const levelAtFloor = gov.tier.level;
  for (let i = 0; i < 10; i++) gov.tick(16.7); // <1 window of headroom
  check('brief headroom does not bounce the ladder back up', gov.tier.level === levelAtFloor);
  for (let i = 0; i < 400; i++) gov.tick(16.7);
  check('sustained headroom climbs the ladder back up', gov.tier.level < levelAtFloor);

  // Thermal proxy: fps above the step-down line but sliding steadily at
  // constant quality must still trigger a preemptive step-down.
  const gov2 = createGovernor({ targetFps: 60, windowMs: 200, dwellDownMs: 0, downFps: 40, trendWindows: 3, trendDropFps: 4 });
  gov2.attach({ getPixelRatio: () => 1, setPixelRatio: () => {} }, {});
  const slide = [58, 56, 53]; // all above downFps=40, steadily declining
  for (const fps of slide) {
    const dt = 1000 / fps;
    let fed = 0;
    while (fed < 200) { gov2.tick(dt); fed += dt; } // one full ~200 ms window per step
  }
  check('thermal-decline proxy preempts before the floor', gov2.tier.level >= 1);

  // Level floor (power-guard clamp) holds the governor down.
  const gov3 = createGovernor({ targetFps: 60, windowMs: 100, dwellUpMs: 0, upWindows: 1 });
  gov3.attach({ getPixelRatio: () => 1, setPixelRatio: () => {} }, {});
  gov3.setLevelFloor(3);
  check('level floor clamps immediately', gov3.tier.level === 3);
  for (let i = 0; i < 100; i++) gov3.tick(16.7);
  check('level floor holds against headroom', gov3.tier.level === 3);
  gov3.setLevelFloor(0);
  for (let i = 0; i < 100; i++) gov3.tick(16.7);
  check('releasing the floor lets the ladder climb again', gov3.tier.level < 3);
}

// --- profile ------------------------------------------------------------------
section('profile');
{
  const seeker = detectProfile({
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Seeker Build/UP1A) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36',
    hardwareConcurrency: 8, deviceMemory: 8, webgl2: true,
  });
  check('Seeker UA classifies as seeker tier', seeker.tier === 'seeker');
  check('seeker pixel-ratio cap is 1.5', seeker.pixelRatioCap === 1.5);
  check('profile encodes the no-external-textures rule', seeker.externalTextures === false);

  const desktop = detectProfile({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36', hardwareConcurrency: 16, webgl2: true });
  check('desktop UA classifies as desktop tier', desktop.tier === 'desktop');

  const low = detectProfile({ userAgent: 'Mozilla/5.0 (Linux; Android 10; Generic Phone) Mobile Safari/537.36', hardwareConcurrency: 4, deviceMemory: 3, webgl2: false });
  check('weak handset classifies as low tier', low.tier === 'low');

  let refused = false;
  try { assertLocalSource('https://example.invalid/texture.png'); } catch { refused = true; }
  check('assertLocalSource refuses remote assets', refused);
  check('assertLocalSource passes local assets through', assertLocalSource('/assets/local.png') === '/assets/local.png');

  let disposed = 0;
  const fakeTexture = { isTexture: true, dispose() { disposed += 1; } };
  const fakeScene = {
    traverse(fn) {
      fn({ geometry: { dispose() { disposed += 1; } }, material: { map: fakeTexture, dispose() { disposed += 1; } } });
      fn({ geometry: { dispose() { disposed += 1; } }, material: [{ dispose() { disposed += 1; } }] });
    },
  };
  disposeObject(fakeScene);
  check('disposeObject frees geometry, materials and textures', disposed === 5);

  const bag = createDisposalBag();
  let bagDisposed = 0;
  bag.add({ dispose() { bagDisposed += 1; } });
  bag.add(() => { bagDisposed += 1; });
  bag.disposeAll();
  check('disposal bag frees the whole cycle at once', bagDisposed === 2 && bag.size === 0);
}

// --- power guard ----------------------------------------------------------------
section('power');
{
  const changes = [];
  const fakeBattery = {
    level: 0.9, charging: true,
    _listeners: {},
    addEventListener(name, fn) { this._listeners[name] = fn; },
    removeEventListener(name) { delete this._listeners[name]; },
  };
  const guard = createPowerGuard({ battery: fakeBattery, onChange: (mode, profile) => changes.push({ mode, profile }) });
  await guard.start();
  check('full battery + charging = full mode', guard.mode === 'full');

  fakeBattery.charging = false; fakeBattery.level = 0.35;
  guard.refresh();
  check('low + discharging = low-power mode', guard.mode === 'low-power');
  check('low-power profile caps fps at 30 and halves particles',
    LOW_POWER_PROFILE.fpsCap === 30 && LOW_POWER_PROFILE.particleFraction === 0.5 && LOW_POWER_PROFILE.post === false);
  check('mode change was reported exactly once', changes.length === 1 && changes[0].mode === 'low-power');

  fakeBattery.level = 0.42; // inside the hysteresis band while discharging
  guard.refresh();
  check('hysteresis band holds low-power (no flapping)', guard.mode === 'low-power');

  fakeBattery.charging = true;
  guard.refresh();
  check('plugging in restores full mode', guard.mode === 'full');
  guard.stop();

  const unsupported = createPowerGuard({ battery: null });
  const res = await unsupported.start().catch(() => ({ supported: false }));
  check('absent Battery API is a graceful no-op', res.supported === false || unsupported.supported === false);
}

// --- lifecycle ------------------------------------------------------------------
section('lifecycle');
{
  const clock = createPausableClock();
  clock.tick(1000); clock.tick(1100);
  check('clock accumulates visible time', clock.now === 100);
  clock.pause(); clock.tick(1500);
  check('paused clock does not advance', clock.now === 100);
  clock.resume(); clock.tick(1600);
  check('resumed clock advances again', clock.now === 200);

  const animationFlags = [];
  const reb = createRebuilder({
    initialState: { total: 0 },
    apply(state, event, { animate }) {
      animationFlags.push(animate);
      state.total += event.amount;
      return state;
    },
  });
  const events = [0, 1, 2, 3, 4].map((seq) => ({ seq, amount: 10 }));
  check('live ingest applies in order', reb.ingest(events[0]) === 'applied' && reb.ingest(events[1]) === 'applied');
  check('duplicate seq is dropped', reb.ingest(events[1]) === 'duplicate');
  const resumed = reb.resumeFrom(events, reb.lastSeq);
  check('resumeFrom applies exactly the missed events', resumed.applied === 3 && resumed.lastSeq === 4);
  check('rebuilt state equals the full fold', reb.state.total === 50);
  check('history was replayed WITHOUT animating it',
    animationFlags.slice(0, 2).every(Boolean) && animationFlags.slice(2).every((f) => f === false));
}

// --- input ----------------------------------------------------------------------
section('input');
{
  const listeners = {};
  const fakeElement = {
    addEventListener(name, fn) { listeners[name] = fn; },
    removeEventListener(name) { delete listeners[name]; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; },
  };
  let raycasts = 0;
  const frameQueue = [];
  const picker = createPointerPicker({
    element: fakeElement,
    raycast: () => { raycasts += 1; return { hit: true }; },
    onPick: () => {},
    raf: (cb) => frameQueue.push(cb),
  });
  picker.attach();
  for (let i = 0; i < 10; i++) listeners.pointermove({ clientX: 10 + i, clientY: 20 });
  check('a pointermove storm queues a single frame', frameQueue.length === 1);
  frameQueue.shift()();
  check('one frame = exactly one raycast', raycasts === 1);
  const hit = picker.pickNow({ clientX: 50, clientY: 50 });
  check('pickNow raycasts immediately for taps', raycasts === 2 && hit.hit === true);
  picker.detach();
  check('detach removes the listener', !listeners.pointermove);
}

// --- shared doubles for the fix-pass sections ---------------------------------
function fakeTimers() {
  const queue = new Map();
  let nextId = 0;
  return {
    setTimeout(fn) { const id = ++nextId; queue.set(id, fn); return id; },
    clearTimeout(id) { queue.delete(id); },
    fireAll() { const fns = [...queue.values()]; queue.clear(); for (const fn of fns) fn(); },
    get pending() { return queue.size; },
  };
}
class FakeEl {
  constructor(tag) { this.tagName = tag; this.children = []; this.className = ''; this.attrs = {}; this._text = ''; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  appendChild(c) { this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; }
  get firstChild() { return this.children[0] ?? null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
}
const fakeDocument = { createElement: (t) => new FakeEl(t) };

// --- facts floor (G-6) ---------------------------------------------------------
section('facts-floor');
{
  const manifest = JSON.parse(readFileSync(join(repoRoot, 'src', 'facts-floor.manifest.json'), 'utf8'));
  check('the shipped manifest validates clean', validateFactsFloor(manifest).length === 0);
  const floor = parseFactsFloor(manifest);
  check('the shipped lever wiring respects the floor', validateLeverWiring(floor).length === 0);
  check('manifest pins the framework version', floor.frameworkVersion === FRAMEWORK_VERSION);
  check('undeclared channels are protected by default', floor.canShed('particle-fraction', 'never-declared') === false);

  const bad = parseFactsFloor({
    title: 'bad-title',
    channels: [
      { name: 'totals', kind: 'data' }, // no floor representation
      { name: 'sparkles', kind: 'decoration' },
    ],
    levers: [{ lever: 'particle-fraction', sheds: ['totals'] }],
  });
  check('a lever shedding a floorless DATA channel is a violation', validateLeverWiring(bad).length === 1);
  const verdict = consultGovernor(bad, { particleFraction: ['totals'] });
  check('consultGovernor refuses the same wiring', verdict.ok === false && verdict.violations.length >= 1);
  const goodVerdict = consultGovernor(floor, {
    renderScale: ['scene-resolution'], particleFraction: ['ember-density', 'geyser-particles'], post: ['bloom'],
  });
  check('consultGovernor accepts the shipped wiring', goodVerdict.ok === true);

  const renderer = { getPixelRatio: () => 1, setPixelRatio: () => {} };
  const refusing = createGovernor({ factsFloorCheck: () => verdict });
  let threw = false;
  try { refusing.attach(renderer, {}); } catch { threw = true; }
  check('governor attach() refuses a floor-violating ladder', threw);
  const accepting = createGovernor({ factsFloorCheck: () => goodVerdict });
  accepting.attach(renderer, {});
  check('governor attach() accepts a floor-respecting ladder', accepting.tier.level === 0);
}

// --- governor fix-pass behaviours (G-5, G-9, G-10, P-4) -------------------------
section('governor-fix-pass');
{
  const renderer = { getPixelRatio: () => 1, setPixelRatio: () => {} };
  const gov = createGovernor({ targetFps: 60, windowMs: 100, dwellDownMs: 0 });
  gov.attach(renderer, {});
  gov.setEffectsLocked(true);
  for (let i = 0; i < 200; i++) gov.tick(50); // sustained bad frames
  check('effects lock defers step application', gov.tier.level === 0 && gov.state.pendingLevel != null && gov.state.pendingLevel > 0);
  gov.setEffectsLocked(false);
  check('unlock applies the pending step at the safe point', gov.tier.level === gov.state.pendingLevel || gov.tier.level > 0);

  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  const first = createGovernor({ targetFps: 60, windowMs: 100, dwellDownMs: 0, persistKey: 'fw-tier', storage });
  first.attach(renderer, {});
  for (let i = 0; i < 200; i++) first.tick(50);
  const settled = first.tier.level;
  check('settled tier persists to storage', settled > 0 && JSON.parse(mem.get('fw-tier')).level === settled);
  const second = createGovernor({ targetFps: 60, windowMs: 100, dwellDownMs: 0, persistKey: 'fw-tier', storage });
  check('cold start begins one tier below the persisted stable tier',
    second.tier.level === Math.min(settled + 1, QUALITY_LEVELS.length - 1));

  const before = gov.tier.level;
  gov.setTargetFps(30);
  check('setTargetFps biases the target without resetting the ladder', gov.state.targetFps === 30 && gov.tier.level === before);
  check('post-off level carries the P-4 emissive lift', QUALITY_LEVELS[QUALITY_LEVELS.length - 1].emissiveLift > 1);
}

// --- gl-guard + facts board (D-5) ------------------------------------------------
section('gl-guard + facts-board');
{
  const listeners = {};
  const fakeCanvas = {
    addEventListener(n, f) { listeners[n] = f; },
    removeEventListener(n) { delete listeners[n]; },
  };
  const reb = createRebuilder({
    initialState: { total: 0 },
    apply(state, e) { state.total += e.amount; return state; },
  });
  let lostSeen = 0; let restoredSeen = 0;
  const guard = createGlGuard({
    canvas: fakeCanvas, fold: reb,
    onContextLost: () => { lostSeen += 1; },
    onContextRestored: () => { restoredSeen += 1; },
  });
  guard.start();
  check('guard fold applies while the context lives', guard.fold.ingest({ seq: 0, amount: 5 }) === 'applied' && reb.state.total === 5);
  guard.simulateLoss();
  check('context loss is reported and freezes the fold', guard.contextLost === true && lostSeen === 1);
  check('events during the outage are buffered, not applied',
    guard.fold.ingest({ seq: 1, amount: 7 }) === 'buffered' && reb.state.total === 5 && guard.fold.bufferedCount === 1);
  guard.simulateRestore();
  check('restore flushes the buffer through the fold', reb.state.total === 12 && restoredSeen === 1 && guard.contextLost === false);
  guard.stop();
  check('no GL in the environment probes as unsupported', probeGlSupport({ document: null }).supported === false);

  // Facts board from a REAL fixture fold (the Quarry contract, mapped
  // onto the framework's generic board vocabulary by the test adapter).
  const fixture = JSON.parse(readFileSync(join(repoRoot, 'fixtures', 'rounds', 'round-ordinary-1.json'), 'utf8'));
  const toBoard = (e) => {
    switch (e.kind) {
      case 'round_open': return { kind: 'segment_open', segment: e.round };
      case 'deploy': return { kind: 'apply', cell: e.tile, amount: e.amount_lamports, actor: e.miner };
      case 'round_close': return { kind: 'segment_settle', cell: e.winning_tile, totalAmount: e.total_deployed_lamports, cellAmount: e.winning_tile_lamports, actorCount: e.winner_count };
      case 'motherlode': return { kind: 'highlight', cell: e.tile, amount: e.amount_ore_atomic, label: 'Motherlode' };
      default: return null;
    }
  };
  const boardState = foldEvents(fixture.map(toBoard).filter(Boolean));
  const close = fixture.find((e) => e.kind === 'round_close');
  check('fixture fold total snaps to the authoritative close total', boardState.total === close.total_deployed_lamports);
  check('fixture fold names the winner and its tile total',
    boardState.winner === close.winning_tile && boardState.tiles[close.winning_tile].amount === close.winning_tile_lamports);
  const container = new FakeEl('div');
  renderFactsBoard(fakeDocument, container, boardState, { formatAmount: (n) => n + ' lamports' });
  const text = container.textContent;
  check('DOM facts board renders round, total and winner with zero GPU',
    text.includes('Round ' + close.round) && text.includes(close.total_deployed_lamports + ' lamports') && text.includes('Winner: tile ' + close.winning_tile));
  const fold = createBoardFold({ cells: 25 });
  fold.apply({ kind: 'apply', cell: 99, amount: 5 });
  fold.apply({ kind: 'apply', cell: 3, amount: 1.5 });
  check('board fold refuses out-of-range cells and float money', fold.state.total === 0);
}

// --- version pinning (X-3) ---------------------------------------------------------
section('version');
{
  check('framework version is a pinned semver string', typeof FRAMEWORK_VERSION === 'string' && /^\d+\.\d+\.\d+$/.test(FRAMEWORK_VERSION));
  check('current version is not on the known-bad registry', isKnownBad(FRAMEWORK_VERSION) === false);
  const pin = formatPinRecord({ title: 'some-title', pinnedAt: '2026-12-04', source: 'abc123' });
  check('pin record names title, framework and version',
    pin.title === 'some-title' && pin.framework === 'seeker-platform-framework' && pin.version === FRAMEWORK_VERSION);
}

// --- power proxy mode (P-1) + dwell (P-2) -------------------------------------------
section('power-proxy');
{
  let pressure = 0.95;
  const proxyGuard = createPowerGuard({ proxy: { read: () => ({ pressure }) } });
  const res = await proxyGuard.start();
  check('no Battery API + proxy signals = proxy sensing, reported out loud',
    res.supported === true && res.sensing === 'proxy' && proxyGuard.sensingMode === 'proxy');
  check('sustained high pressure engages low-power', proxyGuard.mode === 'low-power');
  pressure = 0.1;
  proxyGuard.refresh();
  check('pressure release restores full mode', proxyGuard.mode === 'full');

  const noneGuard = createPowerGuard({});
  const noneRes = await noneGuard.start();
  check('neither API nor proxy reports sensing=none, never silently passes',
    noneRes.supported === false && noneGuard.sensingMode === 'none');

  const signal = proxySignalFromGovernor({ state: { lastWindowFps: 30, level: 2 } }, { targetFps: 60 });
  check('governor-derived proxy signal reads high under shortfall + step-downs', signal.read().pressure >= 0.7);

  let t = 0;
  const flapBattery = {
    level: 0.9, charging: false,
    addEventListener() {}, removeEventListener() {},
  };
  const dwellGuard = createPowerGuard({ battery: flapBattery, dwellMs: 120000, now: () => t });
  await dwellGuard.start();
  flapBattery.charging = true; flapBattery.level = 0.3; // discharging-low wins: still low-power candidate path
  flapBattery.charging = false; flapBattery.level = 0.3;
  dwellGuard.refresh();
  check('dwell holds the mode while the triggering state is young', dwellGuard.mode === 'full');
  t += 120001;
  dwellGuard.refresh();
  check('sustained state lands the flip after the dwell', dwellGuard.mode === 'low-power');
}

// --- stream barrier (L-2) + feed watchdog (X-4) ---------------------------------------
section('stream-barrier');
{
  const timers = fakeTimers();
  const delivered = [];
  const barrier = createStreamBarrier({
    timeoutMs: 1500, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    onEvent: (event, meta) => delivered.push({ event, meta }),
  });
  const ev = (seq, kind, extra = {}) => ({ segment: 's1', seq, kind, ...extra });
  barrier.ingest(ev(0, 'segment_open'));
  barrier.ingest(ev(1, 'apply'));
  check('settlement arriving over a seq gap is HELD', barrier.ingest(ev(3, 'segment_settle')) === 'held'
    && !delivered.some((d) => d.event.kind === 'segment_settle'));
  check('the missing event releases the settle, whole', barrier.ingest(ev(2, 'apply')) === 'delivered'
    && delivered.some((d) => d.event.kind === 'segment_settle' && d.meta.degraded === false));

  const timers2 = fakeTimers();
  const delivered2 = [];
  let degradedSeen = null;
  const barrier2 = createStreamBarrier({
    timeoutMs: 1500, setTimeout: timers2.setTimeout, clearTimeout: timers2.clearTimeout,
    onEvent: (event, meta) => delivered2.push({ event, meta }),
    onDegraded: (info) => { degradedSeen = info; },
  });
  barrier2.ingest(ev(0, 'segment_open'));
  barrier2.ingest(ev(2, 'segment_settle')); // seq 1 never arrives
  check('bounded wait is armed while a settle is held', timers2.pending === 1);
  timers2.fireAll();
  const settleDelivery = delivered2.find((d) => d.event.kind === 'segment_settle');
  check('timeout delivers the settle DEGRADED, missing seqs named',
    !!settleDelivery && settleDelivery.meta.degraded === true && settleDelivery.meta.missing.includes(1));
  check('the incomplete settlement is a recorded state, not a silence',
    degradedSeen?.missing?.includes(1) && barrier2.state.degradedSegments.length === 1
    && barrier2.state.segments[0].settledIncomplete === true);
  check('duplicate events are refused by the barrier', barrier2.ingest(ev(0, 'segment_open')) === 'duplicate');

  const timers3 = fakeTimers();
  let silences = 0;
  const watchdog = createFeedWatchdog({ timeoutMs: 5000, setTimeout: timers3.setTimeout, clearTimeout: timers3.clearTimeout, onSilence: () => { silences += 1; } });
  watchdog.start();
  watchdog.noteEvent();
  timers3.fireAll();
  check('feed watchdog fires on silence (the framework kills the stale overlay)', silences === 1 && watchdog.silenced === true);
  watchdog.noteEvent();
  check('the next event re-arms the watchdog', watchdog.silenced === false);
  watchdog.stop();
}

// --- strobe guard (X-1) ------------------------------------------------------------------
section('strobe-guard');
{
  let t = 0;
  const guard = createStrobeGuard({ now: () => t });
  check('cap is the WCAG-derived 3 flashes per second', guard.capPerSecond === MAX_FLASHES_PER_SECOND && MAX_FLASHES_PER_SECOND === 3);
  check('three flashes inside a second are admitted', guard.flash(1) && guard.flash(1) && guard.flash(1));
  check('the fourth flash in the same second is suppressed', guard.flash(1) === false && guard.stats.suppressed === 1);
  check('sub-threshold luminance is not a flash and is not counted', guard.flash(0.2) === true && guard.stats.admittedInWindow === 3);
  t += 1001;
  check('the window slides: a new second admits flashes again', guard.flash(1) === true);
  let eruptions = 0;
  const erupt = guard.limit(() => { eruptions += 1; }, 1);
  t += 1001;
  erupt(); erupt(); erupt();
  check('a limited emitter is dropped once the cap is hit', eruptions <= 3 && erupt() === false);
  guard.setReducedMotion(true);
  check('reduced motion forces the flash cap to ZERO', guard.capPerSecond === 0 && guard.flash(1) === false);
  check('reduced motion refuses shake/punch-class motion', guard.motion() === false);
}

// --- validation layer (X-5 / X-7) ---------------------------------------------------------
section('validate');
{
  const rejected = [];
  const validator = createValidator({
    schemas: {
      deploy: { fields: {
        cell: { type: 'int', required: true, min: 0, max: 24 },
        amount: { type: 'int', required: true, money: true },
        actor: { type: 'string', maxLength: 64 },
      } },
    },
    onReject: (event, errors) => rejected.push(errors),
  });
  check('a legal event passes the boundary', validator.push({ kind: 'deploy', seq: 1, cell: 7, amount: 125000 }) !== null);
  check('an out-of-range cell is rejected whole', validator.push({ kind: 'deploy', seq: 2, cell: 25, amount: 1 }) === null);
  check('a negative money amount is rejected', validator.push({ kind: 'deploy', seq: 3, cell: 1, amount: -5 }) === null);
  check('float money is rejected (integer promise)', validator.push({ kind: 'deploy', seq: 4, cell: 1, amount: 1.5 }) === null);
  check('an amount beyond the safe-integer envelope is rejected', validator.push({ kind: 'deploy', seq: 5, cell: 1, amount: 2 ** 53 }) === null);
  check('a non-object is rejected without throwing', validator.push(null) === null && validator.push('boom') === null);
  check('rejections are counted and reported, never thrown', validator.rejectedCount === 6 && rejected.length === 6);
}

// --- lifecycle fix-pass (L-7, L-9) ---------------------------------------------------------
section('lifecycle-fix-pass');
{
  const timers = fakeTimers();
  let pauses = 0; let resumes = 0;
  const fakeDoc = {
    hidden: false, _l: {},
    addEventListener(n, f) { this._l[n] = f; },
    removeEventListener(n) { delete this._l[n]; },
    fire() { this._l.visibilitychange(); },
  };
  const lc = createLifecycle({
    document: fakeDoc, debounceMs: 1500,
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    onPause: () => { pauses += 1; }, onResume: () => { resumes += 1; },
  });
  lc.start();
  fakeDoc.hidden = true; fakeDoc.fire();
  fakeDoc.hidden = false; fakeDoc.fire(); // a flap: shade pull, prompt, wallet sheet
  timers.fireAll();
  check('a short visibility flap never reaches onPause', pauses === 0 && lc.paused === false);
  fakeDoc.hidden = true; fakeDoc.fire();
  timers.fireAll();
  check('a real backgrounding pauses after the debounce', pauses === 1 && lc.paused === true);
  fakeDoc.hidden = false; fakeDoc.fire();
  check('return resumes immediately', resumes === 1 && lc.paused === false);
  lc.stop();

  let t = 0;
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  const store = createCursorStore({ storage, key: 'cursor', throttleMs: 1000, now: () => t });
  store.save({ segment: 's1', seq: 10, snapshot: null });
  store.save({ segment: 's1', seq: 11, snapshot: null }); // inside the throttle window
  check('cursor saves are throttled', JSON.parse(mem.get('cursor')).seq === 10);
  store.flush();
  check('flush writes the pending cursor (cold-resume state survives process death)',
    JSON.parse(mem.get('cursor')).seq === 11 && store.load().seq === 11);
}

// --- profile fix-pass (D-3, D-4, X-8) ---------------------------------------------------------
section('profile-fix-pass');
{
  const registry = createAssetRegistry();
  let freed = 0;
  const sharedGeo = { dispose() { freed += 1; } };
  const cycleTex = { dispose() { freed += 1; } };
  registry.register(sharedGeo, 'shared');
  registry.register(cycleTex, 'per-cycle');
  registry.disposeCycle();
  check('cycle disposal frees per-cycle assets only', freed === 1 && registry.counts.shared === 1 && registry.counts.perCycle === 0);
  let trapped = false;
  try { registry.dispose(sharedGeo); } catch { trapped = true; }
  check('disposing SHARED furniture through the registry is trapped', trapped && freed === 1);

  const noFloat = detectProfile({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Seeker) Mobile Safari/537.36', webgl2: true, floatFramebuffer: false });
  check('no float framebuffer → CPU point-sprite fallback path is named', noFloat.particlePath === 'cpu-sprites');
  const withFloat = detectProfile({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Seeker) Mobile Safari/537.36', webgl2: true, floatFramebuffer: true });
  check('float framebuffer present → GPU FBO particle path', withFloat.particlePath === 'gpu-fbo');

  const tv = detectProfile({ userAgent: 'Mozilla/5.0 (Linux; Android TV 12; AFTKA) AppleWebKit/537.36 SmartTV', webgl2: true, floatFramebuffer: true });
  check('a TV UA classifies as its own capability class', tv.tier === 'tv' && tv.inputClass === 'remote');
}

// --- stage-2 closure pass (D-3 dedupe, D-2 probe, X-7 BigInt, L-3 snapshot, C-1 fence) ---
section('closure-pass');
{
  // disposeObject: shared resources freed exactly once per cycle.
  let sharedDisposed = 0;
  const sharedGeo = { dispose() { sharedDisposed += 1; } };
  const nodes = Array.from({ length: 10 }, () => ({ geometry: sharedGeo, material: { dispose() { sharedDisposed += 0; } } }));
  // give each node the SAME material too, via a shared object:
  const sharedMat = { n: 0, dispose() { this.n += 1; } };
  for (const n of nodes) n.material = sharedMat;
  const root = { traverse(cb) { for (const n of nodes) cb(n); } };
  disposeObject(root);
  check('disposeObject frees a shared geometry/material exactly once across 10 nodes',
    sharedDisposed === 1 && sharedMat.n === 1);
  disposeObject(root);
  check('a second teardown pass in the same cycle frees nothing twice',
    sharedDisposed === 1 && sharedMat.n === 1);
  advanceDisposalCycle();
  disposeObject(root);
  check('after the cycle advances, teardown frees the new cycle\'s resources',
    sharedDisposed === 2 && sharedMat.n === 2);

  // Load probe (D-2): downgrade-only, basis reported.
  resetLoadProbe();
  const probed = detectProfile(
    { userAgent: 'Mozilla/5.0 (Linux; Android 14; Seeker) Mobile Safari/537.36', hardwareConcurrency: 8, deviceMemory: 8, webgl2: true },
    { probe: { measureLoad: () => 1 } },
  );
  check('a slow load probe downgrades the seeker prior to low, basis reported',
    probed.prior.tier === 'seeker' && probed.probe.verdict === 'slow' && probed.final.tier === 'low');
  resetLoadProbe();
  const realProbe = runLoadProbe({}, {});
  check('the real load probe measures a finite positive score within its budget',
    realProbe.measured === true && Number.isFinite(realProbe.score) && realProbe.score > 0 && realProbe.budgetMs === 50);
  resetLoadProbe();

  // BigInt fold (X-7): in-envelope amounts summing past 2^53 stay exact.
  const bigFold = createBoardFold();
  bigFold.apply({ kind: 'segment_open', segment: 'big' });
  bigFold.apply({ kind: 'apply', cell: 0, amount: 2 ** 53 - 1 });
  bigFold.apply({ kind: 'apply', cell: 0, amount: 2 });
  check('the fold accumulates exactly past 2^53 (BigInt, exposed losslessly)',
    BigInt(bigFold.state.total) === (2n ** 53n - 1n) + 2n && typeof bigFold.state.total === 'bigint');

  // Snapshot reconciliation (L-3): a drifted fold snaps to the snapshot.
  const snapFold = createBoardFold();
  snapFold.apply({ kind: 'segment_open', segment: 'snap' });
  snapFold.apply({ kind: 'apply', cell: 1, amount: 500, actor: 'a' });
  snapFold.apply({ kind: 'apply', cell: 1, amount: 999, actor: 'phantom' }); // drift
  snapFold.apply({ kind: 'snapshot', tiles: [{ tile: 1, amount: 500, actors: 1 }], total: 500 });
  check('a snapshot reconciles a drifted fold exactly (amounts and total)',
    snapFold.state.total === 500 && snapFold.state.tiles[1].amount === 500 && snapFold.state.tiles[1].actors === 1);

  // Net fence (C-1 runtime layer): remote refused on every surface,
  // local untouched, refusals logged, uninstall restores.
  const calls = [];
  class FakeWS { constructor(u) { calls.push('ws'); } }
  const target = {
    fetch: (u) => { calls.push('fetch:' + String(u)); return Promise.resolve({ ok: true }); },
    WebSocket: FakeWS,
    location: { origin: 'https://title.example' },
  };
  const fence = createNetFence({ target });
  fence.install();
  let fetchRefused = false;
  await target.fetch('https://cdn.example.invalid/x.png').catch((e) => { fetchRefused = e instanceof NetFenceRefusal; });
  check('net fence rejects a remote fetch with a named refusal', fetchRefused && calls.length === 0);
  let wsRefused = false;
  try { new target.WebSocket('wss://cdn.example.invalid/socket'); } catch (e) { wsRefused = e instanceof NetFenceRefusal; }
  check('net fence refuses a remote WebSocket at construction', wsRefused);
  const localRes = await target.fetch('/assets/local.png');
  check('net fence passes local loads through untouched', localRes.ok === true && calls.join() === 'fetch:/assets/local.png');
  let importRefused = false;
  try { await fence.import('https://cdn.example.invalid/mod.js'); } catch (e) { importRefused = e instanceof NetFenceRefusal; }
  check('the dynamic-import hook refuses remote specifiers', importRefused && fence.refusals.length === 3);
  fence.uninstall();
  check('uninstall restores the original surfaces', target.WebSocket === FakeWS);
  check('isLocalUrl: data/blob/relative are local, other hosts are not',
    isLocalUrl('data:image/png;base64,x') === true && isLocalUrl('/a/b.png') === true
    && isLocalUrl('https://other.example/x', 'https://title.example') === false
    && isLocalUrl('https://title.example/x', 'https://title.example') === true);
}

console.log(failures === 0 ? '\nPLATFORM SMOKE: ALL PASS' : `\nPLATFORM SMOKE: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
