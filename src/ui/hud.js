// hud.js — ORE Quarry DOM layer.
//
// The HUD is the facts' floor representation (facts-floor manifest):
// exact totals, the leader, the winner, and every dossier number
// render here in the DOM at native resolution, at every quality
// tier, whatever the governor does to the canvas. It is also the
// tool layer of concept §1: click a tile → its totals; click a rig
// → its dossier.
//
// UI discipline note: this is a plain HTML/Vite app with a hard
// frame budget, so the HUD controls are hand-built DOM (the
// discipline's plain-HTML clause) on the ORE family's brand tokens
// (index.html). No component library is loaded; nothing here is a
// toast, drawer, or dialog.
//
// Every dynamic string lands via textContent (framework rule X-5):
// a miner handle carrying markup renders as inert text.

import { formatSol, formatOre, formatEvBps } from '../feed/adapter.js';
import { deriveLivery } from '../scene/livery.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = String(text);
  return node;
}

function factRow(parent, label, value) {
  const row = el('div', 'fact-row');
  row.appendChild(el('span', null, label));
  row.appendChild(el('strong', null, value));
  parent.appendChild(row);
  return row;
}

export function createHud(callbacks = {}) {
  const $ = (id) => document.getElementById(id);
  const badge = $('feed-badge');
  const diag = $('diag');
  const factsRound = $('facts-round');
  const factsTotal = $('facts-total');
  const factsLeader = $('facts-leader');
  const factsBanner = $('facts-banner');
  const factsTiles = $('facts-tiles');
  const inspectorBody = $('inspector-body');
  const transport = $('transport');
  const tpRound = $('tp-round');
  const tpPlay = $('tp-play');
  const tpScrub = $('tp-scrub');
  const tpTime = $('tp-time');
  const tpSpeed = $('tp-speed');
  const tpLoop = $('tp-loop');
  const consoleDock = $('console-dock');
  const consoleEv = $('console-ev');
  const csOut = $('cs-out');
  const glBoard = $('gl-board');
  const flashEl = $('flash');
  let scrubbing = false;

  // --- static wiring ---------------------------------------------------
  for (const btn of document.querySelectorAll('#mode-tabs .tab')) {
    btn.addEventListener('click', () => callbacks.onMode?.(btn.dataset.mode));
  }
  const ghostBtn = $('toggle-ghost');
  const consoleBtn = $('toggle-console');
  const ambientBtn = $('toggle-ambient');
  ghostBtn.addEventListener('click', () => callbacks.onToggleGhost?.());
  consoleBtn.addEventListener('click', () => callbacks.onToggleConsole?.());
  ambientBtn.addEventListener('click', () => callbacks.onToggleAmbient?.());
  tpPlay.addEventListener('click', () => callbacks.onPlayPause?.());
  tpRound.addEventListener('change', () => callbacks.onSelectRound?.(Number(tpRound.value)));
  tpSpeed.addEventListener('change', () => callbacks.onSpeed?.(Number(tpSpeed.value)));
  tpLoop.addEventListener('change', () => callbacks.onLoop?.(tpLoop.checked));
  tpScrub.addEventListener('pointerdown', () => { scrubbing = true; });
  tpScrub.addEventListener('pointerup', () => { scrubbing = false; });
  tpScrub.addEventListener('input', () => callbacks.onScrub?.(Number(tpScrub.value) / 1000));
  $('cs-sim').addEventListener('click', () => callbacks.onSimulate?.());

  function setRoundOptions(rounds, selected) {
    while (tpRound.firstChild) tpRound.removeChild(tpRound.firstChild);
    rounds.forEach((r, i) => {
      const opt = el('option', null, r.label);
      opt.value = String(i);
      tpRound.appendChild(opt);
    });
    tpRound.value = String(selected);
  }

  // --- render ------------------------------------------------------------
  function render(snap) {
    // Mode + toggles.
    for (const btn of document.querySelectorAll('#mode-tabs .tab')) {
      btn.classList.toggle('active', btn.dataset.mode === snap.mode);
    }
    ghostBtn.setAttribute('aria-pressed', String(!!snap.ghostEnabled));
    consoleBtn.setAttribute('aria-pressed', String(!!snap.consoleOpen));
    ambientBtn.setAttribute('aria-pressed', String(!!snap.ambient));
    consoleDock.hidden = !snap.consoleOpen;
    transport.hidden = snap.mode !== 'replay';
    badge.textContent = snap.feedSilent
      ? 'FEED SILENT'
      : snap.mode === 'replay' ? 'REPLAY · HAUNT' : 'LIVE · FIXTURE FEED';
    badge.className = 'badge' + (snap.feedSilent ? ' silent' : snap.mode === 'replay' ? ' replay' : '');
    diag.textContent = snap.diag ?? '';

    // Facts panel — from the framework board fold, the facts of record.
    const board = snap.board;
    factsRound.textContent = board.segment != null ? 'Round ' + board.segment : 'Round —';
    factsTotal.textContent = formatSol(board.total);
    let leader = null;
    for (const t of board.tiles) if (!leader || t.amount > leader.amount) leader = t;
    factsLeader.textContent = leader && leader.amount > 0
      ? 'Tile ' + leader.tile + ' · ' + formatSol(leader.amount)
      : '—';
    if (board.settled && board.winner != null) {
      factsBanner.hidden = false;
      factsBanner.className = 'banner' + (board.highlight ? ' motherlode' : '');
      let line = 'Winner: tile ' + board.winner + ' · ' + formatSol(board.winnerAmount ?? 0) +
        ' · ' + (board.winnerActors ?? 0) + ' miners';
      if (board.highlight) line += ' · MOTHERLODE ' + formatOre(board.highlight.amount);
      factsBanner.textContent = line;
    } else {
      factsBanner.hidden = true;
    }
    while (factsTiles.firstChild) factsTiles.removeChild(factsTiles.firstChild);
    const ranked = [...board.tiles].filter((t) => t.amount > 0)
      .sort((a, b) => b.amount - a.amount).slice(0, 5);
    for (const t of ranked) {
      const li = el('li', board.winner === t.tile ? 'winner' : null);
      li.appendChild(el('span', null, 'Tile ' + t.tile));
      li.appendChild(el('span', null, formatSol(t.amount) + ' · ' + t.actors + (t.actors === 1 ? ' miner' : ' miners')));
      li.addEventListener('click', () => callbacks.onPickTile?.(t.tile));
      factsTiles.appendChild(li);
    }

    // Transport.
    if (snap.mode === 'replay' && snap.player) {
      tpPlay.textContent = snap.player.playing ? 'Pause' : 'Play';
      if (!scrubbing) tpScrub.value = String(Math.round((snap.player.positionMs / Math.max(1, snap.player.spanMs)) * 1000));
      tpTime.textContent = (snap.player.positionMs / 1000).toFixed(1) + 's / ' + (snap.player.spanMs / 1000).toFixed(1) + 's';
      if (Number(tpRound.value) !== snap.player.roundIndex) tpRound.value = String(snap.player.roundIndex);
    }

    // Console EV table.
    while (consoleEv.firstChild) consoleEv.removeChild(consoleEv.firstChild);
    if (snap.ghostEnabled && snap.ghost) {
      const rows = Object.entries(snap.ghost)
        .map(([tile, bps]) => ({ tile: Number(tile), bps }))
        .sort((a, b) => b.bps - a.bps).slice(0, 5);
      for (const r of rows) {
        const tileState = board.tiles[r.tile];
        factRow(consoleEv, 'Tile ' + r.tile + ' model EV', formatEvBps(r.bps) + ' · crowd ' + formatSol(tileState?.amount ?? 0));
      }
    } else if (snap.consoleOpen) {
      consoleEv.appendChild(el('p', 'lock-note', 'Ghost layer is off — enable it to see the model\u2019s read on the live round.'));
    }

    renderInspector(snap);
  }

  function renderInspector(snap) {
    while (inspectorBody.firstChild) inspectorBody.removeChild(inspectorBody.firstChild);
    const sel = snap.selected;
    if (!sel) {
      inspectorBody.textContent = 'Tap a tile or a rig to inspect it.';
      return;
    }
    if (sel.type === 'tile') {
      const board = snap.board;
      const t = board.tiles[sel.tile];
      const head = el('div', 'who', 'Tile ' + sel.tile);
      inspectorBody.appendChild(head);
      factRow(inspectorBody, 'Deployed', formatSol(t?.amount ?? 0));
      factRow(inspectorBody, 'Miners', String(t?.actors ?? 0));
      const total = Number(board.total ?? 0);
      const share = total > 0 ? ((Number(t?.amount ?? 0) / total) * 100).toFixed(1) + '%' : '—';
      factRow(inspectorBody, 'Share of board', share);
      if (board.settled) factRow(inspectorBody, 'Outcome', board.winner === sel.tile ? 'WINNER' : '—');
      if (snap.ghostEnabled && snap.ghost && !board.settled) {
        factRow(inspectorBody, 'Model EV (ghost)', formatEvBps(snap.ghost[String(sel.tile)] ?? 10000));
      }
      return;
    }
    if (sel.type === 'miner') {
      const rec = sel.record;
      const head = el('div');
      const livery = deriveLivery(rec?.livery_seed ?? 0);
      const sw = el('span', 'swatch');
      sw.style.background = livery.primary;
      head.appendChild(sw);
      head.appendChild(el('span', 'who', rec?.handle ?? sel.id));
      inspectorBody.appendChild(head);
      if (rec) {
        factRow(inspectorBody, 'Global rank', '#' + rec.global_rank);
        factRow(inspectorBody, 'Lifetime deployed', formatSol(rec.lifetime_deployed_lamports));
        factRow(inspectorBody, 'Lifetime rewards', formatOre(rec.lifetime_rewards_ore_atomic));
      }
      factRow(inspectorBody, 'This round', formatSol(sel.roundTotal ?? 0));
      factRow(inspectorBody, 'Tiles held', sel.tiles?.length ? sel.tiles.join(', ') : '—');
      factRow(inspectorBody, 'Livery', 'pattern ' + livery.pattern + ' · trim ' + livery.trim);
    }
  }

  return {
    render,
    setRoundOptions,
    setSimOutput(text) { csOut.textContent = text ?? ''; },
    setDiag(text) { diag.textContent = text ?? ''; },
    // The strobe-guarded full-screen flash: the app calls this only
    // when the guard admits the flash.
    flash(swing) {
      flashEl.style.transition = 'none';
      flashEl.style.opacity = String(Math.min(0.5, swing * 0.5));
      requestAnimationFrame(() => {
        flashEl.style.transition = 'opacity 260ms linear';
        flashEl.style.opacity = '0';
      });
    },
    showGlBoard(show) { glBoard.hidden = !show; },
    get glBoardInner() { return $('gl-board-inner'); },
  };
}
