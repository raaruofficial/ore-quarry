// harness.mjs — stage-2 crack rig: deterministic test doubles (S-0).
//
// Everything here exists so a case can be reproduced to the frame:
//   - frame scripts are exact arrays of frame times (the virtual clock);
//     headless GPU timing is never used as evidence;
//   - fake timers advance only when a case advances them;
//   - the stream player injects named faults from a script;
//   - capability/visibility/context environments are stubs.
//
// No imports from the artifact under test live here — cases wire the
// doubles to the real modules themselves.

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

// ---------------------------------------------------------------------------
// Artifact pinning: sha256 over (relative path + content) of the files
// that make up the artifact under test, sorted by path.
// ---------------------------------------------------------------------------
export function artifactHash(repoRoot) {
  const files = [
    'FEED_CONTRACT.md',
    'src/facts-floor.manifest.json',
    'src/governor/governor.js',
    'tools/check-budgets.mjs',
    ...readdirSync(join(repoRoot, 'src', 'platform'))
      .filter((f) => f.endsWith('.js'))
      .map((f) => 'src/platform/' + f),
  ].sort();
  const hash = createHash('sha256');
  for (const rel of files) {
    hash.update(rel);
    hash.update('\0');
    hash.update(readFileSync(join(repoRoot, rel)));
    hash.update('\0');
  }
  return { hash: hash.digest('hex'), files };
}

export function hashFiles(absPaths) {
  const hash = createHash('sha256');
  for (const p of absPaths) { hash.update(p); hash.update(readFileSync(p)); }
  return hash.digest('hex');
}

// ---------------------------------------------------------------------------
// Fake timers: a manual clock. Timers fire only from advance(), in
// due-time order. now() is the monotonic rig clock.
// ---------------------------------------------------------------------------
export function fakeTimers(startAt = 0) {
  let now = startAt;
  let nextId = 0;
  const queue = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms = 0) {
      const id = ++nextId;
      queue.set(id, { fn, at: now + Math.max(0, ms) });
      return id;
    },
    clearTimeout(id) { queue.delete(id); },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        let best = null;
        for (const [id, t] of queue) {
          if (t.at <= target && (!best || t.at < best.t.at)) best = { id, t };
        }
        if (!best) break;
        now = best.t.at;
        queue.delete(best.id);
        best.t.fn();
      }
      now = target;
    },
    get pending() { return queue.size; },
  };
}

// ---------------------------------------------------------------------------
// Fake DOM (the smoke test's FakeEl pattern, extended with a visibility
// document). textContent never parses markup — which is exactly the
// property the facts board's injection defence relies on.
// ---------------------------------------------------------------------------
export class FakeEl {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.className = '';
    this.attrs = {};
    this._text = '';
    this._listeners = {};
  }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  appendChild(c) { this.children.push(c); return c; }
  removeChild(c) {
    const i = this.children.indexOf(c);
    if (i >= 0) this.children.splice(i, 1);
    return c;
  }
  get firstChild() { return this.children[0] ?? null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener(n, f) { this._listeners[n] = f; }
  removeEventListener(n) { delete this._listeners[n]; }
  fire(n, ev = {}) { this._listeners[n]?.(ev); }
  findAll(tag, out = []) {
    for (const c of this.children) {
      if (c.tagName === tag) out.push(c);
      c.findAll?.(tag, out);
    }
    return out;
  }
}

export function fakeDocument() {
  return { createElement: (t) => new FakeEl(t) };
}

export function fakeVisibilityDocument() {
  const listeners = {};
  return {
    hidden: false,
    createElement: (t) => new FakeEl(t),
    addEventListener(n, f) { listeners[n] = f; },
    removeEventListener(n) { delete listeners[n]; },
    setHidden(hidden) {
      this.hidden = hidden;
      listeners.visibilitychange?.();
    },
  };
}

export function fakeStorage() {
  const mem = new Map();
  return {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
    _mem: mem,
  };
}

export function fakeRenderer() {
  return {
    _pr: 1,
    ratios: [],
    getPixelRatio() { return this._pr; },
    setPixelRatio(v) { this._pr = v; this.ratios.push(v); },
  };
}

export function fakeCanvas() {
  const listeners = {};
  return {
    addEventListener(n, f) { listeners[n] = f; },
    removeEventListener(n) { delete listeners[n]; },
    fire(n, ev = {}) { listeners[n]?.(ev); },
    getContext() { return null; },
  };
}

// ---------------------------------------------------------------------------
// Frame scripts: exact arrays of frame times (ms). A "window of fps f"
// is enough frames of 1000/f to fill windowMs of counted time.
// ---------------------------------------------------------------------------
export function framesOf(dt, count) {
  return Array.from({ length: count }, () => dt);
}

export function windowOfFps(fps, windowMs) {
  // Accumulate whole frames until the window is FULL — a rounded
  // count can sum to just under windowMs in floating point (12 ×
  // 1000/60 = 199.99999999999997 < 200), which drifts the governor's
  // windows one frame against the script and straddles boundaries.
  const dt = 1000 / fps;
  const out = [];
  let sum = 0;
  while (sum < windowMs) { out.push(dt); sum += dt; }
  return out;
}

export function feedFrames(gov, dts, opts) {
  for (const dt of dts) gov.tick(dt, opts);
}

