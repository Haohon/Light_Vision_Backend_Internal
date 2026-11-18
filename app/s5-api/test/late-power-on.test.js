import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyLatePowerOnOverlay,
  countFromMs,
  countsAsLate,
  detectLatePowerOn,
  displayEvening,
  expectedOnMs,
  groupLatePowerUps,
  judgePowerUp,
  refreshLatePowerOn,
  resetLatePowerOnCache,
} from '../src/services/latePowerOnService.js';

/*
| Late power ON (2026-10-14): the supply reached a lantern after its own
| timetable's switch-on, proven by the node's first power-up of the evening.
| Cases are the real ones from 10-13 Oct.
*/

const MYT = (date, hm) => `${date}T${hm}:00+08:00`;
const T_ON_1900 = Date.parse(MYT('2026-10-12', '19:00'));
const up = (hm, msg, extra = {}) => ({
  source_timestamp: new Date(
    Date.parse(MYT(hm.startsWith('0') ? '2026-10-13' : '2026-10-12', hm)),
  ).toISOString(),
  received_at: new Date(
    Date.parse(MYT(hm.startsWith('0') ? '2026-10-13' : '2026-10-12', hm)) + 5000,
  ).toISOString(),
  msg_id: String(msg),
  vrms: '242',
  zcd: '1',
  ...extra,
});
const morning = (hm, msg) => ({
  source_timestamp: new Date(Date.parse(MYT('2026-10-12', hm))).toISOString(),
  msg_id: String(msg),
});

test('a street whose supply came at 19:28 against a 19:00 timetable is late, by 28 minutes', () => {
  // B5ED (SP_4/109F): power cut at 06:53 (#10205), power-up at 19:28 (#10206).
  const verdict = judgePowerUp({
    powerUp: up('19:28', 10206),
    previous: morning('06:53', 10205),
    expectedOnAt: T_ON_1900,
  });
  assert.equal(verdict.status, 'late');
  assert.equal(Math.round(verdict.delayMinutes), 28);
});

test('the supply at 18:45, before the switch-on, is on time; within 15 minutes after it too', () => {
  assert.equal(
    judgePowerUp({
      powerUp: up('18:45', 10125),
      previous: morning('07:14', 10124),
      expectedOnAt: T_ON_1900,
    }).status,
    'on_time',
  );
  assert.equal(
    judgePowerUp({
      powerUp: up('19:10', 10125),
      previous: morning('07:14', 10124),
      expectedOnAt: T_ON_1900,
    }).status,
    'on_time',
  );
});

test('the timetable decides: 19:28 is on time for a street switched on at 19:30', () => {
  const t1930 = Date.parse(MYT('2026-10-12', '19:30'));
  assert.equal(
    judgePowerUp({
      powerUp: up('19:28', 10206),
      previous: morning('06:53', 10205),
      expectedOnAt: t1930,
    }).status,
    'on_time',
  );
  assert.equal(
    judgePowerUp({
      powerUp: up('19:28', 10206),
      previous: morning('06:53', 10205),
      expectedOnAt: NaN,
    }).reason,
    'no_timetable',
  );
});

test('a few messages lost round the morning switch-off still prove the node was off', () => {
  // 7CE4: last heard #10087 at 07:03, power-up #10090 at 19:28.
  assert.equal(
    judgePowerUp({
      powerUp: up('19:28', 10090),
      previous: morning('07:03', 10087),
      expectedOnAt: T_ON_1900,
    }).status,
    'late',
  );
  // A counter that went down is a node that was reset.
  assert.equal(
    judgePowerUp({
      powerUp: up('22:37', 10030),
      previous: morning('07:13', 10242),
      expectedOnAt: T_ON_1900,
    }).status,
    'late',
  );
});

