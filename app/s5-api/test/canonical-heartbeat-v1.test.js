import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifyStreetlightV2,
  evaluationClock,
  normalizeCanonicalHeartbeatV1,
  reduceRuleLifecycle,
  streetlightConfigForSource,
} from '../src/services/streetlightRuleEngineV2.js';

// Verbatim event captured from s5.telemetry.heartbeat.v1 on the running
// light-vision-iot-ingestion stack, alongside its Kafka CreateTime.
const ZIGBEE_EVENT = {
  schema_version: 1,
  event_type: 'node.heartbeat',
  event_id: 's3-gw-01:8E85:10196',
  gateway_id: 's3-gw-01',
  device_identity: { type: 'node_id', value: '8E85' },
  node_id: '8E85',
  eui64: null,
  node_class: 'node-zigbee',
  transport: 'zigbee',
  ack_code: 'H1',
  msg_id: '10196',
  device_timestamp: '13-23:10:28',
  telemetry: {
    voltage_v: 244.36,
    current_a: 0.737,
    power_w: 173,
    power_factor: 0.979,
    dc_voltage_v: 4.918,
    brightness_pct: null,
  },
  status: {
    siv: '11',
    hdop: '9',
    gps_timefix: 3,
    ac_status: 1,
    ac_present: 1,
    zcd: 1,
    vsensor: 1,
    off_ctrl: 1,
    on_ctrl: 1,
    dim_ctrl: 0,
    auto_profile: 1,
    ctrl_mode: 0,
    lamp_ctrl: 1,
    queue_msg: 0,
  },
  source: {
    topic_family: 'node_zigbee_relayed_heartbeat',
    legacy_topic: false,
    protocol_variant: 's3-zigbee-expanded',
  },
};
const ZIGBEE_KAFKA_MS = Date.parse('2026-09-13T23:11:00.000Z');

const FTD_EVENT = {
  schema_version: 1,
  event_type: 'node.heartbeat',
  event_id: 'sripetaling01:404CCAFFFE57AD90:23308',
  gateway_id: 'sripetaling01',
  device_identity: { type: 'eui64', value: '404CCAFFFE57AD90' },
  node_id: null,
  eui64: '404CCAFFFE57AD90',
  node_class: 'node-ftd',
  transport: 'openthread',
  ack_code: 'H1',
  msg_id: '23308',
  device_timestamp: '13-23:09:58',
  telemetry: {
    voltage_v: 247.03,
    current_a: 0.003,
    power_w: 0,
    power_factor: 0.012,
    dc_voltage_v: 4.89,
    brightness_pct: 0,
  },
  status: {
    siv: '4',
    hdop: '6',
    gps_timefix: 3,
    ac_status: 1,
    ac_present: 1,
    zcd: 1,
    vsensor: 1,
    off_ctrl: 1,
    on_ctrl: 0,
    dim_ctrl: 0,
    auto_profile: 0,
    ctrl_mode: 0,
    lamp_ctrl: 0,
    queue_msg: 0,
  },
  source: { topic_family: 'node_ftd_relayed_heartbeat', legacy_topic: false },
};

test('maps the nested canonical envelope onto the flat observation vocabulary', () => {
  const observation = normalizeCanonicalHeartbeatV1(ZIGBEE_EVENT, {
    kafkaTimestampMs: ZIGBEE_KAFKA_MS,
    topic: 's5.telemetry.heartbeat.v1',
  });

  assert.equal(observation.parse_ok, true);
  assert.deepEqual(observation.parse_errors, []);
  assert.equal(observation.data_source, 'CANONICAL_HEARTBEAT_V1');
  assert.equal(observation.vrms, 244.36);
  assert.equal(observation.irms, 0.737);
  assert.equal(observation.power_w, 173);
  assert.equal(observation.pf, 0.979);
  assert.equal(observation.dc_v, 4.918);
  assert.equal(observation.zcd, 1);
  assert.equal(observation.lamp_ctrl, 1);
  assert.equal(observation.auto_profile, 1);
  assert.equal(observation.queue_msg, 0);
  assert.equal(observation.siv, '11');
  assert.equal(observation.message_id, '10196');
  assert.equal(observation.ack_code_label, 'H1');
  assert.equal(observation.ack_code_meaning, 'Server polling');
});

