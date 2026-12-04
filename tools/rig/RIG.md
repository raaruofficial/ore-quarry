# RIG.md — Seeker Platform Framework stage-2 crack rig

**FROZEN before the first run (2026-12-04).** This file is the case
list and the pass bars. It does not change after a run starts; a case
that cannot pass as written is reported failed/open against its hole
ID, never quietly re-barred. Spec: `SEEKER_FRAMEWORK_HOLES_2026-12-04.md`
§S. Dispositions: `PLATFORM.md` appendix.

## Artifact under test

The platform layer on branch `preemptive-platform`:
`src/governor/governor.js`, `src/platform/*.js`,
`src/facts-floor.manifest.json`, `FEED_CONTRACT.md`,
`tools/check-budgets.mjs`. The runner hashes these files (sha256 over
sorted `path + content`) at the start of every run and prints the
hash; a verdict names the hash it ran against. A different hash is a
different artifact and a different verdict.

## Determinism law (S-0)

- All timing is virtual: a scripted frame clock feeds exact frame-time
  sequences; timers are fake and advanced by hand; wall clocks are
  stubs. Headless GPU timing is NEVER evidence — the rig proves logic,
  the device plan proves physics (S-3).
- The stream player injects named faults (duplicate / drop / reorder /
  malformed / clock jump) from scripts written here, not improvised.
- Grades are per surface and never upgraded silently:
  `headless-deterministic` is the highest grade this rig can award.

## S-1 — planted-defect discrimination (runs FIRST)

Each defect is a mutation of the real artifact, applied by the rig to
a throwaway copy (anchor-verified, hashed), run against the SAME case
as the real build. **Control:** the real build must PASS the case.
**Defect:** the mutated build must FAIL with the predicted signature.
A defect that passes — or fails with the wrong signature — means the
rig has no verdict power for that hole: the run stops, S-2 does not
execute, and the rig is fixed first. After S-1 the mutated copies are
deleted and the rig asserts the residue is zero and the real tree's
hash is unchanged.

| ID | Planted defect | Case | Predicted failure signature |
|---|---|---|---|
| D1 | Governor hysteresis removed (symmetric thresholds, zero dwell, instant step-up) | oscillating frame curve around the step threshold | step count over the curve exceeds the frozen bound (step-storm report) |
| D2 | Governor steps on window AVERAGES only (percentiles replaced by the mean) | spike train: fast frames + 8% spikes; average fps healthy, p95 frame time in breach | planted build takes NO step down while the rig's reference p95 shows breach (hitch blindness) |
| D3 | Feed rebuilder dedupe removed | duplicated-deploy stream | accumulated total ≠ ground-truth total (double-count) |
| D4 | Resume re-fires effects (resume applies with animation on) | hide during eruption, then resume | effect log shows an eruption fired during resume for an already-settled segment |
| D5 | Asset registry frees SHARED assets at cycle disposal (trap removed) | register shared + per-cycle, dispose cycle | shared asset's dispose() was called (shared furniture freed) |
| D6 | Smuggled remote asset: dynamic remote `import()` in a source file | CI budget gate on the mutated tree | gate exits non-zero NAMING the remote load |
| D7 | Bloom-off uncompensated (post-off emissiveLift 1.3 → 1.0) | facts-legibility model at the floor tier | winner/fact luminance ratio < 0.80 floor (facts-floor contrast failure) |
| D8 | Feed watchdog never fires (silence callback disarmed) | feed death mid-segment | ghost still visible after the silence timeout (ghost watchdog failure) |

Legibility model (D7 and FACTS-1), stated once: fact-channel
luminance = base emissive × (bloom on ? BLOOM_GAIN 1.6 : emissiveLift
of the active level). Floor: the lowest tier's luminance must be
≥ 0.80 × the full tier's. This is a model of legibility, graded
headless-deterministic — the device plan owns real contrast.

## S-2 — the crack-list (case groups; hole IDs in brackets)

### Governor dynamics
- **GOV-1** thermal decay curve → floor region, monotone quality loss,
  total applied steps ≤ 7 (ladder depth), zero step-ups during decay. [G-2/G-4]
- **GOV-2** cold-start compile storm (tagged compile frames + 300 ms
  storm inside the warmup grace) → zero step-downs during the storm,
  level still 0 when the storm ends. [G-3]
- **GOV-3** step-up latch: K=3 step-ups each reversed within 60 s →
  step-up latched for the session; unlimited later headroom produces
  zero further step-ups. [G-4]
- **GOV-4** thermal veto: thermal probe warm → sustained perfect
  headroom produces zero step-ups. [G-4]
- **GOV-5** spike train (8 ms frames, every 12th frame 40 ms; average
  fps ≈ 94 at a 60 fps target) → p95 breach detected, governor steps
  down; hitch log records the >100 ms class only when fed such frames. [G-1]
