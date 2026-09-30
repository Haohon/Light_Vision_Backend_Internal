# Domain Model

**Baseline:** deployed staging working tree, verified 2026-07-23

This is a conceptual model of the Sequelize-backed PostgreSQL schema. It describes application relationships; unless stated otherwise, they are not guaranteed database foreign keys.

## Identity model

| Identifier | Meaning | Primary locations |
|---|---|---|
| `lantern_id` | Physical or managed lantern identity used by inventory and presentation layers | `devices`, `otbrs`, `inventory_assets`, `lantern_profiles`, analytics records |
| `eui64` | Normalized 64-bit extended device identity, usually represented as 16 uppercase hexadecimal characters | `devices`, `otbrs`, inventory, telemetry, jobs |
| `node_id` | Application/telemetry node identity; often equal to EUI-64 but must not be assumed identical | `devices`, `heartbeats`, `latest_heartbeats`, events, reports |
| `otbr_id` | Gateway identity and routing key used in MQTT topics | `otbrs`, `devices`, telemetry, jobs, alerts |
| `group_id` | Operational grouping key; `Device.group_id` is a string and `Group.nodes` is JSONB | groups, devices, inventory/analytics/job records |
| `pole_id` | Physical pole identity | `inventory_poles`, `inventory_assets` |
| Numeric `id` | Database surrogate key scoped to one table | most operational tables |

Normalize EUI-64 and node identifiers at system boundaries. Do not join `lantern_id`, `eui64`, and `node_id` merely because they currently contain the same value for some records.

## Conceptual relationships

```mermaid
erDiagram
    OTBR ||--o{ DEVICE : "routes field traffic for"
    GROUP ||--o{ DEVICE : "groups logically"
    DEVICE ||--o| LATEST_HEARTBEAT : "current state by node_id"
    DEVICE ||--o{ HEARTBEAT : "history by node_id"
    DEVICE ||--o{ KWH_REPORT : "energy reports"
    INVENTORY_POLE ||--o{ INVENTORY_ASSET : "has arm slots/assets"
    LANTERN_MODEL ||--o{ INVENTORY_ASSET : "catalog model"
    DEVICE ||--o| INVENTORY_ASSET : "bound by lantern_id/eui64"
    DEVICE ||--o| LANTERN_PROFILE : "profile by lantern identity"
    TIME_PROFILE_JOB ||--o{ TIME_PROFILE_ATTEMPT : "delivery attempts"
    ACTIVE_PROFILE_JOB ||--o{ ACTIVE_PROFILE_ATTEMPT : "activation attempts"
    OTA_JOB ||--o{ OTA_ATTEMPT : "rollout attempts"
    DEVICE ||--o{ DEVICE_EVENT : "events"
    DEVICE ||--o{ DEVICE_ALERT : "alerts"
    DEVICE_ALERT ||--o{ TICKET : "may create maintenance issue"
    SIMULATION_SCENARIO ||--o{ SIMULATION_LANTERN : "contains"
```

The only association explicitly registered in `src/models/index.js` is `LatestHeartbeat.belongsTo(Device)` with the inverse `Device.hasOne(LatestHeartbeat)`, joined through `node_id`. Other relationships are implemented through query conventions and identifier fields.

## Model groups

### Network and telemetry

| Model/table | Role |
|---|---|
| `Device` / `devices` | Node-FTD registration, gateway/group/lantern binding, coordinates, and commissioning status |
| `OTBR` / `otbrs` | Node-OTBR or R5 gateway identity, address, status, location, and JSONB dataset |
| `Heartbeat` / `heartbeats` | Append-oriented translated heartbeat history |
| `LatestHeartbeat` / `latest_heartbeats` | One current record per `node_id`, including electrical readings and derived lantern/fault/blackout fields |
| `KwhReport` / `kwh_reports` | Node/gateway energy snapshots and raw JSON payload |
| `NetworkEvent` / `network_events` | Generic network events retained by the older event model |

### Inventory

| Model/table | Role |
|---|---|
| `InventoryPole` / `inventory_poles` | Physical poles, location, arm count, lifecycle, and QR metadata |
| `InventoryAsset` / `inventory_assets` | Lantern, node, driver, sensor, OTBR, pole, or spare-part records and pole/arm bindings |
| `InventoryItem` / `inventory_items` | Older/general inventory representation still exposed by the inventory list endpoint |
| `LanternModel` / `lantern_models` | Lantern product catalog and rated power |