test('reads a zigbee device clock as UTC', () => {
  const observation = normalizeCanonicalHeartbeatV1(ZIGBEE_EVENT, {
    kafkaTimestampMs: ZIGBEE_KAFKA_MS,
  });
  // Treating "13-23:10:28" as Asia/Kuala_Lumpur would land on
  // 2026-09-13T15:10:28Z -- eight hours before the transport timestamp, and
  // far enough back that qualityFor would hold every reading as STALE.
  assert.equal(observation.source_timestamp, '2026-09-13T23:10:28.000Z');
  assert.equal(observation.source_context.timestamp_source, 'device');
  assert.equal(observation.source_context.timestamp_offset_minutes, 0);
});

test('reads an openthread device clock as Malaysia local', () => {
  // Measured on the live stream: node-ftd and node-otbr stamp MYT while
  // node-zigbee stamps UTC. Read as UTC, this reading would sit 8h in the
  // future, and qualityFor rejects any future-dated observation outright --
  // muting the entire natively-commissioned fleet.
  const kafkaMs = Date.parse('2026-09-13T21:14:03.000Z');
  const observation = normalizeCanonicalHeartbeatV1(
    { ...FTD_EVENT, device_timestamp: '14-05:13:48' },
    { kafkaTimestampMs: kafkaMs },
  );
  assert.equal(observation.source_timestamp, '2026-09-13T21:13:48.000Z');
  assert.equal(observation.source_context.timestamp_source, 'device');
  assert.equal(observation.source_context.timestamp_offset_minutes, 480);
});

test('picks the zone convention closest to transport time, per message', () => {
  // Same wall-clock string, two transports, one stream: whichever convention
  // lands nearest the Kafka timestamp is the one the device meant.
  const asUtc = normalizeCanonicalHeartbeatV1(
    { ...ZIGBEE_EVENT, device_timestamp: '14-05:13:48' },
    { kafkaTimestampMs: Date.parse('2026-09-14T05:14:00.000Z') },
  );
  assert.equal(asUtc.source_context.timestamp_offset_minutes, 0);

  const asMyt = normalizeCanonicalHeartbeatV1(
    { ...ZIGBEE_EVENT, device_timestamp: '14-05:13:48' },
    { kafkaTimestampMs: Date.parse('2026-09-13T21:14:00.000Z') },
  );
  assert.equal(asMyt.source_context.timestamp_offset_minutes, 480);
});

test('never emits a future-dated source_timestamp', () => {
  // qualityFor holds anything ahead of `now` as STALE, so a fast device clock
  // would silently mute the node. Transport time is the safer reading.
  const kafkaMs = Date.parse('2026-09-13T23:12:00.000Z');
  const observation = normalizeCanonicalHeartbeatV1(
    { ...ZIGBEE_EVENT, device_timestamp: '13-23:40:00' },
    { kafkaTimestampMs: kafkaMs },
  );
  assert.ok(
    Date.parse(observation.source_timestamp) <= kafkaMs,
    'source_timestamp must never be ahead of the transport timestamp',
  );
  assert.equal(observation.source_context.timestamp_source, 'transport');
});

test('takes identity from device_identity when node_id is null (openthread classes)', () => {
  const observation = normalizeCanonicalHeartbeatV1(FTD_EVENT, {
    kafkaTimestampMs: Date.parse('2026-09-13T23:10:30.000Z'),
  });
  assert.equal(observation.node_id, '404CCAFFFE57AD90');
  assert.equal(observation.eui64, '404CCAFFFE57AD90');
  // Zigbee is the mirror case: node_id set, eui64 null.
  const zigbee = normalizeCanonicalHeartbeatV1(ZIGBEE_EVENT, { kafkaTimestampMs: ZIGBEE_KAFKA_MS });
  assert.equal(zigbee.node_id, '8E85');
  assert.equal(zigbee.eui64, null);
});

test('rolls the reconstructed month back across a month boundary', () => {
  const observation = normalizeCanonicalHeartbeatV1(
    { ...ZIGBEE_EVENT, device_timestamp: '31-23:50:00' },
    { kafkaTimestampMs: Date.parse('2026-09-01T00:05:00.000Z') },
  );
  assert.equal(observation.source_timestamp, '2026-08-31T23:50:00.000Z');
});

