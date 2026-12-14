# Canonical heartbeat flow (light-vision-iot-ingestion → s5-api)

Consumes the canonical `node.heartbeat` v1 stream produced by the
`light-vision-iot-ingestion` stack and drives it through the same rule
engine and persistence path as the older MQTT/Kafka transports. This is the
main source of live readings.

## Wiring

| Piece | Where |
| --- | --- |
| Ingestion broker client | `src/config/ingestionKafka.js` |
| Consumer | `src/services/canonicalHeartbeatConsumer.js` |
| Normalizer | `normalizeCanonicalHeartbeatV1()` in `src/services/streetlightRuleEngineV2.js` |
| Owned-node list | `src/config/canonical_owned_nodes.json`, read by `src/config/canonicalOwnedNodes.js` |
| Node adoption | `src/services/canonicalNodeAdoptionService.js` |
| Startup | `src/server.js`, after this copy holds the lead |
| Network + env | `app/docker-compose.yml` (`lightvision-net`, `KAFKA_INGESTION_BROKER`) |
| Tests | `test/canonical-heartbeat-v1.test.js`, `test/canonical-owned-nodes.test.js`, `test/canonical-node-adoption.test.js` |

`ingestionKafka` is deliberately separate from `config/kafka.js`. That client
talks to the S5-owned broker we both produce to and consume from; this one is a
read-only downstream attachment to a broker another team owns, so it gets its
own client id and connection lifecycle.

### Environment

| Variable | Default |
| --- | --- |
| `KAFKA_INGESTION_BROKER` | `lightvision-kafka:29092` (comma-separated list allowed) |
| `KAFKA_INGESTION_CLIENT_ID` | `s5-api-ingestion` |
| `KAFKA_CANONICAL_HEARTBEAT_TOPIC` | `s5.telemetry.heartbeat.v1` |
| `KAFKA_CANONICAL_GROUP_ID` | `s5-api-canonical-heartbeat-v1` |
| `KAFKA_CANONICAL_CONCURRENCY` | `4` partitions at once (1 to 12) |
| `CANONICAL_REQUIRE_DEVICE` | `false` |
| `CANONICAL_OWNED_NODES_ENABLED` | `true` |
| `CANONICAL_NODE_AUTO_ADOPT` | `true` |
| `CANONICAL_NODE_ADOPT_INTERVAL_MS` | `600000` (10 min; at least 1 min) |

The server overrides the broker and the group: see the repository root
`HANDOVER.md`. Two servers must never share a consumer group, or each sees
only part of the readings.

The API container joins `lightvision-net` (declared `external: true`) to
reach the ingestion stack.

## Two things the wire format does not tell you

Both were measured against Kafka `CreateTime` on the live stream, and both
silently break classification if assumed wrong.

**1. `device_timestamp` has no zone, and the fleet is not consistent.**
`node-zigbee` stamps UTC; `node-ftd` and `node-otbr` stamp Malaysia local time,
exactly 8h ahead. Read with one fixed convention, the other transport lands 8h
in the future — and the quality gate rejects any future-dated observation
outright, so those nodes would go permanently STALE and never classify.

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

The stream carries the whole relayed fleet, much of which exists in SELMOS but
was never commissioned into `devices`.

Rule evaluation is identity-keyed and needs no Device row, so it always runs —
those nodes get live classification in `streetlight_rule_states` and
`canonical_node_observations`, which is what the live map reads. Only the
`heartbeats` / `latest_heartbeats` tables, whose `node_id` is meant to name a
commissioned device, are gated on one. Set `CANONICAL_REQUIRE_DEVICE=true` to
drop unknown identities entirely.

Device-less nodes get no `heartbeat` socket emit: the client merges that event
into its device collection cache, which holds no row for them. They do get
`lantern:kafka-heartbeat` (who reported and when, once the reading is stored),
and their rule state reaches the map through
`streetlight:classification-update`, which fires only on a classification
change.

### Identity keys can overlap with SELMOS

The rule engine keys a reading on its lantern ID, else its EUI-64, else its
node ID. A zigbee node with no Device row therefore gets its node ID as
`identity_key`. Where the SELMOS sync keys the same lantern on the same value,
both sources drive one lifecycle row, refreshed in seconds by Kafka instead of
by the SELMOS poll. They interleave safely: both carry the same device clock,
and the lifecycle reducer admits a reading with the same source timestamp only
when it arrived later.

## Per-class handling

- **`node-zigbee` / `node-ftd`** → Device lookup → `evaluateAndPersistStreetlightHeartbeat`
  → `evaluateAndPersistPowerLoss` → blackout grouping (`recordPowerCut` /
  `recordMainsReading`) → (if Device) `saveHeartbeat` + `LatestHeartbeat.upsert`
  + `heartbeat` socket emit → `lantern:kafka-heartbeat`.
- **`node-otbr`** → `otbrs` row (`dataset.last_self_heartbeat`) and the
  `otbr_self_heartbeat_update` socket event. Never touches `latest_heartbeats`
  — gateways are not lanterns.

Every node heard is also noted in an in-memory set (`kafkaHeardNodes.js`), so
a request can tell which lanterns Kafka carries without searching
`canonical_node_observations`.

## Owned nodes (SELMOS → Kafka)

A node takes its live telemetry from Kafka instead of SELMOS once it is
**owned**: listed in `config/canonical_owned_nodes.json`, or adopted
automatically. Owned nodes with a `devices` row are dropped from the SELMOS
side of the overview merge
(`controllers/analytics/visualizationRows.js`):

```js
if (key && existing.has(key) && isCanonicalOwnedNode(key)) continue;
```

