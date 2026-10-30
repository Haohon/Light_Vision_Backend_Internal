import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import sequelize from '../src/config/db.js';
import {
  RULESET_VERSION,
  RULE_ENGINE_VERSION,
  classifyStreetlight,
  closeRuleLatch,
  isCurrentRuleset,
  reduceStreetlightLifecycle,
} from '../src/services/streetlightRuleEngine.js';
import { holdsFault, replayLatches } from '../src/services/rulesetReconciliationService.js';

after(() => sequelize.close());

/*
 * User, 22 Oct 2026: once a new rules engine is in use, nothing the old one
 * latched may stay or blend in -- the current engine is always on top.
 */

const myt = (day, hm) => `2026-10-${day}T${hm}+08:00`;
const reading = (day, hm, values = {}) => ({
  schema_version: 'test',
  data_source: 'CANONICAL_HEARTBEAT_V1',
  node_id: '6AA9',
  parse_ok: true,
  parse_errors: [],
  source_timestamp: new Date(myt(day, hm)).toISOString(),
  received_at: new Date(Date.parse(myt(day, hm)) + 400).toISOString(),
  vrms: 245,
  zcd: 1,
  ac_status: 1,
  vsensor: 1,
  dc_v: 4.93,
  gps_timefix: 3,
  ack_code_label: 'H1',
  ...values,
});
const window = { onMinute: 19 * 60, offMinute: 7 * 60 };

test('the ruleset is fingerprinted from the engine itself and stamped on every decision', () => {
  assert.match(RULESET_VERSION, /^SL_ENGINE_WORKBOOK_[\d-]+\+[0-9a-f]{12}$/);
  assert.equal(RULE_ENGINE_VERSION, RULESET_VERSION);
  const decision = classifyStreetlight(
    reading('21', '20:00:00', { lamp_ctrl: 1, power_w: 172, irms: 0.74 }),
    { now: new Date(myt('21', '20:00:01')) },
  );
  assert.equal(decision.engine_version, RULESET_VERSION);
  assert.equal(decision.config_version, RULESET_VERSION);
  assert.equal(isCurrentRuleset(RULESET_VERSION), true);
  assert.equal(
    isCurrentRuleset('SL_ENGINE_WORKBOOK_2026-10-21'),
    false,
    'the version before the fingerprint',
  );
  assert.equal(isCurrentRuleset('SL_ENGINE_V2_REVISED_2026-09_HB9'), false);
});

test('a rule state holds a fault when it has an active rule, a pending one or any latch', () => {
  assert.equal(holdsFault({ status: 'ACTIVE', active_rule_id: 'R18' }), true);
  assert.equal(
    holdsFault({
      status: 'NORMAL',
      latest_decision: { workbook_lifecycle: { rules: { R08: { status: 'ACTIVE' } } } },
    }),
    true,
  );
  assert.equal(
    holdsFault({ status: 'NORMAL', latest_decision: { workbook_lifecycle: { rules: {} } } }),
    false,
  );
  assert.equal(holdsFault({ status: 'UNKNOWN' }), false);
});

