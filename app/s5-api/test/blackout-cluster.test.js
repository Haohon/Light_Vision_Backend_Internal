import test from 'node:test';
import assert from 'node:assert/strict';

import {
  afterMainsReading,
  applyBlackoutClusterOverlay,
  clusterAround,
  formsGroup,
  judgeSilentNeighbour,
  silenceThresholdMs,
  clusterName,
  cutTimeMs,
  groupView,
  isUnexpectedCut,
  recurringStreak,
  streetCounts,
  switchOffAfter,
  resolvedGroupCovers,
  standTogether,
} from '../src/services/blackoutClusterService.js';
import { mapHexCoordinates } from '../src/utils/mapHexGrid.js';
import { resolveOverviewLanternStatus } from '../src/controllers/analyticsController.js';

/*
 * Blackout groups (operators' rules, 2026-10-02): lanterns that send a power
 * cut (E2) while their timetable says ON, within 60 s of each other, at least
 * 3 on one gateway, each within 100 m of another, are one blackout group.
 * Since 4 Nov (user) "within 100 m" is the map's cells: the same 45 m cell
 * or one touching it.
 * The case behind it: 9 lanterns on SP_JRB and SP_SJRB, every morning at
 * 05:59, an hour before the 07:00 switch-off.
 */
const MYT = (date, time) => Date.parse(`${date}T${time}+08:00`);
const DEFAULT_WINDOW = { onMinute: 19 * 60, offMinute: 7 * 60 };

// User, 4 Nov: "anything before 07:00 is a power cut" -- until then the last
// 5 minutes were left out, and the 9 lanterns' cut, now at 06:59, formed no group.
test('a power cut is unexpected while the timetable says ON, right up to the switch-off', () => {
  const at = (time) => isUnexpectedCut(MYT('2026-10-02', time), DEFAULT_WINDOW);
  assert.equal(at('05:59:48'), true, 'the 9 lanterns, an hour early');
  assert.equal(at('23:00:00'), true);
  assert.equal(at('19:01:00'), true, 'just after switch-on');
  assert.equal(at('06:54:00'), true);
  assert.equal(at('06:59:00'), true, 'the 9 lanterns on 4 Nov, a minute early');
  assert.equal(at('06:59:59'), true);
  assert.equal(at('07:00:00'), false, 'the scheduled switch-off');
  assert.equal(at('07:00:17'), false);
  assert.equal(at('12:00:00'), false);
  assert.equal(at('18:59:00'), false, 'before switch-on');
});

test("each node's own timetable decides", () => {
  const later = { onMinute: 19 * 60 + 30, offMinute: 6 * 60 };
  assert.equal(
    isUnexpectedCut(MYT('2026-10-02', '19:10:00'), later),
    false,
    'its switch-on is 19:30',
  );
  assert.equal(
    isUnexpectedCut(MYT('2026-10-02', '05:57:00'), later),
    true,
    'right up to its 06:00 switch-off',
  );
  assert.equal(isUnexpectedCut(MYT('2026-10-02', '06:00:00'), later), false, 'its switch-off');
  assert.equal(isUnexpectedCut(MYT('2026-10-02', '05:50:00'), later), true);
  assert.equal(
    isUnexpectedCut(MYT('2026-10-02', '05:59:00'), { onMinute: null, offMinute: null }),
    false,
    'no lit window',
  );
});

test('the scheduled switch-off that ends the night', () => {
  assert.equal(
    switchOffAfter(MYT('2026-10-02', '05:59:48'), 7 * 60),
    MYT('2026-10-02', '07:00:00'),
  );
  assert.equal(
    switchOffAfter(MYT('2026-10-01', '22:00:00'), 7 * 60),
    MYT('2026-10-02', '07:00:00'),
  );
});

