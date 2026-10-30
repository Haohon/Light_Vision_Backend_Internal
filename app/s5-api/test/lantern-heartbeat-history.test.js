import test from 'node:test';
import assert from 'node:assert/strict';

import { lanternHeartbeatHistory } from '../src/controllers/analyticsController.js';
import sequelize from '../src/config/db.js';
import { databaseTest } from './helpers/databaseTests.js';

const run = (query) =>
  new Promise((resolve, reject) => {
    const res = {
      json: (body) => resolve({ status: 200, body }),
      status(code) {
        return { json: (body) => resolve({ status: code, body }) };
      },
    };
    lanternHeartbeatHistory({ query }, res, reject);
  });

test('identities is required', async () => {
  const { status, body } = await run({});
  assert.equal(status, 400);
  assert.match(body.error, /identities/);
});

/*
 * Node 8F76 has real history in canonical_node_observations across this
 * session's diagnostics (a month of SELMOS-sourced rows). This is a live-DB
 * smoke test, in the style of the other controller tests in this file: it
 * asserts the endpoint returns fast, bounded, chronologically-ordered rows
 * for a real identity, not synthetic fixtures.
 */
databaseTest('returns bounded, newest-first rows for a known lantern', async () => {
  const startedAt = Date.now();
  const { status, body } = await run({ identities: '8F76', days: '30', limit: '50' });
  const elapsedMs = Date.now() - startedAt;

  assert.equal(status, 200);
  assert.deepEqual(body.identities, ['8F76']);
  assert.ok(Array.isArray(body.rows));
  assert.ok(body.rows.length > 0, 'expected at least one stored observation for 8F76');
  assert.ok(body.rows.length <= 50);
  assert.equal(body.count, body.rows.length);

  // Newest first.
  for (let i = 1; i < body.rows.length; i += 1) {
    assert.ok(
      Date.parse(body.rows[i - 1].timestamp) >= Date.parse(body.rows[i].timestamp),
      'rows must be ordered newest-first',
    );
  }

  // The whole point of keying on the indexed column: a single-lantern lookup
  // must be fast, not a fraction of a multi-second city-wide scan.
  assert.ok(elapsedMs < 2000, `expected a fast indexed lookup, took ${elapsedMs}ms`);
});

databaseTest('deduplicates repeated identity aliases', async () => {
  const { body } = await run({ identities: '8f76,8F76, 8F76 ' });
  assert.deepEqual(body.identities, ['8F76']);
});

databaseTest('an identity with no rows returns an empty, not an error', async () => {
  const { status, body } = await run({ identities: 'NO-SUCH-LANTERN-XYZ' });
  assert.equal(status, 200);
  assert.deepEqual(body.rows, []);
  assert.equal(body.count, 0);
});

databaseTest('days and limit are clamped to sane bounds', async () => {
  const { body: tooWide } = await run({ identities: '8F76', days: '99999', limit: '999999' });
  const from = Date.parse(tooWide.window.from);
  const to = Date.parse(tooWide.window.to);
  const days = (to - from) / (24 * 60 * 60 * 1000);
  assert.ok(days <= 90.01, `days window must be clamped, got ${days}`);
  assert.ok(tooWide.rows.length <= 500);
});

test.after(async () => {
  await sequelize.close();
});
