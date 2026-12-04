// pit.js — the ORE Quarry scene.
//
// One visual, three tenants (concept §1.5): this module owns the
// visual state of the pit — board, rigs, light stacks, ghost layer,
// eruption staging — and nothing else. It consumes framework board
// events (segment_open / apply / segment_settle / highlight /
// snapshot, the adapter's mapping of FEED_CONTRACT.md) and renders
// them; the facts of record live in the framework board fold the
// app maintains beside it, and the two are cross-checked in
// tools/quarry-check.mjs.
//
// Rendering discipline (concept §2): instancing everywhere — the
// whole pit is ~13 draw calls. Rigs are CPU-mirrored (framework
// picking law I-2): every transform the picker can hit is computed
// here in JS, never in a shader. Stack heights ride damped springs
// on the framework's reference pattern (real dt, clamped — P-3).
// Tile glow / flash / ghost tint ride a custom shader because
// per-instance emissive state is the scene's colour story.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { deriveLivery } from './livery.js';

export const TILE_PITCH = 2.45;
export const TILE_SIZE = 2.2;
export const SLAB_TOP = 0.55;
export const TILE_TOP = 0.9;
export const BLOCK_H = 0.22;
const MAX_STACK_BLOCKS = 30;
const MAX_RIGS = 64;

export function tileCenter(tile) {
  const row = Math.floor(tile / 5), col = tile % 5;
  return { x: (col - 2) * TILE_PITCH, z: (row - 2) * TILE_PITCH };
}

// Deterministic slot for the k-th rig (sorted by miner id) on a tile:
// golden-angle spiral, so the arrangement is a pure function of the
// tile's miner set — same set, same pit, on every client.
function rigSlot(k) {
  const ang = k * 2.399963;
  const rad = k === 0 ? 0 : 0.34 + 0.26 * Math.sqrt(k);
  return { dx: Math.cos(ang) * Math.min(rad, 0.92), dz: Math.sin(ang) * Math.min(rad, 0.92) };
}

function colored(geo, hex) {
  const color = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = color.r; arr[i * 3 + 1] = color.g; arr[i * 3 + 2] = color.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function box(w, h, d, x, y, z, hex) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return colored(g, hex);
}

// A low-poly mining rig: hull, cab, mast, drill arm, tracks. Painted
// in greys so the per-instance livery colour tints it (instanceColor
// multiplies the vertex colour in three's colour pipeline).
function rigGeometry() {
  const parts = [
    box(0.86, 0.16, 0.5, 0, 0.1, 0.22, '#8a8a8a'),   // track L
    box(0.86, 0.16, 0.5, 0, 0.1, -0.22, '#8a8a8a'),  // track R
    box(0.95, 0.34, 0.78, 0, 0.36, 0, '#f2f2f2'),    // hull (takes the livery)
    box(0.4, 0.3, 0.4, -0.2, 0.68, 0, '#cfcfcf'),    // cab
    box(0.09, 0.85, 0.09, 0.34, 0.95, 0, '#9a9a9a'), // mast
    box(0.5, 0.07, 0.07, 0.14, 1.3, 0, '#9a9a9a'),   // mast arm
    box(0.06, 0.5, 0.06, 0.36, 0.62, 0, '#6a6a6a'),  // drill
    box(0.3, 0.12, 0.3, 0.1, 0.6, 0.28, '#7a7a7a'),  // side tank
  ];
  return mergeGeometries(parts);
}

