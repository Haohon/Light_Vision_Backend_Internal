# Developer Guide

**Status:** describes the code as it is at handover.

## Prerequisites

- Node.js 18 (the image and CI use 18)
- npm
- Docker Engine with the Compose plugin
- A reachable PostgreSQL 16
- An MQTT broker, for gateway commands
- Kafka: the S5 broker in the compose file for the older topics, and the ingestion broker for live readings
- The separate LightVision repository (my-react-project) for website work

## Repository layout

```text
(repository root)
├── README.md, HANDOVER.md      Start here; HANDOVER.md has the live setup
├── app/
│   ├── README.md
│   ├── docker-compose.yml      Base compose file for the API stack
│   ├── docs/                   This handbook
│   ├── gateway-health.sh       Gateway MQTT session, data flow and database check
│   └── s5-api/
│       ├── src/
│       │   ├── server.js       Start-up, middleware, route mounts, scheduled jobs
│       │   ├── config/         Database, Kafka, MQTT, logger, roles, JSON config
│       │   ├── routes/         Express routers
│       │   ├── controllers/    Request handlers (analytics/ holds the big ones)
│       │   ├── services/       Rule engine, messaging, SELMOS, night results, tickets
│       │   ├── middleware/     Write guard, account checks, error handler
│       │   ├── runtime/        Lead / stand-in / ordered stop
│       │   ├── models/         Sequelize models
│       │   └── utils/
│       ├── migrations/         Sequelize CLI migrations
│       ├── config/config.cjs   Sequelize CLI database settings
│       ├── scripts/            Three maintenance scripts (see below)
│       ├── test/               node:test suite
│       ├── Dockerfile
│       └── package.json
├── bin/s5-api-deploy.sh        Zero-downtime deploy
├── door/door.mjs               Front door relay
├── docker-compose.staging.yml  Server override on top of app/docker-compose.yml
├── overrides/                  Further overrides of the live project, and deploy-s5-test.sh
└── mosquitto/mosquitto.conf    Broker config
```

On the server, `/opt/s5/source/s5_main_server` is a link to `app/`. The website is in its own repository, `/opt/s5/my-react-project` on the server.

## Install and run

```bash
cd app/s5-api
npm install
npm run dev      # nodemon src/server.js
# or
npm start        # node src/server.js
```

The API reads `.env` from its working directory (`dotenv`). There is no `.env.example` for the API itself; use the tables below. `app/.env.example` is out of date: it lists Redis, pgAdmin and JWT settings the code does not read. The repository root `.env.example` lists the compose-level values (`POSTGRES_PASSWORD`, `MAPBOX_ACCESS_TOKEN`). Never commit a real `.env`.

A local run starts every consumer and scheduled job against whatever brokers and database it can reach. To keep it quiet, set `DEV_DISABLE_SCHEDULE_JOBS=true` and `DEV_DISABLE_MQTT_PUBLISH=true`, and point the brokers at local instances.

## API environment

Variable names only; values are kept out of git.

### Core

| Variable | Purpose |
|---|---|
| `DB_NAME`, `DB_USER`, `DB_PASS`, `DB_HOST`, `DB_PORT` | PostgreSQL connection (port defaults to `5432`) |
| `DB_POOL_MAX`, `DB_POOL_MIN`, `DB_POOL_ACQUIRE_MS`, `DB_POOL_IDLE_MS`, `DB_WEB_POOL_MAX`, `WEB_READ_STATEMENT_TIMEOUT_MS` | Database pool tuning; GET requests use the smaller web pool |
| `PORT` | Listen port; source default `5184`, compose sets `8081` |
| `NODE_ENV` | `development` adds stack traces to error responses; tests run with `test` |
| `LOG_DIR`, `LOG_LEVEL` | Log folder and Pino level |

### Sign-in

