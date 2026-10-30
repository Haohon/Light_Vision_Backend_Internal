import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../src/config/db.js';

import {
  parliamentKey,
  planCanonicalAdoption,
} from '../src/services/canonicalNodeAdoptionService.js';

after(async () => {
  await sequelize.close().catch(() => {});
});

const SEPUTEH = 'Parlimen Seputeh';
const heard = (overrides = {}) => ({
  node_id: '6B03',
  gateway_id: 's3-gw-66',
  received_at: '2026-10-06T23:05:32.430Z',
  device_id: null,
  device_gateway_id: null,
  in_selmos: true,
  selmos_lantern_id: '6B03',
  parliament: SEPUTEH,
  street_code: 'SP_108/ 2',
  lat: 3.07,
  lon: 101.69,
  ...overrides,
});

test('a node heard on a gateway nobody listed is adopted under it', () => {
  // 6B03 on 7 Oct: s3-gw-66 had no otbrs row and was not in the list.
  const plan = planCanonicalAdoption({
    heard: [heard(), heard({ node_id: '6B04', selmos_lantern_id: '6B04' })],
  });
  assert.deepEqual(
    plan.adopt.map((entry) => entry.node_id),
    ['6B03', '6B04'],
  );
  assert.equal(plan.adopt[0].gateway_id, 's3-gw-66');
  assert.equal(plan.adopt[0].lantern_id, '6B03');
  assert.equal(plan.adopt[0].group_id, 'SP_108/ 2');
  assert.equal(plan.adopt[0].parlimen, SEPUTEH, 'its own parliament goes on its devices row');
  assert.deepEqual(plan.gateways, [{ gateway_id: 's3-gw-66', parliament: SEPUTEH, exists: false }]);
  assert.equal(plan.skip.length, 0);
});

test('a new gateway takes the parliament most of its nodes stand in; each node keeps its own', () => {
  // s3-gw-56 on 7 Oct: 24 nodes in Seputeh, D1F2 in Lembah Pantai.
  const nodes = ['A1', 'A2', 'A3'].map((id) =>
    heard({ node_id: id, selmos_lantern_id: id, gateway_id: 's3-gw-56' }),
  );
  const outlier = heard({
    node_id: 'D1F2',
    selmos_lantern_id: 'D1F2',
    gateway_id: 's3-gw-56',
    parliament: 'Parlimen Lembah Pantai',
  });
  const plan = planCanonicalAdoption({ heard: [outlier, ...nodes] });
  assert.equal(plan.gateways[0].parliament, SEPUTEH);
  assert.deepEqual(
    plan.adopt.map((entry) => [entry.node_id, entry.parlimen]),
    [
      ['D1F2', 'Parlimen Lembah Pantai'],
      ['A1', SEPUTEH],
      ['A2', SEPUTEH],
      ['A3', SEPUTEH],
    ],
  );
  assert.equal(plan.skip.length, 0);
});

test('a node in another parliament than its gateway is adopted under its own', () => {
  // 9D7F stands in Bandar Tun Razak but reports through s3-gw-55 (Seputeh).
  // Until 12 Oct it was skipped as parliament_differs and stayed on SELMOS.
  const gateways = new Map([['s3-gw-55', 'Seputeh']]);
  const plan = planCanonicalAdoption({
    heard: [
      heard({
        node_id: '9D7F',
        selmos_lantern_id: '9D7F',
        gateway_id: 's3-gw-55',
        parliament: 'Parlimen Bandar Tun Razak',
      }),
      heard({ node_id: '9D80', selmos_lantern_id: '9D80', gateway_id: 's3-gw-55' }),
    ],
    gateways,
  });
  assert.equal(plan.skip.length, 0);
  assert.deepEqual(
    plan.adopt.map((entry) => [entry.node_id, entry.gateway_id, entry.parlimen]),
    [
      ['9D7F', 's3-gw-55', 'Parlimen Bandar Tun Razak'],
      ['9D80', 's3-gw-55', SEPUTEH],
    ],
  );
  assert.deepEqual(plan.gateways, [], 'an existing gateway row keeps its parliament');
  assert.equal(parliamentKey('Parlimen Seputeh'), parliamentKey('seputeh'));
});

test("a node with no parliament of its own takes its gateway's; with neither it waits", () => {
  const plan = planCanonicalAdoption({
    heard: [
      heard({ node_id: 'N1', selmos_lantern_id: 'N1', parliament: null, gateway_id: 's3-gw-55' }),
      heard({ node_id: 'N2', selmos_lantern_id: 'N2', parliament: null, gateway_id: 's3-gw-77' }),
    ],
    gateways: new Map([['s3-gw-55', 'Seputeh']]),
  });
  assert.deepEqual(
    plan.adopt.map((entry) => [entry.node_id, entry.parlimen]),
    [['N1', null]],
  );
  assert.deepEqual(
    plan.skip.map((entry) => [entry.node_id, entry.reason]),
    [['N2', 'no_parliament']],
  );
});

