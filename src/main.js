// ORE Quarry — main bootstrap.
//
// One visual, three tenants: the Quarry owns the present (live
// fixture loop), HAUNT owns the past (replay transport), NIGHTSHIFT
// owns the decision (ghost layer + the inert shift console docked
// into the HUD). The scene consumes FEED_CONTRACT.md events only,
// through the seam in this file: player → ghost route → adapter
// mapping → fold + pit. The live poller stream and the real HAUNT
// bundles later drop into the same seam as furniture.
//
// Platform wiring (Seeker Platform Framework) attaches around the
// app object built here — see the PLATFORM ATTACH section at the
// bottom; the scene itself never imports platform code.

import * as THREE from 'three';
import { createPit, tileCenter, TILE_TOP } from './scene/pit.js';
import { createCameraRig } from './scene/camera.js';
import { createParticles } from './particles/particles.js';
import { createPost } from './post/post.js';
import { createPlayer } from './feed/player.js';
import { toBoardEvent, formatSol, formatEvBps } from './feed/adapter.js';
import { createHud } from './ui/hud.js';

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

// --- the facts fold ------------------------------------------------------
// The board state the HUD reads. On the shell this is a local fold
// with the framework board fold's semantics (settle snaps to the
// close's authoritative totals; snapshot reconciles state-only);
// the platform wiring step swaps in the framework's own fold behind
// this same seam.
function createFold() {
  let state;
  function fresh(segment) {
    return {
      segment,
      tiles: Array.from({ length: 25 }, (_, tile) => ({ tile, amount: 0, actors: 0, _set: new Set() })),
      total: 0, winner: null, winnerAmount: null, winnerActors: null,
      highlight: null, settled: false,
    };
  }
  state = fresh(null);
  return {
    apply(e) {
      if (!e) return;
      if (e.kind === 'segment_open') state = fresh(e.segment);
      else if (e.kind === 'apply') {
        const t = state.tiles[e.cell];
        if (t) {
          t.amount += e.amount;
          state.total += e.amount;
          if (e.actor != null && !t._set.has(e.actor)) { t._set.add(e.actor); t.actors = t._set.size; }
        }
      } else if (e.kind === 'segment_settle') {
        state.settled = true;
        state.winner = e.cell;
        if (Number.isSafeInteger(e.totalAmount)) state.total = e.totalAmount;
        if (e.cell != null && Number.isSafeInteger(e.cellAmount)) {
          state.tiles[e.cell].amount = e.cellAmount;
          state.winnerAmount = e.cellAmount;
        }
        if (Number.isInteger(e.actorCount)) state.winnerActors = e.actorCount;
      } else if (e.kind === 'highlight') {
        state.highlight = { cell: e.cell, amount: e.amount };
      } else if (e.kind === 'snapshot' && Array.isArray(e.tiles)) {
        for (const entry of e.tiles) {
          const t = state.tiles[entry.tile];
          if (t) { t.amount = entry.amount; if (Number.isInteger(entry.actors)) t.actors = entry.actors; }
        }
        if (Number.isSafeInteger(e.total)) state.total = e.total;
      }
    },
    reset() { state = fresh(null); },
    get state() {
      return {
        segment: state.segment,
        tiles: state.tiles.map((t) => ({ tile: t.tile, amount: t.amount, actors: t.actors })),
        total: state.total, winner: state.winner, winnerAmount: state.winnerAmount,
        winnerActors: state.winnerActors, highlight: state.highlight, settled: state.settled,
      };
    },
  };
}

// --- app -------------------------------------------------------------------
const appEl = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
appEl.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0a08);
scene.fog = new THREE.FogExp2(0x0b0a08, 0.0105);
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 220);
camera.position.set(10, 13, 18);

const sun = new THREE.DirectionalLight(0xffe0b3, 1.6);
sun.position.set(9, 16, 7);
scene.add(sun);
scene.add(new THREE.AmbientLight(0x40342a, 1.1));
const pitGlow = new THREE.PointLight(0xffb84d, 90, 30, 1.9);
pitGlow.position.set(0, 3.2, 0);
scene.add(pitGlow);