| Variable | Purpose |
|---|---|
| `ACCOUNT_JWT_SECRET` | Signs session tokens; at least 32 characters, or sign-in answers `503` |
| `ACCOUNT_ADMIN_USERNAME`, `ACCOUNT_ADMIN_PASSWORD`, `ACCOUNT_ADMIN_EMAIL`, `ACCOUNT_ADMIN_NAME` | The administrator account created at start if missing |
| `S5_SERVICE_TOKEN` | Lets a machine caller write without a session (`x-s5-service-token` header) |

### Messaging and the live readings

| Variable | Purpose |
|---|---|
| `MQTT_BROKER` | `host:port` or `mqtt://host:port`; default `localhost:1883`. No MQTT credentials are read |
| `MQTT_LOG_RAW_PAYLOAD`, `MQTT_LOG_PAYLOAD_MAX_LEN` | How much of each incoming message is logged |
| `KAFKA_BROKER`, `KAFKA_GROUP_ID` | S5 broker and group for the older topics |
| `SL_V2_KAFKA_GROUP_ID` | Group of the rule-engine reader of the older `heartbeat` topic |
| `KAFKA_INGESTION_BROKER`, `KAFKA_INGESTION_CLIENT_ID` | Ingestion broker (live readings) |
| `KAFKA_CANONICAL_HEARTBEAT_TOPIC`, `KAFKA_CANONICAL_GROUP_ID`, `KAFKA_CANONICAL_CONCURRENCY` | Canonical topic, group and partitions handled at once |
| `CANONICAL_REQUIRE_DEVICE` | `true` drops readings from nodes with no `devices` row |
| `CANONICAL_OWNED_NODES_ENABLED`, `CANONICAL_NODE_AUTO_ADOPT`, `CANONICAL_NODE_ADOPT_INTERVAL_MS` | Which nodes take their readings from Kafka instead of SELMOS |

Never let two servers share a `KAFKA_CANONICAL_GROUP_ID`: each would see only part of the readings.

### Background work and safety switches

| Variable | Effect |
|---|---|
| `DEV_DISABLE_SCHEDULE_JOBS=true` | No scheduled jobs (polls, timetables, night results, SELMOS, tickets, warm-ups) |
| `DEV_DISABLE_MQTT_PUBLISH=true` | Skip MQTT publishing |
| `DEV_DISABLE_KAFKA_PRODUCER=true`, `DEV_READONLY_MODE=true` | Skip Kafka topic creation |
| `FTD_TIME_PROFILE_PUSH_ENABLED` | Allow sending timetables to FTDs |
| `OTBR_OFFLINE_TIMEOUT_MS` | How long a gateway counts as online after its last message (default 1 hour) |
| `NIGHT_DAILY_CONSOLIDATION_CRON` | Time of the second night pass (default `20 9 * * *`) |
| `MAINTENANCE_AUTO_TICKETS`, `MAINTENANCE_SYNC_INTERVAL_MS`, `MAINTENANCE_MAX_CREATES_PER_RUN` | Automatic maintenance tickets |

### SELMOS, rule engine and analytics

- SELMOS: `SELMOS_BASE_URL`, `SELMOS_USERNAME`, `SELMOS_PASSWORD`, `SELMOS_INGEST_ENABLED`, `SELMOS_SYNC_ENABLED`, `SELMOS_SYNC_CRON`, `SELMOS_MERGE_ENABLED`, `SELMOS_RAW_SWEEP_ENABLED`, `SELMOS_RAW_SWEEP_CRON`, and tuning variables starting with `SELMOS_`.
- Rule engine: variables starting with `SL_V2_`, plus `POWER_LOSS_*` and `BLACKOUT_*` set in the base compose file. See [STREETLIGHT_RULE_ENGINE_V2.md](../s5-api/STREETLIGHT_RULE_ENGINE_V2.md).
- Analytics tuning: variables starting with `ANALYTICS_`, and `HEAVY_ANALYTICS_CONCURRENCY`.
- QR links: `QR_BASE_URL`, `PUBLIC_BASE_URL`, `BACKEND_URL`, `FRONTEND_URL`.

