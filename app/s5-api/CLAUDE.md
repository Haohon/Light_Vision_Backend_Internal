# s5-api (LightVision API)

Express + Socket.IO API (Sequelize, Postgres `s5db`, Kafka, MQTT) for the
LightVision web app in /opt/s5/my-react-project. Times are Malaysia time
(UTC+8).

## This repo matches the live image (since 10 Dec 2026)
- On 10 Dec 2026 (john: "please go on") the 19 files that only the live image
  had, or had newer, were copied in from `s5_staging-s5-api:patched-20261209`
  (field-report history, historical result carry, 2 W lantern-fault band,
  3 Dec incident status rules, overview report fix, Dockerfile typo). The
  repo as it was: /home/iotserver01/backups/repo-sync-20261210/s5-api-before.tgz.
- Left different on purpose: CLAUDE.md, test/field-report-dbkl-create.test.js
  and test/incident-night-types-align.test.js (repo only), and
  test/overview-dbkl-audience.test.js (the repo's is newer: it knows the 1 Dec
  `fieldreports.create` permission).
- Suite on the repo: 717 tests, 705 pass, 0 fail, 12 skipped.
- Not committed yet. git refuses this account (iotserver01) because the
  folder belongs to john ("dubious ownership"); john commits.
- Before shipping a change, still check the live copy matches:
  `docker cp s5_test-s5-api-6:/app/src/<path> /tmp/live.js && diff /tmp/live.js src/<path>`

## Clean-up (10 Dec 2026, john: "Clean up the API's top folder")
- 23 old one-off scripts (test.js, test_*.js, test-time-profile-*.mjs, old
  .sql repairs, sync helpers, a CSV) moved to archive/old-scripts/ (README
  there). Nothing ran them. `archive` is in .dockerignore.
- 665 lines of commented-out code deleted from 11 files (deviceController,
  groupController, timeProfileController, config/kafka.js, config/db.js,
  models Schedule, OtaJob, KwhReport, NetworkEvent, InventoryItem, Ticket).
  A parser check proved the code itself is unchanged. The live image still
  has those comments, so a diff of these 11 files against live shows only
  deleted comments.
- test/no-commented-out-code.test.js fails if old code is commented out in
  src/ again. Suite: 720 tests, 708 pass, 0 fail, 12 skipped.
- Repo before: /home/iotserver01/backups/api-cleanup-20261210/s5-api-before.tgz.

## Live setup (10 Dec 2026)
- Live: `s5_test-s5-api-6`, image `s5_staging-s5-api:patched-20261210`
  = patched-20261209 + the 10 Dec library security fixes (package-lock.json:
  express 4.22.3, proxy-addr 2.0.8, ws 8.23.2, sequelize 6.37.8,
  socket.io-parser 4.2.7; Node 18 as before). Handover 10 Dec 11:46-11:50,
  takeover 3 s, 305/305 probes answered. Files:
  /home/iotserver01/backups/lib-fixes-20261210/.
  The number changes at each handover; find the live copy with
  `docker ps --filter label=com.docker.compose.service=s5-api`.
- Kept for rollback: `s5_test-s5-api-5` (stopped; image patched-20261209):
  `docker start s5_test-s5-api-5`, wait for `[lead] warm; waiting`, then
  `docker stop -t 90 s5_test-s5-api-6`. Also still stopped: `s5_test-s5-api-4`
  (patched-20261208). Ask before removing either. 9 Dec clean-up (user approved): containers -2/-3
  and image tags before-20261207, before-20261129-1617, before-sync-20261127
  removed; full copies in /home/iotserver01/backups/docker-cleanup-20261209/.
  Keep `s5_staging-s5-api:latest`: docker-compose.test.yml names it.
- 127.0.0.1:8181 (relay `s5-5174-to-test-relay`) is still needed: nginx
  5174, s5-api-deploy.sh's DOOR_URL and s5-web-v2's VITE_API_PROXY_TARGET
  all use it.
