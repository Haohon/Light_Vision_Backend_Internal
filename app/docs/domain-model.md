# Domain Model

**Status:** describes the code as it is at handover.

This is a conceptual model of the PostgreSQL schema behind the Sequelize models in `app/s5-api/src/models`. Relationships are application conventions unless stated otherwise; they are not database foreign keys.

## Identity model

| Identifier | Meaning | Main locations |
|---|---|---|
| `identity_key` | Upper-cased node key the rule engine uses for a lantern (node ID or EUI-64, or a SELMOS lantern ID) | `canonical_node_observations`, `streetlight_rule_*`, `lantern_states`, `device_fault_episodes` |
| `lantern_id` | Lantern label used by inventory and display; not always unique, and some SELMOS rows carry placeholders such as `1` or `2` | `devices`, `otbrs`, `inventory_assets`, `lantern_profiles`, analytics |
| `eui64` | 64-bit device identity, normally 16 upper-case hex characters | `devices`, `otbrs`, inventory, telemetry, jobs |
| `node_id` | Telemetry node identity; often equal to the EUI-64 or a short SELMOS node ID, but do not assume so | `devices`, `heartbeats`, `latest_heartbeats`, SELMOS tables |
| `otbr_id` | Gateway identity; the routing key in MQTT topics | `otbrs`, `devices`, telemetry, jobs |
| `group_id` | Street group | `devices`, rule states, tickets, analytics |
| `parlimen` / `parliament` | Parliament (district). A device's own `devices.parlimen` wins over its gateway's `otbrs.parlimen` | `devices`, `otbrs`, SELMOS tables, night results |
| `pole_id` | Physical pole | `inventory_poles`, `inventory_assets` |

Normalize EUI-64 and node IDs at every boundary (trim, drop `0x`, upper-case). Do not join `lantern_id`, `eui64` and `node_id` just because some rows hold the same value.

## Conceptual relationships

```mermaid
erDiagram
    OTBR ||--o{ DEVICE : "routes traffic for"
    DEVICE ||--o| LATEST_HEARTBEAT : "current reading by node_id"
    DEVICE ||--o{ HEARTBEAT : "history by node_id"
    DEVICE ||--o{ KWH_REPORT : "energy reports"
    OBSERVATION }o--|| RULE_STATE : "classified into, by identity_key"
    RULE_STATE ||--o{ RULE_EVENT : "transitions"
    RULE_STATE ||--o| LANTERN_STATE : "health"
    RULE_STATE ||--o{ DEVICE_ALERT : "raises"
    DEVICE_ALERT ||--o{ FAULT_EPISODE : "episodes"
    RULE_STATE ||--o{ MAINTENANCE_TICKET : "auto tickets"
    MAINTENANCE_TICKET ||--o{ TICKET_EVENT : "history"
    MAINTENANCE_CREW ||--o{ MAINTENANCE_TICKET : "assigned"
    FIELD_REPORT ||--o{ FIELD_REPORT_PHOTO : "photos"
    FIELD_REPORT ||--o{ FIELD_REPORT_EVENT : "history"
    INVENTORY_POLE ||--o{ INVENTORY_ASSET : "arm slots"
    LANTERN_MODEL ||--o{ INVENTORY_ASSET : "catalog model"
    TIME_PROFILE_JOB ||--o{ TIME_PROFILE_ATTEMPT : "delivery attempts"
    ACTIVE_PROFILE_JOB ||--o{ ACTIVE_PROFILE_ATTEMPT : "activation attempts"
```

The only Sequelize association is in `src/models/index.js`: `LatestHeartbeat.belongsTo(Device)` and `Device.hasOne(LatestHeartbeat)`, joined on `node_id`. Everything else is joined in queries by identifier.

## Model groups

### Network and telemetry

| Model / table | Role |
|---|---|
| `Device` / `devices` | FTD registration, gateway/group/lantern binding, coordinates, own parliament. Also rows created by node adoption |
| `OTBR` / `otbrs` | Gateway identity, status, location, parliament and a JSONB dataset (last self heartbeat) |
| `Heartbeat` / `heartbeats` | Reading history for nodes with a `devices` row |
| `LatestHeartbeat` / `latest_heartbeats` | One current reading per `node_id` |
| `KwhReport` / `kwh_reports` | Energy reports |
| `CanonicalNodeObservation` / `canonical_node_observations` | Every normalized reading the rule engine saw, from any source, keyed by `identity_key` and `data_source` |
| `CanonicalNodeAdoption` / `canonical_node_adoptions` | Nodes adopted from Kafka, or skipped and why |
| `SelmosNodeStatus` / `selmos_node_statuses` | Latest SELMOS status and raw telemetry per node |
| `SelmosHeartbeat` / `selmos_heartbeats` | SELMOS history |

### Rule engine and lantern state

| Model / table | Role |
|---|---|
| `StreetlightRuleState` / `streetlight_rule_states` | Each lantern's current rule lifecycle (active rule, candidate, counts, ruleset version) |
| `StreetlightRuleEvent` / `streetlight_rule_events` | Rule transitions (raised, resolved and so on) |
| `StreetlightAreaRuleState` / `streetlight_area_rule_states` | Area blackout (R13) state per street group |
| `LanternState` / `lantern_states` | Health (GOOD/FAULTY) and operating state (ON/OFF/UNKNOWN), with fault freshness |
| `LanternStateTransition` / `lantern_state_transitions` | Changes to those two states |
| `LanternPowerLossState` / `lantern_power_loss_states` | Per-lantern power-loss state |
| `BlackoutState` / `blackout_states` | Group blackout state |
| `LanternCommandExpectation` / `lantern_command_expectations` | Expected state after a command or profile |
| `LanternFaultState` / `lantern_fault_states` | Older per-lantern fault state; registered but no code reads or writes it |
| `NightOperationLanternDaily` / `night_operation_lantern_daily` | One row per lantern per night (19:00-07:00, named by its morning date) |

