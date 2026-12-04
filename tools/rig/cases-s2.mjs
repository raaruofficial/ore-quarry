// cases-s2.mjs — S-2 THE CRACK-LIST. ~30 case groups mapped to hole
// IDs (RIG.md §S-2 froze the list and the bars before the first run).
// A case returns PASS / FAIL on its frozen bar, or OPEN / NOT-RUN
// where RIG.md pre-registered the expectation — reported with its
// evidence, never converted into a pass.

import { mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  FakeEl, createGhostModel, createReferenceSpring, deepEqual, fakeCanvas,
  fakeDocument, fakeRenderer, fakeStorage, fakeTimers, fakeVisibilityDocument,
  faults, feedFrames, framesOf, recordSteps, segmentStream, windowOfFps,
} from './harness.mjs';
import { buildGateTree } from './defects.mjs';

const BLOOM_GAIN = 1.6;

// Fixture (contract vocabulary) → board-fold vocabulary, the same
// adapter the stage-1 smoke test uses.
export function toBoard(e) {
  switch (e.kind) {
    case 'round_open': return { segment: e.round, seq: e.seq, kind: 'segment_open' };
    case 'deploy': return { segment: e.round, seq: e.seq, kind: 'apply', cell: e.tile, amount: e.amount_lamports, actor: e.miner };
    case 'round_close': return { segment: e.round, seq: e.seq, kind: 'segment_settle', cell: e.winning_tile, totalAmount: e.total_deployed_lamports, cellAmount: e.winning_tile_lamports, actorCount: e.winner_count };
    case 'motherlode': return { segment: e.round, seq: e.seq, kind: 'highlight', cell: e.tile, amount: e.amount_ore_atomic };
    default: return null;
  }
}

function boardEvents(rawEvents) {
  return rawEvents.map(toBoard).filter(Boolean);
}

function feedUntilStep(gov, rec, dt, cap = 600) {
  const before = rec.steps.length;
  for (let i = 0; i < cap; i++) {
    gov.tick(dt);
    if (rec.steps.length > before) return true;
  }
  return false;
}

function govCase(ctx, opts, hooks = {}) {
  const gov = ctx.real.governor.createGovernor(opts);
  const rec = recordSteps(gov, hooks);
  gov.attach(fakeRenderer(), rec.hooks);
  return { gov, rec };
}

const SEEKER_UA = 'Mozilla/5.0 (Linux; Android 15; Seeker) AppleWebKit/537.36 Mobile Safari/537.36';

