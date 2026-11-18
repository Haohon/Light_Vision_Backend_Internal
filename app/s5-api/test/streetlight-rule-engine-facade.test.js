import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LANTERN_FAULT_RULE_IDS,
  RULE_CATALOG,
  RULE_ENGINE_VERSION,
  classifyStreetlight,
  reduceStreetlightLifecycle,
} from '../src/services/streetlightRuleEngine.js';
import { activeDecision } from '../src/services/streetlightRulePersistenceService.js';

/*
 * The engine the system runs (user, 21 Oct 2026: the workbook, with field
 * thresholds), seen as the persistence layer sees it: V2's one-active-rule
 * transition, resumed reading by reading from the stored latest_decision.
 */
const at = (myt) => new Date(`2026-10-21T${myt}:00+08:00`);
const reading = (when, overrides = {}) => ({
  schema_version: 'test',
  data_source: 'CANONICAL_HEARTBEAT_V1',
  node_id: 'N1',
  source_timestamp: new Date(when.getTime() - 30_000).toISOString(),
  parse_ok: true,
  parse_errors: [],
  vrms: 236,
  irms: 0.75,
  power_w: 172,
  zcd: 1,
  dc_v: 5,
  lamp_ctrl: 1,
  on_ctrl: 1,
  dim_ctrl: 1,
  off_ctrl: 1,
  ack_code_label: 'H1',
  ...overrides,
});
// Device fault layers (user, 29 Oct): a powered driver with its lamp dark is
// the lantern's (R08); no current at all, the lamp never turned on (R17).
const dark = { irms: 0.14, power_w: 10 };
const heldOff = { irms: 0.005, power_w: 1 };

// Stored the way evaluateAndPersistStreetlightV2 stores a transition.
function persist(state, decision) {
  const transition = reduceStreetlightLifecycle(state, decision);
  return {
    transition,
    state: {
      active_rule_id: transition.active_rule_id || null,
      status: transition.status,
      candidate_rule_id: transition.candidate_rule_id || null,
      candidate_count: transition.candidate_count,
      clear_count: transition.clear_count,
      last_source_timestamp: transition.last_source_timestamp,
      rule_version: transition.rule_version,
      latest_decision: activeDecision(decision, transition),
    },
  };
}
const run = (state, steps) => {
  const actions = [];
  let current = state;
  steps.forEach(([myt, overrides], index) => {
    const now = new Date(at(myt).getTime() + index * 1000);
    const { transition, state: next } = persist(
      current,
      classifyStreetlight(reading(now, overrides), { now }),
    );
    actions.push(transition.action);
    current = next;
  });
  return { state: current, actions };
};

test('the system runs the workbook, with its rule numbers', () => {
  assert.match(RULE_ENGINE_VERSION, /WORKBOOK/);
  assert.equal(RULE_CATALOG.R17.label, 'CONTROL_STUCK_OFF');
  assert.equal(RULE_CATALOG.R18.label, 'CONTROL_STUCK_ON');
  // One meaning per rule (user, 22 Oct): only the lamp or driver is a lantern fault.
  assert.deepEqual([...LANTERN_FAULT_RULE_IDS], ['R08', 'R09']);
});

// User, 21 Oct: every fault raises on one reading and clears on one.
test('a lamp fault asserts on its first reading, resumed from the stored decision', () => {
  const { state, actions } = run({}, [
    ['20:00', dark],
    ['20:01', dark],
    ['20:02', dark],
  ]);
  assert.deepEqual(actions, ['activated', 'updated', 'updated']);
  assert.equal(state.active_rule_id, 'R08');
  assert.equal(state.status, 'ACTIVE');
  assert.equal(state.latest_decision.workbook_lifecycle.rules.R08.status, 'ACTIVE');
  assert.equal(state.latest_decision.lantern_faulty, true);
});

test('one fault reading raises it: no candidate is left pending', () => {
  const { state } = run({}, [['20:00', dark]]);
  assert.equal(state.status, 'ACTIVE');
  assert.equal(state.candidate_rule_id, null);
});

