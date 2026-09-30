# Deployment and Operations

**Baseline:** deployed staging working tree, verified 2026-07-23

This page documents only artifacts visible in the inspected repositories and staging directory. Production topology, Nginx configuration, backup tooling, and service ownership were not available.

## Staging service map

| Service | Container port | Staging host binding | Exposure |
|---|---:|---:|---|
| `s5-api` | `8081` | loopback `8181` | Nginx/API proxy only |
| `s5-web` V1 | `4000` | loopback `4100` | Nginx only |
| PostgreSQL | `5432` | loopback `5434` | Host-local administration only |
| Kafka internal listener | `29092` | none | Compose network |
| Kafka external listener | `9092` | internal-LAN interface `9092` | Field/gateway network; plaintext |
| V2 | Vite/deployment port `4200` | separate process/repository | Routed under `/v2/` according to staging comments |
| Nginx | not defined here | public entry noted as `5174` | **Unverified** configuration |
| MQTT | application-configured | broker not active in these Compose files | External or separately managed |

Exact host addresses are intentionally omitted. The staging override contains environment-specific bindings; do not copy them to another environment.

## Compose layering

The deployment combines:

1. `app/docker-compose.yml`: builds API/V1 and defines PostgreSQL and Kafka.
2. `/opt/s5/staging/docker-compose.staging.yml`: binds loopback ports, mounts API logs, provides staging integration settings, and overrides Kafka advertising.

Render and validate the merged model without printing secrets:

```bash
cd /opt/s5/staging
docker compose \
  -f app/docker-compose.yml \
  -f docker-compose.staging.yml \
  config --quiet
```

Inspect status and service names:

```bash
docker compose \
  -f app/docker-compose.yml \
  -f docker-compose.staging.yml \
  ps
```

`docker-compose.v2.yml` is not the deployed topology. It references Redis, administration UIs, a backend database initialization file, and a frontend build arrangement that do not match the current source layout.

## Deployment checks

Before a deployment:

1. Record the exact main-repository and V2 revisions plus any intentional working-tree changes.
2. Confirm required environment variables without printing secret values.
3. Render the merged Compose configuration with `config --quiet`.
4. Confirm database backup and migration recovery procedures with the environment owner.
5. Run API tests and the V2 lint/build checks.
6. Review migrations that have not been applied to the target database.
7. Confirm V2 `base: '/v2/'`, API proxying, Socket.IO upgrade proxying, and allowed origins.

After a deployment:

```bash
curl --fail --silent http://127.0.0.1:8181/api/health
```

Then verify:

- V1 and V2 static assets load through Nginx.
- an API request returns JSON rather than an HTML fallback;
- Socket.IO connects and receives one known backend event;
- PostgreSQL, MQTT, Kafka, and SELMOS startup messages have expected outcomes;
- scheduled jobs have not been unintentionally disabled;
- no migration or model-sync errors appear in the error log.

Starting, rebuilding, restarting, or applying migrations changes shared staging state and must follow the team's deployment authorization process.

## Startup order

Compose waits for PostgreSQL and Kafka health before starting `s5-api`. Application startup then:

1. authenticates PostgreSQL;
2. runs `sequelize.sync({})`;
3. creates the HTTP and Socket.IO server;
4. listens on `PORT`;
5. initializes Kafka and MQTT;
6. starts scheduled jobs unless disabled.

An initial database authentication failure exits the process from `connectDB()`, despite a surrounding log message that suggests degraded API startup is possible.

## Health and availability

`GET /api/health` calls `sequelize.authenticate()` for every request.

| Result | Interpretation |
|---|---|
| HTTP `200`, `ok: true`, `db: true` | API listener and database authentication are available |
| HTTP `503`, `ok: false`, `db: false` | Listener is available but database check failed |
| Connection refused/timeout | API is not listening, routing is wrong, or host access is blocked |

The health endpoint does not check MQTT, Kafka, SELMOS, scheduled jobs, disk space, or V1/V2 health.

## Scheduled work

All application schedule handling uses Kuala Lumpur local time.

