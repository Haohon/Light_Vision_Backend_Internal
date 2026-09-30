# Interfaces

**Baseline:** deployed staging working tree, verified 2026-07-23  
**Base path:** `/api` unless shown otherwise

## HTTP conventions

- JSON bodies are parsed with a `2mb` limit.
- CORS allows credentials for a hardcoded origin list.
- There is no active authentication or authorization middleware.
- The shared error middleware returns `{ "error": "<message>" }`; outside production it may also include `stack`.
- Individual controllers also return shapes such as `{ ok: false, error, detail }` or `{ success, items, total }`; there is no single response envelope.
- V2 sends `credentials: 'include'`, a JSON content type, and a default 10-second timeout, but no login route is mounted.

## Active REST endpoints

### Health and utilities

| Method | Path | Purpose | Status |
|---|---|---|---|
| GET | `/api/health` | Database-backed service health | **Active** |
| POST | `/test-json` | Echo JSON test endpoint outside `/api` | **Active**, development utility |

### Devices and heartbeats

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/devices/nodes_locations` | Static/configured node locations |
| GET | `/api/devices/latest-heartbeats` | Current heartbeat rows |
| GET | `/api/devices/heatmap-replay` | Historical network heatmap data |
| GET | `/api/devices/ftd-search` | Filtered FTD search |
| GET | `/api/devices/ftd-filter-options` | FTD filter values |
| POST | `/api/devices/poll-heartbeat` | Poll a selected FTD from request body |
| POST | `/api/devices/poll-all-heartbeats` | Poll all FTD heartbeats |
| GET | `/api/devices/heartbeats` | Heartbeat history |
| GET | `/api/devices/:nodeId/heartbeats` | Heartbeat history for one node |
| POST | `/api/devices/:id/poll-heartbeat` | Poll one device |
| GET | `/api/devices` | List devices |
| GET | `/api/devices/:id` | Get one device |
| POST | `/api/devices` | Create/register a device record |
| POST | `/api/devices/:id/command` | Send a device command |
| PATCH | `/api/devices/:id` | Update a device |
| DELETE | `/api/devices/:id` | Delete a device and request field removal |
| POST | `/api/devices/set-lantern-id` | Bind a device to a lantern identity |

Static paths are registered before `/:id` and therefore remain reachable.

### OTBR gateways

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/otbr/ping/:ip` | Ping a gateway address from the API host |
| GET | `/api/otbr/locations` | Gateway map locations |
| GET | `/api/otbr` | List gateways |
| POST | `/api/otbr` | Register a gateway |
| POST | `/api/otbr/:id/status` | Update runtime status |
| POST | `/api/otbr/:id/poll-heartbeat` | Poll gateway self heartbeat |
| POST | `/api/otbr/:id/poll-ftd-all` | Ask one gateway to poll all bound FTDs |
| GET | `/api/otbr/:id` | Get a gateway |
| PATCH | `/api/otbr/:id` | Update a gateway |
| POST | `/api/otbr/:id/dataset` | Update gateway dataset metadata |
| DELETE | `/api/otbr/:id` | Delete a gateway |

The same router is mounted at `/api/otbrs` as a **Legacy alias**.

### Profiles, groups, and scheduling

