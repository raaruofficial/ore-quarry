// run-rig.mjs — stage-2 crack rig runner.
//
// Order is law (RIG.md, frozen before the first run):
//   1. pin the artifact by hash;
//   2. S-1 DISCRIMINATION — the rig must fail every planted defect
//      with its predicted signature while the control passes;
//   3. delete the planted builds, assert zero residue, re-pin;
//   4. S-2 runs ONLY if S-1 is fully green — a rig that cannot tell
//      a broken governor from a working one has no verdict power;
//   5. results land in results-2026-12-04.json + RESULTS_2026-12-04.md.
//
// Exit code: 1 if S-1 is not green or any case FAILs unexpectedly.
// OPEN / NOT-RUN are pre-registered expectations (RIG.md) and are
// reported, never converted into passes.

import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// LIFE-3's heap checkpoints need a forcible GC; re-exec once with it.
if (typeof globalThis.gc !== 'function' && !process.env.RIG_GC_REEXEC) {
  const res = spawnSync(
    process.execPath,
    ['--expose-gc', fileURLToPath(import.meta.url), ...process.argv.slice(2)],
    { stdio: 'inherit', env: { ...process.env, RIG_GC_REEXEC: '1' } },
  );
  process.exit(res.status ?? 1);
}

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const governor = await import('../../src/governor/governor.js');
const lifecycle = await import('../../src/platform/lifecycle.js');
const profile = await import('../../src/platform/profile.js');
const power = await import('../../src/platform/power.js');
const factsBoard = await import('../../src/platform/facts-board.js');
const factsFloor = await import('../../src/platform/facts-floor.js');
const validate = await import('../../src/platform/validate.js');
const streamBarrier = await import('../../src/platform/stream-barrier.js');
const input = await import('../../src/platform/input.js');
const strobe = await import('../../src/platform/strobe-guard.js');
const glGuard = await import('../../src/platform/gl-guard.js');
const version = await import('../../src/platform/version.js');
const netFence = await import('../../src/platform/net-fence.js');

const { artifactHash } = await import('./harness.mjs');
const { cleanupPlanted, plantedResidue } = await import('./defects.mjs');
const { S1_CASES } = await import('./cases-s1.mjs');
const { S2_CASES } = await import('./cases-s2.mjs');

const fixtures = {};
for (const name of ['round-ordinary-1', 'round-ordinary-2', 'round-ordinary-3', 'round-crowded', 'round-motherlode']) {
  fixtures[name] = JSON.parse(readFileSync(join(repoRoot, 'fixtures', 'rounds', name + '.json'), 'utf8'));
}
const manifest = JSON.parse(readFileSync(join(repoRoot, 'src', 'facts-floor.manifest.json'), 'utf8'));

