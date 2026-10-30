// src/services/canonicalHeartbeatConsumer.js
//
// Consumes the canonical `node.heartbeat` v1 stream published by
// light-vision-iot-ingestion (topic s5.telemetry.heartbeat.v1) and drives it
// through the same persistence sequence as the legacy transports.
import ingestionKafka from '../config/ingestionKafka.js';
import { saveHeartbeat } from '../controllers/heartbeatController.js';
import { findDeviceByEui64, findDeviceByNodeId } from '../models/Device.js';
import LatestHeartbeat from '../models/LatestHeartbeat.js';
import Otbr from '../models/OTBR.js';
import { noteKafkaHeard } from './kafkaHeardNodes.js';
import { evaluateAndPersistPowerLoss } from './blackoutService.js';
import { recordMainsReading, recordPowerCut } from './blackoutClusterService.js';
import { queryStatusSummaryForAliases } from './heartbeatStatusSummaryService.js';
import { evaluateAndPersistStreetlightHeartbeat } from './streetlightLiveEvaluationService.js';
import { normalizeCanonicalHeartbeatV1 } from './streetlightRuleEngineV2.js';

const CANONICAL_TOPIC = process.env.KAFKA_CANONICAL_HEARTBEAT_TOPIC || 's5.telemetry.heartbeat.v1';
const CANONICAL_GROUP_ID = process.env.KAFKA_CANONICAL_GROUP_ID || 's5-api-canonical-heartbeat-v1';
// Partitions handled at once. Messages are keyed by node, so one lantern's
// heartbeats stay in order on their partition. One at a time managed about
// 184 a minute (~0.33 s each, the database mostly idle) against 150-177 a
// minute arriving at night, so from 16 Oct a backlog built every night --
// 179 minutes behind by 05:00 on 19 Oct -- and the rule engine's 300 s stale
// gate classified almost none of it.
const CANONICAL_CONCURRENCY = Math.max(
  1,
  Math.min(12, Number(process.env.KAFKA_CANONICAL_CONCURRENCY) || 4),
);
// A message that waited longer than this in Kafka before we handled it is
// counted as late, and a minute with any is logged as a warning.
const LATE_DELIVERY_MS = 5 * 60 * 1000;

// The canonical stream carries the whole relayed fleet, most of which is
// zigbee nodes that exist in SELMOS but have never been commissioned into
// `devices`. Rule evaluation is identity-keyed and needs no Device row, so it
// always runs; only the legacy heartbeats / latest_heartbeats tables (whose
// node_id is meant to name a real Device) are gated on one. Set
// CANONICAL_REQUIRE_DEVICE=true to fall back to the strict legacy behaviour of
// dropping unknown identities entirely.
const REQUIRE_DEVICE =
  String(process.env.CANONICAL_REQUIRE_DEVICE || 'false')
    .trim()
    .toLowerCase() === 'true';

let observerStarted = false;
let consumer = null;
let socket = null;

const stats = {
  received: 0,
  skipped_schema: 0,
  skipped_identity: 0,
  skipped_no_device: 0,
  evaluated_with_device: 0,
  evaluated_without_device: 0,
  otbr: 0,
  failed: 0,
  parse_not_ok: 0,
  // How long messages waited in Kafka before we handled them.
  lag_max_ms: 0,
  lag_over_5min: 0,
};
let statsTimer = null;

const normHex = (value) =>
  String(value || '')
    .trim()
    .replace(/^0x/i, '')
    .toUpperCase();

// When the reading reached our Kafka broker (the normalizer's received_at),
// which every "last seen" is dated by. `receivedAt` is when this consumer got
// to it -- hours later behind a backlog -- and stays the evaluation clock.
const arrivalOf = (normalized, receivedAt) => {
  const arrived = new Date(normalized?.received_at || NaN);
  return Number.isFinite(arrived.getTime()) ? arrived : receivedAt;
};

