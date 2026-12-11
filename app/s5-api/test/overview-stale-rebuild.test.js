import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../src/config/db.js';

import {
  __overviewCacheTestHooks,
  expireOverviewSnapshotsForFleetChange,
  isOverviewSnapshotFresh,
  overviewSnapshotCacheKey,
} from '../src/controllers/analyticsController.js';

const {
  primeOverviewSnapshotForTest,
  beginOverviewSnapshotBuildForTest,
  getCachedOverviewSnapshotForTest,
  clearOverviewSnapshotForTest,
} = __overviewCacheTestHooks;

after(async () => {
  await sequelize.close();
});

/*
 * 19 Oct 19:00: Seputeh's snapshot had just passed its TTL. The request that
 * found it was answered from it and started a rebuild behind it -- and the
 * rebuild's own read deleted it, so every later request waited on the
 * rebuild, which took four minutes. The map kept its 18:50 data across the
 * 19:00 switch-on.
 */
test('a rebuild past the TTL keeps serving the previous snapshot', () => {
  const query = { parlimen: 'STALE TEST AREA' };
  const key = overviewSnapshotCacheKey(query);
  primeOverviewSnapshotForTest(key, { marker: 'previous' });
  expireOverviewSnapshotsForFleetChange(); // just past its TTL, inside serve-stale

  // The rebuild's own read (no stale) finds nothing it may reuse ...
  const forced = getCachedOverviewSnapshotForTest(query, { allowStale: false });
  assert.equal(forced.snapshot, null);
  assert.equal(forced.inFlight, null);
  beginOverviewSnapshotBuildForTest(key);

  // ... but a request arriving while it runs is answered from the previous one.
  const during = getCachedOverviewSnapshotForTest(query);
  assert.equal(during.snapshot?.marker, 'previous');
  assert.equal(during.inFlight, null);
  clearOverviewSnapshotForTest(key);
});

test("the warm job's freshness check does not drop a stale snapshot", () => {
  const query = { parlimen: 'STALE TEST AREA 2' };
  const key = overviewSnapshotCacheKey(query);
  primeOverviewSnapshotForTest(key, { marker: 'previous' });
  expireOverviewSnapshotsForFleetChange();
  assert.equal(isOverviewSnapshotFresh(query), false);
  assert.equal(getCachedOverviewSnapshotForTest(query).snapshot?.marker, 'previous');
  clearOverviewSnapshotForTest(key);
});

/*
 * A field report written since a view's overlay was built (user, 23 Nov 2026:
 * "show on map and hide is not working"): the next request waits for the
 * rebuild instead of being answered from the overlay without it.
 */
test('a field report change is never answered from the overlay built before it', async () => {
  const { overlayServeMode } = await import('../src/controllers/analytics/overviewOverlay.js');
  const snapshot = { points: [{}] };
  const revisions = { reportRevision: 4, clusterRevision: 1, lateRevision: 1, stateRevision: 9 };
  const nowMs = 1_000_000;
  const entry = { value: { points: [] }, at: nowMs - 5_000, base: snapshot, revisions };
  assert.equal(overlayServeMode(entry, snapshot, revisions, nowMs), 'current');
  // A heartbeat moved a lantern: answered at once, rebuilt behind.
  assert.equal(
    overlayServeMode(entry, snapshot, { ...revisions, stateRevision: 10 }, nowMs),
    'stale',
  );
  // An operator hid a lantern: wait for the rebuild.
  assert.equal(
    overlayServeMode(entry, snapshot, { ...revisions, reportRevision: 5 }, nowMs),
    'rebuild',
  );
  assert.equal(
    overlayServeMode(
      { value: null, at: 0, base: null, revisions: null },
      snapshot,
      revisions,
      nowMs,
    ),
    'rebuild',
  );
});
