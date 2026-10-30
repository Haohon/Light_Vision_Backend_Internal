import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Early off (a lantern whose power cut began between 05:00 and its switch-off)
// used to read only E2s in the legacy heartbeats table, which a node has only
// once it owns a devices row. On 6 Oct the historical map showed 9D7F cut at
// 06:57; the Statistics page showed 0.
//
// On 7 Oct the user narrowed the rule: a cut already standing at 05:00 is not
// an early off (BF1C, cut at 02:41 and still out), and a gateway is not a
// lantern (s3-gw-01 and s3-gw-48 were counted). 35 became 32: 9 lanterns cut
// at 05:59, 21 at 06:13 and BED8 at 06:59 -- the historical 05:00 and 06:00
// hours, 9 + 23.
const source = await readFile(
  new URL('../src/services/nightOperationDailyService.js', import.meta.url),
  'utf8',
);

test("early off reads the engine's power-cut faults and explicit E2s", () => {
  // The lookback is kept: it is what shows a lantern was already cut at 05:00.
  assert.match(
    source,
    /WHERE rule_id IN \('R12', 'R13'\)\s+AND occurred_at >= :from::timestamptz - interval '2 hours'\s+AND occurred_at < :earlyOffTo/,
  );
  // An explicit E2 the engine's stale gate dropped still counts.
  assert.match(
    source,
    /data_source = 'CANONICAL_HEARTBEAT_V1'\s+AND source_timestamp >= :earlyOffFrom\s+AND source_timestamp < :earlyOffTo\s+AND upper\(coalesce\(canonical_payload->>'ack_code_raw', ''\)\) = 'E2'/,
  );
  // Bounded by the lantern's own switch-off.
  assert.match(
    source,
    /least\(:earlyOffTo::timestamptz, coalesce\(so\.expected_off_at, :earlyOffTo::timestamptz\)\) AS cut_until/,
  );
  assert.match(source, /WHERE at >= :earlyOffFrom AND at < cut_until/);
  assert.match(source, /LEFT JOIN canonical_early_off ceo ON ceo\.identity_key = n\.identity_key/);
});

test('only a cut that begins inside the window counts, never one standing at 05:00', () => {
  // The "standing at 05:00 counts too" branch is gone.
  assert.doesNotMatch(source, /cut_at_start/);
  assert.doesNotMatch(source, /standing_since/);
  // An activation is a new cut unless the lantern was already cut, or it is an
  // R12/R13 swap written at the same instant.
  assert.match(source, /WINDOW w AS \(PARTITION BY key ORDER BY at, id\)/);
  assert.match(
    source,
    /previous_transition = 'ACTIVATED'\s+OR \(previous_transition = 'RESOLVED_REPLACED' AND previous_at = at\)/,
  );
  // An E2 on a lantern that is already cut is not a new cut.
  assert.match(source, /ORDER BY t\.at DESC, t\.id DESC\s+LIMIT 1\s+\), ''\) <> 'ACTIVATED'/);
  // The legacy readings count their onset only, not every reading in a cut.
  const legacy = source.slice(
    source.indexOf('heartbeat_agg AS ('),
    source.indexOf('AS early_off_at,', source.indexOf('heartbeat_agg AS (')),
  );
  assert.match(legacy, /WHERE is_confirmed_critical_onset\s+AND created_at >= :earlyOffFrom/);
  assert.doesNotMatch(legacy, /WHERE is_confirmed_critical\s/);
});

test('a gateway is a lantern only when one is registered on it', () => {
  assert.match(
    source,
    /WHERE o\.otbr_type = 'NODE_OTBR'\s+AND nullif\(btrim\(coalesce\(o\.lantern_id, ''\)\), ''\) IS NOT NULL/,
  );
});

test('the big tables are sliced by time before they meet the node keys', () => {
  assert.match(source, /power_cut_transitions AS MATERIALIZED \(/);
  assert.match(source, /explicit_power_cuts AS MATERIALIZED \(/);
});

test('the two sources are combined, never added, and a cut is evidence without other readings', () => {
  assert.match(source, /least\(h\.early_off_at, ceo\.early_off_at\) AS early_off_at/);
  assert.match(
    source,
    /greatest\(coalesce\(h\.early_off_event_count, 0\), coalesce\(ceo\.early_off_event_count, 0\)\) AS early_off_event_count/,
  );
  // The cut is checked before "no readings": 9D7F has no legacy heartbeats at all.
  const status = source.slice(
    source.indexOf('least(h.early_off_at, ceo.early_off_at) AS early_off_at'),
    source.indexOf('AS early_off_status'),
  );
  assert.ok(status.indexOf("THEN 'early_off'") < status.indexOf("THEN 'no_data'"));
});
