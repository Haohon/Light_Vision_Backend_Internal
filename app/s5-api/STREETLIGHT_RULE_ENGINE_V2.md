# Street-Light Rule Engine

The rule engine turns each lantern reading into a rule (R01-R22), keeps a
lifecycle per lantern, and writes the result for the maps, statistics, alerts
and tickets. Despite this file's name, the classifier that runs is the
**workbook engine**; the V2 module supplies the input normalizers and the area
blackout correlation.

## Which code runs

| File | Role |
| --- | --- |
| `src/services/streetlightRuleEngine.js` | The facade. Every caller classifies, reduces and reads rule definitions through it |
| `src/services/streetlightRuleEngineWorkbook.js` | The classifier and lifecycle: the rule workbook (Node Fault Matrix, Rule Matrix, Parameters Baseline, Decision Flow steps 00-15), run with field thresholds |
| `src/services/streetlightRuleEngineV2.js` | Normalizers for every source, the quality gate's settings, and the R13 area correlation |
| `src/services/streetlightRulePersistenceService.js` | Writes observations, rule states and events |
| `src/services/streetlightLiveEvaluationService.js` | Live entry point: classify, persist, lantern state, alerts, socket event |

Rule numbers are the workbook's. **R17 is control stuck OFF and R18 control
stuck ON, the reverse of the V2 module's own catalog.** Stored history uses the
workbook's numbers.

Every decision carries a ruleset version: the workbook engine version plus a
fingerprint of the engine files and settings, so it changes whenever any rule
or threshold changes. `rulesetReconciliationService.js` rebuilds any rule state
raised under an older ruleset, 45 seconds after start and then every 30
minutes.

## Runtime flow

1. `COMPACT_HEARTBEAT` (MQTT) is accepted only with exactly 14 fields; compact-only centi/milli scaling and acknowledgement/status bit mappings are applied.
2. `KAFKA_HEARTBEAT` JSON on the older `heartbeat` topic is read by its own consumer group (`SL_V2_KAFKA_GROUP_ID`).
3. `CANONICAL_HEARTBEAT_V1` from the ingestion Kafka is normalized by `normalizeCanonicalHeartbeatV1()` (see `CANONICAL_HEARTBEAT_FLOW.md`). This is the main live source.
4. `SELMOS_DB` readings are normalized after raw status-history persistence. Electrical values stay in engineering units.
5. All sources produce the same canonical observation before classification. A reading older than the last one is held; one with the same source timestamp is accepted only if it arrived later.
6. The quality gate holds unusable readings (unparseable, incomplete, too old). Too old means over `SL_V2_STALE_SECONDS` (default 300) for MQTT/Kafka, or over `SL_V2_SELMOS_STALE_SECONDS` (default 10800, 3 hours) for SELMOS, which is polled and late.
7. The workbook engine derives sensor and actuator health from the reading (the firmware does not send health flags yet; such faults are marked `inferred`), lists candidate rules, drops those a stronger rule supersedes, and picks the primary by priority. Others are kept as secondary faults.
8. The lifecycle raises a rule on the first fault reading and clears it on the first reading that proves recovery.
9. Observations, current state and transitions are stored separately, for replay and audit.
10. R13 is built from confirmed, fresh R12 states only (see below).
11. Map and report requests only read stored state. Rule states are written by ingestion, the heartbeat simulator, the 18:00 day-burner reset, the ruleset check and the reconcile scripts.

A model-level guard (`streetlightV2AuthorityGuard.js`) forces older non-rule-engine
lantern, power, supply, sensor, node and blackout alert writes to resolved once
the rule engine owns that lantern or group, so there is only one published
fault authority. Rule-engine alerts carry `source = 'streetlight_v2'`.

## Field thresholds (workbook config)

These are the values the running engine uses (`WORKBOOK_CONFIG`). They are
constants in the code, not environment variables.

