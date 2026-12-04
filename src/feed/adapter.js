// adapter.js — ORE Quarry feed adapter.
//
// The title-side half of FEED_CONTRACT.md: it maps contract events
// (round_open / deploy / round_close / motherlode / snapshot) onto the
// framework's generic board vocabulary (segment_open / apply /
// segment_settle / highlight / snapshot) — the same mapping the
// stage-2 rig proves its cases against — and declares the validation
// schemas the framework's validation layer enforces at the boundary.
//
// It also carries the fixture ghost source: in fixture-land the
// NIGHTSHIFT model is a deterministic synthetic function of the round
// id (clearly labelled as such in the HUD). A real model drops in
// behind this same ghost_overlay event shape; nothing downstream
// changes.
//
// Money formatting is integer-only (contract rule: no floats for
// money, ever). SOL strings are built by integer division on
// lamports; ORE strings likewise on atomic units.

export const LAMPORTS_PER_SOL = 1_000_000_000;
export const ATOMIC_PER_ORE = 100_000_000_000;

// Validation schemas for platform/validate.js, one per contract kind.
// money:true pins the field to the safe-integer envelope (X-7).
export const CONTRACT_SCHEMAS = Object.freeze({
  round_open: { fields: {
    round: { type: 'int', required: true, min: 0 },
    board: { type: 'any' },
    opens_at: { type: 'int', required: true, min: 0 },
    miners: { type: 'any' },
  } },
  deploy: { fields: {
    round: { type: 'int', required: true, min: 0 },
    miner: { type: 'string', required: true, maxLength: 128 },
    tile: { type: 'int', required: true, min: 0, max: 24 },
    amount_lamports: { type: 'int', required: true, money: true },
    miner_round_total_lamports: { type: 'int', money: true },
  } },
  round_close: { fields: {
    round: { type: 'int', required: true, min: 0 },
    winning_tile: { type: 'int', required: true, min: 0, max: 24 },
    total_deployed_lamports: { type: 'int', required: true, money: true },
    winner_count: { type: 'int', required: true, min: 0 },
    winning_tile_lamports: { type: 'int', required: true, money: true },
  } },
  motherlode: { fields: {
    round: { type: 'int', required: true, min: 0 },
    tile: { type: 'int', required: true, min: 0, max: 24 },
    amount_ore_atomic: { type: 'int', required: true, money: true },
  } },
  snapshot: { fields: {
    round: { type: 'int', required: true, min: 0 },
    tiles: { type: 'any', required: true },
    total_deployed_lamports: { type: 'int', money: true },
  } },
  ghost_overlay: { fields: {
    round: { type: 'int', required: true, min: 0 },
    tiles: { type: 'any', required: true },
    expires_at: { type: 'int', required: true, min: 0 },
  } },
});

// Contract event → framework board event (or null when the event has
// no board meaning — ghost overlays travel their own channel and are
// routed by kind before this mapping is consulted).
export function toBoardEvent(e) {
  switch (e.kind) {
    case 'round_open':
      return { segment: e.round, seq: e.seq, kind: 'segment_open' };
    case 'deploy':
      return { segment: e.round, seq: e.seq, kind: 'apply', cell: e.tile, amount: e.amount_lamports, actor: e.miner };
    case 'round_close':
      return { segment: e.round, seq: e.seq, kind: 'segment_settle', cell: e.winning_tile, totalAmount: e.total_deployed_lamports, cellAmount: e.winning_tile_lamports, actorCount: e.winner_count };
    case 'motherlode':
      return { segment: e.round, seq: e.seq, kind: 'highlight', cell: e.tile, amount: e.amount_ore_atomic };
    case 'snapshot':
      return {
        segment: e.round, seq: e.seq, kind: 'snapshot',
        tiles: (e.tiles ?? []).map((t) => ({ tile: t.tile, amount: t.deployed_lamports, actors: t.miner_count })),
        total: e.total_deployed_lamports,
      };
    default:
      return null;
  }
}

// Exact decimal rendering of an integer amount — string math only.
function formatUnits(amount, decimals, unit) {
  let v = typeof amount === 'bigint' ? amount : BigInt(Math.trunc(Number(amount) || 0));
  const neg = v < 0n;
  if (neg) v = -v;
  const scale = 10n ** BigInt(decimals);
  const whole = v / scale;
  const frac = v % scale;
  let fracStr = frac.toString().padStart(decimals, '0').replace(/0+$/, '');
  if (fracStr.length > 4) fracStr = fracStr.slice(0, 4); // display trims; the integer of record is untouched
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '-' : '') + grouped + (fracStr ? '.' + fracStr : '') + ' ' + unit;
}

export function formatSol(lamports) { return formatUnits(lamports, 9, 'SOL'); }
export function formatOre(atomic) { return formatUnits(atomic, 11, 'ORE'); }
// Basis points of fair → "104.2% EV" style string, integer math.
export function formatEvBps(bps) {
  const whole = Math.floor(bps / 100);
  const frac = Math.abs(bps % 100);
  return whole + '.' + String(frac).padStart(2, '0') + '%';
}

// --- the fixture ghost source -------------------------------------------
// Deterministic per (round, tile): mulberry32 seeded from a mixed
// hash of the two. Scores are basis points of fair in [8400, 12200]
// — a model that is sometimes keen, sometimes cold, never absurd.
// This is synthetic fixture furniture, NOT a model of record; the
// HUD labels it "fixture model" wherever it shows.
function ghostRand(round, tile) {
  let a = (Math.imul(round ^ 0x85ebca6b, 0xc2b2ae35) ^ Math.imul(tile + 1, 0x27d4eb2f)) >>> 0;
  a = Math.imul(a ^ (a >>> 15), 0x2c1b3c6d);
  a ^= a >>> 12;
  return ((a >>> 0) % 100000) / 100000;
}

export function ghostScoresForRound(round) {
  const tiles = {};
  for (let tile = 0; tile < 25; tile++) {
    tiles[String(tile)] = 8400 + Math.floor(ghostRand(round, tile) * 3800);
  }
  return tiles;
}

// Build one ghost_overlay contract event for a round, expiring at
// the round's close time (event-keyed death first, per framework
// law L-8; the monotonic expiry is the second channel).
export function ghostOverlayEvent(round, t, expiresAt) {
  return {
    v: 1, kind: 'ghost_overlay', round, t, seq: 0,
    tiles: ghostScoresForRound(round), expires_at: expiresAt,
  };
}
