import test from 'node:test';
import assert from 'node:assert/strict';
import { historicalCarryFromMs } from '../src/controllers/analytics/historical.js';

// User, 17 Nov 2026: through the night (19:00-07:59) a silent lantern keeps the
// last fault its heartbeats showed since 19:00; by day (08:00-18:59) only a
// reading inside the hour counts.
const myt = (value) => Date.parse(`${value}+08:00`);

test("night hours carry from this night's 19:00", () => {
  for (const hour of [
    '2026-11-16T19:00:00',
    '2026-11-16T23:00:00',
    '2026-11-17T00:00:00',
    '2026-11-17T07:00:00',
    '2026-11-17T07:45:00',
  ]) {
    assert.equal(historicalCarryFromMs(myt(hour)), myt('2026-11-16T19:00:00'), hour);
  }
});

test('day hours carry nothing: the hour itself', () => {
  for (const hour of [
    '2026-11-17T08:00:00',
    '2026-11-17T12:00:00',
    '2026-11-17T18:00:00',
    '2026-11-17T18:30:00',
  ]) {
    assert.equal(historicalCarryFromMs(myt(hour)), myt(hour), hour);
  }
});
