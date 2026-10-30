import assert from 'node:assert/strict';
import test from 'node:test';

import {
  WORKBOOK_EXACT_CONFIG,
  WORKBOOK_RULE_CATALOG,
  classifyStreetlightWorkbook,
  correlateAreaBlackoutWorkbook,
  deriveSignalHealth,
  deviceFaultLayerOf,
  reduceWorkbookLifecycle,
  relayHealthFor,
} from '../src/services/streetlightRuleEngineWorkbook.js';

/*
 * The user's rule-engine workbook (21 Oct 2026). "Rule Engine Acceptance Test
 * Cases" (T01-T17) and "Node Fault Matrix acceptance tests" (NM01-NM26), one
 * test each, as the workbook states them: independent health diagnostics are
 * given, commands are applied and settled, and the expected status is after
 * the required persistence. Then the stand-in checks used while the firmware
 * sends no health flags (user, 21 Oct).
 */
const at = (myt) => new Date(`2026-10-21T${myt}:00+08:00`);
const reading = (when, overrides = {}) => ({
  schema_version: 'test',
  data_source: 'CANONICAL_HEARTBEAT_V1',
  node_id: 'N1',
  source_timestamp: new Date(when.getTime() - 30_000).toISOString(),
  parse_ok: true,
  parse_errors: [],
  vrms: 230,
  irms: 0.35,
  power_w: 80,
  zcd: 1,
  dc_v: 5,
  gps_timefix: 1,
  ack_code_label: 'H1',
  ...overrides,
});
// The acceptance cases are the workbook as written (WORKBOOK_EXACT_CONFIG);
// the field thresholds the user switched on with are tested at the end.
let mode = WORKBOOK_EXACT_CONFIG;
const judge = (when, command, overrides = {}, context = {}) =>
  classifyStreetlightWorkbook(
    reading(when, overrides),
    {
      now: when,
      command_result: { effective_command: command, source: 'raw_lamp_ctrl' },
      ...context,
    },
    mode,
  );
// The same reading `times` times, a heartbeat apart, through the lifecycle.
const persisted = (when, command, overrides = {}, context = {}, times = 3) => {
  let state = {};
  let decision = null;
  for (let i = 0; i < times; i += 1) {
    const now = new Date(when.getTime() + i * 60_000);
    decision = judge(now, command, overrides, context);
    state = reduceWorkbookLifecycle(state, decision, mode);
  }
  return { state, decision };
};
// NM rows give every health diagnostic.
const health = ({ relay = 'OK', vsen = 'OK', isen = 'OK', zcd = 'OK' } = {}) => ({
  relay_triac_health: relay,
  vsen_health: vsen,
  isen_health: isen,
  zcd_health: zcd,
});
const ids = (decision) => decision.candidates.map((c) => c.rule_id);
const secondaryIds = (decision) => decision.secondary_faults.map((c) => c.rule_id);

// ---- T01-T17 -------------------------------------------------------------

test('T01: below 120 V with no zero-cross is a single-node power loss', () => {
  const d = judge(at('20:00'), 'OFF', {
    vrms: 119.9,
    power_w: 0,
    irms: 0,
    zcd: 0,
    vsen_health: 'OK',
    zcd_health: 'OK',
  });
  assert.equal(d.primary_rule_id, 'R12');
  assert.deepEqual(ids(d), ['R12']);
  assert.equal(d.priority, 5);
});

test('T02: a confirmed voltage-sensor failure is R05, and R12 is suppressed', () => {
  const { state, decision } = persisted(at('20:00'), 'OFF', {
    vrms: 80,
    power_w: 0,
    irms: 0.005,
    zcd: 1,
    vsen_health: 'FAIL',
    zcd_health: 'OK',
  });
  assert.equal(decision.primary_rule_id, 'R05');
  assert.equal(state.active_rule_id, 'R05');
  assert.ok(!ids(decision).includes('R12'));
  assert.equal(WORKBOOK_RULE_CATALOG.R05.device_health, 'Node Degraded');
  assert.equal(WORKBOOK_RULE_CATALOG.R05.severity, 'warning');
});

test('T03-T07: voltage boundaries', () => {
  const off = (vrms, extra = {}) =>
    judge(at('20:00'), 'OFF', { vrms, power_w: 5, irms: 0.005, ...extra }).primary_rule_id;
  assert.equal(off(120, { power_w: 0, irms: 0 }), 'R10');
  assert.equal(off(205.9), 'R10');
  assert.equal(off(206), 'R01');
  assert.equal(off(260), 'R01');
  assert.equal(off(260.1), 'R11');
});

test('T08: 3 W at 0.005 A commanded OFF is a normal OFF, not a lantern fault', () => {
  assert.equal(judge(at('20:00'), 'OFF', { power_w: 3, irms: 0.005 }).primary_rule_id, 'R01');
});

test('T09: commanded OFF with a load at 09:30 and the relay unknown is a day burner after 2 readings', () => {
  const one = persisted(at('09:30'), 'OFF', { power_w: 50, irms: 0.25 }, {}, 1);
  assert.equal(one.decision.primary_rule_id, 'R04');
  assert.equal(one.state.active_rule_id, null);
  const two = persisted(at('09:30'), 'OFF', { power_w: 50, irms: 0.25 }, {}, 2);
  assert.equal(two.state.active_rule_id, 'R04');
  assert.ok(!ids(two.decision).includes('R18'));
});

test('T10: ON with too little load and the relay confirmed healthy is R08, never R17', () => {
  const d = judge(at('20:00'), 'ON', {
    power_w: 2,
    irms: 0.02,
    relay_triac_health: 'OK',
    isen_health: 'OK',
  });
  assert.equal(d.primary_rule_id, 'R08');
  assert.ok(!ids(d).includes('R17'));
});

test('T11: a healthy ON', () => {
  assert.equal(judge(at('20:00'), 'ON', { power_w: 100, irms: 0.5 }).primary_rule_id, 'R02');
});

test('T12: a healthy DIM inside its characterised envelope', () => {
  const envelope = {
    approved: true,
    power_min_w: 40,
    power_max_w: 80,
    current_min_a: 0.2,
    current_max_a: 0.4,
  };
  assert.equal(
    judge(at('20:00'), 'DIM', { power_w: 60, irms: 0.3 }, { dim_envelope: envelope })
      .primary_rule_id,
    'R03',
  );
});

