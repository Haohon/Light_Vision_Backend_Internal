// src/services/heartbeatSimulationEvent.js
//
// Builds and checks the heartbeat simulator's messages. Pure: no database, no
// Kafka. The message is the canonical `node.heartbeat` v1 envelope exactly as
// the s3 gateways publish it on s5.telemetry.heartbeat.v1 (field order and
// all), so normalizeCanonicalHeartbeatV1 reads it the way it reads a real one.
// Sample it was modelled on, off partition 10 on 2026-10-01:
//
//   {"schema_version":1,"event_type":"node.heartbeat",
//    "event_id":"s3-gw-01:8E81:10006","gateway_id":"s3-gw-01",
//    "device_identity":{"type":"node_id","value":"8E81"},"node_id":"8E81",
//    "eui64":null,"node_class":"node-zigbee","transport":"zigbee",
//    "ack_code":"H1","msg_id":"10006","device_timestamp":"30-23:05:01",
//    "observed_at":"2026-09-30T23:05:02.014Z",
//    "telemetry":{"voltage_v":236.75,"current_a":0.783,"power_w":179.1,
//      "power_factor":0.981,"dc_voltage_v":4.919,"brightness_pct":null},
//    "status":{"siv":"10","hdop":"9","gps_timefix":3,"ac_status":1,
//      "ac_present":1,"zcd":1,"vsensor":1,"off_ctrl":1,"on_ctrl":1,
//      "dim_ctrl":0,"auto_profile":1,"ctrl_mode":0,"lamp_ctrl":1,"queue_msg":0},
//    "data_quality":{...},"ingestion_state":{...},"firmware":{...},
//    "source":{"topic_family":"node_zigbee_relayed_heartbeat",...}}
//
// The one deliberate difference is `source`: topic_family names the simulator
// and `simulated: true` is added, so a simulated row in
// canonical_node_observations can always be told from a real one.

export const SIMULATION_GATEWAY_ID = 's3-gw-sim';
export const SIMULATION_TOPIC_FAMILY = 'heartbeat_simulator';
export const SIMULATION_NODE_CLASSES = Object.freeze(['node-zigbee', 'node-ftd']);
export const SIMULATION_ACK_CODES = Object.freeze(['H1', 'H2', 'H3', 'H4', 'E1', 'E2', 'E3', 'E4']);
// How far back a simulated reading may be dated. Enough to test the stale
// gates (300 s for canonical, 3 h for SELMOS) without inventing old history.
export const SIMULATION_MAX_AGE_SECONDS = 6 * 60 * 60;

const TELEMETRY_FIELDS = Object.freeze([
  'voltage_v',
  'current_a',
  'power_w',
  'power_factor',
  'dc_voltage_v',
  'brightness_pct',
]);
const STATUS_NUMBER_FIELDS = Object.freeze([
  'gps_timefix',
  'ac_status',
  'ac_present',
  'zcd',
  'vsensor',
  'off_ctrl',
  'on_ctrl',
  'dim_ctrl',
  'auto_profile',
  'ctrl_mode',
  'lamp_ctrl',
  'queue_msg',
]);

export const normalizeSimulationNodeId = (value) =>
  String(value ?? '')
    .trim()
    .replace(/^0x/i, '')
    .toUpperCase();

const numberOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const textOrNull = (value) =>
  value === null || value === undefined || value === '' ? null : String(value);

const pad2 = (value) => String(value).padStart(2, '0');

// node-zigbee stamps its "DD-HH:MM:SS" clock in UTC (node-ftd/-otbr use
// Malaysia time; see reconstructDeviceTimestamp). The simulator always sends
// node-zigbee, so UTC.
export function formatDeviceTimestamp(ms, offsetMinutes = 0) {
  const date = new Date(Number(ms) + offsetMinutes * 60_000);
  return (
    `${pad2(date.getUTCDate())}-${pad2(date.getUTCHours())}:` +
    `${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())}`
  );
}

