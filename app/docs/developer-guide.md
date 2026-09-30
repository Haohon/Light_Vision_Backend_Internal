# Developer Guide

**Baseline:** deployed staging working tree, verified 2026-07-23

## Prerequisites

- Node.js 18 or a compatible current Node.js release
- npm
- Docker Engine with the Compose plugin for the container workflow
- A reachable PostgreSQL instance
- A reachable MQTT broker for field messaging
- A reachable Kafka broker when compatibility ingestion is required
- Access to the separate V2 repository for primary frontend work

## Repository layout

```text
s5_main_server/
├── s5-api/                 Express API, services, Sequelize models, migrations
├── s5-web/                 Legacy V1 static browser client and server
├── migrations/             A small set of top-level compatibility migrations
├── docs/                   Canonical technical handbook
├── docker-compose.yml      Base service definition
└── package.json            Root convenience scripts

my-react-project/           Separate React/Vite V2 repository
└── src/
    ├── api/                HTTP and Socket.IO adapters
    ├── components/         Screens and reusable UI
    ├── features/           Domain-specific frontend logic
    ├── query/              TanStack Query configuration and keys
    ├── services/           Notifications and realtime coordination
    └── store/              Zustand state
```

In the inspected staging host, the main repository is `/opt/s5/source/s5_main_server`, linked from `/opt/s5/staging/app`; V2 is `/opt/s5/my-react-project`.

## Install dependencies

```bash
# Main repository root
npm install

# API
cd s5-api
npm install

# V1, only for legacy work
cd ../s5-web
npm install

# V2, from its separate repository
cd /path/to/my-react-project
npm install
cp .env.example .env.local
```

Do not overwrite an existing environment file. The API repository contains a local `.env` in the inspected deployment, but no safe API `.env.example`; create one locally from the variable table below and obtain secret values through the team's approved channel.

## API environment

### Core variables

| Variable | Required | Purpose |
|---|---:|---|
| `DB_NAME`, `DB_USER`, `DB_PASS`, `DB_HOST` | Yes | PostgreSQL connection used by Sequelize |
| `DB_PORT` | No | PostgreSQL port; defaults to `5432` |
| `PORT` | No | API/Socket.IO listen port; source default is `5184`, Compose sets `8081` |
| `MQTT_BROKER` | For field traffic | Broker as `host:port` or `mqtt://host:port`; defaults to `localhost:1883` |
| `KAFKA_BROKER` | For Kafka ingestion | KafkaJS bootstrap broker |
| `KAFKA_GROUP_ID` | No | Consumer group; defaults to `main-server-group` |
| `NODE_ENV` | No | Controls development stack traces in error responses |
| `LOG_DIR`, `LOG_LEVEL` | No | Daily JSON log directory and Pino level |

### Safety and background work

| Variable | Effect |
|---|---|
| `DEV_READONLY_MODE=true` | Enables the source-defined read-only development behavior |
| `DEV_DISABLE_MQTT_PUBLISH=true` | Blocks MQTT publication paths that honor the flag |
| `DEV_DISABLE_KAFKA_PRODUCER=true` | Skips Kafka producer/topic setup |
| `DEV_DISABLE_SCHEDULE_JOBS=true` | Disables heartbeat, profile, night-daily, and SELMOS scheduled startup |
| `FTD_TIME_PROFILE_PUSH_ENABLED` | Controls FTD time-profile delivery |
| `OTA_ALLOW_INSECURE_HTTP_DEV` | Allows HTTP firmware URLs; staging currently enables it, production should not |
| `OTBR_OFFLINE_TIMEOUT_MS` | Controls the derived OTBR online/offline freshness window |

### SELMOS and optional features

SELMOS uses `SELMOS_BASE_URL`, `SELMOS_USERNAME`, `SELMOS_PASSWORD`, `SELMOS_SYNC_ENABLED`, `SELMOS_SYNC_CRON`, `SELMOS_MERGE_ENABLED`, and tuning variables prefixed with `SELMOS_`. Simulation road lookup uses `SIMULATION_OVERPASS_URL`, `SIMULATION_OVERPASS_TIMEOUT_MS`, and `SIMULATION_ROAD_CACHE_TTL_MS`. Keep all credentials out of Git.

### V2 environment

