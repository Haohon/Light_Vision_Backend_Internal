import assert from 'node:assert/strict';
import test from 'node:test';

import {
  RULE_CATALOG,
  classifyStreetlightV2,
  currentSensorVerdict,
  isSupplyTransientAck,
  nodeSeesNoMains,
} from '../src/services/streetlightRuleEngineV2.js';

/*
 * The Node Fault Matrix (user, 19 Oct): which sensors are trusted decides the
 * verdict before the rule table does. One test per row.
 */
const NOW = new Date('2026-10-19T14:00:00.000Z'); // 22:00 MYT, inside the lit window
const DAY = 24 * 60 * 60 * 1000;
const reading = (overrides = {}) => ({
  schema_version: 'test',
  data_source: 'CANONICAL_HEARTBEAT_V1',
  node_id: 'N1',
  source_timestamp: '2026-10-19T13:59:30.000Z',
  parse_ok: true,
  parse_errors: [],
  vrms: 240,
  irms: 0.75,
  power_w: 172,
  zcd: 1,
  ac_status: 1,
  ac_present: 1,
  vsensor: 1,
  on_ctrl: 1,
  off_ctrl: 0,
  dim_ctrl: 0,
  ack_code_label: 'H1',
  ...overrides,
});
const judge = (observation, command, extra = {}) =>
  classifyStreetlightV2(observation, {
    now: NOW,
    expected_on: command !== 'OFF',
    command_result: { effective_command: command, deterministic: true },
    ...extra,
  });
const evidenceOf = (decision, ruleId) =>
  decision.candidates.find((c) => c.rule_id === ruleId)?.evidence;

test('1: normal operation stays normal', () => {
  assert.equal(judge(reading(), 'ON').primary_rule_id, 'R02');
  assert.equal(judge(reading({ irms: 0.004, power_w: 0.3 }), 'OFF').primary_rule_id, 'R01');
});

test('2: commanded ON, nothing connected, current sensor known to work: control failed OFF, critical', () => {
  const decision = judge(reading({ irms: 0.004, power_w: 0.2 }), 'ON', {
    current_sensor: {
      watch_since: new Date(NOW - 10 * DAY).toISOString(),
      alive_at: new Date(NOW - 1 * DAY).toISOString(),
    },
  });
  assert.equal(decision.primary_rule_id, 'R18');
  assert.equal(evidenceOf(decision, 'R18').relay_failed_off, true);
  assert.equal(evidenceOf(decision, 'R18').current_unverified, false);
  assert.equal(RULE_CATALOG.R18.severity, 'critical');
});

test('2: the node holding its output OFF with the driver powered is still R18, recorded as relay closed', () => {
  const decision = judge(
    reading({ irms: 0.12, power_w: 8, on_ctrl: 0, off_ctrl: 1, dim_ctrl: 0 }),
    'ON',
  );
  assert.equal(decision.primary_rule_id, 'R18');
  assert.equal(evidenceOf(decision, 'R18').relay_closed, true);
});

test('a powered driver with a dark lamp is a lantern fault, not the node', () => {
  assert.equal(judge(reading({ irms: 0.12, power_w: 8 }), 'ON').primary_rule_id, 'R08');
});

test('3: commanded OFF and drawing load is a day burner, severity warning', () => {
  const decision = judge(reading(), 'OFF');
  assert.ok(['R04', 'R17'].includes(decision.primary_rule_id));
  assert.equal(RULE_CATALOG.R04.severity, 'warning');
  assert.equal(RULE_CATALOG.R17.severity, 'warning');
});

test('4: voltage sensor faulty, current carries on: R05 warning with power derived from the current', () => {
  const decision = judge(reading({ vrms: 0, vsensor: 0, irms: 0.75, power_w: 0 }), 'ON');
  assert.equal(decision.primary_rule_id, 'R05');
  assert.equal(RULE_CATALOG.R05.severity, 'warning');
  assert.equal(
    evidenceOf(decision, 'R05').derived_power_w,
    Math.round(0.75 * 240 * 0.97 * 10) / 10,
  );
});

test('5: voltage sensor and zero-cross degraded while the lamp draws current is R05, not a power loss', () => {
  const decision = judge(reading({ vrms: 15, zcd: 0, irms: 0.6, power_w: 0 }), 'ON');
  assert.equal(decision.primary_rule_id, 'R05');
  assert.equal(evidenceOf(decision, 'R05').zcd_degraded, true);
  assert.ok(!decision.candidates.some((c) => c.rule_id === 'R12'));
});

test('5 does not swallow a real power loss: no load, or the node seeing no mains', () => {
  assert.equal(
    judge(reading({ vrms: 0, zcd: 0, irms: 0.004, power_w: 0 }), 'ON').primary_rule_id,
    'R12',
  );
  assert.equal(
    judge(reading({ vrms: 0, zcd: 0, irms: 0.6, power_w: 0, ac_status: 0, ac_present: 0 }), 'ON')
      .primary_rule_id,
    'R12',
  );
});

