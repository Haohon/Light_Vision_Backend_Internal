import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildSimulatedCanonicalEvent,
  formatDeviceTimestamp,
  isSimulatedEvent,
  markSimulatedEvent,
  restampSimulatedEvent,
  SIMULATION_TOPIC_FAMILY,
  validateSimulatedEvent,
} from '../src/services/heartbeatSimulationEvent.js';
import {
  classifyStreetlightV2,
  normalizeCanonicalHeartbeatV1,
  streetlightConfigForSource,
} from '../src/services/streetlightRuleEngineV2.js';

// Verbatim off s5.telemetry.heartbeat.v1 partition 10, 2026-10-01.
const REAL_S3_EVENT = {
  schema_version: 1,
  event_type: 'node.heartbeat',
  event_id: 's3-gw-01:8E81:10006',
  gateway_id: 's3-gw-01',
  device_identity: { type: 'node_id', value: '8E81' },
  node_id: '8E81',
  eui64: null,
  node_class: 'node-zigbee',
  transport: 'zigbee',
  ack_code: 'H1',
  msg_id: '10006',
  device_timestamp: '30-23:05:01',
  observed_at: '2026-09-30T23:05:02.014Z',
  telemetry: {
    voltage_v: 236.75,
    current_a: 0.783,
    power_w: 179.1,
    power_factor: 0.981,
    dc_voltage_v: 4.919,
    brightness_pct: null,
  },
  status: {
    siv: '10',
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
  data_quality: {
    timestamp_present: true,
    timestamp_format_valid: true,
    voltage_present: true,
    voltage_valid: true,
    current_present: true,
    current_valid: true,
    power_present: true,
    power_valid: true,
    power_factor_present: true,
    power_factor_valid: true,
    dc_voltage_present: true,
    dc_voltage_valid: true,
    brightness_present: false,
    brightness_valid: null,
    common_measurements_complete: true,
    common_measurements_valid: true,
  },
  ingestion_state: { has_measurements: true, telemetry_ready: true, timestamp_ready: true },
  firmware: { version: null, slot: null, state: null, sha256: null },
  source: {
    topic_family: 'node_zigbee_relayed_heartbeat',
    legacy_topic: false,
    protocol_variant: 's3-zigbee-expanded',
    received_at: '2026-09-30T23:05:02.014Z',
  },
};

const LIT_FIELDS = {
  ack_code: 'H1',
  voltage_v: 236.75,
  current_a: 0.783,
  power_w: 179.1,
  power_factor: 0.981,
  dc_voltage_v: 4.919,
  siv: '10',
  hdop: '9',
  gps_timefix: 3,
  ac_status: 1,
  zcd: 1,
  vsensor: 1,
  off_ctrl: 1,
  on_ctrl: 1,
  dim_ctrl: 0,
  auto_profile: 1,
  ctrl_mode: 0,
  lamp_ctrl: 1,
  queue_msg: 0,
};

// 07:05 Malaysia time on 1 Oct -- a dark-hours reading, as in the sample.
const READING_MS = Date.parse('2026-09-30T23:05:01.000Z');

test('a simulated heartbeat has the s3 gateway envelope, key for key', () => {
  const event = buildSimulatedCanonicalEvent({
    nodeId: '8e81',
    fields: LIT_FIELDS,
    readingMs: READING_MS,
    gatewayId: 's3-gw-01',
    msgId: '10006',
  });
  assert.deepEqual(Object.keys(event), [...Object.keys(REAL_S3_EVENT)]);
  assert.deepEqual(Object.keys(event.telemetry), Object.keys(REAL_S3_EVENT.telemetry));
  assert.deepEqual(Object.keys(event.status), Object.keys(REAL_S3_EVENT.status));
  assert.deepEqual(Object.keys(event.data_quality), Object.keys(REAL_S3_EVENT.data_quality));
  assert.deepEqual(event.telemetry, REAL_S3_EVENT.telemetry);
  assert.deepEqual(event.status, REAL_S3_EVENT.status);
  assert.deepEqual(event.data_quality, REAL_S3_EVENT.data_quality);
  assert.deepEqual(event.ingestion_state, REAL_S3_EVENT.ingestion_state);
  assert.equal(event.event_id, 's3-gw-01:8E81:10006');
  assert.equal(event.node_id, '8E81');
  assert.equal(event.device_timestamp, '30-23:05:01');
});

test('the only difference from a real message is the simulated source', () => {
  const event = buildSimulatedCanonicalEvent({
    nodeId: '8E81',
    fields: LIT_FIELDS,
    readingMs: READING_MS,
  });
  assert.equal(event.source.topic_family, SIMULATION_TOPIC_FAMILY);
  assert.equal(event.source.simulated, true);
  assert.equal(isSimulatedEvent(event), true);
  assert.equal(isSimulatedEvent(REAL_S3_EVENT), false);
});

test('the Kafka normalizer reads a simulated heartbeat like a real one', () => {
  const readingMs = Date.parse('2026-10-01T02:13:03.000Z');
  const event = buildSimulatedCanonicalEvent({ nodeId: '990E', fields: LIT_FIELDS, readingMs });
  const observation = normalizeCanonicalHeartbeatV1(event, { kafkaTimestampMs: readingMs + 800 });
  assert.equal(observation.parse_ok, true);
  assert.deepEqual(observation.parse_errors, []);
  assert.equal(observation.node_id, '990E');
  assert.equal(observation.source_timestamp, '2026-10-01T02:13:03.000Z');
  assert.equal(observation.source_context.timestamp_source, 'device');
  // node-zigbee stamps UTC.
  assert.equal(observation.source_context.timestamp_offset_minutes, 0);
  assert.equal(observation.vrms, 236.75);
  assert.equal(observation.lamp_ctrl, 1);
});

test('a lost clock ships 00-00:00:00 and falls back to transport time', () => {
  const readingMs = Date.parse('2026-10-01T12:00:00.000Z');
  const event = buildSimulatedCanonicalEvent({
    nodeId: '990E',
    fields: { ...LIT_FIELDS, ack_code: 'E2', voltage_v: 0, power_w: 0, ac_status: 0, zcd: 0 },
    readingMs,
    clockLost: true,
  });
  assert.equal(event.device_timestamp, '00-00:00:00');
  const observation = normalizeCanonicalHeartbeatV1(event, { kafkaTimestampMs: readingMs });
  assert.equal(observation.parse_ok, true);
  assert.equal(observation.source_context.timestamp_source, 'transport');
  assert.equal(observation.source_timestamp, '2026-10-01T12:00:00.000Z');
});

test('a blank required reading is refused by ingestion, as upstream would', () => {
  const event = buildSimulatedCanonicalEvent({
    nodeId: '990E',
    fields: { ...LIT_FIELDS, power_w: '' },
    readingMs: READING_MS,
  });
  assert.equal(event.telemetry.power_w, null);
  assert.equal(event.ingestion_state.telemetry_ready, false);
  const observation = normalizeCanonicalHeartbeatV1(event, { kafkaTimestampMs: READING_MS });
  assert.equal(observation.parse_ok, false);
});

test('formats the device clock as DD-HH:MM:SS in UTC', () => {
  assert.equal(formatDeviceTimestamp(Date.parse('2026-10-01T02:03:04.900Z')), '01-02:03:04');
});

test('a pasted message is checked before anything runs', () => {
  assert.deepEqual(validateSimulatedEvent(REAL_S3_EVENT, '8E81'), []);
  assert.match(validateSimulatedEvent(REAL_S3_EVENT, '990E').join(' '), /node 8E81.*990E/);
  assert.match(
    validateSimulatedEvent({ ...REAL_S3_EVENT, node_class: 'node-otbr' }, '8E81').join(' '),
    /node_class/,
  );
  assert.match(
    validateSimulatedEvent({ ...REAL_S3_EVENT, schema_version: 2 }, '8E81').join(' '),
    /schema_version/,
  );
  assert.deepEqual(validateSimulatedEvent([], '8E81'), ['The message must be a JSON object.']);
});

test('marking a pasted real message keeps every reading in it', () => {
  const marked = markSimulatedEvent(REAL_S3_EVENT);
  assert.deepEqual(marked.telemetry, REAL_S3_EVENT.telemetry);
  assert.equal(marked.source.protocol_variant, 's3-zigbee-expanded');
  assert.equal(marked.source.simulated, true);
  assert.equal(REAL_S3_EVENT.source.simulated, undefined, 'the original is not mutated');
});

// The engine's verdicts on simulated messages, judged exactly as the live
// path would (command from the reported lamp_ctrl, canonical stale window).
function judge(
  fields,
  { expectedOn, ageSeconds = 0, nowMs = Date.parse('2026-10-01T14:00:00.000Z') } = {},
) {
  const readingMs = nowMs - ageSeconds * 1000;
  const event = buildSimulatedCanonicalEvent({ nodeId: '990E', fields, readingMs });
  // Published now, as the simulator does: the age is the reading's on arrival.
  const observation = normalizeCanonicalHeartbeatV1(event, {
    kafkaTimestampMs: nowMs,
    receivedAt: new Date(nowMs),
  });
  const lamp = observation.lamp_ctrl;
  return classifyStreetlightV2(
    observation,
    {
      identity_key: '990E',
      expected_on: expectedOn,
      command_result: {
        effective_command: lamp === 0 ? 'OFF' : lamp === 1 ? 'ON' : 'DIM',
        source: 'raw_lamp_ctrl',
        deterministic: true,
      },
      gps_time_valid: true,
      now: new Date(nowMs),
    },
    streetlightConfigForSource('CANONICAL_HEARTBEAT_V1'),
  );
}

test('a lit night reading is normal ON', () => {
  const decision = judge(LIT_FIELDS, { expectedOn: true });
  assert.equal(decision.quality.status, 'VALID');
  assert.equal(decision.primary_rule_id, 'R02');
});

test('a power cut during lit hours is No power', () => {
  const decision = judge(
    {
      ...LIT_FIELDS,
      ack_code: 'E2',
      voltage_v: 0,
      current_a: 0.002,
      power_w: 0,
      ac_status: 0,
      zcd: 0,
    },
    { expectedOn: true },
  );
  assert.equal(decision.primary_rule_id, 'R12');
});

test('commanded on, the driver powered but the lamp dark, is a lamp fault', () => {
  const decision = judge({ ...LIT_FIELDS, current_a: 0.12, power_w: 8 }, { expectedOn: true });
  assert.equal(decision.primary_rule_id, 'R08');
});

test('commanded on but drawing nothing at all is the relay failing OFF (Node Fault Matrix 2)', () => {
  const decision = judge({ ...LIT_FIELDS, current_a: 0.002, power_w: 0.5 }, { expectedOn: true });
  assert.equal(decision.primary_rule_id, 'R18');
  assert.equal(
    decision.candidates.find((c) => c.rule_id === 'R18').evidence.relay_failed_off,
    true,
  );
});

test('a reading older than five minutes is held as stale, as on Kafka', () => {
  const decision = judge(LIT_FIELDS, { expectedOn: true, ageSeconds: 400 });
  assert.equal(decision.quality.status, 'STALE');
  assert.equal(decision.primary_rule_id, null);
});

test('a hand-edited message is re-timed in its own clock zone, a lost clock stays lost', () => {
  const readingMs = Date.parse('2026-10-01T02:13:03.000Z');
  const zigbee = restampSimulatedEvent(REAL_S3_EVENT, readingMs);
  assert.equal(zigbee.device_timestamp, '01-02:13:03');
  assert.equal(zigbee.observed_at, '2026-10-01T02:13:03.000Z');
  assert.equal(zigbee.source.received_at, '2026-10-01T02:13:03.000Z');
  const ftd = restampSimulatedEvent({ ...REAL_S3_EVENT, node_class: 'node-ftd' }, readingMs);
  assert.equal(ftd.device_timestamp, '01-10:13:03');
  const lost = restampSimulatedEvent(
    { ...REAL_S3_EVENT, device_timestamp: '00-00:00:00' },
    readingMs,
  );
  assert.equal(lost.device_timestamp, '00-00:00:00');
  const observation = normalizeCanonicalHeartbeatV1(ftd, { kafkaTimestampMs: readingMs });
  assert.equal(observation.source_timestamp, '2026-10-01T02:13:03.000Z');
});

test('a SELMOS placeholder lantern_id is never used as an identity', async () => {
  const { isPlaceholderLanternId, usableLanternId } = await import(
    '../src/utils/selmosLanternIdentity.js'
  );
  for (const placeholder of ['DEFAULT', 'default', '1', '2', 'NULL', ' null ', '']) {
    assert.equal(isPlaceholderLanternId(placeholder), true, placeholder);
    assert.equal(usableLanternId(placeholder, '6391'), '6391');
  }
  assert.equal(usableLanternId(null, '6391'), '6391');
  assert.equal(usableLanternId('8FAA', '8FAA'), '8FAA');
  assert.equal(usableLanternId('KL-0042', '6391'), 'KL-0042');
});
