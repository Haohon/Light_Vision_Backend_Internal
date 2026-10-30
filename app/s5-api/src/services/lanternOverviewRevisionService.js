// Heartbeat ingestion calls invalidateLanternOverviewSnapshots() on every
// single classified device update -- with continuous telemetry from tens of
// thousands of devices that fires far more often than any HTTP request could
// reuse the snapshot cache in between, so the expensive lantern-overview CTE
// query ended up rebuilding on effectively every request instead of the
// intended ~60s. Throttling the revision bump bounds staleness to
// THROTTLE_MS instead of "however often heartbeats arrive" while still
// guaranteeing the latest change is never dropped (trailing-edge flush).
//
// The window must clear the rebuild cost comfortably or every rebuild just
// gets invalidated again before a single request (or the warm cron) can ever
// reuse it -- which is exactly what a too-short window did twice now: 3s
// originally, then 20s once the rebuild was measured at ~9-11s on a smaller
// fleet. Production logs against today's ~5000+ device fleet show the
// rebuild itself now takes 11-22s, i.e. it can already exceed a 20s window on
// its own, so raise the margin well past the worst observed cost instead of
// just past the average.
const THROTTLE_MS = Math.max(
  250,
  Number(process.env.LANTERN_OVERVIEW_INVALIDATE_THROTTLE_MS || 60_000),
);

let revision = 0;
let lastBumpAt = 0;
let pendingTimer = null;
const revisionListeners = new Set();

function bump() {
  revision += 1;
  lastBumpAt = Date.now();
  for (const listener of revisionListeners) {
    try {
      listener(revision);
    } catch {
      // A listener failing must not break invalidation for the others.
    }
  }
  return revision;
}

export function getLanternOverviewRevision() {
  return revision;
}

// The revision bump above and the overview warm cron each ran on their own
// independent ~60s timer, unsynchronized with each other. A bump could land
// at any point in the cron's cycle, instantly invalidating whatever it had
// just warmed -- so the next real request (or map load) still paid the full
// rebuild cost, and had to wait for the cron's own next tick (up to another
// 60s away) before the cache was warm again. Letting the warm cron subscribe
// here closes that gap to just the rebuild time itself.
export function onLanternOverviewRevisionChanged(listener) {
  if (typeof listener !== 'function') return () => {};
  revisionListeners.add(listener);
  return () => revisionListeners.delete(listener);
}

export function invalidateLanternOverviewSnapshots() {
  const now = Date.now();
  if (now - lastBumpAt >= THROTTLE_MS) {
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    return bump();
  }
  if (!pendingTimer) {
    pendingTimer = setTimeout(
      () => {
        pendingTimer = null;
        bump();
      },
      THROTTLE_MS - (now - lastBumpAt),
    );
  }
  return revision;
}
