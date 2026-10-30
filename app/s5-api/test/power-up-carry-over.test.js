import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyPowerUpCarryOver,
  carriedStateFromPreviousCycle,
  DEFAULT_SWITCH_ON_MINUTE,
  knownSwitchOnMinutes,
  powerUpCarryCandidate,
  resetPowerUpCarryCache,
  switchOnTiming,
} from '../src/services/powerUpCarryOverService.js';
import { profileSwitchOnMinute } from '../src/services/timeProfileJobService.js';
import {
  overviewOffReason,
  overviewStatusForFeature,
} from '../src/controllers/analyticsController.js';

/*
 * Switch-on carry-over (operators' rules, 2026-10-02): an S3 node's last
 * message before its own switch-on -- E1, H1 or H2 -- confirms node and mains,
 * so from that switch-on until its next heartbeat the lantern is shown as it
 * ended the previous cycle.
 */

const MYT = (time) => Date.parse(`2026-10-01T${time}+08:00`);
const powerUp = (overrides = {}) => ({
  data_source: 'CANONICAL_HEARTBEAT_V1',
  ack_code: 'E1',
  quality: { status: 'VALID', classifiable: true },
  received_at: new Date(MYT('18:46:00')).toISOString(),
  source_timestamp: new Date(MYT('18:46:00')).toISOString(),
  evidence: { vrms: 236, irms: 0.01, power_w: 2.1, zcd: 1 },
  effective_command: 'OFF',
  primary_rule_id: 'R01',
  ...overrides,
});
const ruleState = (overrides = {}) => ({
  identity_key: '8F02',
  data_source: 'CANONICAL_HEARTBEAT_V1',
  status: 'NORMAL',
  active_rule_id: null,
  ...overrides,
});
const candidate = ({ state = {}, decision = {}, now = '19:05:00' } = {}) =>
  powerUpCarryCandidate({
    state: ruleState(state),
    decision: powerUp(decision),
    row: { lantern_id: '8F02', group_id: 'SP_JRB' },
    nowMs: MYT(now),
  });

test('a Rule 1 proof on a healthy supply is a candidate, with what the profile lookup needs', () => {
  const carry = candidate();
  assert.equal(carry.identityKey, '8F02');
  assert.equal(carry.powerUpAtMs, MYT('18:46:00'));
  assert.deepEqual(carry.profileInput, {
    eui64: null,
    lantern_id: '8F02',
    node_id: '8F02',
    group_id: 'SP_JRB',
  });
});

test('the proof lapses once it is an hour old', () => {
  assert.equal(candidate({ now: '19:47:00' }), null);
});

test('Rule 1 proof: E1, H1 or H2 -- never a power cut, fault, manual or schedule override', () => {
  for (const code of ['E1', 'H1', 'H2']) {
    assert.ok(candidate({ decision: { ack_code: code } }), `${code} proves node and mains`);
  }
  for (const code of ['E2', 'E3', 'E4', 'H3', 'H4', null]) {
    assert.equal(candidate({ decision: { ack_code: code } }), null, `${code} is not proof`);
  }
  assert.equal(
    candidate({ state: { data_source: 'SELMOS_DB' }, decision: { data_source: 'SELMOS_DB' } }),
    null,
  );
  assert.equal(
    candidate({ decision: { quality: { status: 'STALE', classifiable: false } } }),
    null,
  );
});

test('node and power must be OK, and a lamp already lit needs nothing', () => {
  assert.equal(
    candidate({ decision: { evidence: { vrms: 180, power_w: 1 } } }),
    null,
    'low supply',
  );
  assert.equal(candidate({ decision: { evidence: { vrms: 0, power_w: 0 } } }), null, 'no supply');
  assert.equal(
    candidate({ decision: { evidence: { vrms: 236, power_w: 150 } } }),
    null,
    'lit by its own reading',
  );
});

test('an active fault stands; a warning does not stop the carry', () => {
  assert.equal(candidate({ state: { status: 'ACTIVE', active_rule_id: 'R08' } }), null);
  assert.equal(candidate({ state: { status: 'ACTIVE', active_rule_id: 'R18' } }), null);
  assert.ok(candidate({ state: { status: 'ACTIVE', active_rule_id: 'R10' } }));
});