test('rolls back across a year boundary', () => {
  // The realistic direction: relay lag means the device clock trails the
  // transport timestamp, so just after midnight on Jan 1 the device is still
  // reporting Dec 31.
  const observation = normalizeCanonicalHeartbeatV1(
    { ...ZIGBEE_EVENT, device_timestamp: '31-23:58:00' },
    { kafkaTimestampMs: Date.parse('2027-01-01T00:02:00.000Z') },
  );
  assert.equal(observation.source_timestamp, '2026-12-31T23:58:00.000Z');
});

test('rolls forward across a year boundary within the clock-jitter allowance', () => {
  const observation = normalizeCanonicalHeartbeatV1(
    { ...ZIGBEE_EVENT, device_timestamp: '01-00:00:30' },
    { kafkaTimestampMs: Date.parse('2026-12-31T23:59:30.000Z') },
  );
  assert.equal(observation.source_timestamp, '2027-01-01T00:00:30.000Z');
  assert.equal(observation.source_context.timestamp_source, 'device');
});

test('never reconstructs a day the anchor month does not have', () => {
  // 2026 is not a leap year, so Date.UTC(2026, 1, 29, 11, 50) silently rolls
  // to March 1 11:50 -- ten minutes from this anchor, i.e. close enough to be
  // picked as the best candidate. Without the day-preservation check the
  // evaluator would be told the device reported March 1 when it said day 29.
  const observation = normalizeCanonicalHeartbeatV1(
    { ...ZIGBEE_EVENT, device_timestamp: '29-11:50:00' },
    { kafkaTimestampMs: Date.parse('2026-03-01T12:00:00.000Z') },
  );
  assert.notEqual(observation.source_timestamp, '2026-03-01T11:50:00.000Z');
  // Every in-range candidate is rejected, so this falls back to transport time.
  assert.equal(observation.source_context.timestamp_source, 'transport');
});

test('a reconstructed timestamp always keeps the day the device reported', () => {
  for (const day of ['01', '09', '15', '28', '30', '31']) {
    for (const anchor of ['2026-01-15', '2026-02-27', '2026-03-01', '2026-12-31']) {
      const observation = normalizeCanonicalHeartbeatV1(
        { ...ZIGBEE_EVENT, device_timestamp: `${day}-11:50:00` },
        { kafkaTimestampMs: Date.parse(`${anchor}T12:00:00.000Z`) },
      );
      if (observation.source_context.timestamp_source !== 'device') continue;
      assert.equal(
        new Date(observation.source_timestamp).getUTCDate(),
        Number(day),
        `device day ${day} anchored at ${anchor} was reconstructed onto another day`,
      );
    }
  }
});

test('falls back to transport time when a power cut has wiped the device clock', () => {
  // Observed on the live stream: E2 heartbeats carry "00-00:00:00" because the
  // controller lost its clock with the mains. Day 0 is not a date, but this is
  // the single most important event to classify -- it must not be dropped.
  const kafkaMs = Date.parse('2026-09-13T23:12:00.000Z');
  const observation = normalizeCanonicalHeartbeatV1(
    {
      ...FTD_EVENT,
      ack_code: 'E2',
      device_timestamp: '00-00:00:00',
      telemetry: { ...FTD_EVENT.telemetry, voltage_v: 2.48, current_a: 0.019, power_w: 0 },
      status: { ...FTD_EVENT.status, zcd: 0, ac_status: 0 },
    },
    { kafkaTimestampMs: kafkaMs },
  );

  assert.equal(observation.source_timestamp, '2026-09-13T23:12:00.000Z');
  assert.equal(observation.source_context.timestamp_source, 'transport');
  assert.equal(observation.device_timestamp_raw, '00-00:00:00');
  assert.equal(
    observation.parse_ok,
    true,
    'a lost device clock must not make the reading unclassifiable',
  );
});

test('ignores a device clock that is days away from the transport timestamp', () => {
  const kafkaMs = Date.parse('2026-09-13T23:12:00.000Z');
  const observation = normalizeCanonicalHeartbeatV1(
    { ...ZIGBEE_EVENT, device_timestamp: '05-04:00:00' },
    { kafkaTimestampMs: kafkaMs },
  );
  assert.equal(observation.source_timestamp, '2026-09-13T23:12:00.000Z');
  assert.equal(observation.source_context.timestamp_source, 'transport');
});