// Flat legacy field names for heartbeats/latest_heartbeats. The canonical
// observation deliberately keeps the engine's vocabulary (power_w, dc_v,
// brightness_percent); the legacy tables predate it and still expect pwr /
// dc_status / brightness, so the mapping is made explicit here instead of
// leaking legacy aliases back into the canonical object.
export function legacyTelemetryFields(normalized) {
  return {
    vrms: normalized.vrms ?? null,
    irms: normalized.irms ?? null,
    pwr: normalized.power_w ?? null,
    pf: normalized.pf ?? null,
    dc_status: normalized.dc_v ?? null,
    brightness: normalized.brightness_percent ?? null,
    on_ctrl: normalized.on_ctrl ?? null,
    off_ctrl: normalized.off_ctrl ?? null,
    dim_ctrl: normalized.dim_ctrl ?? null,
    ctrl_mode: normalized.ctrl_mode ?? null,
    lamp_ctrl: normalized.lamp_ctrl ?? null,
    ac_status: normalized.ac_status ?? null,
    zcd: normalized.zcd ?? null,
    vsensor: normalized.vsensor ?? null,
    auto_profile: normalized.auto_profile ?? null,
    queue_msg: normalized.queue_msg ?? null,
    gps_timefix: normalized.gps_timefix ?? null,
    siv: normalized.siv ?? null,
    hdop: normalized.hdop ?? null,
    msg_id: normalized.message_id ?? null,
    time_stamp: normalized.device_timestamp_raw ?? null,
  };
}

// node-ftd / node-zigbee — same persistence sequence as resolveLanternState()
// in kafka_handler.js, minus the wrapper: Device lookup -> evaluate ->
// power-loss -> saveHeartbeat -> LatestHeartbeat.upsert -> socket 'heartbeat'.
//
// `identityHint` is for the heartbeat simulator only and is never set for a
// message off the topic. A SELMOS lantern has no Device row, and 2,453 of them
// carry a lantern_id that differs from their node_id; the SELMOS sync keys
// their rule state on that lantern_id, so the hint supplies it (plus the
// street group) to keep a simulated reading on the row the map reads.
/*
 * A small notice per stored reading, for whoever is showing that lantern now:
 * the map's lantern drawer refetches its Kafka reading, heartbeat history and
 * rule state on it, so every detail it shows follows the gateway in real time
 * (user rule 2026-10-12). Sent once the reading is in canonical_node_
 * observations, so a refetch finds it. Unlike 'heartbeat' it also goes out for
 * a lantern with no devices row, and carries only who reported and when.
 */
function emitKafkaHeartbeatNotice({
  identities = [],
  gatewayId = null,
  receivedAt,
  sourceTimestamp = null,
}) {
  if (!socket) return;
  const keys = [
    ...new Set(
      identities
        .map((value) =>
          String(value ?? '')
            .trim()
            .replace(/^0x/i, '')
            .toUpperCase(),
        )
        .filter(Boolean),
    ),
  ];
  if (!keys.length) return;
  socket.emit('lantern:kafka-heartbeat', {
    identities: keys,
    gateway_id: gatewayId,
    received_at: receivedAt.toISOString(),
    source_timestamp:
      sourceTimestamp instanceof Date ? sourceTimestamp.toISOString() : sourceTimestamp || null,
  });
}