let messageCounter = 10_000 + (Date.now() % 80_000);
// Real msg_ids are per-node counters sent as strings ("10006"). Unique per
// API process is what matters: the engine treats (identity, timestamp,
// msg_id) as one physical transmission, so a repeat would be held as a
// duplicate.
export function nextSimulationMessageId() {
  messageCounter = messageCounter >= 99_999 ? 10_000 : messageCounter + 1;
  return String(messageCounter);
}

function dataQualityFor(telemetry, deviceTimestamp) {
  const present = (key) => telemetry[key] !== null;
  const timestampFormatValid = /^\d{2}-\d{2}:\d{2}:\d{2}$/.test(deviceTimestamp);
  const common = ['voltage_v', 'current_a', 'power_w', 'power_factor', 'dc_voltage_v'];
  return {
    timestamp_present: true,
    timestamp_format_valid: timestampFormatValid,
    voltage_present: present('voltage_v'),
    voltage_valid: present('voltage_v'),
    current_present: present('current_a'),
    current_valid: present('current_a'),
    power_present: present('power_w'),
    power_valid: present('power_w'),
    power_factor_present: present('power_factor'),
    power_factor_valid: present('power_factor'),
    dc_voltage_present: present('dc_voltage_v'),
    dc_voltage_valid: present('dc_voltage_v'),
    brightness_present: present('brightness_pct'),
    brightness_valid: present('brightness_pct') ? true : null,
    common_measurements_complete: common.every(present),
    common_measurements_valid: common.every(present),
  };
}

/**
 * One s3-gateway heartbeat for a lantern, from the simulator form's fields.
 *
 * `readingMs` is when the lantern took the reading; it becomes
 * device_timestamp and observed_at. `sentMs` is when our MQTT ingestion
 * receives it (source.received_at), as on a real gateway: a reading taken
 * earlier still arrives now, so it is aged like a real late one.
 * `clockLost` sends "00-00:00:00", which is what a controller that lost its
 * clock with the mains really ships on a power cut.
 */
export function buildSimulatedCanonicalEvent({
  nodeId,
  fields = {},
  readingMs = Date.now(),
  sentMs = Date.now(),
  gatewayId = SIMULATION_GATEWAY_ID,
  msgId = nextSimulationMessageId(),
  clockLost = false,
} = {}) {
  const node = normalizeSimulationNodeId(nodeId);
  const gateway = String(gatewayId || SIMULATION_GATEWAY_ID).trim() || SIMULATION_GATEWAY_ID;
  const ackCode = String(fields.ack_code || 'H1')
    .trim()
    .toUpperCase();
  const observedAt = new Date(readingMs).toISOString();
  const deviceTimestamp = clockLost ? '00-00:00:00' : formatDeviceTimestamp(readingMs);

  const telemetry = Object.fromEntries(
    TELEMETRY_FIELDS.map((key) => [key, numberOrNull(fields[key])]),
  );
  const numbers = Object.fromEntries(
    STATUS_NUMBER_FIELDS.map((key) => [key, numberOrNull(fields[key])]),
  );
  // The gateways send ac_present as a copy of ac_status.
  if (numbers.ac_present === null) numbers.ac_present = numbers.ac_status;
  const status = {
    siv: textOrNull(fields.siv),
    hdop: textOrNull(fields.hdop),
    gps_timefix: numbers.gps_timefix,
    ac_status: numbers.ac_status,
    ac_present: numbers.ac_present,
    zcd: numbers.zcd,
    vsensor: numbers.vsensor,
    off_ctrl: numbers.off_ctrl,
    on_ctrl: numbers.on_ctrl,
    dim_ctrl: numbers.dim_ctrl,
    auto_profile: numbers.auto_profile,
    ctrl_mode: numbers.ctrl_mode,
    lamp_ctrl: numbers.lamp_ctrl,
    queue_msg: numbers.queue_msg,
  };
  const dataQuality = dataQualityFor(telemetry, deviceTimestamp);
  const engineFieldsPresent = ['voltage_v', 'current_a', 'power_w'].every(
    (key) => telemetry[key] !== null,
  );

  return {
    schema_version: 1,
    event_type: 'node.heartbeat',
    event_id: `${gateway}:${node}:${msgId}`,
    gateway_id: gateway,
    device_identity: { type: 'node_id', value: node },
    node_id: node,
    eui64: null,
    node_class: 'node-zigbee',
    transport: 'zigbee',
    ack_code: ackCode,
    msg_id: String(msgId),
    device_timestamp: deviceTimestamp,
    observed_at: observedAt,
    telemetry,
    status,
    data_quality: dataQuality,
    ingestion_state: {
      has_measurements: TELEMETRY_FIELDS.some((key) => telemetry[key] !== null),
      telemetry_ready: engineFieldsPresent,
      timestamp_ready: dataQuality.timestamp_format_valid,
    },
    firmware: { version: null, slot: null, state: null, sha256: null },
    source: {
      topic_family: SIMULATION_TOPIC_FAMILY,
      legacy_topic: false,
      protocol_variant: 's3-zigbee-expanded',
      received_at: new Date(sentMs).toISOString(),
      simulated: true,
    },
  };
}

