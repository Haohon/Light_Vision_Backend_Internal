import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

import {
  canonicalOwnedGateways,
  canonicalOwnedNodeCount,
  canonicalOwnedNodeIds,
  isCanonicalOwnedNode,
} from '../src/config/canonicalOwnedNodes.js';

const require = createRequire(import.meta.url);
const catalog = require('../src/config/canonical_owned_nodes.json');

/*
 * These nodes were migrated off the SELMOS poll onto the canonical Kafka
 * stream. The constraint that shapes everything here: the canonical schema
 * carries no coordinates, and none of these nodes has a `devices` row, so their
 * SELMOS row is the only thing that knows where they are. The overlay may
 * replace their telemetry; it must never replace their identity, or the
 * lanterns vanish from the map entirely.
 */

test('the commissioning list is loaded in full', () => {
  // The list grows as gateways are adopted (s3-gw-101 since), so this checks
  // that every gateway loads whole, not today's counts. s3-gw-48 and s3-gw-46
  // were added 2026-10-06 from their Kafka traffic.
  const ids = catalog.gateways.map((gateway) => gateway.gateway_id);
  for (const original of ['s3-gw-01', 's3-gw-55', 's3-gw-48', 's3-gw-46'])
    assert.ok(ids.includes(original), original);
  let total = 0;
  for (const gateway of catalog.gateways) {
    assert.ok(gateway.node_count > 0, `${gateway.gateway_id} node_count`);
    assert.equal(gateway.nodes.length, gateway.node_count, `${gateway.gateway_id} nodes`);
    assert.equal(
      new Set(gateway.nodes).size,
      gateway.node_count,
      `${gateway.gateway_id} should hold no duplicates`,
    );
    total += gateway.node_count;
  }
  assert.equal(canonicalOwnedNodeCount(), total);
});

test('no node is listed under two gateways', () => {
  // The position handover stamps each devices row with one gateway, and
  // --undo for that gateway deletes it; a shared node would be torn out by
  // undoing the other gateway.
  const seen = new Map();
  for (const gateway of canonicalOwnedGateways()) {
    for (const node of gateway.nodes) {
      assert.equal(
        seen.has(node),
        false,
        `${node} is under ${seen.get(node)} and ${gateway.gateway_id}`,
      );
      seen.set(node, gateway.gateway_id);
    }
  }
  assert.equal(seen.size, canonicalOwnedNodeCount());
});

test('the Jalan Merah Caga gateway (s3-gw-55) is owned by the canonical stream', () => {
  // First, last, and the ids outside the 98xx run (GW55@MERAHCAGA.csv).
  for (const node of ['98A4', '990D', '014C', 'F8E2', '8F3D', 'F5E1', 'F6CA', '9D75']) {
    assert.equal(isCanonicalOwnedNode(node), true, `${node} is on GW55 but not owned`);
  }
});

test('membership is case- and prefix-insensitive', () => {
  // Identities reach this from three different feeds with three different
  // spellings; a node must not slip back onto the SELMOS path over "0x".
  assert.equal(isCanonicalOwnedNode('8F33'), true);
  assert.equal(isCanonicalOwnedNode('8f33'), true);
  assert.equal(isCanonicalOwnedNode('0x8F33'), true);
  assert.equal(isCanonicalOwnedNode(' 8F33 '), true);
});

test('nodes outside the list keep using SELMOS', () => {
  assert.equal(isCanonicalOwnedNode('9999'), false);
  assert.equal(isCanonicalOwnedNode('404CCAFFFE57AD90'), false);
  assert.equal(isCanonicalOwnedNode(''), false);
  assert.equal(isCanonicalOwnedNode(null), false);
  assert.equal(isCanonicalOwnedNode(undefined), false);
});

test('every id in the list is a 4-hex zigbee short address', () => {
  for (const node of canonicalOwnedNodeIds()) {
    assert.match(node, /^[0-9A-F]{4}$/, `${node} is not a zigbee short address`);
  }
});

test('nodes seen on the live canonical stream are covered by the list', () => {
  // Sampled from s5.telemetry.heartbeat.v1: every zigbee node observed on the
  // stream belonged to this gateway.
  for (const node of ['8F33', '8E85', '8F37', '8E7D', 'F6B1', '98C5']) {
    assert.equal(
      isCanonicalOwnedNode(node),
      true,
      `${node} was seen on the stream but is not listed`,
    );
  }
});

// --- the overlay itself -----------------------------------------------------

const { applyCanonicalTelemetryToPoint } = await import('../src/services/selmosSyncService.js');

const selmosPoint = {
  lantern_id: 'JRB-223',
  node_id: '8F33',
  lat: 3.0738,
  lng: 101.6835,
  parlimen: 'Parlimen Seputeh',
  jalan: 'JRB',
  status: 'off',
  vrms: 240.1,
  irms: 0.004,
  pwr: 0.5,
  source: 'selmos',
  data_source: 'selmos',
  selmos_reported_state: 'off',
};