test("the node's own send time, unless its clock is unbelievable", () => {
  const received = new Date(MYT('2026-10-02', '05:59:49'));
  assert.equal(
    cutTimeMs({
      sourceTimestamp: new Date(MYT('2026-10-02', '05:59:44')).toISOString(),
      receivedAt: received,
    }),
    MYT('2026-10-02', '05:59:44'),
  );
  const late = new Date(MYT('2026-10-02', '06:12:00'));
  assert.equal(
    cutTimeMs({
      sourceTimestamp: new Date(MYT('2026-10-02', '05:59:44')).toISOString(),
      receivedAt: late,
    }),
    MYT('2026-10-02', '05:59:44'),
    'a burst 12 minutes late',
  );
  assert.equal(
    cutTimeMs({ sourceTimestamp: '2026-09-01T00:00:00.000Z', receivedAt: received }),
    received.getTime(),
    'a clock-lost node',
  );
});

// Nine lanterns along a street, ~18 m apart (span ~142 m), cutting within 6 s,
// on two streets -- the shape of the 2 Oct case.
const nine = Array.from({ length: 9 }, (_, index) => ({
  identityKey: `N${index}`,
  groupId: index < 5 ? 'SP_JRB' : 'SP_SJRB',
  lat: 3.0686 + index * 0.00016,
  lon: 101.6927,
  cutMs: MYT('2026-10-02', '05:59:48') + (index % 7) * 1000,
}));

test('the 9 form one group across both streets', () => {
  const group = clusterAround(nine[4], nine);
  assert.equal(group.length, 9);
  const streets = streetCounts(group);
  assert.deepEqual(streets, [
    { group_id: 'SP_JRB', count: 5 },
    { group_id: 'SP_SJRB', count: 4 },
  ]);
  assert.equal(clusterName(streets), 'SP_JRB + SP_SJRB');
});

test('one or two lanterns are never a group', () => {
  assert.equal(clusterAround(nine[0], nine.slice(0, 2)), null);
  assert.equal(clusterAround(nine[0], nine.slice(0, 1)), null);
});

test('not together: a lantern more than a minute later does not join', () => {
  const late = { ...nine[2], cutMs: nine[0].cutMs + 70 * 1000 };
  assert.equal(clusterAround(nine[0], [nine[0], nine[1], late]), null);
});

test('not next to each other: a lantern 300 m away does not join', () => {
  const far = { ...nine[2], lat: nine[1].lat + 0.0027 };
  assert.equal(clusterAround(nine[0], [nine[0], nine[1], far]), null);
});

// A point `dx` metres east of the centre of map cell (q, r) (utils/mapHexGrid).
const M_PER_DEG_LAT = 111320;
const M_PER_DEG_LNG = 111320 * Math.cos((3.14 * Math.PI) / 180);
const inCell = (q, r, dx = 0) => ({
  lon: 101.4 + (45 * Math.sqrt(3) * (q + r / 2) + dx) / M_PER_DEG_LNG,
  lat: 2.9 + (45 * 1.5 * r) / M_PER_DEG_LAT,
});

test('together means the same map cell or one touching it, not a distance', () => {
  // 86 m apart, with a whole cell between theirs: not together (100 m was).
  const [west, east] = [inCell(230, 300, 35), inCell(232, 300, -35)];
  assert.deepEqual(mapHexCoordinates(west.lon, west.lat), [230, 300]);
  assert.deepEqual(mapHexCoordinates(east.lon, east.lat), [232, 300]);
  assert.equal(standTogether(west, east), false);
  // 148 m apart in touching cells: together.
  const [far, next] = [inCell(230, 300, -35), inCell(231, 300, 35)];
  assert.deepEqual(mapHexCoordinates(next.lon, next.lat), [231, 300]);
  assert.equal(standTogether(far, next), true);
  // The same cell.
  assert.equal(standTogether(west, inCell(230, 300, -20)), true);
  // A group links through the cells in between.
  const at = MYT('2026-11-04', '00:30:01');
  const chain = [230, 231, 232].map((q, index) => ({
    identityKey: `C${index}`,
    groupId: 'SP_X',
    cutMs: at + index * 1000,
    ...inCell(q, 300),
  }));
  assert.equal(clusterAround(chain[0], chain).length, 3);
  assert.equal(
    clusterAround(chain[0], [
      chain[0],
      chain[2],
      { ...chain[1], identityKey: 'C1', ...inCell(230, 302) },
    ]),
    null,
  );
});

