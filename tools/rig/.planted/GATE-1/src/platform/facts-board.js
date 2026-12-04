// facts-board.js — Seeker Platform Framework
//
// HOLE ANSWERED: D-5 (second half) — the facts had no non-GL floor.
// If WebGL is unavailable at boot, or the context dies mid-session
// (gl-guard.js), the title must still be able to SHOW THE BOARD: the
// round, the per-tile totals, the winner. That rendering needs zero
// GPU, zero dependencies, and zero trust in the strings it displays —
// every display string is written via textContent, never markup
// (hole X-5's injection rule, applied here first).
//
// Two pieces:
//   createBoardFold()  — a pure fold over the title's event stream
//                        producing board state { segment, tiles,
//                        total, winner, ... }. At settlement the fold
//                        SNAPS to the close event's authoritative
//                        totals (hole L-3: detection without repair is
//                        a hole, not a feature).
//   renderFactsBoard() — builds the board into a DOM container using
//                        only createElement / appendChild / textContent
//                        / className / setAttribute, so it runs in any
//                        WebView and under the smoke test's fake DOM.
//
// Product-agnostic: the fold speaks the framework's generic event
// vocabulary — a segment id, a per-event cell index + integer amount,
// a settlement event carrying authoritative totals. The title's feed
// adapter maps its own events onto these shapes (see FRAMEWORK.md).
// No imports.

export const BOARD_EVENT = Object.freeze({
  OPEN: 'segment_open',
  APPLY: 'apply',
  SETTLE: 'segment_settle',
  HIGHLIGHT: 'highlight',
  SNAPSHOT: 'snapshot',
});

// The fold accumulates in BigInt (hole X-7's aggregate residual,
// closed in the stage-2 closure pass): per-field amounts are still
// admitted only inside the safe-integer envelope, but their SUM is
// exact at any size — two in-envelope amounts can no longer round
// silently past 2^53. Exposure is lossless in both directions: a
// total inside the safe range is handed out as the Number it always
// was; past the range it is handed out as the exact BigInt, never as
// a rounded float.
const MAX_SAFE_BIG = 9007199254740991n; // 2^53 − 1
function exposeAmount(v) {
  if (v == null) return null;
  return v <= MAX_SAFE_BIG && v >= -MAX_SAFE_BIG ? Number(v) : v;
}

// createBoardFold({ cells }) — cells = number of board cells (25 for a
// 5×5 board). apply(event) folds one event:
//   { kind:'segment_open', segment }                 → reset the board
//   { kind:'apply', cell, amount, actor? }           → accumulate
//   { kind:'segment_settle', cell, totalAmount,
//     cellAmount, actorCount? }                      → winner + snap
//   { kind:'highlight', cell, amount, label? }       → post-settle mark
//   { kind:'snapshot', tiles: [{tile, amount,
//     actors?}], total? }                            → mid-segment
//     reconciliation (L-3): the snapshot's per-tile totals are
//     authoritative and replace the accumulated ones; winner,
//     settled, and highlight are untouched, and a snapshot never
//     fires effects (the rebuilder applies it with animation
//     suppressed — it is a correction, not an event in the story).
// Amounts are integers in the title's smallest unit; the fold never
// does float arithmetic on them.
export function createBoardFold({ cells = 25 } = {}) {
  let state = freshState(null);

  function freshState(segment) {
    return {
      segment,
      tiles: Array.from({ length: cells }, (_, tile) => ({ tile, amount: 0n, actors: 0 })),
      total: 0n,
      winner: null,
      winnerAmount: null,
      winnerActors: null,
      highlight: null,
      settled: false,
    };
  }

  function snapshot() {
    // Hand out a copy without the fold's private actor sets, with
    // amounts exposed losslessly (Number in-envelope, BigInt past it).
    return {
      segment: state.segment,
      tiles: state.tiles.map((t) => ({ tile: t.tile, amount: exposeAmount(t.amount), actors: t.actors })),
      total: exposeAmount(state.total),
      winner: state.winner,
      winnerAmount: exposeAmount(state.winnerAmount),
      winnerActors: state.winnerActors,
      highlight: state.highlight,
      settled: state.settled,
    };
  }

  return {
    apply(event) {
      if (!event || typeof event !== 'object') return snapshot();
      switch (event.kind) {
        case BOARD_EVENT.OPEN:
          state = freshState(event.segment ?? null);
          break;
        case BOARD_EVENT.APPLY: {
          const cell = event.cell;
          if (!Number.isInteger(cell) || cell < 0 || cell >= cells) break;
          if (!Number.isSafeInteger(event.amount)) break;
          const tile = state.tiles[cell];
          tile.amount += BigInt(event.amount);
          state.total += BigInt(event.amount);
          if (event.actor != null) {
            tile._actors ??= new Set();
            if (!tile._actors.has(event.actor)) {
              tile._actors.add(event.actor);
              tile.actors = (tile._actorBase ?? 0) + tile._actors.size;
            }
          }
          break;
        }
        case BOARD_EVENT.SETTLE: {
          state.settled = true;
          state.winner = Number.isInteger(event.cell) ? event.cell : null;
          // Snap to the settlement's authoritative figures (L-3): the
          // accumulated fold is a cache, the close is the truth.
          if (Number.isSafeInteger(event.totalAmount)) state.total = BigInt(event.totalAmount);
          if (state.winner != null && Number.isSafeInteger(event.cellAmount)) {
            state.tiles[state.winner].amount = BigInt(event.cellAmount);
            state.winnerAmount = BigInt(event.cellAmount);
          }
          if (Number.isInteger(event.actorCount)) state.winnerActors = event.actorCount;
          break;
        }
        case BOARD_EVENT.SNAPSHOT: {
          // Mid-segment reconciliation (L-3): replace the accumulated
          // per-tile totals with the snapshot's authoritative ones.
          // Amounts reconcile EXACTLY; an actors count, when the
          // snapshot carries one, is adopted as the new base and the
          // seen-set restarts from it (a re-apply by an already
          // counted actor can overcount actors until the settle snap
          // — the money never drifts, the headcount is best-effort
          // between snapshots).
          if (Array.isArray(event.tiles)) {
            for (const entry of event.tiles) {
              if (!entry || !Number.isInteger(entry.tile) || entry.tile < 0 || entry.tile >= cells) continue;
              if (!Number.isSafeInteger(entry.amount)) continue;
              const tile = state.tiles[entry.tile];
              tile.amount = BigInt(entry.amount);
              if (Number.isInteger(entry.actors) && entry.actors >= 0) {
                tile._actorBase = entry.actors;
                tile._actors = new Set();
                tile.actors = entry.actors;
              }
            }
          }
          if (Number.isSafeInteger(event.total)) state.total = BigInt(event.total);
          else if (Array.isArray(event.tiles)) {
            state.total = state.tiles.reduce((acc, t) => acc + t.amount, 0n);
          }
          break;
        }
        case BOARD_EVENT.HIGHLIGHT: {
          state.highlight = {
            cell: Number.isInteger(event.cell) ? event.cell : null,
            amount: Number.isSafeInteger(event.amount) ? event.amount : null,
            label: typeof event.label === 'string' ? event.label : null,
          };
          break;
        }
        default:
          break;
      }
      return snapshot();
    },
    reset(segment = null) {
      state = freshState(segment);
      return snapshot();
    },
    get state() {
      return snapshot();
    },
  };
}

