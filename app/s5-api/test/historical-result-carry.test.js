import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HISTORICAL_CARRY_MAX_AGE_MS,
  HISTORICAL_CARRY_POINTS_MAX,
  carriedHistoricalResults,
  carriesIntoRebuild,
  carryRewritesSince,
} from '../src/services/historicalResultCarry.js';

const HOUR = 60 * 60_000;
// 27 Nov 2026 10:00 +08:00: the 26 Nov night is still under way.
const NOW = Date.parse('2026-11-27T10:00:00+08:00');

// The result of the hour starting at `start` (+08:00), judged on inputs read
// at `inputsAt` and computed at `computedAt`.
const judged = (start, { inputsAt = NOW - 60_000, computedAt = NOW - 60_000, points } = {}) => {
  const fromMs = Date.parse(`${start}+08:00`);
  return {
    counts: { total: 1 },
    points: points ?? null,
    window: { hourStart: new Date(fromMs), snapshotAt: new Date(fromMs + HOUR - 1) },
    inputsAtMs: inputsAt,
    computedAtMs: computedAt,
  };
};

test('an hour that had closed an hour before its inputs were read carries', () => {
  assert.equal(carriesIntoRebuild(judged('2026-11-27T02:00:00'), { nowMs: NOW }), true);
});

test('the hour under way, or one closed under an hour before, is judged again', () => {
  assert.equal(carriesIntoRebuild(judged('2026-11-27T09:00:00'), { nowMs: NOW }), false);
  // Closed at 09:00, inputs read at 09:59: not yet settled.
  assert.equal(carriesIntoRebuild(judged('2026-11-27T08:00:00'), { nowMs: NOW }), false);
  // Closed at 08:00, inputs read at 09:59: settled.
  assert.equal(carriesIntoRebuild(judged('2026-11-27T07:00:00'), { nowMs: NOW }), true);
});

test('a result judged over half an hour ago is judged again', () => {
  const old = judged('2026-11-27T02:00:00', {
    inputsAt: NOW - HISTORICAL_CARRY_MAX_AGE_MS - 120_000,
    computedAt: NOW - HISTORICAL_CARRY_MAX_AGE_MS - 1,
  });
  assert.equal(carriesIntoRebuild(old, { nowMs: NOW }), false);
  const recent = judged('2026-11-27T02:00:00', {
    inputsAt: NOW - HISTORICAL_CARRY_MAX_AGE_MS,
    computedAt: NOW - HISTORICAL_CARRY_MAX_AGE_MS,
  });
  assert.equal(carriesIntoRebuild(recent, { nowMs: NOW }), true);
});

test('a rewrite of the window after its inputs were read stops it carrying', () => {
  const result = judged('2026-11-27T02:00:00', { inputsAt: NOW - 10 * 60_000 });
  const window = { fromMs: Date.parse('2026-11-27T01:30:00+08:00') };
  window.toMs = window.fromMs + HOUR;
  // Re-judged after the read: judged again.
  assert.equal(
    carriesIntoRebuild(result, { nowMs: NOW, rewrites: [{ ...window, atMs: NOW - 5 * 60_000 }] }),
    false,
  );
  // Within the build's minute of margin: still counts.
  assert.equal(
    carriesIntoRebuild(result, {
      nowMs: NOW,
      rewrites: [{ ...window, atMs: NOW - 10 * 60_000 - 30_000 }],
    }),
    false,
  );
  // Long before the read: the inputs already had it.
  assert.equal(
    carriesIntoRebuild(result, { nowMs: NOW, rewrites: [{ ...window, atMs: NOW - 3 * HOUR }] }),
    true,
  );
  // Another window rewritten: no matter.
  const elsewhere = {
    fromMs: Date.parse('2026-11-26T20:00:00+08:00'),
    toMs: Date.parse('2026-11-26T21:00:00+08:00'),
    atMs: NOW - 60_000,
  };
  assert.equal(carriesIntoRebuild(result, { nowMs: NOW, rewrites: [elsewhere] }), true);
});

test('a result without its inputs time (an older build) is never carried', () => {
  const result = judged('2026-11-27T02:00:00');
  delete result.inputsAtMs;
  assert.equal(carriesIntoRebuild(result, { nowMs: NOW }), false);
});

test('only the newest results keep every lantern; the rest keep their counts', () => {
  const results = new Map();
  const total = HISTORICAL_CARRY_POINTS_MAX + 3;
  for (let index = 0; index < total; index += 1) {
    results.set(
      `key-${index}`,
      judged('2026-11-27T02:00:00', {
        computedAt: NOW - (total - index) * 1000,
        points: [[index]],
      }),
    );
  }
  const carried = carriedHistoricalResults(results, { nowMs: NOW });
  assert.equal(carried.size, total);
  assert.deepEqual([...carried.keys()], [...results.keys()]);
  const withPoints = [...carried.values()].filter((result) => result.points);
  assert.equal(withPoints.length, HISTORICAL_CARRY_POINTS_MAX);
  // The three oldest lost their lanterns but kept their counts.
  for (const index of [0, 1, 2]) {
    assert.equal(carried.get(`key-${index}`).points, null);
    assert.deepEqual(carried.get(`key-${index}`).counts, { total: 1 });
  }
  assert.notEqual(carried.get(`key-${total - 1}`).points, null);
});

test('the sub-hour cap keeps the last ones', () => {
  const results = new Map(['a', 'b', 'c', 'd'].map((key) => [key, judged('2026-11-27T02:00:00')]));
  assert.deepEqual(
    [...carriedHistoricalResults(results, { nowMs: NOW, max: 2 }).keys()],
    ['c', 'd'],
  );
});

test('the rewrites asked for start a minute before the oldest inputs', () => {
  assert.equal(carryRewritesSince([]), null);
  assert.equal(
    carryRewritesSince([
      judged('2026-11-27T02:00:00', { inputsAt: NOW - 5000 }),
      judged('2026-11-27T03:00:00', { inputsAt: NOW - 9000 }),
    ]),
    NOW - 9000 - 60_000,
  );
});