// A governor wired to a step recorder.
export function recordSteps(gov, hooks = {}) {
  const steps = [];
  const userOnStep = hooks.onStep;
  return {
    steps,
    hooks: {
      ...hooks,
      onStep(level, cfg, reason) {
        steps.push({ level, name: cfg.name, reason });
        if (typeof userOnStep === 'function') userOnStep(level, cfg, reason);
      },
    },
  };
}

// Reference percentiles — the rig's own computation, independent of the
// governor's, used to state what a case's frames SHOULD have signalled.
export function refPercentile(values, q) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

export function refP95(values) { return refPercentile(values, 0.95); }
export function refAvg(values) { return values.reduce((a, b) => a + b, 0) / values.length; }

// ---------------------------------------------------------------------------
// Stream player with named fault injection. Events are framework
// vocabulary: { segment, seq, kind, ... }.
// ---------------------------------------------------------------------------
export function segmentStream(segment, { applies = 20, cells = 25, amountBase = 1000, seqBase = 0 } = {}) {
  // Deterministic synthetic segment: open, applies, settle whose
  // authoritative totals are computed from the full apply set. seqs
  // run from seqBase: a stream's seq is global across its segments
  // (the rebuilder dedupes on seq alone; the barrier keys per
  // (segment, seq)).
  const events = [{ segment, seq: seqBase, kind: 'segment_open' }];
  const tiles = new Array(cells).fill(0);
  const actors = new Map();
  let total = 0;
  for (let i = 0; i < applies; i++) {
    const cell = (i * 7) % cells;
    const amount = amountBase + ((i * 137) % 900);
    const actor = 'actor-' + (i % 6);
    tiles[cell] += amount;
    total += amount;
    if (!actors.has(cell)) actors.set(cell, new Set());
    actors.get(cell).add(actor);
    events.push({ segment, seq: seqBase + i + 1, kind: 'apply', cell, amount, actor });
  }
  const winner = tiles.indexOf(Math.max(...tiles));
  events.push({
    segment, seq: seqBase + applies + 1, kind: 'segment_settle',
    cell: winner, totalAmount: total, cellAmount: tiles[winner],
    actorCount: actors.get(winner)?.size ?? 0,
  });
  return events;
}

export const faults = {
  duplicateAll(events, times = 2) {
    const out = [];
    for (const e of events) for (let i = 0; i < times; i++) out.push(e);
    return out;
  },
  dropSeqs(events, seqs) {
    const drop = new Set(seqs);
    return events.filter((e) => !drop.has(e.seq));
  },
  dropEvery(events, n, kinds = ['apply']) {
    let seen = 0;
    return events.filter((e) => {
      if (!kinds.includes(e.kind)) return true;
      seen += 1;
      return seen % n !== 0;
    });
  },
  reorderChunks(events, chunk = 5) {
    const out = [];
    for (let i = 0; i < events.length; i += chunk) {
      out.push(...events.slice(i, i + chunk).reverse());
    }
    return out;
  },
};

// ---------------------------------------------------------------------------
// The ghost, modelled the way the framework contract demands: shown by
// the title, killed by the FRAMEWORK's channels — the settle event,
// the silence watchdog, or monotonic expiry — never by the feed's
// promises and never by wall-clock time.
// ---------------------------------------------------------------------------
export function createGhostModel({ timers, watchdogTimeoutMs = 5000, onKill } = {}) {
  let visible = false;
  let expiryTimer = null;
  const kills = [];
  function kill(reason) {
    if (!visible) return;
    visible = false;
    kills.push(reason);
    if (expiryTimer != null) { timers.clearTimeout(expiryTimer); expiryTimer = null; }
    if (typeof onKill === 'function') onKill(reason);
  }
  return {
    kills,
    show(expiresInMs) {
      visible = true;
      if (expiryTimer != null) timers.clearTimeout(expiryTimer);
      if (expiresInMs != null) {
        expiryTimer = timers.setTimeout(() => kill('monotonic-expiry'), expiresInMs);
      }
    },
    onSegmentSettled() { kill('settle-event'); },
    onFeedSilence() { kill('feed-silence'); },
    get visible() { return visible; },
  };
}

// ---------------------------------------------------------------------------
// The framework's reference spring (P-3's law made concrete): semi-
// implicit Euler, REAL elapsed dt, clamped. No fixed-step assumption.
// Adopters' scene springs follow this pattern; the rig proves the
// pattern stable at both rate profiles.
// ---------------------------------------------------------------------------
export function createReferenceSpring({ stiffness = 90, damping = 14, clampMs = 50 } = {}) {
  let x = 0;
  let v = 0;
  let target = 0;
  let peak = 0;
  return {
    setTarget(t) { target = t; },
    step(dtMs) {
      const dt = Math.min(dtMs, clampMs) / 1000;
      const a = stiffness * (target - x) - damping * v;
      v += a * dt;
      x += v * dt;
      if (x > peak) peak = x;
      return x;
    },
    get x() { return x; },
    get v() { return v; },
    get peak() { return peak; },
    get target() { return target; },
  };
}

// Deep equality for state diffs (DET-2), insensitive to key order.
export function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length) return false;
  return ka.every((k, i) => k === kb[i] && deepEqual(a[k], b[k]));
}

export { relative };
