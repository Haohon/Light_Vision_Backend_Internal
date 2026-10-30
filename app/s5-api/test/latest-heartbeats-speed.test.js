import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { makeEmptyStatusSummary } from '../src/services/heartbeatStatusSummaryService.js';

/*
| Every open map polls /devices/latest-heartbeats each minute. On 26 Oct it
| took 2.3-3.4 s a call: one stored-heartbeat query per lantern with no
| auto_profile (52), awaited in turn, and two zoned date formats per row for
| the 24-hour counts label.
*/

const source = readFileSync(
  new URL('../src/controllers/deviceController.js', import.meta.url),
  'utf8',
);
const handler = source.slice(
  source.indexOf('export async function getLatestHeartbeats'),
  source.indexOf('// 3) Add NODE_OTBR'),
);
const rowLoop = handler.slice(
  handler.indexOf('for (const j of rows)'),
  handler.indexOf('if (profileFallbacks.length)'),
);

test('the lantern row loop awaits nothing', () => {
  assert.ok(rowLoop.length > 0);
  assert.doesNotMatch(rowLoop, /\bawait\b/);
});

test('missing profiles are looked up once for all lanterns', () => {
  assert.match(handler, /findLatestStoredHeartbeatProfiles\(\s*profileFallbacks/);
});

test('the counts label is the same string for every row of a window', () => {
  const start = Date.parse('2026-10-25T11:00:00Z');
  const a = makeEmptyStatusSummary(start);
  const b = makeEmptyStatusSummary(start);
  assert.equal(a.window_label, '25 Oct 2026 19:00 → 26 Oct 2026 19:00');
  assert.equal(a.window_label, b.window_label);
  assert.notEqual(a, b, 'each row still gets its own counts object');
});

test('the route shares one build between callers', () => {
  const routes = readFileSync(new URL('../src/routes/deviceRoutes.js', import.meta.url), 'utf8');
  assert.match(routes, /'\/latest-heartbeats', sharedJsonResponse\(getLatestHeartbeats/);
});

test('the v2 map can ask for the list without the 24-hour counts', () => {
  assert.match(handler, /req\.query\?\.status_counts/);
  assert.match(
    handler,
    /if \(withStatusCounts\) \{\s+try \{\s+statusSummaryAggregate = await getAllNodeStatusSummaries\(\)/,
  );
});
