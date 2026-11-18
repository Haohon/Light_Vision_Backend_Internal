import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../src/config/db.js';
import {
  CONTROLLER_HELD_OFF_TITLE,
  collectFreshFaults,
  isClearedFor,
  lanternTicketKey,
  planMaintenanceSync,
  priorityForRule,
  problemTitleFor,
  streetTicketKey,
} from '../src/services/maintenanceTicketService.js';

after(() => sequelize.close());

const NOW = Date.parse('2026-10-08T04:00:00Z'); // 12:00 Malaysia time
const hoursAgo = (h) => new Date(NOW - h * 3600_000);
const state = (
  identity,
  rule,
  { status = 'ACTIVE', since = 10, seen = 2, group = 'SP_JRB' } = {},
) => ({
  identity_key: identity,
  node_id: identity,
  group_id: group,
  active_rule_id: status === 'ACTIVE' ? rule : null,
  status,
  first_active_at: hoursAgo(since),
  last_source_timestamp: hoursAgo(seen),
});
const statesMap = (...states) => new Map(states.map((s) => [s.identity_key, s]));
const plan = ({ faults = [], open = [], closed = [], states = new Map() } = {}) =>
  planMaintenanceSync({
    faults,
    openTickets: open,
    lastClosed: new Map(closed.map((t) => [t.dedupe_key, t])),
    stateOf: (identity) => states.get(identity) || null,
  });

test('only fresh faults a crew can fix are collected', () => {
  const faults = collectFreshFaults(
    statesMap(
      state('A1', 'R08'),
      state('A2', 'R12'),
      state('A3', 'R05'), // sensor diagnostic
      state('A4', 'R17'), // controller won't switch the lamp on: urgent node replacement (22 Oct)
      state('A5', 'R10'), // under-voltage warning
      state('A6', 'R08', { seen: 60 }), // last reading 60 h ago
      state('A7', 'R02', { status: 'NORMAL' }),
      state('A8', 'R07'), // sensor diagnostic
    ),
    NOW,
  );
  assert.deepEqual(faults.map((f) => f.identity_key).sort(), ['A1', 'A2', 'A4']);
});

test('a lantern fault opens one ticket for that lantern', () => {
  const result = plan({ faults: [state('BF0B', 'R08', { since: 5 })] });
  assert.equal(result.create.length, 1);
  assert.equal(result.create[0].key, lanternTicketKey('BF0B'));
  assert.equal(result.create[0].scope, 'lantern');
  assert.equal(result.create[0].episodeStart, hoursAgo(5).getTime());
});

test('power cuts on one street open a single street ticket', () => {
  const result = plan({
    faults: [
      state('8E9C', 'R12', { group: 'SP_SJRB' }),
      state('8E9D', 'R12', { group: 'SP_SJRB' }),
      state('D12C', 'R12', { group: 'S_JKL' }),
    ],
  });
  assert.equal(result.create.length, 2);
  const sjrb = result.create.find((c) => c.key === streetTicketKey('SP_SJRB'));
  assert.equal(sjrb.scope, 'street');
  assert.equal(sjrb.faults.length, 2);
});

test('an open ticket with its fault still present is updated, not duplicated', () => {
  const open = [
    {
      id: 1,
      dedupe_key: lanternTicketKey('BF0B'),
      scope: 'lantern',
      category: 'lantern',
      identity_key: 'BF0B',
      rule_id: 'R08',
    },
  ];
  const result = plan({ faults: [state('BF0B', 'R08')], open });
  assert.equal(result.create.length, 0);
  assert.equal(result.update.length, 1);
});

test('a lantern ticket resolves on a normal reading, never on silence or a power cut', () => {
  const ticket = {
    id: 1,
    dedupe_key: lanternTicketKey('BF0B'),
    scope: 'lantern',
    category: 'lantern',
    identity_key: 'BF0B',
  };
  assert.equal(
    plan({ open: [ticket], states: statesMap(state('BF0B', 'R02', { status: 'NORMAL', seen: 1 })) })
      .resolve.length,
    1,
  );
  // Still latched but quiet for 60 h: stays open.
  assert.equal(
    plan({ open: [ticket], states: statesMap(state('BF0B', 'R08', { seen: 60 })) }).resolve.length,
    0,
  );
  // A power cut hides a broken lamp; it does not fix it.
  assert.equal(
    plan({ open: [ticket], states: statesMap(state('BF0B', 'R12', { seen: 60 })) }).resolve.length,
    0,
  );
  // No rule state at all: nothing to go on.
  assert.equal(plan({ open: [ticket] }).resolve.length, 0);
});

