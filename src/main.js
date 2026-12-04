// ORE Quarry — main bootstrap, framework-wired.
//
// One visual, three tenants: the Quarry owns the present (live
// fixture loop), HAUNT owns the past (replay transport), NIGHTSHIFT
// owns the decision (ghost layer + the inert shift console docked
// into the HUD). The scene consumes FEED_CONTRACT.md events only,
// through the feed boundary below: watchdog → validator → stream
// barrier → GL guard → rebuilder → board fold + pit.
//
// Platform: the Seeker Platform Framework (src/governor +
// src/platform, pinned in framework-pin.json) is wired at its seven
// attach points — net fence at boot, profile before the renderer,
// governor on the renderer + scene hooks against the facts floor,
// lifecycle + rebuilder on the event stream, power guard on the
// governor, validator → barrier → fold with the watchdog armed,
// strobe guard in front of every eruption-class effect, GL guard
// with the DOM facts board behind it.

import * as THREE from 'three';
import { createPit, tileCenter, TILE_TOP } from './scene/pit.js';
import { createCameraRig } from './scene/camera.js';
import { createParticles } from './particles/particles.js';
import { createPost } from './post/post.js';
import { createPlayer } from './feed/player.js';
import { toBoardEvent, formatSol, formatEvBps, CONTRACT_SCHEMAS } from './feed/adapter.js';
import { createHud } from './ui/hud.js';

import { createNetFence } from './platform/net-fence.js';
import { detectProfile, createAssetRegistry } from './platform/profile.js';
import { parseFactsFloor, consultGovernor } from './platform/facts-floor.js';
import { createGovernor } from './governor/governor.js';
import { createPowerGuard, proxySignalFromGovernor } from './platform/power.js';
import { createLifecycle, createRebuilder, createCursorStore, createPausableClock } from './platform/lifecycle.js';
import { createValidator } from './platform/validate.js';
import { createStreamBarrier, createFeedWatchdog } from './platform/stream-barrier.js';
import { createBoardFold, renderFactsBoard } from './platform/facts-board.js';
import { createGlGuard, probeGlSupport } from './platform/gl-guard.js';
import { createStrobeGuard } from './platform/strobe-guard.js';
import { createPointerPicker } from './platform/input.js';
import { FRAMEWORK_VERSION } from './platform/version.js';
import factsFloorManifest from './facts-floor.manifest.json';

import minersFixture from '../fixtures/miners.json';
import roundOrdinary1 from '../fixtures/rounds/round-ordinary-1.json';
import roundOrdinary2 from '../fixtures/rounds/round-ordinary-2.json';
import roundOrdinary3 from '../fixtures/rounds/round-ordinary-3.json';
import roundCrowded from '../fixtures/rounds/round-crowded.json';
import roundMotherlode from '../fixtures/rounds/round-motherlode.json';

const ROUND_FILES = [
  { name: 'round-ordinary-1', label: 'Ordinary 1 · 700001', events: roundOrdinary1 },
  { name: 'round-ordinary-2', label: 'Ordinary 2 · 700002', events: roundOrdinary2 },
  { name: 'round-ordinary-3', label: 'Ordinary 3 · 700003', events: roundOrdinary3 },
  { name: 'round-crowded', label: 'Crowded · 700004', events: roundCrowded },
  { name: 'round-motherlode', label: 'Motherlode · 700005', events: roundMotherlode },
];

const bootLog = [];
function logBoot(line) {
  bootLog.push(line);
  console.log('[quarry] ' + line);
}

// --- attach point 7: net fence, before any scene code runs ----------------
const fence = createNetFence({
  origin: window.location.origin,
  onRefusal: (r) => console.warn('[quarry] net fence refusal', r),
});
fence.install();
logBoot('net fence installed (origin ' + window.location.origin + ')');
// The bundle has no dynamic import() calls — every module is a
// static import — so there is nothing to route through fence.import
// today; any future dynamic import must go through it (FRAMEWORK.md).

// --- attach point 2 (part 1): facts floor ----------------------------------
const floor = parseFactsFloor(factsFloorManifest);
const LEVER_CHANNELS = {
  renderScale: ['scene-resolution', 'pit-scenery'],
  particleFraction: ['ember-density', 'geyser-particles'],
  post: ['bloom'],
};

