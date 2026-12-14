# Deployment and Operations

**Status:** describes the code and compose files as they are at handover.

The containers that ran live, the five compose files of the live project, and the step-by-step deploy are in the repository root [HANDOVER.md](../../HANDOVER.md). This page explains how those pieces work, and covers health, scheduled work, logs and troubleshooting.

## Service map (compose files in git)

| Service | Container port | Host binding (staging override) | Notes |
|---|---:|---|---|
| `s5-api` | `8081` | none | Only reached through the front door, so a second copy can run beside it |
| `s5-api-door` | `8081` | `127.0.0.1:8181` | Front door (`door/door.mjs`) |
| PostgreSQL | `5432` | `127.0.0.1:5434` | Host-local administration only |
| Kafka (S5's own) | `29092` internal, `9092` external | LAN address, port `9092` | Plaintext; alias `s5-kafka` |
| `s5-web` (V1) | `4000` | `127.0.0.1:4100` | Retired; starts only with `--profile v1`; source not in git |

The live project (`s5_test`) adds `docker-compose.test.yml`, which moves these to other loopback ports (door `127.0.0.1:8182`, database `127.0.0.1:5435`). See HANDOVER.md.

The API container joins the external network `lightvision-net`, created by the ingestion stack, and reads its Kafka from there (`KAFKA_INGESTION_BROKER`).

nginx is the public entry. Its configuration is not in this repository. On the server, the site on port `5174` sends `/v2/` to the website (`127.0.0.1:4200`), `/api/` and `/socket.io/` to `127.0.0.1:8181`, and `/` to a small redirect container that points to `/v2/`.

## Compose layering

1. `app/docker-compose.yml`: builds `s5-api`, defines PostgreSQL and Kafka, sets the API's base environment.
2. `docker-compose.staging.yml`: removes the API's host port, adds the front door, mounts logs and the MQTT broker certificate, sets the server's MQTT, SELMOS and Kafka settings, and keeps `s5-web` behind a profile.
3. The live project adds three more files (see HANDOVER.md). `overrides/docker-compose.api-image.yml` pins an image tag; deploys started API copies by hand, so the running container can differ from what the files say. Check `docker inspect` on the live container when in doubt.

Render the merged model without printing secrets:

```bash
cd /opt/s5/staging
docker compose -f app/docker-compose.yml -f docker-compose.staging.yml config --quiet
```

## Zero-downtime deploys

Never `docker restart`, `docker compose up` or recreate the API to ship a change. A cold start empties every cache and the rebuild loads the disk heavily. The API is built to hand over from one running copy to another.

**The lead.** Only one API copy serves. It holds a Postgres advisory lock on its own connection, named `s5-api-lead` (`src/runtime/leadership.js`). A copy that crashes loses the lock at once. If the lock connection fails at start, the copy runs alone without the lock.

**The stand-in.** A copy that starts while another holds the lead does not listen and runs no background work. Its connection is named `s5-api-standby`. It warms its caches one at a time, each once the disk is under 50% busy (`src/runtime/standIn.js`), logs `[lead] warm; waiting`, and waits for the lock.

**The ordered stop** (`src/runtime/shutdown.js`, steps registered in `server.js`) on `SIGTERM`:

1. Stop cron jobs, Kafka consumers and MQTT.
2. Save caches to the database (`cacheSnapshotService`).
3. Release the lock.
4. If a stand-in was waiting, wait up to 20 s for it to take the lock.
5. Close the listener and browser sockets (they reconnect to the new copy), and let running requests finish.

The compose file runs `node src/server.js` directly with `init: true` and `stop_grace_period: 90s`, so Node itself gets the signal and has time to finish.

**The front door** (`door/door.mjs`) is a byte-for-byte TCP relay. Docker DNS gives it one address per running `s5-api` container; it connects to whichever accepts (only the lead listens). When none accepts it holds the connection for up to `DOOR_HOLD_MS` (30 s) and retries. It never sends bytes to a copy before that copy has accepted, so a request is never run twice. Settings: `DOOR_PORT`, `DOOR_BACKEND_HOST`, `DOOR_BACKEND_PORT`, `DOOR_HOLD_MS`.

**The deploy script** `bin/s5-api-deploy.sh` does the whole handover:

- `s5-api-deploy.sh` builds the image, then hands over; `--no-build` hands over to the image already built; `--image REF` hands over to an earlier image (rollback); `--check` runs only the safety checks.
- Safety checks: exactly one API copy, holding the lead; up at least 60 minutes; disk under 50% busy and load not too high; no night pass running or due; not 06:45-07:15 or 18:30-19:30; no backup running. `S5_RESTART_APPROVED=1` overrides them.
- It tags the running image `before-<date>` for rollback, starts a stand-in with `docker compose up --scale s5-api=2`, waits up to 15 minutes for it to be warm, stops the old copy with `docker stop -t 90`, and checks `/api/health` through the door for `"role":"lead"`. If the stand-in fails, it is removed; if health fails after the handover, the old copy is started again and takes back over.
- Its defaults name the older `s5_staging` project. Run it through `overrides/deploy-s5-test.sh`, which sets `S5_DEPLOY_PROJECT`, `S5_DEPLOY_DB_CONTAINER`, `S5_DEPLOY_DOOR_URL`, `S5_DEPLOY_IMAGE` and `S5_DEPLOY_COMPOSE_FILES` for the live project.

The image is built by `app/s5-api/Dockerfile` (`FROM node:18`, `npm install`). No lock file is committed, so a fresh build can pick newer library versions than the running image.

## Health and availability

`GET /api/health` checks the database on every call and returns the copy's lead state (`lead.role`: `lead`, `standby`, `solo`, `stepping-down` or `lost`), the host name, rule-engine counters and report-queue counters.

| Result | Meaning |
|---|---|
| `200`, `ok: true`, `db: true` | API and database reachable |
| `503`, `ok: false`, `db: false` | API listening, database check failed |
| Connection held, then refused | No copy holds the lead (the door held the request for 30 s) |

It does not check MQTT, Kafka, SELMOS, scheduled jobs or disk space.

## Scheduled work

All schedules run in Malaysia time and only on the copy that holds the lead. `DEV_DISABLE_SCHEDULE_JOBS=true` turns all of them off.

| Job | When | What |
|---|---|---|
| Heartbeat poll | `*/15 * * * *` | Ask each gateway for its own heartbeat, wait 500 ms, then ask it to poll all its FTDs |
| Time-profile jobs | second 0 of every minute | Send due profile jobs and older schedule rows |
| Active-profile jobs | second 10 of every minute | Send due activation jobs and older schedule rows |
| Night results, first pass | 07:05 | Write `night_operation_lantern_daily` for the night that just ended |
| Night results, second pass | `NIGHT_DAILY_CONSOLIDATION_CRON` (default 09:20) | Rewrite the same night after late readings arrive |
| Night results, catch-up | 1 minute after start | Re-run today's night if it is missing or half-written |
| SELMOS status sync | `SELMOS_SYNC_CRON` | Only when SELMOS ingest is on and configured |
| SELMOS raw sweep | `SELMOS_RAW_SWEEP_CRON` (default every minute) | Same condition |
| Blackout check | every minute | Update and close blackout groups; resolve stale ones |
| Day-burner reset | 18:00 and at start | Clear day-burner faults when the night window opens |
| Live map warm-up | `ANALYTICS_OVERVIEW_WARM_CRON` (default every minute) | Keep the overview cache warm |
| Node adoption | every 10 min (`CANONICAL_NODE_ADOPT_INTERVAL_MS`) | Give Kafka-heard nodes a `devices` row (see CANONICAL_HEARTBEAT_FLOW.md) |
| Maintenance tickets | every 2 min (`MAINTENANCE_SYNC_INTERVAL_MS`) | Open, resolve and reopen automatic tickets from rule states |
| Lantern state | lit cycle start and end | Update each lantern's operating state |
| Ruleset check | at start, then every 30 min | Rebuild rule states raised by an older ruleset |
| Rule gate watchdog | every 10 min | Flag on-time readings the rule engine held back |
| Cache snapshots | every 10 min and at stop | Save caches so the next copy starts warm |
| Historical store | quiet times, from an hour after start | Keep the last 30 nights ready |

`node-cron` can skip a run when the process is busy. The night catch-up covers a missed pass after a restart only. A night can be re-run with `POST /api/analytics/night-operation-daily/generate` (needs `reports.export`).

## Logging

`src/config/logger.js` sends console output through Pino as JSON lines to stdout and to daily files in `LOG_DIR` (default `logs/` under the working directory):

- `combined-YYYY-MM-DD.log`
- `info-YYYY-MM-DD.log`
- `warn-YYYY-MM-DD.log`
- `error-YYYY-MM-DD.log`

The staging override mounts `/app/logs` at `/opt/s5/staging/logs/s5-api`; the live project's extra file mounts `/opt/s5/staging/logs/s5-api-test` instead. Files roll over by Malaysia date. Nothing in the repository deletes or compresses old files.

Request lines (Morgan) show method, path, status, size, time and the `x-real-ip` header. Pino redacts authorization, cookie and `x-api-key` headers, but message handlers log payloads and device identifiers. Restrict access to the logs.

Useful searches:

```bash
grep -E '\[startup\]|Database' error-YYYY-MM-DD.log
grep -E '\[lead\]|\[stand-in\]|\[stop\]' combined-YYYY-MM-DD.log
grep -E '\[canonical-heartbeat\]|\[MQTT\]|\[Kafka\]' combined-YYYY-MM-DD.log
grep -E '\[night-daily\]|\[selmos-sync\]|\[maintenance-sync\]' info-YYYY-MM-DD.log
```

## Troubleshooting

### API exits at start

1. Check PostgreSQL health.
2. Check `DB_HOST`, `DB_PORT`, `DB_NAME` and that `DB_PASS` is set, without printing it.
3. Look for schema errors around `sequelize.sync({})` and the startup DDL in the error log.

### A new copy never takes over

Look for `[lead]` lines in both copies' logs. The running copy must hold the lock (`select application_name from pg_stat_activity where application_name like 's5-api-%'`). A stand-in that logs `this copy holds the lead` at start means the old copy did not hold it.

### The website says an API route is unavailable

LightVision raises this when it gets HTML instead of JSON.

1. Check that nginx sends `/api/` to the door, not to the website.
2. Check the route exists in [Interfaces](interfaces.md); removed routes now return `404`.

### Live updates do not arrive

1. Check the browser's Socket.IO connection and that nginx passes WebSocket upgrades on `/socket.io/`.
2. Check the origin is in the allowlist in `server.js`.
3. Check the client listens for an event the server sends ([Socket.IO](interfaces.md#socketio)).

### Lanterns stop updating

1. Check the per-minute `[canonical-heartbeat] 60s:` line. No line means no messages; `falling behind` means the consumer is lagging.
2. Check the consumer group lag on the ingestion broker (see CANONICAL_HEARTBEAT_FLOW.md).
3. SELMOS lanterns do not update while `SELMOS_INGEST_ENABLED=false`, except through the heartbeat simulator.

### MQTT commands publish but lights do not change

The HTTP answer only confirms publication. Check the device-to-gateway binding, the broker connection (`[MQTT]` lines), the gateway's subscription, and later readings.

### Heartbeats rejected as unknown

The MQTT handler rejects a heartbeat when the EUI-64 has no `devices` row or when `devices.otbr_id` does not match the gateway in the topic. Check normalization and the binding.

## Backup, recovery and monitoring

The repository has no database backup or restore scripts, log retention, metrics exporter or alerting. The deploy script only checks that a backup script at `/opt/s5/backups/bin/s5-backup.sh` is not running; that script is not in the repository. Confirm a working backup before changing the schema or removing volumes.

## Security notes

- Keep PostgreSQL, the door and the API off untrusted networks.
- Most reads need no sign-in, and anyone can register a `viewer` account.
- The MQTT client sends no credentials; the included Mosquitto config allows anonymous clients.
- Kafka uses plaintext listeners and one broker.
- Origins and network bindings are written into `server.js` and the compose files.
