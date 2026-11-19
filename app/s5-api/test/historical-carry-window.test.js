import test from 'node:test';
import assert from 'node:assert/strict';
import { historicalCarryFromMs } from '../src/controllers/analytics/historical.js';

// User, 17 Nov 2026: through the night a silent lantern keeps the last fault
// its heartbeats showed; by day only a reading inside the window counts.
// User, 19 Nov 2026: the night starts at 18:00 -- both the windows that carry
// (18:00-07:59) and the readings they carry from (since this evening's 18:00).
const myt = (value) => Date.parse(`${value}+08:00`);

test("night windows carry from this evening's 18:00", () => {
  for (const hour of [
    '2026-11-16T18:00:00',
    '2026-11-16T18:15:00',
    '2026-11-16T18:30:00',
    '2026-11-16T18:45:00',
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

test('day windows carry nothing: the window itself', () => {
  for (const hour of [
    '2026-11-17T08:00:00',
    '2026-11-17T12:00:00',
    '2026-11-17T17:00:00',
    '2026-11-17T17:45:00',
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
  assert.ok(historicalCarryFromMs(myt('2026-11-18T18:00:00')) > myt('2026-11-17T23:59:59'));
});

// A fault heard at 18:20 stays through the 18:30 and 18:45 windows (user,
// 19 Nov 2026), but a 17:50 daytime reading does not reach into the night.
test('evening windows keep a fault heard since 18:00, not before', () => {
  for (const window of ['18:30', '18:45']) {
    const carryFrom = historicalCarryFromMs(myt(`2026-11-18T${window}:00`));
    assert.ok(carryFrom <= myt('2026-11-18T18:20:00'), window);
    assert.ok(carryFrom > myt('2026-11-18T17:50:00'), window);
  }
});
