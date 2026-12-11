import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  historicalPointMatcher,
  parseHistoricalMatch,
} from '../src/services/historicalPointMatch.js';

/*
 * 9 Dec 2026, user: "if i select the lantern fault filter at historical map
 * view, then i scroll fastly ... it is slow ... please optimize it and make
 * it fast and smooth with no wait". historical-area-state?points=1&match=...
 * sends only the lanterns of the picked rows instead of the whole city.
 */

const FIELDS = [
  'identity_key',
  'lantern_id',
  'node_id',
  'eui64',
  'group_id',
  'lat',
  'lng',
  'operating',
  'inferred',
  'device',
  'site',
  'lifecycle',
  'newly_installed',
  'control_target',
  'control_source',
  'rule_id',
  'fresh',
  'late_power_on_min',
  'field_report_type',
  'blackout_group_id',
  'last_heartbeat_at',
  'review_due',
];

const point = (values) => FIELDS.map((field) => (field in values ? values[field] : null));
const LANTERN_FAULT = point({ identity_key: 'A', operating: 'ON', device: 'LANTERN' });
const NODE_FAULT_OFF = point({ identity_key: 'B', operating: 'OFF', device: 'NODE' });
const SILENT = point({ identity_key: 'C', operating: 'UNKNOWN', control_target: 'OFF' });
const GROUP_LOSS = point({ identity_key: 'D', operating: 'OFF', site: 'GROUP_POWER_LOSS' });
const PROJECT = point({ identity_key: 'E', operating: 'LIFECYCLE', lifecycle: 'PROJECT' });
const REVIEW_DUE = point({ identity_key: 'F', operating: 'LIFECYCLE', review_due: true });
const NEW = point({ identity_key: 'G', operating: 'ON', newly_installed: true });
const MANUAL = point({ identity_key: 'H', operating: 'ON', control_source: 'MANUAL' });
const ALL = [LANTERN_FAULT, NODE_FAULT_OFF, SILENT, GROUP_LOSS, PROJECT, REVIEW_DUE, NEW, MANUAL];

const keep = (tokens) => {
  const matcher = historicalPointMatcher(tokens, FIELDS);
  return matcher ? ALL.filter(matcher).map((row) => row[0]) : null;
};

test('the match query reads as sorted tokens without repeats', () => {
  assert.deepEqual(parseHistoricalMatch('DEVICE:LANTERN'), ['DEVICE:LANTERN']);
  assert.deepEqual(parseHistoricalMatch(' off , device:lantern,OFF'), ['DEVICE:LANTERN', 'OFF']);
  assert.equal(parseHistoricalMatch(undefined), null);
  assert.equal(parseHistoricalMatch(''), null);
  assert.equal(parseHistoricalMatch(Array.from({ length: 30 }, (_, i) => `T${i}`).join(',')), null);
});

test('each panel row keeps its own lanterns, as the website filters them', () => {
  assert.deepEqual(keep(['DEVICE:LANTERN']), ['A']);
  assert.deepEqual(keep(['DEVICE:NODE']), ['B']);
  assert.deepEqual(keep(['OFF']), ['B', 'D']);
  assert.deepEqual(keep(['UNKNOWN']), ['C']);
  assert.deepEqual(keep(['LIFECYCLE']), ['E', 'F']);
  assert.deepEqual(keep(['SITE:GROUP_POWER_LOSS']), ['D']);
  assert.deepEqual(keep(['SITE:POWER_LOSS']), ['D']);
  assert.deepEqual(keep(['LIFECYCLE:PROJECT']), ['E']);
  assert.deepEqual(keep(['LIFECYCLE:REVIEW_DUE']), ['F']);
  assert.deepEqual(keep(['NEW:INSTALLED']), ['G']);
  assert.deepEqual(keep(['CONTROL:MANUAL']), ['H']);
  assert.deepEqual(keep(['CONTROL:OFF']), ['C']);
});

test('several rows keep every lantern matching any of them', () => {
  // The website then keeps those matching all its sections (OFF and Node fault: B).
  assert.deepEqual(keep(['DEVICE:NODE', 'OFF']), ['B', 'D']);
});

test('a token not known turns matching off, so every lantern is sent', () => {
  assert.equal(keep(['DEVICE:LANTERN', 'SOMETHING:NEW']), null);
  assert.equal(historicalPointMatcher([], FIELDS), null);
  assert.equal(historicalPointMatcher(['OFF'], FIELDS.slice(0, 5)), null);
});

test('an API point list from before review_due still matches', () => {
  const fields = FIELDS.slice(0, -1);
  const matcher = historicalPointMatcher(
    ['LIFECYCLE:REVIEW_DUE', 'DEVICE:LANTERN'],
    [...fields, 'review_due'],
  );
  assert.ok(matcher(LANTERN_FAULT));
});

test('historical-area-state cuts the points to the match and says so', () => {
  const source = readFileSync(
    new URL('../src/controllers/analytics/historical.js', import.meta.url),
    'utf8',
  );
  assert.match(source, /match: wantsPoints \? parseHistoricalMatch\(query\.match\) : null,/);
  assert.match(
    source,
    /\.\.\.\(wantsPoints && result\.match \? \{ match: result\.match \} : \{\}\),/,
  );
  assert.match(source, /if \(!matcher \|\| matcher\(point\)\) points\.push\(point\);/);
  // Cached on its own key; a full result at hand is cut, not judged again.
  assert.match(
    source,
    /const cacheKey = matcher \? `\$\{scopeKey\}\|match:\$\{match\.join\(','\)\}` : scopeKey;/,
  );
  assert.match(
    source,
    /if \(full\?\.points\) return \{ \.\.\.full, points: full\.points\.filter\(matcher\), match \};/,
  );
});
