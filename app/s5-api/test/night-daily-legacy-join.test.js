import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/*
 * The night daily pass matches a node's legacy heartbeats by plain equality
 * on its keys (7 Dec 2026). One OR condition per (node, heartbeat) pair made
 * Postgres compare every node with every heartbeat of the night -- ~38k x
 * ~160k -- and each morning pass ran ~1 h 50 m; the equality join runs the
 * whole night in ~8 s and gave the same pairs (checked on 5-6 Dec).
 */
const source = readFileSync(
  new URL('../src/services/nightOperationDailyService.js', import.meta.url),
  'utf8',
);

test('legacy heartbeats are joined on keys, never with an OR per pair', () => {
  assert.doesNotMatch(source, /JOIN heartbeats h\s+ON h\.created_at/);
  assert.doesNotMatch(
    source,
    /upper\(coalesce\(h\.node_id, ''\)\) = upper\(coalesce\(n\.node_id, ''\)\) OR/,
  );
  assert.match(source, /legacy_node_keys AS \(/);
  assert.match(source, /legacy_night_heartbeats AS MATERIALIZED \(/);
  assert.match(
    source,
    /JOIN legacy_night_heartbeats h ON h\.node_key = k\.key\s+WHERE NOT k\.on_otbr/,
  );
  assert.match(source, /JOIN legacy_night_heartbeats h ON h\.otbr_key = k\.key\s+WHERE k\.on_otbr/);
  // The night's heartbeats are read once, inside the window.
  assert.match(
    source,
    /FROM heartbeats h\s+WHERE h\.created_at >= :from\s+AND h\.created_at <= :to/,
  );
});

test('the same keys as before: node_id and eui64, and a gateway lantern by its otbr_id', () => {
  const keys = source.slice(
    source.indexOf('legacy_node_keys AS ('),
    source.indexOf('legacy_night_heartbeats AS'),
  );
  assert.match(keys, /\(upper\(coalesce\(n\.node_id, ''\)\), false\)/);
  assert.match(keys, /\(upper\(coalesce\(n\.eui64, ''\)\), false\)/);
  assert.match(
    keys,
    /CASE WHEN n\.node_class = 'node-otbr' THEN upper\(coalesce\(n\.otbr_id, ''\)\) END, false/,
  );
  assert.match(
    keys,
    /CASE WHEN n\.node_class = 'node-otbr' THEN upper\(coalesce\(n\.otbr_id, ''\)\) END, true/,
  );
  // A pair matched by two keys counts once, as the OR did.
  assert.match(source, /WHERE NOT k\.on_otbr\s+UNION\s+SELECT/);
});
