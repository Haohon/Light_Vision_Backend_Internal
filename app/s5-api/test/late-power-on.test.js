import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyLatePowerOnOverlay,
  detectLatePowerOn,
  displayEvening,
  expectedOnMs,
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

test('what is not late power: a network gap, a mid-night restore, a wrong clock, no mains', () => {
  // 10 Oct: B5ED's counter jumped 37 -- it was powered, only not heard.
  assert.equal(
    judgePowerUp({
      powerUp: up('23:26', 10144),
      previous: { source_timestamp: '2026-10-09T15:02:00.000Z', msg_id: '10106' },
      expectedOnAt: T_ON_1900,
    }).reason,
    'messages_lost',
  );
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
  assert.equal(
    judgePowerUp({
      powerUp: up('19:28', 10206, { vrms: '0', zcd: '0' }),
      previous: morning('06:53', 10205),
      expectedOnAt: T_ON_1900,
    }).reason,
    'no_mains',
  );
  assert.equal(
    judgePowerUp({ powerUp: up('19:28', 10206), previous: {}, expectedOnAt: T_ON_1900 }).reason,
    'no_previous_message',
  );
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
  const first = await detectLatePowerOn('2026-10-12', { query: async () => rows, onMinuteOf });
  assert.equal(first.get('B5ED').status, 'late');
  await detectLatePowerOn('2026-10-12', { query: async () => rows, onMinuteOf, known: first });
  assert.equal(lookups, 1);
});