function buildSetDressing() {
  const parts = [];
  // Pit floor disc.
  const floor = new THREE.CircleGeometry(30, 56);
  floor.rotateX(-Math.PI / 2);
  parts.push(colored(floor, '#171310'));
  // Terraced rim: four rising rings with riser walls.
  const terraces = [
    { r0: 13, r1: 16, h: 0.8 }, { r0: 16, r1: 19.5, h: 1.7 },
    { r0: 19.5, r1: 23.5, h: 2.7 }, { r0: 23.5, r1: 28, h: 3.9 },
  ];
  let prevH = 0;
  terraces.forEach((t, i) => {
    const ring = new THREE.RingGeometry(t.r0, t.r1, 56);
    ring.rotateX(-Math.PI / 2);
    ring.translate(0, t.h, 0);
    parts.push(colored(ring, i % 2 ? '#2b241c' : '#2f2820'));
    const wall = new THREE.CylinderGeometry(t.r0, t.r0, t.h - prevH, 56, 1, true);
    wall.translate(0, prevH + (t.h - prevH) / 2, 0);
    parts.push(colored(wall, '#120e0a'));
    prevH = t.h;
  });
  const merged = mergeGeometries(parts);
  const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.96, metalness: 0.02,
  }));
  mesh.name = 'quarry-set';
  return mesh;
}

function buildLightPoles() {
  const parts = [];
  for (let i = 0; i < 10; i++) {
    const ang = (i / 10) * Math.PI * 2 + 0.31;
    const x = Math.cos(ang) * 17.8, z = Math.sin(ang) * 17.8;
    const pole = new THREE.CylinderGeometry(0.05, 0.07, 3.1, 6);
    pole.translate(x, 1.7 + 1.55, z);
    parts.push(colored(pole, '#3a332a'));
    parts.push(box(0.34, 0.12, 0.2, x, 1.7 + 3.16, z, '#ffd9a0'));
  }
  const merged = mergeGeometries(parts);
  return new THREE.Mesh(merged, new THREE.MeshBasicMaterial({ vertexColors: true }));
}

const TILE_VERT = `
attribute vec4 aData; // heat, flash, ghost, selected/winner glow
varying vec4 vData;
varying vec3 vWorld;
varying vec3 vNormalW;
void main() {
  vData = aData;
  vec4 wp = instanceMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vNormalW = normalize(mat3(instanceMatrix) * normal);
  gl_Position = projectionMatrix * modelViewMatrix * wp;
}
`;

const TILE_FRAG = `
precision highp float;
varying vec4 vData;
varying vec3 vWorld;
varying vec3 vNormalW;
uniform float uTime;
uniform float uLift;
void main() {
  float heat = vData.x;
  float flash = vData.y;
  float ghost = vData.z;
  float glow = vData.w;
  vec3 rock = vec3(0.034, 0.028, 0.023);
  vec3 hot = mix(vec3(0.45, 0.16, 0.02), vec3(1.0, 0.62, 0.13), heat);
  float heatGlow = heat * heat; // compressed: only near-leader tiles truly glow
  vec3 col = rock + hot * (0.05 + heatGlow * 0.85);
  // Ghost: teal, striped, breathing — a pattern/motion signature,
  // never alpha alone (framework hole X-4, title's rendering duty).
  float stripe = 0.5 + 0.5 * sin(vWorld.y * 34.0 - uTime * 2.2 + vWorld.x * 2.0);
  vec3 ghostCol = vec3(0.1, 0.75, 0.7) * (0.35 + 0.4 * stripe);
  col = mix(col, ghostCol, ghost * 0.4);
  float pulse = 0.82 + 0.18 * sin(uTime * 5.0);
  col += vec3(1.0, 0.72, 0.25) * glow * pulse * 0.85;
  col += vec3(1.0) * flash * 1.1;
  float ndl = max(dot(normalize(vNormalW), normalize(vec3(0.45, 0.85, 0.3))), 0.0);
  col *= 0.55 + 0.45 * ndl + (vNormalW.y > 0.5 ? 0.12 : 0.0);
  gl_FragColor = vec4(col * uLift, 1.0);
}
`;