// Rule 2 follows each node's own profile switch-on (minute of the day).
const timing = (proof, onMinute, now) =>
  switchOnTiming({ powerUpAtMs: MYT(proof), onMinute, nowMs: MYT(now) });

test('a 19:00 profile: carried from 19:00, for a proof in the hour before', () => {
  assert.equal(timing('18:46:00', 19 * 60, '18:55:00'), null, 'not switched on yet');
  const carried = timing('18:46:00', 19 * 60, '19:05:00');
  assert.equal(carried.switchOnMs, MYT('19:00:00'));
  assert.equal(carried.operationDate, '2026-10-01');
  assert.equal(
    timing('17:30:00', 19 * 60, '19:05:00'),
    null,
    'too early: a daytime reboot or poll',
  );
  assert.ok(timing('18:58:00', 19 * 60, '19:05:00'), 'a poll answered just before switch-on');
});

test('a later profile (19:30): nothing at 19:10, carried from 19:30', () => {
  assert.equal(timing('18:46:00', 19 * 60 + 30, '19:10:00'), null);
  assert.equal(timing('18:46:00', 19 * 60 + 30, '19:35:00').switchOnMs, MYT('19:30:00'));
  assert.equal(
    timing('18:20:00', 19 * 60 + 30, '19:35:00'),
    null,
    'more than an hour before its switch-on',
  );
});

test('an earlier profile (18:30): carried from 18:30, before 19:00', () => {
  const carried = timing('18:10:00', 18 * 60 + 30, '18:35:00');
  assert.equal(carried.switchOnMs, MYT('18:30:00'));
  assert.equal(carried.operationDate, '2026-10-01');
});

test('a profile that never lights the lamp carries nothing', () => {
  assert.equal(timing('18:46:00', null, '19:05:00'), null);
});

test('the previous cycle must have ended lit above 20 W, and not in a fault', () => {
  assert.equal(carriedStateFromPreviousCycle({ last_power_w: '190.5', last_command: 'ON' }), 'on');
  assert.equal(carriedStateFromPreviousCycle({ last_power_w: '145', last_command: 'DIM' }), 'dim');
  assert.equal(
    carriedStateFromPreviousCycle({ last_power_w: '18', last_command: 'ON' }),
    null,
    '15-20 W proves nothing',
  );
  assert.equal(
    carriedStateFromPreviousCycle({ last_power_w: '3', last_command: 'ON' }),
    null,
    'ended dark',
  );
  assert.equal(
    carriedStateFromPreviousCycle({ last_power_w: '169.5', end_active_rule_id: 'R17' }),
    null,
    'ended in a fault',
  );
  assert.equal(
    carriedStateFromPreviousCycle({ last_power_w: '190', end_active_rule_id: 'R10' }),
    'on',
    'a warning is not a fault',
  );
  assert.equal(carriedStateFromPreviousCycle(null), null, 'no record of the night');
});

test("the carry follows each node's switch-on and its night record", async () => {
  const lit = { lantern_id: '8F02' };
  const dark = { lantern_id: '8EBF' };
  const later = { lantern_id: '8F43' };
  const loading = { lantern_id: '9D72' };
  const carryFor = (identityKey) => ({
    identityKey,
    powerUpAtMs: MYT('18:46:00'),
    profileInput: {},
  });
  const endings = new Map([
    ['8F02', { last_power_w: '190.5', last_command: 'ON' }],
    ['8EBF', { last_power_w: '4', last_command: 'ON' }],
    ['8F43', { last_power_w: '145', last_command: 'DIM' }],
    ['9D72', { last_power_w: '190', last_command: 'ON' }],
  ]);
  const asked = [];
  const applied = await applyPowerUpCarryOver(
    [
      { row: lit, carry: carryFor('8F02') },
      { row: dark, carry: carryFor('8EBF') },
      { row: later, carry: carryFor('8F43') },
      { row: loading, carry: carryFor('9D72') },
    ],
    {
      nowMs: MYT('19:05:00'),
      // 8F43 switches on at 19:30; 9D72's profile is still loading.
      switchOnMinutes: () =>
        new Map([
          ['8F02', 1140],
          ['8EBF', 1140],
          ['8F43', 1170],
        ]),
      loadEndings: async (date, keys) => {
        asked.push({ date, keys });
        return endings;
      },
    },
  );
  assert.equal(applied, 1);
  assert.deepEqual(asked, [{ date: '2026-10-01', keys: ['8F02', '8EBF'] }]);
  assert.equal(lit.power_up_carry_state, 'on');
  assert.equal(lit.power_up_carry, new Date(MYT('18:46:00')).toISOString());
  assert.equal(dark.power_up_carry_state, undefined, 'ended the night dark');
  assert.equal(later.power_up_carry_state, undefined, 'its own switch-on is 19:30');
  assert.equal(loading.power_up_carry_state, undefined, 'carried once its profile is known');
});