// foldEvents(events, opts) — convenience: a whole stream in, state out.
export function foldEvents(events, opts) {
  const fold = createBoardFold(opts);
  for (const event of events ?? []) fold.apply(event);
  return fold.state;
}

// renderFactsBoard(doc, container, state, opts?) — builds DOM under
// `container` (cleared first). opts.formatAmount(amount) → string for
// display (default: thousands-grouped integer). opts.columns for the
// grid (default 5). Returns the root element built.
//
// Structure:
//   <section class="facts-board" data-segment="…">
//     <header>…segment id · total…</header>
//     <div class="facts-board-grid"> 25 × <div class="facts-tile">…</div>
//     <footer> winner / highlight lines, when present </footer>
// All dynamic strings go through textContent. No innerHTML anywhere.
export function renderFactsBoard(doc, container, state, opts = {}) {
  if (!doc || typeof doc.createElement !== 'function') {
    throw new Error('platform/facts-board: renderFactsBoard requires a document-like object');
  }
  if (!container || typeof container.appendChild !== 'function') {
    throw new Error('platform/facts-board: renderFactsBoard requires a container element');
  }
  const format = typeof opts.formatAmount === 'function'
    ? opts.formatAmount
    : (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const columns = opts.columns ?? 5;

  while (container.firstChild) container.removeChild(container.firstChild);

  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  };

  const root = el('section', 'facts-board');
  if (state.segment != null) root.setAttribute('data-segment', String(state.segment));

  const header = el('header', 'facts-board-header');
  header.appendChild(el('span', 'facts-board-segment',
    state.segment != null ? 'Round ' + state.segment : 'Board'));
  header.appendChild(el('span', 'facts-board-total', 'Total ' + format(state.total)));
  root.appendChild(header);

  const grid = el('div', 'facts-board-grid');
  grid.setAttribute('data-columns', String(columns));
  for (const tile of state.tiles) {
    const cell = el('div', 'facts-tile' + (state.winner === tile.tile ? ' facts-tile-winner' : ''));
    cell.setAttribute('data-tile', String(tile.tile));
    cell.appendChild(el('span', 'facts-tile-index', tile.tile));
    cell.appendChild(el('span', 'facts-tile-amount', format(tile.amount)));
    cell.appendChild(el('span', 'facts-tile-actors', tile.actors + (tile.actors === 1 ? ' miner' : ' miners')));
    grid.appendChild(cell);
  }
  root.appendChild(grid);

  if (state.settled && state.winner != null) {
    const footer = el('footer', 'facts-board-footer');
    let line = 'Winner: tile ' + state.winner;
    if (state.winnerAmount != null) line += ' · ' + format(state.winnerAmount);
    if (state.winnerActors != null) line += ' · ' + state.winnerActors + ' miners';
    footer.appendChild(el('span', 'facts-board-winner', line));
    if (state.highlight) {
      const hl = el('span', 'facts-board-highlight',
        (state.highlight.label ?? 'Highlight') +
        (state.highlight.amount != null ? ': ' + format(state.highlight.amount) : ''));
      footer.appendChild(hl);
    }
    root.appendChild(footer);
  }

  container.appendChild(root);
  return root;
}