export function createPit({ scene, registry } = {}) {
  const group = new THREE.Group();
  group.name = 'ore-quarry-pit';
  scene?.add(group);

  const setMesh = buildSetDressing();
  const polesMesh = buildLightPoles();
  const slab = new THREE.Mesh(
    colored(new THREE.BoxGeometry(13.6, SLAB_TOP, 13.6).translate(0, SLAB_TOP / 2, 0), '#241c14'),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.03 }),
  );
  slab.name = 'board-slab';
  group.add(setMesh, polesMesh, slab);
  registry?.register(setMesh.geometry, 'shared');
  registry?.register(slab.geometry, 'shared');

  // --- tiles -------------------------------------------------------------
  const tileGeo = new THREE.BoxGeometry(TILE_SIZE, 0.35, TILE_SIZE);
  const tileData = new Float32Array(25 * 4);
  tileGeo.setAttribute('aData', new THREE.InstancedBufferAttribute(tileData, 4));
  const tileMat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uLift: { value: 1 } },
    vertexShader: TILE_VERT, fragmentShader: TILE_FRAG,
  });
  const tilesMesh = new THREE.InstancedMesh(tileGeo, tileMat, 25);
  tilesMesh.name = 'tiles';
  {
    const m = new THREE.Matrix4();
    for (let t = 0; t < 25; t++) {
      const c = tileCenter(t);
      m.makeTranslation(c.x, SLAB_TOP + 0.175, c.z);
      tilesMesh.setMatrixAt(t, m);
    }
    tilesMesh.instanceMatrix.needsUpdate = true;
  }
  group.add(tilesMesh);

  // --- light stacks --------------------------------------------------------
  const stackGeo = new THREE.BoxGeometry(0.52, BLOCK_H, 0.52);
  const stackMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const stacksMesh = new THREE.InstancedMesh(stackGeo, stackMat, 25 * MAX_STACK_BLOCKS);
  stacksMesh.name = 'light-stacks';
  stacksMesh.frustumCulled = false;
  group.add(stacksMesh);
  const stackColor = new THREE.Color();

  // --- ghost stacks ----------------------------------------------------------
  const ghostMat = new THREE.MeshBasicMaterial({
    color: 0x37e0d8, transparent: true, opacity: 0.3, wireframe: true,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const ghostMesh = new THREE.InstancedMesh(stackGeo, ghostMat, 25 * 12);
  ghostMesh.name = 'ghost-stacks';
  ghostMesh.frustumCulled = false;
  ghostMesh.visible = false;
  group.add(ghostMesh);

  // --- rigs ------------------------------------------------------------------
  const rigGeo = rigGeometry();
  const rigMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.35 });
  const rigsMesh = new THREE.InstancedMesh(rigGeo, rigMat, MAX_RIGS);
  rigsMesh.name = 'rigs';
  rigsMesh.frustumCulled = false;
  group.add(rigsMesh);
  const lampGeo = new THREE.BoxGeometry(0.16, 0.1, 0.16);
  const lampMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const lampsMesh = new THREE.InstancedMesh(lampGeo, lampMat, MAX_RIGS);
  lampsMesh.name = 'rig-lamps';
  lampsMesh.frustumCulled = false;
  group.add(lampsMesh);
  const shadowGeo = new THREE.CircleGeometry(0.62, 20);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.38, depthWrite: false });
  const shadowsMesh = new THREE.InstancedMesh(shadowGeo, shadowMat, MAX_RIGS);
  shadowsMesh.name = 'rig-shadows';
  shadowsMesh.frustumCulled = false;
  group.add(shadowsMesh);
  registry?.register(rigGeo, 'shared');

  // --- eruption dressing ------------------------------------------------------
  const columnMat = new THREE.MeshBasicMaterial({
    color: 0xffc46b, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
    depthWrite: false, side: THREE.DoubleSide,
  });
  const column = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 1.05, 10, 18, 1, true), columnMat);
  column.visible = false;
  column.name = 'eruption-column';
  group.add(column);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xffd9a0, transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
    depthWrite: false, side: THREE.DoubleSide,
  });
  const ringGeo = new THREE.RingGeometry(0.92, 1.0, 64);
  ringGeo.rotateX(-Math.PI / 2);
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.visible = false;
  ring.name = 'shockwave-ring';
  group.add(ring);

  // --- state -------------------------------------------------------------------
  const state = {
    segment: null,
    tiles: Array.from({ length: 25 }, () => ({ amount: 0, miners: new Set() })),
    miners: new Map(), // id → { roundTotal, lastTile, record }
    settled: false,
    winner: null,
    highlight: null,
    total: 0,
  };
  const springs = Array.from({ length: 25 }, () => ({ x: 0, v: 0 })); // stack heights, in blocks
  const pulses = new Float32Array(25);   // deploy shiver per tile, 1 → 0
  const flashes = new Float32Array(25);  // settle flash per tile, 1 → 0
  const rigs = new Map(); // id → rig visual state
  let ghostScores = null; // { tile: bps } | null
  let selectedTile = null;
  let selectedMiner = null;
  let celebration = null; // { tile, t } winner-stack lift
  let columnAnim = null;  // { tile, t, strength }
  let ringAnim = null;    // { tile, t }
  let emissiveLift = 1;

  // Effect sink: the app wires strobe guard / particles / camera.
  const effects = { onEffect: null };
  function fireEffect(type, data) {
    if (typeof effects.onEffect === 'function') effects.onEffect(type, data);
  }

  function rimSlot(index) {
    const ang = (index / 24) * Math.PI * 2 + 0.13;
    return { x: Math.cos(ang) * 11.6, z: Math.sin(ang) * 11.6, y: 0 };
  }

  function rigTarget(id) {
    const entry = state.miners.get(id);
    const rig = rigs.get(id);
    if (!entry || entry.lastTile == null) return rimSlot(rig?.rimIndex ?? 0);
    const tile = entry.lastTile;
    const ids = state.tiles[tile].miners ? [...state.tiles[tile].miners].sort() : [];
    const k = Math.max(0, ids.indexOf(id));
    const c = tileCenter(tile);
    const s = rigSlot(k);
    return { x: c.x + s.dx, z: c.z + s.dz, y: TILE_TOP };
  }

  function ensureRig(id, animate) {
    let rig = rigs.get(id);
    if (rig) return rig;
    const record = state.miners.get(id)?.record ?? null;
    const livery = deriveLivery(record?.livery_seed ?? 0);
    rig = {
      id, livery,
      rimIndex: rigs.size % 24,
      pos: null, from: null, to: null, driveT: 1,
      bobPhase: (id.split('').reduce((a, ch) => a + ch.charCodeAt(0), 0) % 628) / 100,
      scale: 0.9,
    };
    const rim = rimSlot(rig.rimIndex);
    rig.pos = { ...rim };
    rig.from = { ...rim };
    rig.to = { ...rim };
    rigs.set(id, rig);
    const idx = rigs.size - 1;
    if (idx < MAX_RIGS) {
      rigsMesh.setColorAt(idx, new THREE.Color(livery.primary));
      lampsMesh.setColorAt(idx, new THREE.Color(livery.accent));
      if (rigsMesh.instanceColor) rigsMesh.instanceColor.needsUpdate = true;
      if (lampsMesh.instanceColor) lampsMesh.instanceColor.needsUpdate = true;
    }
    if (!animate) { /* spawn in place at rim */ }
    return rig;
  }

  function sendRig(id, animate) {
    const rig = ensureRig(id, animate);
    const target = rigTarget(id);
    const entry = state.miners.get(id);
    rig.scale = (0.82 + Math.min(0.5, Math.sqrt((entry?.roundTotal ?? 0) / 4_000_000) * 0.22)) * rig.livery.scaleJitter;
    if (animate) {
      rig.from = { ...rig.pos };
      rig.to = target;
      rig.driveT = 0;
    } else {
      rig.pos = { ...target };
      rig.from = { ...target };
      rig.to = { ...target };
      rig.driveT = 1;
    }
  }

  function resetRound(animate) {
    state.tiles = Array.from({ length: 25 }, () => ({ amount: 0, miners: new Set() }));
    state.miners = new Map();
    state.settled = false;
    state.winner = null;
    state.highlight = null;
    state.total = 0;
    ghostScores = null;
    celebration = null;
    columnAnim = null;
    ringAnim = null;
    flashes.fill(0);
    for (const rig of rigs.values()) {
      const rim = rimSlot(rig.rimIndex);
      if (animate) { rig.from = { ...rig.pos }; rig.to = rim; rig.driveT = 0; }
      else { rig.pos = { ...rim }; rig.from = { ...rim }; rig.to = { ...rim }; rig.driveT = 1; }
    }
  }

  // The board-event apply. Mirrors the framework board fold's
  // semantics for everything visual; the fold remains the facts of
  // record (this state is checked against it in quarry-check).
  function applyBoard(boardEvent, { animate = true, miners = null } = {}) {
    if (!boardEvent) return;
    switch (boardEvent.kind) {
      case 'segment_open': {
        state.segment = boardEvent.segment;
        resetRound(animate);
        if (Array.isArray(miners)) {
          for (const record of miners) {
            state.miners.set(record.id, { roundTotal: 0, lastTile: null, record });
            ensureRig(record.id, false);
          }
        }
        break;
      }
      case 'apply': {
        const tile = state.tiles[boardEvent.cell];
        if (!tile) break;
        tile.amount += boardEvent.amount;
        state.total += boardEvent.amount;
        if (boardEvent.actor != null) {
          tile.miners.add(boardEvent.actor);
          let entry = state.miners.get(boardEvent.actor);
          if (!entry) {
            entry = { roundTotal: 0, lastTile: null, record: null };
            state.miners.set(boardEvent.actor, entry);
          }
          entry.roundTotal += boardEvent.amount;
          entry.lastTile = boardEvent.cell;
          sendRig(boardEvent.actor, animate);
        }
        if (animate) pulses[boardEvent.cell] = 1;
        break;
      }
      case 'segment_settle': {
        state.settled = true;
        state.winner = boardEvent.cell;
        if (Number.isSafeInteger(boardEvent.totalAmount)) state.total = boardEvent.totalAmount;
        if (boardEvent.cell != null && Number.isSafeInteger(boardEvent.cellAmount)) {
          state.tiles[boardEvent.cell].amount = boardEvent.cellAmount;
        }
        ghostScores = null; // the ghost dies at settlement, event-keyed (L-8)
        if (animate && boardEvent.cell != null) {
          flashes[boardEvent.cell] = 1;
          celebration = { tile: boardEvent.cell, t: 0 };
          columnAnim = { tile: boardEvent.cell, t: 0, strength: 1 };
          const c = tileCenter(boardEvent.cell);
          fireEffect('burst', { x: c.x, y: TILE_TOP, z: c.z, strength: 1 });
          fireEffect('flash', { swing: 0.55 });
          fireEffect('shake', { amount: 0.5 });
          fireEffect('punch', { tile: boardEvent.cell, strength: 0.6 });
        }
        break;
      }
      case 'highlight': {
        state.highlight = { cell: boardEvent.cell, amount: boardEvent.amount };
        if (animate && boardEvent.cell != null) {
          flashes[boardEvent.cell] = 1;
          columnAnim = { tile: boardEvent.cell, t: 0, strength: 2.2 };
          ringAnim = { tile: boardEvent.cell, t: 0 };
          celebration = { tile: boardEvent.cell, t: 0 };
          const c = tileCenter(boardEvent.cell);
          fireEffect('burst', { x: c.x, y: TILE_TOP, z: c.z, strength: 2.4 });
          fireEffect('flash', { swing: 0.8 });
          fireEffect('shake', { amount: 1 });
          fireEffect('punch', { tile: boardEvent.cell, strength: 1 });
        }
        break;
      }
      case 'snapshot': {
        // State only — a correction never re-fires effects (L-3).
        if (Array.isArray(boardEvent.tiles)) {
          for (const entry of boardEvent.tiles) {
            if (entry && state.tiles[entry.tile]) state.tiles[entry.tile].amount = entry.amount;
          }
        }
        if (Number.isSafeInteger(boardEvent.total)) state.total = boardEvent.total;
        break;
      }
      default:
        break;
    }
  }

  function setGhost(scores) { ghostScores = scores ?? null; }
  function clearGhost() { ghostScores = null; }
  function setSelectedTile(tile) { selectedTile = tile; }
  function setSelectedMiner(id) { selectedMiner = id; }
  function setEmissiveLift(v) {
    // P-4: when bloom goes off, the emissive floor rises so the
    // facts stay legible. Tiles take it as a shader uniform; stacks
    // take it in their per-instance tint inside update().
    emissiveLift = v > 0 ? v : 1;
    tileMat.uniforms.uLift.value = emissiveLift;
  }

  // --- per-frame ---------------------------------------------------------------
  const _m = new THREE.Matrix4();
  const _q = new THREE.Quaternion();
  const _p = new THREE.Vector3();
  const _s = new THREE.Vector3();
  const _e = new THREE.Euler();

  function stackBlocksFor(tileIdx, maxAmount) {
    const amount = state.tiles[tileIdx].amount;
    if (amount <= 0 || maxAmount <= 0) return 0;
    const k = MAX_STACK_BLOCKS / maxAmount; // common scale: heights stay proportional within the round
    return amount * k;
  }

  function update(dtMs, timeS) {
    const dt = Math.min(dtMs, 50) / 1000;
    tileMat.uniforms.uTime.value = timeS;

    let maxAmount = 0;
    for (const t of state.tiles) if (t.amount > maxAmount) maxAmount = t.amount;
    const scaleFloor = 50_000_000; // early-round deploys stay visible
    const effMax = Math.max(maxAmount, scaleFloor);

    // Springs (framework reference pattern: semi-implicit Euler, real dt).
    for (let i = 0; i < 25; i++) {
      const target = stackBlocksFor(i, effMax);
      const s = springs[i];
      const a = 90 * (target - s.x) - 14 * s.v;
      s.v += a * dt;
      s.x += s.v * dt;
      if (s.x < 0) { s.x = 0; s.v = 0; }
      pulses[i] = Math.max(0, pulses[i] - dt * 2.2);
      flashes[i] = Math.max(0, flashes[i] - dt * 1.4);
    }

    // Tile shader data: heat, flash, ghost, glow.
    for (let i = 0; i < 25; i++) {
      const heat = maxAmount > 0 ? state.tiles[i].amount / maxAmount : 0;
      tileData[i * 4] = heat;
      tileData[i * 4 + 1] = flashes[i];
      tileData[i * 4 + 2] = ghostScores ? 0.35 + 0.65 * ((ghostScores[String(i)] ?? 9000) - 8400) / 3800 : 0;
      tileData[i * 4 + 3] = (state.winner === i ? 1 : 0) + (selectedTile === i ? 0.7 : 0);
    }
    tileGeo.attributes.aData.needsUpdate = true;

    // Stacks.
    let blockIdx = 0;
    const liftT = celebration ? Math.min(1, celebration.t) : 0;
    for (let i = 0; i < 25; i++) {
      const c = tileCenter(i);
      const h = springs[i].x * (1 + pulses[i] * 0.06);
      const blocks = Math.min(MAX_STACK_BLOCKS, Math.floor(h));
      const frac = h - blocks;
      for (let b = 0; b < blocks + (frac > 0.02 ? 1 : 0); b++) {
        if (blockIdx >= 25 * MAX_STACK_BLOCKS) break;
        const partial = b === blocks ? frac : 1;
        const j = ((i * 31 + b * 17) % 100) / 100 - 0.5;
        const j2 = ((i * 17 + b * 29) % 100) / 100 - 0.5;
        let lift = 0;
        if (celebration && celebration.tile === i) {
          lift = Math.sin(liftT * Math.PI) * (0.3 + b * 0.07);
        }
        _p.set(c.x + j * 0.14, TILE_TOP + BLOCK_H / 2 + b * BLOCK_H + lift, c.z + j2 * 0.14);
        _e.set(0, j * 0.12, 0);
        _q.setFromEuler(_e);
        _s.set(0.88, Math.max(0.05, partial), 0.88);
        _m.compose(_p, _q, _s);
        stacksMesh.setMatrixAt(blockIdx, _m);
        const warm = 0.45 + (b / MAX_STACK_BLOCKS) * 0.45;
        stackColor.setRGB(1.0 * warm * emissiveLift, 0.42 * warm * emissiveLift, 0.05 * warm * emissiveLift);
        stacksMesh.setColorAt(blockIdx, stackColor);
        blockIdx += 1;
      }
    }
    stacksMesh.count = blockIdx;
    stacksMesh.instanceMatrix.needsUpdate = true;
    if (stacksMesh.instanceColor) stacksMesh.instanceColor.needsUpdate = true;

    // Ghost stacks: expected height from the model's EV read.
    if (ghostScores) {
      ghostMesh.visible = true;
      let g = 0;
      const bob = Math.sin(timeS * 1.4) * 0.05;
      for (let i = 0; i < 25; i++) {
        const score = ghostScores[String(i)] ?? 10000;
        const blocks = Math.max(1, Math.round(((score - 8000) / 4500) * 10));
        const c = tileCenter(i);
        for (let b = 0; b < blocks && g < 25 * 12; b++) {
          _p.set(c.x, TILE_TOP + BLOCK_H / 2 + b * BLOCK_H + bob, c.z);
          _q.identity();
          _s.set(1.12, 1, 1.12);
          _m.compose(_p, _q, _s);
          ghostMesh.setMatrixAt(g, _m);
          g += 1;
        }
      }
      ghostMesh.count = g;
      ghostMesh.instanceMatrix.needsUpdate = true;
    } else {
      ghostMesh.visible = false;
    }

    // Rigs.
    let idx = 0;
    for (const rig of rigs.values()) {
      if (idx >= MAX_RIGS) break;
      if (rig.driveT < 1) {
        rig.driveT = Math.min(1, rig.driveT + dt / 0.9);
        const t = rig.driveT;
        const ease = t * t * (3 - 2 * t);
        rig.pos.x = rig.from.x + (rig.to.x - rig.from.x) * ease;
        rig.pos.z = rig.from.z + (rig.to.z - rig.from.z) * ease;
        rig.pos.y = rig.from.y + (rig.to.y - rig.from.y) * ease + Math.sin(t * Math.PI) * 0.22;
      }
      const celebrate = celebration && state.miners.get(rig.id)?.lastTile === celebration.tile;
      const bob = rig.driveT < 1
        ? Math.sin(timeS * 22 + rig.bobPhase) * 0.02
        : Math.sin(timeS * 1.8 + rig.bobPhase) * 0.012 + (celebrate ? Math.abs(Math.sin(timeS * 7 + rig.bobPhase)) * 0.07 : 0);
      const heading = Math.atan2(rig.to.x - rig.from.x, rig.to.z - rig.from.z);
      const scale = rig.scale * (selectedMiner === rig.id ? 1.18 : 1);
      _p.set(rig.pos.x, rig.pos.y + bob, rig.pos.z);
      _e.set(0, rig.driveT < 1 ? heading : rig.bobPhase, 0);
      _q.setFromEuler(_e);
      _s.set(scale, scale, scale);
      _m.compose(_p, _q, _s);
      rigsMesh.setMatrixAt(idx, _m);
      _p.y = rig.pos.y + 1.42 * scale;
      _s.set(scale, scale, scale);
      _m.compose(_p, _q, _s);
      lampsMesh.setMatrixAt(idx, _m);
      _p.set(rig.pos.x, rig.pos.y + 0.02, rig.pos.z);
      _q.identity();
      _s.set(scale, 1, scale);
      _m.compose(_p, _q, _s);
      shadowsMesh.setMatrixAt(idx, _m);
      idx += 1;
    }
    rigsMesh.count = idx;
    lampsMesh.count = idx;
    shadowsMesh.count = idx;
    rigsMesh.instanceMatrix.needsUpdate = true;
    lampsMesh.instanceMatrix.needsUpdate = true;
    shadowsMesh.instanceMatrix.needsUpdate = true;

    // Eruption dressing.
    if (celebration) {
      celebration.t += dt / 2.4;
      if (celebration.t >= 1) celebration = null;
    }
    if (columnAnim) {
      columnAnim.t += dt / (columnAnim.strength > 1.5 ? 3.2 : 2.0);
      const t = columnAnim.t;
      if (t >= 1) { columnAnim = null; column.visible = false; }
      else {
        const c = tileCenter(columnAnim.tile);
        column.visible = true;
        column.position.set(c.x, TILE_TOP + 5, c.z);
        const s = columnAnim.strength * (t < 0.2 ? t / 0.2 : 1);
        column.scale.set(s, 1, s);
        columnMat.opacity = 0.22 * Math.sin(Math.min(1, t) * Math.PI);
        column.rotation.y = timeS * 0.7;
      }
    }
    if (ringAnim) {
      ringAnim.t += dt / 1.6;
      const t = ringAnim.t;
      if (t >= 1) { ringAnim = null; ring.visible = false; }
      else {
        const c = tileCenter(ringAnim.tile);
        ring.visible = true;
        ring.position.set(c.x, TILE_TOP + 0.06, c.z);
        const s = 1 + t * 16;
        ring.scale.set(s, 1, s);
        ringMat.opacity = 0.55 * (1 - t);
      }
    }
  }

  // Hot-tile emitters for the particle system (top tiles by amount).
  function emitters() {
    const ranked = state.tiles
      .map((t, i) => ({ i, amount: t.amount }))
      .filter((t) => t.amount > 0)
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 8);
    const max = ranked[0]?.amount ?? 1;
    return ranked.map(({ i, amount }) => {
      const c = tileCenter(i);
      return { x: c.x, y: TILE_TOP + springs[i].x * BLOCK_H, z: c.z, intensity: 0.25 + (amount / max) * 1.1 };
    });
  }

  // Analytic tile pick (framework I-2: tiles pick by grid math).
  function pickTileFromPoint(x, z) {
    const col = Math.round(x / TILE_PITCH) + 2;
    const row = Math.round(z / TILE_PITCH) + 2;
    if (col < 0 || col > 4 || row < 0 || row > 4) return null;
    if (Math.abs(x - (col - 2) * TILE_PITCH) > TILE_SIZE / 2 + 0.12) return null;
    if (Math.abs(z - (row - 2) * TILE_PITCH) > TILE_SIZE / 2 + 0.12) return null;
    return row * 5 + col;
  }

  return {
    group, state, effects,
    applyBoard, setGhost, clearGhost,
    setSelectedTile, setSelectedMiner, setEmissiveLift,
    update, emitters, pickTileFromPoint,
    rigIndexOf(id) {
      let i = 0;
      for (const key of rigs.keys()) { if (key === id) return i; i += 1; }
      return -1;
    },
    minerAtRigIndex(idx) {
      let i = 0;
      for (const key of rigs.keys()) { if (i === idx) return key; i += 1; }
      return null;
    },
    get rigsMesh() { return rigsMesh; },
    get tilesMesh() { return tilesMesh; },
    get stacksMesh() { return stacksMesh; },
    get ghostVisible() { return ghostScores != null; },
  };
}