// --- attach point 2 (part 2): device profile, before the renderer ----------
const profileProbe = detectProfile(
  {
    navigator: window.navigator,
    userAgent: window.navigator.userAgent,
    hardwareConcurrency: window.navigator.hardwareConcurrency,
    deviceMemory: window.navigator.deviceMemory,
    devicePixelRatio: window.devicePixelRatio,
    document: window.document,
  },
  { probe: true },
);
const profile = profileProbe.final ?? profileProbe;
logBoot(
  'profile prior=' + (profileProbe.prior?.tier ?? profile.tier) +
  ' probe=' + (profileProbe.probe?.verdict ?? 'n/a') +
  ' final=' + profile.tier +
  (profile.probeDowngradedFrom ? ' (downgraded from ' + profile.probeDowngradedFrom + ')' : '') +
  ' · particlePath=' + profile.particlePath +
  ' · pixelRatioCap=' + profile.pixelRatioCap +
  ' · targetFps=' + profile.targetFps,
);

// --- GL support probe: no WebGL → the facts board IS the app ---------------
const glProbe = probeGlSupport();
const boardOnly = !glProbe.supported;
if (boardOnly) logBoot('WebGL unsupported (' + (glProbe.kind ?? 'none') + ') — booting the facts board');

// --- lifecycle (created early: the strobe guard seeds from its calm) --------
let backgrounded = false;
let bgTimer = null;
const lifecycle = createLifecycle({
  debounceMs: 1500,
  onPause: () => pauseApp(),
  onResume: () => resumeApp(),
});
const strobeGuard = createStrobeGuard({ reducedMotion: lifecycle.calm });
if (lifecycle.calm) logBoot('reduced motion: calm start (strobe guard seeded)');

// --- scene -------------------------------------------------------------------
const registry = createAssetRegistry();
const appEl = document.getElementById('app');
let renderer = null, pit = null, particles = null, post = null, cameraRig = null;
let scene = null, camera = null;

if (!boardOnly) {
  renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, profile.pixelRatioCap));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  appEl.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0a08);
  scene.fog = new THREE.FogExp2(0x0b0a08, 0.0105);
  camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 220);
  camera.position.set(10, 13, 18);

  const sun = new THREE.DirectionalLight(0xffe0b3, 1.6);
  sun.position.set(9, 16, 7);
  scene.add(sun);
  scene.add(new THREE.AmbientLight(0x40342a, 1.1));
  const pitGlow = new THREE.PointLight(0xffb84d, 90, 30, 1.9);
  pitGlow.position.set(0, 3.2, 0);
  scene.add(pitGlow);
  scene.userData.pitGlow = pitGlow;

  pit = createPit({ scene, registry });
  cameraRig = createCameraRig({ camera, strobeGuard });
  particles = createParticles({ renderer, scene, profile });
  post = createPost({ renderer, scene, camera });
  logBoot('particles path=' + particles.path + ' capacity=' + particles.capacity);
}

// --- attach point 1: governor -------------------------------------------------
let governor = null;
if (!boardOnly) {
  governor = createGovernor({
    factsFloorCheck: () => {
      const result = consultGovernor(floor, LEVER_CHANNELS);
      if (!result.ok) throw new Error('facts floor refused the governor ladder: ' + result.violations.join('; '));
      return result;
    },
    persistKey: 'ore-quarry.governor',
    storage: window.localStorage,
    basePixelRatio: Math.min(window.devicePixelRatio, profile.pixelRatioCap),
    targetFps: profile.targetFps,
  });
  governor.attach(renderer, {
    onParticleBudget: (count) => particles.setBudget(count),
    onPostEnabled: (enabled, cfg) => {
      post.setEnabled(enabled);
      pit.setEmissiveLift(cfg?.emissiveLift ?? 1);
    },
    onLevelChange: () => renderHud(),
  });
  governor.setParticleBudget(particles.capacity);
  logBoot('governor attached · facts floor consulted · level=' + governor.state.level);
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) governor.noteLongTask(entry.duration);
    }).observe({ entryTypes: ['longtask'] });
  } catch { /* longtask entries are not available everywhere */ }
}

