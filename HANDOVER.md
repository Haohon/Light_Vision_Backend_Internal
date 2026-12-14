# Handover: S5 API and server setup

The project ended in December 2026. This repository is handed over as a
reference. It is complete and working, but nobody is developing it any more.

It holds two things:

- **The API** (`app/s5-api`): the backend of the LightVision street-lighting
  dashboard. The website is a separate repository (my-react-project) with its
  own HANDOVER.md.
- **The server setup** around it: the compose files, the zero-downtime
  deploy script (`bin/`), the API's front door (`door/`) and the MQTT broker
  config (`mosquitto/`).

For depth, read the technical handbook in [app/docs/](app/docs/README.md),
[STREETLIGHT_RULE_ENGINE_V2.md](app/s5-api/STREETLIGHT_RULE_ENGINE_V2.md) (how
a lantern is judged) and
[CANONICAL_HEARTBEAT_FLOW.md](app/s5-api/CANONICAL_HEARTBEAT_FLOW.md) (how
readings arrive).

## What the API does

About 40,000 street lanterns in Kuala Lumpur report readings (volts, amps,
watts, lamp state) through their gateways. The API:

1. **Receives readings.** Live readings ("heartbeats") arrive from the
   ingestion Kafka (topic `s5.telemetry.heartbeat.v1`), which is run by a
   separate ingestion stack. The vendor SELMOS feed is switched off
   (`SELMOS_INGEST_ENABLED=false`); SELMOS data stops on 2026-10-01.
2. **Judges each lantern.** The rule engine turns readings into faults and
   warnings (rule ids R01-R22). Its entry point is
   `src/services/streetlightRuleEngine.js`. The rules and thresholds are in
   `streetlightRuleEngineWorkbook.js` (the lamp band in `engineLampBand.js`);
   `streetlightRuleEngineV2.js` cleans up incoming readings and finds area
   blackouts. `lanternStateService.js` keeps each lantern's ON / OFF /
   UNKNOWN state.
3. **Sends commands.** Polls and timetable (time-profile) pushes go to the
   gateways over MQTT (`src/services/mqttHandler.js`, one file per message
   type in `src/services/mqtt/`).
4. **Judges each night.** A "night" runs 19:00-07:00 Malaysia time (UTC+8)
   and is named by its morning date. At 07:05 and 09:20
   `nightOperationDailyService.js` stores one result per lantern in
   `night_operation_lantern_daily`, and a replay then rewrites each lantern's
   worst state. To run a night again:
   `POST /api/analytics/night-operation-daily/generate` (admin sign-in).
5. **Serves the website.** REST under `/api` (routes in `src/server.js` and
   `src/routes/`, most map and statistics data in
   `src/controllers/analytics/`) and live updates over Socket.IO.

Stack: Node 18, Express, Socket.IO, Sequelize on PostgreSQL 16 (database
`s5db`), kafkajs, mqtt.js, node-cron. Migrations are in
`app/s5-api/migrations/`; some tables are created at start-up
(`src/config/startupDdl.js`).

Only one API copy does the background work. Each copy tries to take a
Postgres advisory lock; the one holding it is the "lead"
(`src/runtime/leadership.js`). That is what lets a new copy start beside the
old one during a deploy.

## How it ran at handover

Requests: nginx (port 5174) → `127.0.0.1:8181` (relay container
`s5-5174-to-test-relay`) → the front door `s5_test-s5-api-door-1`
(`127.0.0.1:8182`; `door/door.mjs` holds connections for up to 30 s while
no copy is accepting) → the API copy that holds the lead.