| Method | Path | Purpose | Status |
|---|---|---|---|
| GET | `/api/profiles` | List legacy profiles | **Active** |
| POST | `/api/profiles` | Upsert legacy profile by index | **Active** |
| POST | `/api/profiles/:id/distribute` | Distribute legacy profile | **Active** |
| POST | `/api/groups/:id/nodes` | Add a node to a group | **Active** |
| DELETE | `/api/groups/:groupId/nodes/:nodeId` | Remove a node from a group | **Active** |
| POST | `/api/groups` | Create a group | **Active** |
| GET | `/api/groups` | List groups | **Active** |
| PATCH | `/api/groups/:id` | Update a group | **Active** |
| DELETE | `/api/groups/:id` | Delete a group | **Active** |
| GET | `/api/time_profile/get_profiles` | Read global profiles from configuration | **Active** |
| POST | `/api/time_profile/update_profile` | Update global profile configuration | **Active** |
| GET | `/api/time_profile/list` | List legacy database profiles | **Legacy alias** |
| POST | `/api/time_profile/upsert` | Upsert legacy database profile | **Legacy alias** |
| POST | `/api/time_profile/:id/distribute` | Distribute legacy profile | **Legacy alias** |
| POST | `/api/time_profile/send_time_profile` | Send a profile command | **Active** |
| POST | `/api/time_profile/set_active` | Set active profile | **Active** |
| GET | `/api/time_profile/available_node_ids` | Node target choices | **Active** |
| GET | `/api/time_profile/available_otbr_ids` | Gateway target choices | **Active** |
| GET, POST | `/api/time_profile/schedules` | List/create legacy profile schedules | **Legacy alias** |
| DELETE | `/api/time_profile/schedules/:id` | Cancel legacy profile schedule | **Legacy alias** |
| GET, POST | `/api/time_profile/active_schedules` | List/create legacy activation schedules | **Legacy alias** |
| DELETE | `/api/time_profile/active_schedules/:id` | Cancel legacy activation schedule | **Legacy alias** |
| GET, POST | `/api/time_profile/lantern/:lanternId` | Read/save lantern profiles | **Active** |
| POST | `/api/time_profile/lantern/:lanternId/active` | Set lantern active profile in storage | **Active** |
| POST | `/api/time_profile/lantern/:lanternId/send_time_profile` | Send profiles to one lantern | **Active** |
| POST | `/api/time_profile/lantern/:lanternId/set_active` | Activate profile on one lantern | **Active** |
| GET, POST | `/api/time_profile/group/:groupId/profile` | Read/save group profile | **Active** |
| POST | `/api/time_profile/group/:groupId/profile/active` | Set group active profile | **Active** |
| GET | `/api/time_profile/group/:groupId/eui64s` | Resolve group members | **Active** |
| POST | `/api/time_profile/send_time_profile_smart` | Resolve targets and send profile | **Active** |
| POST | `/api/time_profile/set_active_smart` | Resolve targets and activate profile | **Active** |
| GET, POST | `/api/time_profile/jobs` | List/create durable profile jobs | **Active** |
| GET | `/api/time_profile/jobs/:id/attempts` | List profile job attempts | **Active** |
| GET | `/api/time_profile/jobs/:id` | Get profile job | **Active** |
| DELETE | `/api/time_profile/jobs/:id` | Cancel profile job | **Active** |
| GET, POST | `/api/time_profile/active-jobs` | List/create durable activation jobs | **Active** |
| GET | `/api/time_profile/active-jobs/:id/attempts` | List activation attempts | **Active** |
| GET | `/api/time_profile/active-jobs/:id` | Get activation job | **Active** |
| DELETE | `/api/time_profile/active-jobs/:id` | Cancel activation job | **Active** |
| GET | `/api/time_profile/expected-state` | Calculate expected profile state | **Active** |
| GET | `/api/time_profile/popup-summary` | Profile summary for map UI | **Active** |
| GET | `/api/time_profile/resolve-active-profile` | Resolve active profile for a target | **Active** |

### Lantern, control, commissioning, and OTA

| Method | Path | Purpose | Status |
|---|---|---|---|
| GET | `/api/lanterns` | List lantern projections | **Active** |
| GET | `/api/lanterns/by-eui64/:eui64` | Resolve lantern by bound EUI-64 | **Active** |
| GET | `/api/lanterns/:eui64/gps` | Get lantern/device GPS | **Active** |
| GET | `/api/lanterns/:lantern_id` | Get one lantern projection | **Active** |
| POST | `/api/lanterns/register` | Register/bind a lantern | **Active** |
| POST | `/api/lamp_control/send` | Send manual control through one or more OTBRs | **Active** |
| GET | `/api/commissioning/candidates` | List uncommissioned candidates | **Active** |
| POST | `/api/commissioning/send` | Send commissioning command | **Active** |
| GET | `/api/commissioning/history` | Commission history | **Active** |
| GET | `/api/commissioning/ping` | Commissioning route check | **Active** |
| GET | `/api/ota`, `/api/ota/jobs` | List OTA jobs/history | **Active** |
| GET | `/api/ota/jobs/:id` | Get OTA job and attempts | **Active** |
| POST | `/api/ota/start` | Start Node-OTBR or Node-FTD rollout | **Active** |

The commissioning router is also mounted at `/api/commission` as a **Legacy alias**.