`InventoryAsset.pole_id`, `lantern_id`, `eui64`, and `lantern_model_id` are logical links in the model definition; no Sequelize association is registered for them.

### Profiles and scheduling

| Model/table | Role |
|---|---|
| `Profile` / `profiles` | Legacy/global profile storage |
| `LanternProfile` / `lantern_profiles` | Profiles and active profile for one lantern |
| `Schedule` / `schedules` | Legacy time-profile schedule rows |
| `ActiveProfileSchedule` / `active_profile_schedules` | Legacy active-profile schedule rows |
| `TimeProfileJob` / `time_profile_jobs` | Durable profile-distribution job |
| `TimeProfileAttempt` / `time_profile_attempts` | Per-target delivery state for a time-profile job |
| `ActiveProfileJob` / `active_profile_jobs` | Durable active-profile job |
| `ActiveProfileAttempt` / `active_profile_attempts` | Per-target delivery state for an active-profile job |

The scheduler comments identify durable job tables as the source of truth for new schedules. The schedule tables remain compatibility paths.

### Faults, alerts, and maintenance

| Model/table | Role |
|---|---|
| `DeviceEvent` / `device_events` | Persisted device events such as tilt alarms |
| `DeviceAlert` / `device_alerts` | Active, acknowledged, and resolved operational alerts |
| `Alert` / `alerts` | Older alert representation still registered at startup |
| `LanternCommandExpectation` / `lantern_command_expectations` | Expected state after manual/profile commands |
| `LanternFaultState` / `lantern_fault_states` | Per-lantern fault classifier state |
| `LanternPowerLossState` / `lantern_power_loss_states` | Per-lantern power-loss classifier state |
| `BlackoutState` / `blackout_states` | Group blackout incident state |
| `Ticket` / `tickets` | Maintenance issue records, including issues created from alerts |
| `NightOperationLanternDaily` / `night_operation_lantern_daily` | Daily derived night-operation analytics |

### Commissioning and OTA

| Model/table | Role |
|---|---|
| `CommissionLog` / `commission_logs` | Commission command and result history |
| `OtaJob` / `ota_jobs` | OTA rollout summary and JSON progress |
| `OtaAttempt` / `ota_attempts` | Per-OTBR or per-FTD OTA state |

### External and simulation data

| Model/table | Role | Reachability |
|---|---|---|
| `SelmosNodeStatus` / `selmos_node_statuses` | Latest synchronized SELMOS node status | **Active** when configured |
| `SelmosHeartbeat` / `selmos_heartbeats` | SELMOS history | **Active** when configured |
| `SimulationScenario` / `simulation_scenarios` | Simulation definition | **Present but unreachable** through HTTP |
| `SimulationLantern` / `simulation_lanterns` | Lantern state within a scenario | **Present but unreachable** through HTTP |

`User` is defined but does not declare a table name and is not imported into the registered model index or connected to active authentication routes.

## Telemetry state lifecycle

```mermaid
flowchart LR
    RAW[MQTT/Kafka payload] --> PARSE[Translate and validate identity]
    PARSE --> HISTORY[(heartbeats / kwh_reports)]
    PARSE --> LATEST[(latest_heartbeats)]
    LATEST --> CLASSIFY[Fault, power-loss, blackout classifiers]
    CLASSIFY --> STATE[(fault/power-loss/blackout state)]
    CLASSIFY --> EVENTS[(device_events)]
    CLASSIFY --> ALERTS[(device_alerts)]
    ALERTS --> TICKETS[(tickets)]
    LATEST --> DAILY[(night_operation_lantern_daily)]
```

## Schema authority and migrations

Schema authority is currently mixed:

1. Dated Sequelize CLI migrations exist primarily in `s5-api/migrations`.
2. Some migration files are duplicated at repository root.
3. The API calls `sequelize.sync({})` on every startup.
4. Several newer models and migrations are uncommitted in the inspected working tree.

Treat applied migrations and the actual database schema as deployment truth. Treat models as application expectations. Before changing a model, compare its attributes with the migration history and a non-production database. See GAP-03 in the [technical gap register](gap-register.md).