test('exempts zcd from required fields only on an explicit power-cut ack', () => {
  const kafkaMs = Date.parse('2026-09-13T23:12:00.000Z');
  const powerCut = normalizeCanonicalHeartbeatV1(
    {
      ...FTD_EVENT,
      ack_code: 'E2',
      status: { ...FTD_EVENT.status, zcd: null },
    },
    { kafkaTimestampMs: kafkaMs },
  );
  assert.equal(powerCut.parse_ok, true);

  const routine = normalizeCanonicalHeartbeatV1(
    {
      ...FTD_EVENT,
      ack_code: 'H1',
      status: { ...FTD_EVENT.status, zcd: null },
    },
    { kafkaTimestampMs: kafkaMs },
  );
  assert.equal(routine.parse_ok, false);
  assert.deepEqual(routine.parse_errors, ['missing_or_invalid:zcd']);
});

test('flags missing measurements instead of classifying on them', () => {
  const observation = normalizeCanonicalHeartbeatV1(
    {
      ...ZIGBEE_EVENT,
      telemetry: { ...ZIGBEE_EVENT.telemetry, voltage_v: null, power_w: null },
    },
    { kafkaTimestampMs: ZIGBEE_KAFKA_MS },
  );
  assert.equal(observation.parse_ok, false);
  assert.deepEqual(observation.parse_errors, [
    'missing_or_invalid:vrms',
    'missing_or_invalid:power_w',
  ]);
});

test('a live canonical reading reaches the evaluator as VALID and classifiable', () => {
  // End-to-end guard: the point of the reconstruction work above is that a
  // real event off the wire survives qualityFor's staleness gate.
  const receivedAt = new Date('2026-09-13T23:11:05.000Z');
  const observation = normalizeCanonicalHeartbeatV1(ZIGBEE_EVENT, {
    kafkaTimestampMs: ZIGBEE_KAFKA_MS,
    receivedAt,
  });
  const decision = classifyStreetlightV2(
    observation,
    {
      now: receivedAt,
      expected_on: true,
      command_result: { effective_command: 'ON', deterministic: true },
    },
    streetlightConfigForSource('CANONICAL_HEARTBEAT_V1'),
  );
  assert.equal(decision.quality.status, 'VALID');
  assert.equal(decision.quality.classifiable, true);
  assert.equal(decision.data_source, 'CANONICAL_HEARTBEAT_V1');
});

test('CANONICAL_HEARTBEAT_V1 uses the live stale window, not the SELMOS one', () => {
  // The canonical stream is relayed live; it must not inherit the hour-long
  // staleness tolerance that only the 15-minute SELMOS poll needs.
  assert.equal(streetlightConfigForSource('CANONICAL_HEARTBEAT_V1').staleSeconds, 300);
});

test("the ingestion pipeline's own readiness verdict is respected", () => {
  // The normalizer publishes ingestion_state. If it says the telemetry is not
  // ready, classifying on that payload means guessing from data its own
  // producer disowned.
  const notReady = normalizeCanonicalHeartbeatV1(
    { ...ZIGBEE_EVENT, ingestion_state: { telemetry_ready: false, timestamp_ready: true } },
    { kafkaTimestampMs: ZIGBEE_KAFKA_MS },
  );
  assert.equal(notReady.parse_ok, false);
  assert.ok(notReady.parse_errors.includes('ingestion_telemetry_not_ready'));

  const badTimestamp = normalizeCanonicalHeartbeatV1(
    { ...ZIGBEE_EVENT, ingestion_state: { telemetry_ready: true, timestamp_ready: false } },
    { kafkaTimestampMs: ZIGBEE_KAFKA_MS },
  );
  assert.ok(badTimestamp.parse_errors.includes('ingestion_timestamp_not_ready'));
});