test('T13: a failed zero-cross detector is R07 whatever the PF says, and no R12', () => {
  for (const pf of [null, 0, 0.98, 'nonsense']) {
    const d = judge(at('20:00'), 'OFF', {
      power_w: 50,
      irms: 0.25,
      zcd: 0,
      pf,
      vsen_health: 'OK',
      isen_health: 'OK',
      zcd_health: 'FAIL',
    });
    assert.equal(d.primary_rule_id, 'R07');
    assert.equal(d.priority, 21);
    assert.ok(!ids(d).includes('R12'));
    assert.equal(d.evidence.observed_lamp_state, 'ON');
    assert.equal(d.evidence.observed_by, 'current');
  }
});

test('T14: GPS time fix lost on a DIM command', () => {
  const d = judge(at('20:00'), 'DIM', { power_w: 60, irms: 0.3, gps_timefix: 0 });
  assert.equal(d.primary_rule_id, 'R06');
  assert.equal(d.priority, 40);
});

test('T15: blackout is the area correlation of confirmed R12s', () => {
  const now = at('22:00');
  const node = (id) => ({
    node_id: id,
    expected_on: true,
    confirmed: true,
    rule_id: 'R12',
    quality_status: 'VALID',
    source_timestamp: new Date(now.getTime() - 5_000).toISOString(),
  });
  const result = correlateAreaBlackoutWorkbook([node('A'), node('B'), node('C')], {
    now,
    topology_valid: true,
  });
  assert.equal(result.rule_id, 'R13');
});

test('T16: impact + free fall + leaning is a critical asset event', () => {
  const d = judge(
    at('20:00'),
    'ON',
    { power_w: 100, irms: 0.5 },
    {
      asset_evidence: { approved: true, impact: true, free_fall: true, pole_leaning: true },
    },
  );
  const r14 = d.candidates.find((c) => c.rule_id === 'R14');
  assert.equal(r14.severity, 'critical');
  assert.equal(r14.evidence.critical_combination, true);
});

test('T17: repeated fluctuation is a flicker event', () => {
  const d = judge(
    at('20:00'),
    'ON',
    { power_w: 100, irms: 0.5 },
    { flicker_evidence: { approved: true, triggered: true } },
  );
  assert.ok(ids(d).includes('R15'));
});

// ---- NM01-NM26 ------------------------------------------------------------

const nm = (myt, command, flags, values, context = {}) =>
  judge(at(myt), command, { ...health(flags), ...values }, context);

test('NM01-NM02: verified healthy feedback is normal', () => {
  const on = nm('20:00', 'ON', {}, { irms: 0.35, power_w: 80 });
  assert.equal(on.primary_rule_id, 'R02');
  assert.equal(on.operating_state, 'ON');
  const off = nm('20:00', 'OFF', {}, { irms: 0.005, power_w: 2 });
  assert.equal(off.primary_rule_id, 'R01');
  assert.equal(off.operating_state, 'OFF');
  assert.ok(!ids(off).includes('R16'));
});

// The workbook says Critical; the user made R17 a warning on 29 Oct.
test('NM03: ON applied, relay failed, current shows OFF: control stuck OFF, R08 suppressed', () => {
  const d = nm('21:00', 'ON', { relay: 'FAIL' }, { irms: 0.005, power_w: 2 });
  assert.equal(d.primary_rule_id, 'R17');
  assert.equal(d.operating_state, 'OFF');
  assert.equal(d.device_health, 'Node Fault');
  assert.equal(d.severity, 'warning');
  assert.ok(!ids(d).includes('R08'));
});

test('NM04-NM05: OFF applied, relay failed, lamp ON: stuck ON at any hour, day burner only in daylight', () => {
  const day = nm('14:00', 'OFF', { relay: 'FAIL' }, { irms: 0.35, power_w: 80 });
  assert.equal(day.primary_rule_id, 'R18');
  assert.equal(day.operating_state, 'ON');
  assert.equal(day.device_health, 'Node Degraded');
  assert.deepEqual(secondaryIds(day), ['R04']);
  const night = nm('21:00', 'OFF', { relay: 'FAIL' }, { irms: 0.35, power_w: 80 });
  assert.equal(night.primary_rule_id, 'R18');
  assert.ok(!ids(night).includes('R04'));
});

test('NM06-NM07: voltage sensor failed: R05 on the current, either command, no R12 or R16', () => {
  const on = nm('20:00', 'ON', { vsen: 'FAIL' }, { vrms: null, irms: 0.35, power_w: null });
  assert.equal(on.primary_rule_id, 'R05');
  assert.equal(on.operating_state, 'ON');
  assert.ok(!ids(on).includes('R12'));
  const off = nm('20:00', 'OFF', { vsen: 'FAIL' }, { vrms: null, irms: 0.005, power_w: null });
  assert.equal(off.primary_rule_id, 'R05');
  assert.equal(off.operating_state, 'OFF');
  assert.ok(!ids(off).includes('R16'));
});

test('NM08: voltage sensor and zero-cross both failed: R19, not power loss', () => {
  const d = nm(
    '20:00',
    'ON',
    { vsen: 'FAIL', zcd: 'FAIL' },
    { vrms: null, zcd: 0, irms: 0.3, power_w: null },
  );
  assert.equal(d.primary_rule_id, 'R19');
  assert.equal(d.operating_state, 'ON');
  assert.ok(!ids(d).includes('R12'));
  assert.ok(!ids(d).includes('R05'));
  assert.ok(!ids(d).includes('R07'));
});

test('NM09: zero-cross failed on a healthy supply: R07, warning, lamp ON from the current', () => {
  const d = nm('20:00', 'ON', { zcd: 'FAIL' }, { zcd: 0, irms: 0.3, power_w: 70 });
  assert.equal(d.primary_rule_id, 'R07');
  assert.equal(d.operating_state, 'ON');
  assert.equal(d.severity, 'warning');
  assert.ok(!ids(d).includes('R12'));
});

test('NM10: current sensor failed: R16, operating UNKNOWN, no R08', () => {
  const d = nm('20:00', 'ON', { isen: 'FAIL' }, { irms: 0, power_w: null });
  assert.equal(d.primary_rule_id, 'R16');
  assert.equal(d.operating_state, 'UNKNOWN');
  assert.ok(!ids(d).includes('R08'));
});