test('the first heartbeat counts whatever its ack code (user rule, 2 Nov)', () => {
  // 90C0 (s3-gw-266), 1 Nov: silent since the morning, first heard by an H1
  // at 00:35 with its counter 23 on -- late by 5 h 35 min.
  const h1 = judgePowerUp({
    powerUp: up('00:35', 10023, { ack_code: 'H1' }),
    previous: morning('05:38', 10000),
    expectedOnAt: T_ON_1900,
  });
  assert.equal(h1.status, 'late');
  assert.equal(Math.round(h1.delayMinutes), 335);
  // 10 Oct: B5ED's counter jumped 37 across the gap; still late.
  assert.equal(
    judgePowerUp({
      powerUp: up('23:26', 10144),
      previous: { source_timestamp: '2026-10-09T15:02:00.000Z', msg_id: '10106' },
      expectedOnAt: T_ON_1900,
    }).status,
    'late',
  );
  // A first message that reports no mains (an E2 at 0 V) is heard all the same.
  assert.equal(
    judgePowerUp({
      powerUp: up('22:48', 10058, { ack_code: 'E2', vrms: '0', zcd: '1' }),
      previous: morning('06:35', 10054),
      expectedOnAt: T_ON_1900,
    }).status,
    'late',
  );
});

test('what is not late power: a mid-night restore, a wrong clock', () => {
  // ADA5: cut at 22:14, power-up at 22:18 -- a supply loss, not late power.
  assert.equal(
    judgePowerUp({
      powerUp: up('22:18', 10140),
      previous: {
        source_timestamp: new Date(Date.parse(MYT('2026-10-12', '22:14'))).toISOString(),
        msg_id: '10139',
      },
      expectedOnAt: T_ON_1900,
    }).reason,
    'not_first_of_evening',
  );
  assert.equal(
    judgePowerUp({
      powerUp: up('19:28', 10206, { received_at: '2026-10-12T14:00:00.000Z' }),
      previous: morning('06:53', 10205),
      expectedOnAt: T_ON_1900,
    }).reason,
    'clock_disagrees',
  );
});

test('a power-up after more than 36 h of silence is late too, with no counter to check', () => {
  // 513C (JSBESI), 1 Nov: nothing since 31 Oct, E1 at 23:56.
  const verdict = judgePowerUp({
    powerUp: up('23:56', 10042),
    previous: {},
    expectedOnAt: T_ON_1900,
  });
  assert.equal(verdict.status, 'late');
  assert.equal(Math.round(verdict.delayMinutes), 296);
});

// User, 12 Nov 2026: at 19:00 the count starts again from 0 (it was 19:15).
test('the evening shown: last night until 19:00, tonight from it', () => {
  assert.equal(displayEvening(Date.parse(MYT('2026-10-13', '02:00'))), '2026-10-12');
  assert.equal(displayEvening(Date.parse(MYT('2026-10-13', '13:00'))), '2026-10-12');
  assert.equal(displayEvening(Date.parse(MYT('2026-10-13', '18:59'))), '2026-10-12');
  assert.equal(displayEvening(Date.parse(MYT('2026-10-13', '19:00'))), '2026-10-13');
  assert.equal(displayEvening(Date.parse(MYT('2026-10-13', '19:14'))), '2026-10-13');
  assert.equal(expectedOnMs('2026-10-12', 19 * 60), T_ON_1900);
  assert.equal(
    expectedOnMs('2026-10-12', 30),
    Date.parse(MYT('2026-10-13', '00:30')),
    'after midnight is the next morning',
  );
});

test('the overlay stamps late lanterns only, counts streets, and says when it has not judged yet', async () => {
  resetLatePowerOnCache();
  const now = Date.parse(MYT('2026-10-13', '10:00'));
  const points = [
    { node_id: 'B5ED', group_id: 'SP_4/109F' },
    { node_id: 'B603', group_id: 'SP_4/109F' },
    { node_id: 'D9D6', group_id: 'SP_JPCG' },
    { node_id: 'ADAB', group_id: 'SP_JDU' },
    { node_id: 'SELM', group_id: 'SP_X' },
  ];
  const before = applyLatePowerOnOverlay(points, { nowMs: now, refresh: () => {} });
  assert.equal(before.ready, false, 'a dash, not a zero, until judged');

  const verdicts = (late) =>
    new Map(
      late.map(([id, delay]) => [
        id,
        { status: delay === null ? 'on_time' : 'late', delayMinutes: delay ?? 0 },
      ]),
    );
  const byEvening = {
    '2026-10-12': verdicts([
      ['B5ED', 28.4],
      ['B603', 28.5],
      ['D9D6', 79.6],
      ['ADAB', null],
    ]),
    '2026-10-11': verdicts([
      ['B5ED', 27.9],
      ['D9D6', 79.1],
    ]),
  };
  const detect = async (evening) => byEvening[evening] || new Map();
  // Two passes: the shown evening and one past evening each.
  for (let pass = 0; pass < 7; pass += 1) await refreshLatePowerOn({ nowMs: now, detect });

  const summary = applyLatePowerOnOverlay(points, { nowMs: now, refresh: () => {} });
  assert.deepEqual(
    { ready: summary.ready, lanterns: summary.lanterns, streets: summary.streets },
    { ready: true, lanterns: 3, streets: 2 },
  );
  assert.equal(points[0].late_power_on_min, 28);
  assert.equal(points[0].late_power_on_nights, 2, 'late on 11 and 12 Oct');
  assert.equal(points[1].late_power_on_nights, 1);
  assert.equal(points[2].late_power_on_min, 80);
  assert.equal(points[3].late_power_on_min, undefined, 'on time: untouched');
  assert.equal(points[4].late_power_on_min, undefined);
});

