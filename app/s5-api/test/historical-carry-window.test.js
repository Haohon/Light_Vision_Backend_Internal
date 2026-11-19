import test from 'node:test';
import assert from 'node:assert/strict';
import { historicalCarryFromMs } from '../src/controllers/analytics/historical.js';

// User, 17 Nov 2026: through the night (19:00-07:59) a silent lantern keeps the
// last fault its heartbeats showed; by day (08:00-18:59) only a reading inside
// the hour counts. User, 19 Nov 2026: a fault seen in the evening hour before
// 19:00 carries across 19:00, so the night's evidence starts at 18:00.
const myt = (value) => Date.parse(`${value}+08:00`);

test("night hours carry from this evening's 18:00", () => {
  for (const hour of [
    '2026-11-16T19:00:00',
    '2026-11-16T19:15:00',
    '2026-11-16T23:00:00',
    '2026-11-17T00:00:00',
    '2026-11-17T07:00:00',
    '2026-11-17T07:45:00',
  ]) {
    assert.equal(historicalCarryFromMs(myt(hour)), myt('2026-11-16T18:00:00'), hour);
  }
});

test('day hours carry nothing: the hour itself', () => {
  for (const hour of [
    '2026-11-17T08:00:00',
    '2026-11-17T12:00:00',
    '2026-11-17T18:00:00',
    '2026-11-17T18:30:00',
    '2026-11-17T18:45:00',
  ]) {
    assert.equal(historicalCarryFromMs(myt(hour)), myt(hour), hour);
  }
});

// 7360, night of 18 Nov: R08 standing since 5 Nov, heartbeats at 18:50:57 and
// 18:55:25, then nothing until 20:04:51. It showed at 18:45 and disappeared for
// every 19:00-19:45 window; each of those windows must now reach the 18:55 one.
test('7360: a fault last heard at 18:55 stands through the 19:00 hour', () => {
  const lastEvening = myt('2026-11-18T18:55:25');
  for (const window of ['19:00', '19:15', '19:30', '19:45']) {
    const carryFrom = historicalCarryFromMs(myt(`2026-11-18T${window}:00`));
    assert.ok(carryFrom <= lastEvening, window);
  }
  // Yesterday evening's readings never reach into tonight.
  assert.ok(historicalCarryFromMs(myt('2026-11-18T19:00:00')) > myt('2026-11-17T23:59:59'));
});
