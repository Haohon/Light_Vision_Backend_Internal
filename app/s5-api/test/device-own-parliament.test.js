import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../src/config/db.js';

import { majorityParlimen } from '../src/services/blackoutClusterService.js';
import { newestOverviewReadingIso } from '../src/controllers/analyticsController.js';

after(async () => {
  await sequelize.close().catch(() => {});
});

/*
 * A lantern's own parliament (devices.parlimen, 12 Oct). A gateway can serve
 * lanterns across a parliament boundary -- s3-gw-56 is a Seputeh row carrying
 * Lembah Pantai lanterns such as D1D1 -- so a blackout group is filed where
 * most of its lanterns stand, not where its first member's gateway is.
 */
test('a blackout group is filed under the parliament most of its lanterns stand in', () => {
  assert.equal(
    majorityParlimen([
      'Parlimen Lembah Pantai',
      'Parlimen Lembah Pantai',
      'Parlimen Seputeh',
      null,
      '',
    ]),
    'Parlimen Lembah Pantai',
  );
  // Ties go to the alphabetically first, so a group is filed the same way twice.
  assert.equal(
    majorityParlimen(['Parlimen Seputeh', 'Parlimen Lembah Pantai']),
    'Parlimen Lembah Pantai',
  );
  assert.equal(majorityParlimen([null, '  ']), null);
});

/*
 * The panel's "updated N ago". On 12 Oct the Lembah Pantai summary still said
 * 28 Sep -- SELMOS's last delivery, when its base snapshot was built -- while
 * 107 of its lanterns had reported through their gateways that morning and
 * the overlay had copied those readings onto the points.
 */
test('last_updated follows the newest reading the overlay put on a point', () => {
  const now = Date.parse('2026-10-12T01:00:00Z');
  const points = [
    { last_seen: '2026-09-28T22:45:05.258Z' },
    { last_seen: '2026-10-11T23:18:48.701Z' },
    { latest_update_at: '2026-10-11T22:00:00.000Z' },
    { last_seen: null },
  ];
  assert.equal(
    newestOverviewReadingIso(points, '2026-09-28T22:45:05.258Z', now),
    '2026-10-11T23:18:48.701Z',
  );
});

test('a reading stamped in the future does not move last_updated; the base stands without newer', () => {
  const now = Date.parse('2026-10-12T01:00:00Z');
  const base = '2026-10-12T00:51:04.506Z';
  assert.equal(newestOverviewReadingIso([{ last_seen: '2026-10-13T08:00:00Z' }], base, now), base);
  assert.equal(newestOverviewReadingIso([{ last_seen: '2026-10-11T23:00:00Z' }], base, now), base);
  assert.equal(newestOverviewReadingIso([], null, now), null);
});
