import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../src/config/db.js';

import {
  RULE_STATE_OVERLAY_DECISION_KEYS,
  applyNewerReadingTelemetry,
  lanternDataFreshness,
  resolveOverviewLanternStatus,
} from '../src/controllers/analyticsController.js';

after(() => sequelize.close());

// Node F606 (SEPUTEH, SP_KLS) as the cached parliament snapshot held it on the
// evening of 30 Sept: its last reading was the 07:01 switch-off.
const cachedF606 = () => ({
  lantern_id: 'F606',
  eui64: 'F606',
  node_id: 'F606',
  node_class: 'node-ftd',
  status: 'off',
  current_state: 'off',
  lamp_state: 'off',
  lamp_mode: 'off',
  controller_status: 'stale',
  health_status: 'NORMAL',
  rule_id: 'R01',
  active_rule_id: null,
  lifecycle_status: 'NORMAL',
  classification_authority: 'streetlight_rule_engine_v2',
  effective_command: 'OFF',
  brightness: 0,
  expected_on: false,
  last_seen: '2026-09-29T23:01:25.564Z',
  heartbeat_age_seconds: 54000,
  glow_intensity: 0,
  vrms: 240.67,
  irms: 0.117,
  power: 1.9,
  pwr: 1.9,
  expected_state: 'OFF',
  actual_state: 'OFF',
  lamp_ctrl: 0,
  telemetry_time_status: 'STALE',
});

// The rule state after the 22:02:07 heartbeat (stored 22:02:14).
const litState = {
  identity_key: 'F606',
  data_source: 'CANONICAL_HEARTBEAT_V1',
  expected_on: true,
  last_source_timestamp: '2026-09-30T14:02:07.000Z',
};
const litDecision = {
  data_source: 'CANONICAL_HEARTBEAT_V1',
  source_timestamp: '2026-09-30T14:02:07.000Z',
  received_at: '2026-09-30T14:02:14.848Z',
  effective_command: 'ON',
  primary_rule_id: 'R02',
  quality: { status: 'VALID', classifiable: true },
  evidence: { zcd: 1, irms: 0.808, vrms: 217.73, power_w: 172.8, effective_command: 'ON' },
  command_evidence: { evidence: { lamp_ctrl: 1 } },
};
const at2205 = Date.parse('2026-09-30T14:05:00.000Z');

const withFreshRule = (point) => Object.assign(point, { rule_id: 'R02', effective_command: 'ON' });

test('a fresh R02 alone does not move a cached point off its old reading', () => {
  // The failure this file exists for: the rule overlay said R02, but the
  // resolver read the snapshot's 1.9 W and 07:01 timestamp and drew OFF.
  const point = withFreshRule(cachedF606());
  assert.equal(resolveOverviewLanternStatus(point, point.controller_status, at2205), 'off');
  assert.equal(lanternDataFreshness(point, at2205), 'STALE');
});

test('the classified reading replaces an older cached reading, so F606 reads ON at 22:05', () => {
  const point = withFreshRule(cachedF606());
  applyNewerReadingTelemetry(point, litState, litDecision, at2205);

  assert.equal(point.last_seen, '2026-09-30T14:02:14.848Z');
  assert.equal(point.pwr, 172.8);
  assert.equal(point.power, 172.8);
  assert.equal(point.vrms, 217.73);
  assert.equal(point.lamp_ctrl, 1);
  assert.equal(point.lamp_state, 'on');
  assert.equal(point.actual_state, 'ON');
  assert.equal(point.expected_on, true);
  assert.equal(point.controller_status, 'online');
  assert.equal(point.telemetry_time_status, 'VALID');
  assert.equal(point.heartbeat_age_seconds, 165);
  assert.ok(point.glow_intensity > 0);
  assert.equal(resolveOverviewLanternStatus(point, point.controller_status, at2205), 'on');
  assert.equal(lanternDataFreshness(point, at2205), 'FRESH');
});

test('a reading the snapshot already holds is left alone', () => {
  const point = cachedF606();
  point.last_seen = litDecision.received_at;
  point.pwr = 170;
  applyNewerReadingTelemetry(point, litState, litDecision, at2205);
  assert.equal(point.pwr, 170);
});

test('an older rule-state reading never rolls a newer cached one back', () => {
  const point = cachedF606();
  point.last_seen = '2026-09-30T14:30:00.000Z';
  applyNewerReadingTelemetry(point, litState, litDecision, at2205);
  assert.equal(point.last_seen, '2026-09-30T14:30:00.000Z');
  assert.equal(point.pwr, 1.9);
});

test('a SELMOS decision is stamped with its report time, not the sync that re-evaluated it', () => {
  // SELMOS rule states carry the sweep time in received_at, often days after
  // the reading (node A4D2: reported 24 Sept, re-evaluated 1 Oct).
  const point = cachedF606();
  point.last_seen = '2026-09-24T10:00:00.000Z';
  applyNewerReadingTelemetry(
    point,
    { data_source: 'SELMOS_DB' },
    {
      data_source: 'SELMOS_DB',
      source_timestamp: '2026-09-24T20:40:23.000Z',
      received_at: '2026-10-01T00:33:38.525Z',
      effective_command: 'ON',
      evidence: { power_w: 150, vrms: 230, irms: 0.7 },
    },
    Date.parse('2026-10-01T00:40:00.000Z'),
  );
  assert.equal(point.last_seen, '2026-09-24T20:40:23.000Z');
  assert.equal(point.controller_status, 'stale');
  assert.equal(point.telemetry_time_status, 'STALE');
});

