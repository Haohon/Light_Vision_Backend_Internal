// migrateCanonicalOwnedNodesToDevices.js
//
// One-time position handover for the nodes listed in
// src/config/canonical_owned_nodes.json, one gateway at a time (s3-gw-01 Jalan
// Radin Bagus, s3-gw-55 Jalan Merah Caga, ...).
//
// Why this exists: their heartbeat now comes from Kafka, but the canonical
// heartbeat schema carries no coordinates -- only `status.gps_timefix`, which
// is a fix-quality flag, not a position. Until each node owns a `devices` row,
// its SELMOS row is the only thing that knows where it is, so removing them
// from the SELMOS query would delete them from the map outright.
//
// This copies the identity and location SELMOS holds into our own `devices`
// table, once, so the nodes stop depending on SELMOS for anything.
//
// It is idempotent: re-running updates the same rows rather than duplicating
// them, and it never overwrites a device that belongs to a different gateway.
// Run with --dry-run first. --gateway limits a run to one gateway, so adding a
// new one does not rewrite the rows of those already migrated.
//
//   node migrateCanonicalOwnedNodesToDevices.js --gateway s3-gw-55 --dry-run
//   node migrateCanonicalOwnedNodesToDevices.js --gateway s3-gw-55
//   node migrateCanonicalOwnedNodesToDevices.js --gateway s3-gw-55 --undo
import { Op, QueryTypes } from 'sequelize';

import { canonicalOwnedGateways } from './src/config/canonicalOwnedNodes.js';
import sequelize from './src/config/db.js';
import Device from './src/models/Device.js';
import Otbr from './src/models/OTBR.js';
import LatestHeartbeat from './src/models/LatestHeartbeat.js';

const DRY_RUN = process.argv.includes('--dry-run');
const UNDO = process.argv.includes('--undo');
const gatewayArgIndex = process.argv.indexOf('--gateway');
const ONLY_GATEWAY = gatewayArgIndex >= 0 ? String(process.argv[gatewayArgIndex + 1] || '').trim() : null;
// Every row this migration creates is stamped with its gateway id as otbr_id,
// so --undo can find exactly those and nothing else.

const norm = (value) => String(value || '').trim().replace(/^0x/i, '').toUpperCase();

// SELMOS reuses placeholder lantern_ids across thousands of physically distinct
// nodes -- analyticsController calls this out by name ('1', '2', 'default',
// 'null'). devices.lantern_id is UNIQUE and the overview merge keys on
// lantern_id before node_id, so copying a placeholder both risks a unique
// violation and splits one lantern into two map points (the device row keyed
// '1', the SELMOS row keyed '95F0'). The node id is the only stable identity
// these nodes have.
const PLACEHOLDER_LANTERN_IDS = new Set(['', '0', '1', '2', '3', 'DEFAULT', 'NULL', 'NONE', 'N/A', '-']);

function usableLanternId(value, nodeId) {
  const token = String(value ?? '').trim();
  if (!token || PLACEHOLDER_LANTERN_IDS.has(token.toUpperCase())) return nodeId;
  return token;
}

async function loadSelmosRows(nodeIds) {
  return sequelize.query(`
    SELECT node_id, lantern_id, parliament, street_code, lat, lon,
           status, refresh_time, voltage, current, active_power, dim
    FROM selmos_node_statuses
    WHERE upper(node_id) IN (:nodeIds)
  `, { replacements: { nodeIds }, type: QueryTypes.SELECT });
}

// The newest reading the canonical stream already holds for each node, from
// the last week. A node joins this list because Kafka carries it, so it
// usually has one -- and it is days newer than its SELMOS row once SELMOS has
// stopped (2026-09-29). Bounded by source_timestamp on the (identity_key,
// source_timestamp) index: unbounded, a node Kafka never carried would walk
// every SELMOS row it has, since data_source is not indexed.
async function loadNewestCanonical(nodeIds) {
  const rows = await sequelize.query(`
    SELECT DISTINCT ON (identity_key) identity_key AS node_id, received_at, canonical_payload AS p
    FROM canonical_node_observations
    WHERE identity_key IN (:nodeIds)
      AND data_source = 'CANONICAL_HEARTBEAT_V1'
      AND source_timestamp > now() - interval '7 days'
    ORDER BY identity_key, source_timestamp DESC
  `, { replacements: { nodeIds }, type: QueryTypes.SELECT });
  return new Map(rows.map((row) => [norm(row.node_id), row]));
}