const pit = createPit({ scene });
const cameraRig = createCameraRig({ camera });
const particles = createParticles({
  renderer, scene,
  profile: { particlePath: 'cpu-sprites', tier: 'desktop' }, // shell default; the platform profile replaces this at wiring
});
const post = createPost({ renderer, scene, camera });

const fold = createFold();
const minerRecords = new Map(minersFixture.map((m) => [m.id, m]));
let ghostScores = null;
let ghostEnabled = false;
let consoleOpen = false;
let ambient = false;
let selected = null; // { type:'tile', tile } | { type:'miner', id }
let mode = 'live';

function ingest(contractEvent, { animate = true } = {}) {
  if (!contractEvent) return;
  if (contractEvent.kind === 'ghost_overlay') {
    ghostScores = contractEvent.tiles;
    if (ghostEnabled) pit.setGhost(ghostScores);
    return;
  }
  if (contractEvent.kind === 'round_open' && Array.isArray(contractEvent.miners)) {
    for (const rec of contractEvent.miners) minerRecords.set(rec.id, rec);
  }
  if (contractEvent.kind === 'round_close' || contractEvent.kind === 'motherlode') {
    // The ghost dies at settlement — event-keyed, first channel (L-8).
    ghostScores = null;
    pit.clearGhost();
  }
  const boardEvent = toBoardEvent(contractEvent);
  if (!boardEvent) return;
  fold.apply(boardEvent);
  pit.applyBoard(boardEvent, { animate, miners: contractEvent.kind === 'round_open' ? contractEvent.miners : null });
}

function resetPipeline() {
  fold.reset();
  ghostScores = null;
  pit.clearGhost();
  pit.applyBoard({ kind: 'segment_open', segment: null }, { animate: false, miners: minersFixture });
  selected = null;
  pit.setSelectedTile(null);
  pit.setSelectedMiner(null);
}

const player = createPlayer({ rounds: ROUND_FILES, onEvent: (e) => ingest(e, { animate: true }) });

pit.effects.onEffect = (type, data) => {
  if (type === 'burst') particles.burst(data, data.strength);
  else if (type === 'flash') hud.flash(data.swing);
  else if (type === 'shake') cameraRig.shake(data.amount);
  else if (type === 'punch') {
    cameraRig.punchTo(data.tile, data.strength);
    const c = tileCenter(data.tile);
    const v = new THREE.Vector3(c.x, TILE_TOP + 2.5, c.z).project(camera);
    post.setHeat({ x: v.x * 0.5 + 0.5, y: v.y * 0.5 + 0.5 }, data.strength);
  }
};

// --- HUD ---------------------------------------------------------------------
const hud = createHud({
  onMode: (next) => setMode(next),
  onToggleGhost: () => {
    ghostEnabled = !ghostEnabled;
    if (ghostEnabled && ghostScores) pit.setGhost(ghostScores);
    if (!ghostEnabled) pit.clearGhost();
    renderHud();
  },
  onToggleConsole: () => { consoleOpen = !consoleOpen; renderHud(); },
  onToggleAmbient: () => setAmbient(!ambient),
  onPlayPause: () => { player.playing ? player.pause() : player.play(); renderHud(); },
  onSelectRound: (i) => {
    resetPipeline();
    const { events, ghost } = player.selectRound(i);
    for (const e of events) ingest(e, { animate: false });
    applyGhostAfterSeek(ghost);
    renderHud();
  },
  onSpeed: (v) => player.setSpeed(v),
  onLoop: (v) => player.setLoopReplay(v),
  onScrub: (frac) => {
    const round = player.round;
    if (!round) return;
    resetPipeline();
    const { events, ghost } = player.seek(Math.floor(frac * round.spanMs));
    for (const e of events) ingest(e, { animate: false });
    applyGhostAfterSeek(ghost);
    renderHud();
  },
  onPickTile: (tile) => selectTile(tile),
  onSimulate: () => {
    hud.setSimOutput(simulateShift());
  },
});
hud.setRoundOptions(ROUND_FILES.map((r) => ({ label: r.label })), 0);

