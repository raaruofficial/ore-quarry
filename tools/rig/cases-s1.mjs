// cases-s1.mjs — S-1 DISCRIMINATION. The rig earns verdict power
// here or nowhere: every planted defect must FAIL its probe with the
// predicted signature, and the un-mutated control must PASS the same
// probe. A defect that passes means the rig is blind to that failure
// mode — S-2 does not run until S-1 is fully green.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createGhostModel, fakeRenderer, fakeTimers, faults, recordSteps,
  refP95, segmentStream, windowOfFps, feedFrames,
} from './harness.mjs';
import { buildDefect, buildGateTree } from './defects.mjs';

const BLOOM_GAIN = 1.6; // frozen in RIG.md (legibility model)
const FLOOR_RATIO = 0.8;

function verdict(controlOk, defectFailed, signatureSeen) {
  if (controlOk && defectFailed && signatureSeen) return 'PASS';
  return 'FAIL';
}

export const S1_CASES = [
  {
    id: 'D1',
    hole: 'G-2',
    title: 'hysteresis-free governor — step-storm on an oscillating curve',
    async run(ctx) {
      // trendWindows: 99 isolates the mechanism under test (G-2
      // hysteresis): with the default 3-window trend, the [60,60,40]
      // pattern reads as a thermal decline and the G-4 veto then
      // dominates BOTH governors' behaviour on this curve. The trend
      // itself is discriminated by GOV-1/GOV-10. See RIG.md erratum 5.
      const opts = { windowMs: 200, targetFps: 60, trendWindows: 99 };
      const script = [];
      for (let i = 0; i < 10; i++) {
        script.push(...windowOfFps(60, 200), ...windowOfFps(60, 200), ...windowOfFps(40, 200));
      }
      const probe = (createGovernor) => {
        const gov = createGovernor(opts);
        const rec = recordSteps(gov);
        gov.attach(fakeRenderer(), rec.hooks);
        feedFrames(gov, script);
        return rec.steps.length;
      };
      const controlSteps = probe(ctx.real.governor.createGovernor);
      const built = buildDefect(ctx.repoRoot, 'D1');
      const planted = await import(built.importUrl('src/governor/governor.js'));
      const plantedSteps = probe(planted.createGovernor);
      const controlOk = controlSteps <= 6;
      const defectFailed = plantedSteps > 6;
      return {
        status: verdict(controlOk, defectFailed, defectFailed),
        detail: `control steps=${controlSteps} (bar ≤6); planted steps=${plantedSteps} — predicted signature: step-storm (oscillating up/down steps, reversal latch, ratchet to the floor) vs the control's quiet 2`,
        control: controlSteps, planted: plantedSteps, hashes: built.hashes,
      };
    },
  },
  {
    id: 'D2',
    hole: 'G-1',
    title: 'average-only governor — spike-train blindness',
    async run(ctx) {
      const pattern = [];
      for (let i = 0; i < 20; i++) pattern.push(...Array(11).fill(8), 40);
      const opts = { windowMs: 200, dwellDownMs: 0, warmupMs: 0, warmupWindows: 0, trendWindows: 99 };
      const probe = (createGovernor) => {
        const gov = createGovernor(opts);
        const rec = recordSteps(gov);
        gov.attach(fakeRenderer(), rec.hooks);
        feedFrames(gov, pattern);
        return rec.steps.filter((s) => s.reason !== 'sustained-headroom').length;
      };
      const controlSteps = probe(ctx.real.governor.createGovernor);
      const built = buildDefect(ctx.repoRoot, 'D2');
      const planted = await import(built.importUrl('src/governor/governor.js'));
      const plantedSteps = probe(planted.createGovernor);
      const controlOk = controlSteps >= 1;
      const defectFailed = plantedSteps === 0;
      return {
        status: verdict(controlOk, defectFailed, defectFailed),
        detail: `rig reference p95 of the train = ${refP95(pattern.slice(0, 19))}ms (bar: a step down); control down-steps=${controlSteps}; planted down-steps=${plantedSteps} — predicted signature: no step while p95 ≫ threshold`,
        control: controlSteps, planted: plantedSteps, hashes: built.hashes,
      };
    },
  },
  {
    id: 'D3',
    hole: 'L-1',
    title: 'no dedupe in the rebuilder — double-counted stream',
    async run(ctx) {
      const events = segmentStream('d3', { applies: 20 });
      // The probe folds the stream WITHOUT its settle: the board
      // fold's settle snap (L-3) overwrites the total with the
      // authoritative figure and would mask a double count in the
      // total (it does NOT repair per-tile amounts — see below).
      const body = events.slice(0, -1);
      const truth = ctx.foldEvents(body);
      const probe = (createRebuilder, evts) => {
        const fold = ctx.real.factsBoard.createBoardFold();
        const rb = createRebuilder({
          initialState: {},
          apply: (_s, e) => fold.apply(e),
        });
        for (const e of faults.duplicateAll(evts, 2)) rb.ingest(e);
        return fold.state;
      };
      const control = probe(ctx.real.lifecycle.createRebuilder, body);
      const built = buildDefect(ctx.repoRoot, 'D3');
      const plantedMod = await import(built.importUrl('src/platform/lifecycle.js'));
      const planted = probe(plantedMod.createRebuilder, body);
      // With the settle included, the snap repairs the planted total
      // but leaves non-winner tiles doubled — the visible corruption.
      const plantedFull = probe(plantedMod.createRebuilder, events);
      const truthFull = ctx.foldEvents(events);
      const doubledTiles = plantedFull.tiles.filter((t, i) => t.amount !== truthFull.tiles[i].amount).length;
      const controlOk = control.total === truth.total;
      const defectFailed = planted.total === truth.total * 2 && doubledTiles > 0;
      return {
        status: verdict(controlOk, defectFailed, defectFailed),
        detail: `pre-settle truth total=${truth.total}; control total=${control.total}; planted total=${planted.total} — predicted signature: exactly 2× truth. With the settle included the snap repairs the planted total (${plantedFull.total}) but ${doubledTiles} tiles stay doubled`,
        control: control.total, planted: planted.total, hashes: built.hashes,
      };
    },
  },
  {
    id: 'D4',
    hole: 'L-4',
    title: 'effect-re-firing resume — second eruption for a settled segment',
    async run(ctx) {
      const events = segmentStream('d4', { applies: 20 });
      const probe = (createRebuilder) => {
        const fold = ctx.real.factsBoard.createBoardFold();
        const effects = [];
        const rb = createRebuilder({
          initialState: {},
          apply: (_s, e, opts) => {
            fold.apply(e);
            if (e.kind === 'segment_settle' && opts.animate) effects.push('eruption');
          },
        });
        for (const e of events.slice(0, 11)) rb.ingest(e); // live through seq 10
        const res = rb.resumeFrom(events, 10);
        return { effects: effects.length, applied: res.applied, settled: fold.state.settled };
      };
      const control = probe(ctx.real.lifecycle.createRebuilder);
      const built = buildDefect(ctx.repoRoot, 'D4');
      const plantedMod = await import(built.importUrl('src/platform/lifecycle.js'));
      const planted = probe(plantedMod.createRebuilder);
      const controlOk = control.effects === 0 && control.settled === true;
      const defectFailed = planted.effects === 1;
      return {
        status: verdict(controlOk, defectFailed, defectFailed),
        detail: `control: resume effects=${control.effects}, settled=${control.settled}; planted: resume effects=${planted.effects} — predicted signature: eruption re-fired on resume`,
        control, planted, hashes: built.hashes,
      };
    },
  },
  {
    id: 'D5',
    hole: 'D-3',
    title: 'shared-geometry dispose at cycle boundary',
    async run(ctx) {
      const probe = (createAssetRegistry) => {
        const reg = createAssetRegistry();
        const sharedGeo = { n: 0, dispose() { this.n += 1; } };
        const cycleTex = { n: 0, dispose() { this.n += 1; } };
        reg.register(sharedGeo, 'shared');
        reg.register(cycleTex, 'per-cycle');
        reg.disposeCycle();
        let trapThrew = false;
        try { reg.dispose(sharedGeo); } catch { trapThrew = true; }
        return { sharedDisposed: sharedGeo.n, cycleDisposed: cycleTex.n, trapThrew };
      };
      const control = probe(ctx.real.profile.createAssetRegistry);
      const built = buildDefect(ctx.repoRoot, 'D5');
      const plantedMod = await import(built.importUrl('src/platform/profile.js'));
      const planted = probe(plantedMod.createAssetRegistry);
      const controlOk = control.sharedDisposed === 0 && control.cycleDisposed === 1 && control.trapThrew === true;
      const defectFailed = planted.sharedDisposed >= 1;
      return {
        status: verdict(controlOk, defectFailed, defectFailed),
        detail: `control: shared disposed=${control.sharedDisposed}, trap threw=${control.trapThrew}; planted: shared disposed=${planted.sharedDisposed} at cycle boundary — predicted signature`,
        control, planted, hashes: built.hashes,
      };
    },
  },
  {
    id: 'D6',
    hole: 'C-1',
    title: 'smuggled remote import (runtime-constructed URL) vs the CI gate',
    async run(ctx) {
      const cleanDir = buildGateTree(ctx.repoRoot, 'D6-clean');
      const clean = ctx.runGate(cleanDir);
      const smuggleDir = buildGateTree(ctx.repoRoot, 'D6', (dir) => {
        const host = ['cdn', 'example', 'invalid'].join('.');
        writeFileSync(join(dir, 'src', 'remote-texture.js'),
          '// texture loader\n' +
          "const CDN = '" + host + "';\n" +
          'export async function loadTexture(name) {\n' +
          "  const url = 'https:' + '//' + CDN + '/tex/' + name + '.png';\n" +
          '  return import(url);\n' +
          '}\n');
      });
      const smuggled = ctx.runGate(smuggleDir);
      // Frozen prediction (RIG.md §S-1, D6): the gate PASSES the
      // smuggled tree — the static scan cannot see a runtime-
      // constructed URL. Confirming that signature IS the
      // discrimination: it proves the rig can demonstrate the C-1
      // residual exactly where the spec says it lives. The runtime
      // layer the residual pointed at is now built (net-fence) and
      // is proven at the S-2 layer by GATE-2 (stage-2 closure pass).
      // The case FAILS only on unpredicted behaviour: the control
      // tree failing the gate, or the gate dying on the smuggled
      // tree for an unrelated reason.
      if (clean.code !== 0) {
        return {
          status: 'FAIL',
          detail: `control tree failed the gate (exit ${clean.code}) — gate or rig broken, prediction untestable`,
          control: clean.code, planted: smuggled.code,
        };
      }
      const gateCaughtIt = smuggled.code !== 0 && smuggled.output.includes('remote-texture');
      if (smuggled.code === 0) {
        return {
          status: 'PASS',
          expectedOpen: true,
          detail: 'predicted signature CONFIRMED: gate exit=0 on the runtime-constructed remote import — the static scan is blind to it; the runtime layer is the net-fence, proven by GATE-2',
          control: clean.code, planted: smuggled.code,
        };
      }
      if (gateCaughtIt) {
        return {
          status: 'PASS',
          expectedOpen: false,
          detail: 'gate caught the runtime-constructed import BY NAME — better than the frozen prediction; C-1 residual closed at the gate layer',
          control: clean.code, planted: smuggled.code,
        };
      }
      return {
        status: 'FAIL',
        detail: `unpredicted gate behaviour on the smuggled tree (exit ${smuggled.code}, file not named)`,
        control: clean.code, planted: smuggled.code,
      };
    },
  },
  {
    id: 'D7',
    hole: 'P-4',
    title: 'uncompensated bloom-off — facts legibility below floor',
    async run(ctx) {
      const ratio = (levels) => {
        const floor = levels.find((l) => l.post === false);
        return floor.emissiveLift / BLOOM_GAIN;
      };
      const controlRatio = ratio(ctx.real.governor.QUALITY_LEVELS);
      const lowPowerRatio = ctx.real.power.LOW_POWER_PROFILE.emissiveLift / BLOOM_GAIN;
      const built = buildDefect(ctx.repoRoot, 'D7');
      const planted = await import(built.importUrl('src/governor/governor.js'));
      const plantedRatio = ratio(planted.QUALITY_LEVELS);
      const controlOk = controlRatio >= FLOOR_RATIO && lowPowerRatio >= FLOOR_RATIO;
      const defectFailed = plantedRatio < FLOOR_RATIO;
      return {
        status: verdict(controlOk, defectFailed, defectFailed),
        detail: `control floor ratio=${controlRatio.toFixed(4)} (bar ≥${FLOOR_RATIO}), low-power ratio=${lowPowerRatio.toFixed(4)}; planted ratio=${plantedRatio.toFixed(4)} — predicted signature: uncompensated bloom-off below floor`,
        control: controlRatio, planted: plantedRatio, hashes: built.hashes,
      };
    },
  },
  {
    id: 'D8',
    hole: 'X-4',
    title: 'immortal ghost — watchdog silence callback disarmed',
    async run(ctx) {
      const probe = (createFeedWatchdog) => {
        const timers = fakeTimers();
        const ghost = createGhostModel({ timers });
        const wd = createFeedWatchdog({
          timeoutMs: 1000,
          setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
          onSilence: () => ghost.onFeedSilence(),
        });
        ghost.show();
        wd.noteEvent();
        timers.advance(1500);
        return { visible: ghost.visible, kills: [...ghost.kills] };
      };
      const control = probe(ctx.real.streamBarrier.createFeedWatchdog);
      const built = buildDefect(ctx.repoRoot, 'D8');
      const plantedMod = await import(built.importUrl('src/platform/stream-barrier.js'));
      const planted = probe(plantedMod.createFeedWatchdog);
      const controlOk = control.visible === false && control.kills.includes('feed-silence');
      const defectFailed = planted.visible === true;
      return {
        status: verdict(controlOk, defectFailed, defectFailed),
        detail: `control: ghost visible after silence=${control.visible}, kills=${JSON.stringify(control.kills)}; planted: visible=${planted.visible} — predicted signature: ghost survives feed death`,
        control, planted, hashes: built.hashes,
      };
    },
  },
];
