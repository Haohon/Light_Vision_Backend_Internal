import assert from 'node:assert/strict';
import test from 'node:test';

import {
  decodeOverviewSnapshot,
  encodeOverviewSnapshot,
} from '../src/services/overviewSnapshotStore.js';

/*
 * The live map's snapshots survive a restart (29 Oct): written a line of
 * points at a time and read back the same way, so neither direction holds the
 * API for the seconds one JSON.stringify of the city takes.
 */
test('a snapshot reads back as it was written, across point lines', async () => {
  const points = Array.from({ length: 2501 }, (_, index) => ({
    lantern_id: `L${index}`,
    lat: 3.1 + index / 1e6,
    status: index % 3 ? 'on' : 'off',
    last_seen: '2026-10-29T08:00:00.000Z',
    note: index === 7 ? 'line\nbreak and "quotes"' : null,
  }));
  const snapshot = {
    response: { summary: { total: points.length }, zones: [{ zone_id: 'A', total: 2 }] },
    density: { cells: [[1, 2, 3]] },
    points,
  };
  const body = await encodeOverviewSnapshot(snapshot);
  assert.ok(Buffer.isBuffer(body));
  const back = await decodeOverviewSnapshot(body);
  assert.deepEqual(back, snapshot);
  assert.equal(
    back.points[7].note,
    'line\nbreak and "quotes"',
    'a newline inside a value does not split a line',
  );
});

test('a snapshot without points or density still reads back', async () => {
  const back = await decodeOverviewSnapshot(await encodeOverviewSnapshot({ response: { a: 1 } }));
  assert.deepEqual(back, { response: { a: 1 }, density: null, points: [] });
});