test("the detector reads each lantern's own timetable once per evening", async () => {
  let lookups = 0;
  const rows = [
    {
      identity_key: 'B5ED',
      node_id: 'B5ED',
      ...up('20:28', 10206),
      previous_timestamp: morning('06:53', 0).source_timestamp,
      previous_msg_id: '10205',
    },
  ];
  const onMinuteOf = async () => {
    lookups += 1;
    return { onMinute: 19 * 60, source: 'config' };
  };
  const nowMs = Date.parse(MYT('2026-10-12', '20:30'));
  const first = await detectLatePowerOn('2026-10-12', {
    query: async () => rows,
    onMinuteOf,
    nowMs,
  });
  assert.equal(first.get('B5ED').status, 'late');
  await detectLatePowerOn('2026-10-12', {
    query: async () => rows,
    onMinuteOf,
    known: first,
    nowMs,
  });
  assert.equal(lookups, 1);
});

/*
| Counted from 20:00 (user rule 18 Nov, replacing the 4 Nov 9 pm clear): a
| lantern first heard at or after 20:00 is late from then on and stays until
| the next evening; one first heard before 20:00 is never late power ON, and
| nothing is cleared any more. Only a lantern's first heartbeat of the cycle
| is judged, so one heard before 20:00 never comes back on a later message.
*/

const COUNT_FROM_1012 = Date.parse(MYT('2026-10-12', '20:00'));

test('only a lantern first heard at or after 20:00 is late; nothing clears at 21:00', async () => {
  const row = (id, hm, extra = {}) => ({
    identity_key: id,
    node_id: id,
    ...up(hm, 10206),
    previous_timestamp: morning('06:53', 0).source_timestamp,
    previous_msg_id: '10205',
    ...extra,
  });
  // C8B2 (SP_S2/137C, 3 Nov): first heard 19:15:02, silent until 21:44.
  const c8b2 = row('C8B2', '19:15');
  c8b2.source_timestamp = new Date(Date.parse(MYT('2026-10-12', '19:15')) + 2000).toISOString();
  c8b2.received_at = new Date(Date.parse(c8b2.source_timestamp) + 3000).toISOString();
  const rows = [
    c8b2,
    row('B5ED', '19:28'),
    row('D001', '20:00'),
    row('D002', '20:40'),
    row('C8BB', '21:47'),
    row('ADA5', '22:35'),
    row('B603', '07:20'),
  ];
  const onMinuteOf = async () => ({ onMinute: 19 * 60, offMinute: 7 * 60, source: 'config' });
  const judge = (hm) =>
    detectLatePowerOn('2026-10-12', {
      query: async () => rows,
      onMinuteOf,
      nowMs: Date.parse(MYT(hm.startsWith('0') ? '2026-10-13' : '2026-10-12', hm)),
    });

  assert.equal(countFromMs('2026-10-12'), COUNT_FROM_1012);
  for (const hm of ['20:30', '21:05', '09:40']) {
    const verdicts = await judge(hm);
    for (const id of ['C8B2', 'B5ED']) {
      assert.equal(verdicts.get(id).status, 'not_counted', `${id} at ${hm}: heard before 20:00`);
      assert.equal(verdicts.get(id).reason, 'before_count_from');
    }
    for (const id of ['D001', 'D002', 'C8BB', 'ADA5'])
      assert.equal(verdicts.get(id).status, 'late', `${id} at ${hm}: heard from 20:00`);
    assert.equal(verdicts.get('D002').clearedAt, undefined, 'nothing is cleared');
    assert.equal(verdicts.get('B603').reason, 'after_switch_off');
  }
});

