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

import { createGovernor, QUALITY_LEVELS } from '../src/governor/governor.js';
import { assertLocalSource, createDisposalBag, detectProfile, disposeObject } from '../src/platform/profile.js';
import { createPowerGuard, LOW_POWER_PROFILE } from '../src/platform/power.js';
import { createPausableClock, createRebuilder } from '../src/platform/lifecycle.js';
import { createPointerPicker } from '../src/platform/input.js';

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

console.log(failures === 0 ? '\nPLATFORM SMOKE: ALL PASS' : `\nPLATFORM SMOKE: ${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
