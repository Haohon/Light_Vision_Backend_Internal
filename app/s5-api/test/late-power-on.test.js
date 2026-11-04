import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyLatePowerOnOverlay,
  clearAtMs,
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

test('the evening shown: last night until 19:15, tonight after it', () => {
  assert.equal(displayEvening(Date.parse(MYT('2026-10-13', '02:00'))), '2026-10-12');
  assert.equal(displayEvening(Date.parse(MYT('2026-10-13', '13:00'))), '2026-10-12');
  assert.equal(displayEvening(Date.parse(MYT('2026-10-13', '19:14'))), '2026-10-12');
  assert.equal(displayEvening(Date.parse(MYT('2026-10-13', '19:16'))), '2026-10-13');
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
      ...up('19:28', 10206),
      previous_timestamp: morning('06:53', 0).source_timestamp,
      previous_msg_id: '10205',
    },
  ];
  const onMinuteOf = async () => {
    lookups += 1;
    return { onMinute: 19 * 60, source: 'config' };
  };
  const nowMs = Date.parse(MYT('2026-10-12', '20:00'));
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
| 9 pm clear (user rule 4 Nov): late before 21:00 shows at once and is cleared
| at 21:00, whatever the lantern sent after. Late from 21:00 to the 07:00
| switch-off stays until the next evening. Only a lantern's first heartbeat of
| the cycle is judged, so one heard before 21:00 never comes back on a later
| message.
*/

const CLEAR_1012 = Date.parse(MYT('2026-10-12', '21:00'));

test('at 21:00 every lantern late before it clears; one first heard after 21:00 stays', async () => {
  const row = (id, hm, extra = {}) => ({
    identity_key: id,
    node_id: id,
    ...up(hm, 10206),
    previous_timestamp: morning('06:53', 0).source_timestamp,
    previous_msg_id: '10205',
    ...extra,
  });
  // C8B2 (SP_S2/137C, 3 Nov): first heard 19:15:02, silent until 21:44 --
  // under the 2 Nov rule that gap kept it late all night.
  const c8b2 = row('C8B2', '19:15');
  c8b2.source_timestamp = new Date(Date.parse(MYT('2026-10-12', '19:15')) + 2000).toISOString();
  c8b2.received_at = new Date(Date.parse(c8b2.source_timestamp) + 3000).toISOString();
  const rows = [
    c8b2,
    row('B5ED', '19:28'),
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

  assert.equal(clearAtMs('2026-10-12'), CLEAR_1012);
  const before = await judge('20:30');
  assert.equal(before.get('C8B2').status, 'late', '15 min 2 s after 19:00: past the grace');
  assert.equal(before.get('B5ED').status, 'late');

  const after = await judge('21:05');
  for (const id of ['C8B2', 'B5ED']) {
    assert.equal(after.get(id).status, 'cleared', `${id}: late before 21:00`);
    assert.equal(after.get(id).clearedAt, new Date(CLEAR_1012).toISOString());
  }
  assert.equal(after.get('C8BB').status, 'late', 'first heard 21:47: counted');
  assert.equal(after.get('ADA5').status, 'late', 'first heard 22:35: counted');

  const morningAfter = await judge('09:40');
  assert.equal(morningAfter.get('C8B2').status, 'cleared', 'still cleared the morning after');
  assert.equal(morningAfter.get('C8BB').status, 'late', 'still late the morning after');
  assert.equal(after.get('B603').status, 'invalid', 'after the 07:00 switch-off');
  assert.equal(after.get('B603').reason, 'after_switch_off');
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

test('cleared lanterns leave the map and the panel but count in their nights late', async () => {
  resetLatePowerOnCache();
  const now = Date.parse(MYT('2026-10-13', '10:00'));
  const points = [
    { node_id: 'B5ED', group_id: 'SP_4/109F' },
    { node_id: 'ADA5', group_id: 'SP_JDU' },
  ];
  const byEvening = {
    '2026-10-12': new Map([
      ['B5ED', { status: 'cleared', delayMinutes: 28 }],
      ['ADA5', { status: 'late', delayMinutes: 215 }],
    ]),
    '2026-10-11': new Map([['ADA5', { status: 'cleared', delayMinutes: 30 }]]),
  };
  const detect = async (evening) => byEvening[evening] || new Map();
  for (let pass = 0; pass < 7; pass += 1) await refreshLatePowerOn({ nowMs: now, detect });
  const summary = applyLatePowerOnOverlay(points, { nowMs: now, refresh: () => {} });
  assert.equal(summary.lanterns, 1);
  assert.equal(points[0].late_power_on_min, undefined, 'cleared at 21:00');
  assert.equal(points[1].late_power_on_min, 215);
  assert.equal(points[1].late_power_on_nights, 2, 'late on 11 Oct too, though cleared');
});

/*
| Late power ON groups (user, 2 Nov): grouped the way blackout groups are --
| power-ups within a minute of each other, each lantern within 100 m of
| another, at least 3 lanterns.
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
      // The next street along, but a minute and a half later: its own timer.
      lateAt('B606', '19:29:40', 240),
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
