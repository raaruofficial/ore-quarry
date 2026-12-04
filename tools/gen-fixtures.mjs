// Deterministic fixture generator for the ORE Pit.
// mulberry32 PRNG, fixed seed: re-runs are byte-identical (verified by the
// sha256 the script prints). All miners and rounds are SYNTHETIC — invented
// display records in the shape of FEED_CONTRACT.md, never real census data.
//
// Usage: node tools/gen-fixtures.mjs
// Writes: fixtures/miners.json, fixtures/rounds/*.json

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(20261204);
const pick = (n) => Math.floor(rng() * n);
const between = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

// --- miners ---------------------------------------------------------------

const HANDLES = [
  'metronome', 'deep-vein', 'cartographer', 'night-owl', 'pickaxe-poet',
  'slag-heap', 'motherlode-mary', 'quiet-whale', 'tile-twenty-five',
  'dust-devil', 'core-sample', 'lamp-light', 'shaft-singer', 'ore-else',
  'gilded-rat', 'seam-walker', 'cinder-king', 'pebble-pusher', 'vein-reader',
  'hammer-down', 'low-light', 'strike-slip', 'gravel-voice', 'the-surveyor',
];

const miners = HANDLES.map((handle, i) => ({
  id: 'm-' + String(i + 1).padStart(4, '0'),
  handle,
  livery_seed: between(1, 2 ** 31 - 1),
  lifetime_deployed_lamports: between(50, 9000) * 1_000_000,
  lifetime_rewards_ore_atomic: between(0, 2200) * 1_000_000_000,
  global_rank: i + 1,
}));

// --- rounds ---------------------------------------------------------------

function makeRound(roundId, { deploys, motherlodeOreAtomic = 0, crowdTiles = null }) {
  const events = [];
  let seq = 0;
  const t0 = 1733000000000 + (roundId % 100000) * 60000;
  events.push({
    v: 1, kind: 'round_open', round: roundId, t: t0, seq: seq++,
    board: Array.from({ length: 25 }, (_, i) => i), opens_at: t0,
    miners,
  });
  const totals = new Map();
  const tileTotals = new Array(25).fill(0);
  const tileMiners = Array.from({ length: 25 }, () => new Set());
  for (let d = 0; d < deploys; d++) {
    const miner = miners[pick(miners.length)];
    const tile = crowdTiles && rng() < 0.55
      ? crowdTiles[pick(crowdTiles.length)]
      : pick(25);
    const amount = between(1, 90) * 100_000; // 0.0001–0.009 SOL steps
    const running = (totals.get(miner.id) || 0) + amount;
    totals.set(miner.id, running);
    tileTotals[tile] += amount;
    tileMiners[tile].add(miner.id);
    events.push({
      v: 1, kind: 'deploy', round: roundId, t: t0 + 500 + d * 700, seq: seq++,
      miner: miner.id, tile, amount_lamports: amount,
      miner_round_total_lamports: running,
    });
  }
  const winning = tileTotals.indexOf(Math.max(...tileTotals));
  const total = tileTotals.reduce((a, b) => a + b, 0);
  const closeT = t0 + 500 + deploys * 700 + 1000;
  events.push({
    v: 1, kind: 'round_close', round: roundId, t: closeT, seq: seq++,
    winning_tile: winning, total_deployed_lamports: total,
    winner_count: tileMiners[winning].size,
    winning_tile_lamports: tileTotals[winning],
  });
  if (motherlodeOreAtomic > 0) {
    events.push({
      v: 1, kind: 'motherlode', round: roundId, t: closeT + 250, seq: seq++,
      tile: winning, amount_ore_atomic: motherlodeOreAtomic,
    });
  }
  return events;
}

const rounds = [
  { name: 'round-ordinary-1', events: makeRound(700001, { deploys: 38 }) },
  { name: 'round-ordinary-2', events: makeRound(700002, { deploys: 51 }) },
  { name: 'round-ordinary-3', events: makeRound(700003, { deploys: 44 }) },
  { name: 'round-crowded', events: makeRound(700004, { deploys: 210, crowdTiles: [7, 12, 17] }) },
  { name: 'round-motherlode', events: makeRound(700005, { deploys: 96, motherlodeOreAtomic: 131 * 100_000_000_000 }) },
];

// --- write ----------------------------------------------------------------

function writeJson(rel, data) {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  const text = JSON.stringify(data, null, 2) + '\n';
  writeFileSync(path, text);
  const sha = createHash('sha256').update(text).digest('hex');
  console.log(rel + '  sha256:' + sha);
}

writeJson('fixtures/miners.json', miners);
for (const r of rounds) writeJson('fixtures/rounds/' + r.name + '.json', r.events);
console.log('fixtures generated: ' + miners.length + ' miners, ' + rounds.length + ' rounds');
