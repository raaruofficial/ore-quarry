# PLATFORM.md — the Seeker Platform Framework layer

**Status: standard-of-record for WebView-class Seeker titles from
2026-12-04.** Every estate title that ships a WebView scene on Seeker
adopts this layer (see FRAMEWORK.md for how). Native titles follow the
same principles as a checklist — governor, power, lifecycle, budgets —
implemented with native equivalents (dynamic resolution / quality tiers,
OS battery + thermal APIs, engine pause + state restore, asset budgets
in the native build pipeline).

This layer exists because the limits of Three.js-in-a-WebView on Seeker
are known in advance. Each limit gets its solution built BEFORE it is met
in production, not after. First example throughout: ORE Quarry (this
repo), whose fidelity spec (ORE_PIT_3D_CONCEPT §2) is where the numbers
come from.

## Limit → solution → where it lives

| # | Known limit | Preemptive solution | Where |
|---|---|---|---|
| 1 | **Thermals + GPU headroom** — a mid-range GPU (Mali-G615 class) throttles under sustained load; a scene tuned for the first 30 seconds is sludge by minute three | **Adaptive quality governor**: FPS-feedback loop (~2 s windows) walking one ladder in fixed order — render scale 1.0 → 0.85 → 0.7 → 0.6, then particle tiers, then post/bloom off. Step-ups need sustained headroom (hysteresis, no oscillation). A steady FPS decline at constant quality is treated as a thermal proxy and steps down *preemptively*. At attach it consults the title's facts-floor manifest (row 7) and refuses a ladder that could shed a protected channel; step application defers across the title's climax window (effects lock); the settled tier persists across sessions | `src/governor/governor.js` |
| 2 | **WebView memory fence** — a WebView's allowance is tighter than a native app's, inside RAM shared with OS + host; blow it and the platform kills the WebView | **Device profile + memory discipline**: UA/feature detection into capability classes (seeker / desktop / low / tv) with per-tier pixel-ratio caps (seeker ≤ 1.5) and budget hints; float-framebuffer probing names the particle path (GPU FBO or CPU-sprite fallback); an **asset ownership registry** (shared vs per-cycle) so reset disposal can never free the shared furniture. **Hard rule, encoded in the profile: no external textures** — imagery is procedural/emissive, generated on-device | `src/platform/profile.js` |
| 3 | **Battery** — full-tilt 3D is the fastest way to drain a 4,500 mAh handset; battery-hungry titles get uninstalled — and the Battery API does not exist in Android WebView | **Power guard with honest sensing**: it reports its own mode — `api` (Battery API or a native-shell bridge battery), `proxy` (pressure inferred from the governor's step-down/fps evidence), or `none` (says so, never silently passes). Low pressure ⇒ low-power profile (30 fps cap, particles halved, post off, compensating emissive lift); mode flips require a sustained state (dwell), so a flapping charge cable can't strobe the profile | `src/platform/power.js` |
| 4 | **Background death** — a hidden WebView stalls; on return a naive scene is frozen or seconds behind the world; and the WebView process itself can be killed outright | **Visibility lifecycle**: pause on hide — debounced, so a notification-shade flap costs nothing; on return, rebuild state by replaying the event stream after the last applied `seq` with animation suppressed — instantly correct, never re-animating history, **state restored, effects never re-fired**. A persisted cursor (segment + seq + snapshot) covers full process death: cold start re-enters via snapshot + stream. `prefers-reduced-motion` starts the scene in its calm profile | `src/platform/lifecycle.js` |
| 5 | **Budget drift** — limits agreed in a spec quietly stop being true as a title grows | **CI budget gate** (four checks): external asset URLs under `src/` fail the build; `dist/` must fit the transfer envelope; the **facts-floor manifest** must exist, validate, and wire levers only to sheddable channels; the **framework version** is stamped into the artifact, verified against the pin, checked against the known-bad registry, and the shipped artifact's sha256 is printed. It also prints the runtime budget reminders (draw calls, triangles, memory, heap) on every run — and states plainly that those are measured on-device, never by the gate | `tools/check-budgets.mjs`, wired into `.github/workflows/pages.yml` |
| 6 | **Touch / latency** — raw pointermove streams outrun the frame rate; naive picking raycasts the whole scene per event | **Throttled raycast helper**: moves only record the latest pointer; at most one raycast per animation frame, against the pickable (instanced) set only; taps use an immediate one-shot pick | `src/platform/input.js` |
| 7 | **Quality machinery rewriting the data** — a particle tier that sheds a data-bearing channel (ember density ∝ stake, rig count = miner count) doesn't degrade decoration, it falsifies the scene | **Facts-floor manifest**: every visual channel is declared DATA or DECORATION per title; the governor may shed DECORATION freely, and may touch DATA only through a declared floor representation that preserves the value (exact DOM number, count-preserving impostor). Undeclared = protected. Enforced at governor attach and in the CI gate | `src/platform/facts-floor.js` + the title's `src/facts-floor.manifest.json` |
| 8 | **WebGL death** — contexts are lost mid-session under memory pressure; with no GL the facts had no rendering at all | **GL guard + DOM facts board**: context-lost freezes the event fold (events buffer, nothing applies to a dead scene) and the title swaps in a dependency-free **DOM board** — segment, per-tile totals, winner — rendered from the same fold with zero GPU; on restore the buffer flushes as a resume and the scene rebuilds. GL unavailable at boot boots the board, not an error page | `src/platform/gl-guard.js`, `src/platform/facts-board.js` |
| 9 | **Settlement over an incomplete stream** — a settle event arriving before the events it settles fires the climax over missing data | **Stream barrier**: settlement-class events are held until the segment's `seq` is contiguous; a bounded wait, after which the settle applies flagged **degraded** with the missing seqs named and the incomplete settlement recorded as state. A feed watchdog in the same module kills time-lived overlays on stream silence — the framework owns their death, not the feed | `src/platform/stream-barrier.js` |
| 10 | **The climax as a safety surface** — eruption-class effects (flash, shake, FOV punch) can breach photosensitivity guidance and mock a reduced-motion setting that only calmed the chrome | **Strobe guard**: a hard, governor-independent cap of 3 full-screen flashes per second for ALL users (WCAG 2.3.1), enforced in the effect layer; suppressed flashes are counted and reported. Reduced motion forces the cap to zero and refuses shake/punch classes outright; the fact survives in the reduced representation | `src/platform/strobe-guard.js` |
| 11 | **A hostile or malformed feed** — unvalidated contract fields (out-of-range cell, negative amount, float money, markup in a display string) corrupt state or crash the loop, fleet-wide | **Validation layer** at the feed boundary: schema + range checks per event kind, money fields must be safe integers inside the declared numeric envelope, reject-and-log (never throw, never apply partially); display strings are data — rendered via `textContent` only | `src/platform/validate.js` |

## Framework rules that live here

- **Picking (hole I-2):** what the screen shows must be what the picker
  tests. Tiles pick analytically (grid math, exact). Rigs and other
  shader-displaced meshes pick via a GPU id-buffer pass, or via a CPU
  mirror of the *exact* phase function. **Pickable transforms must be
  CPU-mirrored; a transform that exists only in a shader is
  decoration-only and may never carry a pickable identity.**
  Raycast-against-rendered-instances is banned for shader-displaced
  meshes. (Rule is framework law; the picking implementation is the
  scene's — disposition SHELL, see appendix.)
- **Timing (hole L-8):** all internal timing — expiry, freshness,
  governor windows, barrier waits — runs on a monotonic clock.
  Wall-clock time is display-only. Anything time-lived on the stream
  dies event-keyed first and monotonic-time-keyed second, never the
  reverse.
- **Resume (hole L-4):** resume restores STATE, never EFFECTS.
  Transient effects fire only for events applied live inside their
  freshness window; a segment that settled while hidden lands settled,
  its outcome legible in state.

## Proof

`node tools/platform-smoke.mjs` drives every module with test doubles
(fake renderer, battery, element, timers, DOM) and asserts the logic —
108 checks: ladder order + hysteresis + thermal proxy + level floor,
tier classification + external-source refusal + disposal, power-mode
flips + hysteresis, pausable clock + non-animated history rebuild,
raycast coalescing — plus the fix-pass proofs: facts-floor enforcement
(manifest validation, lever wiring, governor attach refusal), effects
lock + tier persistence + mode bias, fold freeze + DOM facts board
rendered from a real fixture fold, version pinning, power proxy
sensing + dwell, stream-barrier hold + degraded timeout, strobe
limiter math, validation corpus, visibility debounce + cursor store,
asset registry trap, float-FBO fallback naming, TV class. The scene
shell is not required to run it. The budget gate additionally
discriminates: with the facts-floor manifest removed it exits 1
naming the hole; restored, it passes.

## Honesty clause

Every threshold in this layer — FPS targets, ladder steps, pixel-ratio
caps, battery percentages, particle fractions, size envelopes — is an
**estimate** until the adopting title's measurement plan runs on a real
Seeker: a scripted 10-minute session logging frame-time percentiles,
governor step history, thermal state at start/end, and battery drain.
Results are filed against the budgets; any budget the device misses gets
revised in the spec, not explained away. Nothing here is claimed as
measured.

## Appendix — adversarial review dispositions (stage 1, 2026-12-04)

Every hole from `SEEKER_FRAMEWORK_HOLES_2026-12-04.md`, with its
disposition. **FIXED-HERE** = closed by code or framework law in this
tree. **RIG** = the refinement is specified; the fix's proof (and any
estimator/pacing rework it needs) lands in the stage-2 rig, case group
named. **SHELL** = title/scene-owned under a framework rule stated
here or in FRAMEWORK.md. **ACCEPTED** = stands, with the reason.

### Governor
- **G-1** (averages blind to spike frames) — **RIG** (Governor dynamics:
  spike-train p95 case). The estimator rework to percentiles (p95 down /
  p50 up, >100 ms frames logged as tagged hitches) is specified in the
  review; it lands with the rig that can prove it.
- **G-2** (hysteresis oscillation, self-grading steps) — **RIG**
  (Governor dynamics: thermal decay curve). Asymmetric thresholds,
  dwell in seconds, post-step exclusion window, and a per-session step
  budget are the specified refinement; the current dwell + up-streak
  asymmetry is partial cover, not the proof.
- **G-3** (cold-start jank misread as thermal) — **RIG** (Governor
  dynamics: compile-storm case). Warmup grace + up-front shader compile
  + tagged compile frames are specified; the scene owns compile
  warm-up, the governor owns the grace window — both proven in the rig.
- **G-4** (step-up reheats a throttled device) — **RIG** (Governor
  dynamics: step-up latch case). Sustained-headroom step-up exists;
  the thermal-signal veto and the K-reversals session latch are
  specified for the rig pass.
- **G-5** (quality changes land mid-climax) — **FIXED-HERE**: the
  governor's effects lock defers step *application* to the title's
  safe point (`setEffectsLocked`); smoke-proven. Rig case (zero
  quality changes inside eruption windows) still runs in stage 2.
- **G-6** (particle tiers rewrite the data) — **FIXED-HERE**:
  `src/platform/facts-floor.js`, the per-title manifest, governor
  attach consultation, and CI-gate enforcement (row 7).
- **G-7** (resolution floor owned by nobody) — **RIG** (Facts floor
  under duress: combined-floor legibility on the smallest tier). The
  framework rule is filed: numbers live in the DOM HUD/facts board at
  native resolution (that is the facts' floor representation in the
  reference manifest); in-canvas text is decoration-class only.
- **G-8** (governor grades the main thread; 120 Hz misread) — **RIG**
  (Governor dynamics: CPU-stall attribution case). Attribution
  (GPU-bound vs CPU-bound levers) and vsync-interval pacing are the
  specified refinement.
- **G-9** (no memory across sessions) — **FIXED-HERE**: the settled
  tier persists per profile key (`persistKey` + storage); cold start
  begins one tier below it. Smoke-proven.
- **G-10** (mode switches reset the governor) — **FIXED-HERE**: one
  governor per session is framework law; modes bias via
  `setTargetFps()` / `setLevelFloor()` only, which cannot touch the
  estimator, dwell, or history. Smoke-proven.

### Lifecycle & resume
- **L-1** ("may drop duplicates") — **FIXED-HERE**: the contract now
  reads MUST (idempotent apply, dedupe on `(segment, seq)`), and the
  dedupe lives in the framework's rebuilder — no consumer can opt out.
- **L-2** (settle before its events) — **FIXED-HERE**:
  `src/platform/stream-barrier.js` — contiguity hold, bounded wait,
  degraded delivery with missing seqs named. Smoke-proven; rig case
  (Stream torture) still runs in stage 2.
- **L-3** (divergence with no reconciliation) — **RIG** (Stream
  torture: totals-mismatch reconciliation). Partial cover here: the
  facts-board fold already snaps to the settlement's authoritative
  totals. The contract's mid-segment `snapshot` event and mandated
  close-time reconciliation for the *scene* fold land with the rig.
- **L-4** (resume replays/amputates the settlement) — **FIXED-HERE**:
  the resume rule is framework law (above): state, never effects;
  the rebuilder's suppressed-animation replay and the GL guard's
  flush both implement it.
- **L-5** (resume across missed segments replays history) — **RIG**
  (Lifecycle: hide-across-3-rounds case). The mechanism exists
  (rebuilder reset + fold); the collapse-to-close-summaries policy is
  proven against the rig's case.
- **L-6** (ambient session retains every event) — **RIG** (Lifecycle:
  24 h firehose heap case). The retention contract is filed as law:
  the live window is the current segment's events + the previous
  segment's close summary; older is compacted or dropped. Heap
  flatness is a rig measurement, not a hope.
- **L-7** (visibility flapping) — **FIXED-HERE**: debounced pause in
  `createLifecycle` (default 1500 ms); short flaps never reach
  onPause, resume is allocation-free. Smoke-proven.
- **L-8** (two clocks; the ghost dies by the wrong one) —
  **FIXED-HERE**: the monotonic-clock rule is framework law (above);
  the barrier, watchdog, and strobe guard all run on injected
  monotonic clocks; time-lived overlays die event-keyed first.
- **L-9** (WebView process death) — **FIXED-HERE**: `createCursorStore`
  persists { segment, seq, snapshot } on a throttled cadence; cold
  resume re-enters via snapshot + stream. Smoke-proven; the rig's
  process-death case proves it end-to-end in stage 2.

### Power guard
- **P-1** (Battery API absent in WebView) — **FIXED-HERE**: three
  sensing modes (api / proxy / none), reported out loud via
  `sensingMode` and start()'s result; the proxy mode infers pressure
  from governor evidence (`proxySignalFromGovernor`). Smoke-proven.
- **P-2** (charging flaps flap the profile) — **FIXED-HERE**:
  sustained-state dwell on every mode flip (injectable clock;
  adoption sets minutes — see FRAMEWORK.md). Smoke-proven with a
  120 s dwell against a flapping state.
- **P-3** (30 fps breaks 60 Hz-tuned animation) — **RIG** (Power:
  spring stability at 30 and 60 fps). Framework law filed: all
  integration is dt-based with clamped dt; no fixed-step assumption
  anywhere in platform or scene code. Both rate profiles are named
  rig targets.
- **P-4** (bloom-off turns the lights off) — **FIXED-HERE**: the
  coupling is encoded — the ladder's post-off level and the low-power
  profile both carry `emissiveLift` (1.3) the scene applies while
  post is off. Legibility proof is the rig's facts-floor case (G-7).

### Device profile
- **D-1** (UA tiers misclassify) — **RIG** (Profile & GL: UA/capability
  matrix incl. unknown device). The rule is filed: tiers are a prior,
  capability probes refine; the table is versioned framework data
  (profile.js already feature-detects webgl2 + float framebuffers).
- **D-2** (no runtime probe) — **RIG** (Profile & GL, same group). The
  sub-second load probe is specified; it calibrates the starting tier
  the governor then defends, and feeds the persisted profile (G-9).
- **D-3** (dispose-on-reset frees shared furniture) — **FIXED-HERE**:
  `createAssetRegistry` — ownership declared at allocation; cycle
  disposal frees per-cycle assets only; disposing a shared asset
  through the registry throws. Smoke-proven.
- **D-4** (float-FBO support assumed) — **FIXED-HERE**: the profile
  probes float-framebuffer support and names the path —
  `particlePath: 'gpu-fbo' | 'cpu-sprites'` — so behaviour survives
  the loss of the GPU path. Smoke-proven. (The CPU fallback system
  itself is the scene's particle module: SHELL within this fix.)
- **D-5** (context loss; no non-GL facts floor) — **FIXED-HERE**:
  `src/platform/gl-guard.js` (freeze + buffered flush) and
  `src/platform/facts-board.js` (zero-GPU DOM board from the same
  fold; boot-to-board when GL is unavailable). Smoke-proven incl. a
  real fixture fold.
- **D-6** (budgets fossilise to one SKU) — **FIXED-HERE**: budgets
  live in the profile as data keyed by capability class (Seeker =
  reference row), and the honesty clause makes the measurement plan a
  per-class framework obligation, inherited by every budget shipped.

### CI budget gate
- **C-1** (gate watches dist; runtime loads anything) — **RIG**
  (Gate: remote-load smuggles). The static layer exists (source scan);
  the runtime layer — built page under network interception asserting
  zero external requests — is a stage-2 gate case.
- **C-2** (dependency balloon; the ratchet) — **FIXED-HERE**: the gate
  enforces a TOTAL dist budget and a per-file cap, both framework
  data; FRAMEWORK.md adds the friction rule — raising either requires
  a written justification in the same commit.
- **C-3** (gate measures a different artifact than ships) —
  **FIXED-HERE**: the gate runs post-build / pre-deploy in the same
  workflow job on the exact dist the deploy ships, stamps the
  framework version into it, and prints its sha256.
- **C-4** (size is not cost) — **RIG** (Gate: heap-blow fixture). The
  headless runtime smoke (heap + allocation envelopes, GPU timing
  explicitly not claimed) is specified for stage 2; the gate's output
  already states what it cannot see.
- **C-5** (lever list not gate-checked against the floor) —
  **FIXED-HERE**: gate section 3 validates the manifest, the lever
  wiring, the version pin, and scans framework sources for DATA
  channel names. Removing the manifest fails the gate (verified).

### Input
- **I-1** (throttle drops the decisive tap) — **RIG** (Input: tap storm
  at segment close, dropped-pointerdown budget zero). Partial cover
  here: moves coalesce (never the tap path), and taps already use the
  immediate `pickNow` lane; the zero-drop metric is rig-measured.
- **I-2** (shader-displaced picking) — **SHELL**: the framework rule
  is law (above, "Picking"): CPU-mirrored transforms for anything
  pickable, GPU id-buffer or exact CPU phase mirror for displaced
  meshes; shader-only displacement is decoration-only. The scene
  implements its picking under that rule.
- **I-3** (tap vs orbit vs scroll undefined; TV has no pointer) —
  **SHELL**: gesture discrimination thresholds and the ambient
  surface's input state are the title's, under two framework facts
  now in the profile: input is a capability class (`pointer` /
  `remote`), and ambient mode's non-interactivity must be an explicit
  documented state with a defined wake interaction, not an accident.

### Cross-cutting
- **X-0** (the framework's documents didn't exist) — **FIXED-HERE**:
  PLATFORM.md + FRAMEWORK.md ship with the attach points, the
  facts-floor manifest requirement, the version pin rule, the
  capability-honesty rule, and the adoption checklist. No title may
  claim compliance against a draft.
- **X-1** (reduced motion violated by the climax; strobe risk) —
  **FIXED-HERE**: `src/platform/strobe-guard.js` — 3 flashes/sec hard
  cap for all users, zero under reduced motion, shake/punch refused
  under reduced motion. Smoke-proven.
- **X-2** (the "agnostic" layer smuggles in a round-based game) —
  **FIXED-HERE**: the core speaks segments, cursors, and protected
  channels (the fix-pass modules are written in that vocabulary), and
  FRAMEWORK.md states the adoption test: a non-round title must adopt
  `platform/` with changes confined to its adapter.
- **X-3** (framework bug ships fleet-wide; no rollback story) —
  **FIXED-HERE**: `src/platform/version.js` — pinned versions, the
  gate stamps + verifies the vintage in the shipped artifact, a
  known-bad registry the gate enforces, and FRAMEWORK.md's
  staged-rollout rule (one title → rig pass → fleet) + pin record
  format.
- **X-4** (ghost mistaken for fact; dead feed leaves it standing) —
  **FIXED-HERE** (framework half): `createFeedWatchdog` kills
  time-lived overlays on stream silence regardless of the adapter;
  expiry is event-keyed first, monotonic second (L-8). The ghost's
  non-convergent visual channel (pattern/motion signature, never
  alpha alone) is the title's rendering duty: SHELL within this fix.
- **X-5** (the scene trusts the feed completely) — **FIXED-HERE**:
  `src/platform/validate.js` at the feed boundary — schema + range
  checks, reject-and-log, never throw, never partially apply; display
  strings render via `textContent` only (the facts board complies).
  Smoke-proven against a malformed corpus.
- **X-6** (livery determinism silently breakable) — **SHELL**: the
  derivation is the title's; framework law (FRAMEWORK.md) requires it
  be a versioned spec with golden vectors asserted in the title's CI
  forever — an algorithm change is a major bump with a migration
  note, never a refactor.
- **X-7** (JS numbers vs the integer promise) — **FIXED-HERE**: the
  contract states its numeric envelope (safe integers, string/BigInt
  above it, no float arithmetic on money fields), and the validation
  layer enforces it at the boundary. Smoke-proven.
- **X-8** (TV treated as a resolution) — **FIXED-HERE**: TV is its
  own capability class in the profile (`tv` tier: remote input class,
  its own budgets), adopted or explicitly not adopted per title.
  Duty-cycle rules for static elements are the adopting title's
  design duty under that class.
- **X-9** (replay scrubbing multiplies lifecycle holes) — **RIG**
  (Determinism: straight-vs-scrubbed state diff = zero). Framework law
  filed: replay state is a pure function of the event prefix — scrub
  to *t* means state after all events ≤ *t*, recomputed or
  snapshotted, never incrementally dragged backwards. The framework
  fold + reset give the title the machinery; the diff is rig-proven.