### Analytics and energy

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/analytics/dashboard-summary` | Dashboard aggregates |
| GET | `/api/analytics/lantern-operations` | Lantern operation states |
| GET | `/api/analytics/group-power-projection` | Group power projection |
| GET | `/api/analytics/night-operation-summary` | Night operation summary |
| POST | `/api/analytics/night-operation-daily/generate` | Generate daily derived records |
| GET | `/api/analytics/night-operation-warnings` | Night warnings |
| GET | `/api/analytics/night-operation-trend` | Night trend series |
| GET | `/api/analytics/warnings-by-zone` | Warning aggregation by zone |
| GET | `/api/analytics/night-energy-pattern` | Night energy pattern |
| GET | `/api/analytics/repeated-fault-locations` | Repeated fault locations |
| GET | `/api/analytics/resolution-time` | Maintenance resolution metrics |
| GET | `/api/analytics/lantern-reliability` | Reliability calculation |
| GET | `/api/analytics/night-operation-insights` | Combined operational insights |
| GET | `/api/analytics/lantern-overview` | Canonical lantern overview |
| GET | `/api/analytics/lantern-visualization` | Current visualization dataset |
| GET | `/api/analytics/lantern-visualization/replay` | Visualization history/replay |
| GET | `/api/analytics/kwh/lantern-history` | Lantern energy history |
| GET | `/api/analytics/kwh/missing-reports` | Missing energy report analysis |
| GET | `/api/kwh` | List energy reports |
| GET | `/api/kwh/:nodeId` | Energy reports for one node |

`GET /api/lantern-light-overview` and `GET /api/lantern-overview` are compatibility aliases for the canonical analytics overview.

V2 calls `/api/analytics/historical-issue-map`, but no matching route is mounted: **Client-only expectation**.

### Alerts, events, maintenance, and tickets

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/alerts` | List alerts; defaults to active/acknowledged |
| GET | `/api/alerts/active` | List active/acknowledged alerts |
| POST | `/api/alerts/derived/create-issue` | Persist a derived blackout and create/reuse ticket |
| GET | `/api/alerts/:id` | Get alert |
| POST | `/api/alerts/:id/create-issue` | Create/reuse maintenance ticket |
| PATCH | `/api/alerts/:id/ack` | Acknowledge alert |
| PATCH | `/api/alerts/:id/resolve` | Resolve alert |
| GET | `/api/events` | List device events |
| GET | `/api/events/:id` | Get device event |
| GET | `/api/tickets` | List tickets |
| GET | `/api/maintenance/reports` | List maintenance reports |
| PATCH | `/api/maintenance/reports/:id/action-note` | Update maintenance action note |