test('NM11 and NM23: relay and current sensor both failed: R20, no stuck ON/OFF, no day burner', () => {
  const day = nm('14:00', 'OFF', { relay: 'FAIL', isen: 'FAIL' }, { irms: 0, power_w: null });
  assert.equal(day.primary_rule_id, 'R20');
  assert.equal(day.operating_state, 'UNKNOWN');
  for (const id of ['R17', 'R18', 'R04']) assert.ok(!ids(day).includes(id), id);
  assert.deepEqual(secondaryIds(day), ['R16']);
  const noon = nm('12:00', 'ON', { relay: 'FAIL', isen: 'FAIL' }, { irms: 0, power_w: null });
  assert.equal(noon.primary_rule_id, 'R20');
  assert.ok(!ids(noon).includes('R17'));
});

test('NM12-NM13: stuck OFF overrides degraded sensors, which stay as secondaries', () => {
  const nm12 = nm(
    '20:00',
    'ON',
    { relay: 'FAIL', vsen: 'FAIL' },
    { vrms: null, irms: 0.005, power_w: null },
  );
  assert.equal(nm12.primary_rule_id, 'R17');
  assert.equal(nm12.operating_state, 'OFF');
  assert.deepEqual(secondaryIds(nm12), ['R05']);
  assert.ok(!ids(nm12).includes('R08'));
  const nm13 = nm(
    '20:00',
    'ON',
    { relay: 'FAIL', vsen: 'FAIL', zcd: 'FAIL' },
    { vrms: null, zcd: 0, irms: 0.005, power_w: null },
  );
  assert.equal(nm13.primary_rule_id, 'R17');
  assert.deepEqual(secondaryIds(nm13), ['R19']);
  assert.ok(!ids(nm13).includes('R12'));
});

test('NM14-NM16: stuck ON with degraded sensors; day burner only in daylight', () => {
  const nm14 = nm(
    '21:00',
    'OFF',
    { relay: 'FAIL', zcd: 'FAIL' },
    { zcd: 0, irms: 0.35, power_w: 80 },
  );
  assert.equal(nm14.primary_rule_id, 'R18');
  assert.deepEqual(secondaryIds(nm14), ['R07']);
  const nm15 = nm(
    '10:00',
    'OFF',
    { relay: 'FAIL', vsen: 'FAIL' },
    { vrms: null, irms: 0.35, power_w: null },
  );
  assert.equal(nm15.primary_rule_id, 'R18');
  assert.deepEqual(secondaryIds(nm15).sort(), ['R04', 'R05']);
  const nm16 = nm(
    '14:00',
    'OFF',
    { relay: 'FAIL', vsen: 'FAIL', zcd: 'FAIL' },
    { vrms: null, zcd: 0, irms: 0.35, power_w: null },
  );
  assert.equal(nm16.primary_rule_id, 'R18');
  assert.deepEqual(secondaryIds(nm16).sort(), ['R04', 'R19']);
});

test('NM17 and NM25: zero current is not a sensor failure', () => {
  const off = nm('20:00', 'OFF', {}, { irms: 0, power_w: 0 });
  assert.equal(off.primary_rule_id, 'R01');
  assert.ok(!ids(off).includes('R16'));
  const on = nm('20:00', 'ON', {}, { irms: 0, power_w: 0 });
  assert.equal(on.primary_rule_id, 'R08');
  assert.equal(on.operating_state, 'OFF');
  assert.ok(!ids(on).includes('R16'));
});

test('NM18: actuator healthy, no load: lantern fault, not stuck OFF', () => {
  const d = nm('20:00', 'ON', {}, { irms: 0.005, power_w: 1 });
  assert.equal(d.primary_rule_id, 'R08');
  assert.equal(d.device_health, 'Lantern Fault');
  assert.ok(!ids(d).includes('R17'));
});

test('NM19: daylight load with the actuator unproven is a day burner, not stuck ON', () => {
  const d = nm('14:30', 'OFF', { relay: 'UNKNOWN' }, { irms: 0.3, power_w: 70 });
  assert.equal(d.primary_rule_id, 'R04');
  assert.equal(d.operating_state, 'ON');
  assert.ok(!ids(d).includes('R18'));
});

test('NM20 and NM26: healthy sensors reading no mains is a power loss, not a sensor fault', () => {
  const nm20 = nm('22:00', 'OFF', { relay: 'UNKNOWN' }, { vrms: 0, zcd: 0, irms: 0, power_w: 0 });
  assert.equal(nm20.primary_rule_id, 'R12');
  assert.equal(nm20.operating_state, 'UNKNOWN');
  for (const id of ['R05', 'R19']) assert.ok(!ids(nm20).includes(id), id);
  const nm26 = nm('20:00', 'OFF', { relay: 'UNKNOWN' }, { vrms: 80, zcd: 0, irms: 0, power_w: 0 });
  assert.equal(nm26.primary_rule_id, 'R12');
  assert.ok(!ids(nm26).includes('R07'));
});

test('NM21: zeros from failed sensors are not a power loss', () => {
  const d = nm(
    '22:00',
    'ON',
    { vsen: 'FAIL', zcd: 'FAIL' },
    { vrms: 0, zcd: 0, irms: 0.3, power_w: null },
  );
  assert.equal(d.primary_rule_id, 'R19');
  assert.ok(!ids(d).includes('R12'));
});

test('NM22: a 5 V rail outside its envelope is held for engineering review', () => {
  const d = nm('20:00', 'ON', {}, { dc_v: 4.3, irms: 0.3, power_w: 65 });
  assert.equal(d.outcome, 'UNMAPPED_REVIEW');
  assert.equal(d.operating_state, 'UNKNOWN');
  assert.equal(d.primary_rule_id, null);
});

test('NM24: current in the deadband with a failed relay confirms no lamp state', () => {
  const d = nm('20:00', 'ON', { relay: 'FAIL' }, { irms: 0.06, power_w: 12 });
  assert.equal(d.outcome, 'NO_CONFIRMED_LAMP_STATE');
  assert.equal(d.operating_state, 'UNKNOWN');
  for (const id of ['R17', 'R18']) assert.ok(!ids(d).includes(id), id);
});