function applyGhostAfterSeek(ghost) {
  ghostScores = ghost ? ghost.tiles : null;
  if (ghostEnabled && ghostScores) pit.setGhost(ghostScores);
  else pit.clearGhost();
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
  cameraRig.setMode(on ? 'ambient' : 'orbit');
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
  pit.setSelectedTile(tile);
  pit.setSelectedMiner(null);
  renderHud();
}

function selectMiner(id) {
  selected = { type: 'miner', id };
  pit.setSelectedMiner(id);
  pit.setSelectedTile(null);
  renderHud();
}

function hudSnapshot() {
  let sel = null;
  if (selected?.type === 'tile') sel = { type: 'tile', tile: selected.tile };
  if (selected?.type === 'miner') {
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
  return {
    mode,
    board: fold.state,
    ghost: ghostScores,
    ghostEnabled,
    consoleOpen,
    ambient,
    selected: sel,
    feedSilent: false,
    player: {
      playing: player.playing,
      positionMs: Math.min(player.positionMs, player.round?.spanMs ?? 0),
      spanMs: player.round?.spanMs ?? 0,
      roundIndex: player.roundIndex,
    },
    diag: 'shell · three ' + THREE.REVISION,
  };
}

let hudTimer = 0;
function renderHud() { hud.render(hudSnapshot()); }

// --- picking + orbit ---------------------------------------------------------
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let drag = null;

function pickAt(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const rigHits = raycaster.intersectObject(pit.rigsMesh);
  if (rigHits.length && rigHits[0].instanceId != null) {
    const id = pit.minerAtRigIndex(rigHits[0].instanceId);
    if (id) { selectMiner(id); return; }
  }
  // Tiles pick analytically (grid math on the board plane — I-2).
  const origin = raycaster.ray.origin, dir = raycaster.ray.direction;
  if (Math.abs(dir.y) > 1e-6) {
    const t = (TILE_TOP - origin.y) / dir.y;
    if (t > 0) {
      const tile = pit.pickTileFromPoint(origin.x + dir.x * t, origin.z + dir.z * t);
      if (tile != null) { selectTile(tile); return; }
    }
  }
  selected = null;
  pit.setSelectedTile(null);
  pit.setSelectedMiner(null);
  renderHud();
}

renderer.domElement.addEventListener('pointerdown', (e) => {
  if (ambient) setAmbient(false); // ambient's defined wake interaction (I-3)
  drag = { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 };
});
renderer.domElement.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.movementX ?? 0, dy = e.movementY ?? 0;
  drag.moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y);
  cameraRig.orbitBy(-dx * 0.005, -dy * 0.004);
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (drag && drag.moved < 8 && performance.now() - drag.t < 500) pickAt(e.clientX, e.clientY);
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

// --- loop ----------------------------------------------------------------------
const clock = new THREE.Clock();
let emitterTimer = 0;
resetPipeline();
player.play();
renderHud();

renderer.setAnimationLoop(() => {
  const dtMs = Math.min(clock.getDelta() * 1000, 100);
  const t = clock.elapsedTime;
  player.update(dtMs);
  pit.update(dtMs, t);
  emitterTimer += dtMs;
  if (emitterTimer > 250) {
    emitterTimer = 0;
    particles.setEmitters(pit.emitters());
  }
  particles.update(dtMs / 1000);
  cameraRig.update(dtMs);
  pitGlow.intensity = 82 + Math.sin(t * 1.7) * 12;
  post.render(t);
  hudTimer += dtMs;
  if (hudTimer > 250) { hudTimer = 0; renderHud(); }
});

// Debug/test surface: the screenshot + perf harness drives the app
// through here (seek a round to a fraction, read renderer stats).
let stepT = 0;
window.__quarry = {
  pit, player, particles, camera, renderer, scene, fold,
  setMode, selectTile, selectMiner,
  refreshHud: () => renderHud(),
  // Advance scene time deterministically (springs, drives, eruption
  // choreography) without waiting on wall-clock frames — headless
  // renderers run far below real time.
  step(frames = 60, dtMs = 50) {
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
    // Scene-only cost: one direct render with info auto-reset off
    // (the composer's own passes are a fixed ~6 calls on top).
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
      mode,
    };
  },
};
