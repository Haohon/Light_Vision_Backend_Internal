# Canonical heartbeat flow (light-vision-iot-ingestion → s5-api)

Consumes the canonical `node.heartbeat` v1 stream produced by the
`light-vision-iot-ingestion` stack and drives it through the same rule
engine and persistence path as the legacy MQTT/Kafka transports.

## Wiring

| Piece | Where |
| --- | --- |
| Ingestion broker client | `src/config/ingestionKafka.js` |
| Consumer | `src/services/canonicalHeartbeatConsumer.js` |
| Normalizer | `normalizeCanonicalHeartbeatV1()` in `src/services/streetlightRuleEngineV2.js` |
| Startup | `src/server.js`, next to the other V2 observers |
| Network + env | `docker-compose.yml` (`lightvision-net`, `KAFKA_INGESTION_BROKER`) |
| Tests | `test/canonical-heartbeat-v1.test.js` |

`ingestionKafka` is deliberately separate from `config/kafka.js`. That client
talks to the S5-owned broker we both produce to and consume from; this one is a
read-only downstream attachment to a broker another team owns, so it gets its
own client id and connection lifecycle.

### Environment

| Variable | Default |
| --- | --- |
| `KAFKA_INGESTION_BROKER` | `lightvision-kafka:29092` |
| `KAFKA_CANONICAL_HEARTBEAT_TOPIC` | `s5.telemetry.heartbeat.v1` |
| `KAFKA_CANONICAL_GROUP_ID` | `s5-api-canonical-heartbeat-v1` |
| `CANONICAL_REQUIRE_DEVICE` | `false` |

The API container must join `lightvision-net` (declared `external: true`) to
resolve `lightvision-kafka`.

## Two things the wire format does not tell you

Both were measured against Kafka `CreateTime` on the live stream, and both
silently break classification if assumed wrong.

**1. `device_timestamp` has no zone, and the fleet is not consistent.**
`node-zigbee` stamps UTC; `node-ftd` and `node-otbr` stamp Malaysia local time,
exactly 8h ahead. Read with one fixed convention, the other transport lands 8h
in the future — and `qualityFor()` rejects any future-dated observation
outright, so those nodes would go permanently STALE and never classify. On this
fleet that is the entire natively-commissioned set, i.e. the only nodes that
reach `latest_heartbeats`.

`reconstructDeviceTimestamp()` therefore detects the convention per message: it
builds every candidate (each supported zone offset × previous/current/next
month) and keeps whichever lands closest to the transport timestamp. Relay lag
is tens of seconds while the conventions are 8h apart, so the correct one wins
by a wide margin, and month/year rollover falls out of the same comparison.
The chosen offset is recorded in `source_context.timestamp_offset_minutes`.

Cross-check: SELMOS independently recorded node `8E85` at
`2026-09-13 23:10:28+00`, and this normalizer reconstructs that node's
`"13-23:10:28"` to exactly `2026-09-13T23:10:28.000Z`.

**2. `device_timestamp` is `"00-00:00:00"` on power-cut (E2) events** — the
controller loses its clock with the mains. Day 0 is not a date, but this is the
single most important event to classify, so it must not be dropped: the
observation falls back to the transport timestamp
(`source_context.timestamp_source = 'transport'`) and stays `parse_ok`.

## Unknown nodes

The stream carries the whole relayed fleet, most of which exists in SELMOS but
was never commissioned into `devices` (measured: 0 of 104 distinct zigbee nodes
had a `devices` row; all 104 were in `selmos_node_statuses`).

Rule evaluation is identity-keyed and needs no Device row, so it always runs —
those nodes get live classification in `streetlight_rule_states` and
`canonical_node_observations`, which is what the V2 live map reads. Only the
legacy `heartbeats` / `latest_heartbeats` tables, whose `node_id` is meant to
name a commissioned device, are gated on one. Set `CANONICAL_REQUIRE_DEVICE=true`
to restore the strict legacy behaviour of dropping unknown identities entirely.

Device-less nodes get no `heartbeat` socket emit: the client merges that event
into its device collection cache, which holds no row for them. Their rule state
reaches the map through `streetlight:classification-update` instead, which fires
only on an actual classification change.

### Identity keys overlap with SELMOS, by design

A zigbee node with no Device row gets `identity_key = node_id` — the same key
`selmosSyncService` uses. Both sources therefore drive one lifecycle row, which
is the point: the canonical stream refreshes it in seconds instead of the
15-minute SELMOS poll. They interleave safely because both carry the same device
clock, and `reduceRuleLifecycle`'s same-timestamp path admits whichever arrives
later by `received_at`.

## Per-class handling

- **`node-zigbee` / `node-ftd`** → Device lookup → `evaluateAndPersistStreetlightHeartbeat`
  → `evaluateAndPersistPowerLoss` → (if Device) `saveHeartbeat` +
  `LatestHeartbeat.upsert` + `heartbeat` socket emit.
- **`node-otbr`** → `Otbr` row (`dataset.last_self_heartbeat`) and the
  `otbr_self_heartbeat_update` socket event. Deliberately never touches
  `LatestHeartbeat` — gateways are not lanterns.

## Migrated nodes (SELMOS -> Kafka)

`config/canonical_owned_nodes.json` lists the nodes taken off the SELMOS poll,
per gateway. They are removed from the SELMOS side of the overview merge
entirely; their heartbeat comes from Kafka.

| Gateway | Street | PAN / channel | Nodes | Migrated |
| --- | --- | --- | --- | --- |
| `s3-gw-01` | Jalan Radin Bagus | 1001 / 11 | 267 | 2026-09 |
| `s3-gw-55` | Jalan Merah Caga (GW55@MERAHCAGA.csv) | 1001 / 12 | 302 | 2026-09-28 |