// --- attach point 4: power guard → governor ------------------------------------
let powerGuard = null;
if (!boardOnly) {
  powerGuard = createPowerGuard({
    dwellMs: 120000,
    proxy: proxySignalFromGovernor(governor),
    onChange: (mode) => {
      if (mode === 'low') {
        governor.setLevelFloor(4);
        governor.setTargetFps(30);
      } else {
        governor.setLevelFloor(0);
        governor.setTargetFps(profile.targetFps);
      }
      logBoot('power mode → ' + mode);
      renderHud();
    },
  });
  powerGuard.start();
  // The capability-honesty rule (P-1): the sensing mode is read and
  // logged, never assumed.
  logBoot('power guard sensing=' + powerGuard.sensingMode);
}

// --- attach point 5 + 6: the feed boundary -----------------------------------
// watchdog → validator → stream barrier → GL guard → rebuilder →
// board fold (the facts of record) + pit (the picture of them).
const frameworkFold = createBoardFold();
const minerRecords = new Map(minersFixture.map((m) => [m.id, m]));
let ghostScores = null;
let ghostEnabled = false;
let consoleOpen = false;
let ambient = false;
let feedSilent = false;
let selected = null; // { type:'tile', tile } | { type:'miner', id }
let mode = 'live';
let openMiners = null; // round_open display records, consumed at segment_open
let hudReady = false; // the governor fires onLevelChange during attach, before the HUD exists
let climaxTimer = null;

function facadeApply(boardEvent, { animate = true } = {}) {
  frameworkFold.apply(boardEvent);
  if (boardEvent.kind === 'segment_open') {
    registry.disposeCycle();
    if (governor) governor.setEffectsLocked(false);
  }
  if (boardEvent.kind === 'segment_settle' || boardEvent.kind === 'highlight') {
    // Hold the quality ladder still across the climax window.
    if (governor) {
      governor.setEffectsLocked(true);
      clearTimeout(climaxTimer);
      climaxTimer = setTimeout(() => governor.setEffectsLocked(false), 3000);
    }
  }
  pit?.applyBoard(boardEvent, {
    animate,
    miners: boardEvent.kind === 'segment_open' ? openMiners : null,
  });
  if (boardEvent.kind === 'segment_open') openMiners = null;
}

const rebuilder = createRebuilder({
  initialState: null,
  apply: (state, event, { animate }) => {
    facadeApply(event, { animate });
    return event?.seq ?? state;
  },
});

function routeBoardEvent(boardEvent) {
  // Fixture seqs restart per round; the rebuilder's dedupe cursor
  // is per-segment, reset as each segment opens (title wiring).
  if (boardEvent.kind === 'segment_open') rebuilder.reset(null, -1);
  rebuilder.ingest(boardEvent);
}

const glFacade = { ingest: routeBoardEvent };
let glGuard = null;
if (!boardOnly) {
  glGuard = createGlGuard({
    canvas: renderer.domElement,
    fold: glFacade,
    onContextLost: () => {
      renderFactsBoard(document, hud.glBoardInner, frameworkFold.state);
      hud.showGlBoard(true);
      logBoot('GL context lost — facts board is live, events buffering');
    },
    onContextRestored: () => {
      hud.showGlBoard(false);
      logBoot('GL context restored — buffered events flushed, scene re-derives from state');
    },
  });
  glGuard.start();
}
const feedTarget = glGuard ? glGuard.fold : glFacade;

const barrier = createStreamBarrier({
  settleKinds: ['segment_settle', 'highlight'],
  onEvent: (boardEvent) => feedTarget.ingest(boardEvent),
  onDegraded: (info) => console.warn('[quarry] degraded settlement delivery', info),
});

const validator = createValidator({
  schemas: CONTRACT_SCHEMAS,
  onReject: (event, errors) => console.warn('[quarry] feed event rejected', event?.kind, errors),
});

const watchdog = createFeedWatchdog({
  timeoutMs: 12000,
  onSilence: () => {
    // The framework owns the ghost's death on silence (L-8/X-4):
    // overlays come down, the HUD badges the feed silent.
    ghostScores = null;
    pit?.clearGhost();
    feedSilent = true;
    renderHud();
  },
});
watchdog.start();