| Signal | Rule |
| --- | --- |
| Supply voltage | Under 120 V with ZCD 0, or the controller's own `E2` (power cut) acknowledgement: R12. 120 to under 206 V: R10 low voltage (clears at 211 V). 206-260 V: normal. Over 260 V: R11 high voltage (clears at 255 V) |
| Lamp lit or dark | By measured power: under 21 W is dark, 21 W and over is lit |
| Lantern fault | Told ON (R08) or DIM (R09) at 206-260 V, ZCD not 0, `lamp_ctrl` not 0, power 2 W to under 21 W. The current is ignored. Under 2 W is a normal OFF (relay open) |
| Lantern fault clearing | Only a reading of 50 W or more clears it. 21 to under 50 W keeps it, marked monitoring |
| Current, when power is not trusted | Under 0.22 A dark, over 0.25 A lit, in between neither |
| Voltage sensor fault (R05) | 0 V and 0 W with ZCD not 0 (mains is there) |
| Day burner (R04) | Lit while told OFF; a candidate from 08:00, raised 09:00-17:59 Malaysia time, cleared at 18:00 |
| GPS time failed (R06) | `gps_timefix = 0` while told DIM |
| Scheduled feeder off | A no-voltage reading outside the lantern's own lit window is a normal OFF, not R12 |

R17 (lamp failed to turn on) is switched off: a node fault is reported by hand
from the Field report tab. `WORKBOOK_EXACT_CONFIG` turns the workbook's own
thresholds and lifecycle back on; its acceptance cases (T01-T17, NM01-NM26)
run against it in `test/streetlight-rule-engine-workbook.test.js`.

## Rules

| Rule | Name | Severity |
| --- | --- | --- |
| R01, R02, R03 | Lamp OFF, ON, DIM (normal) | normal |
| R04 | Day burner | warning |
| R05 | AC voltage sensor fault | warning |
| R06 | GPS time failed | warning |
| R07 | ZCD sensor fault | warning |
| R08 | Lantern fault, ON | major |
| R09 | Lantern fault, DIM | major |
| R10 | Low voltage (shown as a warning) | major |
| R11 | High voltage | critical |
| R12 | Power loss | critical |
| R13 | Area / feeder blackout | critical |
| R14 | Pole / tilt asset event | major |
| R15 | Flickering / neutral problem | major |
| R16 | Current sensor (ISEN) fault | critical |
| R17 | Node fault, lamp failed to turn on (switched off) | warning |
| R18 | Control stuck ON (OFF failed) | warning |
| R19 | Voltage sensor and ZCD degraded | warning |
| R20 | Control path and current sensor (ISEN) fault | critical |
| R21 | Node degraded: ON reported failed, lamp lit | warning |
| R22 | Node degraded: OFF reported failed, lamp off | warning |

Superseding (`WORKBOOK_SUPERSEDES`): R12 ends R04, R08-R11, R17, R18, R21, R22;
R20 ends R08, R09, R17, R18, R21, R22; R16 ends R08, R09; R17 ends R08; R19
ends R05, R07, R10, R11; R05 ends R10, R11.

R14 and R15 fire only when the caller passes approved asset or flicker
evidence; no current caller does, so they do not fire.

Only R08 and R09 are lantern faults (`LANTERN_FAULT_RULE_IDS`). Automatic
maintenance tickets skip R05, R06, R07, R19 and R10.

## R13 area blackout

`correlateAreaBlackoutV2()` looks at the lanterns of one street group that are
expected on and belong to the group. R13 is confirmed when at least
`SL_V2_R13_MIN_AFFECTED` (default 3) of them, and at least
`SL_V2_R13_MIN_RATIO` (default 0.70) of them, hold a confirmed R12 seen within
`SL_V2_R13_CORRELATION_SECONDS` (default 30). `SL_V2_R13_RECOVERY_SECONDS`
(default 0) delays clearing; `SL_V2_R13_REQUIRE_FEEDER_EVIDENCE=true` also
requires feeder evidence. A new episode is recorded after each recovery.

## Settings read from the environment