// ---- Stand-ins (no health flags from the firmware) ------------------------

const DAY = 24 * 60 * 60 * 1000;
const standIn = (myt, command, values, context = {}) => judge(at(myt), command, values, context);

test('stand-in: PF is never read, by the signals or the rules', () => {
  const base = { vrms: 60, zcd: 1, irms: 0.36, power_w: 30 };
  const a = deriveSignalHealth({ ...base, pf: 0.2 });
  const b = deriveSignalHealth({ ...base, pf: 0.99 });
  assert.deepEqual(a, b);
});

test('stand-in: the node vsensor flag fails the voltage sensor only when another channel shows mains', () => {
  assert.equal(
    deriveSignalHealth({ vrms: 0.4, irms: 0.7, power_w: 0, zcd: 1, vsensor: 0 }).vsen.state,
    'FAIL',
  );
  // A real outage also reads vsensor 0.
  assert.equal(
    deriveSignalHealth({ vrms: 0, irms: 0, power_w: 0, zcd: 0, vsensor: 0, ac_status: 0 }).vsen
      .state,
    'OK',
  );
});

test('stand-in: a bare Vrms / zero-cross contradiction is only suspect', () => {
  const signals = deriveSignalHealth({ vrms: 3, irms: 0.004, power_w: 0, zcd: 1 });
  assert.equal(signals.vsen.state, 'UNKNOWN');
  assert.equal(signals.vsen.source, 'suspect_vrms_zcd_contradiction');
  const d = standIn('20:00', 'OFF', { vrms: 3, irms: 0.004, power_w: 0, zcd: 1 });
  assert.ok(!ids(d).includes('R05'));
  assert.equal(d.operating_state, 'OFF');
});

test('stand-in: power and current that prove mains fail the voltage sensor (a real brown-out does not)', () => {
  // 6426: 48.3 W at 0.362 A needs at least 133 V; the sensor read 17 V.
  assert.equal(
    deriveSignalHealth({ vrms: 17, irms: 0.362, power_w: 48.3, zcd: 1 }).vsen.state,
    'FAIL',
  );
  // C81E: 108 V, 0.471 A, 30.9 W -- consistent, a real low supply.
  const c81e = standIn('20:00', 'ON', { vrms: 108, irms: 0.471, power_w: 30.9, zcd: 1 });
  // Below 120 V with mains present matches no workbook row (R10 starts at
  // 120 V, R12 needs zero-cross 0): no confirmed state, and not R05.
  assert.ok(!ids(c81e).includes('R05'));
  assert.equal(c81e.primary_rule_id, null);
});

test('stand-in: a zero-cross 0 on a measured healthy supply fails the detector; with no mains it does not', () => {
  assert.equal(
    deriveSignalHealth({ vrms: 238, irms: 0.7, power_w: 170, zcd: 0 }).zcd.state,
    'FAIL',
  );
  assert.equal(deriveSignalHealth({ vrms: 0, irms: 0, power_w: 0, zcd: 0 }).zcd.state, 'OK');
});

test('stand-in: control bits -- command-specific zero is a provisional failure, including 0/0/0', () => {
  assert.equal(relayHealthFor({ on_ctrl: 1, dim_ctrl: 1, off_ctrl: 1 }, 'ON').state, 'OK');
  assert.equal(relayHealthFor({ on_ctrl: 0, dim_ctrl: 0, off_ctrl: 1 }, 'ON').state, 'FAIL');
  // Signal Contract: "a failed command sets the corresponding result bit 0" --
  // the ON bit for switching on, whatever the DIM / OFF bits (22 Oct).
  assert.equal(relayHealthFor({ on_ctrl: 0, dim_ctrl: 1, off_ctrl: 1 }, 'ON').state, 'FAIL');
  assert.equal(relayHealthFor({ on_ctrl: 0, dim_ctrl: 1, off_ctrl: 0 }, 'ON').state, 'FAIL');
  assert.equal(relayHealthFor({ on_ctrl: 0, dim_ctrl: 1, off_ctrl: 1 }, 'DIM').state, 'FAIL');
  assert.equal(
    relayHealthFor({ on_ctrl: 1, dim_ctrl: 0, off_ctrl: 1 }, 'ON').state,
    'OK',
    'DIM bit 0 does not stop the lamp lighting (99.5% lit)',
  );
  assert.equal(relayHealthFor({ on_ctrl: 0, dim_ctrl: 0, off_ctrl: 0 }, 'ON').state, 'FAIL');
  assert.equal(relayHealthFor({ on_ctrl: 1, dim_ctrl: 1, off_ctrl: 0 }, 'OFF').state, 'FAIL');
  assert.equal(relayHealthFor({ on_ctrl: 1, dim_ctrl: 1, off_ctrl: 1 }, 'OFF').state, 'OK');
});

test('stand-in: node bits holding the lamp off -- stuck OFF only at the R17 row current (<= 0.010 A), marked inferred', () => {
  const bits = { on_ctrl: 0, dim_ctrl: 0, off_ctrl: 1 };
  const d = standIn('21:00', 'ON', { irms: 0.005, power_w: 1.2, ...bits });
  assert.equal(d.primary_rule_id, 'R17');
  assert.equal(d.inferred, true);
  // A powered driver held dark draws 0.05 A: the workbook confirms no state.
  const deadband = standIn('21:00', 'ON', { irms: 0.05, power_w: 5.9, ...bits });
  assert.equal(deadband.primary_rule_id, null);
  assert.equal(deadband.outcome, 'NO_CONFIRMED_LAMP_STATE');
  assert.equal(deadband.operating_state, 'UNKNOWN');
});

test('rule rows: a healthy OFF drawing 0.05 A shows OFF but is not R01; a dark lamp at 12 W is no lantern fault', () => {
  const off = standIn('11:00', 'OFF', {
    irms: 0.05,
    power_w: 4.2,
    on_ctrl: 1,
    dim_ctrl: 1,
    off_ctrl: 1,
  });
  assert.equal(off.primary_rule_id, null);
  assert.equal(off.operating_state, 'OFF');
  const dim = standIn('21:00', 'ON', {
    irms: 0.08,
    power_w: 12,
    on_ctrl: 1,
    dim_ctrl: 1,
    off_ctrl: 1,
  });
  assert.ok(!ids(dim).includes('R08'));
  assert.ok(!ids(dim).includes('R02'));
});

