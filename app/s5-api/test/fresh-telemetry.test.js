import test from 'node:test';
import assert from 'node:assert/strict';
import {
  freshTelemetrySinceMs,
  isFreshTelemetryTime,
} from '../src/controllers/analytics/shared.js';

// User, 17 Nov 2026: Fresh telemetry = a reading less than 60 minutes old,
// at any time of day (replaces the 12 Nov "since 18:30" rule).
const myt = (value) => Date.parse(`${value}+08:00`);

test('fresh telemetry: the window is the last 60 minutes', () => {
  assert.equal(freshTelemetrySinceMs(myt('2026-11-17T10:00:00')), myt('2026-11-17T09:00:00'));
  assert.equal(freshTelemetrySinceMs(myt('2026-11-17T18:30:00')), myt('2026-11-17T17:30:00'));
});

test('fresh telemetry: under 60 minutes old is fresh, at any hour', () => {
  const now = myt('2026-11-17T10:00:00');
  assert.equal(isFreshTelemetryTime(myt('2026-11-17T09:59:00'), now), true);
  assert.equal(isFreshTelemetryTime(myt('2026-11-17T09:00:01'), now), true);
  assert.equal(isFreshTelemetryTime(myt('2026-11-17T09:00:00'), now), false);
  // A night reading no longer stays counted through the day.
  assert.equal(isFreshTelemetryTime(myt('2026-11-16T23:00:00'), now), false);
  // Across 18:30 nothing resets: a 18:10 reading is still fresh at 18:40.
  assert.equal(isFreshTelemetryTime(myt('2026-11-17T18:10:00'), myt('2026-11-17T18:40:00')), true);
  // No reading, or one from a clock far ahead, is never fresh.
  assert.equal(isFreshTelemetryTime(NaN, now), false);
  assert.equal(isFreshTelemetryTime(myt('2026-11-17T13:00:00'), now), false);
});