test('an absent ingestion_state block is not treated as not-ready', () => {
  // 154 of 51,835 messages on the live topic predate the block. Reading absent
  // as not-ready would hold every one of them.
  const legacy = { ...ZIGBEE_EVENT };
  delete legacy.ingestion_state;
  const observation = normalizeCanonicalHeartbeatV1(legacy, { kafkaTimestampMs: ZIGBEE_KAFKA_MS });
  assert.equal(observation.parse_ok, true);
  assert.deepEqual(observation.parse_errors, []);
});

test('a ready ingestion_state changes nothing', () => {
  const observation = normalizeCanonicalHeartbeatV1(
    { ...ZIGBEE_EVENT, ingestion_state: { telemetry_ready: true, timestamp_ready: true } },
    { kafkaTimestampMs: ZIGBEE_KAFKA_MS },
  );
  assert.equal(observation.parse_ok, true);
});

// 6A33's E2, verbatim from the topic (msg 10204). Taken 19:02:30 MYT, in Kafka
// at 19:02:35, handled by our consumer at 19:14:42 behind a backlog.
const E2_6A33 = {
  schema_version: 1,
  event_type: 'node.heartbeat',
  event_id: 's3-gw-47:6A33:10204',
  gateway_id: 's3-gw-47',
  device_identity: { type: 'node_id', value: '6A33' },
  node_id: '6A33',
  eui64: null,
  node_class: 'node-zigbee',
  transport: 'zigbee',
  ack_code: 'E2',
  msg_id: '10204',
  device_timestamp: '18-11:02:30',
  observed_at: '2026-10-18T11:02:35.468Z',
  telemetry: {
    voltage_v: 16.59,
    current_a: 0.042,
    power_w: 0.4,
    power_factor: 0.781,
    dc_voltage_v: 3.339,
    brightness_pct: null,
  },
  status: {
    siv: '10',
    hdop: '12',
    gps_timefix: 0,
    ac_status: 0,
    ac_present: 0,
    zcd: 1,
    vsensor: 1,
    off_ctrl: 1,
    on_ctrl: 1,
    dim_ctrl: 1,
    auto_profile: 1,
    ctrl_mode: 0,
    lamp_ctrl: 2,
    queue_msg: 0,
  },
  source: {
    topic_family: 'node_zigbee_relayed_heartbeat',
    legacy_topic: false,
    protocol_variant: 's3-zigbee-expanded',
  },
};
const E2_6A33_KAFKA_MS = Date.parse('2026-10-18T11:02:35.472Z');
const E2_6A33_HANDLED = new Date('2026-10-18T11:14:42.659Z');

test('a reading our consumer reaches late is judged as of its arrival in Kafka', () => {
  const observation = normalizeCanonicalHeartbeatV1(E2_6A33, {
    kafkaTimestampMs: E2_6A33_KAFKA_MS,
    receivedAt: E2_6A33_HANDLED,
  });
  assert.equal(
    evaluationClock(observation, E2_6A33_HANDLED).toISOString(),
    '2026-10-18T11:02:35.472Z',
  );
  const decision = classifyStreetlightV2(
    observation,
    {
      now: E2_6A33_HANDLED,
      expected_on: true,
      command_result: { effective_command: 'DIM', deterministic: true },
    },
    streetlightConfigForSource('CANONICAL_HEARTBEAT_V1'),
  );
  assert.equal(decision.quality.status, 'VALID', '12 min in our own queue is not a stale reading');
  assert.equal(decision.primary_rule_id, 'R12');
  assert.equal(decision.as_of, '2026-10-18T11:02:35.472Z');
  assert.equal(decision.evaluated_at, '2026-10-18T11:14:42.659Z');
  // Received is its arrival in Kafka: every Last Seen is dated by it.
  assert.equal(observation.received_at, '2026-10-18T11:02:35.472Z');
  const raised = reduceRuleLifecycle(
    { status: 'RESOLVED', last_source_timestamp: '2026-10-18T10:49:20.000Z' },
    decision,
  );
  assert.equal(raised.active_rule_id, 'R12');
});

test('a reading already old when it reached Kafka is still held as stale', () => {
  const observation = normalizeCanonicalHeartbeatV1(E2_6A33, {
    kafkaTimestampMs: E2_6A33_KAFKA_MS + 10 * 60 * 1000,
    receivedAt: E2_6A33_HANDLED,
  });
  const decision = classifyStreetlightV2(
    observation,
    {
      now: E2_6A33_HANDLED,
      expected_on: true,
      command_result: { effective_command: 'DIM', deterministic: true },
    },
    streetlightConfigForSource('CANONICAL_HEARTBEAT_V1'),
  );
  assert.equal(decision.quality.reason, 'heartbeat_stale');
  assert.equal(decision.primary_rule_id, null);
});

