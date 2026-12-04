// stream-barrier.js — Seeker Platform Framework
//
// HOLE ANSWERED: L-2 — a settlement event can arrive before the events
// it settles. Per-event amounts are commutative for sums, but a settle
// is not commutative with anything: erupt on arrival over a board with
// a gap in it and the climax fires over missing money — a wrong fact
// at the loudest moment.
//
// THE BARRIER: settlement-class events are HELD until the segment's
// seq is contiguous through the settle's own seq (every earlier event
// of the segment has been seen). Ordinary events flow through
// immediately (and fill gaps, releasing held settles in seq order).
// The wait is BOUNDED: after timeoutMs (monotonic clock), a held
// settle is delivered anyway — flagged degraded, with the missing
// seqs named — and the barrier records the segment as settled
// incompletely. Never a silent early eruption; never an infinite
// hold; the incomplete state is a state, spoken aloud.
//
// Also in this file: createFeedWatchdog (hole X-4) — the framework,
// not the feed, owns the death of anything time-lived on the stream
// (a model overlay, a "live" badge): after timeoutMs of total stream
// silence the watchdog fires, whatever the adapter believes.
//
// Generic vocabulary (X-2): segments and cursors, not rounds. Events
// are any objects with { segment, seq, kind }. Timers and clock are
// injectable for the rig. No imports.

export const SETTLEMENT_KINDS = Object.freeze(['segment_settle', 'highlight']);

export function createStreamBarrier(options = {}) {
  const settleKinds = new Set(options.settleKinds ?? SETTLEMENT_KINDS);
  const timeoutMs = options.timeoutMs ?? 1500;
  const deliver = typeof options.onEvent === 'function' ? options.onEvent : () => {};
  const onDegraded = typeof options.onDegraded === 'function' ? options.onDegraded : null;
  const setTimer = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimeout ?? ((id) => clearTimeout(id));

  // Per-segment state: seen seqs, highest contiguous seq, held settles.
  const segments = new Map();
  const degradedSegments = [];

  function segState(segment) {
    let s = segments.get(segment);
    if (!s) {
      s = { seen: new Set(), contiguous: -1, held: [], timer: null, settledIncomplete: false };
      segments.set(segment, s);
    }
    return s;
  }

  function missingThrough(s, seq) {
    const missing = [];
    for (let i = 0; i < seq; i++) if (!s.seen.has(i)) missing.push(i);
    return missing;
  }

  function armTimer(segment, s) {
    if (s.timer != null || s.held.length === 0) return;
    s.timer = setTimer(() => {
      s.timer = null;
      flush(segment, /* timedOut */ true);
    }, timeoutMs);
  }

  function disarmTimer(s) {
    if (s.timer != null) { clearTimer(s.timer); s.timer = null; }
  }

  function flush(segment, timedOut) {
    const s = segments.get(segment);
    if (!s || s.held.length === 0) return;
    s.held.sort((a, b) => a.seq - b.seq);
    const ready = [];
    const stillHeld = [];
    for (const event of s.held) {
      const missing = missingThrough(s, event.seq);
      if (missing.length === 0) {
        ready.push({ event, meta: { degraded: false, missing: [] } });
      } else if (timedOut) {
        ready.push({ event, meta: { degraded: true, missing } });
      } else {
        stillHeld.push(event);
      }
    }
    s.held = stillHeld;
    if (s.held.length === 0) disarmTimer(s);
    for (const { event, meta } of ready) {
      if (meta.degraded) {
        s.settledIncomplete = true;
        degradedSegments.push({ segment, seq: event.seq, missing: meta.missing });
        if (onDegraded) onDegraded({ segment, seq: event.seq, missing: meta.missing });
      }
      deliver(event, meta);
    }
  }

  return {
    // Returns 'delivered' | 'held' | 'duplicate'.
    ingest(event) {
      if (!event || typeof event.seq !== 'number') return 'duplicate';
      const segment = event.segment ?? null;
      const s = segState(segment);
      if (s.seen.has(event.seq)) return 'duplicate';
      s.seen.add(event.seq);
      while (s.seen.has(s.contiguous + 1)) s.contiguous += 1;

      // A new segment opening elsewhere retires any segment still
      // holding settles: the stream has moved on — flush degraded
      // rather than hold a dead segment's climax forever.
      if (event.kind === 'segment_open') {
        for (const [other, os] of segments) {
          if (other !== segment && os.held.length > 0) flush(other, /* timedOut */ true);
        }
      }

      if (settleKinds.has(event.kind)) {
        const missing = missingThrough(s, event.seq);
        if (missing.length === 0) {
          deliver(event, { degraded: false, missing: [] });
          flush(segment, false); // a later held settle may now be whole
          return 'delivered';
        }
        s.held.push(event);
        armTimer(segment, s);
        return 'held';
      }

      deliver(event, { degraded: false, missing: [] });
      flush(segment, false); // this event may complete a held settle
      return 'delivered';
    },
    // Force every held settle out now (segment end, shutdown).
    flushAll() {
      for (const segment of [...segments.keys()]) flush(segment, /* timedOut */ true);
    },
    get state() {
      let holding = 0;
      for (const s of segments.values()) holding += s.held.length;
      return {
        holding,
        degradedSegments: degradedSegments.map((d) => ({ ...d })),
        segments: [...segments.entries()].map(([segment, s]) => ({
          segment,
          contiguous: s.contiguous,
          held: s.held.length,
          settledIncomplete: s.settledIncomplete,
        })),
      };
    },
  };
}

// createFeedWatchdog({ timeoutMs, onSilence, setTimeout, clearTimeout })
// Call noteEvent() for every stream event; if none arrives within
// timeoutMs, onSilence fires ONCE (re-armed by the next event). This
// is what kills a stale overlay when the feed dies mid-segment: the
// framework watches the silence, not the adapter's promises.
export function createFeedWatchdog(options = {}) {
  const timeoutMs = options.timeoutMs ?? 10000;
  const onSilence = typeof options.onSilence === 'function' ? options.onSilence : () => {};
  const setTimer = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimeout ?? ((id) => clearTimeout(id));
  let timer = null;
  let silenced = false;

  function arm() {
    disarm();
    timer = setTimer(() => {
      timer = null;
      silenced = true;
      onSilence();
    }, timeoutMs);
  }
  function disarm() {
    if (timer != null) { clearTimer(timer); timer = null; }
  }

  return {
    start() { arm(); return this; },
    noteEvent() {
      silenced = false;
      arm();
    },
    stop() { disarm(); },
    get silenced() { return silenced; },
  };
}