// The newest reading decides (user, 4 Nov): 17 W is no lamp fault, so it no
// longer holds one up until a reading above 20 W.
// User, 5 Nov: a lantern fault runs to under 20 W, and 20 W or more clears it.
test('5 to under 21 W is a lantern fault; 21-50 W holds it, monitored; 50 W ends it', () => {
  const band = { irms: 0.1, power_w: 17 };
  assert.deepEqual(run({}, [['20:00', band]]).actions, ['activated']);
  const { state, actions } = run({}, [
    ['20:00', dark],
    ['20:01', band],
    ['20:02', { irms: 0.12, power_w: 21 }],
    ['20:03', { irms: 0.2, power_w: 49.9 }],
    ['20:04', { irms: 0.22, power_w: 50 }],
    ['20:05', {}],
  ]);
  assert.deepEqual(actions, ['activated', 'updated', 'updated', 'updated', 'resolved', 'normal']);
  assert.equal(state.active_rule_id, null);
  // A lantern with no fault at 21-50 W is a normal ON (user, 18 Nov).
  const healthy = run({}, [['20:00', { irms: 0.15, power_w: 30 }]]);
  assert.equal(healthy.state.active_rule_id, null);
});

test('a fault stored before the switch carries over and clears by the workbook', () => {
  const v2Era = {
    active_rule_id: 'R08',
    status: 'ACTIVE',
    last_source_timestamp: at('19:00').toISOString(),
    latest_decision: { primary_rule_id: 'R08' },
  };
  const { state, actions } = run(v2Era, [
    ['20:00', {}],
    ['20:01', {}],
  ]);
  assert.deepEqual(actions, ['resolved', 'normal']);
  assert.equal(state.active_rule_id, null);
  assert.equal(state.status, 'NORMAL');
});

// Since 6 Nov (R17 disabled): told ON with no current is a normal OFF, and as
// the newest reading it ends the lamp fault.
test('no current at all ends a lamp fault: a normal OFF, never R17', () => {
  const { state, actions } = run({}, [
    ['20:00', dark],
    ['20:01', heldOff],
    ['20:02', heldOff],
  ]);
  assert.deepEqual(actions.slice(0, 2), ['activated', 'resolved']);
  assert.equal(state.active_rule_id, null);
  assert.deepEqual(state.latest_decision.secondary_rule_ids, []);
});

test('an unusable reading holds every latch', () => {
  let { state } = run({}, [
    ['20:00', dark],
    ['20:01', dark],
    ['20:02', dark],
  ]);
  // Newer than the last reading, but an hour old when it arrived.
  const now = at('21:30');
  const stale = classifyStreetlight(reading(now, { source_timestamp: at('20:30').toISOString() }), {
    now,
  });
  const { transition } = persist(state, stale);
  assert.equal(transition.action, 'quality_held');
  assert.equal(transition.active_rule_id, 'R08');
  assert.equal(transition.workbook_lifecycle.rules.R08.status, 'ACTIVE');
});

// D1A8, 21 Oct: E2 at 06:53 raised R12; its 19:27:30 power-up reached us at
// 19:27:28.6 and was held as "from the future", so No power stood all evening.
test('a power-up stamped a moment ahead of our clock still clears the power loss', () => {
  const cutAt = at('06:53');
  const cut = classifyStreetlight(
    reading(cutAt, { ack_code_label: 'E2', vrms: 0, irms: 0.006, power_w: 0, ac_status: 0 }),
    { now: cutAt },
  );
  const { state } = persist({}, cut);
  assert.equal(state.active_rule_id, 'R12');

  const arrived = new Date(at('19:27').getTime() + 28_600);
  const powerUp = reading(arrived, {
    ack_code_label: 'E1',
    vrms: 244.66,
    irms: 0.815,
    power_w: 196.1,
    source_timestamp: new Date(at('19:27').getTime() + 30_000).toISOString(),
    transport_timestamp: arrived.toISOString(),
  });
  const decision = classifyStreetlight(powerUp, { now: new Date(arrived.getTime() + 53) });
  assert.equal(decision.quality.status, 'VALID');
  const { transition } = persist(state, decision);
  assert.equal(transition.action, 'resolved');
  assert.equal(transition.active_rule_id || null, null);
});

test('a reading from a clock minutes ahead is still held', () => {
  const now = at('20:00');
  const decision = classifyStreetlight(
    reading(now, { source_timestamp: at('20:05').toISOString() }),
    { now },
  );
  assert.equal(decision.quality.status, 'STALE');
});

test('the stored decision keeps what the rest of the system reads off it', () => {
  const now = at('20:00');
  const decision = classifyStreetlight(reading(now, { ctrl_mode: 1, pf: 0.97 }), { now });
  assert.equal(decision.ctrl_mode, 1);
  assert.equal(decision.pf, 0.97);
  assert.equal(decision.command_evidence.evidence.lamp_ctrl, 1);
  assert.equal(decision.primary_rule_id, 'R02');
});