| Container | Role |
|---|---|
| `s5_test-s5-api-6` | The live API (image `s5_staging-s5-api:patched-20261210`). The number goes up at each deploy |
| `s5_test-s5-api-door-1` | The front door |
| `s5_test-postgres-1` | The live database, `s5db` (`127.0.0.1:5435`) |
| `s5_test-kafka-1` | The API's own Kafka (`127.0.0.1:19093`) |
| `lightvision-kafka-relay-s5` | Relay to the ingestion Kafka |
| `s5-mqtt-relay-133` | Relay to the MQTT broker on 192.168.18.133:1884. The live API reaches the broker through it (its `MQTT_BROKER` is `host.docker.internal`), so keep it running |
| `s5-5174-to-test-relay` | `127.0.0.1:8181` → the front door |
| `s5-v1-redirect` | Ports 4100/4101: redirects the retired V1 site to `/v2/` |
| `s5_staging-postgres-1` | A copy of the previous server's database (`127.0.0.1:5434`). Not live |
| `s5-web-v2` | The website (from the other repository) |

The live compose project is `s5_test`, made from five files. Later files
override earlier ones:

1. `app/docker-compose.yml` (the deploy script reaches it as `/opt/s5/source/s5_main_server/docker-compose.yml`, a link to `app/`)
2. `docker-compose.staging.yml`
3. `docker-compose.test.yml` (the live project's own ports and settings)
4. `overrides/docker-compose.api-image.yml`
5. `overrides/docker-compose.production-ingestion.yml`

Deploys started API copies by hand from the running copy's settings, so the
running container can differ from what the compose files say. When in doubt,
check `docker inspect` on the live container.

The previous server, 192.168.18.253, read the same Kafka topic with consumer
group `s5-api-canonical-heartbeat-v1`; this server uses
`s5-api-canonical-heartbeat-v2-john`. Two servers must never share a group,
or each sees only part of the readings.

## Deploying the API without downtime

Never `docker restart`, `docker compose up` or recreate the API: the site
and the night passes depend on it. Instead:

1. Build a new image (in practice: `FROM` the live image, adding only the
   changed files).
2. Start a second copy beside the live one. It warms its caches and waits as
   a stand-in (`[lead] warm; waiting` in its log, about 3 minutes).
3. `docker stop -t 90 <old copy>`. The old copy finishes its work and lets
   go of the lead, and the stand-in takes over within seconds. The front
   door holds requests in between.
4. Check health through the door (`curl http://127.0.0.1:8182/api/health`)
   and keep the old copy, stopped, for rollback.

`bin/s5-api-deploy.sh` does this, with safety checks. Run it through
`overrides/deploy-s5-test.sh`, which points it at the live `s5_test`
project. The script's own defaults name the older `s5_staging` project.

Deploy only outside these windows: 06:45-07:15 (switch-off), 18:30-19:30
(switch-on), 07:05-08:15 and 09:20-11:45 (the morning night passes and their
replay). Also wait until no night pass or backup is running and the live copy
has been up for an hour.

## Checking a change

Run the tests in a throwaway container from the live image, never inside the
running API. For example:

```
docker run --rm --network none -w /app -e NODE_ENV=test \
  -v /opt/s5/staging/app/s5-api/src:/app/src:ro \
  -v /opt/s5/staging/app/s5-api/test:/app/test:ro \
  s5_staging-s5-api:patched-20261210 sh -c 'node --test test/*.test.js'
```

About 714 tests; those needing a database are skipped unless `S5_DB_TESTS`
is set. The image also has ESLint and Prettier (`npx eslint src test`,
`npx prettier --check "src/**/*.js"`). GitHub Actions
(`.github/workflows/api.yml`) runs lint and the tests on every push.

## What the handover tidy changed

| Commit | What |
|---|---|
| 699ddc1 | The code as it ran live (the starting point). The live image also still carries some commented-out code that the repo had already deleted |
| 2ddab16 | Stage 1: removed files nothing used (one-off scripts, old configs); three useful scripts moved to `app/s5-api/scripts/` |
| af3b2b5 | Stage 2: removed API routes with no traffic, and unused code (below) |
| 88c6cf6 | Stage 3: comments describe the code as it is now. Dates of changes, names and "used to" history were taken out; the reasons and the field evidence behind rules were kept |

Routes removed in stage 2, with their controllers and helpers:
commissioning (`/api/commissioning` and `/api/commission`), OTA (`/api/ota`),
tickets, lamp control, groups, profiles, reports, basemap, and the
`/api/otbrs` alias (`/api/otbr` remains). Apart from two requests to
`/api/otbrs`, none had any requests in December 2026, and the website calls
none of them. **Their database tables still
exist.** Commissioning was how R5 / Raspberry Pi OTBR gateways were set up;
if a gateway ever needs commissioning again, its code is at 699ddc1.

## Known issues and loose ends

- **Deploying the tidied code re-judges faults once.** Every rule decision
  carries `RULESET_VERSION`, a fingerprint of the engine's source files
  (`src/services/streetlightRuleEngine.js`). It hashes the whole files,
  comments included, so the comment tidy changed it. The first time code
  after 699ddc1 runs live, `rulesetReconciliationService.js` rebuilds every
  stored rule state that holds a fault, from the last 48 hours of readings.
  Expect a busy disk for a while, and new entries in the fault history.
- **Database backups.** We found no automated backup of `s5db` (about 79 GB)
  on this server. Set one up before relying on it.
- **Missed cron runs.** node-cron sometimes skips a scheduled run when the
  process is busy; the 09:20 night pass was missed once (10 Dec 2026). The
  07:05 pass covers the same night, and a night can be re-run by hand (above).
- **R08 held off by the controller** is a lantern fault in
  `historicalV2StatusForRow` (`src/controllers/analytics/historical.js`), but
  the controller-faults block in `nightOperation.js` and
  `historicalLanternSnapshotController.js` still count it as a node fault. The
  views can disagree.
- **`sendCommand`** in `src/controllers/deviceController.js` answers OK
  without publishing anything (marked TODO).
- **Current alias.** In `src/services/mqtt/heartbeatPayload.js` the alias
  `irms_x100` holds the x1000 value. It only matters if `irms` is missing,
  which the payload always sets.
- **Overview cache.** In `overviewSnapshot.js` the "unscoped" cache time is
  not actually longer than the normal one with the default settings.
- **`invalidateHistoricalStore`** (`historicalNightStore.js`) has no caller
  now. It was kept on purpose: anything that rewrites past readings or faults
  must call it, so that Historical does not carry an old result across.
- **Lock files.** `package-lock.json` is not committed (`app/.gitignore`), so
  a fresh install can pick newer library versions than the live image has.
- **Node 18.** The live image runs Node 18. A Node 24 image was built and
  passed the tests (`s5_staging-s5-api:node24-20261210`) but was never
  switched to. Before switching, the logs folder must be writable by the
  image's non-root user.
- **Open sign-up.** `POST /api/account/register` lets anyone create an
  account; it is active at once, with the viewer role.
- **Leftover commissioning publisher.** `publishOtbrCommission`
  (`src/services/mqtt/publish.js`) belonged to the removed commissioning
  feature and nothing calls it. It has a default joiner passphrase written in
  the code.
- **Smaller ones:** `app/gateway-health.sh` queries `s5_staging-postgres-1`
  (the old copy), not the live database; `config/config.cjs` (sequelize-cli)
  reads `DB_PASSWORD`, but the compose files set `DB_PASS`; `/qr` links still
  redirect to a route of the retired V1 site; `src/middleware/writeGuard.js`
  still lists patterns for the removed routes. `app/docs/gap-register.md`
  keeps the full list.
- **Test names.** 13 test names (strings, not comments) still contain dates or
  "user" notes. They were left as they are, to avoid changing test code.

## Secrets

`.env` files are not in git. `.env.example` and `app/.env.example` list the
variables (database password, JWT secret, broker addresses and so on).
`.replication-password` is ignored as well. Nothing secret is written in the
code or the compose files.

## Not part of this repository

The ingestion stack (the `lightvision-*` containers and the Kafka and MQTT
brokers on 192.168.18.133) belongs to another team. This API only reads
from it and sends commands through it.