The staging override still sets `OTA_ALLOW_INSECURE_HTTP_DEV`; no code reads it now.

### Website environment (other repository)

LightVision reads `VITE_API_BASE` (default `/api`), `VITE_SOCKET_URL`, `VITE_API_PROXY_TARGET`, `VITE_DEV_SERVER_HOST`, `VITE_DEV_SERVER_PORT` (default `4200`), `VITE_DEV_SERVER_HMR_CLIENT_PORT`, `VITE_DISABLE_HMR` and `VITE_MAPBOX_TOKEN`. On the server its proxy target is the front door. See that repository's README.

## Compose

See [Deployment and operations](deployment-operations.md). Starting, rebuilding or migrating the server's stack changes shared state; never recreate the live API.

## Database changes

- Models: `app/s5-api/src/models`. Migrations: `app/s5-api/migrations`. Sequelize CLI settings: `.sequelizerc` and `config/config.cjs`.
- `sequelize-cli` is not in `package.json`, and `config/config.cjs` reads `DB_PASSWORD`, while the API reads `DB_PASS`. Set both when running migrations.
- At every start the API also runs `sequelize.sync({})` and a list of `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` steps in `server.js` (`startupDdl`). Some columns and indexes exist only through those steps, not through a migration.

For a schema change:

1. Add a migration; do not rely on `sync()`.
2. Update the model to match.
3. Make the migration safe on the existing schema.
4. Run it on a non-production database first.
5. Add or update tests.

There is no rollback procedure for migrations. Confirm a backup before changing the live schema.

## Scripts

Run from `app/s5-api` with the database environment set:

| Command | What it does |
|---|---|
| `npm run night:v2:backfill -- --date YYYY-MM-DD` (or `--from ... --to ...`) | Rebuild night results for up to 90 nights. Preview by default; `--apply` writes |
| `npm run streetlight:v2:reconcile-day-burners` | Check active day-burner (R04) states. Dry run by default; `--apply`, `--identity A,B`, `--limit N` |
| `npm run streetlight:v2:reconcile-lanterns` | Check active lantern-fault (R08/R09) states. Same options |

## Tests

```bash
cd app/s5-api
npm test            # NODE_ENV=test node --test test/*.test.js
npm run lint        # eslint, no warnings allowed
npm run format:check
```

About 700 tests in 83 files: rule engine and workbook cases, night results, overview and historical logic, Kafka and MQTT parsing, sign-in, tickets, field reports, the simulator, and source checks (for example `no-commented-out-code.test.js`). Tests that write to a database are skipped unless `S5_DB_TESTS=1`. GitHub Actions (`.github/workflows/api.yml`) runs lint, format check and tests on every push.

On the server, run tests in a throwaway container from the live image, never inside the running API. HANDOVER.md has the command.

## Debugging

- Health: `curl http://127.0.0.1:<door-port>/api/health`. `ok: true`, `db: true` and `lead.role: "lead"` mean healthy.
- Logs: JSON lines in `combined-YYYY-MM-DD.log` and per-level files. Search by the bracketed markers (`[lead]`, `[canonical-heartbeat]`, `[MQTT]`, `[night-daily]`) rather than copying payloads.
- If the website gets HTML instead of JSON, check the nginx/Vite proxy for `/api`.
- If REST works but live updates do not, check `/socket.io` proxying and the event list in [Interfaces](interfaces.md#socketio).

## Guardrails

- Mount new routes in `server.js`; a router file alone is not reachable. New write routes are covered by the write guard automatically; add a permission pattern in `middleware/writeGuard.js` if they reach the field.
- Background work that must not run twice goes after the lead check in `server.js`, or checks `holdsLead()`.
- Keep `lantern_id`, `eui64`, `node_id`, `identity_key` and `otbr_id` distinct.
- Do not log secrets or put real telemetry or identifiers in tests or docs.
- Update this handbook in the same change as an interface, deployment or schema change.
