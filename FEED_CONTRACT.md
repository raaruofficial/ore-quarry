# ORE Quarry — Feed Contract v1

The single vocabulary shared by every feed adapter (live, replay, ghost) and
the scene. Adapters emit contract events only; the scene never reads raw
chain data, and no adapter invents fields the scene cannot name here.

## Data fence

Every field in this contract is a **derived or already-shipped display
field**: per-round aggregates and per-miner display records of the kind the
public HAUNT client already ships. Raw census internals (derivation code,
fingerprint/anomaly computation, wallet secrets, money or signing material)
never cross this contract.

## Envelope

Every event is one JSON object:

```json
{
  "v": 1,
  "kind": "deploy",
  "round": 512345,
  "t": 1733000000000,
  "seq": 42,
  "...": "kind-specific fields below"
}
```

- `v` — contract version, always `1` in this document.
- `kind` — one of the event kinds below.
- `round` — the ORE round id the event belongs to.
- `t` — event time, milliseconds since epoch. Live form: wall clock.
  Replay form: the recording's own clock (see Replay form).
- `seq` — strictly increasing sequence number within a round, starting at 0.
  Consumers **must** apply events idempotently and **must** dedupe on
  `(round, seq)` (framework hole L-1: "may" licensed double-counted
  totals). In framework titles the dedupe lives in the framework's feed
  layer, not in each consumer, so no consumer can opt out by accident.
  Settlement-class events (`round_close`, `motherlode`) additionally
  pass the framework's stream barrier: they are not applied until
  `seq` is contiguous for the round, or the barrier's bounded wait
  expires and the settlement is flagged degraded (hole L-2).

Amounts are integers in the smallest unit named by the field (`lamports`
for SOL, `ore_atomic` for ORE, where 1 ORE = 1e11 atomic). No floats for
money, ever. **Numeric envelope (hole X-7):** every amount must be a
safe integer (≤ 2^53 − 1) in its named unit; adapters must reject — or
carry as string/BigInt — anything above the envelope, and consumers
must never do float arithmetic on money fields. The framework's
validation layer enforces this at the feed boundary.

## Event kinds

### `round_open`

A new round begins; the pit resets.

| field | type | meaning |
|---|---|---|
| `board` | int[25] | tile indices 0–24, row-major; always `[0..24]` in v1 |
| `opens_at` | int | ms epoch the round opened |

### `deploy`

One miner deploys onto one tile. The scene's core verb: a rig arrives.

| field | type | meaning |
|---|---|---|
| `miner` | string | display id (see Miner display record) |
| `tile` | int | 0–24 |
| `amount_lamports` | int | deployed SOL in this deploy |
| `miner_round_total_lamports` | int | this miner's cumulative deploy this round after this event |

### `round_close`

Settlement. The winning tile erupts.

| field | type | meaning |
|---|---|---|
| `winning_tile` | int | 0–24 |
| `total_deployed_lamports` | int | round total across all tiles |
| `winner_count` | int | miners holding the winning tile |
| `winning_tile_lamports` | int | deployed on the winning tile |

### `motherlode`

A motherlode struck on the winning tile. Emitted immediately after the
`round_close` it belongs to (same `round`, next `seq`).

| field | type | meaning |
|---|---|---|
| `tile` | int | 0–24, equals the round's `winning_tile` |
| `amount_ore_atomic` | int | motherlode size |

### `snapshot`

OPTIONAL, mid-round. The adapter's authoritative per-tile state for the
round at this `seq` — the reconciliation event (framework hole L-3).
A consumer whose accumulated fold has drifted (a dropped or duplicated
event its dedupe could not see) replaces its per-tile totals with the
snapshot's and continues; the snapshot is a correction, not a moment in
the story, so consumers apply it as STATE ONLY — it never re-fires
effects, eruptions, or animations. It is not settlement-class: it does
not pass the stream barrier, and it never carries winner information.
Adapters emit it sparingly (on reconnect, on a detected gap, or on a
slow cadence), never as a substitute for the `deploy` stream.

| field | type | meaning |
|---|---|---|
| `tiles` | aggregate[25] | per-tile aggregates (below) at this `seq` |
| `total_deployed_lamports` | int | round total across all tiles at this `seq` |

## Per-tile aggregates

A snapshot object an adapter may attach to `round_open` (as `tiles`, the
state the round opened with — normally all zero) and that the scene
maintains incrementally from `deploy` events. Consumers accumulate from
the event stream; a mid-round `snapshot` event (above) may additionally
arrive in the live form as a reconciliation point, and where it does,
its aggregates are authoritative over the accumulated ones.

```json
{ "tile": 7, "deployed_lamports": 125000000, "miner_count": 13 }
```

## Miner display record

Referenced by `deploy.miner`; the full record set ships beside the event
stream (live: with `round_open` as `miners`; replay: in the recording's
header; fixtures: `fixtures/miners.json`).

```json
{
  "id": "m-0007",
  "handle": "synthetic display name",
  "livery_seed": 123456789,
  "lifetime_deployed_lamports": 4200000000,
  "lifetime_rewards_ore_atomic": 9100000000000,
  "global_rank": 128
}
```

- `livery_seed` — deterministic seed for the rig's fingerprint-derived
  colours and markings. Same seed, same livery, on every client, forever.
- Fields an adapter does not know are omitted, never zero-filled; the scene
  renders an honest blank.

## Replay form

Same envelope and kinds, recorded. Differences:

- `t` is the recording's offset clock: milliseconds from the recording's
  start. A replay header precedes the events:
  `{ "v": 1, "kind": "replay_header", "round": 512345, "recorded_span_ms": 60000, "miners": [ ... ] }`
- Playback speed and scrubbing are consumer concerns; the event stream is
  immutable and complete for its round.

## Ghost form (NIGHTSHIFT)

Pre-settlement model overlay for the live round. One event kind:

### `ghost_overlay`

| field | type | meaning |
|---|---|---|
| `tiles` | object | map of tile index (string) to expected-value score in basis points of fair, e.g. `"7": 10420` = 104.20% |
| `expires_at` | int | ms epoch; the overlay is void at `round_close` of its round, whichever comes first |

Ghost data is a model opinion, rendered as a ghost: translucent, never
indistinguishable from deployed fact. An expired overlay must be removed,
never left standing over a settled round.