- **GOV-6** hitch log: fed 150 ms frames are logged as hitch events
  with a cause tag; sub-100 ms frames are not logged. [G-1]
- **GOV-7** CPU-stall attribution: long frames fully explained by
  injected long tasks → ZERO quality steps, `onCpuBound` fires;
  identical frames with no long tasks → governor steps down. [G-8]
- **GOV-8** 120 Hz cadence: refreshHz 120, target 60 → frame budget
  reads 2 vsync intervals; steady 8.3 ms cadence is read as headroom,
  never as a breach. [G-8]
- **GOV-9** eruption window: effects lock held across a spike storm →
  zero applied quality changes inside the window; the pending step
  applies once at unlock. [G-5]
- **GOV-10** mode-switch continuity: a thermal trend built across a
  `setTargetFps` switch still fires (estimator history survives). [G-10]
- **GOV-11** persisted-tier cold start: persisted level 5 → new
  session starts at level 6 and cannot step up without sustained
  headroom. [G-9]
- **GOV-12** step budget: an oscillating curve long enough to demand
  > budget steps → applied steps stop at the budget and the latch is
  reported in state. [G-2]
- **GOV-13** step-cost exclusion: frames inside the post-step
  exclusion window (250 ms) never enter the estimator — a step caused
  by a storm does not cascade into a second step from its own
  reallocation frames. [G-2]

### Facts floor under duress
- **FACTS-1** lowest governor tier + low-power profile combined, on a
  real fixture fold: winner legibility ratio ≥ 0.80 (model above),
  totals exactly equal ground truth, every deploy's actor still
  reachable in the fold (count preserved). [G-6/P-4/G-7]
- **FACTS-2** data-channel values identical at every governor tier:
  fold totals, winner, per-tile amounts, actor counts — byte-identical
  state across all 8 levels. [G-6]
- **FACTS-3** combined resolution floor: profile DPR cap × floor
  render scale is computed and reported; the facts (totals, winner)
  render in the DOM board at native resolution — board text contains
  the exact total and winner at the floor tier. [G-7]

### Stream torture
- **STREAM-1** duplicate flood (every event ×3 through validator +
  barrier + rebuilder): accumulated totals exactly equal ground
  truth. [L-1]
- **STREAM-2** drop burst (20% of deploys dropped): settlement still
  arrives (degraded via barrier timeout, missing seqs named) and the
  fold SNAPS to the settlement's authoritative totals. [L-3]
- **STREAM-3** reorder storm (events shuffled inside a 5-event
  window): the settle is held until seq is contiguous, then delivered
  whole (not degraded); final fold equals ground truth. [L-2]
- **STREAM-4** malformed corpus (out-of-range cell, negative/float/
  over-envelope money, markup handle, non-object, missing kind):
  every event rejected whole, zero throws, fold state untouched. [X-5]
- **STREAM-5** numeric envelope: per-field — amount = 2^53−1 accepted,
  2^53 rejected. Aggregate — two in-envelope amounts whose sum leaves
  the safe range: the rig records what the fold does (expected:
  silent rounding → residual finding, reported, not re-barred). [X-7]

### Lifecycle
- **LIFE-1** hide mid-eruption: settle applied live (effect fires
  once), hide, resume over the same stream → state settled, effect
  count still 1, zero effects fired during resume. [L-4]
- **LIFE-2** hide across 3 segments: resume lands on the CURRENT
  segment's state; missed segments collapse to close summaries
  (count = 3 recorded, none animated into the scene). [L-5]
- **LIFE-3** 24 h simulated firehose (1,440 segments × ~200 events,
  contract retention: current segment + previous close summary):
  retained event count stays ≤ one segment + 1 summary at all times;
  heap growth hour-1 → hour-24 < 5 MB (gc-forced checkpoints; if gc
  is unavailable the retained-count bound alone carries the case and
  the report says so). [L-6]
- **LIFE-4** 200 visibility flaps (hidden < debounce each): zero
  onPause calls, zero onResume calls, zero governor resets. [L-7]
- **LIFE-5** wall-clock jump ±1 h mid-segment: the ghost still dies
  at the settle event; monotonic-time expiry also kills it when the
  wall clock jumps BACKWARD past expiry. [L-8]
- **LIFE-6** process death: cursor persisted mid-segment; cold start
  re-enters via snapshot + stream tail → state exactly equals the
  uninterrupted fold. [L-9]

### Power
- **PWR-1** Battery API absent, no proxy → guard reports
  sensing `none` out loud. Absent + proxy pressure high → sensing
  `proxy`, low-power engages. [P-1]
- **PWR-2** charging flap at 1 Hz for 10 simulated minutes against a
  120 s dwell → at most 1 profile flip. [P-2]