test('stand-in: a current sensor silent for 7 days is unknown, never R16', () => {
  const now = at('21:00');
  const d = standIn(
    '21:00',
    'ON',
    { irms: 0, power_w: 0, on_ctrl: 1, dim_ctrl: 1, off_ctrl: 1 },
    {
      current_sensor: {
        watch_since: new Date(now - 20 * DAY).toISOString(),
        alive_at: new Date(now - 9 * DAY).toISOString(),
      },
    },
  );
  assert.equal(d.signals.isen.state, 'UNKNOWN');
  assert.ok(!ids(d).includes('R16'));
  assert.ok(!ids(d).includes('R08'));
  assert.equal(d.operating_state, 'UNKNOWN');
});

test('stand-in: the node power-cut acknowledgement raises R12, marked inferred', () => {
  const d = standIn('21:00', 'ON', {
    vrms: 0,
    irms: 0,
    power_w: 0,
    zcd: 1,
    ack_code_label: 'E2',
    dc_v: 3.9,
  });
  assert.equal(d.primary_rule_id, 'R12');
  assert.equal(d.inferred, true);
  assert.notEqual(d.outcome, 'UNMAPPED_REVIEW');
});

test('scheduled supply off: R12 per T01 as written', () => {
  const values = { vrms: 0, irms: 0, power_w: 0, zcd: 0 };
  assert.equal(standIn('11:00', 'OFF', values, { expected_on: false }).primary_rule_id, 'R12');
});

test('a timetable expectation is not an applied command', () => {
  const d = classifyStreetlightWorkbook(reading(at('20:00'), { irms: 0.005, power_w: 1 }), {
    now: at('20:00'),
    command_result: { effective_command: 'ON', source: 'schedule_profile' },
  });
  assert.ok(!ids(d).includes('R08'));
  assert.equal(d.outcome, 'NO_CONFIRMED_LAMP_STATE');
});

// ---- Lifecycle -------------------------------------------------------------

test('lifecycle: assert counts follow the Rule Matrix', () => {
  const lamp = { irms: 0.005, power_w: 1, ...health() };
  assert.equal(persisted(at('20:00'), 'ON', lamp, {}, 2).state.active_rule_id, null);
  assert.equal(persisted(at('20:00'), 'ON', lamp, {}, 3).state.active_rule_id, 'R08');
  const cut = { vrms: 0, zcd: 0, irms: 0, power_w: 0, ...health() };
  assert.equal(persisted(at('20:00'), 'ON', cut, {}, 1).state.active_rule_id, 'R12');
  const stuck = { irms: 0.005, power_w: 1, ...health({ relay: 'FAIL' }) };
  assert.equal(persisted(at('20:00'), 'ON', stuck, {}, 1).state.active_rule_id, null);
  assert.equal(persisted(at('20:00'), 'ON', stuck, {}, 2).state.active_rule_id, 'R17');
});

test('lifecycle: a day burner never asserts before 09:00 and clears at 18:00', () => {
  const lit = { power_w: 50, irms: 0.25 };
  assert.equal(persisted(at('08:10'), 'OFF', lit, {}, 4).state.active_rule_id, null);
  const { state } = persisted(at('09:10'), 'OFF', lit, {}, 2);
  assert.equal(state.active_rule_id, 'R04');
  const evening = judge(at('18:05'), 'OFF', lit);
  assert.equal(reduceWorkbookLifecycle(state, evening).active_rule_id, null);
});

test('lifecycle: R08 clears only on 3 lit readings; an OFF reading holds it', () => {
  const nextDay = (myt) => new Date(at(myt).getTime() + DAY);
  let { state } = persisted(at('20:00'), 'ON', { irms: 0.005, power_w: 1, ...health() }, {}, 3);
  state = reduceWorkbookLifecycle(
    state,
    judge(nextDay('07:30'), 'OFF', { irms: 0.005, power_w: 1, ...health() }),
    mode,
  );
  assert.equal(state.active_rule_id, 'R08');
  for (let i = 0; i < 2; i += 1)
    state = reduceWorkbookLifecycle(
      state,
      judge(new Date(nextDay('19:30').getTime() + i * 60_000), 'ON', health()),
      mode,
    );
  assert.equal(state.active_rule_id, 'R08');
  state = reduceWorkbookLifecycle(state, judge(nextDay('19:40'), 'ON', health()), mode);
  assert.equal(state.active_rule_id, null);
});

test('lifecycle: low voltage clears only above 211 V', () => {
  let { state } = persisted(at('20:00'), 'ON', { vrms: 200, ...health() }, {}, 3);
  assert.equal(state.active_rule_id, 'R10');
  state = reduceWorkbookLifecycle(
    state,
    judge(at('20:10'), 'ON', { vrms: 209, ...health() }),
    mode,
  );
  assert.equal(state.active_rule_id, 'R10');
  state = reduceWorkbookLifecycle(
    state,
    judge(at('20:11'), 'ON', { vrms: 212, ...health() }),
    mode,
  );
  assert.equal(state.active_rule_id, null);
});

test('lifecycle: stuck OFF supersedes an active lantern fault; coexisting faults stay as secondaries', () => {
  let { state } = persisted(at('20:00'), 'ON', { irms: 0.005, power_w: 1, ...health() }, {}, 3);
  assert.equal(state.active_rule_id, 'R08');
  for (let i = 0; i < 2; i += 1) {
    state = reduceWorkbookLifecycle(
      state,
      judge(new Date(at('21:00').getTime() + i * 60_000), 'ON', {
        irms: 0.005,
        power_w: 1,
        ...health({ relay: 'FAIL' }),
      }),
      mode,
    );
  }
  assert.equal(state.active_rule_id, 'R17');
  assert.ok(state.transitions.some((t) => t.rule_id === 'R08' && t.transition === 'SUPERSEDED'));
  ({ state } = persisted(
    at('21:00'),
    'ON',
    { vrms: 270, irms: 0.005, power_w: 1, ...health({ relay: 'FAIL' }) },
    {},
    3,
  ));
  assert.equal(state.active_rule_id, 'R17');
  assert.deepEqual(state.secondary_rule_ids, ['R11']);
});

