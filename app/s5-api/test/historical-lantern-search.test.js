import test from 'node:test';
import assert from 'node:assert/strict';

import { searchLanternRegister } from '../src/controllers/analytics/historicalLanternSearch.js';

const row = (lantern_id, group_id, parlimen, lng, lat, node_id = lantern_id) => ({
  identity_key: node_id,
  lantern_id,
  node_id,
  group_id,
  parlimen,
  lat,
  lng,
  search: `${lantern_id} ${node_id}`.toLowerCase(),
  group: group_id.toLowerCase(),
});

const rows = [
  row('F61D', 'SP_KLS', 'Parlimen Seputeh', 101.7, 3.1),
  row('F61E', 'SP_KLS', 'Parlimen Seputeh', 101.71, 3.11),
  row('7C8F', 'SP_2149', 'Parlimen Seputeh', 101.68, 3.12),
  row('DD31', 'LP_JEJAWI', 'Parlimen Lembah Pantai', 101.66, 3.12),
];

test('groups and lanterns by part of their name, a group with its bounds', () => {
  const result = searchLanternRegister(rows, 'sp_');
  assert.deepEqual(
    result.groups.map((group) => [group.group_id, group.lanterns]),
    [
      ['SP_2149', 1],
      ['SP_KLS', 2],
    ],
  );
  assert.deepEqual(result.groups[1].bounds, [101.7, 3.1, 101.71, 3.11]);
  assert.deepEqual(
    searchLanternRegister(rows, 'f61').lanterns.map((lantern) => lantern.lantern_id),
    ['F61D', 'F61E'],
  );
  assert.equal(searchLanternRegister(rows, 'dd31').lanterns[0].parlimen, 'Parlimen Lembah Pantai');
});

test('a query under two letters returns nothing', () => {
  assert.deepEqual(searchLanternRegister(rows, 's'), { groups: [], lanterns: [] });
});
