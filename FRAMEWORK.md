# FRAMEWORK.md — the Seeker Platform Framework

The estate's standard framework for shipping games and apps on Seeker.
It is the set of preemptive solutions to the known limits of
Three.js-in-a-WebView on Seeker-class hardware (mid-range GPU, a WebView
memory fence tighter than a native app's, a battery the user notices,
background death, touch latency, budget drift). PLATFORM.md carries the
limit → solution map and the layer's status; this document is the
adoption manual.

## What the framework is

Small, dependency-free modules plus a CI gate. The modules are
**product-agnostic**: no title imports, no title vocabulary — the core
speaks of *segments*, *event cursors*, and *protected channels*, never
of any one game's shape (hole X-2). A new game or app adopts them
unchanged; its own semantics live in its adapter.

| Piece | File | What it does |
|---|---|---|
| Adaptive quality governor | `src/governor/governor.js` | FPS-feedback quality ladder (render scale → particle tiers → post off), hysteresis, thermal-decline preemption, external level floor, effects lock, persisted tier, facts-floor consultation at attach |
| Device profile + memory discipline | `src/platform/profile.js` | Capability classes (seeker / desktop / low / tv), pixel-ratio caps, float-framebuffer probe + named particle fallback path, runtime load probe (measured, downgrade-only tier refinement), asset ownership registry, deduplicating disposal helpers, the encoded no-external-textures rule |
| Power guard | `src/platform/power.js` | Full / low-power mode with hysteresis and sustained-state dwell; honest sensing — `api`, `proxy` (governor-evidence inference), or `none`, always reported |
| Visibility lifecycle | `src/platform/lifecycle.js` | Debounced pause on hide; event-stream state rebuild on return (state, never re-fired effects); pausable clock; persisted cold-resume cursor; reduced-motion calm start |
| Input hygiene | `src/platform/input.js` | Pointer-move coalescing: at most one raycast per frame against the pickable set; immediate one-shot pick for taps |
| Facts floor | `src/platform/facts-floor.js` | The per-title DATA/DECORATION channel manifest: validation, lever-wiring checks, and the governor's attach-time consultation (hole G-6) |
| GL guard + facts board | `src/platform/gl-guard.js`, `src/platform/facts-board.js` | Context-loss fold freeze + buffered resume flush; a zero-GPU DOM rendering of the board (segment, per-tile totals, winner) from the same fold (hole D-5) |
| Stream barrier + feed watchdog | `src/platform/stream-barrier.js` | Settlement events held until the segment's seq is contiguous (bounded wait, degraded delivery named as such); stream-silence watchdog that kills time-lived overlays (holes L-2, X-4) |
| Strobe guard | `src/platform/strobe-guard.js` | Hard cap of 3 full-screen flashes/sec for all users; zero under reduced motion; shake/punch refusal under reduced motion (hole X-1) |
| Validation layer | `src/platform/validate.js` | Feed-boundary schema + range checks; safe-integer money envelope; reject-and-log, never throw (holes X-5, X-7) |
| Net fence | `src/platform/net-fence.js` | The runtime half of the no-external-loads rule: wraps fetch / XMLHttpRequest / WebSocket / EventSource and refuses non-local URLs at the moment of the attempt, logging every refusal; dynamic imports route through its guarded hook (hole C-1, runtime layer) |
| Version pin | `src/platform/version.js` | `FRAMEWORK_VERSION`, the known-bad registry, the artifact stamp, the per-title pin record (hole X-3) |
| CI budget gate | `tools/check-budgets.mjs` | Fails the build on external asset URLs in `src/`, an over-envelope `dist/`, a missing/invalid facts-floor manifest, a bad/stale version stamp, or missing/stale/failing rig heap evidence (LIFE-3); prints the shipped artifact's sha256 and the runtime budget reminders it honestly cannot measure |

Proof harness: `tools/platform-smoke.mjs` (node, test doubles, no scene
required) — 121 checks. Stage-2 crack rig: `tools/rig/run-rig.mjs`.

## How a new title adopts it

1. **Copy the trees**: `src/governor/`, `src/platform/`, and
   `tools/check-budgets.mjs` (+ `tools/platform-smoke.mjs` if you want
   the proof harness). Add the budget-gate step to your build workflow
   after the build step:
   `- run: node tools/check-budgets.mjs`