### Inventory, QR, reports, and SELMOS

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/inventory/dashboard` | Inventory aggregates |
| GET | `/api/inventory/selmos` | SELMOS-backed inventory projection |
| GET | `/api/inventory/lantern-models` | Lantern model catalog |
| POST | `/api/inventory/lantern-models` | Create lantern model |
| PATCH | `/api/inventory/lantern-models/:id` | Update lantern model |
| GET | `/api/inventory/poles` | List poles |
| POST | `/api/inventory/poles` | Create pole |
| PATCH | `/api/inventory/poles/:pole_id` | Update pole |
| POST | `/api/inventory/poles/:pole_id/lanterns` | Bind lantern asset to pole/arm |
| POST | `/api/inventory/lanterns/:lantern_id/node` | Bind node to lantern asset |
| POST | `/api/inventory/assets` | Create inventory asset |
| PATCH | `/api/inventory/assets/:id` | Update inventory asset |
| GET | `/api/inventory` | List general inventory |
| GET | `/api/qr/:qr_code_id` | Resolve QR as JSON/API behavior |
| GET | `/qr/:qr_code_id` | Browser redirect outside `/api` |
| GET | `/api/reports/generate` | Generate report response |
| GET | `/api/selmos/parliaments` | List external parliaments |
| GET | `/api/selmos/nodes` | List/filter external nodes |
| GET | `/api/selmos/nodes/:nodeId/status` | Get external node status |
| GET | `/api/selmos/parliaments/:parliamentId/nodes` | Parliament nodes |
| GET | `/api/selmos/parliaments/:parliamentId/nodes/status` | Parliament node statuses |
| GET | `/api/selmos/overview-points` | Live external overview points |
| GET | `/api/selmos/stored-overview-points` | Synchronized overview points |
| GET | `/api/selmos/sync/status` | Synchronization status |
| POST | `/api/selmos/sync` | Trigger synchronization |

### Unreachable HTTP implementation

The simulation router defines the endpoints below, and V2 calls them, but `server.js` does not mount the router. They return `404` in the documented baseline.

- `GET /api/simulations`
- `POST /api/simulations/preview`
- `POST /api/simulations`
- `GET /api/simulations/:id/lanterns`
- `PATCH /api/simulations/lanterns/:id`
- `DELETE /api/simulations/:id`

## Verified request examples

### Health

```http
GET /api/health
```

```json
{
  "ok": true,
  "service": "s5-api",
  "db": true,
  "timestamp": "<ISO-8601 timestamp>"
}
```

### Lamp control

```http
POST /api/lamp_control/send
Content-Type: application/json
```

```json
{
  "target_type": "eui64",
  "target_value": "<eui64>",
  "command": "dim",
  "dim": 50
}
```

`target_type` is `node_id`, `eui64`, or `group_id`. Commands are `turn_on`, `turn_off`, `dim`, `auto`, `reset`, or `find_me`. `dim` is required for the `dim` command and must be from 0 through 100. The API resolves the gateway for single nodes and fans a group out by gateway.

### Commissioning

```http
POST /api/commissioning/send
Content-Type: application/json
```

```json
{
  "otbr_id": "<otbr-id>",
  "list": ["<16-character-eui64>"]
}
```

Node-OTBR uses a batched `commission` MQTT command. R5/Raspberry Pi gateways use one `register_ftd` publication per device.

### Node-OTBR OTA

```http
POST /api/ota/start
Content-Type: application/json
```

```json
{
  "target_class": "node-otbr",
  "otbr_ids": ["<otbr-id>"],
  "version": "<version>",
  "url": "https://<firmware-url>",
  "sha256": "<64-character-lowercase-or-uppercase-hex>"
}
```

Node-FTD OTA additionally requires selected EUI-64 values or a target filter, positive image `size`, `hw: "esp32-c6"`, `image_id`, and a `chunk_size` from 1 through 4096.

## Socket.IO

The server accepts connections but registers no inbound application event handlers. It broadcasts the following events from Kafka, MQTT, and domain services:

| Server event | Source/purpose | Known consumer |
|---|---|---|
| `heartbeat` | Normalized Kafka or MQTT node heartbeat | V1 map |
| `findme` | Kafka/device find-me report | V1 map/find-me view |
| `kwh_report` | Kafka energy report | No confirmed current UI consumer |
| `location_registry` | Kafka/MQTT location registration | No confirmed current UI consumer |
| `ftd_registration_response` | Legacy FTD registration result | V1 registration view |
| `ftd_delete_response` | FTD removal result | No confirmed current UI consumer |
| `ftd_join_request_update` | Node-OTBR join request processing | No confirmed current UI consumer |
| `otbr_status_update` | Gateway status | V1 map/gateway view |
| `otbr_heartbeat_update` | Legacy gateway heartbeat | V1 map/gateway view |
| `otbr_self_heartbeat_update` | Node-OTBR self heartbeat | V1 map/gateway view |
| `snode_heartbeat_update` | Accepted FTD heartbeat | V1 map |
| `unknown_snode_heartbeat` | Rejected/unbound heartbeat | No confirmed current UI consumer |
| `device_alert_update` | New/updated operational alert | V1 and V2 notification services |
| `device_alert_resolved` | Resolved alert | V1 and V2 notification services |
| `device_event_update` | Persisted device event | V1 and V2 notification services |
| `snode_tilt_alarm_update` | Tilt event update | V1 and V2 notification services |
| `unknown_snode_tilt_alarm` | Rejected/unbound tilt event | No confirmed current UI consumer |
| `commission_status_update` | Commissioning progress/result | V1 and V2 notification services |
| `ota_rollout_update` | OTA job progress | V1 OTA view |
| `snode_kwh_report_update` | FTD energy report | No confirmed current UI consumer |
| `otbr_kwh_report_update` | Node-OTBR energy report | No confirmed current UI consumer |

V2 also listens for `lantern:status-update`, `lantern:batch-update`, `analytics:update`, and `command:executed`, and emits `lanterns:subscribe-real-time`, `lanterns:unsubscribe-real-time`, `dashboard:load`, and `command:execute`. No matching server emits or handlers exist: all eight are **Client-only expectations**.

## MQTT

Topic placeholders use `<otbr-id>` and `<eui64>`.

### Subscribed telemetry/status families

| Topic family | Purpose | Status |
|---|---|---|
| `mainserver/node_otbr/+/heartbeat/+` | Node-OTBR self heartbeat | **Active**, preferred |
| `mainserver/node_ftd/+/snode/heartbeat/+` | FTD heartbeat relayed by parent OTBR | **Active**, preferred |
| `mainserver/otbr/+/snode/heartbeat/+` | Ambiguous older self/FTD heartbeat | **Legacy alias** |
| `mainserver/otbr_status/+` | Gateway status and command/OTA results | **Active** |
| `mainserver/otbr_heartbeat/+` | Legacy gateway heartbeat | **Legacy alias** |
| `mainserver/node_ftd/+/snode/kwh_report/+` | FTD energy report | **Active**, preferred |
| `mainserver/otbr/+/snode/kwh_report/+` | FTD energy report | **Legacy alias** |
| `mainserver/node_otbr/+/kwh_report/+` | Node-OTBR energy report | **Active** |
| `mainserver/node_ftd/+/snode/tilt_alarm/+` | FTD tilt alarm | **Active**, preferred |
| `mainserver/otbr/+/snode/tilt_alarm/+` | FTD tilt alarm | **Legacy alias** |
| `mainserver/tilt_alarm/+/+` | Direct tilt alarm | **Legacy alias** |
| `mainserver/otbr/+/snode/location_register/+` | Location registration | **Active** |
| `mainserver/node_otbr/+/ftd_join_request` | Join request requiring server decision | **Active** |
| `mainserver/ftd_response/+` | FTD registration result | **Legacy alias** |
| `mainserver/ftd_delete_response/+` | FTD deletion result | **Legacy alias** |
| `mainserver/commission_status/#` | Commissioning result/progress | **Active** |
| `streetlight/+/heartbeat` | Older direct streetlight heartbeat | **Legacy alias** |