test('nodes that cannot be placed or paired stay on SELMOS', () => {
  const plan = planCanonicalAdoption({
    heard: [
      heard({
        node_id: 'FE01',
        in_selmos: false,
        selmos_lantern_id: null,
        parliament: null,
        lat: null,
        lon: null,
      }),
      heard({ node_id: 'X1', gateway_id: null }),
      heard({ node_id: 'X2', selmos_lantern_id: 'SP-108-2-07' }),
      heard({ node_id: 'X3', selmos_lantern_id: 'X3' }),
    ],
    takenLanternIds: new Set(['X3']),
  });
  assert.deepEqual(
    plan.skip.map((entry) => [entry.node_id, entry.reason]),
    [
      ['FE01', 'no_position'],
      ['X1', 'no_gateway'],
      ['X2', 'lantern_id_differs'],
      ['X3', 'lantern_id_taken'],
    ],
  );
  assert.equal(plan.adopt.length, 0);
});

test('a placeholder lantern id is replaced by the node id, as the script does', () => {
  // E2F1 (s3-gw-58) and 6B56 (s3-gw-66) carry lantern_id '1' in SELMOS.
  const plan = planCanonicalAdoption({
    heard: [heard({ node_id: 'E2F1', selmos_lantern_id: '1', gateway_id: 's3-gw-58' })],
  });
  assert.equal(plan.adopt[0].lantern_id, 'E2F1');
});

test('an owned node follows its gateway; an unowned device row is left alone', () => {
  const owned = new Set(['8F1B']);
  const plan = planCanonicalAdoption({
    heard: [
      heard({
        node_id: '8F1B',
        device_id: 11,
        device_gateway_id: 's3-gw-01',
        gateway_id: 's3-gw-66',
      }),
      heard({
        node_id: '7777',
        device_id: 12,
        device_gateway_id: 'otbr-1',
        gateway_id: 's3-gw-66',
      }),
      heard({
        node_id: '7778',
        device_id: 13,
        device_gateway_id: 's3-gw-66',
        gateway_id: 's3-gw-66',
      }),
      // Natively commissioned, keyed by eui64, not in SELMOS: not ours to judge.
      heard({
        node_id: '404CCAFFFE56BC08',
        device_id: 14,
        device_gateway_id: 'otbr-876164',
        in_selmos: false,
      }),
    ],
    gateways: new Map([
      ['s3-gw-01', SEPUTEH],
      ['s3-gw-66', SEPUTEH],
    ]),
    isOwned: (id) => owned.has(id),
  });
  assert.deepEqual(
    plan.move.map((entry) => [entry.node_id, entry.from_gateway_id, entry.gateway_id]),
    [['8F1B', 's3-gw-01', 's3-gw-66']],
  );
  assert.deepEqual(
    plan.skip.map((entry) => [entry.node_id, entry.reason]),
    [['7777', 'device_of_other_gateway']],
  );
  assert.deepEqual(
    plan.claim.map((entry) => entry.node_id),
    ['7778'],
  );
});

test("an owned node follows its gateway into another parliament's, keeping its own parliament", () => {
  const plan = planCanonicalAdoption({
    heard: [
      // A row from before devices.parlimen: pinned to where it was read until now.
      heard({
        node_id: '8F1B',
        device_id: 11,
        device_gateway_id: 's3-gw-01',
        gateway_id: 's3-gw-90',
      }),
      heard({
        node_id: '8F1C',
        device_id: 12,
        device_gateway_id: 's3-gw-01',
        gateway_id: 's3-gw-90',
        parliament: null,
      }),
      // Already carries its own: the move leaves it alone.
      heard({
        node_id: 'D1D1',
        device_id: 13,
        device_gateway_id: 's3-gw-56',
        gateway_id: 's3-gw-90',
        device_parlimen: 'Parlimen Lembah Pantai',
      }),
    ],
    gateways: new Map([
      ['s3-gw-01', SEPUTEH],
      ['s3-gw-56', SEPUTEH],
      ['s3-gw-90', 'Parlimen Cheras'],
    ]),
    isOwned: () => true,
  });
  assert.deepEqual(
    plan.move.map((entry) => [
      entry.node_id,
      entry.from_gateway_id,
      entry.gateway_id,
      entry.parlimen ?? null,
    ]),
    [
      ['8F1B', 's3-gw-01', 's3-gw-90', SEPUTEH],
      ['8F1C', 's3-gw-01', 's3-gw-90', SEPUTEH],
      ['D1D1', 's3-gw-56', 's3-gw-90', null],
    ],
  );
});