test('6: zero-cross faulty at a healthy voltage keeps the lamp judged', () => {
  const lit = judge(reading({ zcd: 0 }), 'ON');
  assert.equal(lit.primary_rule_id, 'R07');
  assert.equal(RULE_CATALOG.R07.severity, 'warning');
  // A dark lamp now outranks the sensor warning instead of being hidden by it.
  const dark = judge(reading({ zcd: 0, irms: 0.12, power_w: 8 }), 'ON');
  assert.equal(dark.primary_rule_id, 'R08');
  assert.ok(dark.candidates.some((c) => c.rule_id === 'R07'));
});

test('7/8: nothing ever read by the current sensor over a full window: cannot be verified', () => {
  const decision = judge(reading({ irms: 0.004, power_w: 0.2 }), 'ON', {
    current_sensor: {
      watch_since: new Date(NOW - 10 * DAY).toISOString(),
      alive_at: new Date(NOW - 9 * DAY).toISOString(),
    },
  });
  assert.equal(decision.primary_rule_id, 'R18');
  assert.equal(evidenceOf(decision, 'R18').current_unverified, true);
  assert.equal(evidenceOf(decision, 'R18').relay_failed_off, false);
});

test('the current-sensor history only says "unverified" after a full window', () => {
  const at = NOW.getTime();
  assert.equal(currentSensorVerdict(null, at), 'ALIVE');
  assert.equal(
    currentSensorVerdict({ watch_since: new Date(at - 3 * DAY).toISOString(), alive_at: null }, at),
    'ALIVE',
  );
  assert.equal(
    currentSensorVerdict({ watch_since: new Date(at - 8 * DAY).toISOString(), alive_at: null }, at),
    'UNVERIFIED',
  );
  assert.equal(
    currentSensorVerdict(
      {
        watch_since: new Date(at - 8 * DAY).toISOString(),
        alive_at: new Date(at - 6 * DAY).toISOString(),
      },
      at,
    ),
    'ALIVE',
  );
  assert.equal(
    currentSensorVerdict(
      {
        watch_since: new Date(at - 8 * DAY).toISOString(),
        alive_at: new Date(at - 8 * DAY).toISOString(),
      },
      at,
    ),
    'UNVERIFIED',
  );
});

test('a power-cut message is never a voltage-sensor fault (155 of 162 on 19 Oct)', () => {
  // 6AE8's E2: 0 V, zero-cross still latched 1, no current, commanded OFF.
  const e2 = reading({
    ack_code_label: 'E2',
    vrms: 0,
    zcd: 1,
    irms: 0.005,
    power_w: 0,
    ac_status: 0,
    ac_present: 0,
  });
  const inWindow = judge(e2, 'OFF', { expected_on: true });
  assert.equal(inWindow.primary_rule_id, 'R12');
  assert.ok(!inWindow.candidates.some((c) => c.rule_id === 'R05'));
  const afterSwitchOff = judge(e2, 'OFF', { expected_on: false });
  assert.equal(afterSwitchOff.primary_rule_id, 'R01');
  assert.ok(!afterSwitchOff.candidates.some((c) => c.rule_id === 'R05'));
});

test('the node seeing no mains is not a sensor fault either', () => {
  const noMains = reading({
    ack_code_label: 'H1',
    vrms: 0,
    zcd: 1,
    irms: 0.005,
    power_w: 0,
    ac_status: 0,
    ac_present: 0,
  });
  assert.ok(!judge(noMains, 'OFF').candidates.some((c) => c.rule_id === 'R05'));
  // With mains seen and no E2 the workbook R05 still stands.
  const contradiction = reading({ ack_code_label: 'H1', vrms: 0, zcd: 1, irms: 0.005, power_w: 0 });
  assert.equal(judge(contradiction, 'OFF').primary_rule_id, 'R05');
});

test('power-up and power-cut messages draw no sensor or relay verdict', () => {
  assert.equal(isSupplyTransientAck({ ack_code_label: 'E1' }), true);
  assert.equal(isSupplyTransientAck({ ack_code_label: 'E2' }), true);
  assert.equal(isSupplyTransientAck({ ack_code_label: 'H1' }), false);
  assert.equal(nodeSeesNoMains({ ac_status: 0 }), true);
  assert.equal(nodeSeesNoMains({ ac_status: 1, ac_present: 1 }), false);
  assert.equal(nodeSeesNoMains({}), false);
  // An E1 at switch-on, lamp not drawing yet: not "relay failed OFF".
  const powerUp = judge(reading({ ack_code_label: 'E1', irms: 0.004, power_w: 0.2 }), 'ON');
  assert.notEqual(powerUp.primary_rule_id, 'R18');
  // Nor a zero-cross fault from its zero-cross not yet locked.
  assert.ok(
    !judge(reading({ ack_code_label: 'E1', zcd: 0 }), 'ON').candidates.some(
      (c) => c.rule_id === 'R07',
    ),
  );
});