const bgQueue = [];
function ingest(contractEvent, { animate = true } = {}) {
  if (!contractEvent) return;
  watchdog.noteEvent();
  if (feedSilent) { feedSilent = false; renderHud(); }
  if (backgrounded) { bgQueue.push(contractEvent); return; }
  if (contractEvent.kind === 'ghost_overlay') {
    ghostScores = contractEvent.tiles;
    if (ghostEnabled) pit?.setGhost(ghostScores);
    return;
  }
  if (!validator.push(contractEvent)) return;
  if (contractEvent.kind === 'round_open' && Array.isArray(contractEvent.miners)) {
    for (const rec of contractEvent.miners) minerRecords.set(rec.id, rec);
    openMiners = contractEvent.miners;
  }
  if (contractEvent.kind === 'round_close' || contractEvent.kind === 'motherlode') {
    // The ghost dies at settlement — event-keyed, first channel.
    ghostScores = null;
    pit?.clearGhost();
  }
  const boardEvent = toBoardEvent(contractEvent);
  if (!boardEvent) return;
  barrier.ingest(boardEvent);
}

function resetPipeline() {
  barrier.flushAll();
  ghostScores = null;
  pit?.clearGhost();
  openMiners = minersFixture;
  routeBoardEvent({ kind: 'segment_open', segment: null, seq: 0 });
  selected = null;
  pit?.setSelectedTile(null);
  pit?.setSelectedMiner(null);
}

const player = createPlayer({ rounds: ROUND_FILES, onEvent: (e) => ingest(e, { animate: true }) });

// --- attach point 6 (effects): the strobe guard fronts the eruptions ---------
if (pit) {
  pit.effects.onEffect = (type, data) => {
    if (type === 'burst') particles.burst(data, data.strength);
    else if (type === 'flash') {
      if (strobeGuard.flash(data.swing)) hud.flash(data.swing);
    } else if (type === 'shake') {
      cameraRig.shake(data.amount); // the rig itself refuses under reduced motion
    } else if (type === 'punch') {
      cameraRig.punchTo(data.tile, data.strength);
      const c = tileCenter(data.tile);
      const v = new THREE.Vector3(c.x, TILE_TOP + 2.5, c.z).project(camera);
      post.setHeat({ x: v.x * 0.5 + 0.5, y: v.y * 0.5 + 0.5 }, data.strength);
    }
  };
}

// --- HUD -----------------------------------------------------------------------
const hud = createHud({
  onMode: (next) => setMode(next),
  onToggleGhost: () => {
    watchdog.noteEvent(); // transport interaction is the replay feed's heartbeat
    ghostEnabled = !ghostEnabled;
    if (ghostEnabled && ghostScores) pit?.setGhost(ghostScores);
    if (!ghostEnabled) pit?.clearGhost();
    renderHud();
  },
  onToggleConsole: () => { consoleOpen = !consoleOpen; renderHud(); },
  onToggleAmbient: () => setAmbient(!ambient),
  onPlayPause: () => { watchdog.noteEvent(); player.playing ? player.pause() : player.play(); renderHud(); },
  onSelectRound: (i) => {
    watchdog.noteEvent();
    resetPipeline();
    const { events, ghost } = player.selectRound(i);
    for (const e of events) ingest(e, { animate: false });
    applyGhostAfterSeek(ghost);
    renderHud();
  },
  onSpeed: (v) => player.setSpeed(v),
  onLoop: (v) => player.setLoopReplay(v),
  onScrub: (frac) => {
    watchdog.noteEvent();
    const round = player.round;
    if (!round) return;
    resetPipeline();
    const { events, ghost } = player.seek(Math.floor(frac * round.spanMs));
    for (const e of events) ingest(e, { animate: false });
    applyGhostAfterSeek(ghost);
    renderHud();
  },
  onPickTile: (tile) => selectTile(tile),
  onSimulate: () => hud.setSimOutput(simulateShift()),
});
hud.setRoundOptions(ROUND_FILES.map((r) => ({ label: r.label })), 0);
hudReady = true;
if (boardOnly) hud.showGlBoard(true);
document.getElementById('label').textContent = bootLog.join('\n');

function applyGhostAfterSeek(ghost) {
  ghostScores = ghost ? ghost.tiles : null;
  if (ghostEnabled && ghostScores) pit?.setGhost(ghostScores);
  else pit?.clearGhost();
}