| Variable | Purpose |
|---|---|
| `VITE_API_BASE` | Browser API base; `/api` is the default |
| `VITE_SOCKET_URL` | Socket.IO server; defaults to the browser origin |
| `VITE_API_PROXY_TARGET` | Vite proxy target for `/api` and `/socket.io` |
| `VITE_DEV_SERVER_HOST` | Vite bind address; defaults to `0.0.0.0` |
| `VITE_DEV_SERVER_PORT` | Vite port; defaults to `4200` |
| `VITE_DEV_SERVER_HMR_CLIENT_PORT` | HMR client port when it differs from the server port |
| `VITE_DISABLE_HMR` | Disables HMR when set to `true` |

## Run directly

Start the API and the desired client in separate terminals after PostgreSQL and the selected messaging dependencies are reachable:

```bash
# From the main repository
npm run dev:api

# Optional legacy client
npm run dev:web

# From the V2 repository
npm run dev
```

`npm run dev:api` invokes Nodemon in `s5-api`. `npm run dev:web` starts the V1 Express static server. V2 runs Vite with base path `/v2/`.

The base Compose file is not currently a complete host-accessible V2 development environment: it contains V1 rather than V2 and does not publish the API/V1 ports without an override. Do not present `docker-compose.v2.yml` as supported; it references services and files that do not match the current repositories.

## Staging Compose workflow

From `/opt/s5/staging`, the deployed composition is based on the main repository file plus the staging override:

```bash
docker compose \
  -f app/docker-compose.yml \
  -f docker-compose.staging.yml \
  config --quiet

docker compose \
  -f app/docker-compose.yml \
  -f docker-compose.staging.yml \
  ps
```

Starting, stopping, rebuilding, or migrating staging changes external state; follow the deployment process in [Deployment and operations](deployment-operations.md).

## Database changes

- Sequelize models live in `s5-api/src/models`.
- Sequelize CLI configuration is in `s5-api/.sequelizerc` and `s5-api/config/config.cjs`.
- Most dated migrations live in `s5-api/migrations`; two compatibility migrations are duplicated at repository root.
- The application also calls `sequelize.sync({})` at startup.

For a schema change:

1. Add a migration; do not rely on model synchronization as the deployment mechanism.
2. Update the model to represent the migrated schema.
3. Make the migration safe for the supported existing schema state.
4. Run the migration against a non-production database.
5. Add or update tests for affected classification or service behavior.

No rollback or production migration procedure is present in the inspected repository. Confirm backups and recovery before applying schema changes.

## Tests and builds

```bash
# API tests
cd s5-api
npm test

# V2
cd /path/to/my-react-project
npm run lint
npm run build
```

The API `test` script runs `test/*.test.js`; the current suite covers lantern fault/blackout classification but is not an integration or route-contract suite. Several root-level `test_*.js` utilities are ad hoc scripts and are not executed by `npm test`.

For the documented baseline, the V2 production build succeeds. V2 lint does not pass: it reports existing unused-variable, undefined-global, prop-validation, and React Hook dependency findings. Treat lint as a required diagnostic, not a currently green gate; see GAP-17 in the [technical gap register](gap-register.md).

## Debugging

### API health

```bash
curl http://localhost:8181/api/health
```

A healthy response has `ok: true` and `db: true`. A `503` means the listener is running but database authentication failed after startup; initial authentication failure may instead terminate the process because `connectDB()` exits.

### API logs

Logs are JSON lines written to `combined-YYYY-MM-DD.log` and per-level files. The staging override mounts them under `/opt/s5/staging/logs/s5-api`. Search by subsystem marker rather than copying payloads:

```bash
rg '\[MQTT\]|\[Kafka\]|\[SCHEDULE\]|\[selmos-sync\]' /opt/s5/staging/logs/s5-api/info-YYYY-MM-DD.log
```

### Browser integration

- If V2 receives HTML instead of JSON, verify `VITE_API_BASE` and the Nginx/Vite proxy. The V2 client reports this as an unavailable API route.
- If REST works but realtime does not, verify `/socket.io` proxying and `VITE_SOCKET_URL`.
- Do not assume every event in `src/services/realtime.js` exists on the backend; see [Socket.IO interfaces](interfaces.md#socketio).
- For a `404` from `/api/simulations`, see the unmounted-router gap rather than changing the client fallback.

## Contribution guardrails

- Preserve compatibility aliases unless all active clients and field implementations have migrated.
- Keep `lantern_id`, `eui64`, `node_id`, and `otbr_id` semantically distinct.
- Do not log secrets or paste real telemetry and identifiers into tests or docs.
- Add routes to `server.js`; a router file alone is not reachable.
- When adding Socket.IO behavior, update both producer and consumer inventories in [Interfaces](interfaces.md).
- Update the relevant handbook page in the same change as an interface, deployment, or schema change.