test('a feed that does not report the outputs keeps the old lamp fault', () => {
  const selmos = reading({
    on_ctrl: null,
    off_ctrl: null,
    dim_ctrl: null,
    irms: 0.004,
    power_w: 0.2,
  });
  assert.equal(judge(selmos, 'ON').primary_rule_id, 'R08');
});

test('lighting that cannot be verified is shown Unverified and judged UNKNOWN', async () => {
  const { resolveDisplayState } = await import('../src/services/lanternStateService.js');
  const nowMs = NOW.getTime();
  const state = {
    operating_state: 'ON',
    state_source: 'TELEMETRY',
    confirmed: true,
    health_state: 'FAULTY',
    health_rule_id: 'R17',
    fault_detail: 'current_unverified',
    health_validated_at: new Date(nowMs - 60 * 60 * 1000).toISOString(),
  };
  assert.deepEqual(resolveDisplayState(state, { nowMs }), {
    display: 'UNVERIFIED',
    operating: 'UNKNOWN',
    health: 'FAULTY',
    inferred: false,
  });
  // DBKL does not see R17: unchanged for it.
  assert.equal(resolveDisplayState(state, { nowMs, hideDiagnostics: true }).operating, 'ON');
  // Any other R17 (relay failed OFF) keeps its operating state.
  assert.equal(resolveDisplayState({ ...state, fault_detail: null }, { nowMs }).display, 'FAULTY');
  // Silent past 48 h is UNKNOWN as before.
  assert.equal(
    resolveDisplayState(
      { ...state, health_validated_at: new Date(nowMs - 50 * 60 * 60 * 1000).toISOString() },
      { nowMs },
    ).display,
    'UNKNOWN',
  );
});

test('the map point carries the Unverified flag only on such a lantern', async () => {
  const { applyLanternStateOverlay } = await import('../src/services/lanternStateService.js');
  const nowMs = NOW.getTime();
  const fresh = new Date(nowMs - 60 * 60 * 1000).toISOString();
  const byKey = new Map([
    [
      'U1',
      {
        identity_key: 'U1',
        operating_state: 'ON',
        state_source: 'TELEMETRY',
        confirmed: true,
        health_state: 'FAULTY',
        health_rule_id: 'R17',
        fault_detail: 'current_unverified',
        health_validated_at: fresh,
      },
    ],
    [
      'N1',
      {
        identity_key: 'N1',
        operating_state: 'ON',
        state_source: 'TELEMETRY',
        confirmed: true,
        health_state: 'GOOD',
        health_validated_at: fresh,
      },
    ],
  ]);
  const points = [
    { node_id: 'U1', lat: 3.1, lng: 101.7 },
    { node_id: 'N1', lat: 3.1, lng: 101.7 },
  ];
  const counts = applyLanternStateOverlay(points, byKey, { nowMs });
  assert.equal(points[0].lighting_unverified, true);
  assert.equal(points[0].operating_state, 'UNKNOWN');
  assert.equal(points[1].lighting_unverified, null);
  assert.equal(points[1].operating_state, 'ON');
  assert.equal(counts.unverified, 1);
  assert.equal(counts.UNKNOWN, 1);
});

test('a lantern out of service carries the operating state underneath', async () => {
  const { applyLanternStateOverlay } = await import('../src/services/lanternStateService.js');
  const nowMs = NOW.getTime();
  const fresh = new Date(nowMs - 60 * 60 * 1000).toISOString();
  const byKey = new Map([
    [
      'A1',
      {
        identity_key: 'A1',
        operating_state: 'ON',
        state_source: 'TELEMETRY',
        confirmed: true,
        health_state: 'GOOD',
        health_validated_at: fresh,
      },
    ],
    [
      'N1',
      {
        identity_key: 'N1',
        operating_state: 'ON',
        state_source: 'TELEMETRY',
        confirmed: true,
        health_state: 'GOOD',
        health_validated_at: fresh,
      },
    ],
  ]);
  const points = [
    { node_id: 'A1', field_report_id: 9, lat: 3.1, lng: 101.7 },
    { node_id: 'N1', lat: 3.1, lng: 101.7 },
  ];
  applyLanternStateOverlay(points, byKey, { nowMs });
  assert.equal(points[0].operating_state, 'LIFECYCLE');
  assert.equal(points[0].lifecycle_operating_state, 'ON');
  assert.equal(points[1].lifecycle_operating_state, null);
});