// 6AA9, 21-22 Oct, as the gateway delivered it: the feeder coming on at 18:57
// while the node was still told OFF, then told ON all night with its ON
// result bit 0 and the lamp dark at 12-14 W.
const sixAA9 = [
  reading('21', '18:57:23', {
    ack_code_label: 'E2',
    vrms: 0,
    power_w: 0,
    irms: 0.021,
    lamp_ctrl: 0,
    on_ctrl: 0,
    dim_ctrl: 1,
    off_ctrl: 0,
  }),
  reading('21', '18:57:56', {
    ack_code_label: 'E2',
    power_w: 16.1,
    irms: 0.186,
    lamp_ctrl: 0,
    on_ctrl: 0,
    dim_ctrl: 1,
    off_ctrl: 0,
  }),
  reading('21', '18:58:04', {
    ack_code_label: 'E1',
    power_w: 13,
    irms: 0.141,
    lamp_ctrl: 0,
    on_ctrl: 0,
    dim_ctrl: 1,
    off_ctrl: 0,
  }),
  reading('21', '19:03:29', {
    power_w: 15.6,
    irms: 0.191,
    lamp_ctrl: 2,
    on_ctrl: 0,
    dim_ctrl: 1,
    off_ctrl: 1,
  }),
  reading('21', '19:18:43', {
    power_w: 14,
    irms: 0.177,
    lamp_ctrl: 1,
    on_ctrl: 0,
    dim_ctrl: 1,
    off_ctrl: 1,
  }),
  reading('21', '23:46:48', {
    power_w: 11.8,
    irms: 0.143,
    lamp_ctrl: 1,
    on_ctrl: 0,
    dim_ctrl: 1,
    off_ctrl: 1,
  }),
  reading('22', '05:53:15', {
    power_w: 12.9,
    irms: 0.157,
    lamp_ctrl: 1,
    on_ctrl: 0,
    dim_ctrl: 1,
    off_ctrl: 1,
  }),
];

// Since 29 Oct the control bits judge nothing: 6AA9's dark lamp at 12-14 W and
// 0.14-0.18 A is a lantern fault by device fault layer 1.
test('a lantern rebuilt from its readings carries only what the current rules raise (6AA9: R08, never R18)', () => {
  const { state, readings } = replayLatches(sixAA9, { window });
  assert.equal(readings, sixAA9.length);
  assert.equal(state.active_rule_id, 'R08');
  assert.deepEqual(Object.keys(state.workbook_lifecycle.rules), ['R08']);
  assert.equal(state.rule_version, RULESET_VERSION);
});

test('the rebuild starts clean: a latch an older ruleset left behind does not survive', () => {
  // The same readings resumed from the stored state, R18 latched by the old rules.
  let resumed = {
    active_rule_id: 'R18',
    status: 'ACTIVE',
    latest_decision: {
      workbook_lifecycle: {
        rules: { R18: { status: 'ACTIVE', candidate_count: 0, clear_count: 0 } },
      },
    },
  };
  for (const observation of sixAA9.slice(4)) {
    const at = new Date(Date.parse(observation.received_at));
    resumed = reduceStreetlightLifecycle(
      resumed,
      classifyStreetlight(observation, { now: at }),
      {},
    );
  }
  // Since 29 Oct no reading can hold a control-bit latch up, so resuming drops
  // it too; the rebuild still starts clean.
  assert.equal(resumed.workbook_lifecycle.rules.R18, undefined);
  assert.equal(
    replayLatches(sixAA9.slice(4), { window }).state.workbook_lifecycle.rules.R18,
    undefined,
  );
});

test('the 18:00 day-burner clear closes R04 only; a fault beside it becomes the primary', () => {
  const both = {
    active_rule_id: 'R04',
    status: 'ACTIVE',
    latest_decision: {
      workbook_lifecycle: {
        rules: {
          R04: { status: 'ACTIVE', candidate_count: 0, clear_count: 0 },
          R18: {
            status: 'ACTIVE',
            candidate_count: 0,
            clear_count: 0,
            first_active_at: '2026-10-21T02:00:00.000Z',
          },
        },
      },
    },
  };
  const closed = closeRuleLatch(both, 'R04');
  assert.equal(closed.active_rule_id, 'R18');
  assert.equal(closed.action, 'replaced');
  assert.deepEqual(Object.keys(closed.workbook_lifecycle.rules), ['R18']);
  assert.equal(closed.rule_version, RULESET_VERSION);
  const alone = closeRuleLatch(
    {
      active_rule_id: 'R04',
      status: 'ACTIVE',
      latest_decision: { workbook_lifecycle: { rules: { R04: { status: 'ACTIVE' } } } },
    },
    'R04',
  );
  assert.deepEqual(
    [alone.active_rule_id, alone.status, alone.action],
    [null, 'RESOLVED', 'resolved'],
  );
  assert.equal(closeRuleLatch({ status: 'NORMAL' }, 'R04'), null, 'nothing to close');
});
