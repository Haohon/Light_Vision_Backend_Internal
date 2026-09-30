# Street-Light Rule Engine V2

This implementation follows the revised workbook rule matrix and acceptance cases, the revised engineering specification, Draft5 SELMOS-aligned behavior reference, and the full-stack implementation guide, in that authority order.

## Runtime flow

1. `COMPACT_HEARTBEAT` is observed from the original MQTT payload and accepted only when it has exactly 14 fields. Compact-only centi/milli conversions and approved acknowledgement/status bit mappings are applied.
2. `KAFKA_HEARTBEAT` JSON is consumed by a separate V2 consumer group and normalized without compact-wire scaling. Missing source time or required electrical fields is held as invalid.
3. `SELMOS_DB` is normalized after raw status-history persistence. Electrical measurements remain in engineering units. `msg_id` remains string-safe, H1-style acknowledgements remain labels, and `dc_status`/`dim_ctrl` are preserved without invented meanings.
4. All three sources produce the same canonical V2 contract before command resolution or rule evaluation. Equal timestamps are lifecycle-idempotent within a rule/config version even when the same physical observation traverses more than one transport. A new rule/config version deliberately re-evaluates matching stored evidence once, so an old classification cannot remain published until the node emits a new timestamp.
5. The source-neutral engine emits candidates, applies documented priority bands and a configured deterministic equal-band order, then updates a confirmation/clear lifecycle.
6. Canonical observations, current state, and transitions are persisted separately for replay/audit lineage.
7. R13 reads confirmed, fresh R12 states only. It requires exact device-group membership coverage, known expected-on eligibility, configured minimum count and ratio, and a correlation window. Missing/invalid/stale/R05/R07/offline-only evidence cannot establish R13.
8. Scheduled/live ingestion is the only lifecycle writer. Analytics and map requests only project persisted V2 state; reading a dashboard cannot activate or clear a rule.
9. Backend results enrich the existing analytics/map response. The browser presents backend fields and does not infer R01-R16 or reconstruct an area blackout.

Legacy persistence code remains available for non-V2 deployments, but once a
node/group has a V2 state, a model-level authority guard forces later legacy
lantern/power/supply/blackout alert writes to resolved. Analytics and live
blackout queries expose only `source=streetlight_v2`, `event_code=R13` area
decisions. This preserves compatibility plumbing without two published fault
authorities.

## Exact authoritative boundaries

- `Vrms < 120` with `ZCD=0` (or an explicit controller `E2` acknowledgement): R12.
- `0 <= Vrms < 120` with `ZCD=1`, command OFF, and `Irms < 0.010 A`: R05.
- `120 <= Vrms < 206`: R10.
- `206 <= Vrms <= 260`: normal-voltage region; strictly `206 < Vrms < 260` with `ZCD=0` is R07.
- `Vrms > 260`: R11.
- R04 Day Burner is eligible strictly after 09:00 and strictly before 18:00 MYT when all evidence agrees: `206 <= Vrms <= 260`, `power > 10 W`, `Irms > 0.100 A`, effective command `OFF`, `ZCD=1`, and `off_ctrl=0`. An active R04 clears outside that detection window. No GPS/command-ON alternative or rated-power ceiling participates in R04.
- R06 GPS Time Failed requires explicit `gps_timefix=0` while the effective command is DIM. Null/absent GPS data does not activate it.
- Fresh raw telemetry with both canonical `ZCD` and `dc_status` null is R16 Incomplete Telemetry under Node Fault. A single missing field remains governed by the normal completeness policy, and an explicit controller E2 acknowledgement retains R12 precedence.
- Active power is the final lamp-output boundary: `P <= 10 W` is OFF; `P > 10 W` is ON. Current remains supporting electrical evidence and does not override this boundary.
- `I <= 0.010 A` is the OFF current reference; the ON current reference is `I >= 0.100 A`.
- Only confirmed active R08/R09 states set `lantern_faulty=true`.

## Configured proposals and disabled characterization items

- fault activation: `SL_V2_CONFIRM_COUNT` (default 1 valid fault heartbeat)
- clearing: `SL_V2_CLEAR_COUNT` (default 1 for all rules)
- lantern clearing: `SL_V2_LANTERN_CLEAR_COUNT` (default 1 matching R02 for R08, or R03 for R09)
- MQTT/Kafka freshness: `SL_V2_STALE_SECONDS` (default 300)
- SELMOS freshness: `SL_V2_SELMOS_STALE_SECONDS` (default 3600)
- R13 minimum: `SL_V2_R13_MIN_AFFECTED` (default 3)
- R13 ratio: `SL_V2_R13_MIN_RATIO` (default 0.70)
- R13 window: `SL_V2_R13_CORRELATION_SECONDS` (default 30)
- R13 recovery: `SL_V2_R13_RECOVERY_SECONDS` (default 120)

