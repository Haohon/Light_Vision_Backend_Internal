# Interfaces

**Status:** describes the code as it is at handover.  
**Base path:** `/api` unless shown otherwise

## Removed features

These HTTP route groups were removed before handover, with their controllers:

- commissioning: `/api/commissioning` and its alias `/api/commission`
- OTA firmware rollout: `/api/ota`
- tickets: `/api/tickets` (maintenance tickets now live under `/api/maintenance`)
- lamp control: `/api/lamp_control`
- groups: `/api/groups`
- profiles: `/api/profiles`
- reports: `/api/reports`
- basemap tiles: `/api/basemap`
- the `/api/otbrs` alias (`/api/otbr` remains)

The helper services `otbrCommissioningAdapter.js`, `basemapTileService.js` and `otaParentOtbrSupport.js`, and the `NetworkEvent` model, went too. The database tables are still there, and most Sequelize models remain. Some MQTT handling for these areas also remains (see [MQTT](#mqtt)).

The code as it was before the removal is in git commit `699ddc1`, for example `git show 699ddc1:app/s5-api/src/routes/otaRoutes.js`.

## HTTP conventions

- JSON bodies are parsed with a `2mb` limit.
- CORS allows credentials for a fixed list of origins in `src/server.js`.
- GET requests under `/api` read through a separate small database pool with a statement timeout (`src/config/webReadQueries.js`, `WEB_READ_STATEMENT_TIMEOUT_MS`).
- Heavy report reads run a few at a time (`src/utils/requestLane.js`, `HEAVY_ANALYTICS_CONCURRENCY`). Some answers are shared between identical requests for a short time (`src/utils/sharedJsonResponse.js`).
- The shared error middleware returns `{ "error": "<message>" }`. It adds `stack` only when `NODE_ENV=development`.
- Controllers use several response shapes, such as `{ ok: false, error, detail }` or `{ success, items, total }`. There is no single envelope.

## Sign-in and permissions

**Sessions.** `POST /api/account/login` with `{ "username", "password" }` sets the HttpOnly cookie `s5_session`. It holds a JWT (HS256) signed with `ACCOUNT_JWT_SECRET`. A session lasts 12 hours; the `control_room` role gets 30 days. `POST /api/account/logout` revokes the token (table `account_revoked_tokens`). If `ACCOUNT_JWT_SECRET` is missing or shorter than 32 characters, sign-in answers `503`. The cookie is the only way to send a session; there is no `Authorization` header support.

**Writes.** `guardWrites()` (`src/middleware/writeGuard.js`) runs before every `/api` route:

- GET, HEAD and OPTIONS pass.
- `POST /api/account/login`, `/register` and `/logout` pass.
- Every other request needs a signed-in account (`401` otherwise).
- Some paths also need a permission (`403` otherwise):

| Path | Permission |
|---|---|
| `/api/devices`, `/api/otbr`, `/api/lanterns`, `/api/inventory` | `assets.manage` |
| `/api/time_profile` | `schedules.manage` |
| `/api/alerts` | `incidents.manage` |
| `/api/analytics/night-operation-daily/generate` | `reports.export` |

The pattern list in `writeGuard.js` still names some removed prefixes (for example `/api/ota` and `/api/groups`). They match nothing now.

A machine caller can send the value of `S5_SERVICE_TOKEN` in the `x-s5-service-token` header instead of a session. When the variable is unset, nothing passes this way.

**Reads.** Most GET routes need no sign-in. These routes check the account themselves and answer `403` when nobody is signed in: `/api/account` (except register, login, logout, session and validate), `/api/settings`, `/api/field-reports`, `/api/maintenance/tickets`, `/api/maintenance/crews`, `/api/maintenance/sync`, `/api/simulation`, `/api/selmos/nodes/:nodeId/status-history` and `/api/selmos/stored-raw-telemetry`. Some map and history reads change their answer by role (for example the `dbkl` role does not see diagnostics).

**Roles** are defined in `src/config/accountPermissions.js`: `admin` (every permission), `manager`, `operator`, `control_room`, `dbkl` and `viewer`.

`POST /api/account/register` is open to anyone who can reach the API. It creates an active `viewer` account. At startup the API creates the administrator account if it does not exist, from `ACCOUNT_ADMIN_USERNAME`, `ACCOUNT_ADMIN_PASSWORD`, `ACCOUNT_ADMIN_EMAIL` and `ACCOUNT_ADMIN_NAME`.

## REST endpoints

### Health

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Database check plus lead/stand-in state and rule-engine counters |

### Account

| Method | Path | Purpose | Needs |
|---|---|---|---|
| POST | `/api/account/register` | Create a `viewer` account and sign in | nothing |
| POST | `/api/account/login` | Sign in | nothing |
| POST | `/api/account/logout` | Sign out and revoke the token | nothing |
| GET | `/api/account/session` | Current session, or none | nothing |
| GET | `/api/account/validate` | `204` when signed in | sign-in |
| GET | `/api/account/roles` | Roles and permission groups | `account.view` |
| PATCH | `/api/account/profile` | Change own profile | `account.edit` |
| GET, POST | `/api/account/users` | List or create users | `users.manage` |
| PATCH | `/api/account/users/:id` | Change a user | `users.manage` |

### Devices and heartbeats

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/devices/nodes_locations` | Node locations from `src/config/node_locations.json` |
| GET | `/api/devices/latest-heartbeats` | Current heartbeat rows (shared for 10 s) |
| GET | `/api/devices/heatmap-replay` | Historical network heatmap data |
| GET | `/api/devices/ftd-search` | Filtered FTD search |
| GET | `/api/devices/ftd-filter-options` | FTD filter values |
| POST | `/api/devices/poll-heartbeat` | Poll one FTD named in the body (`otbr/<otbr-id>/poll_ftd`) |
| POST | `/api/devices/poll-all-heartbeats` | Poll all FTDs (`poll_ftd_all` to each gateway) |
| GET | `/api/devices/heartbeats` | Heartbeat history |
| GET | `/api/devices/:nodeId/heartbeats` | Heartbeat history for one node |
| POST | `/api/devices/:id/poll-heartbeat` | Poll one FTD |
| GET | `/api/devices` | List devices |
| GET | `/api/devices/:id` | Get one device |
| POST | `/api/devices` | Create a device and publish `register_ftd` to its gateway |
| POST | `/api/devices/:id/command` | Not implemented: answers `ok` and sends nothing |
| PATCH | `/api/devices/:id` | Update a device |
| DELETE | `/api/devices/:id` | Delete a device and publish `delete_ftd` to its gateway |
| POST | `/api/devices/set-lantern-id` | Bind a device to a lantern identity |

Fixed paths are registered before `/:id`, so they stay reachable.

### OTBR gateways

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/otbr/ping/:ip` | Ping an address from the API host |
| GET | `/api/otbr/locations` | Gateway map locations |
| GET | `/api/otbr` | List gateways |
| POST | `/api/otbr` | Register or update a gateway |
| POST | `/api/otbr/:id/status` | Update runtime status |
| POST | `/api/otbr/:id/poll-heartbeat` | Ask a gateway for its own heartbeat |
| POST | `/api/otbr/:id/poll-ftd-all` | Ask one gateway to poll all its FTDs |
| GET | `/api/otbr/:id` | Get a gateway |
| PATCH | `/api/otbr/:id` | Update a gateway |
| POST | `/api/otbr/:id/dataset` | Merge gateway dataset metadata |
| DELETE | `/api/otbr/:id` | Delete a gateway |

### Time profiles and scheduling

| Method | Path | Purpose | Status |
|---|---|---|---|
| GET | `/api/time_profile/get_profiles` | Read global profiles from `src/config/config.json` | **Active** |
| POST | `/api/time_profile/update_profile` | Update global profile configuration | **Active** |
| GET | `/api/time_profile/list` | List database profiles | **Legacy** |
| POST | `/api/time_profile/upsert` | Upsert a database profile | **Legacy** |
| POST | `/api/time_profile/:id/distribute` | Distribute a database profile | **Legacy** |
| POST | `/api/time_profile/send_time_profile` | Send a profile command | **Active** |
| POST | `/api/time_profile/set_active` | Set the active profile | **Active** |
| GET | `/api/time_profile/available_node_ids` | Node target choices | **Active** |
| GET | `/api/time_profile/available_otbr_ids` | Gateway target choices | **Active** |
| GET, POST | `/api/time_profile/schedules` | List/create profile schedules | **Legacy** |
| DELETE | `/api/time_profile/schedules/:id` | Cancel a profile schedule | **Legacy** |
| GET, POST | `/api/time_profile/active_schedules` | List/create activation schedules | **Legacy** |
| DELETE | `/api/time_profile/active_schedules/:id` | Cancel an activation schedule | **Legacy** |
| GET, POST | `/api/time_profile/lantern/:lanternId` | Read/save lantern profiles | **Active** |
| POST | `/api/time_profile/lantern/:lanternId/active` | Store a lantern's active profile | **Active** |
| POST | `/api/time_profile/lantern/:lanternId/send_time_profile` | Send profiles to one lantern | **Active** |
| POST | `/api/time_profile/lantern/:lanternId/set_active` | Activate a profile on one lantern | **Active** |
| GET, POST | `/api/time_profile/group/:groupId/profile` | Read/save a group profile | **Active** |
| POST | `/api/time_profile/group/:groupId/profile/active` | Set a group's active profile | **Active** |
| GET | `/api/time_profile/group/:groupId/eui64s` | Group members (from the `groups` table) | **Active** |
| POST | `/api/time_profile/send_time_profile_smart` | Resolve targets and send a profile | **Active** |
| POST | `/api/time_profile/set_active_smart` | Resolve targets and activate a profile | **Active** |
| GET, POST | `/api/time_profile/jobs` | List/create profile jobs | **Active** |
| GET | `/api/time_profile/jobs/:id/attempts` | Profile job attempts | **Active** |
| GET, DELETE | `/api/time_profile/jobs/:id` | Get/cancel a profile job | **Active** |
| GET, POST | `/api/time_profile/active-jobs` | List/create activation jobs | **Active** |
| GET | `/api/time_profile/active-jobs/:id/attempts` | Activation attempts | **Active** |
| GET, DELETE | `/api/time_profile/active-jobs/:id` | Get/cancel an activation job | **Active** |
| GET | `/api/time_profile/expected-state` | Expected profile state | **Active** |
| GET | `/api/time_profile/popup-summary` | Profile summary for the map | **Active** |
| GET | `/api/time_profile/resolve-active-profile` | Active profile for a target | **Active** |

### Lanterns

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/lanterns` | List lantern bindings |
| GET | `/api/lanterns/by-eui64/:eui64` | Lantern by bound EUI-64 |
| GET | `/api/lanterns/:eui64/gps` | Lantern/device GPS |
| GET | `/api/lanterns/:lantern_id` | One lantern |
| POST | `/api/lanterns/register` | Bind a lantern ID to an existing FTD |

### Analytics and energy

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/analytics/dashboard-summary` | Dashboard totals |
| GET | `/api/analytics/lantern-operations` | Lantern operation states |
| GET | `/api/analytics/group-power-projection` | Group power projection |
| GET | `/api/analytics/night-operation-summary` | One night's review (Statistics page) |
| GET | `/api/analytics/night-operation-dates` | Nights that have stored results |
| POST | `/api/analytics/night-operation-daily/generate` | Rebuild a night's stored results (`reports.export`) |
| GET | `/api/analytics/night-operation-warnings` | Night warnings |
| GET | `/api/analytics/night-operation-trend` | 7/30-day night trend |
| GET | `/api/analytics/warnings-by-zone` | Warnings by zone |
| GET | `/api/analytics/night-energy-pattern` | Night energy pattern |
| GET | `/api/analytics/repeated-fault-locations` | Repeated fault locations |
| GET | `/api/analytics/fault-persistence` | How long faults last |
| GET | `/api/analytics/resolution-time` | Repair time figures |
| GET | `/api/analytics/lantern-reliability` | Reliability figures |
| GET | `/api/analytics/night-operation-insights` | Combined night insights |
| GET | `/api/analytics/lantern-overview` | The live map's lantern overview |
| GET | `/api/analytics/lantern-heartbeat-history` | One lantern's readings |
| GET | `/api/analytics/lantern-rule-timeline` | One lantern's rule history |
| GET | `/api/analytics/lantern-incidents` | One lantern's incidents (Historical drawer) |
| GET | `/api/analytics/lantern-visualization` | Visualization dataset |
| GET | `/api/analytics/lantern-visualization/replay` | Visualization replay |
| GET | `/api/analytics/historical-issue-map` | Historical map issues |
| GET | `/api/analytics/historical-area-state` | Historical area state |
| GET | `/api/analytics/historical-area-series` | Historical area series |
| GET | `/api/analytics/historical-lantern-search` | Search box for the Historical tab |
| GET | `/api/analytics/incident-night-map` | Per-lantern incidents for a night |
| GET | `/api/analytics/incident-night-map/timeline` | Incident timeline for a night |
| GET | `/api/analytics/incident-night-map/dates` | Nights with incidents |
| GET | `/api/analytics/historical-issue-trend` | Historical issue trend |
| GET | `/api/analytics/historical-lantern-snapshot` | Lantern state and last reading in one hour |
| GET | `/api/analytics/kwh/lantern-history` | Lantern energy history |
| GET | `/api/analytics/kwh/missing-reports` | Missing energy reports |
| GET | `/api/kwh` | List energy reports |
| GET | `/api/kwh/:nodeId` | Energy reports for one node |

`GET /api/lantern-light-overview` and `GET /api/lantern-overview` (outside `/api/analytics`) return the same answer as `/api/analytics/lantern-overview`.

### Streetlight health (rule engine)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/streetlight-health` | Rule states |
| GET | `/api/streetlight-health/summary` | Rule state counts |
| GET | `/api/streetlight-health/events` | Rule events |
| GET | `/api/streetlight-health/areas/:groupId/episodes` | Area blackout episodes |
| POST | `/api/streetlight-health/replay` | Classify a reading again; stores nothing (still needs sign-in, as a POST) |
| GET | `/api/streetlight-health/:identityKey/events` | One lantern's rule events |
| GET | `/api/streetlight-health/:identityKey` | One lantern's rule state |

See [STREETLIGHT_RULE_ENGINE_V2.md](../s5-api/STREETLIGHT_RULE_ENGINE_V2.md).

### Alerts

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/alerts` | List alerts; defaults to active/acknowledged |
| GET | `/api/alerts/active` | Active/acknowledged alerts |
| GET | `/api/alerts/blackout-groups` | Blackout incident groups |
| GET | `/api/alerts/blackout-groups/:scopeKey/episodes` | Episodes of one blackout group |
| GET | `/api/alerts/fault-history` | Device fault history |
| GET | `/api/alerts/fault-history/:identityKey/episodes` | One lantern's fault episodes |
| POST | `/api/alerts/derived/create-issue` | Store a derived blackout and create/reuse a `tickets` row |
| GET | `/api/alerts/:id` | Get an alert |
| POST | `/api/alerts/:id/create-issue` | Create/reuse a `tickets` row for an alert |
| PATCH | `/api/alerts/:id/ack` | Acknowledge an alert |
| PATCH | `/api/alerts/:id/resolve` | Resolve an alert |

### Maintenance

| Method | Path | Purpose | Needs |
|---|---|---|---|
| GET | `/api/maintenance/reports` | Older maintenance reports (`tickets` table) | nothing |
| PATCH | `/api/maintenance/reports/:id/action-note` | Update an action note | sign-in |
| GET | `/api/maintenance/tickets` | List maintenance tickets | `maintenance.view` |
| GET | `/api/maintenance/tickets/:id` | Get a ticket | `maintenance.view` |
| POST | `/api/maintenance/tickets` | Create a ticket | `maintenance.manage` |
| PATCH | `/api/maintenance/tickets/:id` | Update a ticket | `maintenance.manage` |
| PATCH | `/api/maintenance/tickets/:id/assign` | Assign a crew | `maintenance.manage` |
| POST | `/api/maintenance/tickets/:id/start`, `/todo`, `/hold`, `/resume`, `/resolve`, `/reopen` | Change ticket status | `maintenance.manage` |
| POST | `/api/maintenance/tickets/:id/notes` | Add a note | `maintenance.manage` |
| POST | `/api/maintenance/sync` | Run the automatic ticket sync now | `maintenance.manage` |
| GET, POST | `/api/maintenance/crews` | List/create crews | view / manage |
| PATCH, DELETE | `/api/maintenance/crews/:id` | Update/remove a crew | `maintenance.manage` |
| POST | `/api/maintenance/crews/:id/members` | Add a crew member | `maintenance.manage` |
| PATCH, DELETE | `/api/maintenance/crews/:id/members/:memberId` | Update/remove a member | `maintenance.manage` |

### Field reports and settings

| Method | Path | Purpose | Needs |
|---|---|---|---|
| GET | `/api/field-reports` | List field reports | `map.view` |
| GET | `/api/field-reports/:id` | Get a report | `map.view` |
| GET | `/api/field-reports/:id/photos/:photoId` | Get a photo | `map.view` |
| POST | `/api/field-reports` | Add a report | `incidents.manage` or `fieldreports.create` |
| POST | `/api/field-reports/:id/photos` | Add a photo | `incidents.manage` or `fieldreports.create` |
| PATCH | `/api/field-reports/:id/close` | Close a report | `incidents.manage` |
| PATCH | `/api/field-reports/:id/lifecycle` | Review or extend a report's period | `incidents.manage` |
| PATCH | `/api/field-reports/:id/visibility` | Hide/show on the map | `incidents.manage` |
| GET | `/api/settings/asset-lifecycle` | Asset lifecycle periods | `map.view` |
| PUT | `/api/settings/asset-lifecycle` | Change the periods | `assets.manage` |

### Heartbeat simulator

Every route needs `simulation.run`, which only `admin` holds. Sending changes what the live map shows.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/simulation/status` | Simulator state |
| GET | `/api/simulation/parliaments` | Parliament choices |
| GET | `/api/simulation/groups` | Street groups (`?parliament_id=`) |
| GET | `/api/simulation/group-lanterns` | Lanterns in a group |
| GET | `/api/simulation/lanterns/:nodeId` | One lantern |
| POST | `/api/simulation/heartbeat/test` | Classify a made-up reading; changes nothing |
| POST | `/api/simulation/heartbeat/send` | Send a made-up reading into the live system |
| POST | `/api/simulation/undo` | Undo simulated readings |
| GET | `/api/simulation/history`, `/history/entries` | Simulator history |

### Inventory, QR and SELMOS

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/inventory/dashboard` | Inventory totals |
| GET | `/api/inventory/selmos` | SELMOS-based inventory |
| GET, POST | `/api/inventory/lantern-models` | List/create lantern models |
| PATCH | `/api/inventory/lantern-models/:id` | Update a lantern model |
| GET, POST | `/api/inventory/poles` | List/create poles |
| PATCH | `/api/inventory/poles/:pole_id` | Update a pole |
| POST | `/api/inventory/poles/:pole_id/lanterns` | Bind a lantern asset to a pole/arm |
| POST | `/api/inventory/lanterns/:lantern_id/node` | Bind a node to a lantern asset |
| POST | `/api/inventory/assets` | Create an asset |
| PATCH | `/api/inventory/assets/:id` | Update an asset |
| GET | `/api/inventory` | List `inventory_items` |
| GET | `/api/qr/:qr_code_id` | Resolve a QR code as JSON |
| GET | `/qr/:qr_code_id` | Browser redirect (outside `/api`) to `<FRONTEND_URL>/#/inventory?...` |
| GET | `/api/selmos/parliaments` | SELMOS parliaments |
| GET | `/api/selmos/nodes` | SELMOS nodes |
| GET | `/api/selmos/nodes/:nodeId/status` | One node's SELMOS status |
| GET | `/api/selmos/nodes/:nodeId/status-history` | One node's raw telemetry; falls back to the stored copy (`map.view`) |
| GET | `/api/selmos/stored-raw-telemetry` | Stored raw telemetry for many nodes (`map.view`) |
| GET | `/api/selmos/parliaments/:parliamentId/nodes` | Nodes in a parliament |
| GET | `/api/selmos/parliaments/:parliamentId/nodes/status` | Their statuses |
| GET | `/api/selmos/overview-points` | Overview points, with a live refresh when ingest is on |
| GET | `/api/selmos/stored-overview-points` | Stored overview points |
| GET | `/api/selmos/sync/status` | Sync status |
| POST | `/api/selmos/sync` | Run a status sync now |
| POST | `/api/selmos/sync/raw-telemetry` | Run a raw-telemetry sweep batch now |

The `/qr/` redirect target is a hash route of the retired V1 website. LightVision has no such page.

## Request examples

### Health

```http
GET /api/health
```

```json
{
  "ok": true,
  "service": "s5-api",
  "db": true,
  "lead": { "role": "lead", "since": "<ISO-8601>", "stopping": false, "host": "<container>" },
  "rule_engine_gate": { "...": "..." },
  "rule_engine_ruleset": { "...": "..." },
  "heavy_reports": { "...": "..." },
  "night_summary": { "...": "..." },
  "timestamp": "<ISO-8601>"
}
```

A database failure returns `503` with `ok: false` and `db: false`.

### Sign in

```http
POST /api/account/login
Content-Type: application/json

{ "username": "<username>", "password": "<password>" }
```

The answer sets the `s5_session` cookie. Send it back on every later request.

## Socket.IO

The server accepts connections and registers no inbound event handlers. It broadcasts to every client:

| Server event | Source | LightVision listens |
|---|---|---|
| `heartbeat` | Legacy Kafka, MQTT FTD heartbeat, canonical Kafka (lanterns with a `devices` row) | Yes |
| `lantern:kafka-heartbeat` | Canonical Kafka consumer, once a reading is stored | Yes |
| `streetlight:classification-update` | Rule engine, when a lantern's classification changes; also the simulator and the 18:00 day-burner reset | Yes |
| `lantern-state:cycle-update` | Lantern state scheduler (lit cycle start/end) | Yes |
| `selmos:status-update` | SELMOS sync | Yes |
| `findme`, `kwh_report` | Legacy Kafka | No |
| `location_registry` | Legacy Kafka and MQTT location registration | No |
| `ftd_registration_response`, `ftd_delete_response` | MQTT FTD responses | No |
| `ftd_join_request_update` | MQTT join request handling | No |
| `otbr_status_update`, `otbr_heartbeat_update`, `otbr_self_heartbeat_update` | Gateway status and heartbeats | No |
| `snode_heartbeat_update`, `unknown_snode_heartbeat`, `unknown_snode_tilt_alarm` | MQTT FTD heartbeat and tilt handling | No |
| `snode_kwh_report_update`, `otbr_kwh_report_update` | MQTT energy reports | No |
| `commission_status_update` | MQTT commissioning status | No |
| `ota_rollout_update` | MQTT OTA status | No |

The events marked "No" were used by the retired V1 website.

LightVision also registers listeners for `lantern:status-update`, `lantern:batch-update`, `analytics:update` and `command:executed`, which the server never sends. Its `src/services/realtime.js` has helpers that would send `lanterns:subscribe-real-time`, `lanterns:unsubscribe-real-time`, `dashboard:load` and `command:execute`; the server has no handler for them, and nothing calls those helpers. All eight are **Client-only expectations**.

## MQTT

`src/services/mqttHandler.js` subscribes and routes; each message type has its own file in `src/services/mqtt/`. Topic placeholders use `<otbr-id>` and `<eui64>`.

### Subscribed topics

| Topic | Purpose | Status |
|---|---|---|
| `mainserver/node_otbr/+/heartbeat/+` | Node-OTBR own heartbeat | **Active**, preferred |
| `mainserver/node_ftd/+/snode/heartbeat/+` | FTD heartbeat relayed by its gateway | **Active**, preferred |
| `mainserver/otbr/+/snode/heartbeat/+` | Older topic, gateway or FTD heartbeat | **Legacy** |
| `mainserver/otbr_status/+` | Gateway status; also OTA status messages | **Active** |
| `mainserver/otbr_heartbeat/+` | Older gateway heartbeat | **Legacy** |
| `mainserver/node_ftd/+/snode/kwh_report/+` | FTD energy report | **Active**, preferred |
| `mainserver/otbr/+/snode/kwh_report/+` | FTD energy report | **Legacy** |
| `mainserver/node_otbr/+/kwh_report/+` | Node-OTBR energy report | **Active** |
| `mainserver/node_ftd/+/snode/tilt_alarm/+` | FTD tilt alarm | **Active**, preferred |
| `mainserver/otbr/+/snode/tilt_alarm/+`, `mainserver/tilt_alarm/+/+` | FTD tilt alarm | **Legacy** |
| `mainserver/otbr/+/snode/location_register/+` | Location registration | **Active** |
| `mainserver/node_otbr/+/ftd_join_request` | FTD join request needing a server decision | **Active** |
| `mainserver/ftd_response/+` | FTD registration result | **Legacy** |
| `mainserver/ftd_delete_response/+` | FTD deletion result | **Legacy** |
| `mainserver/commission_status/#` | Commissioning result: updates the device and `commission_logs` | **Legacy** (no HTTP way to start commissioning) |
| `streetlight/+/heartbeat` | Subscribed, then ignored | **Legacy** |

An OTA status message (`event: "ota_update_status"` on `mainserver/otbr_status/+`) still updates `ota_attempts` and `ota_jobs` through `otaRolloutService.handleOtaStatusMessage`. When a Node-OTBR attempt succeeds, it publishes the job's next attempt. No new job can be started over HTTP.

`src/services/streetlightV2MqttObserver.js` also reads every heartbeat message and feeds it to the rule engine.

### Published topics

| Topic | Sent by |
|---|---|
| `otbr/<otbr-id>/register_ftd` | `POST /api/devices` |
| `otbr/<otbr-id>/delete_ftd` | `DELETE /api/devices/:id` |
| `otbr/<otbr-id>/poll_ftd` | Device poll routes |
| `otbr/<otbr-id>/poll_heartbeat` | The 15-minute poll and `POST /api/otbr/:id/poll-heartbeat` |
| `otbr/<otbr-id>/poll_ftd_all` | The 15-minute poll and the poll-all routes |
| `otbr/<otbr-id>/set_time_profile` | Time-profile routes, jobs and schedules |
| `otbr/<otbr-id>/set_active_profile` | Active-profile routes, jobs and schedules |
| `otbr/<otbr-id>/ota_update` | Only the next attempt of an existing OTA job (see above) |
| `otbr/<otbr-id>/ftd_join_response` | Join request handler |
| `otbr/<otbr-id>/location_register_ack` | Location registration handler |

Publishing uses QoS 1, except `set_active_profile`, which goes through `publishToOtbr` with QoS 0. `publishOtbrCommission` (topic `otbr/<otbr-id>/commission`) is still exported from `services/mqtt/publish.js`, but nothing calls it. `DEV_DISABLE_MQTT_PUBLISH=true` skips publishing.

The broker address comes from `MQTT_BROKER` (`host:port` or `mqtt://host:port`). The client sends no username or password (`src/config/mqtt.js`).

## Kafka

The API runs three consumers.

| Consumer | Broker | Topic(s) | Group | Processing |
|---|---|---|---|---|
| `src/services/canonicalHeartbeatConsumer.js` | `KAFKA_INGESTION_BROKER` (owned by the separate light-vision-iot-ingestion stack; read only) | `s5.telemetry.heartbeat.v1` (`KAFKA_CANONICAL_HEARTBEAT_TOPIC`) | `KAFKA_CANONICAL_GROUP_ID` | The live gateway readings: rule engine, power loss, `heartbeats`/`latest_heartbeats` for known devices, socket events. See [CANONICAL_HEARTBEAT_FLOW.md](../s5-api/CANONICAL_HEARTBEAT_FLOW.md). |
| `src/services/kafka_handler.js` | `KAFKA_BROKER` (the S5 broker in the compose file) | `heartbeat`, `kwh_report`, `findme`, `location_register` | `KAFKA_GROUP_ID` (default `main-server-group`) | Older format. Store and emit `heartbeat`, `kwh_report`, `findme`, `location_registry`. |
| `src/services/streetlightV2KafkaObserver.js` | `KAFKA_BROKER` | `heartbeat` | `SL_V2_KAFKA_GROUP_ID` (default `streetlight-rule-engine-v2`) | Feeds the older `heartbeat` topic to the rule engine. |

`kafka_handler.js` creates its four topics at start unless `DEV_READONLY_MODE=true` or `DEV_DISABLE_KAFKA_PRODUCER=true`. The S5 broker in compose is one node with replication factor 1.

Only the copy of the API holding the lead runs these consumers (see [Deployment and operations](deployment-operations.md#zero-downtime-deploys)).

## SELMOS boundary

SELMOS is an external REST service. The API calls it with `SELMOS_BASE_URL`, `SELMOS_USERNAME` and `SELMOS_PASSWORD`. It stores the latest status (`selmos_node_statuses`) and history (`selmos_heartbeats`), runs a status sync (`SELMOS_SYNC_CRON`) and a raw-telemetry sweep (`SELMOS_RAW_SWEEP_CRON`), and merges stored SELMOS points into the overview when `SELMOS_MERGE_ENABLED` is on.

`SELMOS_INGEST_ENABLED=false` stops every outbound SELMOS request: the scheduled jobs do not start, and the routes that would call SELMOS answer `503` with code `selmos_ingest_disabled` (or fall back to stored data where the route has a fallback). The server's compose override sets it to `false`, so SELMOS data stops on 2026-10-01 and SELMOS lanterns change only through the heartbeat simulator. The upstream response format is external and **Unverified** here.