- **PWR-3** spring stability: the framework's reference spring
  (dt-based, clamped) settles at BOTH 30 fps and 60 fps frame scripts:
  final error < 1% of step, overshoot < 25%, no NaN, no growth. [P-3]

### Profile & GL
- **PROF-1** UA/capability matrix: seeker / desktop / low / TV /
  desktop-mode phone / unknown future handset — tier and particle
  path sane for each; capability flags (webgl2 off, float off)
  refine the particle path regardless of UA confidence. [D-1]
- **PROF-2** float-FBO absent → `particlePath: 'cpu-sprites'` named
  (the fallback system's existence is the scene's; the naming is the
  framework's). [D-4]
- **PROF-3** context lost mid-segment: fold freezes, events buffer,
  DOM facts board renders the frozen state exactly; restore flushes
  with animation suppressed and the rebuilt state equals ground
  truth. GL unsupported at boot → probe says so and the board path
  is taken. [D-5]
- **PROF-4** shared-asset dispose trap fires (throws) in the real
  build. [D-3]
- **PROF-5** runtime load probe (D-2): **expected OPEN** — no probe
  exists in the artifact; the case records the absence. Not
  re-barred: D-2 stays open until a probe lands.

### Input
- **IN-1** tap storm at segment close: 500 `pickNow` taps during a
  pointermove storm → 500 raycasts (zero dropped taps), moves still
  coalesce to one raycast per frame. [I-1]
- **IN-2** shader-displaced rig picking [I-2]: **NOT-RUN** — no
  picking implementation exists in the artifact (scene shell is a
  stub; disposition SHELL). Recorded absent, not passed.
- **IN-3** gesture discrimination [I-3]: **NOT-RUN** — same absence.

### Motion & safety
- **MOT-1** reduced-motion run: strobe guard cap = 0, shake/punch
  refused, and the settlement FACT still renders (board shows winner)
  in the reduced representation. [X-1]
- **MOT-2** motherlode replay through the strobe guard: admitted
  full-screen flashes in any 1 s window ≤ 3, across the whole
  fixture's highlight events. [X-1]

### Ghost
- **GHOST-1** feed death mid-segment → ghost killed within the
  watchdog timeout (fake timers), without any further stream event. [X-4]
- **GHOST-2** framework half of distinguishability: at EVERY governor
  tier and in low-power, the ghost's kill channels (settle event,
  silence watchdog, monotonic expiry) still function — quality
  machinery cannot keep a ghost alive. (The non-convergent visual
  channel itself is SHELL; recorded as such.) [X-4]

### Determinism
- **DET-1** livery golden vectors [X-6]: **NOT-RUN** — no livery
  derivation exists in the artifact (fixtures carry seeds only;
  disposition SHELL). Recorded absent, not passed.
- **DET-2** straight-vs-scrubbed replay: every fixture round played
  straight vs scrubbed (seek to multiple offsets, back and forth) →
  board state at each checkpoint deep-equals the straight prefix
  state. Diff = zero. [X-9]
- **DET-3** max-value fixtures: amounts at the envelope edge fold
  exactly (BigInt ground truth) while each amount is in-envelope. [X-7]

### Gate (each must fail the CI gate BY NAME)
- **GATE-1** literal remote URL / remote import in a source file →
  gate fails naming the file and URL. [C-1 static layer]
- **GATE-2** dynamically constructed remote URL (string concat, no
  literal in source) → **expected OPEN**: the static gate is blind
  to it; the runtime-interception layer (C-1 second layer) does not
  exist yet. Recorded with evidence, not re-barred.
- **GATE-3** dependency balloon: many individually-legal dist files
  over the TOTAL envelope → gate fails naming the total. [C-2]
- **GATE-4** stale artifact: dist stamp naming a different framework
  version → gate fails naming the mismatch; on the clean tree the
  gate prints the shipped artifact's sha256. [C-3]
- **GATE-5** heap-blow fixture (a source pattern whose runtime heap
  cost is enormous but whose bytes are small) → **expected OPEN**:
  the gate has no runtime smoke; recorded with evidence. [C-4]