test('verdicts kept before 18 Nov are read by their power-up time', () => {
  const at = (hm) => new Date(Date.parse(MYT('2026-10-12', hm))).toISOString();
  const evening = '2026-10-12';
  assert.equal(countsAsLate({ status: 'cleared', powerUpAt: at('19:30') }, evening), false);
  assert.equal(countsAsLate({ status: 'cleared', powerUpAt: at('20:30') }, evening), true);
  assert.equal(countsAsLate({ status: 'late', powerUpAt: at('19:59') }, evening), false);
  assert.equal(countsAsLate({ status: 'late', powerUpAt: at('23:10') }, evening), true);
  assert.equal(countsAsLate({ status: 'on_time', powerUpAt: at('20:30') }, evening), false);
  assert.equal(countsAsLate({ status: 'late' }, evening), true, 'no time: trust the status');
});

test('a later heartbeat after a long silence is not a second power-up', () => {
  // The query hands over each lantern's FIRST heartbeat of the cycle only; a
  // first heartbeat that follows another within the silence is not judged.
  const verdict = judgePowerUp({
    powerUp: up('21:44', 0),
    previous: { source_timestamp: up('19:15', 0).source_timestamp },
    expectedOnAt: T_ON_1900,
  });
  assert.deepEqual(verdict, { status: 'invalid', reason: 'not_first_of_evening' });
});

test('lanterns not counted leave the map, the panel and their nights late', async () => {
  resetLatePowerOnCache();
  const now = Date.parse(MYT('2026-10-13', '10:00'));
  const points = [
    { node_id: 'B5ED', group_id: 'SP_4/109F' },
    { node_id: 'ADA5', group_id: 'SP_JDU' },
  ];
  const byEvening = {
    '2026-10-12': new Map([
      ['B5ED', { status: 'not_counted', delayMinutes: 28 }],
      ['ADA5', { status: 'late', delayMinutes: 215 }],
    ]),
    '2026-10-11': new Map([['ADA5', { status: 'not_counted', delayMinutes: 30 }]]),
    '2026-10-10': new Map([['ADA5', { status: 'late', delayMinutes: 80 }]]),
  };
  const detect = async (evening) => byEvening[evening] || new Map();
  for (let pass = 0; pass < 7; pass += 1) await refreshLatePowerOn({ nowMs: now, detect });
  const summary = applyLatePowerOnOverlay(points, { nowMs: now, refresh: () => {} });
  assert.equal(summary.lanterns, 1);
  assert.equal(points[0].late_power_on_min, undefined, 'heard before 20:00');
  assert.equal(points[1].late_power_on_min, 215);
  assert.equal(points[1].late_power_on_nights, 2, '12 and 10 Oct; 11 Oct was before 20:00');
});

/*
| Late power ON groups (user, 2 Nov; peers 4 Nov; whole groups 5 Nov): two late
| lanterns are linked when their power-ups are within 15 minutes of each other
| and they are at most two empty map cells apart (the 3D issue columns' 45 m
| grid) or on the same gateway; a group is every lantern linked to it, at
| least 3.
*/

// Metres north of a point on SP_4/109F, as a latitude.
const BASE = { lat: 3.0982, lon: 101.6872 };
const north = (metres) => Number((BASE.lat + metres / 111320).toFixed(7));
const lateAt = (identityKey, clock, metres, extra = {}) => ({
  identityKey,
  powerUpMs: Date.parse(MYT('2026-10-12', clock.slice(0, 5))) + Number(clock.slice(6) || 0) * 1000,
  delayMinutes: 28.4,
  lat: north(metres),
  lon: BASE.lon,
  groupId: 'SP_4/109F',
  parlimen: 'Parlimen Seputeh',
  ...extra,
});