async function handleDeviceHeartbeat(event, normalized, receivedAt, identityHint = null) {
  const identity = normHex(normalized.node_id);
  if (!identity) return { outcome: 'skipped_identity' };

  noteKafkaHeard(identity);
  const isZigbee = event.node_class === 'node-zigbee';
  let device = isZigbee ? await findDeviceByNodeId(identity) : await findDeviceByEui64(identity);
  if (!device) device = await findDeviceByNodeId(identity); // legacy node_id-as-eui64 fallback

  if (!device && REQUIRE_DEVICE) return { outcome: 'skipped_no_device' };
  const hint = device ? null : identityHint;

  // Keep Device.otbr_id (gateway assignment) in sync, same as
  // upsertDeviceOtbrFromHeartbeat() does for the legacy path. A lantern does
  // not change parliament because its radio found another gateway: one still
  // reading its parliament off the old gateway keeps that one as its own
  // (models/Device.js).
  if (device && event.gateway_id && device.otbr_id !== event.gateway_id) {
    if (!String(device.parlimen || '').trim() && device.otbr_id) {
      const previous = await Otbr.findOne({
        where: { otbr_id: device.otbr_id },
        attributes: ['parlimen'],
        raw: true,
      }).catch(() => null);
      if (String(previous?.parlimen || '').trim()) device.parlimen = previous.parlimen;
    }
    device.otbr_id = event.gateway_id;
    await device.save();
  }

  const ackCode = normalized.ack_code_label || 'H1';
  const ts_ms = arrivalOf(normalized, receivedAt).getTime();
  const eui64 = device?.eui64 || normalized.eui64 || (isZigbee ? null : identity);
  const nodeId = device?.node_id || identity;
  const legacy = legacyTelemetryFields(normalized);

  const lanternId = device?.lantern_id || hint?.lantern_id || null;
  const groupId = device?.group_id || hint?.group_id || null;

  const evaluated = await evaluateAndPersistStreetlightHeartbeat(
    {
      ...legacy,
      canonical_v2: normalized,
      data_source: 'CANONICAL_HEARTBEAT_V1',
      lantern_id: lanternId,
      group_id: groupId,
      ...(device?.parlimen || hint?.parlimen
        ? { parlimen: device?.parlimen || hint.parlimen }
        : {}),
      eui64,
      node_id: nodeId,
      ack_code: ackCode,
      isOnline: true,
      ts_ms,
    },
    { io: socket, now: receivedAt },
  );

  const powerState = await evaluateAndPersistPowerLoss(
    {
      ...legacy,
      raw_status: ackCode,
      ack_code: ackCode,
      availability_status: evaluated.availability_status,
      lantern_id: lanternId,
      group_id: groupId,
      eui64,
      node_id: nodeId,
      isOnline: true,
      ts_ms,
    },
    { io: socket, now: receivedAt },
  );

  const merged = { ...evaluated, ...powerState };

  // Blackout groups (blackoutClusterService): a power-cut message may join
  // other lanterns into one group, and mains back on a group's lantern counts
  // towards ending it. Its own try: grouping must never cost the reading.
  try {
    const clusterIdentity = String(lanternId || eui64 || nodeId || '')
      .trim()
      .toUpperCase();
    // The reading's arrival in Kafka, not our handling of it: behind the 19 Oct
    // backlog a 06:13 cut handled at 10:00 was dated 10:00 (inside the day, so
    // "expected") and six morning blackout groups never formed.
    const clusterAt = arrivalOf(normalized, receivedAt);
    if (ackCode === 'E2') {
      await recordPowerCut(
        {
          identityKey: clusterIdentity,
          nodeId,
          lanternId,
          groupId,
          gateway: event.gateway_id || device?.otbr_id || null,
          lat: device?.lat ?? null,
          lon: device?.lon ?? null,
          sourceTimestamp: normalized.source_timestamp,
          receivedAt: clusterAt,
          profileInput: { eui64, lantern_id: lanternId, node_id: nodeId, group_id: groupId },
        },
        { now: clusterAt, io: socket },
      );
    } else {
      await recordMainsReading(
        {
          identityKey: clusterIdentity,
          vrms: normalized.vrms,
          gateway: event.gateway_id || device?.otbr_id || null,
        },
        { now: clusterAt, io: socket },
      );
    }
  } catch (clusterError) {
    console.warn('[blackout-cluster] grouping failed:', clusterError.message);
  }

  const payload = {
    ...legacy,
    eui64,
    node_id: nodeId,
    otbr_id: event.gateway_id ?? null,
    ts_ms,
    lat: device?.lat ?? null,
    lon: device?.lon ?? null,
    ack_code: ackCode,
    ...merged,
  };

  // A node with no Device row is still fully classified above -- its verdict
  // lands in streetlight_rule_states / canonical_node_observations, which is
  // what the V2 live map reads. It is only kept out of the legacy heartbeat
  // tables, whose node_id column is meant to name a commissioned device.
  //
  // No 'heartbeat' emit either: the client merges that event into its device
  // collection cache, which by definition holds no row for these identities,
  // so every message would be dropped after growing the client's pending-update
  // maps by one more never-matched key. Their rule state still reaches the map
  // through 'streetlight:classification-update', which evaluateAndPersist...
  // already emitted above -- and only when the classification actually changed.
  const notice = {
    identities: [identity, nodeId, lanternId, eui64],
    gatewayId: event.gateway_id || null,
    receivedAt,
    sourceTimestamp: normalized.source_timestamp,
  };
  if (!device) {
    emitKafkaHeartbeatNotice(notice);
    return { outcome: 'evaluated_without_device', evaluated, powerState };
  }

  // The night figures and the night replay time legacy rows by created_at.
  // Stamped with this consumer's clock, a reading delivered behind a backlog
  // moved hours later (across 19:00/07:00), and a Kafka redelivery after a
  // restart was a second row at a new time. The arrival time puts the reading
  // in its own night, and a redelivery repeats it exactly. Kept off the
  // socket payload: the client spreads that onto its device rows.
  await saveHeartbeat({ ...payload, created_at: arrivalOf(normalized, receivedAt) });

  await LatestHeartbeat.upsert({
    node_id: nodeId,
    status: ackCode,
    ack_code: ackCode,
    brightness: normalized.brightness_percent ?? null,
    vrms: normalized.vrms ?? null,
    irms: normalized.irms ?? null,
    pwr: normalized.power_w ?? null,
    pf: normalized.pf ?? null,
    lat: device.lat ?? null,
    lon: device.lon ?? null,
    reported_time: normalized.device_timestamp_raw ?? null,
    ts_ms,
    gps_timefix: normalized.gps_timefix ?? null,
    auto_profile: normalized.auto_profile ?? null,
    lantern_status: merged.lantern_status,
    lantern_fault: merged.lantern_fault,
    lantern_warning: merged.lantern_warning,
    lantern_fault_code: merged.lantern_fault_code,
    lantern_fault_label: merged.lantern_fault_label,
    lantern_fault_status: merged.lantern_fault_status,
    lantern_expected_pwm: merged.lantern_expected_pwm,
    lantern_expected_state: merged.lantern_expected_state,
    lantern_actual_state: merged.lantern_actual_state,
    availability_status: merged.availability_status,
    lantern_fault_reason: merged.lantern_fault_reason,
    mains_status: merged.mains_status,
    power_loss_status: merged.power_loss_status,
    power_loss_reason: merged.power_loss_reason,
    blackout_status: merged.blackout_status,
    blackout_group_id: merged.blackout_group_id,
    blackout_incident_id: merged.blackout_incident_id,
  });

  let status_counts_24h = null;
  try {
    status_counts_24h = await queryStatusSummaryForAliases([identity, eui64, nodeId]);
  } catch (err) {
    console.error(`[canonical-heartbeat] status summary failed for ${identity}:`, err.message);
  }

  if (socket) socket.emit('heartbeat', { ...payload, status_counts_24h });
  emitKafkaHeartbeatNotice(notice);
  return { outcome: 'evaluated_with_device', evaluated, powerState };
}