const finiteOrNull = (value) => (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
// For latest_heartbeats' INTEGER columns (brightness, gps_timefix, auto_profile).
const integerOrNull = (value) => (finiteOrNull(value) === null ? null : Math.round(Number(value)));

function selectedGateways() {
  const gateways = canonicalOwnedGateways().filter((gateway) => gateway.gateway_id && gateway.nodes.length);
  if (!ONLY_GATEWAY) return gateways;
  const match = gateways.filter((gateway) => gateway.gateway_id === ONLY_GATEWAY);
  if (!match.length) {
    throw new Error(`--gateway ${ONLY_GATEWAY} is not in canonical_owned_nodes.json `
      + `(known: ${gateways.map((gateway) => gateway.gateway_id).join(', ')})`);
  }
  return match;
}

async function undo(gateway) {
  const ids = gateway.nodes;
  const devices = await Device.findAll({
    where: { otbr_id: gateway.gateway_id, node_id: { [Op.in]: ids } },
  });
  console.log(`[migrate] ${gateway.gateway_id} --undo: ${devices.length} device row(s) created by this migration`);
  if (DRY_RUN || !devices.length) return;
  const nodeIds = devices.map((device) => device.node_id);
  const heartbeats = await LatestHeartbeat.destroy({ where: { node_id: { [Op.in]: nodeIds } } });
  const removed = await Device.destroy({ where: { id: { [Op.in]: devices.map((d) => d.id) } } });
  console.log(`[migrate] ${gateway.gateway_id}: removed ${removed} device row(s), ${heartbeats} latest_heartbeat row(s)`);
}

/**
 * The gateway needs a row of its own before its nodes can be moved across.
 *
 * On the native path the analytics CTE reads parliament as
 * `coalesce(o.parlimen, '')` by joining devices.otbr_id -> otbrs. With no row
 * for the gateway all its lanterns would land with an empty parlimen and drop
 * out of the parliament grouping and its counts -- present on the map but
 * belonging to nowhere.
 */
async function ensureGatewayRow(gatewayId, parliament) {
  const [otbr, created] = await Otbr.findOrCreate({
    where: { otbr_id: gatewayId },
    defaults: {
      otbr_id: gatewayId,
      otbr_type: 'NODE_OTBR',
      parlimen: parliament,
      online: false,
    },
  });
  if (otbr.parlimen !== parliament) await otbr.update({ parlimen: parliament });
  console.log(`[migrate] gateway ${gatewayId}: ${created ? 'created' : 'already present'} (parlimen=${otbr.parlimen || parliament})`);
}

async function migrate(gateway) {
  const gatewayId = gateway.gateway_id;
  const ids = gateway.nodes;
  const selmosRows = await loadSelmosRows(ids);
  const byNode = new Map(selmosRows.map((row) => [norm(row.node_id), row]));
  const canonicalByNode = await loadNewestCanonical(ids);

  console.log(`[migrate] ${gatewayId} (${gateway.label || 'unlabelled'}): listed nodes: ${ids.length}`);
  console.log(`[migrate] ${gatewayId}: found in selmos_node_statuses: ${byNode.size}`);
  console.log(`[migrate] ${gatewayId}: with a canonical reading in the last 7 days: ${canonicalByNode.size}`);

  const missing = ids.filter((id) => !byNode.has(id));
  if (missing.length) {
    console.warn(`[migrate] ${gatewayId}: no SELMOS row (so no coordinates) for ${missing.length}: ${missing.join(', ')}`);
  }

  // Keep SELMOS's display form verbatim. canonicalizeSelmosParliament returns
  // the original string, so every other point in this parliament reads
  // 'Parlimen Seputeh'; writing the bare 'Seputeh' the older otbrs rows use
  // would split these lanterns into a second, near-identically named group.
  const selmosParliaments = [...new Set(selmosRows.map((row) => String(row.parliament || '').trim()).filter(Boolean))];
  if (selmosParliaments.length > 1) {
    console.warn(`[migrate] ${gatewayId}: SELMOS places these nodes in ${selmosParliaments.length} parliaments: ${selmosParliaments.join(', ')}`);
  }
  const parliament = selmosParliaments[0] || String(gateway.parliament || '').trim() || 'SELMOS';
  if (gateway.parliament && gateway.parliament !== parliament) {
    console.warn(`[migrate] ${gatewayId}: catalog says parliament '${gateway.parliament}', SELMOS says '${parliament}' — using SELMOS`);
  }
  if (!DRY_RUN) await ensureGatewayRow(gatewayId, parliament);
  else console.log(`[migrate] DRY RUN — would ensure gateway row ${gatewayId} (parlimen=${parliament})`);

  const existing = await Device.findAll({ where: { node_id: { [Op.in]: ids } } });
  const existingByNode = new Map(existing.map((device) => [norm(device.node_id), device]));
  console.log(`[migrate] ${gatewayId}: already have a devices row: ${existingByNode.size}`);

  let created = 0;
  let updated = 0;
  let skipped = 0;
  let seededHeartbeats = 0;
  let seededFromCanonical = 0;

  for (const nodeId of ids) {
    const row = byNode.get(nodeId);
    if (!row) { skipped += 1; continue; }
    const lat = Number(row.lat);
    const lon = Number(row.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      console.warn(`[migrate] ${nodeId}: SELMOS row has no usable coordinates — skipped`);
      skipped += 1;
      continue;
    }

    const device = existingByNode.get(nodeId);
    // A node commissioned under another gateway is somebody else's row; taking
    // it over would also make --undo for this gateway delete it.
    if (device && device.otbr_id && device.otbr_id !== gatewayId) {
      console.warn(`[migrate] ${nodeId}: already a device of ${device.otbr_id} — left alone`);
      skipped += 1;
      continue;
    }

    const values = {
      // Zigbee short addresses have no EUI64, and devices.eui64 is NOT NULL.
      // The existing fleet already stores node_id in both columns for such
      // nodes, so this follows the established shape rather than inventing one.
      eui64: nodeId,
      node_id: nodeId,
      lantern_id: usableLanternId(row.lantern_id, nodeId),
      group_id: row.street_code || row.parliament || null,
      otbr_id: gatewayId,
      lat,
      lon,
      status: 'commissioned',
    };

    if (DRY_RUN) {
      if (device) updated += 1; else created += 1;
      continue;
    }
    if (device) {
      await device.update(values);
      updated += 1;
    } else {
      await Device.create({ ...values, registered_at: new Date() });
      created += 1;
    }

    // Seed the last known reading so the map shows last-known-and-stale rather
    // than blanking the lantern until its next Kafka heartbeat. The canonical
    // consumer overwrites this row on first contact. Its newest canonical
    // reading wins over the SELMOS row when newer: the drawer's Telemetry tab
    // reads this row for a native node, and seeding SELMOS's 29 Sep values
    // would show those until the node next reported.
    const canonical = canonicalByNode.get(nodeId);
    const selmosMs = row.refresh_time ? new Date(row.refresh_time).getTime() : null;
    const canonicalMs = canonical?.received_at ? new Date(canonical.received_at).getTime() : null;
    const useCanonical = Number.isFinite(canonicalMs) && !(Number.isFinite(selmosMs) && selmosMs >= canonicalMs);
    const reading = useCanonical
      ? {
        status: canonical.p?.ack_code_raw || null,
        ack_code: canonical.p?.ack_code_raw || null,
        brightness: integerOrNull(canonical.p?.brightness_percent),
        vrms: finiteOrNull(canonical.p?.vrms),
        irms: finiteOrNull(canonical.p?.irms),
        pwr: finiteOrNull(canonical.p?.power_w),
        pf: finiteOrNull(canonical.p?.pf),
        reported_time: canonical.p?.device_timestamp_raw || null,
        gps_timefix: integerOrNull(canonical.p?.gps_timefix),
        auto_profile: integerOrNull(canonical.p?.auto_profile),
        ts_ms: canonicalMs,
      }
      : {
        status: row.status || null,
        ack_code: null,
        vrms: finiteOrNull(row.voltage),
        irms: finiteOrNull(row.current),
        pwr: finiteOrNull(row.active_power),
        ts_ms: Number.isFinite(selmosMs) ? selmosMs : null,
      };
    const [, heartbeatCreated] = await LatestHeartbeat.findOrCreate({
      where: { node_id: nodeId },
      defaults: {
        node_id: nodeId,
        ...reading,
        lat,
        lon,
        availability_status: 'STALE',
      },
    });
    if (heartbeatCreated) {
      seededHeartbeats += 1;
      if (useCanonical) seededFromCanonical += 1;
    }
  }

  console.log(
    `[migrate] ${gatewayId}:${DRY_RUN ? ' DRY RUN —' : ''} created=${created} updated=${updated} `
    + `skipped=${skipped} seeded_latest_heartbeats=${seededHeartbeats} (from canonical: ${seededFromCanonical})`
  );
  if (DRY_RUN) console.log('[migrate] nothing was written. Re-run without --dry-run to apply.');
}

try {
  if (gatewayArgIndex >= 0 && !ONLY_GATEWAY) throw new Error('--gateway needs a gateway id');
  await sequelize.authenticate();
  for (const gateway of selectedGateways()) {
    if (UNDO) await undo(gateway); else await migrate(gateway);
  }
} catch (error) {
  console.error('[migrate] failed:', error.message);
  process.exitCode = 1;
} finally {
  await sequelize.close();
}