| Schedule | Default | Purpose |
|---|---|---|
| Heartbeat polling | `*/15 * * * *` | Poll each OTBR self heartbeat, then all bound FTDs |
| Time-profile processing | `0 * * * * *` | Process due durable jobs and legacy schedules at second 0 |
| Active-profile processing | `10 * * * * *` | Process due activation jobs and legacy schedules at second 10 |
| Night-operation daily | `5 7 * * *` | Generate prior-night daily analytics at 07:05 |
| SELMOS synchronization | `SELMOS_SYNC_CRON`, staging default `*/15 * * * *` | Pull and persist external status data |

`DEV_DISABLE_SCHEDULE_JOBS=true` disables all scheduler startup from `server.js`, including SELMOS sync and night-daily generation.

## Logging

The API installs a Pino-backed console bridge. It writes JSON lines to stdout and daily files:

- `combined-YYYY-MM-DD.log`
- `info-YYYY-MM-DD.log`
- `warn-YYYY-MM-DD.log`
- `error-YYYY-MM-DD.log`

Staging mounts `/app/logs` at `/opt/s5/staging/logs/s5-api`. The logger rotates by Kuala Lumpur calendar date when the next message is written. No retention, compression, or disk-quota mechanism is defined in the repository.

Request logging redacts authorization, cookies, and `x-api-key` headers. Messaging/controller logs may still contain operational payloads and device identifiers. Restrict log access and do not paste raw entries into issues or documentation.

Useful searches:

```bash
rg '\[startup\]|Database|Sequelize' logs/s5-api/error-YYYY-MM-DD.log
rg '\[MQTT\]|\[Kafka\]' logs/s5-api/warn-YYYY-MM-DD.log
rg '\[SCHEDULE\]|\[ACTIVE-SCHEDULE\]|\[selmos-sync\]' logs/s5-api/info-YYYY-MM-DD.log
```

## Troubleshooting

### API repeatedly exits

1. Check PostgreSQL container health.
2. Verify `DB_HOST`, `DB_PORT`, `DB_NAME`, and that credentials are present without printing them.
3. Check for migration/model mismatches around `sequelize.sync({})`.
4. Inspect the current error log.

### V2 returns “API route is unavailable”

The V2 client raises this when it receives HTML rather than JSON.

1. Confirm `VITE_API_BASE` is `/api` or the intended API origin.
2. Confirm the Vite/Nginx proxy sends `/api` to `s5-api` rather than the SPA fallback.
3. Check the route against [Interfaces](interfaces.md); simulation and historical issue-map calls are known gaps.

### Realtime connection fails

1. Check browser Socket.IO connection errors.
2. Verify `/socket.io` WebSocket upgrades are proxied.
3. Verify the origin is in both Express and Socket.IO allowlists.
4. Confirm the client is listening for an event the server actually emits.

### MQTT commands publish but lights do not change

1. Treat the HTTP response as publication acknowledgement only.
2. Check the selected device-to-OTBR binding.
3. Check broker connectivity and the gateway subscription.
4. Confirm command topic and gateway type (Node-OTBR versus R5).
5. Inspect later heartbeat telemetry for actual-state confirmation.

### Heartbeats are rejected as unknown

Check EUI-64 normalization, topic/payload identity agreement, registered device presence, and whether `Device.otbr_id` matches the topic parent. The handler intentionally rejects mismatched identities.

### SELMOS data is stale

Check that the integration is configured, `SELMOS_SYNC_ENABLED` is not false, schedule jobs are enabled, the cron expression validates, and upstream requests succeed. Use `/api/selmos/sync/status`; trigger `POST /api/selmos/sync` only with authorization because it changes stored state.

## Backup, recovery, and monitoring

No verified database backup/restore scripts, Kafka recovery procedure, log retention policy, metrics exporter, alerting integration, or production runbook exists in the inspected repositories. These are operational gaps, not implicit Compose features. Do not apply schema changes or destructive container/volume operations until the environment owner confirms recovery capability.

## Security notes

- Never expose PostgreSQL or the API directly to an untrusted network.
- The included Mosquitto configuration permits anonymous connections.
- Kafka uses plaintext listeners and a single broker.
- The API has no active authentication/authorization middleware.
- Staging permits insecure HTTP OTA downloads through an explicit development flag.
- Several origins and network bindings are hardcoded.

These controls require remediation before treating the topology as internet-facing or multi-tenant.