test('without coordinates, only the same street links', () => {
  const blind = nine
    .slice(0, 3)
    .map((cut) => ({ ...cut, lat: null, lon: null, groupId: 'SP_JRB' }));
  assert.equal(clusterAround(blind[0], blind).length, 3);
  const mixed = [blind[0], blind[1], { ...blind[2], groupId: 'SP_SJRB' }];
  assert.equal(clusterAround(mixed[0], mixed), null);
});

test('"repeats daily": at least half the same lanterns, same clock time, days in a row', () => {
  const ids = nine.map((cut) => cut.identityKey);
  const previous = [];
  for (const back of [1, 2, 3]) {
    for (const id of ids.slice(0, 5)) {
      previous.push({ identityKey: id, cutMs: MYT('2026-10-02', '05:59:30') - back * 86400000 });
    }
  }
  // Four days back only 4 of 9 -- not half.
  for (const id of ids.slice(0, 4))
    previous.push({ identityKey: id, cutMs: MYT('2026-10-02', '06:01:00') - 4 * 86400000 });
  const streak = recurringStreak({
    cutMs: MYT('2026-10-02', '05:59:48'),
    memberIds: ids,
    previousCuts: previous,
  });
  assert.deepEqual(streak, { days: 3, since: '2026-09-29' });
  const otherTime = previous.map((cut) => ({ ...cut, cutMs: cut.cutMs + 2 * 3600000 }));
  assert.equal(
    recurringStreak({
      cutMs: MYT('2026-10-02', '05:59:48'),
      memberIds: ids,
      previousCuts: otherTime,
    }).days,
    0,
  );
});

test('the map: members carry the group; once it has ended each keeps its own state', () => {
  const active = groupView({
    id: 7,
    status: 'active',
    alert_key: 'blackout:cluster:S3_GW_01:1',
    latest_payload: {
      incident_id: 'BG-1',
      name: 'SP_JRB + SP_SJRB',
      member_ids: ['8F52', '8F53'],
      member_count: 2,
    },
  });
  const overlay = {
    memberToActive: new Map([['8F52', active]]),
  };
  const member = { node_id: '8F52', active_rule_id: 'R12' };
  const closedSilent = {
    node_id: '8E9C',
    active_rule_id: 'R12',
    last_seen: new Date(MYT('2026-10-02', '05:59:48')).toISOString(),
    expected_on: true,
  };
  const closedReported = {
    node_id: '8E9C',
    active_rule_id: 'R12',
    last_seen: new Date(MYT('2026-10-02', '18:45:00')).toISOString(),
    expected_on: true,
  };
  const other = { node_id: '1234', active_rule_id: 'R12', expected_on: true };
  applyBlackoutClusterOverlay([member, closedSilent, closedReported, other], overlay);
  assert.equal(member.blackout_cluster_id, 'BG-1');
  assert.equal(member.blackout_cluster_dark, true);
  // Members stay one critical fault each (user rule 2026-10-08): an E2 lantern
  // of a group closed at the switch-off is still an Individual supply loss.
  assert.equal(closedSilent.expected_on, true, 'its own R12 stands after the group closed');
  assert.equal(closedSilent.blackout_cluster_id, undefined);
  assert.equal(closedReported.expected_on, true, 'it has reported since: its own reading decides');
  assert.equal(other.expected_on, true);
  assert.equal(other.blackout_cluster_id, undefined);
});

/*
 * Revised 2026-10-05 for the two limitations of grouping without phase data:
 * a node can lose power without sending E2, and one phase can span gateways.
 */
const MIN = 60 * 1000;

test('lanterns on different gateways group together', () => {
  const split = nine
    .slice(0, 4)
    .map((cut, index) => ({ ...cut, gateway: index % 2 ? 's3-gw-55' : 's3-gw-01' }));
  assert.equal(clusterAround(split[0], split).length, 4);
});

