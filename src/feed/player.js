// player.js — ORE Quarry fixture event player.
//
// Stands in for the live poller stream and the HAUNT replay engine
// behind one transport, because FEED_CONTRACT.md gives both the same
// vocabulary: a player emits contract events in recorded order, and
// the scene downstream cannot tell which tenant is feeding it.
//
//   LIVE mode   — loops every fixture round back to back at recorded
//                 pacing (the pit as a screen you leave on). Ghost
//                 overlays are injected at fixed progress points of
//                 each round, pre-settlement, per the contract's
//                 ghost form.
//   REPLAY mode — one recorded round under transport control: play,
//                 pause, speed, and scrub. Scrubbing obeys the
//                 framework's scrub law (X-9): state at position t is
//                 the fold of the event prefix ≤ t, recomputed —
//                 seek() hands the caller that prefix and the caller
//                 re-folds it with animation suppressed.
//
// The player owns no state fold; it is a clock and a cursor. All
// state lives downstream (validator → barrier → fold), which is
// what makes pause/resume and scrub safe to implement up here.

import { ghostOverlayEvent } from './adapter.js';

const GHOST_FRACTIONS = [0.04, 0.45, 0.8];
const LIVE_GAP_MS = 6000; // a breath between rounds on the live loop

function prepareRound(raw) {
  const events = [...raw.events].sort((a, b) => (a.t - b.t) || (a.seq - b.seq));
  const t0 = events[0]?.t ?? 0;
  const close = events.find((e) => e.kind === 'round_close');
  const last = events[events.length - 1];
  return {
    name: raw.name,
    events,
    t0,
    spanMs: Math.max(1, (last?.t ?? t0) - t0),
    closeT: close?.t ?? (last?.t ?? t0),
    roundId: events[0]?.round ?? null,
    ghostAt: GHOST_FRACTIONS.map((f) => Math.floor(((last?.t ?? t0) - t0) * f)),
  };
}

export function createPlayer({ rounds, onEvent } = {}) {
  const prepared = (rounds ?? []).map(prepareRound);
  const emit = typeof onEvent === 'function' ? onEvent : () => {};

  let mode = 'live';
  let roundIndex = 0;
  let positionMs = 0;      // offset within the current round (may exceed spanMs inside the live gap)
  let cursor = 0;          // next event index to emit in the current round
  let ghostCursor = 0;     // next ghost injection index in the current round
  let playing = true;
  let speed = 1;
  let loopReplay = false;

  function current() { return prepared[roundIndex] ?? null; }

  function emitDue() {
    const round = current();
    if (!round) return;
    while (cursor < round.events.length) {
      const e = round.events[cursor];
      if (e.t - round.t0 > positionMs) break;
      cursor += 1;
      emit(e);
    }
    while (ghostCursor < round.ghostAt.length) {
      const at = round.ghostAt[ghostCursor];
      if (at > positionMs) break;
      ghostCursor += 1;
      emit(ghostOverlayEvent(round.roundId, round.t0 + at, round.closeT));
    }
  }

  function enterRound(index, pos = 0) {
    roundIndex = ((index % prepared.length) + prepared.length) % prepared.length;
    positionMs = pos;
    cursor = 0;
    ghostCursor = 0;
    const round = current();
    if (round) {
      while (cursor < round.events.length && round.events[cursor].t - round.t0 <= pos) cursor += 1;
      while (ghostCursor < round.ghostAt.length && round.ghostAt[ghostCursor] <= pos) ghostCursor += 1;
    }
  }

  return {
    // Advance playback by dtMs of *player* time (already scaled by
    // the caller's clock discipline). Emits every event that comes
    // due, in order.
    update(dtMs) {
      if (!playing || !(dtMs > 0) || prepared.length === 0) return;
      let remaining = dtMs * speed;
      while (remaining > 0) {
        const round = current();
        if (!round) return;
        const horizon = mode === 'live' ? round.spanMs + LIVE_GAP_MS : round.spanMs;
        const step = Math.min(remaining, horizon - positionMs);
        positionMs += step;
        remaining -= step;
        emitDue();
        if (positionMs >= horizon) {
          if (mode === 'live') {
            enterRound(roundIndex + 1, 0);
          } else if (loopReplay) {
            enterRound(roundIndex, 0);
          } else {
            playing = false;
            positionMs = round.spanMs;
            return;
          }
        }
        if (step <= 0) return; // safety: never spin
      }
    },
    // Scrub: returns { events, ghost } — the event prefix ≤ offsetMs
    // for the caller to re-fold suppressed, plus the ghost overlay
    // in force at that position (null when none has been injected or
    // the round has closed by then). Playback continues from the
    // scrub point with the cursor rewound to match.
    seek(offsetMs) {
      const round = current();
      if (!round) return { events: [], ghost: null };
      const pos = Math.max(0, Math.min(round.spanMs, offsetMs));
      enterRound(roundIndex, pos);
      const events = round.events.filter((e) => e.t - round.t0 <= pos);
      const closed = events.some((e) => e.kind === 'round_close');
      let ghost = null;
      if (!closed) {
        let latest = -1;
        round.ghostAt.forEach((at, i) => { if (at <= pos) latest = i; });
        if (latest >= 0) ghost = ghostOverlayEvent(round.roundId, round.t0 + round.ghostAt[latest], round.closeT);
      }
      return { events, ghost };
    },
    play() { playing = true; },
    pause() { playing = false; },
    setSpeed(v) { if (v > 0) speed = v; },
    setLoopReplay(v) { loopReplay = !!v; },
    // Select a round (replay transport). Position resets to 0; the
    // caller re-folds from the returned prefix (empty at 0).
    selectRound(index) {
      enterRound(index, 0);
      return this.seek(0);
    },
    setMode(next) {
      if (next !== 'live' && next !== 'replay') return;
      mode = next;
      if (mode === 'live') enterRound(0, 0);
    },
    get mode() { return mode; },
    get playing() { return playing; },
    get speed() { return speed; },
    get roundIndex() { return roundIndex; },
    get roundCount() { return prepared.length; },
    get positionMs() { return positionMs; },
    get round() { return current(); },
    get rounds() { return prepared; },
  };
}
