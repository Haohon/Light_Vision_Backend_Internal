# Old one-off scripts (archived 10 Dec 2026)

These files sat in the API's top folder. Nothing runs them: not the API,
package.json, the Dockerfile, the compose files, cron, or any other script
under /opt/s5 (checked 10 Dec 2026). They are kept here, not deleted, in case
someone wants to look back at them.

They will not run from this folder as they are: their imports point at
`./src/...`, which was right when they sat in the top folder. To run one again,
copy it back to the top folder first. Most of them read the live database.

| File | What it was |
| --- | --- |
| test.js | Printed the Kafka broker setting |
| test_db.js, test_db2.js | Quick database look-ups (night faults, table columns) |
| test_db_heartbeats.js | Counted rows in selmos_heartbeats |
| test_db_selmos.js, test_db_statuses.js | Quick SELMOS look-ups (fault counts, statuses) |
| test_selmos_dates.js, test_selmos_recent.js | First, last and recent SELMOS refresh dates |
| test_selmos_enabled.js | Printed whether the SELMOS merge was switched on |
| test_selmos_parliament.js, test_clean_parliament.js | Checked parliament names in SELMOS data |
| test_repeated_faults.js, test_window.js | Tried out text and date helpers by hand |
| test-time-profile-group-targets.mjs, test-time-profile-payload.mjs | Hand checks of time-profile helpers (the real tests are in test/) |
| conformance_v2.mjs | Early Rule Engine V2 check; test/streetlight-rule-engine-workbook.test.js now covers it |
| generate_daily.js | Rebuilt the night summary for one date (13 Jul 2026) |
| syncAndBackfill.js, sync_db.js | Old database sync helpers (schema changes now go through migrations/) |
| fix_db.sql | One-time column additions to latest_heartbeats |
| optimize_live_map.sql | One-time Live Map index fix |
| repair_s5db.sql | One-time repair after the database move (constraints and sequences) |
| publishing_nodes_s3gw01.csv | A list of nodes heard from gateway s3gw01 (Sep 2026) |

A full copy of the repo from before this move is in
/home/iotserver01/backups/api-cleanup-20261210/s5-api-before.tgz.
