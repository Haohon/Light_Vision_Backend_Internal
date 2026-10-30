import assert from 'node:assert/strict';
import test from 'node:test';

import { DEVICE_CLOCK_AHEAD_TOLERANCE_MS, isAheadOfClock } from '../src/utils/deviceClock.js';
import {
  classifyStreetlightV2,
  normalizeCanonicalHeartbeatV1,
} from '../src/services/streetlightRuleEngineV2.js';
import { classifyStreetlight } from '../src/services/streetlightRuleEngine.js';
import { isUsableReading } from '../src/services/lanternStateService.js';
import { manualCommandOf } from '../src/services/controlProfileService.js';
import { hasLastKnownStateEvidence } from '../src/controllers/analyticsController.js';
import { heldOnTime } from '../src/services/ruleEngineGateWatchdog.js';

/*
 * Node clocks run a second or two ahead of ours. Every check that asks "is
 * this reading from the future?" uses ONE allowance (src/utils/deviceClock.js).
 * On 21 Oct the rule engine allowed 0 s while the normalizer allowed 120 s, so
 * 3,470 readings were held unjudged and D1A8's power-up never cleared its
 * "No power". These tests pin the checks to each other.
 */

// A zigbee S3 heartbeat (the node stamps UTC, "DD-HH:MM:SS", whole seconds).
const ZIGBEE_EVENT = {
  schema_version: 1,
  event_type: 'node.heartbeat',
  event_id: 's3-gw-56:D1A8:10155',
  gateway_id: 's3-gw-56',
  device_identity: { type: 'node_id', value: 'D1A8' },
  node_id: 'D1A8',
  eui64: null,
  node_class: 'node-zigbee',
  transport: 'zigbee',
  ack_code: 'E1',
  msg_id: '10155',
  telemetry: {
    voltage_v: 244.66,
    current_a: 0.815,
    power_w: 196.1,
    power_factor: 0.991,
    dc_voltage_v: 4.91,
    brightness_pct: null,
  },
  status: {
    siv: '11',
    hdop: '9',
    gps_timefix: 2,
    ac_status: 1,
    ac_present: 1,
    zcd: 1,
    vsensor: 1,
    off_ctrl: 1,
    on_ctrl: 1,
    dim_ctrl: 1,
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
// D1A8's power-up reached Kafka at 19:27:28.600 MYT.
const KAFKA_MS = Date.parse('2026-10-21T11:27:28.600Z');
const pad = (value) => String(value).padStart(2, '0');
const deviceStamp = (ms) => {
  const at = new Date(Math.floor(ms / 1000) * 1000);
  return `${pad(at.getUTCDate())}-${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}:${pad(at.getUTCSeconds())}`;
};
const arriving = (leadSeconds) =>
  normalizeCanonicalHeartbeatV1(
    { ...ZIGBEE_EVENT, device_timestamp: deviceStamp(KAFKA_MS + leadSeconds * 1000) },
    { kafkaTimestampMs: KAFKA_MS, receivedAt: new Date(KAFKA_MS + 40) },
  );

test('the shared allowance is 120 s (the browser keeps the same figure)', () => {
  // Change both together: my-react-project src/utils/deviceClock.js.
  assert.equal(DEVICE_CLOCK_AHEAD_TOLERANCE_MS, 120_000);
  assert.equal(isAheadOfClock(KAFKA_MS + 1_400, KAFKA_MS), false);
  assert.equal(isAheadOfClock(KAFKA_MS + 120_000, KAFKA_MS), false);
  assert.equal(isAheadOfClock(KAFKA_MS + 120_001, KAFKA_MS), true);
  assert.equal(isAheadOfClock(NaN, KAFKA_MS), false);
});

// The contract: whatever the normalizer emits, judged as it arrives, is never
// held for its timestamp -- whichever way and however far the node clock is off.
for (const lead of [-290, -60, -5, 0, 1, 1.4, 2, 30, 119, 125, 600, 3600, 86_400]) {
  test(`a reading from a node clock ${lead} s off is judged on arrival, never held for its stamp`, () => {
    const observation = arriving(lead);
    const now = new Date(KAFKA_MS + 53);
    for (const [engine, classify] of [
      ['workbook', classifyStreetlight],
      ['V2', classifyStreetlightV2],
    ]) {
      const decision = classify(observation, { now });
      assert.equal(
        decision.quality.status,
        'VALID',
        `${engine}: ${observation.source_timestamp} (${observation.source_context.timestamp_source})`,
      );
    }
  });
}

test("D1A8's 19:27:30 power-up, 1.4 s ahead of its arrival, keeps its own stamp and is judged", () => {
  const observation = arriving(1.4);
  assert.equal(observation.source_context.timestamp_source, 'device');
  assert.equal(observation.source_timestamp, '2026-10-21T11:27:30.000Z');
  assert.equal(
    classifyStreetlight(observation, { now: new Date(KAFKA_MS + 53) }).quality.status,
    'VALID',
  );
});

test('every other "from the future" check allows a node clock running 2 s fast', () => {
  const nowMs = KAFKA_MS;
  const fast = new Date(nowMs + 2_000).toISOString();
  assert.equal(
    isUsableReading({ status: 'STALE', reason: 'heartbeat_stale' }, nowMs + 2_000, nowMs),
    true,
  );
  assert.equal(manualCommandOf({ ctrl_mode: 1, lamp_ctrl: 1, last_seen: fast }, nowMs), 'ON');
  assert.equal(hasLastKnownStateEvidence({ last_seen: fast }, nowMs), true);
  // ...and still refuses a broken clock.
  const broken = new Date(nowMs + 10 * 60_000).toISOString();
  assert.equal(
    isUsableReading({ status: 'STALE', reason: 'heartbeat_stale' }, nowMs + 10 * 60_000, nowMs),
    false,
  );
  assert.equal(manualCommandOf({ ctrl_mode: 1, lamp_ctrl: 1, last_seen: broken }, nowMs), null);
  assert.equal(hasLastKnownStateEvidence({ last_seen: broken }, nowMs), false);
});

test('the watchdog flags a reading held although it arrived on time', () => {
  // D1A8's stored decision before the fix.
  const held = {
    lifecycle_action: 'quality_held',
    quality: { status: 'STALE', reason: 'heartbeat_stale', classifiable: false },
    source_timestamp: '2026-10-21T11:27:30.000Z',
    received_at: '2026-10-21T11:27:28.600Z',
    data_source: 'CANONICAL_HEARTBEAT_V1',
  };
  assert.equal(heldOnTime(held), true);
  // Held rightly: already 7 minutes old when it arrived, or from a broken clock.
  assert.equal(heldOnTime({ ...held, source_timestamp: '2026-10-21T11:20:28.000Z' }), false);
  assert.equal(heldOnTime({ ...held, source_timestamp: '2026-10-21T11:37:30.000Z' }), false);
  // Judged: nothing to flag.
  assert.equal(
    heldOnTime({
      ...held,
      lifecycle_action: 'resolved',
      quality: { status: 'VALID', reason: 'valid' },
    }),
    false,
  );
  // SELMOS readings may be up to three hours old on arrival.
  assert.equal(
    heldOnTime(
      { ...held, data_source: 'SELMOS', source_timestamp: '2026-10-21T10:27:28.000Z' },
      'SELMOS',
    ),
    true,
  );
});