test('lifecycle: an unmatched reading holds a fault rather than clearing it', () => {
  mode = WORKBOOK_EXACT_CONFIG;
  let { state } = persisted(at('20:00'), 'ON', { irms: 0.005, power_w: 1, ...health() }, {}, 3);
  state = reduceWorkbookLifecycle(
    state,
    judge(at('20:30'), 'ON', { irms: 0.06, power_w: 12, ...health({ relay: 'FAIL' }) }),
    mode,
  );
  assert.equal(state.active_rule_id, 'R08');
});

// ---- Field thresholds (the default; user, 21 Oct) ---------------------------

const field = (fn) => () => {
  mode = {};
  try {
    fn();
  } finally {
    mode = WORKBOOK_EXACT_CONFIG;
  }
};

// User, 22 Oct: "15-20 W for fault" is one band for every lamp-state test.
test(
  'field: commanded OFF, a powered driver with a dark lamp (12 W, 0.14 A) is a normal OFF, not stuck ON',
  field(() => {
    const standby = { irms: 0.14, power_w: 12, on_ctrl: 1, dim_ctrl: 1, off_ctrl: 1 };
    const night = standIn('21:00', 'OFF', standby);
    assert.ok(!night.candidates.some((c) => ['R18', 'R04'].includes(c.rule_id)));
    assert.equal(night.primary_rule_id, 'R01');
    // The same in daylight: no day burner from standby current.
    assert.ok(!standIn('11:00', 'OFF', standby).candidates.some((c) => c.rule_id === 'R04'));
    // Lit over 20 W with the OFF bit OK is no stuck-ON either (a day burner by day).
    assert.ok(
      !standIn('21:00', 'OFF', { ...standby, irms: 0.35, power_w: 80 }).candidates.some(
        (c) => c.rule_id === 'R18',
      ),
    );
    // An open R18 clears on that dark reading with the OFF bit OK.
    const cleared = reduceWorkbookLifecycle(
      { rules: { R18: { status: 'ACTIVE', candidate_count: 0, clear_count: 0 } } },
      night,
      {},
    );
    assert.equal(cleared.active_rule_id, null);
  }),
);

// 6AA9, 21 Oct 18:57-18:58: the feeder switching on, the node still told OFF,
// its driver drawing standby current. Parameters CTRL_SETTLE_S: no control
// verdict from a power-up (E1) or power-cut (E2) message.
test(
  'field: no controller fault from a power-up or power-cut message (6AA9 at switch-on)',
  field(() => {
    const e2 = standIn('18:57', 'OFF', {
      ack_code_label: 'E2',
      irms: 0.186,
      power_w: 16.1,
      on_ctrl: 0,
      dim_ctrl: 1,
      off_ctrl: 0,
    });
    const e1 = standIn('18:58', 'OFF', {
      ack_code_label: 'E1',
      irms: 0.141,
      power_w: 13,
      on_ctrl: 0,
      dim_ctrl: 1,
      off_ctrl: 0,
    });
    for (const d of [e2, e1]) {
      assert.ok(
        !d.candidates.some((c) => ['R17', 'R18', 'R04', 'R08'].includes(c.rule_id)),
        d.candidates.map((c) => c.rule_id).join(','),
      );
      assert.equal(d.signals.relay.source, 'control_path_not_checked');
    }
    // Even lit, a day-burner is not judged on a power-up message.
    assert.ok(
      !standIn('11:00', 'OFF', {
        ack_code_label: 'E1',
        irms: 0.74,
        power_w: 172,
        on_ctrl: 1,
        dim_ctrl: 1,
        off_ctrl: 1,
      }).candidates.some((c) => c.rule_id === 'R04'),
    );
    // The next settled reading is judged as usual: a lantern fault by layer 1.
    assert.equal(
      standIn('19:18', 'ON', { irms: 0.177, power_w: 14, on_ctrl: 0, dim_ctrl: 1, off_ctrl: 1 })
        .primary_rule_id,
      'R08',
    );
  }),
);

// When the power is not trusted (a failed voltage sensor), the current decides
// with the field band: under 0.22 A dark, over 0.25 A lit.
test(
  'field: by the current alone, standby (0.14 A) is dark and a lit lamp (0.74 A) is lit',
  field(() => {
    const blind = {
      vrms: 0,
      zcd: 1,
      ac_status: 1,
      vsensor: 0,
      power_w: 0,
      on_ctrl: 1,
      dim_ctrl: 1,
      off_ctrl: 1,
    };
    const standby = standIn('21:00', 'OFF', { ...blind, irms: 0.14 });
    assert.equal(standby.evidence.observed_lamp_state, 'OFF');
    const lit = standIn('21:00', 'OFF', { ...blind, irms: 0.74 });
    assert.equal(lit.evidence.observed_lamp_state, 'ON');
    assert.equal(
      standIn('21:00', 'OFF', { ...blind, irms: 0.235 }).evidence.observed_lamp_state,
      'INDETERMINATE',
    );
  }),
);

test(
  'field: a healthy OFF lantern drawing 0.05 A at 4 W is a normal OFF',
  field(() => {
    assert.equal(
      standIn('11:00', 'OFF', { irms: 0.05, power_w: 4.2, on_ctrl: 1, dim_ctrl: 1, off_ctrl: 1 })
        .primary_rule_id,
      'R01',
    );
  }),
);

test(
  'field: a feeder switched off outside the lit window is a normal OFF; inside it, a power loss',
  field(() => {
    const values = { vrms: 0, irms: 0, power_w: 0, zcd: 0 };
    assert.equal(standIn('11:00', 'OFF', values, { expected_on: false }).primary_rule_id, 'R01');
    assert.equal(standIn('21:00', 'ON', values, { expected_on: true }).primary_rule_id, 'R12');
  }),
);

test('lifecycle: a lamp fault cannot assert while stuck OFF is active', () => {
  mode = WORKBOOK_EXACT_CONFIG;
  let { state } = persisted(
    at('21:00'),
    'ON',
    { irms: 0.005, power_w: 1, ...health({ relay: 'FAIL' }) },
    {},
    2,
  );
  assert.equal(state.active_rule_id, 'R17');
  for (let i = 0; i < 3; i += 1) {
    state = reduceWorkbookLifecycle(
      state,
      judge(new Date(at('21:10').getTime() + i * 60_000), 'ON', {
        irms: 0.005,
        power_w: 1,
        ...health(),
      }),
      mode,
    );
  }
  assert.equal(state.active_rule_id, 'R17');
  assert.deepEqual(state.secondary_rule_ids, []);
});