At the `s3-gw-55` cutover, 272 of its 302 listed nodes had reported on Kafka in
the previous 12 h. The other 30 are silent, 22 of them long offline in SELMOS
too, so they sit on the map as last-known-and-stale. `9D7F` reports through
`s3-gw-55` but is not in the CSV, so it stays on SELMOS.

To add a gateway: append it to the JSON, then
`node migrateCanonicalOwnedNodesToDevices.js --gateway <id> --dry-run`, the same
without `--dry-run`, and rebuild the image. `--gateway` keeps the run from
rewriting the rows of gateways that were migrated earlier.

**They could not simply be deleted from the query.** The canonical schema
carries no coordinates (only `status.gps_timefix`, a fix-quality flag), and none
of these nodes had a `devices` row, so SELMOS was the only thing that knew where
they were. Dropping them would have removed 267 lanterns from the map
permanently. `migrateCanonicalOwnedNodesToDevices.js` therefore hands their
identity and location over to our own `devices` table first; only then does the
merge drop them:

```js
if (key && existing.has(key) && isCanonicalOwnedNode(key)) continue;
```

The `existing.has(key)` guard is load-bearing: a listed node is dropped from
SELMOS only once it holds a `devices` row. A node listed but not yet migrated
keeps its SELMOS point (with canonical telemetry overlaid by
`applyCanonicalTelemetryToPoint`), so listing a node can never blank it off the
map.

Verified on staging: Parlimen Seputeh held **4750** map points before the
migration and **4750** after, with all 267 present and no duplicates.

### Four traps this hit, all of them silent

- **SELMOS placeholder lantern_ids.** `95F0`/`95F1` carry lantern_id `'1'`/`'2'`
  -- analyticsController names these placeholders explicitly. `devices.lantern_id`
  is UNIQUE and the merge keys on lantern_id before node_id, so copying one both
  risks a unique violation and splits a lantern into two map points (device row
  keyed `'1'`, SELMOS row keyed `'95F0'`). The migration substitutes the node id.
- **Parliament display form.** `canonicalizeSelmosParliament` returns the string
  unchanged, so every other point reads `Parlimen Seputeh`, while the older
  `otbrs` rows store the bare `Seputeh`. Writing the bare form would split these
  267 into a second, near-identically named parliament group.
- **Parliament comes from the gateway.** The device CTE reads
  `coalesce(o.parlimen, '')` via `devices.otbr_id -> otbrs`. Without a row for
  `s3-gw-01` all 267 land with an empty parlimen and drop out of the grouping
  and its counts. The migration creates that gateway row.
- **`Number(null) === 0`.** `finiteNumber` turns a missing brightness into
  "0% dim", and node-zigbee ships `brightness_pct: null` on *every* heartbeat --
  claiming full dim for all 267 while they draw full power, the exact
  contradiction R08 keys on. The overlay uses `nullableFiniteNumber`.

### Known cosmetic wart

The device CTE hardcodes `'node-ftd' AS node_class` for every `devices` row, so
these zigbee nodes report `node-ftd`. It is pre-existing and affects the
original fleet identically. Functionally it is correct here -- `isSelmosDevice()`
keys on that field, and these nodes genuinely are no longer SELMOS-sourced --
but the label is wrong. Fixing it means deriving node_class rather than
hardcoding it, which touches every device row.

### Reversing

```sh
node migrateCanonicalOwnedNodesToDevices.js --gateway s3-gw-55 --undo   # drop one gateway's seeded rows
node migrateCanonicalOwnedNodesToDevices.js --undo                      # ...or every gateway's
CANONICAL_OWNED_NODES_ENABLED=false                                     # hand every node back to SELMOS
```

## Staying connected

The ingestion stack is owned by another team and restarts on its own schedule;
our API can also boot before it is reachable (a host reboot starts both at
once). Neither may leave the consumer permanently dead, because that failure is
*silent* -- heartbeats stop being classified, the map quietly falls back to the
15-minute SELMOS poll, and nothing appears in the logs after the initial error.

Connection is therefore supervised, not attempted once:

| Failure | Who recovers | Measured |
| --- | --- | --- |
| Transient network loss | kafkajs, internally | reassigned ~4s after the route returned |
| Broker unreachable at boot | `scheduleReconnect`, 5s → 60s backoff | logged and retried, then connected on restore |
| Non-retriable crash (`restart: false`) | `CRASH` handler → `scheduleReconnect` | handler wired to the same backoff |

Verified by severing `lightvision-net` from the running container, and by
restarting the API with no route to the broker at all. Before this, a failed
start logged one line and never tried again.

The container's own `restart: unless-stopped` covers process death and host
reboot; committed group offsets mean a restart resumes where it left off rather
than replaying or skipping.

## Observability

One aggregated line per minute rather than one per message:

```
[canonical-heartbeat] 60s: received=… device=… rules_only=… otbr=… \
  no_device_skipped=… no_identity=… bad_schema=… parse_not_ok=… failed=…
```

## Verifying

```sh
# consumer group is assigned and caught up
docker exec lightvision-kafka /opt/kafka/bin/kafka-consumer-groups.sh \
  --bootstrap-server lightvision-kafka:29092 \
  --describe --group s5-api-canonical-heartbeat-v1

# rows landing, and which clock convention was detected
docker exec s5_staging-postgres-1 psql -U postgres -d s5db -c "
  select canonical_payload->'source_context'->>'timestamp_offset_minutes' as tz,
         count(*)
  from canonical_node_observations
  where data_source='CANONICAL_HEARTBEAT_V1' group by 1;"
```