test('a decision with no electrical evidence changes nothing', () => {
  const point = cachedF606();
  applyNewerReadingTelemetry(point, litState, { ...litDecision, evidence: {} }, at2205);
  assert.equal(point.last_seen, '2026-09-29T23:01:25.564Z');
  assert.equal(point.pwr, 1.9);
});

test('a newer reading carries its control mode onto the point', async () => {
  const { applyNewerReadingTelemetry: apply } = await import(
    '../src/controllers/analyticsController.js'
  );
  const row = {
    last_seen: '2026-09-28T16:03:43.000Z',
    pwr: 172.5,
    control_mode: 0,
    lamp_ctrl: 1,
    controller_status: 'stale',
  };
  apply(
    row,
    { expected_on: true, data_source: 'CANONICAL_HEARTBEAT_V1' },
    {
      source_timestamp: '2026-10-01T13:00:00.000Z',
      received_at: '2026-10-01T13:00:01.000Z',
      data_source: 'CANONICAL_HEARTBEAT_V1',
      effective_command: 'OFF',
      ctrl_mode: 1,
      command_evidence: { evidence: { lamp_ctrl: 0 } },
      evidence: { power_w: 0, vrms: 236, irms: 0.003, zcd: 1 },
    },
    Date.parse('2026-10-01T13:00:30.000Z'),
  );
  assert.equal(row.control_mode, 1);
  assert.equal(row.lamp_ctrl, 0);
  assert.equal(row.pwr, 0);
});

test('a newer reading brings its own power factor, not the cached one', () => {
  // 9D7F on 7 Oct: still on the SELMOS side of the merge, its point carried
  // the power factor derived from its 28 Sep SELMOS row (9 W / (235.34 V x
  // 0.094 A) = 0.407) beside the 06:07 gateway reading's V/I/P.
  const cached9D7F = () => ({
    node_id: '9D7F',
    lantern_id: '9D7F',
    node_class: 'selmos',
    last_seen: '2026-09-27T22:08:04.000Z',
    vrms: 235.34,
    irms: 0.094,
    pwr: 9,
    pf: 0.407,
    power_factor: 0.407,
    power_factor_source: 'derived_from_active_power_voltage_current',
  });
  const state = {
    identity_key: '9D7F',
    data_source: 'CANONICAL_HEARTBEAT_V1',
    last_source_timestamp: '2026-10-06T22:07:37.000Z',
  };
  const decision = {
    data_source: 'CANONICAL_HEARTBEAT_V1',
    source_timestamp: '2026-10-06T22:07:37.000Z',
    received_at: '2026-10-06T22:07:37.688Z',
    effective_command: 'ON',
    quality: { status: 'VALID', classifiable: true },
    evidence: { zcd: 1, irms: 0.105, vrms: 240.25, power_w: 9.4, effective_command: 'ON' },
    pf: 0.628,
  };
  const at = Date.parse('2026-10-07T01:00:00.000Z');

  const reported = cached9D7F();
  applyNewerReadingTelemetry(reported, state, decision, at);
  assert.equal(reported.pf, 0.628);
  assert.equal(reported.power_factor, 0.628);
  assert.equal(reported.power_factor_source, 'canonical_reported_pf');

  // A decision stored before decisions carried pf: derived from the copied
  // values, and labelled so.
  const derived = cached9D7F();
  applyNewerReadingTelemetry(derived, state, { ...decision, pf: undefined }, at);
  assert.equal(derived.pf, 0.373);
  assert.equal(derived.power_factor_source, 'derived_from_active_power_voltage_current');
});

test('a reading our consumer reached late is dated by its arrival in Kafka', () => {
  // 6AE8, 19 Oct: taken 07:14:28, in Kafka 07:14:39, handled 10:36:41 behind a
  // backlog. Dated by the handling time, the map called it heard minutes ago.
  const point = withFreshRule(cachedF606());
  applyNewerReadingTelemetry(
    point,
    litState,
    {
      ...litDecision,
      source_timestamp: '2026-09-30T14:02:07.000Z',
      as_of: '2026-09-30T14:02:10.000Z',
      received_at: '2026-09-30T17:24:00.000Z',
    },
    Date.parse('2026-09-30T17:30:00.000Z'),
  );
  assert.equal(point.last_seen, '2026-09-30T14:02:10.000Z');
});

test('the overlay keeps every decision field the reading time is taken from', () => {
  // The slim decision the live overlay reads is cut to this list. A107, 19 Oct:
  // as_of was missing from it, so the fix above never reached the map.
  for (const key of ['as_of', 'received_at', 'source_timestamp', 'data_source']) {
    assert.ok(RULE_STATE_OVERLAY_DECISION_KEYS.includes(key), key);
  }
});
