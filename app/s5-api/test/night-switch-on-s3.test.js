import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Until 2026-10-05 the night job judged switch-on for SELMOS lanterns only, so
// once SELMOS stopped every lantern on the Statistics page read "No data".
const source = await readFile(
  new URL('../src/services/nightOperationDailyService.js', import.meta.url),
  'utf8',
);

test('S3 / FTD lanterns are judged on switch-on, not forced to no data', () => {
  assert.doesNotMatch(source, /WHEN n\.node_class <> 'selmos' THEN 'no_data'/);
  assert.match(source, /WHEN h\.first_lit_at <= so\.expected_on_at \+/);
});

test('an S3 lamp counts as on only at lamp power, against its own switch-on time', () => {
  // S3 nodes draw 2-8 W dark and send the dim output as a bit.
  assert.match(
    source,
    /min\(created_at\) FILTER \(WHERE coalesce\(pwr, 0\) >= :litWatts\) AS first_lit_at/,
  );
  // The engine's lamp band, not the retired V2 setting (23 Oct).
  assert.match(source, /const S3_LIT_WATTS = LAMP_DARK_BELOW_W/);
  assert.match(source, /LEFT JOIN switch_on so ON so\.identity_key = n\.identity_key/);
  assert.match(source, /expected_on_at = EXCLUDED\.expected_on_at/);
});

test('an S3 lantern is late only when seen dark after the grace, not when first heard late', () => {
  assert.match(source, /WHEN dg\.first_dark_after_grace_at < h\.first_lit_at THEN 'late_on'/);
  assert.match(source, /dark_after_grace AS \(/);
  assert.match(source, /LEFT JOIN dark_after_grace dg ON dg\.identity_key = n\.identity_key/);
});