- `SL_V2_STALE_SECONDS`, `SL_V2_SELMOS_STALE_SECONDS`: the quality gate's age limits.
- `SL_V2_R13_*`: area blackout, above.
- `SL_V2_CONFIRM_COUNT`, `SL_V2_CLEAR_COUNT`, `SL_V2_LANTERN_CLEAR_COUNT` (default 1): used by the power-loss and blackout classifiers, the night replay's "pending confirmation" state and the V2 module's own lifecycle. The workbook lifecycle always raises and clears on one reading.
- `SL_V2_R08_POWER_MAX_EXCLUSIVE` (15) and `SL_V2_LANTERN_CLEAR_POWER_MIN_EXCLUSIVE` (20): V2 module thresholds, used by the V2 classifier and by `powerUpCarryOverService`. They do not set the workbook's lantern-fault band above.
- `POWER_LOSS_ACTIVATION_READINGS`, `POWER_LOSS_RESOLUTION_READINGS`, `BLACKOUT_ACTIVATION_EVALUATIONS`, `BLACKOUT_RESOLUTION_EVALUATIONS` (default 1): `blackoutClassifier.js`.
- Other `SL_V2_*` variables tune V2-module values such as sensor windows and nominal voltage.

## Persistence and APIs

Tables: `canonical_node_observations`, `streetlight_rule_states`,
`streetlight_rule_events` and `streetlight_area_rule_states` (migration
`20260813_add_streetlight_rule_engine_v2.cjs`), plus `lantern_states` and
`lantern_state_transitions`.

The night replay (`nightOperationV2ReplayService.js`) runs each night's
readings through the same facade and stores a worst state per lantern:

- `no_data`: no reading matched the lantern in the night window.
- `critical`: an explicit controller `E2` power cut was seen.
- `incomplete_telemetry`: readings arrived, but none could be classified.
- a rule-based state (fault, warning and so on) when a rule was raised.
- `pending_confirmation`: fault readings that never reached the confirm count; only possible with `SL_V2_CONFIRM_COUNT` above 1.
- `normal`: otherwise, including readings no rule matched.

Historical SELMOS `status`, `secondary_status` and `final_status` labels stay
audit evidence only. They are not converted into R08/R12, because that would
invent electrical evidence the rules require.

Endpoints:

- `GET /api/streetlight-health`
- `GET /api/streetlight-health/summary`
- `GET /api/streetlight-health/events`
- `GET /api/streetlight-health/areas/:groupId/episodes`
- `GET /api/streetlight-health/:identityKey`
- `GET /api/streetlight-health/:identityKey/events`
- `POST /api/streetlight-health/replay` (classifies again; stores nothing)

Tests: `test/streetlight-rule-engine-workbook.test.js` (workbook acceptance
cases), `test/streetlight-rule-engine-v2.test.js` (normalizers, boundaries,
R13), `test/streetlight-rule-engine-facade.test.js`,
`test/ruleset-integrity.test.js` and others named `streetlight-*` and `night-*`.

## Repair scripts

Active states can be audited and reconciled without direct database edits:

```sh
npm run streetlight:v2:reconcile-lanterns              # R08/R09, dry run
npm run streetlight:v2:reconcile-lanterns -- --apply
npm run streetlight:v2:reconcile-day-burners           # R04, dry run
npm run streetlight:v2:reconcile-day-burners -- --apply
```

Both take `--identity A,B` and `--limit N`. Dry run is the default and reports
proposed resolutions by rule, parliament and group. Apply mode locks each
state, rechecks its recovery reading, writes the normal `RESOLVED` event,
resolves its alert, and is safe to rerun.

`npm run night:v2:backfill -- --date YYYY-MM-DD [--apply]` rebuilds stored
night results (up to 90 nights per run; preview unless `--apply`).

## Conformance status

| Requirement | Status |
| --- | --- |
| Exact 14-field compact parsing and compact-only scaling | Implemented |
| Kafka, canonical and SELMOS normalization | Implemented |
| Raw / canonical / state / event lineage with replay | Implemented |
| Workbook Decision Flow with field thresholds | Implemented (switch to `WORKBOOK_EXACT_CONFIG` for the workbook as written) |
| R13 from confirmed R12 with group membership | Implemented |
| Recurrent R13 episodes | Implemented |
| Single published fault authority | Implemented (authority guard) |
| Health flags from firmware | Not sent yet; derived from readings and marked `inferred` |
| R17 | Switched off |
| R09 against a characterised DIM envelope | Not used: with the field config R09 is a told-DIM reading in the lantern-fault band |
| R14 asset and R15 flicker | Need approved evidence that no caller supplies |