R06 GPS Time Failed is enabled by default and can be disabled with `SL_V2_R06_ENABLED=false`; DIM applicability remains controlled by `SL_V2_R06_REQUIRES_DIM`. R16 incomplete-node-telemetry detection is always enabled for the explicit both-null `ZCD`/`dc_status` condition. R14 and R15 structures exist but stay disabled until sensor/flicker characterization is approved. R03/R09 require an `approved:true` characterized DIM envelope. SELMOS `dim_ctrl` is not converted to brightness unless its scale is explicitly confirmed.

Naive SELMOS time requires the configured source offset. A compact timestamp that cannot be parsed as absolute is stored with a parse error and held; receive time is never silently substituted for classification.

## Persistence and APIs

Night-operation replay keeps reporting coverage separate from rule lifecycle:

- `no_data`: no heartbeat/observation matched the lantern during the operation window.
- `incomplete_telemetry`: at least one heartbeat was received, but none contained the fields needed for any deliberate classification. Fresh observations containing valid `Vrms`, `Irms`, and power but both null `ZCD` and `dc_status` deliberately classify as R16; an explicit controller `E2` acknowledgement remains exempt from requiring `ZCD` and classifies as R12.
- `pending_confirmation`: retained for historical records or deployments that explicitly override `SL_V2_CONFIRM_COUNT` above 1. With the default configuration, the first valid fault heartbeat activates the rule.
- `warning`: valid but unclassified evidence, or a transient candidate that cleared before confirmation.

Historical SELMOS `status`, `secondary_status` and `final_status` labels remain
audit evidence only. They are not converted into R08/R12 because doing so would
invent the canonical electrical evidence required by the authoritative rule
matrix.

Migration: `20260813_add_streetlight_rule_engine_v2.cjs`.

Tables: `canonical_node_observations`, `streetlight_rule_states`, `streetlight_rule_events`, and `streetlight_area_rule_states`.

Endpoints:

- `GET /api/streetlight-health`
- `GET /api/streetlight-health/summary`
- `GET /api/streetlight-health/events`
- `GET /api/streetlight-health/:identityKey`
- `GET /api/streetlight-health/:identityKey/events`
- `POST /api/streetlight-health/replay` (read-only; does not persist output)

`test/streetlight-rule-engine-v2.test.js` covers boundaries, adapters/parity, unknown commands, priority contradictions, lifecycle holds/transitions, `lantern_faulty`, R12/R13 separation, R13 exclusions, and recovery debounce.

Existing active R08/R09 states can be audited and reconciled without direct
database edits:

```sh
npm run streetlight:v2:reconcile-lanterns
npm run streetlight:v2:reconcile-lanterns -- --apply
```

Dry-run is the default and reports proposed resolutions by rule, parliament,
and group. Apply mode locks each state, revalidates its recovery observation,
emits the normal `RESOLVED` event, resolves its V2 alert, and is safe to rerun.

## Conformance status

| Requirement | Status |
| --- | --- |
| Exact 14-field compact parsing and compact-only scaling | Implemented |
| Kafka JSON and SELMOS engineering-unit normalization | Implemented |
| Raw/canonical/state/event lineage with replay | Implemented |
| R01-R13 and R16 boundaries, priority, confirmation, clearing and quality holds | Implemented |
| Exact topology membership and confirmed-R12-only R13 | Implemented |
| Recurrent R13 episodes (new record after recovery) | Implemented |
| Single published backend authority and frontend projection | Implemented |
| R03/R09 model-specific DIM envelope | Held until an approved envelope is supplied |
| R06 GPS Time Failed | Explicit zero timefix with DIM command; enabled by default |
| R16 incomplete telemetry | Both-null canonical ZCD/DC status enabled globally |
| R14 asset evidence and R15 flicker characterization | Disabled pending approved source semantics |

Deployment requires running `20260813_add_streetlight_rule_engine_v2.cjs`
before enabling live V2 observers. Existing rows are not silently backfilled or
reclassified; use the read-only replay endpoint for deliberate validation and
an approved migration/backfill procedure for production history.
