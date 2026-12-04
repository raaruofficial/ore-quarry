// defects.mjs — S-1 planted-defect builder.
//
// Each defect is the REAL artifact with one named mutation, applied to
// a throwaway copy under tools/rig/.planted/<ID>/. Mutations are
// anchor-verified: if an anchor string is not found exactly once in
// the real source, the builder throws — a defect that cannot be built
// as specified is a rig failure, never a silent variant. Every built
// defect is hashed (the swap-by-hash control), and cleanup() deletes
// the whole .planted tree; the runner re-hashes the real artifact
// afterwards and asserts the residue is zero.

import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PLANTED_ROOT = 'tools/rig/.planted';

// The mutation sets. Anchors are exact strings from the artifact as
// landed on preemptive-platform (post stage-2 governor rework).
export const DEFECTS = {
  // Governor with hysteresis removed: symmetric thresholds, zero
  // dwell, instant step-up, no step budget, no step-cost exclusion,
  // no warmup. Signature: step-storm on an oscillating curve.
  D1: {
    hole: 'G-2',
    files: ['src/governor/governor.js'],
    mutations: [
      { file: 'src/governor/governor.js', find: 'options.upFps ?? targetFps * 0.995', replace: 'options.upFps ?? targetFps * 0.92' },
      { file: 'src/governor/governor.js', find: 'options.dwellDownMs ?? 3000', replace: 'options.dwellDownMs ?? 0' },
      { file: 'src/governor/governor.js', find: 'options.dwellUpMs ?? 6000', replace: 'options.dwellUpMs ?? 0' },
      { file: 'src/governor/governor.js', find: '? options.upWindows * windowMs : 16000', replace: '? 0 : 0' },
      { file: 'src/governor/governor.js', find: 'options.stepCostMs ?? 250', replace: 'options.stepCostMs ?? 0' },
      { file: 'src/governor/governor.js', find: 'options.stepBudget ?? 24', replace: 'options.stepBudget ?? 100000' },
      { file: 'src/governor/governor.js', find: 'options.warmupWindows ?? 2', replace: 'options.warmupWindows ?? 0' },
    ],
  },
  // Governor stepping on window averages only: both percentiles are
  // replaced by the window mean. Signature: spike-train blindness.
  D2: {
    hole: 'G-1',
    files: ['src/governor/governor.js'],
    mutations: [
      {
        file: 'src/governor/governor.js',
        find: 'const p50Ms = percentile(sorted, 0.5);',
        replace: 'const p50Ms = winSamples.reduce((a, b) => a + b, 0) / winSamples.length;',
      },
      {
        file: 'src/governor/governor.js',
        find: 'const p95Ms = percentile(sorted, 0.95);',
        replace: 'const p95Ms = p50Ms; // planted: average-only estimator',
      },
    ],
  },
  // Feed rebuilder with dedupe removed. Signature: double-count.
  D3: {
    hole: 'L-1',
    files: ['src/platform/lifecycle.js'],
    mutations: [
      {
        file: 'src/platform/lifecycle.js',
        find: "if (event.seq <= lastSeq) return 'duplicate';",
        replace: "if (event.seq < 0) return 'duplicate'; // planted: dedupe removed",
      },
    ],
  },
  // Resume that re-fires effects: resumeFrom applies with animation.
  // Signature: a second eruption for an already-settled segment.
  D4: {
    hole: 'L-4',
    files: ['src/platform/lifecycle.js'],
    mutations: [
      {
        file: 'src/platform/lifecycle.js',
        find: 'applyOne(event, false);',
        replace: 'applyOne(event, true); // planted: resume re-fires effects',
      },
    ],
  },
  // Asset registry that frees shared furniture at cycle disposal and
  // whose explicit-dispose trap is disarmed. Signature: shared asset
  // disposed at the cycle boundary.
  D5: {
    hole: 'D-3',
    files: ['src/platform/profile.js'],
    mutations: [
      {
        file: 'src/platform/profile.js',
        find: 'for (const asset of perCycle) free(asset);',
        replace: 'for (const asset of [...perCycle, ...shared]) free(asset); // planted: frees shared furniture',
      },
      {
        file: 'src/platform/profile.js',
        find: 'if (shared.has(asset)) {\n        throw new Error(',
        replace: 'if (false) {\n        throw new Error(',
      },
    ],
  },
  // Bloom-off uncompensated: the post-off level loses its emissive
  // lift. Signature: facts-legibility ratio below the 0.80 floor.
  D7: {
    hole: 'P-4',
    files: ['src/governor/governor.js'],
    mutations: [
      {
        file: 'src/governor/governor.js',
        find: 'post: false, emissiveLift: 1.3',
        replace: 'post: false, emissiveLift: 1.0',
      },
    ],
  },
  // Feed watchdog that never fires its silence callback. Signature:
  // the ghost survives feed death.
  D8: {
    hole: 'X-4',
    files: ['src/platform/stream-barrier.js'],
    mutations: [
      {
        file: 'src/platform/stream-barrier.js',
        find: '      silenced = true;\n      onSilence();',
        replace: '      silenced = true;\n      /* planted: onSilence disarmed */',
      },
    ],
  },
};