### Published command families

| Topic | Purpose |
|---|---|
| `otbr/<otbr-id>/register_ftd` | Register/commission an FTD through R5 OTBR |
| `otbr/<otbr-id>/delete_ftd` | Remove an FTD |
| `otbr/<otbr-id>/commission` | Batch commissioning through Node-OTBR |
| `otbr/<otbr-id>/lamp_control` | Manual lighting command |
| `otbr/<otbr-id>/poll_ftd` | Poll selected FTD |
| `otbr/<otbr-id>/poll_heartbeat` | Poll gateway self heartbeat |
| `otbr/<otbr-id>/poll_ftd_all` | Poll all commissioned FTDs |
| `otbr/<otbr-id>/set_time_profile` | Deliver time profile |
| `otbr/<otbr-id>/set_active_profile` | Activate profile |
| `otbr/<otbr-id>/ota_update` | Node-OTBR or relayed Node-FTD OTA command |
| `otbr/<otbr-id>/ftd_join_response` | Accept/reject join request |
| `otbr/<otbr-id>/location_register_ack` | Acknowledge location registration |

MQTT publication is generally QoS 1, while the generic `publishToOtbr` helper used for lamp control and active profile uses QoS 0.

## Kafka

The API creates/subscribes to four topics and consumes from the configured consumer group:

| Topic | Processing |
|---|---|
| `heartbeat` | Normalize, persist/update, emit `heartbeat` |
| `kwh_report` | Persist energy report and emit `kwh_report` |
| `findme` | Enrich and emit `findme` |
| `location_register` | Process location and emit `location_registry` |

Kafka auto-topic creation is attempted unless development read-only/producer-disable flags are active. Compose uses one broker and replication factor 1.

## SELMOS boundary

The API performs server-side HTTP requests to the configured SELMOS base URL, optionally using credentials from environment variables. It exposes live proxy-style reads, stores latest status/history, runs a configurable scheduled sync, and can merge external points into inventory/overview responses. Exact upstream response contracts are external and therefore **Unverified** by this repository.