const eventIdentity = (event) =>
  normalizeSimulationNodeId(event?.node_id ?? event?.eui64 ?? event?.device_identity?.value);

/**
 * Checks a message typed or pasted into the simulator's JSON view. Returns a
 * list of problems in plain words; empty means it can be sent.
 *
 * A gateway's own heartbeat (node-otbr) is refused: that path writes the
 * gateway table, and the simulator is for SELMOS lanterns only.
 */
export function validateSimulatedEvent(event, nodeId) {
  const problems = [];
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    return ['The message must be a JSON object.'];
  }
  if (event.schema_version !== 1) problems.push('schema_version must be 1.');
  if (event.event_type !== 'node.heartbeat') problems.push('event_type must be "node.heartbeat".');
  if (!SIMULATION_NODE_CLASSES.includes(event.node_class)) {
    problems.push(`node_class must be one of ${SIMULATION_NODE_CLASSES.join(', ')}.`);
  }
  const expected = normalizeSimulationNodeId(nodeId);
  const actual = eventIdentity(event);
  if (!actual) problems.push('The message names no lantern (node_id).');
  else if (actual !== expected) {
    problems.push(`The message is for node ${actual}, but lantern ${expected} is selected.`);
  }
  if (
    event.telemetry != null &&
    (typeof event.telemetry !== 'object' || Array.isArray(event.telemetry))
  ) {
    problems.push('telemetry must be an object.');
  }
  if (event.status != null && (typeof event.status !== 'object' || Array.isArray(event.status))) {
    problems.push('status must be an object.');
  }
  return problems;
}

// Applied to every message the simulator sends, including a pasted real one,
// so its stored copy is always recognisable as simulated.
export function markSimulatedEvent(event) {
  const source =
    event.source && typeof event.source === 'object' && !Array.isArray(event.source)
      ? event.source
      : {};
  return {
    ...event,
    source: {
      ...source,
      topic_family: SIMULATION_TOPIC_FAMILY,
      simulated: true,
    },
  };
}

// A message edited by hand keeps the time it was copied at, so by the time
// it is sent it may already be past the 5-minute stale gate. Unless asked to
// keep them, its clocks are moved to the reading time -- in the zone its node
// class stamps (zigbee UTC, ftd Malaysia time). A lost clock (00-00:00:00)
// stays lost: that is part of what is being simulated.
export function restampSimulatedEvent(event, readingMs) {
  const observedAt = new Date(readingMs).toISOString();
  const clockLost = String(event.device_timestamp || '').trim() === '00-00:00:00';
  const offset = event.node_class === 'node-zigbee' ? 0 : 480;
  const source =
    event.source && typeof event.source === 'object' && !Array.isArray(event.source)
      ? event.source
      : {};
  return {
    ...event,
    device_timestamp: clockLost ? event.device_timestamp : formatDeviceTimestamp(readingMs, offset),
    observed_at: observedAt,
    source: { ...source, received_at: observedAt },
  };
}

export function isSimulatedEvent(event) {
  return (
    event?.source?.simulated === true || event?.source?.topic_family === SIMULATION_TOPIC_FAMILY
  );
}