The `existing.has(key)` guard is load-bearing. The canonical schema carries no
coordinates, so for these nodes SELMOS (or the `devices` row made from it) is
the only record of where they stand. A node that is owned but has no `devices`
row yet keeps its SELMOS point, with its newest canonical reading laid over it
(`applyCanonicalTelemetryToPoint` in `selmosSyncService.js`), so owning a node
can never blank it off the map.

### The list

| Gateway | Street | PAN / channel | Nodes |
| --- | --- | --- | --- |
| `s3-gw-01` | Jalan Radin Bagus | 1001 / 11 | 268 |
| `s3-gw-55` | Jalan Merah Caga | 1001 / 12 | 302 |
| `s3-gw-48` | GW-48 | — | 98 |
| `s3-gw-46` | GW-46 | — | 8 |
| `s3-gw-101` | GW-101 | — | 1 |

All are in Parlimen Seputeh. The JSON's `_comment` says where each list came
from. It still mentions a migration script; that script no longer exists, and
node adoption does the same job.

### Automatic adoption

`canonicalNodeAdoptionService.js` runs on the lead copy 90 s after start, then
every `CANONICAL_NODE_ADOPT_INTERVAL_MS`. For every node heard on Kafka in the
last 24 hours:

- a node with no `devices` row that SELMOS can place gets one, under the
  gateway it last reported through. Coordinates, lantern ID and the node's own
  parliament (`devices.parlimen`) come from SELMOS, and `latest_heartbeats` is
  seeded from its newest Kafka reading. A gateway seen for the first time gets
  an `otbrs` row, with the parliament most of its nodes stand in;
- an owned node now reporting through another gateway has its `devices` row
  moved to that gateway, keeping its parliament.

Each result is recorded in `canonical_node_adoptions`, and an adopted node is
owned from then on. A node stays on SELMOS, and is looked at again every run,
when it names no gateway, SELMOS has no position for it, neither it nor its
gateway has a parliament, its SELMOS lantern ID is a real label different from
its node ID, that lantern ID is already taken, or it already has a `devices`
row under another gateway. A new gateway needs no edit to the JSON.

What adoption guards against:

- **Placeholder lantern IDs.** Some SELMOS rows carry lantern IDs such as `'1'`
  or `'2'`. `devices.lantern_id` is unique and the merge keys on lantern ID
  before node ID, so `usableLanternId()` substitutes the node ID.
- **Parliament spelling.** SELMOS writes `Parlimen Seputeh`; older `otbrs`
  rows write `Seputeh`. `parliamentKey()` treats them as one place.
- **Parliament from the gateway.** Queries read
  `coalesce(d.parlimen, o.parlimen)`. A gateway can serve lanterns across a
  parliament boundary, so each adopted node keeps its own parliament.
- **`Number(null) === 0`.** node-zigbee ships `brightness_pct: null` on every
  heartbeat; the overlay uses `nullableFiniteNumber` so a missing brightness is
  not read as "0% dim".

### Known cosmetic wart

The device query in `controllers/analytics/shared.js` hardcodes
`'node-ftd' AS node_class` for every `devices` row, so adopted zigbee nodes
report `node-ftd`. Functionally it is correct here -- the website's
`isSelmosDevice()` keys on that field, and these nodes are no longer
SELMOS-sourced -- but the label is wrong. Fixing it means deriving node_class rather than hardcoding it.

### Reversing

- `CANONICAL_OWNED_NODES_ENABLED=false` hands every node back to SELMOS (and
  stops adoption).
- `CANONICAL_NODE_AUTO_ADOPT=false` stops adoption only.
- To undo one gateway's adoption (from the service's header comment):

```sql
DELETE FROM latest_heartbeats WHERE node_id IN (<its adopted node_ids>);
DELETE FROM devices WHERE otbr_id = '<gateway>' AND node_id IN (<same>);
DELETE FROM canonical_node_adoptions WHERE gateway_id = '<gateway>';
```

Then set `CANONICAL_NODE_AUTO_ADOPT=false`, or the gateway is adopted again.

## Staying connected

The ingestion stack is owned by another team and restarts on its own schedule;
our API can also boot before it is reachable. Neither may leave the consumer
permanently dead, because that failure is *silent* -- heartbeats stop being
classified and nothing appears in the logs after the initial error.

Connection is therefore supervised, not attempted once:

| Failure | Who recovers |
| --- | --- |
| Transient network loss | kafkajs, internally (`retry: 10`) |
| Broker unreachable at boot | `scheduleReconnect`, 5s → 60s backoff |
| Non-retriable crash | `CRASH` handler → `scheduleReconnect` |

Committed group offsets mean a new copy resumes where the last one left off,
rather than replaying or skipping. During a handover the stopping copy leaves
the group before the new copy joins (see `docs/deployment-operations.md`).

## Observability

One aggregated line per minute (nothing in a quiet minute):

```
[canonical-heartbeat] 60s: received=… device=… rules_only=… otbr=… \
  no_device_skipped=… no_identity=… bad_schema=… parse_not_ok=… failed=… lag_max=…s
```

A minute in which any message waited over 5 minutes in Kafka also logs
`[canonical-heartbeat] falling behind: …`.

## Verifying

```sh
# consumer group is assigned and caught up (use the server's broker and group)
kafka-consumer-groups.sh --bootstrap-server <ingestion-broker> \
  --describe --group <KAFKA_CANONICAL_GROUP_ID>

# rows landing, and which clock convention was detected (live database)
psql -U postgres -d s5db -c "
  select canonical_payload->'source_context'->>'timestamp_offset_minutes' as tz,
         count(*)
  from canonical_node_observations
  where data_source='CANONICAL_HEARTBEAT_V1' group by 1;"
```

The live database and broker containers are named in `HANDOVER.md`.