function setMode(next) {
  if (next === mode) return;
  mode = next;
  resetPipeline();
  if (mode === 'live') {
    player.setMode('live');
    player.play();
  } else {
    player.setMode('replay');
    const { events, ghost } = player.selectRound(player.roundIndex);
    for (const e of events) ingest(e, { animate: false });
    applyGhostAfterSeek(ghost);
    player.play();
  }
  renderHud();
}

function setAmbient(on) {
  ambient = on;
  cameraRig?.setMode(on ? 'ambient' : 'orbit');
  renderHud();
}

// The simulated shift preview: paper math over the ghost model's
// read — the console's prototype mode (§1.5). No signing, no funds.
function simulateShift() {
  if (!ghostScores) return 'No ghost read on the current round yet — the model speaks pre-settlement, while the round is live.';
  const capLamports = 50_000_000; // 0.05 SOL paper cap, per the docked (disabled) input
  const top = Object.entries(ghostScores)
    .map(([tile, bps]) => ({ tile: Number(tile), bps }))
    .sort((a, b) => b.bps - a.bps).slice(0, 3);
  const per = Math.floor(capLamports / top.length);
  let expected = 0;
  for (const t of top) expected += Math.floor((per * t.bps) / 10000);
  const tiles = top.map((t) => 'tile ' + t.tile + ' @ ' + formatEvBps(t.bps)).join(' · ');
  return 'Simulated shift: ' + formatSol(per * top.length) + ' paper stake across ' + tiles +
    '. Model-expected return ' + formatSol(expected) + ' — a fixture-model opinion on fixture data, not a promise, and nothing was signed or sent.';
}

function selectTile(tile) {
  selected = { type: 'tile', tile };
  pit?.setSelectedTile(tile);
  pit?.setSelectedMiner(null);
  renderHud();
}

function selectMiner(id) {
  selected = { type: 'miner', id };
  pit?.setSelectedMiner(id);
  pit?.setSelectedTile(null);
  renderHud();
}

function hudSnapshot() {
  let sel = null;
  if (selected?.type === 'tile') sel = { type: 'tile', tile: selected.tile };
  if (selected?.type === 'miner' && pit) {
    const entry = pit.state.miners.get(selected.id);
    const tiles = [];
    pit.state.tiles.forEach((t, i) => { if (t.miners.has(selected.id)) tiles.push(i); });
    sel = {
      type: 'miner', id: selected.id,
      record: minerRecords.get(selected.id) ?? entry?.record ?? null,
      roundTotal: entry?.roundTotal ?? 0,
      tiles,
    };
  }
  const gs = governor?.state;
  return {
    mode,
    board: frameworkFold.state,
    ghost: ghostScores,
    ghostEnabled,
    consoleOpen,
    ambient,
    selected: sel,
    feedSilent,
    player: {
      playing: player.playing,
      positionMs: Math.min(player.positionMs, player.round?.spanMs ?? 0),
      spanMs: player.round?.spanMs ?? 0,
      roundIndex: player.roundIndex,
    },
    diag: boardOnly
      ? 'fw ' + FRAMEWORK_VERSION + ' · facts board (no WebGL)'
      : 'fw ' + FRAMEWORK_VERSION + ' · ' + profile.tier + ' · ' + particles.path +
        ' · L' + (gs?.level ?? '–') + ' · ' + (gs?.lastWindowFps ? Math.round(gs.lastWindowFps) + ' fps' : '— fps') +
        ' · power ' + (powerGuard?.sensingMode ?? '—'),
  };
}

const cursorStore = createCursorStore({ storage: window.localStorage, key: 'ore-quarry.cursor', throttleMs: 1000 });
let hudTimer = 0;
function renderHud() {
  if (!hudReady) return;
  hud.render(hudSnapshot());
  if (boardOnly || (glGuard && glGuard.contextLost)) {
    renderFactsBoard(document, hud.glBoardInner, frameworkFold.state);
  }
  cursorStore.save({
    mode,
    roundIndex: player.roundIndex,
    positionMs: Math.floor(player.positionMs),
    seq: rebuilder.lastSeq,
  });
}

