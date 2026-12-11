/*
 * Which judged windows of a Historical night survive its rebuild.
 *
 * A night under way is rebuilt every minute until its 18:00 end, and each
 * rebuild used to start with nothing judged: every hour already judged was
 * judged again on its next request -- 0.2-0.7 s for the city's counts, up to
 * 2 s with every lantern, 4 s for a picked row's chart -- so a morning review
 * of last night moved at that pace all day (user, 27 Nov 2026: "it is slow
 * and keep loading"). A window's result now carries into the rebuild when:
 *
 *   - the window had closed an hour before the inputs it was judged on were
 *     read, so its readings and faults were in (HISTORICAL_CARRY_SETTLED_MS);
 *   - it was judged under 30 minutes ago, so what can still change a closed
 *     window -- a reading hours late, a lantern registered, a timetable
 *     edited -- shows within half an hour instead of a minute;
 *   - no rewrite of its window (invalidateHistoricalStore: a re-judge or a
 *     replay) was recorded after its inputs were read.
 *
 * A result with every lantern in it is 10-20 MB for the city, so only the
 * newest few keep their lanterns; the rest carry their counts.
 */

export const HISTORICAL_CARRY_SETTLED_MS = 60 * 60_000;
export const HISTORICAL_CARRY_MAX_AGE_MS = 30 * 60_000;
export const HISTORICAL_CARRY_POINTS_MAX = 24;
// The margin the night store gives a build (loadHistoricalNight `builtAt`), so
// a rewrite committed while the inputs were read still counts.
const REWRITE_MARGIN_MS = 60_000;

const windowOf = (result) => {
  const fromMs = result?.window?.hourStart?.getTime?.();
  const toMs = result?.window?.snapshotAt?.getTime?.();
  return Number.isFinite(fromMs) && Number.isFinite(toMs) ? { fromMs, toMs } : null;
};

/**
 * Whether one judged window may be served by the rebuild.
 *
 * @param {object} result  classifyHistoricalNightHour's result: `window`
 *   ({hourStart, snapshotAt}), `inputsAtMs`, `computedAtMs`.
 * @param {{nowMs: number, rewrites: Array<{fromMs:number, toMs:number, atMs:number}>}} context
 */
export function carriesIntoRebuild(result, { nowMs, rewrites = [] }) {
  const window = windowOf(result);
  if (!window) return false;
  const { inputsAtMs, computedAtMs } = result;
  if (!Number.isFinite(inputsAtMs) || !Number.isFinite(computedAtMs)) return false;
  if (window.toMs + HISTORICAL_CARRY_SETTLED_MS > inputsAtMs) return false;
  if (!(nowMs - computedAtMs <= HISTORICAL_CARRY_MAX_AGE_MS)) return false;
  return !rewrites.some(
    (rewrite) =>
      rewrite.atMs >= inputsAtMs - REWRITE_MARGIN_MS &&
      rewrite.fromMs <= window.toMs &&
      rewrite.toMs > window.fromMs,
  );
}

/**
 * The results a rebuild starts with, in their order: those that carry, the
 * newest `HISTORICAL_CARRY_POINTS_MAX` of them with their lanterns, and at
 * most `max` in all (the last ones, as the sub-hour cap keeps).
 */
export function carriedHistoricalResults(results, { nowMs, rewrites = [], max = Infinity }) {
  const kept = [];
  for (const [key, result] of results || []) {
    if (carriesIntoRebuild(result, { nowMs, rewrites })) kept.push([key, result]);
  }
  const within = Number.isFinite(max) ? kept.slice(-Math.max(0, max)) : kept;
  const withPoints = within
    .filter(([, result]) => result.points)
    .sort((a, b) => b[1].computedAtMs - a[1].computedAtMs);
  const shed = new Set(withPoints.slice(HISTORICAL_CARRY_POINTS_MAX).map(([key]) => key));
  return new Map(
    within.map(([key, result]) => [key, shed.has(key) ? { ...result, points: null } : result]),
  );
}

/**
 * The earliest rewrite that could stop any of these results carrying, or null
 * when there is nothing to carry.
 */
export function carryRewritesSince(results) {
  let earliest = Infinity;
  for (const result of results || []) {
    if (Number.isFinite(result?.inputsAtMs)) earliest = Math.min(earliest, result.inputsAtMs);
  }
  return Number.isFinite(earliest) ? earliest - REWRITE_MARGIN_MS : null;
}