function runGate(dir) {
  try {
    const out = execFileSync(
      process.execPath,
      [join(dir, 'tools', 'check-budgets.mjs')],
      { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return { code: 0, output: out };
  } catch (e) {
    return { code: e.status ?? 1, output: String(e.stdout ?? '') + String(e.stderr ?? '') };
  }
}

const ctx = {
  repoRoot,
  fixtures,
  manifest,
  runGate,
  foldEvents: (events) => factsBoard.foldEvents(events),
  real: {
    governor, lifecycle, profile, power, factsBoard, factsFloor,
    validate, streamBarrier, input, strobe, glGuard, version, netFence,
  },
};

async function runCases(cases, label) {
  const results = [];
  for (const c of cases) {
    let r;
    try {
      r = await c.run(ctx);
    } catch (e) {
      r = { status: 'FAIL', detail: 'case threw: ' + (e?.stack ?? e) };
    }
    const row = { id: c.id, hole: c.hole, title: c.title, ...r };
    results.push(row);
    console.log(`  [${row.status}] ${row.id} (${row.hole}) ${row.title}\n         ${row.detail}`);
  }
  console.log(`  — ${label}: ${results.filter((r) => r.status === 'PASS').length} pass, ` +
    `${results.filter((r) => r.status === 'FAIL').length} fail, ` +
    `${results.filter((r) => r.status === 'OPEN').length} open, ` +
    `${results.filter((r) => r.status === 'NOT-RUN').length} not-run of ${results.length}`);
  return results;
}

const pinBefore = artifactHash(repoRoot);
console.log('SEEKER PLATFORM FRAMEWORK — STAGE-2 CRACK RIG');
console.log(`artifact pin (sha256 over ${pinBefore.files.length} files): ${pinBefore.hash}`);
console.log('\n== S-1 DISCRIMINATION (planted defects) ==');
const s1 = await runCases(S1_CASES, 'S-1');

cleanupPlanted(repoRoot);
const residue = plantedResidue(repoRoot);
const pinAfter = artifactHash(repoRoot);
const residueOk = !residue && pinAfter.hash === pinBefore.hash;
console.log(`  planted-build residue after cleanup: ${residue ? 'PRESENT (FAIL)' : 'zero'}; artifact hash unchanged: ${pinAfter.hash === pinBefore.hash}`);

const s1Green = s1.every((r) => r.status === 'PASS') && residueOk;

const report = {
  artifactPin: pinBefore.hash,
  pinFiles: pinBefore.files,
  residueOk,
  s1Green,
  s1,
  s2: null,
};

if (!s1Green) {
  console.log('\nS-1 IS NOT GREEN — the rig has no verdict power. S-2 NOT RUN.');
  writeFileSync(join(repoRoot, 'tools', 'rig', 'results-2026-12-04.json'), JSON.stringify(report, null, 2));
  process.exit(1);
}

console.log('\n== S-2 CRACK-LIST ==');
const s2 = await runCases(S2_CASES, 'S-2');
report.s2 = s2;
writeFileSync(join(repoRoot, 'tools', 'rig', 'results-2026-12-04.json'), JSON.stringify(report, null, 2));

// Mechanical per-surface rollup for RESULTS_2026-12-04.md. Grades are
// never upgraded silently: a surface with an OPEN or NOT-RUN case is
// not rig-proven, whatever its passes say.
const SURFACES = [
  ['Governor dynamics', 'GOV'],
  ['Facts floor', 'FACTS'],
  ['Stream integrity', 'STREAM'],
  ['Lifecycle & resume', 'LIFE'],
  ['Power', 'PWR'],
  ['Profile & environment', 'PROF'],
  ['Input', 'IN'],
  ['Motion safety', 'MOT'],
  ['Ghost death', 'GHOST'],
  ['Context loss & fallback', 'GL'],
  ['Determinism', 'DET'],
  ['CI gates', 'GATE'],
];
function surfaceGrade(prefix) {
  const rows = s2.filter((r) => r.id.startsWith(prefix));
  if (rows.some((r) => r.status === 'FAIL')) return 'FAIL — open failure(s) below';
  if (rows.some((r) => r.status === 'OPEN' || r.status === 'NOT-RUN')) return 'PARTIAL — pre-registered open item(s) below';
  return 'RIG-PROVEN (logic)';
}
const md = [];
md.push('# Stage-2 crack rig — results, 2026-12-04');
md.push('');
md.push(`Artifact pin (sha256): \`${pinBefore.hash}\` over ${pinBefore.files.length} files. Planted-build residue after S-1 cleanup: ${residueOk ? 'zero, hash unchanged' : 'PRESENT — see runner output'}.`);
md.push('');
md.push('The rig proves LOGIC. Physics — sustained fps, thermal behaviour, real heap, real WebView quirks — is proven by the device plan and the adopting title\'s measurement pass, never by this rig. Grades below are per-surface and are never upgraded silently.');
md.push('');
md.push('## S-1 discrimination');
md.push('');
for (const r of s1) md.push(`- **[${r.status}] ${r.id}** (${r.hole}) ${r.title} — ${r.detail}`);
md.push('');
md.push('## S-2 crack-list');
md.push('');
for (const r of s2) md.push(`- **[${r.status}] ${r.id}** (${r.hole}) ${r.title} — ${r.detail}`);
md.push('');
md.push('## Per-surface grades (rig layer)');
md.push('');
for (const [name, prefix] of SURFACES) md.push(`- **${name}:** ${surfaceGrade(prefix)}`);
md.push('');
md.push('## Open items');
md.push('');
const open = [...s1, ...s2].filter((r) => r.status === 'FAIL' || r.status === 'OPEN' || r.status === 'NOT-RUN');
if (open.length === 0) md.push('- none');
for (const r of open) md.push(`- **${r.id} (${r.hole}) — ${r.status}:** ${r.detail}`);
md.push('');
writeFileSync(join(repoRoot, 'tools', 'rig', 'RESULTS_2026-12-04.md'), md.join('\n'));

const unexpectedFails = s2.filter((r) => r.status === 'FAIL');
console.log(`\nRIG RUN COMPLETE — S-1 green: ${s1Green}; S-2 unexpected failures: ${unexpectedFails.length}`);
process.exit(unexpectedFails.length > 0 ? 1 : 0);