// --- attach point 3 (input): pointer picker + orbit ---------------------------
const raycaster = new THREE.Raycaster();
function pickProbe(ndc) {
  if (!pit) return null;
  raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
  const rigHits = raycaster.intersectObject(pit.rigsMesh);
  if (rigHits.length && rigHits[0].instanceId != null) {
    const id = pit.minerAtRigIndex(rigHits[0].instanceId);
    if (id) return { type: 'miner', id };
  }
  const origin = raycaster.ray.origin, dir = raycaster.ray.direction;
  if (Math.abs(dir.y) > 1e-6) {
    const t = (TILE_TOP - origin.y) / dir.y;
    if (t > 0) {
      const tile = pit.pickTileFromPoint(origin.x + dir.x * t, origin.z + dir.z * t);
      if (tile != null) return { type: 'tile', tile };
    }
  }
  return null;
}

let picker = null;
let drag = null;
if (!boardOnly) {
  picker = createPointerPicker({
    element: renderer.domElement,
    raycast: (ndc) => pickProbe(ndc),
    onPick: (hit) => { renderer.domElement.style.cursor = hit ? 'pointer' : ''; },
  });
  picker.attach();
  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (ambient) setAmbient(false); // ambient's defined wake interaction (I-3)
    drag = { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 };
  });
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.moved += Math.abs(e.movementX ?? 0) + Math.abs(e.movementY ?? 0);
    cameraRig.orbitBy(-(e.movementX ?? 0) * 0.005, -(e.movementY ?? 0) * 0.004);
  });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (drag && drag.moved < 8 && performance.now() - drag.t < 500) {
      const hit = picker.pickNow(e);
      if (hit?.type === 'tile') selectTile(hit.tile);
      else if (hit?.type === 'miner') selectMiner(hit.id);
      else {
        selected = null;
        pit.setSelectedTile(null);
        pit.setSelectedMiner(null);
        renderHud();
      }
    }
    drag = null;
  });
  renderer.domElement.addEventListener('wheel', (e) => {
    e.preventDefault();
    cameraRig.zoomBy(e.deltaY > 0 ? 1.09 : 0.92);
  }, { passive: false });
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    post.setSize(window.innerWidth, window.innerHeight);
  });
}

// --- attach point 3 (lifecycle): pause, background rebuild ----------------------
const sceneClock = createPausableClock();
function pauseApp() {
  if (backgrounded) return;
  backgrounded = true;
  sceneClock.pause();
  // While hidden, the player keeps advancing on a slow tick into a
  // queue; nothing renders, nothing animates.
  bgTimer = setInterval(() => player.update(1000), 1000);
}
function resumeApp() {
  if (!backgrounded) return;
  backgrounded = false;
  clearInterval(bgTimer);
  bgTimer = null;
  sceneClock.resume();
  // Rebuild from the stream: the missed events fold in with
  // animation suppressed — state is restored, effects never re-fire.
  const queued = bgQueue.splice(0, bgQueue.length);
  const boardEvents = [];
  for (const e of queued) {
    if (e.kind === 'ghost_overlay') {
      ghostScores = e.tiles;
      if (ghostEnabled) pit?.setGhost(ghostScores);
      continue;
    }
    if (!validator.push(e)) continue;
    if (e.kind === 'round_open' && Array.isArray(e.miners)) {
      for (const rec of e.miners) minerRecords.set(rec.id, rec);
      openMiners = e.miners;
    }
    if (e.kind === 'round_close' || e.kind === 'motherlode') {
      ghostScores = null;
      pit?.clearGhost();
    }
    const boardEvent = toBoardEvent(e);
    if (boardEvent) boardEvents.push(boardEvent);
  }
  let chunk = [];
  const flushChunk = (startsSegment) => {
    if (chunk.length === 0) return;
    if (startsSegment) {
      rebuilder.reset(null, -1);
      rebuilder.resumeFrom(chunk, -1);
    } else {
      rebuilder.resumeFrom(chunk);
    }
    chunk = [];
  };
  for (const boardEvent of boardEvents) {
    if (boardEvent.kind === 'segment_open') {
      flushChunk(false);
      chunk = [boardEvent];
      flushChunk(true);
    } else {
      chunk.push(boardEvent);
    }
  }
  flushChunk(false);
  renderHud();
}
lifecycle.start();