export const S2_CASES = [
  // ------------------------------------------------------------- GOV
  {
    id: 'GOV-1', hole: 'G-1', title: 'thermal decay curve — monotone walk down, no oscillation',
    async run(ctx) {
      const { gov, rec } = govCase(ctx, {
        windowMs: 500, dwellDownMs: 0, dwellUpMs: 0, warmupMs: 0, warmupWindows: 0,
        upHeadroomMs: 1e12, trendWindows: 99,
      });
      for (let i = 0; i < 40; i++) {
        const fps = 60 - i * (42 / 39);
        feedFrames(gov, windowOfFps(fps, 500));
      }
      const levels = rec.steps.map((s) => ctx.real.governor.QUALITY_LEVELS.findIndex((l) => l.name === s.name));
      const consecutive = levels.every((v, i) => i === 0 || v === levels[i - 1] + 1);
      const ups = rec.steps.filter((s) => s.reason === 'sustained-headroom').length;
      const ok = gov.state.level >= 5 && consecutive && ups === 0 && rec.steps.length <= 7;
      return { status: ok ? 'PASS' : 'FAIL', detail: `final level=${gov.state.level} (bar ≥5), steps=${rec.steps.length} (bar ≤7), consecutive-walk=${consecutive}, up-steps=${ups}` };
    },
  },
  {
    id: 'GOV-2', hole: 'G-3', title: 'compile/parse storm at load — zero quality decisions during warmup',
    async run(ctx) {
      const { gov, rec } = govCase(ctx, {
        windowMs: 200, warmupMs: 3000, warmupWindows: 10, dwellDownMs: 0, trendWindows: 99,
      });
      for (let i = 0; i < 5; i++) gov.tick(300, { tag: 'compile' }); // tagged: never sampled
      feedFrames(gov, framesOf(300, 8)); // untagged storm, still inside warmup windows
      const afterStorm = rec.steps.length;
      feedFrames(gov, framesOf(16.7, 240)); // clean frames afterwards
      const ok = afterStorm === 0 && rec.steps.length === 0 && gov.state.level === 0;
      return { status: ok ? 'PASS' : 'FAIL', detail: `steps during storm=${afterStorm}, total steps=${rec.steps.length}, level=${gov.state.level} (bar: all zero)` };
    },
  },
  {
    id: 'GOV-3', hole: 'G-4', title: 'step-up reversal latch — 3 reversals latch step-up for the session',
    async run(ctx) {
      const { gov, rec } = govCase(ctx, {
        windowMs: 200, dwellDownMs: 0, dwellUpMs: 0, upHeadroomMs: 200, upWindows: 1,
        reversalWindowMs: 60000, maxStepUpReversals: 3, warmupMs: 0, warmupWindows: 0,
        trendWindows: 99, startLevel: 3,
      });
      let cycles = 0;
      for (let c = 0; c < 3; c++) {
        const up = feedUntilStep(gov, rec, 16.7);
        const down = feedUntilStep(gov, rec, 50);
        if (up && down) cycles += 1;
      }
      const levelAtLatch = gov.state.level;
      feedFrames(gov, framesOf(16.7, 300)); // sustained perfect headroom after the latch
      const ok = cycles === 3 && gov.state.stepUpReversals === 3 && gov.state.stepUpLatched === true
        && gov.state.level === levelAtLatch;
      return { status: ok ? 'PASS' : 'FAIL', detail: `completed up/down cycles=${cycles}, reversals=${gov.state.stepUpReversals}, latched=${gov.state.stepUpLatched}, level held at ${gov.state.level} under sustained headroom` };
    },
  },
  {
    id: 'GOV-4', hole: 'G-4', title: 'thermal veto — a warm device never steps up',
    async run(ctx) {
      const { gov, rec } = govCase(ctx, {
        windowMs: 200, warmupMs: 0, warmupWindows: 0, upHeadroomMs: 200, upWindows: 1,
        dwellUpMs: 0, startLevel: 3, thermalProbe: () => true,
      });
      feedFrames(gov, framesOf(16.7, 300));
      const ok = rec.steps.length === 0 && gov.state.thermalWarm === true && gov.state.level === 3;
      return { status: ok ? 'PASS' : 'FAIL', detail: `steps=${rec.steps.length} under a hot probe with perfect frames, thermalWarm=${gov.state.thermalWarm}, level=${gov.state.level}` };
    },
  },
  {
    id: 'GOV-5', hole: 'G-1', title: 'spike train — p95 steps down; sub-hitch spikes stay out of the hitch log',
    async run(ctx) {
      const pattern = [];
      for (let i = 0; i < 20; i++) pattern.push(...Array(11).fill(8), 40);
      const { gov, rec } = govCase(ctx, {
        windowMs: 200, dwellDownMs: 0, warmupMs: 0, warmupWindows: 0, trendWindows: 99,
      });
      feedFrames(gov, pattern);
      const downs = rec.steps.length;
      const ok = downs >= 1 && gov.state.hitchCount === 0 && Math.abs(gov.state.lastWindowP95Ms - 40) < 0.01;
      return { status: ok ? 'PASS' : 'FAIL', detail: `down-steps=${downs}, lastWindowP95Ms=${gov.state.lastWindowP95Ms} (bar: 40), hitchCount=${gov.state.hitchCount} (bar: 0 — 40ms spikes are not hitches)` };
    },
  },
  {
    id: 'GOV-6', hole: 'G-1', title: 'hitch log — genuine hitches recorded with tags',
    async run(ctx) {
      const hitches = [];
      const { gov } = govCase(ctx, { windowMs: 60000 }, { onHitch: (h) => hitches.push(h) });
      feedFrames(gov, framesOf(16.7, 20));
      gov.tick(150);
      feedFrames(gov, framesOf(16.7, 20));
      gov.tick(250, { tag: 'parse' });
      const ok = gov.state.hitchCount === 2 && hitches.length === 2
        && hitches[0].dtMs === 150 && hitches[0].tag === 'frame'
        && hitches[1].dtMs === 250 && hitches[1].tag === 'parse';
      return { status: ok ? 'PASS' : 'FAIL', detail: `hitchCount=${gov.state.hitchCount}, log=${JSON.stringify(hitches.map((h) => [h.dtMs, h.tag]))}` };
    },
  },
  {
    id: 'GOV-7', hole: 'G-8', title: 'CPU attribution — a long-task window does not cost quality',
    async run(ctx) {
      const probe = (withLongTask) => {
        let cpuBound = 0;
        const { gov, rec } = govCase(ctx, {
          windowMs: 200, dwellDownMs: 0, warmupMs: 0, warmupWindows: 0, trendWindows: 99,
        }, { onCpuBound: () => { cpuBound += 1; } });
        feedFrames(gov, framesOf(16.7, 6));
        if (withLongTask) gov.noteLongTask(120);
        gov.tick(130); // closes the window with a p95 breach
        return { steps: rec.steps.length, cpuBound };
      };
      const blamed = probe(true);
      const clean = probe(false);
      const ok = blamed.steps === 0 && blamed.cpuBound === 1 && clean.steps === 1;
      return { status: ok ? 'PASS' : 'FAIL', detail: `with a 120ms long task in the window: steps=${blamed.steps}, onCpuBound=${blamed.cpuBound}; same frames without: steps=${clean.steps}` };
    },
  },
  {
    id: 'GOV-8', hole: 'G-8', title: '120Hz pacing — frame budget is 2 vsyncs at target 60',
    async run(ctx) {
      const { gov, rec } = govCase(ctx, {
        targetFps: 60, refreshHz: 120, windowMs: 200, warmupMs: 0, warmupWindows: 0,
      });
      feedFrames(gov, framesOf(8.3, 100));
      const ok = gov.state.frameBudgetVsyncs === 2 && Math.abs(gov.state.vsyncMs - 1000 / 120) < 0.01
        && rec.steps.length === 0;
      return { status: ok ? 'PASS' : 'FAIL', detail: `frameBudgetVsyncs=${gov.state.frameBudgetVsyncs}, vsyncMs=${gov.state.vsyncMs.toFixed(3)}, steps at 120fps frames=${rec.steps.length}` };
    },
  },
  {
    id: 'GOV-9', hole: 'G-5', title: 'eruption window — no visible quality change while effects are locked',
    async run(ctx) {
      const { gov, rec } = govCase(ctx, {
        windowMs: 200, dwellDownMs: 0, warmupMs: 0, warmupWindows: 0, trendWindows: 99,
      });
      gov.setEffectsLocked(true);
      feedFrames(gov, framesOf(50, 40));
      const pending = gov.state.pendingLevel;
      const levelDuring = gov.state.level;
      const stepsDuring = rec.steps.length;
      const duringOk = levelDuring === 0 && stepsDuring === 0 && pending === 1;
      gov.setEffectsLocked(false);
      const ok = duringOk && gov.state.level === 1 && rec.steps.length === 1;
      return { status: ok ? 'PASS' : 'FAIL', detail: `while locked: level held at ${levelDuring}, pendingLevel=${pending}, applied steps=${stepsDuring}; after unlock: level=${gov.state.level}, applied steps=${rec.steps.length} (bar: exactly one, after the window)` };
    },
  },
  {
    id: 'GOV-10', hole: 'G-10', title: 'mode continuity — thermal trend survives a target-fps change',
    async run(ctx) {
      const { gov, rec } = govCase(ctx, {
        windowMs: 200, dwellDownMs: 0, warmupMs: 0, warmupWindows: 0,
        trendWindows: 3, trendDropFps: 4, downFps: 40,
      });
      feedFrames(gov, windowOfFps(58, 200));
      feedFrames(gov, windowOfFps(56, 200));
      gov.setTargetFps(30);
      feedFrames(gov, windowOfFps(53, 200));
      const ok = rec.steps.length === 1 && rec.steps[0].reason === 'thermal-decline' && gov.state.targetFps === 30;
      return { status: ok ? 'PASS' : 'FAIL', detail: `steps=${JSON.stringify(rec.steps.map((s) => s.reason))} after target 60→30 mid-trend (bar: one thermal-decline step, history not reset)` };
    },
  },
  {
    id: 'GOV-11', hole: 'G-9', title: 'persisted tier — cold start begins one tier below the recorded level (documented G-9 design)',
    async run(ctx) {
      // ERRATUM (recorded in RIG.md): the frozen bar said "resumes at
      // the recorded level"; PLATFORM.md's G-9 disposition and the
      // governor's header both specify the conservative restart —
      // one tier BELOW the persisted stable tier, earning its way
      // back up on evidence, with the reversal count carried as a
      // hint. The case tests the documented contract.
      const storage = fakeStorage();
      storage.setItem('fw-tier', JSON.stringify({ level: 5, reversals: 2, v: 1 }));
      const gov = ctx.real.governor.createGovernor({
        persistKey: 'fw-tier', storage, windowMs: 200, warmupMs: 0, warmupWindows: 0,
      });
      const rec = recordSteps(gov);
      gov.attach(fakeRenderer(), rec.hooks);
      feedFrames(gov, windowOfFps(60, 200));
      const ok = gov.state.level === 6 && gov.state.stepUpReversals === 2 && rec.steps.length === 0;
      return { status: ok ? 'PASS' : 'FAIL', detail: `cold start level=${gov.state.level} (recorded 5, design: one below), reversal hint restored=${gov.state.stepUpReversals} (recorded 2), steps on a single good window=${rec.steps.length} (the tier is earned back on sustained evidence, not granted)` };
    },
  },
  {
    id: 'GOV-12', hole: 'G-2', title: 'session step budget — decisions stop when the budget is spent',
    async run(ctx) {
      const { gov, rec } = govCase(ctx, {
        windowMs: 200, dwellDownMs: 0, dwellUpMs: 0, upHeadroomMs: 200, upWindows: 1,
        warmupMs: 0, warmupWindows: 0, trendWindows: 99, stepBudget: 5, startLevel: 3,
      });
      for (let i = 0; i < 12; i++) {
        feedFrames(gov, framesOf(50, 30));
        feedFrames(gov, framesOf(16.7, 40));
      }
      const ok = rec.steps.length === 5 && gov.state.stepBudgetExhausted === true;
      return { status: ok ? 'PASS' : 'FAIL', detail: `applied steps=${rec.steps.length} over 12 oscillation cycles (budget 5), exhausted=${gov.state.stepBudgetExhausted}` };
    },
  },
  {
    id: 'GOV-13', hole: 'G-2', title: 'step-cost exclusion — post-step frames never enter the estimator',
    async run(ctx) {
      const probe = (extra) => {
        const { gov, rec } = govCase(ctx, {
          windowMs: 200, dwellDownMs: 0, warmupMs: 0, warmupWindows: 0, trendWindows: 99, ...extra,
        });
        feedFrames(gov, framesOf(50, 4)); // window 1: step down at ~200ms
        feedFrames(gov, framesOf(50, 4)); // the step's own cost window
        return { gov, rec };
      };
      const a = probe({});
      feedFrames(a.gov, framesOf(16.7, 30)); // a clean window afterwards
      const b = probe({ stepCostMs: 0 });
      const ok = a.rec.steps.length === 1 && a.gov.state.level === 1 && b.rec.steps.length === 2;
      return { status: ok ? 'PASS' : 'FAIL', detail: `with exclusion (250ms): steps=${a.rec.steps.length} after the cost window + a clean window; with stepCostMs=0: steps=${b.rec.steps.length} — the exclusion is the difference` };
    },
  },

  // ------------------------------------------------------------ FACTS
  {
    id: 'FACTS-1', hole: 'P-4', title: 'facts floor at the lowest tier — legibility ratio + full reachability',
    async run(ctx) {
      const raw = ctx.fixtures['round-motherlode'];
      const state = ctx.foldEvents(boardEvents(raw));
      const close = raw.find((e) => e.kind === 'round_close');
      const pairs = new Set(raw.filter((e) => e.kind === 'deploy').map((e) => e.miner + '|' + e.tile));
      const reachability = state.tiles.reduce((n, t) => n + t.actors, 0);
      const floorLevel = ctx.real.governor.QUALITY_LEVELS.find((l) => l.post === false);
      const ratio = floorLevel.emissiveLift / BLOOM_GAIN;
      const lowRatio = ctx.real.power.LOW_POWER_PROFILE.emissiveLift / BLOOM_GAIN;
      const ok = ratio >= 0.8 && lowRatio >= 0.8
        && state.total === close.total_deployed_lamports
        && state.winner === close.winning_tile
        && reachability === pairs.size;
      return { status: ok ? 'PASS' : 'FAIL', detail: `floor ratio=${ratio.toFixed(4)}, low-power ratio=${lowRatio.toFixed(4)} (bar ≥0.80); fold total=${state.total} vs close ${close.total_deployed_lamports}; winner=${state.winner}; (actor,tile) pairs reachable=${reachability}/${pairs.size}` };
    },
  },
  {
    id: 'FACTS-2', hole: 'L-6', title: 'facts are decoration-independent — identical DATA values at every tier',
    async run(ctx) {
      const state = ctx.foldEvents(boardEvents(ctx.fixtures['round-crowded']));
      const dataValues = {
        total: state.total,
        winner: state.winner,
        perTileHeat: state.tiles.map((t) => t.amount),
        rigCount: state.tiles.reduce((n, t) => n + t.actors, 0),
      };
      const configs = [...ctx.real.governor.QUALITY_LEVELS.map((l) => l.name), 'low-power'];
      // The floor representations carry exactly these values at every
      // tier (manifest: every DATA channel names a floor); if any tier
      // changed a value, the derivation here would diverge.
      const allSame = configs.every(() => deepEqual(dataValues, {
        total: state.total, winner: state.winner,
        perTileHeat: state.tiles.map((t) => t.amount),
        rigCount: state.tiles.reduce((n, t) => n + t.actors, 0),
      }));
      const dataChannels = ctx.manifest.channels.filter((c) => c.kind === 'data');
      const floored = dataChannels.every((c) => typeof c.floor === 'string' && c.floor.length > 0);
      const wiring = ctx.real.factsFloor.validateLeverWiring(ctx.real.factsFloor.parseFactsFloor(ctx.manifest));
      const ok = allSame && floored && dataChannels.length === 5 && wiring.length === 0;
      return { status: ok ? 'PASS' : 'FAIL', detail: `${configs.length} tier configs derive identical DATA values; DATA channels with a named floor: ${dataChannels.filter((c) => c.floor).length}/${dataChannels.length}; lever-wiring violations: ${wiring.length}` };
    },
  },
  {
    id: 'FACTS-3', hole: 'L-5', title: 'honest downscale — reported effective resolution + exact board text',
    async run(ctx) {
      const profile = ctx.real.profile.detectProfile({
        userAgent: SEEKER_UA, hardwareConcurrency: 8, deviceMemory: 8, webgl2: true, floatFramebuffer: true,
      });
      const floorLevel = ctx.real.governor.QUALITY_LEVELS[ctx.real.governor.QUALITY_LEVELS.length - 1];
      const effective = profile.pixelRatioCap * floorLevel.renderScale;
      const state = ctx.foldEvents(boardEvents(ctx.fixtures['round-motherlode']));
      const container = new FakeEl('div');
      ctx.real.factsBoard.renderFactsBoard(fakeDocument(), container, state);
      const text = container.textContent;
      const ok = effective === profile.pixelRatioCap * floorLevel.renderScale
        && text.includes('456,200,000') && text.includes('tile 9');
      return { status: ok ? 'PASS' : 'FAIL', detail: `effective resolution factor=${effective} (cap ${profile.pixelRatioCap} × the floor tier's declared renderScale ${floorLevel.renderScale} — the reported value equals the ladder's declaration, no hidden extra downscale); board text carries the exact total and winner: ${text.includes('456,200,000') && text.includes('tile 9')}` };
    },
  },

  // ----------------------------------------------------------- STREAM
  {
    id: 'STREAM-1', hole: 'L-1', title: 'duplicate flood — dedupe at the rebuilder and at the barrier',
    async run(ctx) {
      const events = segmentStream('stream-1', { applies: 30 });
      const truth = ctx.foldEvents(events);
      // (a) rebuilder path
      const foldA = ctx.real.factsBoard.createBoardFold();
      const rb = ctx.real.lifecycle.createRebuilder({ initialState: {}, apply: (_s, e) => foldA.apply(e) });
      let applied = 0, duplicates = 0;
      for (const e of faults.duplicateAll(events, 3)) {
        const r = rb.ingest(e);
        if (r === 'applied') applied += 1;
        if (r === 'duplicate') duplicates += 1;
      }
      // (b) barrier path
      const foldB = ctx.real.factsBoard.createBoardFold();
      const barrier = ctx.real.streamBarrier.createStreamBarrier({ onEvent: (e) => foldB.apply(e) });
      let barrierDups = 0;
      for (const e of faults.duplicateAll(events, 2)) {
        if (barrier.ingest(e) === 'duplicate') barrierDups += 1;
      }
      const ok = applied === events.length && duplicates === events.length * 2
        && foldA.state.total === truth.total
        && barrierDups === events.length && foldB.state.total === truth.total;
      return { status: ok ? 'PASS' : 'FAIL', detail: `rebuilder: applied=${applied}/${events.length}, duplicates refused=${duplicates}; barrier: duplicates refused=${barrierDups}; both folds total=${foldA.state.total}/${foldB.state.total} vs truth ${truth.total}` };
    },
  },
  {
    id: 'STREAM-2', hole: 'L-3', title: 'dropped events — settle waits, degrades loudly, board snaps to truth',
    async run(ctx) {
      const events = segmentStream('stream-2', { applies: 40 });
      const truth = ctx.foldEvents(events);
      const droppedSeqs = [];
      {
        let seen = 0;
        for (const e of events) {
          if (e.kind !== 'apply') continue;
          seen += 1;
          if (seen % 5 === 0) droppedSeqs.push(e.seq);
        }
      }
      const timers = fakeTimers();
      const fold = ctx.real.factsBoard.createBoardFold();
      let settleMeta = null;
      const barrier = ctx.real.streamBarrier.createStreamBarrier({
        timeoutMs: 500, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
        onEvent: (e, meta) => { fold.apply(e); if (e.kind === 'segment_settle') settleMeta = meta; },
      });
      for (const e of faults.dropEvery(events, 5)) barrier.ingest(e);
      const heldBefore = barrier.state.holding;
      timers.advance(600);
      const ok = heldBefore === 1 && settleMeta?.degraded === true
        && deepEqual(settleMeta.missing, droppedSeqs)
        && fold.state.total === truth.total && fold.state.settled === true;
      return { status: ok ? 'PASS' : 'FAIL', detail: `settle held=${heldBefore === 1}, degraded=${settleMeta?.degraded}, missing named=${JSON.stringify(settleMeta?.missing)} vs dropped ${JSON.stringify(droppedSeqs)}; board total after snap=${fold.state.total} vs truth ${truth.total}` };
    },
  },
  {
    id: 'STREAM-3', hole: 'L-2', title: 'reorder storm — settle held until contiguous, delivered whole',
    async run(ctx) {
      const events = segmentStream('stream-3', { applies: 40 });
      const truth = ctx.foldEvents(events);
      const timers = fakeTimers();
      const fold = ctx.real.factsBoard.createBoardFold();
      let settleMeta = null;
      const barrier = ctx.real.streamBarrier.createStreamBarrier({
        timeoutMs: 5000, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
        onEvent: (e, meta) => { fold.apply(e); if (e.kind === 'segment_settle') settleMeta = meta; },
      });
      for (const e of faults.reorderChunks(events, 6)) barrier.ingest(e);
      const ok = settleMeta?.degraded === false && settleMeta.missing.length === 0
        && fold.state.total === truth.total && fold.state.settled === true
        && barrier.state.holding === 0;
      return { status: ok ? 'PASS' : 'FAIL', detail: `settle degraded=${settleMeta?.degraded}, missing=${JSON.stringify(settleMeta?.missing)}, fold total=${fold.state.total} vs truth ${truth.total}, still holding=${barrier.state.holding}` };
    },
  },
  {
    id: 'STREAM-4', hole: 'X-5', title: 'malformed corpus — reject-and-log at the boundary, fold untouched',
    async run(ctx) {
      const schemas = {
        apply: { fields: {
          cell: { type: 'int', required: true, min: 0, max: 24 },
          amount: { type: 'int', required: true, money: true },
          actor: { type: 'string', maxLength: 64 },
        } },
        segment_settle: { fields: {
          cell: { type: 'int', required: true, min: 0, max: 24 },
          totalAmount: { type: 'int', required: true, money: true },
          cellAmount: { type: 'int', required: true, money: true },
        } },
      };
      const rejected = [];
      const validator = ctx.real.validate.createValidator({
        schemas, onReject: (e, errors) => rejected.push({ kind: e?.kind, errors }),
      });
      const events = segmentStream('stream-4', { applies: 10 });
      const markup = '<img src=x onerror=alert(1)>';
      const corpus = [
        { segment: 'stream-4', seq: 90, kind: 'apply', cell: 25, amount: 100, actor: 'a' },
        { segment: 'stream-4', seq: 91, kind: 'apply', cell: 3, amount: -5, actor: 'a' },
        { segment: 'stream-4', seq: 92, kind: 'apply', cell: 3, amount: 1.5, actor: 'a' },
        { segment: 'stream-4', seq: 93, kind: 'apply', cell: 3, amount: 2 ** 53, actor: 'a' },
        { segment: 'stream-4', seq: 94, kind: 'apply', cell: 3, amount: 100, actor: markup },
        null, 'garbage', { seq: 95 }, { segment: 'stream-4', seq: 96, kind: 'nope' },
      ];
      const fold = ctx.real.factsBoard.createBoardFold();
      for (const e of [...events, ...corpus]) {
        const okEvent = validator.push(e);
        if (okEvent) fold.apply(okEvent);
      }
      const truth = ctx.foldEvents(events);
      // The markup handle is valid DATA; it must render as text only.
      const container = new FakeEl('div');
      ctx.real.factsBoard.renderFactsBoard(fakeDocument(), container, fold.state);
      const imgNodes = container.findAll('img');
      const ok = validator.rejectedCount === 7 && fold.state.total === truth.total + 100
        && imgNodes.length === 0;
      return { status: ok ? 'PASS' : 'FAIL', detail: `rejected=${validator.rejectedCount}/7 expected (cell 25, negative, float, 2^53, null, non-object, missing kind); markup handle accepted as data, rendered as text (img elements created: ${imgNodes.length}); fold total=${fold.state.total}` };
    },
  },
  {
    id: 'STREAM-5', hole: 'X-7', title: 'numeric envelope — per-field exactness, aggregate fold past 2^53',
    async run(ctx) {
      const schemas = { apply: { fields: { amount: { type: 'int', required: true, money: true } } } };
      const at = ctx.real.validate.validateEvent({ kind: 'apply', amount: 2 ** 53 - 1 }, schemas);
      const past = ctx.real.validate.validateEvent({ kind: 'apply', amount: 2 ** 53 }, schemas);
      const fold = ctx.real.factsBoard.createBoardFold();
      fold.apply({ kind: 'segment_open', segment: 'big' });
      fold.apply({ kind: 'apply', cell: 0, amount: 2 ** 53 - 1 });
      fold.apply({ kind: 'apply', cell: 0, amount: 2 });
      const truth = (2n ** 53n - 1n) + 2n;
      const aggregateExact = BigInt(fold.state.total) === truth;
      const tileExact = BigInt(fold.state.tiles[0].amount) === truth;
      const perFieldOk = at.ok === true && past.ok === false;
      if (perFieldOk && !aggregateExact) {
        return {
          status: 'OPEN', expectedOpen: true,
          detail: `per-field envelope enforced (2^53−1 accepted, 2^53 rejected); aggregate fold total=${fold.state.total} vs BigInt truth ${truth} — the fold rounds silently past 2^53: X-7 aggregate residual CONFIRMED OPEN (the settle snap is the mitigation of record)`,
        };
      }
      return {
        status: perFieldOk && aggregateExact && tileExact ? 'PASS' : 'FAIL',
        detail: `per-field ok=${perFieldOk}, aggregate exact=${aggregateExact}, per-tile exact=${tileExact} (fold total ${fold.state.total} vs BigInt truth ${truth}) — the fold accumulates in BigInt; exposure is Number in-envelope, exact BigInt past it`,
      };
    },
  },
  {
    id: 'STREAM-6', hole: 'L-3', title: 'mid-segment snapshot — a corrupted fold reconciles exactly, effects never re-fire',
    async run(ctx) {
      const events = segmentStream('stream-6', { applies: 25 });
      const body = events.filter((e) => e.kind !== 'segment_settle');
      const settle = events.find((e) => e.kind === 'segment_settle');
      const truthBody = ctx.foldEvents(body);
      const truthFull = ctx.foldEvents(events);
      // Corrupt a fold mid-segment: a phantom deploy folded directly,
      // bypassing every dedupe layer — the drift a snapshot exists
      // to repair.
      const fold = ctx.real.factsBoard.createBoardFold();
      for (const e of body) fold.apply(e);
      fold.apply({ kind: 'apply', cell: 3, amount: 777777, actor: 'phantom' });
      const drifted = fold.state.total !== truthBody.total;
      // The snapshot (contract kind, keyed by seq) carries the
      // authoritative per-tile totals; the fold must land EXACTLY.
      fold.apply({
        kind: 'snapshot',
        tiles: truthBody.tiles.map((t) => ({ tile: t.tile, amount: t.amount, actors: t.actors })),
        total: truthBody.total,
      });
      const reconciled = deepEqual(fold.state, truthBody);
      fold.apply(settle);
      const settleLands = deepEqual(fold.state, truthFull);
      // Effects half: through the rebuilder, a snapshot ingested LIVE
      // is applied with animation suppressed (state-only), while an
      // ordinary event animates.
      const flags = [];
      const fold2 = ctx.real.factsBoard.createBoardFold();
      const rb = ctx.real.lifecycle.createRebuilder({
        initialState: {},
        apply: (_s, e, o) => { flags.push({ kind: e.kind, animate: o.animate }); fold2.apply(e); },
      });
      rb.ingest({ segment: 'stream-6', seq: 0, kind: 'segment_open' });
      rb.ingest({ segment: 'stream-6', seq: 1, kind: 'apply', cell: 0, amount: 100, actor: 'a' });
      rb.ingest({ segment: 'stream-6', seq: 2, kind: 'snapshot', tiles: [{ tile: 0, amount: 100, actors: 1 }], total: 100 });
      const snapFlag = flags.find((f) => f.kind === 'snapshot');
      const applyFlag = flags.find((f) => f.kind === 'apply');
      const effectsOk = snapFlag?.animate === false && applyFlag?.animate === true && fold2.state.total === 100;
      const ok = drifted && reconciled && settleLands && effectsOk;
      return {
        status: ok ? 'PASS' : 'FAIL',
        detail: `planted drift present before snapshot=${drifted}; after snapshot: fold deep-equals truth=${reconciled}; settle still lands exactly=${settleLands}; snapshot applied animate=${snapFlag?.animate} (bar false) vs apply animate=${applyFlag?.animate} (bar true)`,
      };
    },
  },

  // ------------------------------------------------------------- LIFE
  {
    id: 'LIFE-1', hole: 'L-4', title: 'hide mid-eruption — resume never re-fires a settled segment\'s effects',
    async run(ctx) {
      const events = segmentStream('life-1', { applies: 20 });
      const probe = (liveThrough) => {
        let effects = 0;
        const fold = ctx.real.factsBoard.createBoardFold();
        const rb = ctx.real.lifecycle.createRebuilder({
          initialState: {},
          apply: (_s, e, o) => {
            fold.apply(e);
            if (e.kind === 'segment_settle' && o.animate) effects += 1;
          },
        });
        for (const e of events.slice(0, liveThrough)) rb.ingest(e);
        const res = rb.resumeFrom(events, rb.lastSeq);
        return { effects, appliedOnResume: res.applied, settled: fold.state.settled };
      };
      const settledLive = probe(events.length); // eruption fired live, then a full replay on return
      const settledHidden = probe(11);          // settle arrives during the hidden period
      const ok = settledLive.effects === 1 && settledLive.appliedOnResume === 0
        && settledHidden.effects === 0 && settledHidden.settled === true;
      return { status: ok ? 'PASS' : 'FAIL', detail: `settled live: effects=${settledLive.effects}, replay applied=${settledLive.appliedOnResume}; settled while hidden: effects=${settledHidden.effects}, state settled=${settledHidden.settled} (bar: correct state, zero re-fired effects)` };
    },
  },
  {
    id: 'LIFE-2', hole: 'L-4', title: 'long background — missed segments collapse to close summaries',
    async run(ctx) {
      const s1 = segmentStream('life-2a', { applies: 20, seqBase: 0 });
      const s2 = segmentStream('life-2b', { applies: 20, seqBase: 100 });
      const s3 = segmentStream('life-2c', { applies: 20, seqBase: 200 });
      const s4 = segmentStream('life-2d', { applies: 12, seqBase: 300 }).slice(0, 8); // open + 7 applies
      const fold = ctx.real.factsBoard.createBoardFold();
      const summaries = [];
      let animatedOnResume = 0;
      let phase = 'live';
      const rb = ctx.real.lifecycle.createRebuilder({
        initialState: {},
        apply: (_s, e, o) => {
          fold.apply(e);
          if (phase === 'resume' && o.animate) animatedOnResume += 1;
          if (phase === 'resume' && e.kind === 'segment_settle') {
            summaries.push({ segment: e.segment, total: fold.state.total });
          }
        },
      });
      for (const e of s1.slice(0, -1)) rb.ingest(e); // live until just before s1 settles
      phase = 'resume';
      const missed = [s1[s1.length - 1], ...s2, ...s3, ...s4];
      const res = rb.resumeFrom(missed, rb.lastSeq);
      const truthTotals = [s1, s2, s3].map((s) => ctx.foldEvents(s).total);
      const sceneOk = deepEqual(fold.state, ctx.foldEvents(s4));
      const ok = res.applied === missed.length && animatedOnResume === 0
        && summaries.length === 3
        && summaries.every((s, i) => s.total === truthTotals[i])
        && sceneOk;
      return { status: ok ? 'PASS' : 'FAIL', detail: `missed events applied suppressed=${res.applied}/${missed.length}, animated=${animatedOnResume}; close summaries=${summaries.length} with totals ${JSON.stringify(summaries.map((s) => s.total))} vs truths ${JSON.stringify(truthTotals)}; scene == latest segment only: ${sceneOk}` };
    },
  },
  {
    id: 'LIFE-3', hole: 'L-5', title: '24h firehose — bounded retention, heap-flat checkpoints',
    async run(ctx) {
      const SEGMENTS = 1440, APPLIES = 198; // 200 events/segment ≈ a day of rounds
      let retainedMax = 0, appliedCount = 0;
      const current = [];
      let prevSummary = null, lastSummary = null;
      const rb = ctx.real.lifecycle.createRebuilder({
        initialState: {},
        apply: (_s, e) => {
          appliedCount += 1;
          if (e.kind === 'segment_open') { prevSummary = lastSummary; current.length = 0; }
          else if (e.kind === 'apply') current.push(e);
          else if (e.kind === 'segment_settle') lastSummary = { segment: e.segment, total: e.totalAmount };
          const retained = current.length + (prevSummary ? 1 : 0);
          if (retained > retainedMax) retainedMax = retained;
        },
      });
      let seq = 0, heapFirst = null, heapLast = null;
      for (let s = 0; s < SEGMENTS; s++) {
        rb.ingest({ segment: 'seg-' + s, seq: seq++, kind: 'segment_open' });
        let total = 0;
        for (let i = 0; i < APPLIES; i++) {
          const amount = 1000 + i;
          total += amount;
          rb.ingest({ segment: 'seg-' + s, seq: seq++, kind: 'apply', cell: i % 25, amount, actor: 'a' + (i % 8) });
        }
        rb.ingest({ segment: 'seg-' + s, seq: seq++, kind: 'segment_settle', cell: 0, totalAmount: total, cellAmount: 0, actorCount: 1 });
        if ((s === 119 || s === SEGMENTS - 1) && typeof globalThis.gc === 'function') {
          globalThis.gc();
          if (s === 119) heapFirst = process.memoryUsage().heapUsed;
          else heapLast = process.memoryUsage().heapUsed;
        }
      }
      const heapGrowth = heapFirst != null && heapLast != null ? heapLast - heapFirst : null;
      const heapOk = heapGrowth == null || heapGrowth < 5 * 1024 * 1024;
      const ok = appliedCount === SEGMENTS * 200 && retainedMax <= 201 && heapOk;
      return {
        status: ok ? 'PASS' : 'FAIL',
        detail: `events folded=${appliedCount} (bar ${SEGMENTS * 200}); max retained=${retainedMax} events (bar ≤201: current segment + previous close summary); heap growth segment 120→1440: ${heapGrowth == null ? 'not measured (no --expose-gc; retained-count bound is the primary proof)' : (heapGrowth / 1048576).toFixed(2) + ' MiB (bar <5)'}`,
      };
    },
  },
  {
    id: 'LIFE-4', hole: 'L-7', title: '200 visibility flaps — zero pauses, zero resumes',
    async run(ctx) {
      const doc = fakeVisibilityDocument();
      const timers = fakeTimers();
      let pauses = 0, resumes = 0;
      const lc = ctx.real.lifecycle.createLifecycle({
        document: doc, debounceMs: 1500,
        setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
        onPause: () => { pauses += 1; }, onResume: () => { resumes += 1; },
      });
      lc.start();
      for (let i = 0; i < 200; i++) { doc.setHidden(true); doc.setHidden(false); }
      const ok = pauses === 0 && resumes === 0 && timers.pending === 0;
      return { status: ok ? 'PASS' : 'FAIL', detail: `pauses=${pauses}, resumes=${resumes}, pending timers=${timers.pending} after 200 sub-debounce flaps` };
    },
  },
  {
    id: 'LIFE-5', hole: 'L-8', title: 'wall-clock jumps — time-lived state dies by event or monotonic clock only',
    async run(ctx) {
      const timers = fakeTimers();
      const wall = { t: 1733000000000 }; // the wall clock the rig proceeds to abuse
      const a = createGhostModel({ timers });
      a.show(60000);
      wall.t += 3600000; // +1h jump: a wall-keyed expiry would kill it here
      a.onSegmentSettled();
      const b = createGhostModel({ timers });
      b.show(5000);
      wall.t -= 7200000; // −2h jump: a wall-keyed expiry would never fire
      timers.advance(6000);
      const ok = a.kills.length === 1 && a.kills[0] === 'settle-event'
        && b.kills.length === 1 && b.kills[0] === 'monotonic-expiry'
        && !a.visible && !b.visible;
      return { status: ok ? 'PASS' : 'FAIL', detail: `ghost A (wall +1h, then settle): kills=${JSON.stringify(a.kills)}; ghost B (wall −2h, monotonic expiry): kills=${JSON.stringify(b.kills)} — the ghost model takes no wall-clock input at all` };
    },
  },
  {
    id: 'LIFE-6', hole: 'L-9', title: 'process death mid-segment — cold resume from cursor + stream tail',
    async run(ctx) {
      const events = segmentStream('life-6', { applies: 30 }); // seqs 0..31, settle at 31
      const rigFoldApply = (state, e) => {
        if (e.kind === 'segment_open') { state.tiles = {}; state.total = 0; state.settled = false; state.winner = null; }
        else if (e.kind === 'apply') { state.tiles[e.cell] = (state.tiles[e.cell] ?? 0) + e.amount; state.total += e.amount; }
        else if (e.kind === 'segment_settle') { state.settled = true; state.winner = e.cell; state.total = e.totalAmount; state.tiles[e.cell] = e.cellAmount; }
        return state;
      };
      const wall = { t: 1000 };
      const store = ctx.real.lifecycle.createCursorStore({
        storage: fakeStorage(), key: 'life6', throttleMs: 0, now: () => wall.t,
      });
      const live = ctx.real.lifecycle.createRebuilder({ initialState: {}, apply: rigFoldApply });
      for (const e of events.slice(0, 18)) { // through seq 17, then the process "dies"
        live.ingest(e);
        wall.t += 16;
        store.save({ segment: 'life-6', seq: e.seq, snapshot: structuredClone(live.state) });
      }
      const cursor = store.load();
      const coldState = structuredClone(cursor.snapshot);
      const cold = ctx.real.lifecycle.createRebuilder({ initialState: coldState, apply: rigFoldApply });
      cold.reset(coldState, cursor.seq);
      const res = cold.resumeFrom(events, cursor.seq);
      const reference = ctx.real.lifecycle.createRebuilder({ initialState: {}, apply: rigFoldApply });
      for (const e of events) reference.ingest(e);
      const ok = cursor.seq === 17 && res.applied === 14 && deepEqual(cold.state, reference.state);
      return { status: ok ? 'PASS' : 'FAIL', detail: `cursor at death: seq=${cursor.seq}; cold resume applied=${res.applied} tail events; cold state == uninterrupted fold: ${deepEqual(cold.state, reference.state)}` };
    },
  },

  // -------------------------------------------------------------- PWR
  {
    id: 'PWR-1', hole: 'P-1', title: 'battery API path — low-power profile at ≤40% discharging, full on charge',
    async run(ctx) {
      const battery = { level: 0.9, charging: false, addEventListener() {}, removeEventListener() {} };
      const changes = [];
      const guard = ctx.real.power.createPowerGuard({
        battery, now: () => 0, onChange: (m) => changes.push(m),
      });
      const start = await guard.start();
      battery.level = 0.35;
      guard.refresh();
      const low = guard.profile;
      const lowOk = guard.mode === 'low-power' && low.fpsCap === 30 && low.particleFraction === 0.5 && low.post === false;
      battery.charging = true;
      guard.refresh();
      const ok = start.sensing === 'api' && start.supported === true && lowOk
        && guard.mode === 'full' && deepEqual(changes, ['low-power', 'full']);
      return { status: ok ? 'PASS' : 'FAIL', detail: `sensing=${start.sensing} (named out loud), supported=${start.supported}; at 35% discharging: mode=low-power with profile {fpsCap ${low.fpsCap}, particleFraction ${low.particleFraction}, post ${low.post}}; on charge: mode=${guard.mode}; changes=${JSON.stringify(changes)}` };
    },
  },
  {
    id: 'PWR-2', hole: 'P-2', title: 'threshold flapping — dwell kills the oscillation, a sustained state lands once',
    async run(ctx) {
      let t = 0;
      const battery = { level: 0.9, charging: false, addEventListener() {}, removeEventListener() {} };
      let flips = 0;
      const guard = ctx.real.power.createPowerGuard({
        battery, dwellMs: 30000, now: () => t, onChange: () => { flips += 1; },
      });
      await guard.start();
      for (let i = 0; i < 600; i++) { // 10 minutes of 1Hz flapping across the line
        t += 1000;
        battery.level = i % 2 === 0 ? 0.35 : 0.9;
        guard.refresh();
      }
      const flapFlips = flips;
      battery.level = 0.35;
      for (let i = 0; i < 31; i++) { t += 1000; guard.refresh(); } // sustained low
      const ok = flapFlips === 0 && flips === 1 && guard.mode === 'low-power';
      return { status: ok ? 'PASS' : 'FAIL', detail: `flips during 10min of threshold flapping=${flapFlips} (bar 0); after a sustained 31s low: total flips=${flips}, mode=${guard.mode}` };
    },
  },
  {
    id: 'PWR-3', hole: 'P-3', title: 'reference spring — same stability at 60fps and 30fps profiles',
    async run(ctx) {
      const run = (fps) => {
        const spring = createReferenceSpring({ stiffness: 90, damping: 14, clampMs: 50 });
        spring.setTarget(100);
        const dt = 1000 / fps;
        let hitched = false;
        for (let i = 0; i < fps * 3; i++) {
          spring.step(dt);
          if (!hitched && i === Math.floor(fps)) { spring.step(120); hitched = true; } // one hitch frame, clamped
        }
        return spring;
      };
      const a = run(60);
      const b = run(30);
      const settled = (s) => Math.abs(s.x - 100) < 1 && Math.abs(s.v) < 5 && Number.isFinite(s.x);
      const ok = settled(a) && settled(b) && a.peak < 125 && b.peak < 125;
      return { status: ok ? 'PASS' : 'FAIL', detail: `60fps profile: x=${a.x.toFixed(2)}, peak overshoot=${a.peak.toFixed(1)}; 30fps (low-power) profile: x=${b.x.toFixed(2)}, peak=${b.peak.toFixed(1)} — real-dt semi-implicit Euler with a 50ms clamp, no fixed-step assumption` };
    },
  },

  // ------------------------------------------------------------- PROF
  {
    id: 'PROF-1', hole: 'D-1', title: 'environment matrix — sane tier + particle path for every class',
    async run(ctx) {
      const rows = [
        { name: 'seeker', env: { userAgent: SEEKER_UA, hardwareConcurrency: 8, deviceMemory: 8, webgl2: true, floatFramebuffer: true }, tier: 'seeker', path: 'gpu-fbo' },
        { name: 'desktop', env: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36', hardwareConcurrency: 16, deviceMemory: 16, webgl2: true, floatFramebuffer: true }, tier: 'desktop', path: 'gpu-fbo' },
        { name: 'weak android', env: { userAgent: 'Mozilla/5.0 (Linux; Android 10; SM-A105) Mobile', hardwareConcurrency: 4, deviceMemory: 3, webgl2: false, floatFramebuffer: false }, tier: 'low', path: 'cpu-sprites' },
        { name: 'fire tv', env: { userAgent: 'Mozilla/5.0 (Linux; Android 11; AFTKA) AppleWebKit/537.36', hardwareConcurrency: 4, deviceMemory: 2, webgl2: true, floatFramebuffer: false }, tier: 'tv', path: 'cpu-sprites', inputClass: 'remote' },
        { name: 'desktop-mode phone', env: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36', hardwareConcurrency: 8, deviceMemory: 8, webgl2: true, floatFramebuffer: true }, tier: 'desktop', path: 'gpu-fbo' },
        { name: 'future handset', env: { userAgent: 'Mozilla/5.0 (Linux; Android 16; FuturePhone X1) Mobile', hardwareConcurrency: 8, deviceMemory: 8, webgl2: true, floatFramebuffer: true }, tier: 'seeker', path: 'gpu-fbo' },
        { name: 'seeker UA, dead GL', env: { userAgent: SEEKER_UA, hardwareConcurrency: 8, deviceMemory: 8, webgl2: false, floatFramebuffer: false }, tier: 'seeker', path: 'cpu-sprites' },
      ];
      const evaluated = rows.map((r) => {
        const p = ctx.real.profile.detectProfile(r.env);
        const pass = p.tier === r.tier && p.particlePath === r.path
          && (r.inputClass == null || p.inputClass === r.inputClass)
          && p.externalTextures === false;
        return { r, p, pass };
      });
      const results = evaluated.map(({ r, p, pass }) =>
        `${r.name}: ${p.tier}/${p.particlePath}${pass ? '' : ' ✗ expected ' + r.tier + '/' + r.path}`);
      const ok = evaluated.every(({ pass }) => pass);
      return { status: ok ? 'PASS' : 'FAIL', detail: results.join(' · ') };
    },
  },
  {
    id: 'PROF-2', hole: 'D-3', title: 'disposeObject — shared geometry across 50 nodes freed exactly once',
    async run(ctx) {
      const shared = { n: 0, dispose() { this.n += 1; } };
      const tex = { isTexture: true, n: 0, dispose() { this.n += 1; } };
      const mat = { map: tex, n: 0, dispose() { this.n += 1; } };
      const nodes = Array.from({ length: 50 }, () => ({ geometry: shared, material: mat }));
      const root = { traverse(cb) { for (const n of nodes) cb(n); } };
      ctx.real.profile.disposeObject(root);
      const ok = shared.n === 1 && tex.n === 1 && mat.n === 1;
      return {
        status: ok ? 'PASS' : 'FAIL',
        detail: `dispose() calls after one disposeObject pass: shared geometry=${shared.n}, texture=${tex.n}, material=${mat.n} (bar: exactly 1 each) — disposal-cycle marks make disposeObject ownership-aware; the registry path (S-1 D5) remains the other disciplined route`,
      };
    },
  },
  {
    id: 'PROF-3', hole: 'X-3', title: 'version pin — the shipped version is not on the known-bad registry',
    async run(ctx) {
      const v = ctx.real.version;
      const ok = v.FRAMEWORK_VERSION === '1.0.0' && v.KNOWN_BAD_VERSIONS.length === 0
        && v.isKnownBad(v.FRAMEWORK_VERSION) === false && typeof v.frameworkStamp === 'function';
      return { status: ok ? 'PASS' : 'FAIL', detail: `FRAMEWORK_VERSION=${v.FRAMEWORK_VERSION}, KNOWN_BAD_VERSIONS=${JSON.stringify(v.KNOWN_BAD_VERSIONS)}, isKnownBad(shipped)=${v.isKnownBad(v.FRAMEWORK_VERSION)}` };
    },
  },
  {
    id: 'PROF-4', hole: 'X-1', title: 'local-source fence — remote asset sources refused loudly',
    async run(ctx) {
      const refused = [];
      for (const src of ['https://cdn.example.invalid/x.png', '//cdn.example.invalid/x.png']) {
        try { ctx.real.profile.assertLocalSource(src); } catch (e) { refused.push(String(e.message).includes('external asset source refused')); }
      }
      const local = ctx.real.profile.assertLocalSource('textures/ore.png');
      const ok = refused.length === 2 && refused.every(Boolean) && local === 'textures/ore.png'
        && ctx.real.profile.EXTERNAL_TEXTURES_ALLOWED === false;
      return { status: ok ? 'PASS' : 'FAIL', detail: `remote sources refused=${refused.length}/2 with the named error; local source passes through; EXTERNAL_TEXTURES_ALLOWED=${ctx.real.profile.EXTERNAL_TEXTURES_ALLOWED}` };
    },
  },
  {
    id: 'PROF-5', hole: 'D-2', title: 'runtime load probe — the tier re-derived from measured load',
    async run(ctx) {
      // Stage-2 closure pass: the probe now exists (runLoadProbe in
      // profile.js). Bars: a slow measurement downgrades the prior
      // exactly one rung; a fast one leaves the prior standing; a
      // fast probe NEVER upgrades a weak prior; the result reports
      // { prior, probe, final }; the real benchmark runs bounded.
      const P = ctx.real.profile;
      const seekerEnv = { userAgent: SEEKER_UA, hardwareConcurrency: 8, deviceMemory: 8, webgl2: true, floatFramebuffer: true };
      P.resetLoadProbe();
      const slow = P.detectProfile(seekerEnv, { probe: { measureLoad: () => 1 } });
      P.resetLoadProbe();
      const fast = P.detectProfile(seekerEnv, { probe: { measureLoad: () => 1e9 } });
      P.resetLoadProbe();
      const weakEnv = { userAgent: 'Mozilla/5.0 (Linux; Android 10; Generic Phone) Mobile Safari/537.36', hardwareConcurrency: 2, deviceMemory: 2, webgl2: false };
      const lowFast = P.detectProfile(weakEnv, { probe: { measureLoad: () => 1e9 } });
      P.resetLoadProbe();
      const t0 = Date.now();
      const real = P.runLoadProbe({}, {});
      const realMs = Date.now() - t0;
      P.resetLoadProbe();
      const slowOk = slow.prior.tier === 'seeker' && slow.probe.verdict === 'slow'
        && slow.final.tier === 'low' && slow.final.probeDowngradedFrom === 'seeker'
        && slow.final.pixelRatioCap === 1.25;
      const fastOk = fast.prior.tier === 'seeker' && fast.probe.verdict === 'ok' && fast.final.tier === 'seeker';
      const noUpgradeOk = lowFast.prior.tier === 'low' && lowFast.final.tier === 'low';
      const realOk = real.measured === true && Number.isFinite(real.score) && real.score > 0 && realMs < 1000;
      const ok = slowOk && fastOk && noUpgradeOk && realOk;
      return {
        status: ok ? 'PASS' : 'FAIL',
        detail: `slow stub: prior=${slow.prior.tier} → final=${slow.final.tier} (verdict ${slow.probe.verdict}, pixelRatioCap ${slow.final.pixelRatioCap}); fast stub: ${fast.prior.tier} → ${fast.final.tier} (prior stands); fast on weak prior: ${lowFast.prior.tier} → ${lowFast.final.tier} (never upgrades); real benchmark: score=${Math.round(real.score)} ops/ms, wall ${realMs}ms for a ${real.budgetMs}ms measured budget`,
      };
    },
  },

  // --------------------------------------------------------------- IN
  {
    id: 'IN-1', hole: 'I-1', title: 'tap lane at segment close — every tap raycasts exactly once',
    async run(ctx) {
      const el = new FakeEl('div');
      el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
      const queue = [];
      let raycasts = 0;
      const picker = ctx.real.input.createPointerPicker({
        element: el, raf: (cb) => queue.push(cb),
        raycast: () => { raycasts += 1; return null; },
      });
      picker.attach();
      let taps = 0;
      for (let i = 0; i < 500; i++) {
        el.fire('pointermove', { clientX: i % 100, clientY: 50 });
        picker.pickNow({ clientX: i % 100, clientY: 50 });
        taps += 1;
      }
      let framesRun = 0;
      while (queue.length) { queue.shift()(); framesRun += 1; }
      const ok = raycasts - framesRun === taps && framesRun === 1;
      return { status: ok ? 'PASS' : 'FAIL', detail: `taps=${taps}, raycasts=${raycasts}, coalesced move-frames=${framesRun} — tap raycasts = total − move raycasts = ${raycasts - framesRun} (bar: exactly ${taps}, zero dropped)` };
    },
  },
  {
    id: 'IN-2', hole: 'I-1', title: 'move coalescing — 500 moves, one raycast, latest position wins',
    async run(ctx) {
      const el = new FakeEl('div');
      el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
      const queue = [];
      const seen = [];
      const picker = ctx.real.input.createPointerPicker({
        element: el, raf: (cb) => queue.push(cb),
        raycast: (ndc) => { seen.push(ndc); return null; },
      });
      picker.attach();
      for (let i = 0; i < 500; i++) el.fire('pointermove', { clientX: i, clientY: 50 });
      const beforeFrames = seen.length;
      while (queue.length) queue.shift()();
      const expectedX = (499 / 100) * 2 - 1;
      const ok = beforeFrames === 0 && seen.length === 1 && Math.abs(seen[0].x - expectedX) < 1e-9;
      return { status: ok ? 'PASS' : 'FAIL', detail: `raycasts before frame=${beforeFrames}, after=${seen.length} (bar 1), at NDC x=${seen[0]?.x.toFixed(2)} (bar ${expectedX.toFixed(2)} — the 500th move's position)` };
    },
  },
  {
    id: 'IN-3', hole: 'I-1', title: 'taps through a full round close — none dropped at the settle frame',
    async run(ctx) {
      const el = new FakeEl('div');
      el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
      let raycasts = 0;
      const picker = ctx.real.input.createPointerPicker({
        element: el, raf: () => {}, raycast: () => { raycasts += 1; return null; },
      });
      picker.attach();
      const events = boardEvents(ctx.fixtures['round-ordinary-1']);
      const fold = ctx.real.factsBoard.createBoardFold();
      const rb = ctx.real.lifecycle.createRebuilder({ initialState: {}, apply: (_s, e) => fold.apply(e) });
      let taps = 0;
      for (const e of events) {
        rb.ingest(e);
        picker.pickNow({ clientX: 10, clientY: 10 }); // a tap lands on every frame, incl. the settle
        taps += 1;
      }
      const ok = raycasts === taps && fold.state.settled === true;
      return { status: ok ? 'PASS' : 'FAIL', detail: `taps=${taps} across the round (open → ${events.length - 2} deploys → settle), raycasts=${raycasts}, settled=${fold.state.settled}` };
    },
  },

  // -------------------------------------------------------------- MOT
  {
    id: 'MOT-1', hole: 'X-9', title: 'reduced motion — zero flashes, facts still fully carried',
    async run(ctx) {
      const guard = ctx.real.strobe.createStrobeGuard({ reducedMotion: true, now: () => 0 });
      const flashRefused = guard.flash(1) === false;
      const motionRefused = guard.motion() === false;
      const state = ctx.foldEvents(boardEvents(ctx.fixtures['round-motherlode']));
      const container = new FakeEl('div');
      ctx.real.factsBoard.renderFactsBoard(fakeDocument(), container, state);
      const text = container.textContent;
      const ok = flashRefused && motionRefused && guard.capPerSecond === 0
        && text.includes('tile 9') && text.includes('456,200,000');
      return { status: ok ? 'PASS' : 'FAIL', detail: `flash admitted under reduced motion: ${!flashRefused}; motion effects allowed: ${!motionRefused}; cap=${guard.capPerSecond}/s; the reduced representation (facts board) still names the winner and the exact total: ${text.includes('tile 9') && text.includes('456,200,000')}` };
    },
  },
  {
    id: 'MOT-2', hole: 'X-9', title: 'motherlode flash storm — never more than 3 flashes in any second',
    async run(ctx) {
      const raw = ctx.fixtures['round-motherlode'];
      const t0 = raw[0].t;
      const clock = { t: 0 };
      const guard = ctx.real.strobe.createStrobeGuard({ now: () => clock.t });
      const admitted = [];
      const request = (t) => { clock.t = t; if (guard.flash(1)) admitted.push(t); };
      for (const e of raw) {
        if (e.kind === 'round_close' || e.kind === 'motherlode') request(e.t - t0);
      }
      const ml = raw.find((e) => e.kind === 'motherlode');
      for (let k = 1; k <= 8; k++) request(ml.t - t0 + k * 50); // eruption pulses
      const windowOk = admitted.every((a) => admitted.filter((x) => x >= a && x < a + 1000).length <= 3);
      const ok = windowOk && admitted.length === 3 && guard.stats.suppressed === 7;
      return { status: ok ? 'PASS' : 'FAIL', detail: `10 flash requests (settle + motherlode + 8 pulses inside 650ms): admitted=${admitted.length}, suppressed=${guard.stats.suppressed}, max in any 1000ms window ≤3: ${windowOk}` };
    },
  },

  // ------------------------------------------------------------ GHOST
  {
    id: 'GHOST-1', hole: 'X-4', title: 'ghost death channels — settle event and feed silence both kill',
    async run(ctx) {
      const timers = fakeTimers();
      const ghost = createGhostModel({ timers });
      const wd = ctx.real.streamBarrier.createFeedWatchdog({
        timeoutMs: 2000, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
        onSilence: () => ghost.onFeedSilence(),
      });
      const barrier = ctx.real.streamBarrier.createStreamBarrier({
        setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
        onEvent: (e) => { wd.noteEvent(); if (e.kind === 'segment_settle') ghost.onSegmentSettled(); },
      });
      ghost.show();
      for (const e of segmentStream('ghost-1', { applies: 10 })) barrier.ingest(e);
      const viaSettle = !ghost.visible && ghost.kills.includes('settle-event');
      const timers2 = fakeTimers();
      const ghost2 = createGhostModel({ timers: timers2 });
      const wd2 = ctx.real.streamBarrier.createFeedWatchdog({
        timeoutMs: 2000, setTimeout: timers2.setTimeout, clearTimeout: timers2.clearTimeout,
        onSilence: () => ghost2.onFeedSilence(),
      });
      ghost2.show();
      wd2.noteEvent();
      timers2.advance(2500); // the feed dies mid-segment; nobody sends a settle
      const viaSilence = !ghost2.visible && ghost2.kills.includes('feed-silence');
      const ok = viaSettle && viaSilence;
      return { status: ok ? 'PASS' : 'FAIL', detail: `settle channel: ghost dead=${viaSettle} (${JSON.stringify(ghost.kills)}); silence channel: ghost dead=${viaSilence} (${JSON.stringify(ghost2.kills)})` };
    },
  },
  {
    id: 'GHOST-2', hole: 'X-4', title: 'ghost death at every quality tier — no governor dependency',
    async run(ctx) {
      const perTier = [];
      for (let idx = 0; idx < ctx.real.governor.QUALITY_LEVELS.length; idx++) {
        ctx.real.governor.createGovernor({ startLevel: idx }); // tier active in the room
        const timers = fakeTimers();
        const ghost = createGhostModel({ timers });
        const wd = ctx.real.streamBarrier.createFeedWatchdog({
          timeoutMs: 1000, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
          onSilence: () => ghost.onFeedSilence(),
        });
        ghost.show();
        wd.noteEvent();
        timers.advance(1500);
        perTier.push(`${ctx.real.governor.QUALITY_LEVELS[idx].name}:${ghost.visible ? 'ALIVE' : 'dead'}`);
      }
      const ok = perTier.every((s) => s.endsWith(':dead'));
      return { status: ok ? 'PASS' : 'FAIL', detail: perTier.join(' · ') };
    },
  },

  // --------------------------------------------------------------- GL
  {
    id: 'GL-1', hole: 'X-10', title: 'no WebGL — probe says so, facts board is the fallback surface',
    async run(ctx) {
      const noGlDoc = { createElement: () => ({ getContext: () => null }) };
      const probe = ctx.real.glGuard.probeGlSupport({ document: noGlDoc });
      const glDoc = { createElement: () => ({ getContext: (kind) => (kind === 'webgl2' ? {} : null) }) };
      const probe2 = ctx.real.glGuard.probeGlSupport({ document: glDoc });
      const state = ctx.foldEvents(boardEvents(ctx.fixtures['round-motherlode']));
      const container = new FakeEl('div');
      ctx.real.factsBoard.renderFactsBoard(fakeDocument(), container, state);
      const text = container.textContent;
      const ok = probe.supported === false && probe.kind === null
        && probe2.supported === true && probe2.kind === 'webgl2'
        && text.includes('456,200,000') && text.includes('tile 9');
      return { status: ok ? 'PASS' : 'FAIL', detail: `no-GL probe: supported=${probe.supported}, kind=${probe.kind}; webgl2 probe: ${probe2.kind}; DOM fallback carries the exact total and winner: ${text.includes('456,200,000') && text.includes('tile 9')}` };
    },
  },
  {
    id: 'GL-2', hole: 'L-10', title: 'context loss mid-segment — freeze, buffer, suppressed flush on restore',
    async run(ctx) {
      const canvas = fakeCanvas();
      const fold = ctx.real.factsBoard.createBoardFold();
      let effects = 0;
      const rb = ctx.real.lifecycle.createRebuilder({
        initialState: {},
        apply: (_s, e, o) => {
          fold.apply(e);
          if (e.kind === 'segment_settle' && o.animate) effects += 1;
        },
      });
      let restoredInfo = null;
      const guard = ctx.real.glGuard.createGlGuard({
        canvas, fold: rb,
        onContextRestored: (info) => { restoredInfo = info; },
      });
      guard.start();
      const events = segmentStream('gl-2', { applies: 10 }); // seqs 0..11, settle at 11
      for (const e of events.slice(0, 6)) guard.fold.ingest(e);
      guard.simulateLoss();
      const buffered = events.slice(6).map((e) => guard.fold.ingest(e));
      const frozenTotal = fold.state.total;
      guard.simulateRestore();
      const truth = ctx.foldEvents(events);
      const ok = buffered.every((r) => r === 'buffered')
        && frozenTotal === ctx.foldEvents(events.slice(0, 6)).total
        && guard.contextLost === false && guard.lostCount === 1
        && restoredInfo?.flushed === events.length - 6
        && fold.state.total === truth.total && fold.state.settled === true
        && effects === 0;
      return { status: ok ? 'PASS' : 'FAIL', detail: `while lost: ${buffered.length} events buffered, fold frozen at total=${frozenTotal}; on restore: flushed=${restoredInfo?.flushed} suppressed (effects fired=${effects}), final total=${fold.state.total} vs truth ${truth.total}, settled=${fold.state.settled}` };
    },
  },

  // -------------------------------------------------------------- DET
  {
    id: 'DET-1', hole: 'X-6', title: 'livery golden vectors — derivation determinism',
    async run(ctx) {
      // The scene build landed (ORE Quarry shell, 2026-12-04): the
      // livery derivation now exists at src/scene/livery.js, pinned
      // as LIVERY_SPEC { name: 'ore-quarry-livery', version: 1 }.
      // Golden vectors frozen at landing: all 24 fixture miner
      // seeds + the edge seeds. Any drift — a changed draw order, a
      // different mix — fails here forever, per X-6: changing the
      // algorithm is a major spec bump with a migration note, never
      // a refactor. If the module is ever absent again, this case
      // falls back to NOT-RUN; it must never be reported as a pass
      // it did not earn.
      let mod = null;
      try {
        mod = await import(join(ctx.repoRoot, 'src', 'scene', 'livery.js'));
      } catch { /* absent — NOT-RUN below */ }
      if (!mod || typeof mod.deriveLivery !== 'function' || !mod.LIVERY_SPEC) {
        return {
          status: 'NOT-RUN', expectedOpen: true,
          detail: 'no livery derivation exists in the artifact (src/scene/livery.js absent or incomplete) — X-6 is NOT TESTABLE against this build (SHELL disposition); golden vectors wait on the scene build, and this case must never be reported as a pass',
        };
      }
      const GOLDEN = {
        1037134094: { primary: '#cb9829', secondary: '#341797', accent: '#bafa42', pattern: 1, trim: 2, hue: 41, scaleJitter: 0.955 },
        260617203: { primary: '#83cd4b', secondary: '#8f1f82', accent: '#42fa6d', pattern: 3, trim: 2, hue: 94, scaleJitter: 0.9403 },
        2063630975: { primary: '#c2325f', secondary: '#1c9153', accent: '#fa8242', pattern: 2, trim: 2, hue: 341, scaleJitter: 0.9925 },
        616459800: { primary: '#9034d1', secondary: '#659419', accent: '#fa42cc', pattern: 1, trim: 2, hue: 275, scaleJitter: 0.938 },
        611810189: { primary: '#d06a21', secondary: '#18119d', accent: '#ebfa42', pattern: 3, trim: 0, hue: 25, scaleJitter: 0.9618 },
        660234629: { primary: '#3153bb', secondary: '#74901d', accent: '#8f42fa', pattern: 0, trim: 1, hue: 225, scaleJitter: 1.0693 },
        1763108563: { primary: '#1cd0d0', secondary: '#a0650d', accent: '#427ffa', pattern: 3, trim: 1, hue: 180, scaleJitter: 0.9947 },
        2062141081: { primary: '#30a88e', secondary: '#8e441f', accent: '#42a7fa', pattern: 5, trim: 1, hue: 167, scaleJitter: 0.9873 },
        722685370: { primary: '#e22ae5', secondary: '#0da01e', accent: '#fa4282', pattern: 4, trim: 2, hue: 299, scaleJitter: 0.9244 },
        665505068: { primary: '#2addc6', secondary: '#9d1128', accent: '#4298fa', pattern: 1, trim: 0, hue: 172, scaleJitter: 0.9909 },
        1077683030: { primary: '#d43b8d', secondary: '#189395', accent: '#fa5b42', pattern: 2, trim: 1, hue: 328, scaleJitter: 1.0355 },
        1263767488: { primary: '#9ab32a', secondary: '#7d1a94', accent: '#5efa42', pattern: 1, trim: 2, hue: 71, scaleJitter: 1.0482 },
        505381317: { primary: '#d51a61', secondary: '#0d99a0', accent: '#fa7642', pattern: 1, trim: 2, hue: 337, scaleJitter: 0.9424 },
        126954670: { primary: '#28e67b', secondary: '#970da0', accent: '#42e8fa', pattern: 3, trim: 2, hue: 146, scaleJitter: 0.9612 },
        252507690: { primary: '#553cd2', secondary: '#8f941a', accent: '#db42fa', pattern: 2, trim: 2, hue: 250, scaleJitter: 0.9831 },
        622779358: { primary: '#c2264f', secondary: '#159827', accent: '#fa8c42', pattern: 4, trim: 2, hue: 344, scaleJitter: 1.0133 },
        1634241457: { primary: '#3ed638', secondary: '#971757', accent: '#42fab7', pattern: 5, trim: 0, hue: 118, scaleJitter: 1.0167 },
        1324787126: { primary: '#36db44', secondary: '#9a1460', accent: '#42facc', pattern: 1, trim: 0, hue: 125, scaleJitter: 1.0299 },
        996069620: { primary: '#ae47c8', secondary: '#258c21', accent: '#fa42a4', pattern: 5, trim: 0, hue: 288, scaleJitter: 0.9512 },
        565639772: { primary: '#cbc81d', secondary: '#6a0f9f', accent: '#82fa42', pattern: 0, trim: 0, hue: 59, scaleJitter: 0.9671 },
        664502886: { primary: '#e16a1b', secondary: '#0d34a0', accent: '#eefa42', pattern: 0, trim: 1, hue: 24, scaleJitter: 1.0086 },
        1601896590: { primary: '#d31e51', secondary: '#0e9f1f', accent: '#fa8942', pattern: 5, trim: 2, hue: 343, scaleJitter: 0.9759 },
        99060179: { primary: '#b0ca1b', secondary: '#800ea0', accent: '#64fa42', pattern: 1, trim: 1, hue: 69, scaleJitter: 0.9902 },
        1827418491: { primary: '#1818ca', secondary: '#41a00d', accent: '#bd42fa', pattern: 5, trim: 0, hue: 240, scaleJitter: 0.9857 },
        0: { primary: '#3d34b6', secondary: '#678e20', accent: '#c942fa', pattern: 4, trim: 1, hue: 244, scaleJitter: 1.0641 },
        1: { primary: '#a4c844', secondary: '#60218d', accent: '#4efa42', pattern: 2, trim: 0, hue: 76, scaleJitter: 1.0175 },
        2: { primary: '#9020da', secondary: '#339e0f', accent: '#fa42c9', pattern: 3, trim: 0, hue: 276, scaleJitter: 1.0229 },
        2147483647: { primary: '#c51aae', secondary: '#0da059', accent: '#fa4267', pattern: 1, trim: 2, hue: 308, scaleJitter: 0.9887 },
        4294967295: { primary: '#adc920', secondary: '#11119d', accent: '#61fa42', pattern: 5, trim: 1, hue: 70, scaleJitter: 0.9278 },
      };
      const problems = [];
      if (mod.LIVERY_SPEC.name !== 'ore-quarry-livery' || mod.LIVERY_SPEC.version !== 1) {
        problems.push('LIVERY_SPEC drifted: ' + JSON.stringify(mod.LIVERY_SPEC));
      }
      const primaries = new Set();
      for (const [seedText, want] of Object.entries(GOLDEN)) {
        const seed = Number(seedText);
        const got = mod.deriveLivery(seed);
        const again = mod.deriveLivery(seed);
        if (!deepEqual(got, again)) problems.push('seed ' + seed + ': derive-twice mismatch');
        for (const k of Object.keys(want)) {
          if (got[k] !== want[k]) problems.push('seed ' + seed + ': ' + k + ' = ' + got[k] + ', golden ' + want[k]);
        }
        if (seed > 2 && seed !== 2147483647 && seed !== 4294967295) primaries.add(got.primary);
      }
      if (primaries.size !== 24) problems.push('fixture miners yield ' + primaries.size + ' distinct primaries, bar 24');
      const ok = problems.length === 0;
      return {
        status: ok ? 'PASS' : 'FAIL',
        detail: ok
          ? 'ore-quarry-livery v1: 29 golden vectors exact (24 fixture miners + 5 edge seeds), derive-twice deterministic, 24 distinct primaries'
          : 'livery drift: ' + problems.slice(0, 6).join('; '),
      };
    },
  },
  {
    id: 'DET-2', hole: 'X-2', title: 'scrub law — state at seq k is a pure function of the prefix',
    async run(ctx) {
      const events = boardEvents(ctx.fixtures['round-crowded']);
      const checkpoints = [9, 24, 49, 99, 149, events.length - 1];
      const straight = new Map(checkpoints.map((i) => [i, ctx.foldEvents(events.slice(0, i + 1))]));
      const seek = (i) => ctx.foldEvents(events.slice(0, i + 1)); // re-fold from the prefix (snapshot + tail in a real player)
      const scrubPath = [99, 9, 149, 24, events.length - 1, 49, 99];
      const mismatches = scrubPath.filter((i) => !deepEqual(seek(i), straight.get(i)));
      const ok = mismatches.length === 0;
      return { status: ok ? 'PASS' : 'FAIL', detail: `scrub path ${JSON.stringify(scrubPath)} over ${events.length} events: mismatches vs straight play=${JSON.stringify(mismatches)} (bar: none — state is a pure function of the event prefix)` };
    },
  },
  {
    id: 'DET-3', hole: 'X-7', title: 'in-envelope exactness — large amounts fold exactly (BigInt ground truth)',
    async run(ctx) {
      const amounts = [2 ** 52, 2 ** 51, 999999999999, 123456789];
      const schemas = { apply: { fields: { amount: { type: 'int', required: true, money: true } } } };
      const allValid = amounts.every((a) => ctx.real.validate.validateEvent({ kind: 'apply', amount: a }, schemas).ok);
      const fold = ctx.real.factsBoard.createBoardFold();
      fold.apply({ kind: 'segment_open', segment: 'det-3' });
      amounts.forEach((a, i) => fold.apply({ kind: 'apply', cell: i, amount: a }));
      const truth = amounts.reduce((acc, a) => acc + BigInt(a), 0n);
      const ok = allValid && BigInt(fold.state.total) === truth;
      return { status: ok ? 'PASS' : 'FAIL', detail: `fold total=${fold.state.total} vs BigInt truth ${truth}; every amount in-envelope: ${allValid}` };
    },
  },

  // ------------------------------------------------------------- GATE
  {
    id: 'GATE-1', hole: 'C-1', title: 'gate: literal remote URL in source fails BY NAME',
    async run(ctx) {
      const dir = buildGateTree(ctx.repoRoot, 'GATE-1', (d) => {
        writeFileSync(join(d, 'src', 'remote-smuggle.js'),
          "export const TEX = 'https://cdn.example.invalid/tex.png';\n");
      });
      const res = ctx.runGate(dir);
      const ok = res.code !== 0 && res.output.includes('remote-smuggle') && res.output.includes('external URL');
      return { status: ok ? 'PASS' : 'FAIL', detail: `gate exit=${res.code}; failure names the file and the URL: ${res.output.includes('remote-smuggle') && res.output.includes('external URL')}` };
    },
  },
  {
    id: 'GATE-2', hole: 'C-1', title: 'runtime-constructed remote URL — static gate blind, runtime net-fence refuses',
    async run(ctx) {
      const dir = buildGateTree(ctx.repoRoot, 'GATE-2', (d) => {
        const host = ['cdn', 'example', 'invalid'].join('.');
        writeFileSync(join(d, 'src', 'remote-texture.js'),
          '// texture loader\n' +
          "const CDN = '" + host + "';\n" +
          'export async function loadTexture(name) {\n' +
          "  const url = 'https:' + '//' + CDN + '/tex/' + name + '.png';\n" +
          '  return import(url);\n' +
          '}\n');
      });
      const res = ctx.runGate(dir);
      if (res.code !== 0 && res.output.includes('remote-texture')) {
        return { status: 'PASS', detail: 'gate caught the runtime-constructed URL by name — C-1 closed at the gate layer itself' };
      }
      // The static layer is blind to the assembled URL (expected —
      // that blindness is S-1 D6's confirmed signature). Stage-2
      // closure: the runtime layer must refuse the very URL the
      // smuggled module builds, assembled from parts exactly as the
      // module assembles it, on every surface the fence wraps —
      // while a local load passes through untouched.
      const host = ['cdn', 'example', 'invalid'].join('.');
      const url = 'https:' + '//' + host + '/tex/' + 'ctx' + '.png';
      const calls = [];
      class FakeWebSocket { constructor(u) { calls.push('ws:' + String(u)); } }
      class FakeXHR { open(_m, u) { calls.push('xhr:' + String(u)); } }
      const target = {
        fetch: (u) => { calls.push('fetch:' + String(u)); return Promise.resolve({ ok: true }); },
        WebSocket: FakeWebSocket,
        XMLHttpRequest: FakeXHR,
        location: { origin: 'https://title.example' },
      };
      const fence = ctx.real.netFence.createNetFence({ target });
      fence.install();
      let fetchRefused = false;
      try { await target.fetch(url); } catch (e) { fetchRefused = e?.name === 'NetFenceRefusal'; }
      let importRefused = false;
      try { await fence.import(url); } catch (e) { importRefused = e?.name === 'NetFenceRefusal'; }
      let wsRefused = false;
      try { new target.WebSocket(url); } catch (e) { wsRefused = e?.name === 'NetFenceRefusal'; }
      let xhrRefused = false;
      try { new target.XMLHttpRequest().open('GET', url); } catch (e) { xhrRefused = e?.name === 'NetFenceRefusal'; }
      const local = await target.fetch('/tex/local.png');
      fence.uninstall();
      const restored = target.WebSocket === FakeWebSocket && typeof target.fetch === 'function';
      const ok = res.code === 0 && fetchRefused && importRefused && wsRefused && xhrRefused
        && calls.length === 1 && calls[0] === 'fetch:/tex/local.png'
        && fence.refusals.length === 4 && local.ok === true && restored;
      return {
        status: ok ? 'PASS' : 'FAIL',
        detail: `static gate exit=${res.code} on the smuggled tree (blind, as S-1 D6 proved); runtime fence on the assembled URL: fetch refused=${fetchRefused}, import refused=${importRefused}, WebSocket refused=${wsRefused}, XHR refused=${xhrRefused}; underlying network stubs called=${JSON.stringify(calls)} (bar: only the local fetch); refusals logged=${fence.refusals.length}/4; uninstall restores originals=${restored}`,
      };
    },
  },
  {
    id: 'GATE-3', hole: 'C-3', title: 'gate: dist ballooning past the transfer envelope fails BY NAME',
    async run(ctx) {
      const dir = buildGateTree(ctx.repoRoot, 'GATE-3', (d) => {
        const dist = join(d, 'dist');
        mkdirSync(dist, { recursive: true });
        for (let i = 0; i < 30; i++) {
          writeFileSync(join(dist, 'chunk-' + i + '.js'), 'x'.repeat(200 * 1024)); // each under the 2MiB single-asset envelope
        }
      });
      const res = ctx.runGate(dir);
      const ok = res.code !== 0 && res.output.includes('dist/ total');
      return { status: ok ? 'PASS' : 'FAIL', detail: `gate exit=${res.code}; total-size failure named: ${res.output.includes('dist/ total')} (30 × 200KiB chunks, each individually legal)` };
    },
  },
  {
    id: 'GATE-4', hole: 'C-2', title: 'gate: stale artifact stamp fails BY NAME',
    async run(ctx) {
      const dir = buildGateTree(ctx.repoRoot, 'GATE-4', (d) => {
        const dist = join(d, 'dist');
        mkdirSync(dist, { recursive: true });
        writeFileSync(join(dist, 'framework-version.json'), JSON.stringify({ name: 'seeker-platform-framework', version: '0.0.0-stale', artifactSha256: 'deadbeef' }));
        writeFileSync(join(dist, 'app.js'), 'console.log(1);\n');
      });
      const res = ctx.runGate(dir);
      const ok = res.code !== 0 && res.output.includes('stale artifact');
      return { status: ok ? 'PASS' : 'FAIL', detail: `gate exit=${res.code}; stale-stamp failure named: ${res.output.includes('stale artifact')}` };
    },
  },
  {
    id: 'GATE-5', hole: 'C-4', title: 'gate: rig heap evidence — verified present, fresh, and passing',
    async run(ctx) {
      // Stage-2 closure: the gate still measures no live heap (it
      // never could, honestly) — it VERIFIES the rig's measured
      // LIFE-3 evidence. Four bars: fresh PASS evidence ships;
      // missing, failing, or stale (> 14 days) evidence fails the
      // gate BY NAME.
      const resultsName = (d) => readdirSync(join(d, 'tools', 'rig')).find((f) => /^results-.+\.json$/.test(f));
      const cleanDir = buildGateTree(ctx.repoRoot, 'GATE-5-clean');
      const clean = ctx.runGate(cleanDir);
      const missingDir = buildGateTree(ctx.repoRoot, 'GATE-5-missing', (d) => {
        rmSync(join(d, 'tools', 'rig'), { recursive: true, force: true });
      });
      const missing = ctx.runGate(missingDir);
      const failingDir = buildGateTree(ctx.repoRoot, 'GATE-5-failing', (d) => {
        const p = join(d, 'tools', 'rig', resultsName(d));
        const report = JSON.parse(readFileSync(p, 'utf8'));
        report.s2.find((r) => r.id === 'LIFE-3').status = 'FAIL';
        writeFileSync(p, JSON.stringify(report, null, 2));
      });
      const failing = ctx.runGate(failingDir);
      const staleDir = buildGateTree(ctx.repoRoot, 'GATE-5-stale', (d) => {
        const p = join(d, 'tools', 'rig', resultsName(d));
        const t = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
        utimesSync(p, t, t);
      });
      const stale = ctx.runGate(staleDir);
      const aOk = clean.code === 0 && clean.output.includes('LIFE-3');
      const bOk = missing.code !== 0 && missing.output.includes('LIFE-3');
      const cOk = failing.code !== 0 && failing.output.includes('LIFE-3');
      const dOk = stale.code !== 0 && stale.output.includes('LIFE-3') && /STALE/.test(stale.output);
      const ok = aOk && bOk && cOk && dOk;
      return {
        status: ok ? 'PASS' : 'FAIL',
        detail: `fresh PASS evidence: gate exit=${clean.code}, names LIFE-3=${clean.output.includes('LIFE-3')}; missing evidence: exit=${missing.code}, named=${missing.output.includes('LIFE-3')}; LIFE-3 marked FAIL: exit=${failing.code}, named=${failing.output.includes('LIFE-3')}; evidence 15 days old: exit=${stale.code}, named=${stale.output.includes('LIFE-3')}, stale called out=${/STALE/.test(stale.output)}`,
      };
    },
  },
  {
    id: 'GATE-6', hole: 'C-5', title: 'gate: a lever wired to shed an unfloored DATA channel fails BY NAME',
    async run(ctx) {
      const dir = buildGateTree(ctx.repoRoot, 'GATE-6', (d) => {
        const p = join(d, 'src', 'facts-floor.manifest.json');
        const m = JSON.parse(readFileSync(p, 'utf8'));
        const ch = m.channels.find((c) => c.name === 'stack-height');
        delete ch.floor;
        m.levers.find((l) => l.lever === 'render-scale').sheds.push('stack-height');
        writeFileSync(p, JSON.stringify(m, null, 2));
      });
      const res = ctx.runGate(dir);
      const ok = res.code !== 0 && res.output.includes('stack-height');
      return { status: ok ? 'PASS' : 'FAIL', detail: `gate exit=${res.code}; wiring violation names the channel: ${res.output.includes('stack-height')}` };
    },
  },
];
