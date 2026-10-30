import test, { after } from 'node:test';
import assert from 'node:assert/strict';

import sequelize from '../src/config/db.js';
import { historicalWindowOf } from '../src/utils/historicalWindow.js';
import { getHistoricalV2HourContext } from '../src/controllers/analyticsController.js';
import { QUARTER_MS, readingsForWindowEnd } from '../src/services/historicalAreaStateService.js';

after(() => sequelize.close());

/*
 * The Historical rail's 15- and 30-minute steps (user, 23 Oct: "see by 15
 * minute and 30 minute and 1 hour window data change"). Until then every
 * request was a whole hour, so stepping a quarter changed nothing but the
 * cursor.
 */

test('a window is a whole hour unless a 15- or 30-minute span is asked for', () => {
  assert.deepEqual(historicalWindowOf({}), { span: 60, minute: 0 });
  assert.deepEqual(historicalWindowOf({ span: 60, minute: 30 }), { span: 60, minute: 0 });
  assert.deepEqual(historicalWindowOf({ span: '15', minute: '45' }), { span: 15, minute: 45 });
  assert.deepEqual(
    historicalWindowOf({ span: 30, minute: 45 }),
    { span: 30, minute: 30 },
    'aligned to its span',
  );
  assert.deepEqual(historicalWindowOf({ span: 15, minute: 50 }), { span: 15, minute: 45 });
  assert.deepEqual(
    historicalWindowOf({ span: 20, minute: 20 }),
    { span: 60, minute: 0 },
    'only 15 and 30',
  );
  assert.deepEqual(historicalWindowOf({ span: 15, minute: -5 }), { span: 15, minute: 0 });
});

test("the context of a quarter is that quarter, on the hour's night", () => {
  const now = new Date('2026-10-23T12:00:00+08:00');
  const hour = getHistoricalV2HourContext('2026-10-22', 23, now);
  assert.equal(hour.hourStart.toISOString(), new Date('2026-10-22T23:00:00+08:00').toISOString());
  assert.equal(
    hour.snapshotAt.toISOString(),
    new Date('2026-10-22T23:59:59.999+08:00').toISOString(),
  );
  const quarter = getHistoricalV2HourContext('2026-10-22', 23, now, { minute: 15, span: 15 });
  assert.equal(
    quarter.hourStart.toISOString(),
    new Date('2026-10-22T23:15:00+08:00').toISOString(),
  );
  assert.equal(
    quarter.snapshotAt.toISOString(),
    new Date('2026-10-22T23:29:59.999+08:00').toISOString(),
  );
  assert.equal(quarter.operationDate, hour.operationDate);
  // After midnight the hour is on the next calendar day, the same night.
  const late = getHistoricalV2HourContext('2026-10-22', 2, now, { minute: 30, span: 30 });
  assert.equal(late.hourStart.toISOString(), new Date('2026-10-23T02:30:00+08:00').toISOString());
  assert.equal(
    late.snapshotAt.toISOString(),
    new Date('2026-10-23T02:59:59.999+08:00').toISOString(),
  );
  // A quarter not yet reached is future.
  assert.equal(
    getHistoricalV2HourContext('2026-10-23', 12, now, { minute: 15, span: 15 }).isFuture,
    true,
  );
  assert.equal(
    getHistoricalV2HourContext('2026-10-23', 11, now, { minute: 45, span: 15 }).isFuture,
    false,
  );
});

test("a window is judged on each lantern's last reading in the hour up to its close", () => {
  const at = (hm) => Date.parse(`2026-10-22T${hm}:00+08:00`);
  const byQuarter = new Map([
    [
      at('22:15'),
      new Map([
        ['A', { tag: 'A 22:20' }],
        ['B', { tag: 'B 22:16' }],
      ]),
    ],
    [at('22:45'), new Map([['A', { tag: 'A 22:50' }]])],
    [at('23:15'), new Map([['B', { tag: 'B 23:20' }]])],
  ]);
  const quarter = (end) =>
    Object.fromEntries(
      [...readingsForWindowEnd(byQuarter, end)].map(([key, value]) => [key, value.tag]),
    );
  // 23:15-23:29: the hour before its close is 22:30-23:29.
  assert.deepEqual(quarter(at('23:29') + 59_999), { A: 'A 22:50', B: 'B 23:20' });
  // 23:00-23:14: B's 22:16 reading is still within the hour before its close.
  assert.deepEqual(quarter(at('23:14') + 59_999), { A: 'A 22:50', B: 'B 22:16' });
  // Without its 23:20 reading, by 23:29 B has not reported for over an hour.
  byQuarter.delete(at('23:15'));
  assert.deepEqual(quarter(at('23:29') + 59_999), { A: 'A 22:50' });
  byQuarter.set(at('23:15'), new Map([['B', { tag: 'B 23:20' }]]));
  // A whole hour (22:00-22:59) is that hour's own readings.
  assert.deepEqual(quarter(at('22:59') + 59_999), { A: 'A 22:50', B: 'B 22:16' });
  assert.equal(QUARTER_MS, 15 * 60_000);
});
