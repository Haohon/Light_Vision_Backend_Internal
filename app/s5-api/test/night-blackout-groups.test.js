import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../src/config/db.js';
import { blackoutMembersBetween, groupInterval } from '../src/services/blackoutClusterService.js';
import {
  countHistoricalV2Outcomes,
  markHistoricalBlackoutRows,
} from '../src/controllers/analyticsController.js';

after(() => sequelize.close());

const at = (clock, date = '2026-10-08') => Date.parse(`${date}T${clock}+08:00`);
const iso = (clock, date) => new Date(at(clock, date)).toISOString();

// The 8 Oct S_JKL group: cut at 06:13, closed at the 07:00 switch-off.
const alert = ({
  id = 97217,
  started = '06:13:08',
  ended = '07:00:00',
  members = [],
  status = 'resolved',
} = {}) => ({
  id,
  alert_key: `blackout:cluster:SEPUTEH:${at(started)}`,
  status,
  created_at: new Date(at(started) + 20_000),
  resolved_at: status === 'resolved' ? new Date(at(ended)) : null,
  latest_payload: {
    incident_id: `BLK-${id}`,
    name: 'S_JKL',
    parlimen: 'Parlimen Seputeh',
    gateway: 's3-gw-56',
    member_count: members.length,
    confirmed_count: members.length,
    member_ids: members.map((m) => m.identity_key),
    members,
    started_at: iso(started),
    ended_at: status === 'resolved' ? iso(ended) : null,
    ended_reason: status === 'resolved' ? 'scheduled_switch_off' : null,
  },
});
const member = (id, clock) => ({
  identity_key: id,
  lantern_id: id,
  node_id: id,
  cut_at: iso(clock),
  evidence: 'e2',
});

const sJkl = groupInterval(
  alert({ members: [member('D12C', '06:13:08'), member('D177', '06:40:00')] }),
);

test('a closed group stands from its first cut to its end', () => {
  assert.equal(sJkl.startedMs, at('06:13:08'));
  assert.equal(sJkl.endedMs, at('07:00:00'));
  assert.equal(sJkl.members.length, 2);
  assert.deepEqual(sJkl.members[0].keys, ['D12C']);
  const open = groupInterval(alert({ status: 'active', members: [member('D12C', '06:13:08')] }));
  assert.equal(open.endedMs, Infinity);
  assert.equal(open.ended_at, null);
});

test('a lantern belongs to an hour from its own cut, until the group ends', () => {
  const sixAm = blackoutMembersBetween([sJkl], at('06:00:00'), at('06:59:59'));
  assert.deepEqual([...sixAm.keys()].sort(), ['D12C', 'D177']);
  // D177 had not lost power by 06:20.
  assert.deepEqual(
    [...blackoutMembersBetween([sJkl], at('06:00:00'), at('06:20:00')).keys()],
    ['D12C'],
  );
  // Closed at 07:00: not in the 07:00 hour, nor in the 05:00 one.
  assert.equal(blackoutMembersBetween([sJkl], at('07:00:00'), at('07:59:59')).size, 0);
  assert.equal(blackoutMembersBetween([sJkl], at('05:00:00'), at('05:59:59')).size, 0);
});

test('an hour keeps each power loss a Critical Fault and counts the groups apart', () => {
  const rows = [
    { identity_key: 'D12C', night_outcome_rule_id: 'R12' },
    { identity_key: 'D12C', night_outcome_rule_id: 'R08' },
    { identity_key: 'D177', night_outcome_rule_id: 'R12' },
    { identity_key: 'BED8', night_outcome_rule_id: 'R12' },
  ];
  const before = countHistoricalV2Outcomes(rows);
  const members = blackoutMembersBetween([sJkl], at('06:00:00'), at('06:59:59'));
  const marked = markHistoricalBlackoutRows(rows, members);
  const after = countHistoricalV2Outcomes(marked);
  // Nothing moves: D12C and D177 are still two of the three critical faults.
  assert.equal(after.all_faults, before.all_faults);
  assert.equal(after.critical, 3);
  assert.equal(after.lantern_fault, 1); // D12C's lamp fault is not the group's
  // One group, with two critical faults inside it.
  assert.equal(after.blackout, 1);
  assert.equal(after.blackout_lanterns, 2);
  assert.equal(before.blackout, 0);
  // The cached rows are not touched.
  assert.equal(rows[0].blackout_group_id, undefined);
  assert.equal(marked[0].blackout_group_name, 'S_JKL');
  assert.equal(marked[1].blackout_group_id, undefined);
});
