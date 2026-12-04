// quarry-check.mjs — ORE Quarry determinism suite.
//
// Proves the title-level laws the build stands on:
//   1. Fixture playback determinism: for every fixture round, the
//      adapter → pit playback lands exactly on the round's own
//      authoritative close values (total deployed, winning tile,
//      winning-tile amount) — the contract's ground truth, not a
//      second implementation's opinion.
//   2. Scrub law (DET-2 at title level): the event prefix a scrub
//      returns equals the prefix straight playback emits to the
//      same position — same seqs, same folded totals.
//   3. Livery determinism (X-6): derive twice → identical; the 24
//      fixture miners get 24 distinct primaries.
//   4. Ghost model determinism: same round → same scores, twice.
//   5. When the platform tree is present (post-merge), the same
//      playback folded through the framework's own board fold
//      agrees with the pit's visual state, tile for tile.
//
// Run: node tools/quarry-check.mjs   (exit 1 on any failure)

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { toBoardEvent, ghostScoresForRound } from '../src/feed/adapter.js';
import { createPlayer } from '../src/feed/player.js';
import { createPit } from '../src/scene/pit.js';
import { deriveLivery } from '../src/scene/livery.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
const miners = load('fixtures/miners.json');
const ROUND_FILES = [
  'fixtures/rounds/round-ordinary-1.json',
  'fixtures/rounds/round-ordinary-2.json',
  'fixtures/rounds/round-ordinary-3.json',
  'fixtures/rounds/round-crowded.json',
  'fixtures/rounds/round-motherlode.json',
].map((p) => load(p));

let failures = 0;
function check(name, ok, detail = '') {
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? ' — ' + detail : ''));
  if (!ok) failures += 1;
}

// --- 1. Playback vs the contract's own close values -------------------------
for (const events of ROUND_FILES) {
  const pit = createPit({});
  const roundId = events[0].round;
  let close = null, motherlode = null;
  for (const e of events) {
    if (e.kind === 'round_close') close = e;
    if (e.kind === 'motherlode') motherlode = e;
    const boardEvent = toBoardEvent(e);
    if (boardEvent) pit.applyBoard(boardEvent, { animate: false, miners: e.kind === 'round_open' ? e.miners : null });
  }
  const tiles = pit.state.tiles;
  const total = tiles.reduce((s, t) => s + t.amount, 0);
  check('round ' + roundId + ' total == close total',
    total === close.total_deployed_lamports, total + ' vs ' + close.total_deployed_lamports);
  check('round ' + roundId + ' winner == close winning_tile',
    pit.state.winner === close.winning_tile, 'pit ' + pit.state.winner + ' vs ' + close.winning_tile);
  check('round ' + roundId + ' winner amount == close',
    tiles[close.winning_tile].amount === close.winning_tile_lamports,
    tiles[close.winning_tile].amount + ' vs ' + close.winning_tile_lamports);
  check('round ' + roundId + ' winner miner count == close',
    tiles[close.winning_tile].miners.size === close.winner_count,
    tiles[close.winning_tile].miners.size + ' vs ' + close.winner_count);
  if (motherlode) {
    check('round ' + roundId + ' motherlode tile == winner',
      motherlode.tile === close.winning_tile && motherlode.amount_ore_atomic === 13100000000000,
      'tile ' + motherlode.tile + ', ' + motherlode.amount_ore_atomic + ' atomic');
  }
}

