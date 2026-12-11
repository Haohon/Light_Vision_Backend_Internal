import test from 'node:test';
import assert from 'node:assert/strict';

import {
  RULE_CATALOG,
  classifyStreetlightV2,
  normalizeSelmosObservation,
  reduceRuleLifecycle,
} from '../src/services/streetlightRuleEngineV2.js';
import {
  nightlyReplayRecord,
  replayNightlyV2Node,
} from '../src/services/nightOperationV2ReplayService.js';

/*
 * R18: commanded ON and dark, with the node's own status byte saying it is
 * holding the lamp OFF. That is the controller failing to switch, not the
 * lantern failing to light, so it must not be R08.
 *
 * Node 984B (s3-gw-55), every heartbeat of 27-29 Sept: lamp_ctrl 1,
 * on_ctrl 0, dim_ctrl 0, off_ctrl 1, 230 V, ZCD 1, 0.06 A, 4-7 W. It was R08
 * "Lantern fault while on".
 */

const NOW = '2026-09-28T22:49:39.417Z';
const node984B = (overrides = {}) => ({
  schema_version: 'SL_CANONICAL_V2_1',
  data_source: 'CANONICAL_HEARTBEAT_V1',
  node_id: '984B',
  source_timestamp: '2026-09-28T22:49:38.000Z',
  parse_ok: true,
  parse_errors: [],
  vrms: 230.34,
  irms: 0.059,
  power_w: 4.3,
  zcd: 1,
  lamp_ctrl: 1,
  on_ctrl: 0,
  dim_ctrl: 0,
  off_ctrl: 1,
  ...overrides,
});
const commandedOn = {
  now: NOW,
  command_result: { effective_command: 'ON', source: 'raw_lamp_ctrl', deterministic: true },
};
const classify = (observation) => classifyStreetlightV2(observation, commandedOn);

test('984B is a node fault, not a lantern fault', () => {
  const decision = classify(node984B());
  assert.equal(decision.primary_rule_id, 'R18');
  assert.equal(decision.health_status, 'NODE_FAULT');
  assert.equal(decision.rule_category, 'NODE_FAULT');
  assert.equal(decision.lantern_faulty_eligible, false);
  assert.deepEqual(
    [decision.evidence.on_ctrl, decision.evidence.dim_ctrl, decision.evidence.off_ctrl],
    [0, 0, 1],
  );
  assert.ok(!decision.candidates.some((candidate) => candidate.rule_id === 'R08'));
});

test('R18 is catalogued as a node fault', () => {
  assert.equal(RULE_CATALOG.R18.health, 'NODE_FAULT');
  assert.equal(RULE_CATALOG.R18.category, 'NODE_FAULT');
});

test('a dark lamp the node did switch on is still a lantern fault', () => {
  assert.equal(classify(node984B({ on_ctrl: 1, off_ctrl: 1 })).primary_rule_id, 'R08');
  assert.equal(classify(node984B({ dim_ctrl: 1 })).primary_rule_id, 'R08');
});

test('ON = DIM = 0 without the OFF output held stays R08', () => {
  // Measured 28 Sept: with ON = 0 and OFF = 0 the lamp was lit at ~160 W on
  // 366 of 443 readings, so these bits do not keep a lamp off.
  assert.equal(classify(node984B({ off_ctrl: 0 })).primary_rule_id, 'R08');
});

test('a feed that does not report the output bits keeps R08', () => {
  const bulk = node984B({ on_ctrl: null, dim_ctrl: null, off_ctrl: null });
  assert.equal(classify(bulk).primary_rule_id, 'R08');
});

test('a lit lamp is normal whatever the output bits say', () => {
  const lit = node984B({ power_w: 173.8, irms: 0.75 });
  assert.equal(classify(lit).primary_rule_id, 'R02');
});

test('SELMOS dim_ctrl is a 0/100 level, and only 0 counts as not dimming', () => {
  const row = {
    node_id: 'S1',
    time_stamp: '2026-09-28 22:00:00',
    vrms: 231,
    irms: 0.06,
    pwr: 6.1,
    zcd: 1,
    lamp_ctrl: 1,
    on_ctrl: 0,
    off_ctrl: 1,
  };
  const options = { sourceTimezoneOffset: '+08:00' };
  const at = { ...commandedOn, now: '2026-09-28T14:00:30.000Z' };
  const notDimming = normalizeSelmosObservation({ ...row, dim_ctrl: 0 }, options);
  assert.equal(classifyStreetlightV2(notDimming, at).primary_rule_id, 'R18');
  const level100 = normalizeSelmosObservation({ ...row, dim_ctrl: 100 }, options);
  assert.equal(classifyStreetlightV2(level100, at).primary_rule_id, 'R08');
});

test('a latched R08 becomes R18 on the next heartbeat', () => {
  const latched = {
    active_rule_id: 'R08',
    status: 'ACTIVE',
    last_source_timestamp: '2026-09-28T22:26:10.000Z',
  };
  const next = reduceRuleLifecycle(latched, classify(node984B()));
  assert.equal(next.active_rule_id, 'R18');
  assert.equal(next.status, 'ACTIVE');
});