test('late lanterns that came on together, close together, are one group', () => {
  const groups = groupLatePowerUps(
    [
      lateAt('B5ED', '19:28:02', 0),
      lateAt('B603', '19:28:05', 60),
      lateAt('B604', '19:28:11', 120, { groupId: 'SP_1/109F' }),
      lateAt('B605', '19:28:40', 180),
      // The next street along, but more than a quarter of an hour after the
      // last of them: its own timer.
      lateAt('B606', '19:45:05', 240),
      // Same moment, 2 km away: not the same supply.
      lateAt('D9D6', '19:28:03', 2000, { groupId: 'SP_JPCG' }),
    ],
    '2026-10-12',
  );
  assert.equal(groups.length, 1);
  const [group] = groups;
  assert.equal(group.id, 'late:2026-10-12:B5ED');
  assert.deepEqual(group.member_ids, ['B5ED', 'B603', 'B604', 'B605']);
  assert.equal(group.member_count, 4);
  assert.equal(group.name, 'SP_4/109F + SP_1/109F');
  assert.equal(
    group.power_up_at,
    new Date(Date.parse(MYT('2026-10-12', '19:28')) + 2000).toISOString(),
  );
  assert.equal(group.late_minutes, 28);
  assert.equal(group.parlimen, 'Parlimen Seputeh');
  assert.equal(group.positions.length, 4);
  assert.deepEqual(group.positions[0], [BASE.lon, Number(north(0).toFixed(6))]);
});

// East of BASE, as a longitude (the grid's metres per degree at 3.14 N).
const east = (metres) =>
  Number((BASE.lon + metres / (111320 * Math.cos((3.14 * Math.PI) / 180))).toFixed(7));

test('peers are late lanterns at most two empty cells apart, within 15 minutes', () => {
  // Three in one 45 m cell, the last 14 minutes after the first: one group.
  const [group] = groupLatePowerUps(
    [lateAt('C001', '19:28:00', 0), lateAt('C002', '19:35:00', 5), lateAt('C003', '19:42:00', 10)],
    '2026-10-12',
  );
  assert.deepEqual(group.member_ids, ['C001', 'C002', 'C003']);
  // The same minute, but each four cells (320 m) from the next: no peers.
  const apart = (key, metres) => ({ ...lateAt(key, '19:28:00', 0), lon: east(metres) });
  assert.deepEqual(
    groupLatePowerUps([apart('D001', 0), apart('D002', 320), apart('D003', 640)], '2026-10-12'),
    [],
  );
  // Three cells (230 m) apart -- two empty cells between -- still peers.
  const [gap] = groupLatePowerUps(
    [apart('F001', 0), apart('F002', 230), apart('F003', 460)],
    '2026-10-12',
  );
  assert.deepEqual(gap.member_ids, ['F001', 'F002', 'F003']);
  // A chain of touching cells is one group, as one feeder along a street.
  const along = (key, metres, clock) => ({ ...lateAt(key, clock, 0), lon: east(metres) });
  const [street] = groupLatePowerUps(
    [along('E001', 0, '19:28:00'), along('E002', 70, '19:30:00'), along('E003', 140, '19:31:00')],
    '2026-10-12',
  );
  assert.deepEqual(street.member_ids, ['E001', 'E002', 'E003']);
});

// Bandar Tun Razak, night of 4 Nov: s3-gw-108's lanterns were first heard
// one after another from 01:09 to 02:49 and were cut into 20 groups by a
// window counted from each group's first lantern.
test('a stream of power-ups with no quarter-hour gap is one group, however long', () => {
  const stream = Array.from({ length: 11 }, (_, index) =>
    lateAt(
      `S${String(index).padStart(3, '0')}`,
      `19:${String(20 + index * 3).padStart(2, '0')}:00`,
      index * 5,
    ),
  );
  // ...then a 16-minute pause: what comes after is another group.
  const after = ['20:06', '20:07', '20:08'].map((clock, index) => lateAt(`T00${index}`, clock, 0));
  const groups = groupLatePowerUps([...stream, ...after], '2026-10-12');
  assert.equal(groups.length, 2);
  assert.equal(groups[0].member_count, 11);
  assert.equal(
    groups[0].power_up_at,
    new Date(Date.parse(MYT('2026-10-12', '19:20'))).toISOString(),
  );
  assert.equal(
    groups[0].last_power_up_at,
    new Date(Date.parse(MYT('2026-10-12', '19:50'))).toISOString(),
  );
  assert.deepEqual(groups[1].member_ids, ['T000', 'T001', 'T002']);
});