test('without a Kafka time, or with one past now, the clock is now', () => {
  const now = new Date('2026-10-18T11:14:42.000Z');
  assert.equal(evaluationClock({}, now).toISOString(), now.toISOString());
  assert.equal(
    evaluationClock({ transport_timestamp: null }, now).toISOString(),
    now.toISOString(),
  );
  assert.equal(
    evaluationClock({ transport_timestamp: '2026-10-18T11:20:00.000Z' }, now).toISOString(),
    now.toISOString(),
  );
});

test('the day-burner window is judged at the reading, not when a backlog reaches it', () => {
  // Commanded OFF and drawing lamp load at 08:50 MYT (R17: R04 starts after
  // 09:00), handled at 09:30 behind a backlog.
  const lit = {
    ...ZIGBEE_EVENT,
    device_timestamp: '19-00:50:00',
    status: { ...ZIGBEE_EVENT.status, lamp_ctrl: 0, on_ctrl: 0 },
  };
  const handledAt = new Date('2026-10-19T01:30:00.000Z');
  const observation = normalizeCanonicalHeartbeatV1(lit, {
    kafkaTimestampMs: Date.parse('2026-10-19T00:50:05.000Z'),
    receivedAt: handledAt,
  });
  const decision = classifyStreetlightV2(
    observation,
    {
      now: handledAt,
      expected_on: false,
      command_result: { effective_command: 'OFF', deterministic: true },
    },
    streetlightConfigForSource('CANONICAL_HEARTBEAT_V1'),
  );
  assert.equal(decision.quality.status, 'VALID');
  assert.equal(decision.primary_rule_id, 'R17');
});

test('received is never later than our own clock, whatever Kafka stamped', () => {
  const handled = new Date('2026-10-18T11:02:35.000Z');
  const observation = normalizeCanonicalHeartbeatV1(E2_6A33, {
    kafkaTimestampMs: Date.parse('2026-10-18T11:02:40.000Z'),
    receivedAt: handled,
  });
  assert.equal(observation.received_at, handled.toISOString());
});

/*
 * 5 Nov: the ingestion normalizer was down for 22 h, then replayed its backlog.
 * Every message got a fresh CreateTime (08:57 MYT); its source.received_at
 * (when our MQTT ingestion got it) stayed the real time. The reading is dated
 * and judged at that, not at the replay.
 */
test('a reading the normalizer forwarded late keeps its MQTT receive time', () => {
  const ingested = Date.parse('2026-09-13T23:10:29.000Z');
  const replayedAt = ingested + 22 * 60 * 60 * 1000;
  const observation = normalizeCanonicalHeartbeatV1(
    {
      ...ZIGBEE_EVENT,
      source: { ...ZIGBEE_EVENT.source, received_at: new Date(ingested).toISOString() },
    },
    { kafkaTimestampMs: replayedAt, receivedAt: new Date(replayedAt + 1000) },
  );
  assert.equal(observation.received_at, new Date(ingested).toISOString());
  assert.equal(
    observation.source_timestamp,
    '2026-09-13T23:10:28.000Z',
    'the device clock still reads',
  );
  assert.equal(observation.source_context.timestamp_source, 'device');
  assert.equal(observation.ingested_at, new Date(ingested).toISOString());
  assert.equal(
    evaluationClock(observation, new Date(replayedAt + 1000)).toISOString(),
    new Date(ingested).toISOString(),
    'judged at its real arrival, not the replay',
  );
  // A receive time later than the CreateTime is not believed.
  const odd = normalizeCanonicalHeartbeatV1(
    { ...ZIGBEE_EVENT, source: { received_at: new Date(replayedAt + 60_000).toISOString() } },
    { kafkaTimestampMs: replayedAt, receivedAt: new Date(replayedAt + 1000) },
  );
  assert.equal(odd.received_at, new Date(replayedAt).toISOString());
});