// --- 2. Scrub law -------------------------------------------------------------
function referenceFold(events) {
  const tiles = new Array(25).fill(0);
  let total = 0;
  for (const e of events) {
    if (e.kind === 'deploy') { tiles[e.tile] += e.amount_lamports; total += e.amount_lamports; }
  }
  return { tiles, total };
}
for (let r = 0; r < ROUND_FILES.length; r++) {
  const rounds = ROUND_FILES.map((events, i) => ({ name: 'r' + i, label: 'r' + i, events }));
  for (const frac of [0.25, 0.5, 0.75]) {
    // Path A: scrub.
    const pa = createPlayer({ rounds, onEvent: () => {} });
    pa.setMode('replay');
    pa.selectRound(r);
    const span = pa.round.spanMs;
    const a = pa.seek(Math.floor(span * frac));
    // Path B: straight playback to the same position.
    const emitted = [];
    const pb = createPlayer({ rounds, onEvent: (e) => emitted.push(e) });
    pb.setMode('replay');
    emitted.push(...pb.selectRound(r).events);
    pb.play();
    let guard = 0;
    const target = Math.floor(span * frac);
    while (pb.positionMs < target && guard++ < 2000) pb.update(Math.min(500, target - pb.positionMs));
    const bEvents = emitted.filter((e) => e.kind !== 'ghost_overlay');
    const aEvents = a.events.filter((e) => e.kind !== 'ghost_overlay');
    const seqsA = aEvents.map((e) => e.seq).join(',');
    const seqsB = bEvents.map((e) => e.seq).join(',');
    const fa = referenceFold(aEvents), fb = referenceFold(bEvents);
    check('scrub law round ' + ROUND_FILES[r][0].round + ' @ ' + frac,
      seqsA === seqsB && fa.total === fb.total && fa.tiles.join(',') === fb.tiles.join(','),
      'events ' + aEvents.length + ' vs ' + bEvents.length + ', totals ' + fa.total + ' vs ' + fb.total);
  }
}

// --- 3. Livery ------------------------------------------------------------------
{
  const primaries = new Set();
  let deterministic = true;
  for (const m of miners) {
    const a = deriveLivery(m.livery_seed);
    const b = deriveLivery(m.livery_seed);
    if (JSON.stringify(a) !== JSON.stringify(b)) deterministic = false;
    primaries.add(a.primary);
  }
  check('livery derive-twice deterministic (24 miners)', deterministic);
  check('livery 24 distinct primaries', primaries.size === 24, primaries.size + ' distinct');
}

// --- 4. Ghost model determinism ---------------------------------------------------
{
  let ok = true;
  for (const events of ROUND_FILES) {
    const rid = events[0].round;
    if (JSON.stringify(ghostScoresForRound(rid)) !== JSON.stringify(ghostScoresForRound(rid))) ok = false;
  }
  check('ghost fixture model deterministic (5 rounds)', ok);
}

// --- 5. Framework fold agreement (when the platform tree is present) --------------
try {
  const { createBoardFold } = await import('../src/platform/facts-board.js');
  const { createStreamBarrier } = await import('../src/platform/stream-barrier.js');
  for (const events of ROUND_FILES) {
    const fold = createBoardFold();
    const barrier = createStreamBarrier({
      settleKinds: ['segment_settle', 'highlight'],
      onEvent: (boardEvent) => fold.apply(boardEvent),
    });
    const pit = createPit({});
    for (const e of events) {
      const boardEvent = toBoardEvent(e);
      if (!boardEvent) continue;
      barrier.ingest(boardEvent);
      pit.applyBoard(boardEvent, { animate: false, miners: e.kind === 'round_open' ? e.miners : null });
    }
    barrier.flushAll();
    const fs = fold.state;
    let agree = Number(fs.total) === pit.state.tiles.reduce((s, t) => s + t.amount, 0);
    for (let i = 0; i < 25 && agree; i++) {
      if (Number(fs.tiles[i].amount) !== pit.state.tiles[i].amount) agree = false;
    }
    check('framework fold == pit state, round ' + events[0].round, agree);
  }
} catch {
  console.log('SKIP  framework fold agreement (platform tree not present on this branch)');
}

console.log(failures === 0 ? '\nQUARRY CHECK: ALL PASS' : '\nQUARRY CHECK: ' + failures + ' FAILURES');
process.exit(failures === 0 ? 0 : 1);