// ---- Device fault layers (the default; user, 29 Oct) ------------------------
// 1 Lantern fault: 206-260 V, 0.1-0.2 A, 5-15 W, ZCD not 0, told ON / DIM.
// 2 Node fault (the lamp failed to turn on): 206-260 V, under 0.1 A, under 5 W.
// 3 Node degraded (voltage sensor failed): 0 V, 0 W, ZCD not 0, any command.
// The control path (ON / OFF / DIM result bits) is not checked.

const layerOf = (values, command = 'ON') =>
  deviceFaultLayerOf({ vrms: 230, irms: 0.15, power: 10, zcd_signal: 1, ...values }, command);

test(
  'layers: the bounds, inclusive, first match wins',
  field(() => {
    assert.equal(layerOf({}), 'LANTERN');
    for (const values of [
      { vrms: 206 },
      { vrms: 260 },
      { irms: 0.1 },
      { irms: 0.2 },
      { power: 5 },
      { power: 15 },
    ]) {
      assert.equal(layerOf(values), 'LANTERN', JSON.stringify(values));
    }
    assert.equal(layerOf({ irms: 0.099, power: 4.9 }), 'NODE');
    assert.equal(layerOf({ irms: 0, power: 0 }), 'NODE');
    assert.equal(layerOf({}, 'DIM'), 'LANTERN');
    assert.equal(layerOf({ irms: 0, power: 0 }, 'DIM'), 'NODE');
    assert.equal(layerOf({ vrms: 0, irms: 0, power: 0 }, 'OFF'), 'VSEN');
    assert.equal(layerOf({ vrms: 0, irms: 0.3, power: 0 }, null), 'VSEN');
    // Outside every layer.
    for (const [values, command] of [
      [{}, 'OFF'],
      [{}, null],
      [{ zcd_signal: 0 }, 'ON'],
      [{ vrms: 205.9 }, 'ON'],
      [{ vrms: 260.1 }, 'ON'],
      [{ irms: 0.21 }, 'ON'],
      [{ power: 15.1 }, 'ON'],
      [{ power: 4.9 }, 'ON'],
      [{ irms: 0.05, power: 8 }, 'ON'],
      [{ vrms: 0, irms: 0, power: 0, zcd_signal: 0 }, 'OFF'],
      [{ vrms: 0, irms: 0, power: 1 }, 'OFF'],
    ])
      assert.equal(layerOf(values, command), null, `${JSON.stringify(values)} ${command}`);
  }),
);

test(
  'layers: lantern fault R08 (R09 told DIM), whatever the control bits say',
  field(() => {
    const lamp = { irms: 0.14, power_w: 10 };
    for (const bits of [
      { on_ctrl: 1, dim_ctrl: 1, off_ctrl: 1 },
      { on_ctrl: 0, dim_ctrl: 1, off_ctrl: 1 },
      { on_ctrl: 0, dim_ctrl: 0, off_ctrl: 0 },
    ]) {
      const d = standIn('21:00', 'ON', { ...lamp, ...bits });
      assert.equal(d.primary_rule_id, 'R08', JSON.stringify(bits));
      assert.deepEqual(ids(d), ['R08']);
      assert.equal(d.severity, 'major');
      assert.equal(d.evidence.device_fault_layer, 'LANTERN');
      assert.equal(d.signals.relay.source, 'control_path_not_checked');
    }
    assert.equal(standIn('21:00', 'DIM', lamp).primary_rule_id, 'R09');
    // The current sensor need not be proven (a long-dark lamp is still judged).
    assert.equal(
      standIn('21:00', 'ON', lamp, {
        current_sensor: { watch_since: new Date(at('00:00').getTime() - 30 * DAY).toISOString() },
      }).primary_rule_id,
      'R08',
    );
  }),
);

test(
  'layers: node fault R17, the lamp failed to turn on -- a warning',
  field(() => {
    for (const bits of [
      { on_ctrl: 1, dim_ctrl: 1, off_ctrl: 1 },
      { on_ctrl: 0, dim_ctrl: 0, off_ctrl: 1 },
    ]) {
      const d = standIn('21:00', 'ON', { irms: 0.01, power_w: 2, ...bits });
      assert.deepEqual(ids(d), ['R17'], JSON.stringify(bits));
      assert.equal(d.severity, 'warning');
      assert.equal(d.device_health, 'Node Fault');
      assert.equal(d.evidence.reason, 'lamp_failed_to_turn_on');
      assert.equal(d.operating_state, 'OFF');
    }
    assert.equal(WORKBOOK_RULE_CATALOG.R17.severity, 'warning');
  }),
);

test(
  'layers: node degraded R05, 0 V with the zero-cross seeing mains, any command',
  field(() => {
    for (const command of ['ON', 'OFF', 'DIM']) {
      const d = standIn('21:00', command, { vrms: 0, irms: 0, power_w: 0, zcd: 1 });
      assert.deepEqual(ids(d), ['R05'], command);
      assert.equal(d.severity, 'warning');
      assert.equal(d.device_health, 'Node Degraded');
      assert.equal(d.signals.vsen.state, 'FAIL');
    }
    // No zero-cross: a real outage, never the sensor.
    assert.equal(
      standIn('21:00', 'ON', { vrms: 0, irms: 0, power_w: 0, zcd: 0 }).primary_rule_id,
      'R12',
    );
    // The node's own power-cut message (0 V, ZCD still 1) is a power loss.
    assert.equal(
      standIn('21:00', 'ON', { ack_code_label: 'E2', vrms: 0, irms: 0, power_w: 0, zcd: 1 })
        .primary_rule_id,
      'R12',
    );
  }),
);