// node-otbr — mirrors handleOtbrSelfHeartbeat() in mqttHandler.js. Deliberately
// does NOT touch LatestHeartbeat or emit 'heartbeat' — OTBR gateways aren't
// devices/lanterns; they get their own table (Otbr) and socket event.
async function handleOtbrHeartbeat(event, normalized, receivedAt) {
  const otbrId = event.gateway_id;
  const eui64 = normHex(event.eui64 || event.device_identity?.value);

  if (!otbrId) return 'skipped_identity';

  let otbr = await Otbr.findOne({ where: { otbr_id: otbrId } });
  if (!otbr && eui64) {
    [otbr] = await Otbr.findOrCreate({
      where: { otbr_id: otbrId },
      defaults: {
        otbr_id: otbrId,
        otbr_type: 'NODE_OTBR',
        eui64,
        online: true,
        last_seen_at: receivedAt,
      },
    });
  }
  if (!otbr) return 'skipped_identity';

  const ackCode = normalized.ack_code_label || 'H1';
  const arrivedAt = arrivalOf(normalized, receivedAt);
  const ts_ms = arrivedAt.getTime();
  const legacy = legacyTelemetryFields(normalized);

  const evaluated = await evaluateAndPersistStreetlightHeartbeat(
    {
      ...legacy,
      canonical_v2: normalized,
      data_source: 'CANONICAL_HEARTBEAT_V1',
      lantern_id: otbr.lantern_id || null,
      group_id: otbr.group_id || null,
      eui64,
      node_id: otbr.eui64 || eui64,
      otbr_id: otbrId,
      ack_code: ackCode,
      isOnline: true,
      ts_ms,
    },
    { io: socket, now: receivedAt },
  );

  const powerState = await evaluateAndPersistPowerLoss(
    {
      ...legacy,
      raw_status: ackCode,
      ack_code: ackCode,
      availability_status: evaluated.availability_status,
      lantern_id: otbr.lantern_id || null,
      group_id: otbr.group_id || null,
      eui64,
      node_id: otbr.eui64 || eui64,
      isOnline: true,
      ts_ms,
    },
    { io: socket, now: receivedAt },
  );

  const heartbeatSnapshot = { ...normalized, ...evaluated, ...powerState };

  await otbr.update({
    online: true,
    last_seen_at: arrivedAt,
    dataset: {
      ...(otbr.dataset || {}),
      last_self_heartbeat: heartbeatSnapshot,
      last_self_heartbeat_at: arrivedAt.toISOString(),
      last_self_heartbeat_source: 'CANONICAL_HEARTBEAT_V1',
    },
  });

  if (socket) {
    socket.emit('otbr_self_heartbeat_update', {
      otbr_id: otbrId,
      eui64,
      online: true,
      last_seen_at: arrivedAt.toISOString(),
      ack_code: ackCode,
      status: ackCode,
      heartbeat: heartbeatSnapshot,
    });
  }
  return 'otbr';
}