const litReading = {
  identity_key: '8F33',
  node_id: '8F33',
  source_timestamp: new Date().toISOString(),
  vrms: 244.36,
  irms: 0.737,
  power_w: 173,
  pf: 0.979,
  brightness_percent: null,
  zcd: 1,
  vsensor: 1,
  gps_timefix: 3,
  on_ctrl: 1,
  off_ctrl: 1,
  dim_ctrl: 0,
  lamp_ctrl: 1,
  ack_code: 'H1',
  device_timestamp_raw: '13-23:10:28',
  gateway_id: 's3-gw-01',
};

test('the overlay never touches identity or position', () => {
  const overlaid = applyCanonicalTelemetryToPoint(selmosPoint, litReading);
  assert.equal(overlaid.lat, selmosPoint.lat);
  assert.equal(overlaid.lng, selmosPoint.lng);
  assert.equal(overlaid.node_id, selmosPoint.node_id);
  assert.equal(overlaid.lantern_id, selmosPoint.lantern_id);
  assert.equal(overlaid.parlimen, selmosPoint.parlimen);
  assert.equal(overlaid.jalan, selmosPoint.jalan);
});

test('telemetry comes from the canonical reading, not the SELMOS columns', () => {
  const overlaid = applyCanonicalTelemetryToPoint(selmosPoint, litReading);
  assert.equal(overlaid.vrms, 244.36);
  assert.equal(overlaid.irms, 0.737);
  assert.equal(overlaid.pwr, 173);
  assert.equal(overlaid.pf, 0.979);
  assert.equal(overlaid.ack_code, 'H1');
  assert.equal(overlaid.lamp_ctrl, 1);
  assert.equal(overlaid.source, 'canonical');
  assert.equal(overlaid.data_source, 'CANONICAL_HEARTBEAT_V1');
  assert.equal(overlaid.canonical_gateway_id, 's3-gw-01');
});

test('a fresh canonical reading of a drawing lantern reads as lit and online', () => {
  const overlaid = applyCanonicalTelemetryToPoint(selmosPoint, litReading);
  assert.equal(overlaid.controller_status, 'online');
  assert.equal(overlaid.lamp_state, 'on');
  assert.equal(overlaid.availability_status, 'ONLINE');
});

test('an aged canonical reading goes stale rather than flipping the lantern OFF', () => {
  // The requirement: a silent lantern keeps its last state and is marked stale.
  // Reporting it as a confident OFF would invent a state change that never
  // happened -- zigbee is routinely quiet for hours during the day.
  const stale = {
    ...litReading,
    source_timestamp: new Date(Date.now() - 12 * 3600_000).toISOString(),
  };
  const overlaid = applyCanonicalTelemetryToPoint(selmosPoint, stale);
  assert.equal(overlaid.controller_status, 'stale');
  assert.equal(overlaid.availability_status, 'STALE');
  assert.notEqual(overlaid.lamp_state, 'on');
  assert.notEqual(overlaid.lamp_state, 'off');
  // Position still intact on the stale path -- this is where a lantern would
  // most easily be dropped from the map.
  assert.equal(overlaid.lat, selmosPoint.lat);
  assert.equal(overlaid.lng, selmosPoint.lng);
});

test("SELMOS's own verdict is not carried over onto a canonical reading", () => {
  // selmos_reported_state describes a measurement this point no longer shows.
  const overlaid = applyCanonicalTelemetryToPoint(selmosPoint, litReading);
  assert.equal(overlaid.selmos_reported_state, null);
});

test('a power-cut canonical reading is reported as loss of supply', () => {
  const cut = { ...litReading, vrms: 2.48, irms: 0.019, power_w: 0, pf: 0, zcd: 0, ack_code: 'E2' };
  const overlaid = applyCanonicalTelemetryToPoint(selmosPoint, cut);
  assert.equal(overlaid.supply_status, 'power_loss');
  assert.equal(overlaid.power_loss_status, 'ACTIVE');
  assert.equal(overlaid.mains_status, 'POWER_LOSS');
});

test('zigbee reports no brightness, so the overlay must not invent one', () => {
  // node-zigbee ships brightness_pct: null on every heartbeat -- the hardware
  // does not report it. Carrying SELMOS's dim value forward next to canonical
  // volts and watts would present two different readings as one measurement, so
  // brightness is reported as unknown rather than borrowed.
  const overlaid = applyCanonicalTelemetryToPoint(
    { ...selmosPoint, brightness: 0, dim_level: 0, brightness_source: 'selmos_reported_dim' },
    { ...litReading, brightness_percent: null },
  );
  assert.equal(overlaid.brightness, null);
  assert.equal(overlaid.dim_level, null);
  assert.equal(overlaid.brightness_source, null);
});

test('a reported brightness is carried through when the hardware sends one', () => {
  const overlaid = applyCanonicalTelemetryToPoint(selmosPoint, {
    ...litReading,
    brightness_percent: 80,
  });
  assert.equal(overlaid.brightness, 80);
  assert.equal(overlaid.dim_level, 80);
});
