// livery.js — ORE Quarry rig livery derivation.
//
// A miner's rig must look the same on every client, forever: the
// livery is a pure function of the miner's `livery_seed` (FEED_CONTRACT
// miner display record). This module IS the derivation spec —
// framework law X-6: a deterministic derivation is a versioned spec
// with golden vectors asserted in CI forever (rig case DET-1). Any
// change to the algorithm below is a MAJOR version bump with a
// migration note, never a refactor: bump LIVERY_SPEC.version, keep
// the old derivation reachable under its version, and re-freeze the
// golden vectors in the same commit.
//
// Pure JS, no imports — the stage-2 rig imports this file in node to
// assert the golden vectors, and the scene imports it in the browser.
// Same seed in, same livery out, in both worlds, bit for bit: every
// step below is integer math or IEEE-exact float math on integers
// well inside the safe range.

export const LIVERY_SPEC = Object.freeze({
  name: 'ore-quarry-livery',
  version: 1,
});

// xmur3-style string-free integer hash: fold a 32-bit seed into a
// well-mixed 32-bit state. All arithmetic is Math.imul / unsigned
// shifts — exact on every JS engine.
function mix32(seed) {
  let h = (seed >>> 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x21f0aaad);
  h = Math.imul(h ^ (h >>> 15), 0x735a2d97);
  h ^= h >>> 15;
  return h >>> 0;
}

// mulberry32 — the same PRNG family the fixture generator uses, so
// the estate's deterministic surfaces share one audited generator.
function mulberry32(state) {
  let a = state >>> 0;
  return function next() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// HSL → '#rrggbb'. h in [0,360), s and l in [0,1]. Channel rounding is
// Math.round — identical across engines for these magnitudes.
function hslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  const ch = (v) => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return '#' + ch(r) + ch(g) + ch(b);
}

// deriveLivery(seed) → the rig's full visual identity:
//   hue          — primary hue, degrees [0, 360)
//   primary      — hull colour (hex) — the miner's recognisable colour
//   secondary    — contrasting panel colour (hex)
//   accent       — lamp / beacon colour (hex), always high-luminance
//   pattern      — hull marking index 0..5 (stripe layout the scene
//                  maps to its marking variants)
//   trim         — trim style index 0..2
//   scaleJitter  — rig scale multiplier in [0.92, 1.08], so a crowd
//                  of rigs is not a row of clones
// The draw order below is part of the spec: do not reorder.
export function deriveLivery(seed) {
  const rand = mulberry32(mix32(seed));
  const hue = Math.floor(rand() * 360);                    // draw 1
  const sat = 0.52 + rand() * 0.28;                        // draw 2: 0.52..0.80
  const light = 0.42 + rand() * 0.14;                      // draw 3: 0.42..0.56
  const secondaryHue = (hue + 140 + Math.floor(rand() * 80)) % 360; // draw 4
  const pattern = Math.floor(rand() * 6);                  // draw 5: 0..5
  const trim = Math.floor(rand() * 3);                     // draw 6: 0..2
  const scaleJitter = 0.92 + rand() * 0.16;                // draw 7
  return Object.freeze({
    seed: seed >>> 0,
    hue,
    primary: hslToHex(hue, sat, light),
    secondary: hslToHex(secondaryHue, Math.min(0.85, sat + 0.08), 0.34),
    accent: hslToHex((hue + 40) % 360, 0.95, 0.62),
    pattern,
    trim,
    scaleJitter: Math.round(scaleJitter * 10000) / 10000,
  });
}