test(
  'layers: control bits raise nothing -- no R17 / R18 / R20 / R21 / R22 from them',
  field(() => {
    const lit = standIn('21:00', 'ON', {
      irms: 0.75,
      power_w: 172,
      on_ctrl: 0,
      dim_ctrl: 1,
      off_ctrl: 1,
    });
    assert.equal(lit.primary_rule_id, 'R02');
    const off = standIn('21:00', 'OFF', {
      irms: 0.05,
      power_w: 4,
      on_ctrl: 1,
      dim_ctrl: 1,
      off_ctrl: 0,
    });
    assert.equal(off.primary_rule_id, 'R01');
    const offLit = standIn('21:00', 'OFF', {
      irms: 0.35,
      power_w: 80,
      on_ctrl: 1,
      dim_ctrl: 1,
      off_ctrl: 0,
    });
    assert.ok(
      !offLit.candidates.some((c) => ['R17', 'R18', 'R20', 'R21', 'R22'].includes(c.rule_id)),
    );
    // A day burner is still the lamp lit by day while told OFF.
    assert.equal(
      standIn('11:00', 'OFF', { irms: 0.35, power_w: 80, on_ctrl: 1, dim_ctrl: 1, off_ctrl: 0 })
        .primary_rule_id,
      'R04',
    );
  }),
);

test(
  'layers: readings between the layers raise no device fault',
  field(() => {
    // 8 W at 0.05 A: above layer 2's 5 W, below layer 1's 0.1 A.
    const d = standIn('21:00', 'ON', { irms: 0.05, power_w: 8 });
    assert.ok(!d.candidates.some((c) => ['R05', 'R08', 'R09', 'R17'].includes(c.rule_id)));
    assert.equal(d.operating_state, 'OFF');
  }),
);

test(
  'layers: one reading raises and one clears; lantern and node fault replace each other',
  field(() => {
    const step = (state, myt, command, values) =>
      reduceWorkbookLifecycle(state, standIn(myt, command, values), {});
    let state = step({}, '20:00', 'ON', { irms: 0.14, power_w: 10 });
    assert.equal(state.active_rule_id, 'R08');
    state = step(state, '20:01', 'ON', { irms: 0.16, power_w: 18 });
    assert.equal(state.active_rule_id, 'R08', '15-20 W holds it');
    state = step(state, '20:02', 'OFF', { irms: 0.01, power_w: 1 });
    assert.equal(state.active_rule_id, 'R08', 'told OFF holds it');
    state = step(state, '20:03', 'ON', { irms: 0.01, power_w: 1 });
    assert.equal(state.active_rule_id, 'R17', 'the lamp now never turns on');
    assert.deepEqual(state.secondary_rule_ids, []);
    state = step(state, '20:04', 'ON', { irms: 0.14, power_w: 10 });
    assert.equal(state.active_rule_id, 'R08');
    assert.deepEqual(state.secondary_rule_ids, []);
    state = step(state, '20:05', 'ON', { irms: 0.75, power_w: 172 });
    assert.equal(state.active_rule_id, null, 'lit above 20 W');
    state = step(state, '20:06', 'ON', { irms: 0.01, power_w: 1 });
    state = step(state, '20:07', 'ON', { irms: 0.75, power_w: 172 });
    assert.equal(state.active_rule_id, null);

    state = step({}, '21:00', 'OFF', { vrms: 0, irms: 0, power_w: 0, zcd: 1 });
    assert.equal(state.active_rule_id, 'R05');
    state = step(state, '21:01', 'OFF', { vrms: 0, irms: 0, power_w: 0, zcd: 0 });
    assert.equal(state.active_rule_id, 'R12', 'an outage does not clear the sensor fault');
    assert.deepEqual(state.secondary_rule_ids, ['R05']);
    state = step(state, '21:02', 'OFF', { vrms: 231, irms: 0.01, power_w: 1 });
    assert.equal(state.active_rule_id, null, 'a voltage read again');
  }),
);

test(
  'layers: latches raised on the control bits before 29 Oct clear on the next reading',
  field(() => {
    const d = standIn('21:00', 'ON', {
      irms: 0.75,
      power_w: 172,
      on_ctrl: 0,
      dim_ctrl: 1,
      off_ctrl: 1,
    });
    for (const id of ['R18', 'R20', 'R21', 'R22']) {
      const state = reduceWorkbookLifecycle(
        { rules: { [id]: { status: 'ACTIVE', candidate_count: 0, clear_count: 0 } } },
        d,
        {},
      );
      assert.equal(state.active_rule_id, null, id);
    }
  }),
);

// A0B6, 29 Oct 07:19 -- the morning switch-off: an H1 at 0 V / 0 W, ZCD still 1,
// vsensor 0, then 8 s later the node's E2 power cut with vsensor 1. The user:
// "the voltage sensor says ok, so no way u put it failed".
test(
  'layers: the vsensor bit reading OK overrules layer 3, and clears it on any reading',
  field(() => {
    const cut = { vrms: 0, irms: 0.03, power_w: 0, zcd: 1 };
    assert.ok(
      !ids(standIn('07:19', 'DIM', { ...cut, vsensor: 1 })).includes('R05'),
      'vsensor OK: no sensor fault',
    );
    let state = reduceWorkbookLifecycle({}, standIn('07:19', 'DIM', { ...cut, vsensor: 0 }), {});
    assert.equal(state.active_rule_id, 'R05');
    state = reduceWorkbookLifecycle(
      state,
      standIn('07:20', 'DIM', { ...cut, vsensor: 1, ack_code_label: 'E2' }, { expected_on: false }),
      {},
    );
    assert.equal(state.active_rule_id, null, 'the E2 with vsensor 1 ends it');
  }),
);

// 9710, 29 Oct 07:06:24 -- the morning switch-off as an E4: 0 V / 0 W, ZCD 1,
// vsensor 0, 51 s before its E2. Layer 3 is judged in lit hours only (user,
// 29 Oct): with the timetable saying OFF it is not a failed sensor.
test(
  'layers: no voltage sensor fault while the timetable says OFF',
  field(() => {
    const switchOff = {
      vrms: 0,
      irms: 0.596,
      power_w: 0,
      zcd: 1,
      vsensor: 0,
      ac_status: 1,
      ack_code_label: 'E4',
    };
    assert.ok(
      !ids(standIn('07:06', 'OFF', switchOff, { expected_on: false })).includes('R05'),
      'outside lit hours: nothing',
    );
    assert.ok(
      ids(standIn('22:00', 'ON', switchOff, { expected_on: true })).includes('R05'),
      'in lit hours: layer 3',
    );
  }),
);