- **GATE-6** lever-vs-manifest violation (manifest copy with a DATA
  channel's floor removed and a lever wired to shed it) → gate fails
  naming the channel. [C-5]

## Grading (S-3)

- Every case reports PASS / FAIL / OPEN / NOT-RUN with its hole IDs,
  on the pinned artifact hash.
- OPEN means the case ran and the artifact does not meet the bar (or
  the surface is specified but unimplemented); NOT-RUN means the
  surface does not exist in the artifact at all. Neither is a pass.
- The rig's ceiling grade is `headless-deterministic`. Governor timing
  claims and all concept-spec §2.9 budgets remain estimates until the
  §2.8 device measurement plan runs — the rig proves logic, the
  device proves physics.

---

## Errata — recorded after the first runs, 2026-12-04 (bars above unchanged)

The freeze held: no bar above was edited. The first runs found four
defects in the RIG itself and one mis-stated bar; they are recorded
here so the results can be read against what actually ran.

1. **Harness float drift (found by S-1, run 1).** `windowOfFps`
   built windows from a rounded frame count; 12 × (1000/60) sums to
   199.99999999999997 < 200, so governor windows drifted one frame
   against the script and straddled the good/bad boundary — the D1
   discrimination margin collapsed to a single step. Fixed: windows
   accumulate whole frames until the window is full. S-1 re-run in
   full after the fix (the runner always re-runs S-1 first).
2. **D3 probe masked by the settle snap (found by S-1, run 1).** The
   no-dedupe probe folded the full stream through the board fold,
   whose settle snap overwrote the doubled total with the
   authoritative figure — the planted defect "passed". Fixed: the
   probe folds the pre-settle body (and reports that with the settle
   included, non-winner tiles stay doubled — the snap repairs the
   total, not the tiles). This masking behaviour is itself a finding
   about L-3's mitigation scope, carried in the D3 detail.
3. **GOV-11 bar mis-stated the G-9 design.** The frozen bar said a
   returning session "resumes at the recorded level". PLATFORM.md's
   G-9 disposition and the governor's header both specify the
   conservative restart: cold start begins ONE TIER BELOW the
   persisted stable tier and earns its way back, reversal count
   carried as a hint. The governor implements its documented design;
   the case was corrected to test that contract. The discrepancy is
   recorded here rather than silently re-barred.
4. **Case-code defects (found by S-2, run 1).** GOV-3 read
   `state.stepReversals` (the state field is `stepUpReversals`);
   FACTS-3 asserted a floor renderScale of 0.5 from memory (the
   ladder declares 0.6 — the bar's substance, reported == declared,
   is unchanged); GATE-5's probe matched the word "heap" in gate
   comments (the probe now looks for an actual measurement call).
   All three fixed in the case code; no bar changed.
5. **D1 pattern confounded by the thermal trend (found by S-1,
   run 2).** With the governor's default 3-window trend, the
   [60, 60, 40] pattern itself reads as a thermal decline, and the
   G-4 thermal veto then dominated both governors on the curve —
   the mutant ratcheted to the floor on trend steps alone, masking
   the G-2 hysteresis signature D1 exists to discriminate. The case
   now passes `trendWindows: 99` identically to control and mutant,
   isolating G-2 (the same isolation GOV-5/12/13 use); the trend
   interaction is real and is covered by GOV-1/GOV-10. S-1 re-run
   in full after the change.

---

## Addendum — stage-2 closure pass, 2026-12-04 (later the same day)

The frozen bars above stand. What changed is the ARTIFACT: the five
residuals the first run left open were built, and three cases whose
frozen text pre-registered an expected OPEN now assert the closed
behaviour. The changes are recorded here, not edited into the bars:

- **PROF-2** (was the run's one FAIL): `disposeObject` gained
  disposal-cycle dedupe. The bar is unchanged (exactly 1 each); the
  artifact now meets it.
- **STREAM-5**: the bar always allowed PASS (it recorded OPEN only
  while the aggregate rounded). The fold now accumulates in BigInt;
  the case also asserts the per-tile total is exact.
- **GATE-2**: was "expected OPEN" because the runtime layer did not
  exist. It now exists (`src/platform/net-fence.js`); the case keeps
  the static-blindness half (gate exit 0 on the smuggled tree) and
  adds the runtime half: the assembled URL refused on fetch, the
  import hook, WebSocket, and XHR, with the network never touched.
- **GATE-5**: was "expected OPEN" (the gate measured no heap). The
  gate now verifies the rig's LIFE-3 evidence (gate section 5);
  the case asserts all four directions — fresh PASS ships, missing /
  failing / 15-day-old evidence each fail the gate by name.
- **PROF-5**: was "expected OPEN" (no probe existed). The probe now
  exists (`runLoadProbe`); the case asserts downgrade-only
  semantics against stubbed measurements plus a bounded real run.
- **STREAM-6** (new case, L-3): the mid-segment `snapshot` event —
  a planted-corrupted fold reconciles exactly, the settle still
  lands, and a snapshot ingested live applies with animation
  suppressed. Added by this pass; the frozen list's STREAM-2 covers
  the settle-snap half of L-3 only.
- **S-1 D6** is untouched in logic; its detail text now names the
  net-fence (via GATE-2) as the runtime layer its signature points
  at, instead of "stays OPEN".

Closure run: **S-1 8/8; S-2 53 pass / 0 fail / 0 open / 1 not-run
of 54** (DET-1 remains NOT-RUN — no livery derivation exists in
this build; it must never be reported as a pass). Artifact pin for
the closure run is in RESULTS_2026-12-04.md (16 files — the fence
joined the pinned set).