test('a lamp that would not light is repaired only when it is seen lit as told', () => {
  // AD07, 22 Oct: R17 ticket; dark all night at 4 W, which the rules could
  // not judge, then the 07:14 power-cut reading read as a normal OFF.
  const normalAfter = (primary) => ({
    ...state('AD07', null, { status: 'NORMAL', seen: 1 }),
    latest_decision: { primary_rule_id: primary },
  });
  for (const rule_id of ['R08', 'R09', 'R17', 'R20']) {
    const ticket = {
      id: 9,
      dedupe_key: lanternTicketKey('AD07'),
      scope: 'lantern',
      category: 'lantern',
      identity_key: 'AD07',
      rule_id,
    };
    assert.equal(
      plan({ open: [ticket], states: statesMap(normalAfter('R01')) }).resolve.length,
      0,
      `${rule_id}: dark when told OFF proves nothing`,
    );
    assert.equal(
      plan({ open: [ticket], states: statesMap(normalAfter(null)) }).resolve.length,
      0,
      `${rule_id}: an unjudged reading proves nothing`,
    );
    assert.equal(
      plan({ open: [ticket], states: statesMap(normalAfter('R02')) }).resolve.length,
      1,
      `${rule_id}: lit when told ON`,
    );
  }
  // A lamp that would not switch off is a different matter: a normal OFF clears it.
  const stuckOn = {
    id: 10,
    dedupe_key: lanternTicketKey('6B10'),
    scope: 'lantern',
    category: 'lantern',
    identity_key: '6B10',
    rule_id: 'R18',
  };
  assert.equal(
    plan({ open: [stuckOn], states: statesMap({ ...normalAfter('R01'), identity_key: '6B10' }) })
      .resolve.length,
    1,
  );
});

// Node degraded (user, 27 Oct): the lamp did what it was told and only the
// node's result bit reports a failure -- a warning, not a crew job.
test('a Node degraded lantern answers its not-lighting or stuck-ON ticket', () => {
  const active = (identity, rule) => ({
    ...state(identity, rule, { status: 'ACTIVE', seen: 1 }),
    active_rule_id: rule,
  });
  const heldOff = {
    id: 11,
    dedupe_key: lanternTicketKey('0140'),
    scope: 'lantern',
    category: 'lantern',
    identity_key: '0140',
    rule_id: 'R17',
  };
  assert.equal(
    plan({ open: [heldOff], states: statesMap(active('0140', 'R21')) }).resolve.length,
    1,
    'lit when told ON',
  );
  assert.equal(
    plan({ open: [heldOff], states: statesMap(active('0140', 'R17')) }).resolve.length,
    0,
    'still held off',
  );
  const stuckOn = {
    id: 12,
    dedupe_key: lanternTicketKey('7D6A'),
    scope: 'lantern',
    category: 'lantern',
    identity_key: '7D6A',
    rule_id: 'R18',
  };
  assert.equal(
    plan({ open: [stuckOn], states: statesMap(active('7D6A', 'R22')) }).resolve.length,
    1,
    'off when told OFF',
  );
  assert.equal(
    plan({ open: [stuckOn], states: statesMap(active('7D6A', 'R21')) }).resolve.length,
    0,
    'R21 says nothing about switching off',
  );
});

test('a street ticket resolves only when every lantern has its power back', () => {
  const ticket = {
    id: 2,
    dedupe_key: streetTicketKey('SP_SJRB'),
    scope: 'street',
    category: 'site',
    group_id: 'SP_SJRB',
    lanterns: [{ identity_key: '8E9C' }, { identity_key: '8E9D' }],
  };
  const stillOut = statesMap(
    state('8E9C', 'R02', { status: 'NORMAL' }),
    state('8E9D', 'R12', { seen: 60 }),
  );
  assert.equal(plan({ open: [ticket], states: stillOut }).resolve.length, 0);
  // Power back on both; one now has a broken lamp, which is a lantern ticket's job.
  const back = statesMap(state('8E9C', 'R02', { status: 'NORMAL' }), state('8E9D', 'R08'));
  assert.equal(plan({ open: [ticket], states: back }).resolve.length, 1);
  assert.equal(isClearedFor(state('X', 'R08'), 'site'), true);
  assert.equal(isClearedFor(state('X', 'R12'), 'lantern'), false);
});

test('a ticket closed as repaired reopens only on a reading taken after the close', () => {
  const key = lanternTicketKey('BF0B');
  const closed = { id: 3, dedupe_key: key, resolution: 'repaired', resolved_at: hoursAgo(3) };
  // Latched fault, last reading before the repair: wait.
  assert.deepEqual(
    Object.values(
      plan({ faults: [state('BF0B', 'R08', { since: 10, seen: 4 })], closed: [closed] }),
    ).map((a) => a.length),
    [0, 0, 0, 0],
  );
  // Same fault, read again after the repair: reopen.
  const reopened = plan({
    faults: [state('BF0B', 'R08', { since: 10, seen: 1 })],
    closed: [closed],
  });
  assert.equal(reopened.reopen.length, 1);
  assert.equal(reopened.create.length, 0);
});