// D6 is a tree defect (gate case), built by buildGateTree() below.

function applyMutations(absFile, mutations) {
  let text = readFileSync(absFile, 'utf8');
  for (const m of mutations) {
    const occurrences = text.split(m.find).length - 1;
    if (occurrences !== 1) {
      throw new Error(
        `defect anchor not unique in ${absFile}: found ${occurrences}× ${JSON.stringify(m.find.slice(0, 60))}`,
      );
    }
    text = text.replace(m.find, m.replace);
  }
  writeFileSync(absFile, text);
}

function hashFile(abs) {
  return createHash('sha256').update(readFileSync(abs)).digest('hex');
}

// Build one module defect; returns { dir, importUrlFor(relFile), hash }.
export function buildDefect(repoRoot, id) {
  const spec = DEFECTS[id];
  if (!spec) throw new Error('unknown defect ' + id);
  const dir = join(repoRoot, PLANTED_ROOT, id);
  rmSync(dir, { recursive: true, force: true });
  const hashes = {};
  for (const rel of spec.files) {
    const dest = join(dir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(repoRoot, rel), dest);
    applyMutations(dest, spec.mutations.filter((m) => m.file === rel));
    hashes[rel] = hashFile(dest);
  }
  return {
    id,
    dir,
    hashes,
    importUrl: (rel) => pathToFileURL(join(dir, rel)).href,
  };
}

// Build a full gate tree (src/ + the gate script + the rig's results
// evidence, which gate section 5 verifies) with an extra mutation
// callback applied to the copy. Used by D6 and the GATE-* cases.
// Returns the tree dir.
export function buildGateTree(repoRoot, name, mutate) {
  const dir = join(repoRoot, PLANTED_ROOT, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'tools'), { recursive: true });
  cpSync(join(repoRoot, 'src'), join(dir, 'src'), { recursive: true });
  cpSync(join(repoRoot, 'tools', 'check-budgets.mjs'), join(dir, 'tools', 'check-budgets.mjs'));
  const rigSrc = join(repoRoot, 'tools', 'rig');
  if (existsSync(rigSrc)) {
    const results = readdirSync(rigSrc).filter((f) => /^results-.+\.json$/.test(f));
    if (results.length > 0) {
      mkdirSync(join(dir, 'tools', 'rig'), { recursive: true });
      for (const f of results) cpSync(join(rigSrc, f), join(dir, 'tools', 'rig', f));
    }
  }
  if (typeof mutate === 'function') mutate(dir);
  return dir;
}

export function cleanupPlanted(repoRoot) {
  rmSync(join(repoRoot, PLANTED_ROOT), { recursive: true, force: true });
}

export function plantedResidue(repoRoot) {
  return existsSync(join(repoRoot, PLANTED_ROOT));
}