test('a pair of E2s is enough to start looking, not a group on its own', () => {
  assert.equal(clusterAround(nine[0], nine.slice(0, 2), undefined, 2).length, 2);
  const e2 = (id) => ({ identityKey: id, evidence: 'e2' });
  const silent = (id) => ({ identityKey: id, evidence: 'silent' });
  assert.equal(formsGroup([e2('A'), e2('B')]), false, 'two lanterns');
  assert.equal(formsGroup([e2('A'), e2('B'), silent('C')]), true, 'two E2s and a silent neighbour');
  assert.equal(
    formsGroup([e2('A'), silent('B'), silent('C')]),
    false,
    'silence alone never starts a blackout',
  );
  assert.equal(formsGroup([e2('A'), e2('B'), e2('C')]), true);
});

test("a lantern's silence threshold is twice its usual gap, between 30 and 120 minutes", () => {
  const every = (minutes, count) =>
    Array.from({ length: count }, (_, index) => index * minutes * MIN);
  assert.equal(silenceThresholdMs(every(16, 10)), 32 * MIN, 's3-gw-01: a reading every ~16 min');
  assert.equal(silenceThresholdMs(every(5, 10)), 30 * MIN, 'never under 30 min');
  assert.equal(silenceThresholdMs(every(80, 4)), 120 * MIN, 'never over 120 min');
  assert.equal(silenceThresholdMs([0]), 45 * MIN, 'too few readings to tell');
});

// A neighbour that reported every 16 min with mains until just before a 05:59 cut.
const START = MYT('2026-10-02', '05:59:48');
const lit = (minutesBefore) => ({ atMs: START - minutesBefore * MIN, vrms: 243, ack: 'H1' });
const reportingNeighbour = [lit(100), lit(84), lit(68), lit(52), lit(36), lit(20), lit(4)];
const judge = (overrides = {}) =>
  judgeSilentNeighbour({
    readings: reportingNeighbour,
    startMs: START,
    nowMs: START + 40 * MIN,
    timetableOn: true,
    gatewayHeardMs: START + 38 * MIN,
    ...overrides,
  });

test('a neighbour silent since the cut, longer than its usual gap, with its gateway working, joins', () => {
  assert.deepEqual(judge(), { evidence: 'silent', thresholdMs: 32 * MIN });
});

test('not yet: silence shorter than its usual gap is a wait', () => {
  assert.equal(judge({ nowMs: START + 20 * MIN }).wait, true);
});

test('a neighbour whose gateway went quiet too does not join', () => {
  assert.equal(judge({ gatewayHeardMs: START + 10 * MIN }).reason, 'gateway_quiet');
  assert.equal(judge({ gatewayHeardMs: null }).reason, 'gateway_quiet');
});

test('a neighbour that still has mains, or was not reporting before, or was due off, does not join', () => {
  assert.equal(
    judge({ readings: [...reportingNeighbour, { atMs: START + 10 * MIN, vrms: 241, ack: 'H1' }] })
      .reason,
    'still_has_mains',
  );
  assert.equal(judge({ readings: [lit(200), lit(180)] }).reason, 'not_reporting_before');
  assert.equal(judge({ readings: [{ ...lit(4), vrms: 0 }] }).reason, 'not_reporting_before');
  assert.equal(judge({ timetableOn: false }).reason, 'timetable_off');
});

test('a reading with no mains after the cut confirms a neighbour at once', () => {
  const verdict = judge({
    readings: [...reportingNeighbour, { atMs: START + 2 * MIN, vrms: 0, ack: 'H1' }],
    nowMs: START + 3 * MIN,
  });
  assert.equal(verdict.evidence, 'no_mains');
});

// A group as stored: 2 E2 members and 2 silent ones.
const storedGroup = () => ({
  incident_id: 'BG-1',
  restored_ids: [],
  members: [
    { identity_key: 'A', group_id: 'S1', evidence: 'e2', cut_at: new Date(START).toISOString() },
    { identity_key: 'B', group_id: 'S1', evidence: 'e2', cut_at: new Date(START).toISOString() },
    {
      identity_key: 'C',
      group_id: 'S1',
      evidence: 'silent',
      cut_at: new Date(START).toISOString(),
    },
    {
      identity_key: 'D',
      group_id: 'S1',
      evidence: 'silent',
      cut_at: new Date(START).toISOString(),
    },
  ],
  member_ids: ['A', 'B', 'C', 'D'],
  member_count: 4,
});