test('profiles load in the background; one that cannot be read falls back to 19:00', async () => {
  resetPowerUpCarryCache();
  const entries = [
    { carry: { identityKey: 'A', profileInput: { node_id: 'A' } } },
    { carry: { identityKey: 'B', profileInput: { node_id: 'B' } } },
  ];
  const loadWindow = async (input) => {
    if (input.node_id === 'B') throw new Error('no target');
    return { on_minute: 1170, profile_source: 'group_profile' };
  };
  assert.equal(
    knownSwitchOnMinutes(entries, { loadWindow }).size,
    0,
    'nothing known on the first call',
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  const known = knownSwitchOnMinutes(entries, { loadWindow });
  assert.equal(known.get('A'), 1170);
  assert.equal(known.get('B'), DEFAULT_SWITCH_ON_MINUTE);
  resetPowerUpCarryCache();
});

test('a profile switch-on is its first stage that lights the lamp', () => {
  const profile = {
    p_id: 0,
    t_on: { h: 19, m: 0, d: 50 },
    t1: { en: true, h: 19, m: 5, d: 100 },
    t2: { en: false, h: 0, m: 1, d: 50 },
    t3: { en: false, h: 1, m: 0, d: 20 },
    t4: { en: false, h: 3, m: 0, d: 10 },
    t5: { en: false, h: 5, m: 30, d: 100 },
    t_off: { h: 7, m: 0, d: 0 },
  };
  assert.equal(profileSwitchOnMinute(profile), 19 * 60);
  assert.equal(profileSwitchOnMinute({ ...profile, t_on: { h: 18, m: 45, d: 30 } }), 18 * 60 + 45);
  // Window opens dark at 19:00 and lights at its 19:05 stage.
  assert.equal(profileSwitchOnMinute({ ...profile, t_on: { h: 19, m: 0, d: 0 } }), 19 * 60 + 5);
  assert.equal(
    profileSwitchOnMinute({
      ...profile,
      t_on: { h: 19, m: 0, d: 0 },
      t1: { en: false, h: 19, m: 5, d: 100 },
    }),
    null,
  );
});

// The point the overlay resolves: the dark power-up reading, normal lifecycle.
const overviewPoint = (overrides = {}) => ({
  classification_authority: 'streetlight_rule_engine_v2',
  lifecycle_status: 'NORMAL',
  rule_id: 'R01',
  active_rule_id: null,
  pwr: 2.1,
  effective_command: 'OFF',
  lamp_state: 'off',
  ...overrides,
});

test('the overview shows the carried state, but never over an active fault', () => {
  assert.equal(
    overviewStatusForFeature(overviewPoint()),
    'off',
    'without the carry: the dark power-up',
  );
  assert.equal(overviewStatusForFeature(overviewPoint({ power_up_carry_state: 'on' })), 'on');
  assert.equal(overviewStatusForFeature(overviewPoint({ power_up_carry_state: 'dim' })), 'dim');
  assert.equal(
    overviewStatusForFeature(
      overviewPoint({
        power_up_carry_state: 'on',
        lifecycle_status: 'ACTIVE',
        active_rule_id: 'R08',
      }),
    ),
    'faulty',
  );
});

test('from 19:00 a fresh pre-19:00 reading is no longer "Scheduled OFF"', () => {
  const point = {
    status: 'off',
    data_freshness: 'FRESH',
    timetable_expected_on: false,
    control_mode: 0,
    lamp_ctrl: 0,
    last_seen: new Date(MYT('18:46:00')).toISOString(),
  };
  assert.equal(overviewOffReason(point, MYT('18:55:00')), 'scheduled', 'before 19:00 it is');
  assert.equal(overviewOffReason(point, MYT('19:05:00')), null, 'from 19:00 the timetable says ON');
});
