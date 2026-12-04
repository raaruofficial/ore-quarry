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
});

// createBoardFold({ cells }) — cells = number of board cells (25 for a
// 5×5 board). apply(event) folds one event:
//   { kind:'segment_open', segment }                 → reset the board
//   { kind:'apply', cell, amount, actor? }           → accumulate
//   { kind:'segment_settle', cell, totalAmount,
//     cellAmount, actorCount? }                      → winner + snap
//   { kind:'highlight', cell, amount, label? }       → post-settle mark
// Amounts are integers in the title's smallest unit; the fold never
// does float arithmetic on them.
export function createBoardFold({ cells = 25 } = {}) {
  let state = freshState(null);

  function freshState(segment) {
    return {
      segment,
      tiles: Array.from({ length: cells }, (_, tile) => ({ tile, amount: 0, actors: 0 })),
      total: 0,
      winner: null,
      winnerAmount: null,
      winnerActors: null,
      highlight: null,
      settled: false,
    };
  }

  return {
    apply(event) {
      if (!event || typeof event !== 'object') return state;
      switch (event.kind) {
        case BOARD_EVENT.OPEN:
          state = freshState(event.segment ?? null);
          break;
        case BOARD_EVENT.APPLY: {
          const cell = event.cell;
          if (!Number.isInteger(cell) || cell < 0 || cell >= cells) break;
          if (!Number.isSafeInteger(event.amount)) break;
          const tile = state.tiles[cell];
          tile.amount += event.amount;
          state.total += event.amount;
          if (event.actor != null) {
            tile._actors ??= new Set();
            if (!tile._actors.has(event.actor)) {
              tile._actors.add(event.actor);
              tile.actors = tile._actors.size;
            }
          }
          break;
        }
        case BOARD_EVENT.SETTLE: {
          state.settled = true;
          state.winner = Number.isInteger(event.cell) ? event.cell : null;
          // Snap to the settlement's authoritative figures (L-3): the
          // accumulated fold is a cache, the close is the truth.
          if (Number.isSafeInteger(event.totalAmount)) state.total = event.totalAmount;
          if (state.winner != null && Number.isSafeInteger(event.cellAmount)) {
            state.tiles[state.winner].amount = event.cellAmount;
            state.winnerAmount = event.cellAmount;
          }
          if (Number.isInteger(event.actorCount)) state.winnerActors = event.actorCount;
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
      return state;
    },
    reset(segment = null) {
      state = freshState(segment);
      return state;
    },
    get state() {
      // Hand out a copy without the fold's private actor sets.
      return {
        ...state,
        tiles: state.tiles.map(({ tile, amount, actors }) => ({ tile, amount, actors })),
      };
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