test('a fault that starts after the close is a new ticket', () => {
  const key = lanternTicketKey('BF0B');
  const repaired = { id: 4, dedupe_key: key, resolution: 'repaired', resolved_at: hoursAgo(3) };
  assert.equal(
    plan({ faults: [state('BF0B', 'R08', { since: 2, seen: 1 })], closed: [repaired] }).create
      .length,
    1,
  );
  const cleared = { id: 5, dedupe_key: key, resolution: 'fault_cleared', resolved_at: hoursAgo(3) };
  assert.equal(
    plan({ faults: [state('BF0B', 'R08', { since: 2, seen: 1 })], closed: [cleared] }).create
      .length,
    1,
  );
});

test('a ticket closed as cancelled or duplicate stays closed for that fault', () => {
  const key = lanternTicketKey('BF0B');
  for (const resolution of ['cancelled', 'duplicate']) {
    const closed = { id: 6, dedupe_key: key, resolution, resolved_at: hoursAgo(3) };
    const result = plan({
      faults: [state('BF0B', 'R08', { since: 10, seen: 1 })],
      closed: [closed],
    });
    assert.equal(result.create.length + result.reopen.length, 0, resolution);
  }
});

test('times the plan passes as numbers still read as times', async () => {
  const { problemTitle } = await import('../src/services/maintenanceTicketService.js');
  assert.equal(problemTitle('R12'), 'No power');
  const result = plan({ faults: [state('BF0B', 'R08', { since: 5 })] });
  assert.equal(typeof result.create[0].episodeStart, 'number');
  assert.ok(Number.isFinite(result.create[0].episodeStart));
});

// One meaning per rule (user, 22 Oct, the Rule Matrix): a ticket's title is
// its rule's name, whatever the controller's outputs. A controller that will
// not switch the lamp on is R17, with a ticket of its own.
test('a ticket is titled by its rule alone', () => {
  assert.equal(
    problemTitleFor({ active_rule_id: 'R08', node_outputs: '0/1/1' }),
    'Lamp not lighting',
  );
  assert.equal(
    problemTitleFor({ active_rule_id: 'R08', node_outputs: null }, CONTROLLER_HELD_OFF_TITLE),
    'Lamp not lighting',
  );
  assert.equal(problemTitleFor({ active_rule_id: 'R17' }), "Controller won't switch lamp on");
  assert.equal(CONTROLLER_HELD_OFF_TITLE, "Controller won't switch lamp on");
  assert.equal(problemTitleFor({ active_rule_id: 'R18' }), "Light won't switch off");
  assert.equal(problemTitleFor({ active_rule_id: 'R20' }), 'Controller and current sensor problem');
});

test('a controller that will not switch the lamp on opens its own urgent ticket; a lamp ticket moves to it', () => {
  const created = plan({ faults: [state('90C3', 'R17', { since: 5 })] }).create[0];
  assert.equal(created.lead.active_rule_id, 'R17');
  assert.equal(created.scope, 'lantern');
  assert.equal(priorityForRule('R17'), 'P1');
  assert.equal(priorityForRule('R08'), 'P2');
  // The same lantern's open lamp ticket is updated, not closed and reopened.
  const open = {
    id: 718,
    dedupe_key: lanternTicketKey('90C3'),
    scope: 'lantern',
    rule_id: 'R08',
    title: 'Lamp not lighting',
    identity_key: '90C3',
  };
  const moved = plan({ faults: [state('90C3', 'R17', { since: 5 })], open: [open] });
  assert.equal(moved.update.length, 1);
  assert.equal(moved.create.length, 0);
  assert.equal(moved.update[0].lead.active_rule_id, 'R17');
  // Sensor and clock diagnostics still open none.
  for (const rule of ['R05', 'R06', 'R07', 'R10', 'R19'])
    assert.equal(plan({ faults: [state('A1', rule)] }).create.length, 0, rule);
});

// 13 Nov: the per-minute sync rewrote every open ticket with the values it
// already had. Only fields that differ are written now.
test('a ticket is only rewritten where a value actually changed', async () => {
  const { changedTicketFields } = await import('../src/services/maintenanceTicketService.js');
  const seen = new Date('2026-11-13T08:00:00Z');
  const stored = {
    fault_last_seen_at: new Date(seen),
    last_reading_at: '2026-11-13T08:00:00.000Z',
    rule_id: 'R08',
    // jsonb hands keys back in its own order.
    lanterns: [{ node_id: '6224', active: true, identity_key: '6224' }],
  };
  const same = {
    fault_last_seen_at: new Date(seen),
    last_reading_at: new Date(seen),
    rule_id: 'R08',
    lanterns: [{ identity_key: '6224', node_id: '6224', active: true }],
  };
  assert.deepEqual(changedTicketFields(stored, same), {});
  const later = new Date(seen.getTime() + 60_000);
  const changed = changedTicketFields(stored, {
    ...same,
    fault_last_seen_at: later,
    lanterns: [{ identity_key: '6224', node_id: '6224', active: false }],
  });
  assert.deepEqual(Object.keys(changed).sort(), ['fault_last_seen_at', 'lanterns']);
  // A model instance is read through get().
  const instance = { get: (field) => stored[field] };
  assert.deepEqual(changedTicketFields(instance, same), {});
});
