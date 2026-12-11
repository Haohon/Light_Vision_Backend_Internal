import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// The night job's counted figures (readings, reporting minutes, switch-on,
// coverage) read a node with no legacy heartbeats rows from the Kafka stream.
// A node gets legacy rows only once it owns a devices row: on 6 Oct the lanterns
// of s3-gw-48 / s3-gw-46 and 9D7F, 0148, 7470 had none, reported on the Kafka
// stream all night and were recorded with no readings (520 reporting, not 628).
const source = await readFile(
  new URL('../src/services/nightOperationDailyService.js', import.meta.url),
  'utf8',
);

test('a node with no legacy readings is read from the canonical stream', () => {
  assert.match(source, /canonical_heartbeat_window AS MATERIALIZED \(/);
  assert.match(
    source,
    /WHERE NOT EXISTS \(SELECT 1 FROM legacy_identities li WHERE li\.identity_key = nk\.identity_key\)/,
  );
  assert.match(
    source,
    /SELECT \*, 'legacy'::text AS data_origin FROM legacy_heartbeat_source\s+UNION ALL\s+SELECT \* FROM canonical_heartbeat_source/,
  );
});

test('a node with legacy readings keeps them, so device-owned nodes are not counted twice', () => {
  assert.match(
    source,
    /legacy_identities AS \(\s+SELECT DISTINCT identity_key FROM legacy_heartbeat_source/,
  );
});

test('canonical-read lanterns are judged as S3 on switch-on, against a default when they have no timetable', () => {
  assert.match(source, /bool_or\(data_origin = 'canonical'\) AS from_canonical/);
  assert.match(
    source,
    /SELECT \(n\.node_class = 'selmos' AND NOT coalesce\(h\.from_canonical, false\)\) AS selmos_path/,
  );
  assert.match(source, /switch_on_all AS \(/);
  assert.match(source, /LEFT JOIN switch_on_all so ON so\.identity_key = n\.identity_key/);
  assert.match(source, /defaultSwitchOnAt: new Date\(/);
});