// Record one message's outcome. `received` is incremented here, together with
// the outcome, rather than when the message arrives: the handlers await the
// database, so counting on arrival left a window in which the reporter could
// fire, print (and clear) `received` before that message's own outcome landed.
// The orphaned outcome then survived into a later minute and was printed
// against an unrelated message -- producing lines like `received=1 device=1
// otbr=1`, which is one message counted as two different things.
function recordOutcome(outcome) {
  stats.received += 1;
  if (outcome && outcome in stats) stats[outcome] += 1;
}

// One line per minute instead of one per message: the stream runs at fleet
// rate, so per-message logging would bury every other service's output.
function startStatsReporter() {
  if (statsTimer) return;
  statsTimer = setInterval(() => {
    // Snapshot and clear in one synchronous step, so nothing counted during
    // this tick's logging is lost, and a quiet minute cannot carry stale
    // counters forward. Silence stays silent: nothing is printed when idle,
    // but the counters are still reset.
    const snapshot = { ...stats };
    Object.keys(stats).forEach((key) => {
      stats[key] = 0;
    });
    if (snapshot.received === 0) return;
    console.log(
      `[canonical-heartbeat] 60s: received=${snapshot.received} ` +
        `device=${snapshot.evaluated_with_device} ` +
        `rules_only=${snapshot.evaluated_without_device} ` +
        `otbr=${snapshot.otbr} ` +
        `no_device_skipped=${snapshot.skipped_no_device} ` +
        `no_identity=${snapshot.skipped_identity} ` +
        `bad_schema=${snapshot.skipped_schema} ` +
        `parse_not_ok=${snapshot.parse_not_ok} ` +
        `failed=${snapshot.failed} ` +
        `lag_max=${Math.round(snapshot.lag_max_ms / 1000)}s`,
    );
    if (snapshot.lag_over_5min > 0) {
      console.warn(
        `[canonical-heartbeat] falling behind: ${snapshot.lag_over_5min} messages this minute ` +
          `waited over ${LATE_DELIVERY_MS / 60000} min in Kafka (longest ${Math.round(snapshot.lag_max_ms / 60000)} min)`,
      );
    }
  }, 60_000);
  statsTimer.unref?.();
}

export function canonicalHeartbeatStats() {
  return { ...stats };
}

export function isCanonicalHeartbeatEvent(event) {
  return Boolean(event) && event.schema_version === 1 && event.event_type === 'node.heartbeat';
}

// Everything after the Kafka read: normalize -> per-class handler. Shared with
// the heartbeat simulator (services/heartbeatSimulationService.js), so a
// simulated message cannot take a different path from a real one. Throws on a
// handler failure; handleMessage counts that, the simulator reports it.
export async function processCanonicalHeartbeatEvent(
  event,
  { kafkaTimestampMs, receivedAt = new Date(), topic = CANONICAL_TOPIC, identityHint = null } = {},
) {
  const normalized = normalizeCanonicalHeartbeatV1(event, {
    kafkaTimestampMs,
    receivedAt,
    topic,
  });
  try {
    const result =
      event.node_class === 'node-otbr'
        ? { outcome: await handleOtbrHeartbeat(event, normalized, receivedAt) }
        : await handleDeviceHeartbeat(event, normalized, receivedAt, identityHint);
    return { ...result, normalized };
  } catch (error) {
    error.normalized = normalized;
    throw error;
  }
}