### Alerts, incidents and maintenance

| Model / table | Role |
|---|---|
| `DeviceAlert` / `device_alerts` | Active, acknowledged and resolved alerts, including blackout groups |
| `DeviceFaultEpisode` / `device_fault_episodes` | Fault episodes per lantern, for fault history |
| `Alert` / `alerts` | Older alert table; registered at start, not used |
| `MaintenanceTicket` / `maintenance_tickets` | Tickets: automatic (from rule states) or manual; one open ticket per key |
| `MaintenanceTicketEvent` / `maintenance_ticket_events` | Ticket history |
| `MaintenanceCrew`, `MaintenanceCrewMember` / `maintenance_crews`, `maintenance_crew_members` | Field crews |
| `Ticket` / `tickets` | Older maintenance reports, still used by `/api/maintenance/reports` and alert "create issue" |
| `LanternFieldReport` / `lantern_field_reports` | Field reports on a lantern, with a lifecycle period and map visibility |
| `LanternFieldReportPhoto`, `LanternFieldReportEvent` | Their photos and history |

### Inventory

| Model / table | Role |
|---|---|
| `InventoryPole` / `inventory_poles` | Poles, location, arm count, QR data |
| `InventoryAsset` / `inventory_assets` | Lantern, node, driver, sensor, gateway or spare-part records and pole/arm bindings |
| `InventoryItem` / `inventory_items` | Older inventory list, returned by `GET /api/inventory` |
| `LanternModel` / `lantern_models` | Lantern catalog and rated power |

### Profiles and scheduling

| Model / table | Role |
|---|---|
| `LanternProfile` / `lantern_profiles` | One lantern's profiles and active profile |
| `TimeProfileJob`, `TimeProfileAttempt` | Profile delivery jobs and per-target attempts |
| `ActiveProfileJob`, `ActiveProfileAttempt` | Activation jobs and per-target attempts |
| `Schedule` / `schedules`, `ActiveProfileSchedule` / `active_profile_schedules` | Older schedule rows, still processed by the scheduler |
| `Profile` / `profiles` | Older profile storage, used by the legacy `/api/time_profile/list`, `/upsert`, `/:id/distribute` |
| `Group` / `groups` | Groups; read by `GET /api/time_profile/group/:groupId/eui64s` |

The jobs tables are the source of truth for new schedules.

### Accounts, settings and the simulator

| Model / table | Role |
|---|---|
| `AccountUser` / `account_users` | Accounts: username, scrypt password hash, role, status |
| `AccountRevokedToken` / `account_revoked_tokens` | Sessions signed out before they expired |
| `SystemSetting` / `system_settings` | Key/value settings, such as the asset lifecycle periods |
| `HeartbeatSimulation` / `heartbeat_simulations` | Simulated readings (mode `live` or `test`) |
| `HeartbeatSimulationSnapshot` / `heartbeat_simulation_snapshots` | Rows as they were before a simulation, for undo |

### Tables kept for removed features

| Model / table | Still written by |
|---|---|
| `CommissionLog` / `commission_logs` | MQTT `mainserver/commission_status/#` |
| `OtaJob`, `OtaAttempt` / `ota_jobs`, `ota_attempts` | MQTT OTA status messages for existing jobs |

The live database also still has `network_events` and `device_events`, which no model or code uses now. See [Interfaces](interfaces.md#removed-features).

### Cache tables without models

Services create these with raw SQL: `api_cache_snapshots`, `overview_snapshot_store`, `historical_night_store`, `historical_hour_rows_store`, `historical_store_invalidations`, `historical_hourly_readings`, `night_trend_row_cache`, `night_trend_changes`, `night_section_counts`, `night_late_power_on`, `late_power_on_evenings`, `late_power_on_verdicts`. They hold derived data and can be rebuilt.

## Telemetry lifecycle

```mermaid
flowchart LR
    RAW[Kafka / MQTT / SELMOS reading] --> NORM[Normalize to the canonical shape]
    NORM --> OBS[(canonical_node_observations)]
    NORM --> ENGINE[Rule engine]
    ENGINE --> STATE[(streetlight_rule_states / events)]
    ENGINE --> LSTATE[(lantern_states)]
    ENGINE --> ALERTS[(device_alerts)]
    NORM -->|devices row only| LATEST[(heartbeats / latest_heartbeats)]
    STATE --> TICKETS[(maintenance_tickets)]
    STATE --> DAILY[(night_operation_lantern_daily)]
```

## Schema authority

Schema authority is mixed:

1. Sequelize CLI migrations in `app/s5-api/migrations`.
2. `sequelize.sync({})` at every start (creates missing tables, never alters).
3. `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` steps in `server.js`.
4. Raw `CREATE TABLE IF NOT EXISTS` in the cache services.

Treat the live database as the truth and the models as what the code expects. Compare both before changing a model. See GAP-03 in the [gap register](gap-register.md).