2. **Write your facts-floor manifest** at `src/facts-floor.manifest.json`:
   every visual channel declared DATA or DECORATION, DATA channels your
   governor levers touch carrying their floor representation, levers
   wired only to sheddable channels, `frameworkVersion` set to your
   pin. The build fails without it (hole G-6) — it is a required
   adoption artefact, not paperwork.
3. **Record your version pin** (see Versioning): one pin-record line in
   your repo, naming the framework version you copied.
4. **Wire the attach points** (below).
5. **Set your numbers**: your particle ceiling (the governor's budget),
   your transfer envelope in the gate if the defaults don't fit, and
   your runtime budgets in your own spec — measured on-device per the
   honesty clause in PLATFORM.md.

### The attach points

1. **Governor ↔ renderer + scene hooks + facts floor.** At startup:
   `governor.attach(renderer, { onParticleBudget, onPostEnabled, onLevelChange })`,
   `governor.setParticleBudget(yourCeiling)`, and call
   `governor.tick(frameDeltaMs)` once per rendered frame. The governor
   owns pixel ratio (base = your profile's cap), particle counts, and
   post on/off. Nothing else should touch those levers. Construct the
   governor with `factsFloorCheck: () => consultGovernor(floor, leverChannels)`
   (from `platform/facts-floor.js`): attach() runs it and refuses a
   ladder that would shed a protected channel. Hold
   `governor.setEffectsLocked(true)` across your climax window and
   release it at the safe point — quality steps never land mid-climax.
   Give the governor a `persistKey` + storage so the settled tier
   survives sessions. One governor per session: modes bias it
   (`setTargetFps`, `setLevelFloor`), never re-create it.
2. **Profile at boot.** `const profile = detectProfile()` before the
   renderer exists: seed the renderer's pixel ratio from
   `profile.pixelRatioCap`, size particle budgets by
   `profile.particleScale`, choose the particle system by
   `profile.particlePath` (`gpu-fbo` or the `cpu-sprites` fallback),
   and route every asset load through `assertLocalSource()`. On
   hardware you do not control, prefer the probed form —
   `detectProfile(env, { probe: true })` returns `{ prior, probe,
   final }`: a bounded boot-time benchmark that may only downgrade
   the UA prior, with the basis reported, never hidden (hole D-2). Register
   GPU assets with the asset registry as `shared` or `per-cycle` at
   allocation; at every state-cycle boundary (reset, scene swap) call
   `registry.disposeCycle()` — shared furniture is never freed by a
   reset, and the registry traps the attempt.
3. **Lifecycle ↔ render loop + event stream.** `lifecycle.start()` with
   `onPause` stopping your loop (and pausing your pausable clock) and
   `onResume` restarting it. Keep scene state in a `createRebuilder()`
   fold over your event stream: live events go through `ingest()`;
   after a background return, call `resumeFrom(missedEvents, lastSeq)`
   so the scene is correct instantly, without re-animating history —
   state is restored, effects are never re-fired. Persist the fold's
   cursor with `createCursorStore` (segment + seq + snapshot) so a
   killed WebView process cold-resumes from snapshot + stream. If
   `lifecycle.calm` is true, start in your calm profile.
4. **Power guard → governor.** `powerGuard.start()` with `onChange`
   wired so low-power mode clamps the governor
   (`governor.setLevelFloor(n)` at your low-power ladder depth, plus
   your frame cap) and full mode releases it
   (`governor.setLevelFloor(0)`). Set `dwellMs` in minutes — a mode
   flip must be a sustained state, not a cable flap. **Read
   `powerGuard.sensingMode` and log it**: `api`, `proxy`, or `none`
   (hole P-1 — the capability-honesty rule: a guard that cannot sense
   must say so; with no Battery API, pass `proxy:
   proxySignalFromGovernor(governor)` so the guard infers pressure
   from the governor's own evidence instead of going silent).
   When post is off in any mode, apply the profile's `emissiveLift`
   so the facts stay legible (hole P-4).
5. **Feed boundary ↔ stream.** Every event crosses, in order: the
   **validation layer** (`createValidator` with your kind schemas —
   reject-and-log), the **stream barrier** (settlement-class events
   held to seq contiguity; a degraded delivery arrives with its
   missing seqs named — render it as settling-incomplete, never as a
   full-faith climax), then the fold. Feed all events to a
   **feed watchdog**; on silence it fires and your time-lived overlays
   (model ghosts, live badges) come down — the framework owns their
   death. Retention is law: the live window is the current segment's
   events + the previous segment's close summary.
6. **Effects + GL.** Eruption-class effects pass their full-screen
   flashes through the **strobe guard** (`guard.flash(swing)` or a
   `guard.limit()`-wrapped emitter); shake/punch classes check
   `guard.motion()`. Seed the guard with the lifecycle's reduced-motion
   state. Wire the **GL guard** to your canvas and feed events through
   `guard.fold`: on context loss, swap in the **facts board**
   (`renderFactsBoard` over the board fold) so the facts stay readable
   with zero GPU; on restore, rebuild the scene from the fold. If
   `probeGlSupport()` fails at boot, boot the board.
7. **Net fence at boot.** `createNetFence({ origin }).install()`
   before any scene code runs: fetch, XMLHttpRequest, WebSocket, and
   EventSource refuse non-local URLs at the attempt, and every
   refusal is logged (hole C-1's runtime layer — the gate's static
   scan cannot see a URL assembled at runtime). Route EVERY dynamic
   `import()` through `fence.import(spec)`; a dynamic import that
   bypasses the hook is a code-review finding. Local means relative,
   `data:`/`blob:`, or your own origin — everything else is refused.

Optional: adopt `createPointerPicker()` for any pointer picking — it is
a helper, not an attach point. Whatever picking you build obeys the
picking law in PLATFORM.md (hole I-2).

### Adoption checklist

A title may claim framework compliance only when every line holds:

- [ ] Trees copied at a pinned `FRAMEWORK_VERSION`; pin record in repo.
- [ ] Facts-floor manifest written, validated, and green in the gate.
- [ ] All seven attach points wired; governor consults the facts floor;
      net fence installed at boot, dynamic imports on its hook.
- [ ] Power guard's sensing mode is read and logged at boot.
- [ ] Feed boundary runs validator → barrier → fold, watchdog armed.
- [ ] Strobe guard fronts every eruption-class effect; reduced-motion
      behaviour verified, not assumed.
- [ ] GL-loss path exercised: facts board renders the board with the
      canvas dead.
- [ ] Budget gate green in CI on the shipped artifact; its sha256 is
      in the build log.
- [ ] Runtime budgets measured on-device per the honesty clause, or
      explicitly still estimates in the title's spec.

No title may claim compliance against a draft of this document.

### The adoption test (hole X-2)

A non-round title — an endless runner, a puzzle game, a card game —
must be able to adopt `src/governor/` + `src/platform/` with changes
confined to its own adapter and manifest. If a proposed framework
change only fits the reference title's shape, the abstraction is
wrong and the change goes back.

### Framework laws worth repeating

- **Integration is dt-based** (hole P-3): all animation/physics
  integration uses real elapsed time, clamped; no fixed-step
  assumption anywhere in platform or scene code.
- **Deterministic derivations are versioned specs** (hole X-6): any
  seed→output derivation a title ships (liveries, layouts) is pinned
  by name + version with golden vectors asserted in the title's CI
  forever. Changing the algorithm is a major bump with a migration
  note, never a refactor.
- **Budget raises carry friction** (hole C-2): raising the gate's
  total or per-file envelope requires a written justification in the
  same commit. The ratchet does not turn silently.

## Versioning

This repo (ORE Quarry) is the framework's home until it earns its own
repo. The framework version is `FRAMEWORK_VERSION` in
`src/platform/version.js` — semver, bumped on any behavioural change
to a platform module (major for a changed contract, minor for an added
capability, patch for a fix).

**The pin rule (hole X-3).** A title does not float on the framework:
it **pins** a version. Copy-adoption is fine; unpinned copy-adoption
is not. Each adopting title records its pin in its own repo as one
machine-readable line — the pin record:

```json
{"title":"<title>","framework":"seeker-platform-framework","version":"<pinned version>","pinnedAt":"<YYYY-MM-DD>","source":"<framework repo commit the trees were copied at>"}
```

(`formatPinRecord()` in version.js produces exactly this shape.) The
CI gate stamps the pinned version into the shipped artifact
(`dist/framework-version.json`) and prints the artifact's sha256, so
any field report names its framework vintage; a pin listed in
`KNOWN_BAD_VERSIONS` fails the build until the pin moves.

**Staged rollout.** A framework update never lands fleet-wide at once:
1. Land in the framework's home repo; bump the version; changelog the
   change in the commit.
2. ONE title re-pins and ships first.
3. The stage-2 rig pass runs against that title's build.
4. Only then do the remaining titles re-pin, each on its own schedule.
A title that hits a framework regression rolls back by re-copying its
previous pinned trees — the pin record names exactly what those were.