- Requests: nginx :5174 → relay 127.0.0.1:8181 → door `s5_test-s5-api-door-1`
  (127.0.0.1:8182; holds requests up to 30 s during a handover) → network
  alias `s5-api`.
- One copy is the lead. It holds a Postgres advisory lock, and its database
  connection is named `s5-api-lead`. A new copy warms up as a stand-in and
  takes over when the old one stops.
- Health: `curl -s http://127.0.0.1:8182/api/health`. It shows the lead's host.

## Standard image (built 10 Dec 2026, not live)
- Recipe and results: /home/iotserver01/backups/api-node-upgrade-20261210/
  (README.txt). `s5_staging-s5-api:node24-20261210` (408 MB, Node 24, non-root,
  npm ci --omit=dev, health check) passes the suite and boots like the live
  image. Not switched over: john decides.
- Before switching: the node user can't write the current logs folder (root
  files) and logger.js has no stream error handler. See README step 1.

## Tests: in a throwaway container from the live image, never in the running one
```
docker run --rm --network none -w /app -e NODE_ENV=test \
  -v /opt/s5/staging/app/s5-api/src/<changed file>:/app/src/<changed file>:ro \
  -v /opt/s5/staging/app/s5-api/test:/app/test:ro \
  s5_staging-s5-api:patched-20261210 node --test test/*.test.js
```
- Mount files read-only (`-v`), not `rm -rf /app/test && cp`: Claude Code's
  safety check blocks that rm. Mounting the whole repo src/ and test/ works
  since 10 Dec.
- `--network none`: the test can reach neither the database nor the broker.
- The image has eslint and prettier: `npx eslint <files>`,
  `npx prettier --write <files>`.
- overview-dbkl-audience fails only with the image's own old copy of that
  test; the repo's copy passes.
- MQTT code: services/mqttHandler.js subscribes and routes; each message
  type has its own file in services/mqtt/ (split 8 Dec 2026).

## Shipping a change: zero downtime only
The user's rule: "make sure dont make the system down".
- Never `docker restart`, `docker compose up` or recreate the API.
- Ask the user before any handover.
- Steps:
  1. Build a new image FROM the live image, adding only the changed files.
  2. Start a stand-in from it with the live copy's env, labels, networks and
     mounts.
  3. Wait for `[lead] warm; waiting` in its log (about 3 minutes).
  4. Run `docker stop -t 90 <old copy>`. The stand-in takes over in seconds.
  5. Check health through the door, and keep the old copy, stopped, for
     rollback.
- Script: /home/iotserver01/backups/api-match-points-20261209/handover.sh
  (set OLD, NEW and IMAGE at the top). Its reference is
  /opt/s5/staging/bin/s5-api-deploy.sh, which belongs to john.
- The script needs an env file copied from the live container. Create it with
  mode 600, never print it, and delete it afterwards.
- Rollback: `docker start <old copy>`, wait for it to warm, then
  `docker stop -t 90 <new copy>`.
- Hand over only when all of these hold:
  - The time is outside 06:45–07:15 (switch-off), 18:30–19:30 (switch-on),
    07:05–08:15 and 09:20–11:45 (morning passes and their replay).
  - No night pass is running. That means no non-idle `WITH switch_on` query in
    `pg_stat_activity`, and no API query running for over a minute. The
    rule-engine replay runs after the main statement: on 7 Dec it ran until
    11:23.
  - No database backup is running.
  - The live copy has been up for at least 60 minutes.

## Night passes
- At 07:05 and 09:20, services/nightOperationDailyService.js writes
  night_operation_lantern_daily for the night just ended (19:00 to 07:00,
  named by its morning date). Then replayNightOperationV2ForDate rewrites
  worst_state.
- 7 Dec 2026: the legacy-heartbeat join became an equality join on node keys.
  The main statement went from about 1 h 50 m to seconds. The first real pass
  on the new code is 8 Dec 07:05; check its time in the log.
- To re-run a night: POST /api/analytics/night-operation-daily/generate (needs
  an admin sign-in). Don't run it inside the container without the user's OK.