test('late lanterns first heard through one gateway together are one group, however far apart', () => {
  const far = (key, metres, gatewayId) => ({
    ...lateAt(key, '19:28:00', 0, { gatewayId }),
    lon: east(metres),
  });
  const [group] = groupLatePowerUps(
    [far('G001', 0, 's3-gw-108'), far('G002', 1500, 's3-gw-108'), far('G003', 3000, 's3-gw-108')],
    '2026-10-12',
  );
  assert.deepEqual(group.member_ids, ['G001', 'G002', 'G003']);
  assert.deepEqual(group.gateways, ['s3-gw-108']);
  // Different gateways, as far apart: nothing links them.
  assert.deepEqual(
    groupLatePowerUps(
      [far('H001', 0, 's3-gw-1'), far('H002', 1500, 's3-gw-2'), far('H003', 3000, 's3-gw-3')],
      '2026-10-12',
    ),
    [],
  );
});

test('a group on many streets is named by its three largest, and carries its delay range', () => {
  const streets = ['A', 'A', 'B', 'B', 'C', 'D', 'E'];
  const [group] = groupLatePowerUps(
    streets.map((street, index) =>
      lateAt(`N00${index}`, '19:28:00', index * 10, { groupId: street, delayMinutes: 28 + index }),
    ),
    '2026-10-12',
  );
  assert.equal(group.name, 'A + B + C + 2 more');
  assert.equal(group.streets.length, 5);
  assert.equal(group.late_minutes, 28);
  assert.equal(group.late_minutes_max, 34);
});

test('two late lanterns are not a group, as two power cuts are not a blackout', () => {
  assert.deepEqual(
    groupLatePowerUps(
      [lateAt('B5ED', '19:28:02', 0), lateAt('B603', '19:28:05', 60)],
      '2026-10-12',
    ),
    [],
  );
});

test('a lantern placed nowhere joins by its street, and is in the group but not in its outline', () => {
  const [group] = groupLatePowerUps(
    [
      lateAt('B5ED', '19:28:02', 0),
      lateAt('B603', '19:28:05', 60),
      lateAt('B604', '19:28:08', 0, { lat: null, lon: null }),
    ],
    '2026-10-12',
  );
  assert.equal(group.member_count, 3);
  assert.equal(group.positions.length, 2);
});

test('the overlay sends the groups of the late lanterns it stamped', async () => {
  resetLatePowerOnCache();
  const now = Date.parse(MYT('2026-10-13', '10:00'));
  const at = (clock) => new Date(Date.parse(MYT('2026-10-12', clock))).toISOString();
  const verdict = (clock) => ({ status: 'late', delayMinutes: 28.4, powerUpAt: at(clock) });
  const verdicts = new Map([
    ['B5ED', verdict('19:28')],
    ['B603', verdict('19:28')],
    ['B604', verdict('19:28')],
    ['D9D6', verdict('20:19')],
  ]);
  for (let pass = 0; pass < 7; pass += 1)
    await refreshLatePowerOn({
      nowMs: now,
      detect: async (evening) => (evening === '2026-10-12' ? verdicts : new Map()),
    });
  const point = (node_id, metres, group_id = 'SP_4/109F') => ({
    node_id,
    group_id,
    parlimen: 'Parlimen Seputeh',
    lat: north(metres),
    lng: BASE.lon,
  });
  const points = [
    point('B5ED', 0),
    point('B603', 50),
    point('B604', 100),
    point('D9D6', 3000, 'SP_JPCG'),
  ];
  const summary = applyLatePowerOnOverlay(points, { nowMs: now, refresh: () => {} });
  assert.equal(summary.lanterns, 4);
  assert.equal(summary.groups.length, 1, 'D9D6 is late on its own');
  assert.deepEqual(summary.groups[0].member_ids, ['B5ED', 'B603', 'B604']);
  assert.deepEqual(summary.groups[0].parliaments, ['Parlimen Seputeh']);
});
