/*
 * How far ahead of our clock a reading's own timestamp may be and still be a
 * reading of now, not a broken clock. ONE definition for every check: the
 * normalizer that decides whether to trust a device clock, the rule engine's
 * quality gate, the stored lantern state, the overview, manual-override and
 * switch-on carry-over. The browser keeps the same figure in
 * src/utils/deviceClock.js (frontend); test/device-clock.test.js pins them.
 *
 * Why it matters: node clocks run a second or two ahead of ours. Each of
 * these checks once had its own figure (0 s, 2 min, 120 s, 10 min). The rule
 * engine's 0 s held every reading stamped even a moment ahead: from 18:00 on
 * 21 Oct, 3,470 readings from 1,768 lanterns were never judged, and D1A8's
 * 19:27:30 power-up (which reached us at 19:27:28.6) left "No power" standing
 * all evening. A stamp further ahead than this is a wrong clock: the
 * normalizer replaces it with the Kafka arrival time.
 */
export const DEVICE_CLOCK_AHEAD_TOLERANCE_MS = 120_000;

// A timestamp too far ahead of `nowMs` to be a reading of now.
export function isAheadOfClock(stampMs, nowMs = Date.now()) {
  return (
    Number.isFinite(stampMs) &&
    Number.isFinite(nowMs) &&
    stampMs > nowMs + DEVICE_CLOCK_AHEAD_TOLERANCE_MS
  );
}