// --- cold resume ------------------------------------------------------------------
try {
  const saved = cursorStore.load();
  if (saved && saved.mode === 'replay' && Number.isInteger(saved.roundIndex)) {
    setMode('replay');
    resetPipeline();
    const { events, ghost } = player.selectRound(saved.roundIndex);
    for (const e of events) ingest(e, { animate: false });
    applyGhostAfterSeek(ghost);
    if (saved.positionMs > 0) {
      resetPipeline();
      const r = player.seek(Math.min(saved.positionMs, player.round?.spanMs ?? 0));
      for (const e of r.events) ingest(e, { animate: false });
      applyGhostAfterSeek(r.ghost);
    }
    logBoot('cold resume: replay round ' + saved.roundIndex + ' @ ' + (saved.positionMs ?? 0) + 'ms');
  }
} catch { /* a bad cursor never blocks the boot */ }

// --- loop ----------------------------------------------------------------------------
let lastElapsedMs = 0;
let emitterTimer = 0;
let lastPixelRatio = 0;
resetPipeline();
player.play();
renderHud();

if (!boardOnly) {
  renderer.setAnimationLoop(() => {
    const elapsedMs = sceneClock.tick(performance.now());
    const dtMs = Math.min(Math.max(elapsedMs - lastElapsedMs, 0), 100);
    lastElapsedMs = elapsedMs;
    const t = elapsedMs / 1000;
    governor.tick(dtMs);
    player.update(dtMs);
    pit.update(dtMs, t);
    emitterTimer += dtMs;
    if (emitterTimer > 250) {
      emitterTimer = 0;
      particles.setEmitters(pit.emitters());
    }
    particles.update(dtMs / 1000);
    cameraRig.update(dtMs);
    const glow = scene.userData.pitGlow;
    if (glow) glow.intensity = 82 + Math.sin(t * 1.7) * 12;
    const pr = renderer.getPixelRatio();
    if (pr !== lastPixelRatio) {
      lastPixelRatio = pr;
      post.setPixelRatio(pr);
      particles.setPixelRatio(pr);
    }
    post.render(t);
    hudTimer += dtMs;
    if (hudTimer > 250) { hudTimer = 0; renderHud(); }
  });
} else {
  setInterval(() => {
    player.update(250);
    renderHud();
  }, 250);
}

// Debug/test surface: the screenshot + perf harness drives the app
// through here (seek a round to a fraction, read renderer stats).
let stepT = 0;
window.__quarry = {
  pit, player, particles, camera, renderer, scene, fold: frameworkFold,
  governor, profile, rebuilder, strobeGuard,
  setMode, selectTile, selectMiner,
  refreshHud: () => renderHud(),
  step(frames = 60, dtMs = 50) {
    if (!pit) return;
    for (let i = 0; i < frames; i++) {
      stepT += dtMs / 1000;
      pit.update(dtMs, stepT);
      particles.update(dtMs / 1000);
      cameraRig.update(dtMs);
    }
  },
  seekRound(name, frac = 0.6) {
    const idx = ROUND_FILES.findIndex((r) => r.name === name);
    if (idx < 0) return false;
    if (mode !== 'replay') setMode('replay');
    resetPipeline();
    player.selectRound(idx);
    const round = player.round;
    const { events, ghost } = player.seek(Math.floor(frac * round.spanMs));
    for (const e of events) ingest(e, { animate: false });
    applyGhostAfterSeek(ghost);
    player.pause();
    renderHud();
    return true;
  },
  playRound(name, speed = 4) {
    const idx = ROUND_FILES.findIndex((r) => r.name === name);
    if (idx < 0) return false;
    if (mode !== 'replay') setMode('replay');
    resetPipeline();
    player.selectRound(idx);
    player.setSpeed(speed);
    player.play();
    renderHud();
    return true;
  },
  stats() {
    if (boardOnly || !renderer) return { boardOnly: true, mode };
    renderer.info.autoReset = false;
    renderer.info.reset();
    renderer.render(scene, camera);
    const info = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
    renderer.info.autoReset = true;
    return {
      drawCalls: info.calls,
      triangles: info.triangles,
      particlesPath: particles.path,
      particleBudget: particles.budget,
      governorLevel: governor?.state.level ?? null,
      effectiveParticles: governor?.state.effectiveParticles ?? null,
      mode,
    };
  },
};
