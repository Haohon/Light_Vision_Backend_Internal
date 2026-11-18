import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pickReplaced,
  sharedPoleGroups,
  silentWhenNightBegan,
} from '../src/services/replacedRegisterEntries.js';

const NOW = Date.parse('2026-11-10T03:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

test('a silent entry on the pole a reporting node now uses is replaced (JRB7 - 1 / 8EA6)', () => {
  const groups = sharedPoleGroups([
    { key: 'JRB7 - 1', lat: 3.070249, lng: 101.692326 },
    { key: '8EA6', lat: 3.070249323, lng: 101.692326 },
    { key: 'JRB7 - 2', lat: 3.070642, lng: 101.692326 }, // 44 m away
  ]);
  assert.deepEqual([...groups.keys()].sort(), ['8EA6', 'JRB7 - 1']);
  const heard = new Map([
    ['JRB7 - 1', Date.parse('2026-08-04T23:29:26Z')],
    ['8EA6', NOW - 4 * 60 * 60 * 1000],
  ]);
  assert.deepEqual([...pickReplaced(groups, heard, NOW)], ['JRB7 - 1']);
});

test('an entry never heard is replaced by a reporting neighbour on its pole', () => {
  const groups = sharedPoleGroups([
    { key: 'GHOST', lat: 3.1, lng: 101.7 },
    { key: 'LIVE', lat: 3.10001, lng: 101.70001 },
  ]);
  const heard = new Map([['LIVE', NOW - DAY]]);
  assert.deepEqual([...pickReplaced(groups, heard, NOW)], ['GHOST']);
});

test('two reporting nodes on one pole both stay, and so do two silent ones', () => {
  const both = sharedPoleGroups([
    { key: 'A', lat: 3.2, lng: 101.6 },
    { key: 'B', lat: 3.2, lng: 101.6 },
  ]);
  assert.equal(
    pickReplaced(
      both,
      new Map([
        ['A', NOW - DAY],
        ['B', NOW - 2 * DAY],
      ]),
      NOW,
    ).size,
    0,
  );
  assert.equal(pickReplaced(both, new Map(), NOW).size, 0);
});

test('an entry quiet for under 30 days is not replaced yet; a neighbour silent for over 7 days does not replace', () => {
  const groups = sharedPoleGroups([
    { key: 'A', lat: 3.2, lng: 101.6 },
    { key: 'B', lat: 3.2, lng: 101.6 },
  ]);
  assert.equal(
    pickReplaced(
      groups,
      new Map([
        ['A', NOW - 20 * DAY],
        ['B', NOW - DAY],
      ]),
      NOW,
    ).size,
    0,
  );
  assert.equal(pickReplaced(groups, new Map([['B', NOW - 10 * DAY]]), NOW).size, 0);
});

test('poles across a grid-cell border are still found; 0,0 and missing positions are ignored', () => {
  const step = 0.00003;
  const groups = sharedPoleGroups([
    { key: 'L', lat: 3 * step * 1000 - 0.000001, lng: 101.6 },
    { key: 'R', lat: 3 * step * 1000 + 0.000001, lng: 101.6 },
    { key: 'Z1', lat: 0, lng: 0 },
    { key: 'Z2', lat: 0, lng: 0 },
    { key: 'N', lat: NaN, lng: 101.6 },
  ]);
  assert.deepEqual([...groups.keys()].sort(), ['L', 'R']);
});

test('Statistics: a past night keeps an entry that was still reporting when it began', () => {
  const replaced = new Set(['JRB7 - 1', 'GHOST']);
  const lastHeard = new Map([['JRB7 - 1', Date.parse('2026-08-04T23:29:26Z')]]);
  assert.deepEqual(
    silentWhenNightBegan(replaced, lastHeard, new Date('2026-11-09T10:00:00Z')).sort(),
    ['GHOST', 'JRB7 - 1'],
  );
  assert.deepEqual(silentWhenNightBegan(replaced, lastHeard, new Date('2026-08-03T10:00:00Z')), [
    'GHOST',
  ]);
});