// SELMOS sends a bulk status row between its full ones, with the electrical
// readings but no output bits. Node 735D, night of 28 Sept (UTC times).
const bulk = (timestamp, power_w) =>
  node984B({
    node_id: '735D',
    source_timestamp: timestamp,
    received_at: timestamp,
    power_w,
    irms: 0.08,
    vrms: 250,
    on_ctrl: null,
    dim_ctrl: null,
    off_ctrl: null,
  });
const full = (timestamp, power_w) =>
  node984B({
    node_id: '735D',
    source_timestamp: timestamp,
    received_at: timestamp,
    power_w,
    irms: 0.08,
    vrms: 250,
  });
const night735D = [
  bulk('2026-09-28T11:46:01.000Z', 8.4),
  bulk('2026-09-28T12:18:51.000Z', 8.9),
  bulk('2026-09-28T12:41:26.000Z', 8.9),
  full('2026-09-28T13:05:11.000Z', 8.6),
  full('2026-09-28T15:42:35.000Z', 9.1),
];

test('a reading without the output bits does not displace an active R18', () => {
  const at = (observation) => ({
    ...commandedOn,
    now: new Date(Date.parse(observation.source_timestamp) + 1000),
  });
  const r18 = {
    active_rule_id: 'R18',
    status: 'ACTIVE',
    last_source_timestamp: '2026-09-28T13:05:11.000Z',
  };
  const bulkReading = bulk('2026-09-28T13:30:00.000Z', 8.7);
  const decision = classifyStreetlightV2(bulkReading, at(bulkReading));
  assert.equal(decision.primary_rule_id, 'R08');
  assert.equal(decision.evidence.node_outputs_reported, false);
  const next = reduceRuleLifecycle(r18, decision);
  assert.equal(next.active_rule_id, 'R18');
  assert.equal(next.action, 'updated');
});

test('an R08 that saw the node switch on does replace R18', () => {
  const r18 = {
    active_rule_id: 'R18',
    status: 'ACTIVE',
    last_source_timestamp: '2026-09-28T22:26:10.000Z',
  };
  const switchedOn = classify(node984B({ on_ctrl: 1 }));
  assert.equal(switchedOn.evidence.node_outputs_reported, true);
  assert.equal(reduceRuleLifecycle(r18, switchedOn).active_rule_id, 'R08');
});

// With a confirmation count above 1 (configurable, default 1), R08 and R18
// count as one symptom (commanded ON, dark).
const THREE = { confirmCount: 3 };
test('with a count of 3, R08 and R18 readings count towards the same three-in-a-row', () => {
  const at = (minute, extra = {}) =>
    node984B({ source_timestamp: `2026-09-28T22:${minute}:00.000Z`, ...extra });
  let state = reduceRuleLifecycle({}, classify(at('45', { on_ctrl: 1 })), THREE);
  assert.equal(state.candidate_rule_id, 'R08');
  state = reduceRuleLifecycle(state, classify(at('47')), THREE);
  assert.equal(state.candidate_rule_id, 'R18');
  assert.equal(state.candidate_count, 2);
  state = reduceRuleLifecycle(state, classify(at('49')), THREE);
  assert.equal(state.active_rule_id, 'R18');
  assert.equal(state.action, 'activated');
});

test('with a count of 3, an uninformed R08 continues an R18 run without relabelling it', () => {
  const at = (minute) => node984B({ source_timestamp: `2026-09-28T22:${minute}:00.000Z` });
  const uninformed = (minute) =>
    node984B({
      source_timestamp: `2026-09-28T22:${minute}:00.000Z`,
      on_ctrl: null,
      dim_ctrl: null,
      off_ctrl: null,
    });
  let state = reduceRuleLifecycle({}, classify(at('45')), THREE);
  state = reduceRuleLifecycle(state, classify(uninformed('47')), THREE);
  assert.equal(state.candidate_rule_id, 'R18');
  assert.equal(state.candidate_count, 2);
  state = reduceRuleLifecycle(state, classify(uninformed('49')), THREE);
  assert.equal(state.active_rule_id, 'R18');
});

// The night replay runs the workbook engine since 21 Oct. Since 29 Oct its
// device fault layers do not read the control bits, and since 4 Nov they are
// drawn on the power alone: 735D's 8-9 W at 0.08 A, which fell between them
// (under layer 1's 0.1 A), is a lantern fault.
test('a night of 8-9 W at 0.08 A is a lantern fault; at 1.5 W a normal night (no R17 since 6 Nov)', () => {
  const node = { identity_key: '735D', expected_state_snapshot: 'ON', expected_pwm_snapshot: 100 };
  const result = replayNightlyV2Node(node, night735D);
  assert.equal(result.nightOutcomeRuleId, 'R08');
  // At 4 W it is a lantern fault too since 23 Nov (the band starts at 2 W).
  const dim = replayNightlyV2Node(
    node,
    night735D.map((reading) => ({ ...reading, power_w: 4 })),
  );
  assert.equal(dim.nightOutcomeRuleId, 'R08');
  // The same night at 1.5 W: under 2 W is a normal OFF, not a fault (R17
  // disabled, user 6 Nov; under 5 W until 23 Nov).
  const low = replayNightlyV2Node(
    node,
    night735D.map((reading) => ({ ...reading, power_w: 1.5, irms: 0.01 })),
  );
  assert.notEqual(low.nightOutcomeRuleId, 'R08');
  assert.notEqual(low.nightOutcomeRuleId, 'R17');
  assert.notEqual(nightlyReplayRecord(low).worst_state, 'lantern_fault');
});
