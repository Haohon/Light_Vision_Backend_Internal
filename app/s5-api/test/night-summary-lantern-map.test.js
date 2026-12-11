import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  NIGHT_LANTERN_MAP_FIELDS,
  nightLanternsForMap,
  wantsNightLanternMap,
  wantsNightLanterns,
} from '../src/controllers/analytics/nightOperation.js';

/*
 * lanterns=map: the night's rows cut to the Analytic map's 11 fields (user,
 * 7 Dec 2026: the page took very long to open for someone new). 48.7 MB ->
 * 7.1 MB for the night of 6 -> 7 Dec, with the page's figures identical.
 */
const controller = readFileSync(
  new URL('../src/controllers/analytics/nightOperation.js', import.meta.url),
  'utf8',
);
const routes = readFileSync(new URL('../src/routes/analyticsRoutes.js', import.meta.url), 'utf8');

test('lanterns=map still sends rows, and says it is the map cut', () => {
  assert.equal(wantsNightLanternMap({ lanterns: 'map' }), true);
  assert.equal(wantsNightLanternMap({ lanterns: ' MAP ' }), true);
  assert.equal(wantsNightLanternMap({}), false);
  assert.equal(wantsNightLanternMap({ lanterns: '0' }), false);
  // The rows are built for it (classified as for the full answer).
  assert.equal(wantsNightLanterns({ lanterns: 'map' }), true);
  assert.match(
    controller,
    /lanterns: nightLanternsForMap\(stored\.turn_on_analysis\.lanterns \|\| \[\]\),\s+lanterns_fields: 'map',/,
  );
});

test('a row keeps only the map fields, and none of them empty', () => {
  assert.equal(NIGHT_LANTERN_MAP_FIELDS.length, 11);
  const [slim] = nightLanternsForMap([
    {
      identity_key: '4C26',
      lantern_id: '4C26',
      eui64: '4C26',
      node_id: '4C26',
      otbr_id: 's3-gw-4ba',
      group_id: 'PHMP',
      parlimen: 'Parlimen Bukit Bintang',
      worst_state: 'critical',
      operating_state: 'ON',
      device_fault: null,
      site_condition: 'GROUP_POWER_LOSS',
      lifecycle: null,
      avg_vrms: 232.8,
      rule_id: 'R12',
    },
  ]);
  assert.deepEqual(slim, {
    identity_key: '4C26',
    node_id: '4C26',
    lantern_id: '4C26',
    eui64: '4C26',
    parlimen: 'Parlimen Bukit Bintang',
    group_id: 'PHMP',
    operating_state: 'ON',
    site_condition: 'GROUP_POWER_LOSS',
    worst_state: 'critical',
  });
});

test('the full answer and lanterns=0 are unchanged', () => {
  assert.match(controller, /: stored\.turn_on_analysis,\s+uptime_by_parlimen/);
  assert.match(
    controller,
    /\{ \.\.\.stored\.turn_on_analysis, lanterns: undefined, lanterns_omitted: true \}/,
  );
});

test('the map night is kept warm every 15 min, after the start-up rush', () => {
  assert.match(routes, /mapFirstDelayMs = 5 \* 60_000,\s+mapEveryMs = 15 \* 60_000,/);
  assert.match(routes, /const warmMap = \(\) => warmNightSummary\('', 'map'\);/);
  assert.match(routes, /setInterval\(warmMap, mapEveryMs\)/);
});