async function handleMessage({ topic, message }) {
  const receivedAt = new Date();
  const lagMs = receivedAt.getTime() - Number(message.timestamp);
  if (Number.isFinite(lagMs)) {
    stats.lag_max_ms = Math.max(stats.lag_max_ms, lagMs);
    if (lagMs > LATE_DELIVERY_MS) stats.lag_over_5min += 1;
  }
  let event;
  try {
    event = JSON.parse(message.value?.toString() || '{}');
  } catch {
    recordOutcome('skipped_schema');
    return;
  }

  if (!isCanonicalHeartbeatEvent(event)) {
    recordOutcome('skipped_schema');
    return;
  }

  let normalized = null;
  try {
    const result = await processCanonicalHeartbeatEvent(event, {
      kafkaTimestampMs: Number(message.timestamp),
      receivedAt,
      topic,
    });
    normalized = result.normalized;
    recordOutcome(result.outcome);
  } catch (error) {
    normalized = error.normalized ?? null;
    recordOutcome('failed');
    console.error('[canonical-heartbeat] handling failed:', error.message);
  }
  // Counted alongside the outcome, never instead of it: a message can be both
  // handled and unparseable, so this is not an outcome of its own.
  if (normalized && !normalized.parse_ok) stats.parse_not_ok += 1;
}

// The ingestion stack is owned by another team and restarts on its own
// schedule; our API may also boot before it is reachable. Neither may leave
// this consumer permanently dead, because the failure is silent -- heartbeats
// simply stop being classified and the map quietly falls back to the 15-minute
// SELMOS poll with nothing in the logs after the initial error.
//
// So connection is supervised rather than attempted once: a failed start and a
// non-recoverable crash both schedule another attempt, backing off to at most
// RETRY_MAX_MS so a long outage costs one log line a minute instead of a tight
// reconnect loop.
const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 60_000;
let retryAttempt = 0;
let retryTimer = null;
let stopped = false;
let connecting = false;

function scheduleReconnect(reason) {
  if (stopped || retryTimer || connecting) return;
  const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** retryAttempt);
  retryAttempt += 1;
  console.warn(`[canonical-heartbeat] ${reason} — reconnecting in ${Math.round(delay / 1000)}s`);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void connectConsumer();
  }, delay);
  retryTimer.unref?.();
}

async function connectConsumer() {
  if (stopped || connecting) return;
  connecting = true;
  const instance = ingestionKafka.consumer({ groupId: CANONICAL_GROUP_ID });
  consumer = instance;

  try {
    // kafkajs retries retriable errors itself and re-runs the consumer. It is
    // the restart:false crashes (bad config, unresolvable host, a fatal group
    // error) that end the consumer for good, so only those are ours to retry.
    instance.on(instance.events.CRASH, ({ payload } = {}) => {
      if (payload?.restart) return;
      if (consumer !== instance) return;
      consumer = null;
      void instance.disconnect().catch(() => {});
      scheduleReconnect(`consumer crashed: ${payload?.error?.message || 'unknown error'}`);
    });

    await instance.connect();
    await instance.subscribe({ topic: CANONICAL_TOPIC, fromBeginning: false });
    // Commit progress every 5 s or 100 messages, not only when a whole fetched
    // batch is done: behind a backlog a batch is ~2,000 messages a partition,
    // so a restart replayed (and duplicated) everything since the last batch.
    await instance.run({
      eachMessage: handleMessage,
      partitionsConsumedConcurrently: CANONICAL_CONCURRENCY,
      autoCommitInterval: 5000,
      autoCommitThreshold: 100,
    });

    retryAttempt = 0;
    startStatsReporter();
    console.log(
      `[canonical-heartbeat] consumer started (topic=${CANONICAL_TOPIC}, concurrency=${CANONICAL_CONCURRENCY}, ` +
        `group=${CANONICAL_GROUP_ID}, require_device=${REQUIRE_DEVICE})`,
    );
  } catch (error) {
    if (consumer === instance) consumer = null;
    try {
      await instance.disconnect();
    } catch {
      // preserve the original failure
    }
    connecting = false;
    scheduleReconnect(`initialization failed: ${error.message}`);
    return;
  }
  connecting = false;
}

export async function startCanonicalHeartbeatConsumer(io = null) {
  if (observerStarted) return;
  observerStarted = true;
  stopped = false;
  socket = io;
  // Deliberately not awaited by the caller's critical path: a broker that is
  // slow or down must delay heartbeats, never server startup.
  await connectConsumer();
}

export async function stopCanonicalHeartbeatConsumer() {
  stopped = true;
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (statsTimer) {
    clearInterval(statsTimer);
    statsTimer = null;
  }
  const instance = consumer;
  consumer = null;
  observerStarted = false;
  retryAttempt = 0;
  await instance?.disconnect();
}