test('a silent member that reports mains was never cut and leaves the group', () => {
  const result = afterMainsReading(storedGroup(), 'C');
  assert.equal(result.action, 'leave');
  assert.deepEqual(result.payload.member_ids, ['A', 'B', 'D']);
  assert.equal(result.payload.confirmed_count, 2);
  assert.equal(result.payload.silent_count, 1);
});

test('the group ends when half of its confirmed members have mains again', () => {
  const result = afterMainsReading(storedGroup(), 'A');
  assert.equal(result.action, 'resolve', 'one of two confirmed is half');
  assert.equal(result.reason, 'power_restored');
});

test('a group left with fewer than 3 lanterns by silent members leaving is not confirmed', () => {
  const first = afterMainsReading(storedGroup(), 'C');
  const second = afterMainsReading(first.payload, 'D');
  assert.equal(second.action, 'resolve');
  assert.equal(second.reason, 'not_confirmed');
});

test('the overview shows a dark member as blackout, whatever its last reading', () => {
  const recent = new Date(Date.now() - 20 * MIN).toISOString();
  const silentMember = {
    classification_authority: 'streetlight_rule_engine_v2',
    lifecycle_status: 'NORMAL',
    rule_id: 'R02',
    pwr: 190,
    effective_command: 'ON',
    last_seen: recent,
    blackout_cluster_dark: true,
  };
  assert.equal(resolveOverviewLanternStatus(silentMember), 'blackout');
  assert.notEqual(
    resolveOverviewLanternStatus({ ...silentMember, blackout_cluster_dark: false }),
    'blackout',
  );
});

test('an ended group that already recorded a cut is not formed again', () => {
  // 18 Oct: 22:45 S_JKL ended at 23:58 and was re-created at 00:02 from the
  // same E2s still in the pool.
  const ended = {
    latest_payload: {
      started_at: '2026-10-18T14:45:22.000Z',
      member_ids: ['9773', '96F4', '96F6'],
    },
  };
  const at = (iso, id) => ({ identityKey: id, cutMs: Date.parse(iso) });
  assert.equal(
    resolvedGroupCovers(ended, [
      at('2026-10-18T14:45:29.000Z', '96F4'),
      at('2026-10-18T14:45:30.000Z', '9771'),
    ]),
    true,
  );
  // The same lanterns cut again at 23:08: a group of its own.
  assert.equal(
    resolvedGroupCovers(ended, [
      at('2026-10-18T15:08:21.000Z', '96F4'),
      at('2026-10-18T15:08:31.000Z', '96F6'),
    ]),
    false,
  );
  // Other lanterns at the same moment: not covered.
  assert.equal(
    resolvedGroupCovers(ended, [
      at('2026-10-18T14:45:29.000Z', 'AAAA'),
      at('2026-10-18T14:45:30.000Z', 'BBBB'),
    ]),
    false,
  );
});

test('a reopened alert leaves a blackout group that has ended, not one still open', async () => {
  const { unlinkFromEndedGroup } = await import('../src/services/deviceAlertService.js');
  const finder = (status) => async () => (status ? { status } : null);
  assert.deepEqual(
    await unlinkFromEndedGroup({ merged_into_id: 97217 }, { findGroup: finder('resolved') }),
    { merged_into_id: null },
  );
  assert.deepEqual(
    await unlinkFromEndedGroup({ merged_into_id: 97217 }, { findGroup: finder(null) }),
    { merged_into_id: null },
  );
  assert.deepEqual(
    await unlinkFromEndedGroup({ merged_into_id: 101971 }, { findGroup: finder('active') }),
    {},
  );
  assert.deepEqual(
    await unlinkFromEndedGroup({ merged_into_id: null }, { findGroup: finder('resolved') }),
    {},
  );
});
