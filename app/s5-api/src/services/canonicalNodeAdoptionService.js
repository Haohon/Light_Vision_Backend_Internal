/*
 * Automatic adoption of the nodes the canonical Kafka stream carries (user
 * request, 2026-10-07).
 *
 * SELMOS ingest has been off since 2026-10-01, so every new heartbeat is a
 * gateway heartbeat from Kafka. Until now a node only took its telemetry from
 * Kafka once someone listed its gateway in canonical_owned_nodes.json, ran
 * migrateCanonicalOwnedNodesToDevices.js and rebuilt the API. The nodes of a
 * gateway nobody listed stayed on the SELMOS side of the overview merge, so
 * the drawer's Telemetry tab showed SELMOS's frozen 28 Sep row under a card
 * showing that morning's Kafka reading. On 7 Oct that was 6B03 (s3-gw-66) and
 * about 380 others on s3-gw-53, -56, -58, -65 and -66.
 *
 * Every run does what the script did, for every node heard on Kafka in the
 * last HEARD_WINDOW_HOURS:
 *   - a node with no devices row that SELMOS can place gets one under the
 *     gateway it last reported through. Coordinates, lantern_id and the
 *     node's own parliament (devices.parlimen) come from SELMOS, and
 *     latest_heartbeats is seeded from its newest Kafka reading. A gateway
 *     seen for the first time gets an otbrs row, with the parliament most of
 *     its nodes stand in;
 *   - an owned node (adopted, or in the list) now reporting through another
 *     gateway has its devices row moved to that gateway, keeping its
 *     parliament;
 * and records the node in canonical_node_adoptions. Adopting a node is what
 * the list did: isCanonicalOwnedNode answers true for it from then on.
 *
 * A node stays on SELMOS, and is looked at again every run, when:
 *   no_gateway               its heartbeat names no gateway;
 *   no_position              SELMOS has no row or no coordinates for it, so
 *                            there is nowhere to draw it: the canonical schema
 *                            carries no position;
 *   no_parliament            neither it nor its gateway has a parliament;
 *   lantern_id_differs       its SELMOS lantern_id is a real label other than
 *                            its node id. The overview merge pairs a devices row
 *                            by lantern_id and a SELMOS row by node_id, so the
 *                            two would not meet and it would be drawn twice;
 *   lantern_id_taken         another devices row already uses that lantern_id;
 *   device_of_other_gateway  it already has a devices row under a different
 *                            gateway that nobody handed over (commissioned
 *                            natively);
 *   write_failed             the database refused the row (logged).
 *
 * A gateway can serve lanterns across a parliament boundary: s3-gw-53 and
 * s3-gw-56 are Seputeh rows carrying 107 Lembah Pantai lanterns, and s3-gw-55
 * carries 9D7F (Bandar Tun Razak). Until 12 Oct a devices row could only take
 * its gateway's parliament, so these were skipped as parliament_differs and
 * stayed on SELMOS (their Telemetry tab read 22 SELMOS fields, and nothing
 * that reads latest_heartbeats saw them). They are adopted under their own
 * parliament now; every query reads coalesce(d.parlimen, o.parlimen).
 *
 * CANONICAL_NODE_AUTO_ADOPT=false stops the job; CANONICAL_OWNED_NODES_ENABLED
 * =false hands every node back to SELMOS as before. To undo one gateway:
 *   DELETE FROM latest_heartbeats WHERE node_id IN (<its adopted node_ids>);
 *   DELETE FROM devices WHERE otbr_id = '<gw>' AND node_id IN (<same>);
 *   DELETE FROM canonical_node_adoptions WHERE gateway_id = '<gw>';
 * and set CANONICAL_NODE_AUTO_ADOPT=false, or it is adopted again.
 */
import { Op, QueryTypes } from 'sequelize';

import sequelize from '../config/db.js';
import {
  isCanonicalOwnedNode,
  isCanonicalOwnershipEnabled,
  setAdoptedCanonicalNodes,
} from '../config/canonicalOwnedNodes.js';
import CanonicalNodeAdoption from '../models/CanonicalNodeAdoption.js';
import Device from '../models/Device.js';
import LatestHeartbeat from '../models/LatestHeartbeat.js';
import Otbr from '../models/OTBR.js';
import { expireOverviewSnapshotsForFleetChange } from '../controllers/analyticsController.js';
import { invalidateLanternOverviewSnapshots } from './lanternOverviewRevisionService.js';
import { holdsLead } from '../runtime/leadership.js';

const isOn = (value, fallback) =>
  !['0', 'false', 'no', 'off'].includes(
    String(value ?? fallback)
      .trim()
      .toLowerCase(),
  );

const AUTO_ADOPT_ENABLED = isOn(process.env.CANONICAL_NODE_AUTO_ADOPT, 'true');
const RUN_INTERVAL_MS = Math.max(
  60_000,
  Number(process.env.CANONICAL_NODE_ADOPT_INTERVAL_MS) || 10 * 60_000,
);
// Long enough that startup's own work (the schema steps, the overview warm-up)
// is done before the first run.
const FIRST_RUN_DELAY_MS = 90_000;
// A day covers a whole night, when zigbee nodes report, from any time of day.
const HEARD_WINDOW_HOURS = 24;

const norm = (value) =>
  String(value ?? '')
    .trim()
    .replace(/^0x/i, '')
    .toUpperCase();

// The same placeholders migrateCanonicalOwnedNodesToDevices.js and the
// overview merge treat as no lantern_id at all: SELMOS reuses them across
// thousands of distinct nodes, and devices.lantern_id is unique.
const PLACEHOLDER_LANTERN_IDS = new Set([
  '',
  '0',
  '1',
  '2',
  '3',
  'DEFAULT',
  'NULL',
  'NONE',
  'N/A',
  '-',
]);

export function usableLanternId(value, nodeId) {
  const token = String(value ?? '').trim();
  if (!token || PLACEHOLDER_LANTERN_IDS.has(token.toUpperCase())) return nodeId;
  return token;
}

// 'Parlimen Seputeh' (SELMOS) and 'Seputeh' (older otbrs rows) are one place.
export const parliamentKey = (value) =>
  norm(value)
    .replace(/^PARLIMEN\s+/, '')
    .replace(/\s+/g, ' ');

const finiteOrNull = (value) =>
  value === null || value === undefined || value === '' || !Number.isFinite(Number(value))
    ? null
    : Number(value);
const integerOrNull = (value) => (finiteOrNull(value) === null ? null : Math.round(Number(value)));

/*
 * Each node heard on Kafka in the window: the gateway of its newest message,
 * its devices row if it has one (by node_id or eui64), and where SELMOS
 * places it. Bounded on the (data_source, source_timestamp) index; about 1 s
 * for ~1,000 nodes on 7 Oct.
 */
async function loadHeardNodes() {
  return sequelize.query(
    `
    WITH heard AS (
      SELECT DISTINCT ON (identity_key)
        upper(identity_key) AS node_id,
        nullif(btrim(canonical_payload->>'gateway_id'), '') AS gateway_id,
        received_at
      FROM canonical_node_observations
      WHERE data_source = 'CANONICAL_HEARTBEAT_V1'
        AND source_timestamp > now() - make_interval(hours => :hours)
      ORDER BY identity_key, source_timestamp DESC
    ),
    dev AS (
      SELECT DISTINCT ON (k) k, id, otbr_id, parlimen
      FROM (
        SELECT upper(node_id) AS k, id, otbr_id, parlimen FROM devices WHERE node_id IS NOT NULL
        UNION ALL
        SELECT upper(eui64) AS k, id, otbr_id, parlimen FROM devices WHERE eui64 IS NOT NULL
      ) keyed
      ORDER BY k, id
    ),
    sel AS (
      SELECT DISTINCT ON (upper(node_id))
        upper(node_id) AS k, lantern_id, nullif(btrim(parliament), '') AS parliament, street_code, lat, lon
      FROM selmos_node_statuses
      WHERE upper(node_id) IN (SELECT node_id FROM heard)
      ORDER BY upper(node_id), refresh_time DESC NULLS LAST
    )
    SELECT h.node_id, h.gateway_id, h.received_at,
           d.id AS device_id, d.otbr_id AS device_gateway_id,
           nullif(btrim(d.parlimen), '') AS device_parlimen,
           s.k IS NOT NULL AS in_selmos, s.lantern_id AS selmos_lantern_id, s.parliament,
           s.street_code, s.lat, s.lon
    FROM heard h
    LEFT JOIN dev d ON d.k = h.node_id
    LEFT JOIN sel s ON s.k = h.node_id
  `,
    { replacements: { hours: HEARD_WINDOW_HOURS }, type: QueryTypes.SELECT },
  );
}

// The newest Kafka reading of each node, to seed latest_heartbeats with so the
// drawer has the node's own telemetry before its next heartbeat arrives.
async function loadNewestCanonical(nodeIds) {
  if (!nodeIds.length) return new Map();
  const rows = await sequelize.query(
    `
    SELECT DISTINCT ON (identity_key) upper(identity_key) AS node_id, received_at, canonical_payload AS p
    FROM canonical_node_observations
    WHERE identity_key IN (:nodeIds)
      AND data_source = 'CANONICAL_HEARTBEAT_V1'
      AND source_timestamp > now() - interval '7 days'
    ORDER BY identity_key, source_timestamp DESC
  `,
    { replacements: { nodeIds }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.node_id, row]));
}

function canonicalReading(canonical) {
  const p = canonical?.p || {};
  const receivedMs = canonical?.received_at ? new Date(canonical.received_at).getTime() : null;
  return {
    status: p.ack_code_raw || null,
    ack_code: p.ack_code_raw || null,
    brightness: integerOrNull(p.brightness_percent),
    vrms: finiteOrNull(p.vrms),
    irms: finiteOrNull(p.irms),
    pwr: finiteOrNull(p.power_w),
    pf: finiteOrNull(p.pf),
    reported_time: p.device_timestamp_raw || null,
    gps_timefix: integerOrNull(p.gps_timefix),
    auto_profile: integerOrNull(p.auto_profile),
    ts_ms: Number.isFinite(receivedMs) ? receivedMs : Date.now(),
  };
}

/*
 * Decides, without writing anything, what each heard node needs. Exported for
 * the tests: every rule above is a branch here.
 *
 *   heard       rows of loadHeardNodes
 *   gateways    Map otbr_id -> parlimen of the otbrs rows that exist
 *
 * An adopted node's entry carries `parlimen`, its own parliament, for its
 * devices row. A moved node's carries one only when its row has none yet: the
 * parliament it was read under until now, so the move cannot change it.
 *   takenLanternIds  Set of upper-cased devices.lantern_id in use
 *   isOwned     (nodeId) -> boolean
 */
export function planCanonicalAdoption({
  heard = [],
  gateways = new Map(),
  takenLanternIds = new Set(),
  isOwned = () => false,
} = {}) {
  // The parliament each gateway stands in: its otbrs row's, else the one most
  // of the nodes it carries stand in (ties to the alphabetically first, so a
  // run is repeatable). The script took whichever SELMOS row came back first.
  const votes = new Map();
  for (const node of heard) {
    if (!node.gateway_id || !node.parliament) continue;
    const tally = votes.get(node.gateway_id) || new Map();
    tally.set(node.parliament, (tally.get(node.parliament) || 0) + 1);
    votes.set(node.gateway_id, tally);
  }
  const gatewayParliament = new Map();
  const newGateways = new Map();
  const parliamentOf = (gatewayId) => {
    if (gatewayParliament.has(gatewayId)) return gatewayParliament.get(gatewayId);
    const existing = String(gateways.get(gatewayId) || '').trim();
    let parliament = existing || null;
    if (!parliament) {
      const tally = [...(votes.get(gatewayId) || new Map())].sort(
        (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
      );
      parliament = tally[0]?.[0] || null;
      // A row to create, or an empty parlimen to fill. A non-empty one is
      // never changed: other nodes already belong to it.
      if (parliament) newGateways.set(gatewayId, { parliament, exists: gateways.has(gatewayId) });
    }
    gatewayParliament.set(gatewayId, parliament);
    return parliament;
  };

  const adopt = [];
  const move = [];
  const claim = [];
  const skip = [];
  const taken = new Set(takenLanternIds);

  for (const node of heard) {
    const nodeId = norm(node.node_id);
    const gatewayId = node.gateway_id ? String(node.gateway_id).trim() : null;
    const base = {
      node_id: nodeId,
      gateway_id: gatewayId,
      parliament: node.parliament || null,
      last_heard_at: node.received_at || null,
    };

    if (node.device_id) {
      // Not a SELMOS node at all (natively commissioned, keyed by eui64): none
      // of this concerns it.
      if (!node.in_selmos) continue;
      if (!isOwned(nodeId)) {
        // A row the script wrote for a node the list never named: hand it over
        // as it stands. Anything under another gateway is someone else's.
        if (gatewayId && node.device_gateway_id === gatewayId)
          claim.push({ ...base, device_id: node.device_id });
        else skip.push({ ...base, reason: 'device_of_other_gateway' });
        continue;
      }
      if (gatewayId && node.device_gateway_id !== gatewayId) {
        // Registers a gateway seen for the first time.
        parliamentOf(gatewayId);
        const keep = node.device_parlimen
          ? null
          : node.parliament || String(gateways.get(node.device_gateway_id) || '').trim() || null;
        move.push({
          ...base,
          device_id: node.device_id,
          from_gateway_id: node.device_gateway_id || null,
          ...(keep ? { parlimen: keep } : {}),
        });
      }
      continue;
    }

    if (!gatewayId) {
      skip.push({ ...base, reason: 'no_gateway' });
      continue;
    }
    const lat = finiteOrNull(node.lat);
    const lon = finiteOrNull(node.lon);
    if (!node.in_selmos || lat === null || lon === null) {
      skip.push({ ...base, reason: 'no_position' });
      continue;
    }
    const lanternId = usableLanternId(node.selmos_lantern_id, nodeId);
    if (norm(lanternId) !== nodeId) {
      skip.push({ ...base, lantern_id: lanternId, reason: 'lantern_id_differs' });
      continue;
    }
    if (taken.has(norm(lanternId))) {
      skip.push({ ...base, lantern_id: lanternId, reason: 'lantern_id_taken' });
      continue;
    }
    // Called for every node, so a new gateway is registered whoever it serves.
    const gatewayParliament = parliamentOf(gatewayId);
    if (!node.parliament && !gatewayParliament) {
      skip.push({ ...base, reason: 'no_parliament' });
      continue;
    }
    taken.add(norm(lanternId));
    adopt.push({
      ...base,
      lantern_id: lanternId,
      group_id: node.street_code || node.parliament || null,
      // Its own; empty reads its gateway's (models/Device.js).
      parlimen: node.parliament || null,
      lat,
      lon,
    });
  }

  // Only the gateways something will be filed under.
  const used = new Set([...adopt, ...move].map((entry) => entry.gateway_id));
  const gatewaysToWrite = [...newGateways]
    .filter(([gatewayId]) => used.has(gatewayId))
    .map(([gatewayId, value]) => ({ gateway_id: gatewayId, ...value }));
  return { adopt, move, claim, skip, gateways: gatewaysToWrite };
}

async function ensureGatewayRow({ gateway_id: gatewayId, parliament, exists }) {
  if (exists) {
    await Otbr.update(
      { parlimen: parliament },
      { where: { otbr_id: gatewayId, [Op.or]: [{ parlimen: null }, { parlimen: '' }] } },
    );
    return;
  }
  await Otbr.findOrCreate({
    where: { otbr_id: gatewayId },
    defaults: { otbr_id: gatewayId, otbr_type: 'NODE_OTBR', parlimen: parliament, online: false },
  });
}

async function seedLatestHeartbeat(nodeId, canonical, lat, lon) {
  if (!canonical) return;
  const reading = canonicalReading(canonical);
  const [row, created] = await LatestHeartbeat.findOrCreate({
    where: { node_id: nodeId },
    defaults: { node_id: nodeId, ...reading, lat, lon, availability_status: 'STALE' },
  });
  if (!created && !(Number(row.ts_ms) >= reading.ts_ms)) await row.update({ ...reading, lat, lon });
}

async function recordOutcome(recorded, entry, status, now) {
  const previous = recorded.get(entry.node_id);
  const values = {
    node_id: entry.node_id,
    gateway_id: entry.gateway_id,
    status,
    reason: status === 'adopted' ? null : entry.reason || null,
    lantern_id: entry.lantern_id || previous?.lantern_id || null,
    parliament: entry.parliament || previous?.parliament || null,
    last_heard_at: entry.last_heard_at || previous?.last_heard_at || null,
    adopted_at:
      status === 'adopted' ? (previous?.status === 'adopted' ? previous.adopted_at : now) : null,
  };
  // A skipped node is looked at every run; write only when its answer changed.
  if (
    previous &&
    previous.status === values.status &&
    previous.reason === values.reason &&
    previous.gateway_id === values.gateway_id
  )
    return false;
  await CanonicalNodeAdoption.upsert(values);
  recorded.set(entry.node_id, values);
  return true;
}

export async function loadAdoptedCanonicalNodes() {
  const rows = await CanonicalNodeAdoption.findAll({
    where: { status: 'adopted' },
    attributes: ['node_id'],
    raw: true,
  });
  setAdoptedCanonicalNodes(rows.map((row) => row.node_id));
  return rows.length;
}

let running = false;

export async function runCanonicalNodeAdoption({ dryRun = false } = {}) {
  if (running) return null;
  running = true;
  const startedAt = Date.now();
  try {
    const [heard, gatewayRows, lanternRows] = await Promise.all([
      loadHeardNodes(),
      Otbr.findAll({ attributes: ['otbr_id', 'parlimen'], raw: true }),
      Device.findAll({
        attributes: ['lantern_id'],
        where: { lantern_id: { [Op.ne]: null } },
        raw: true,
      }),
    ]);
    const plan = planCanonicalAdoption({
      heard,
      gateways: new Map(gatewayRows.map((row) => [row.otbr_id, row.parlimen])),
      takenLanternIds: new Set(lanternRows.map((row) => norm(row.lantern_id))),
      isOwned: (nodeId) => isCanonicalOwnedNode(nodeId),
    });
    if (dryRun) return { dryRun: true, heard: heard.length, ...plan };

    const recordedRows = await CanonicalNodeAdoption.findAll({ raw: true });
    const recorded = new Map(recordedRows.map((row) => [row.node_id, row]));
    const now = new Date();
    const result = {
      heard: heard.length,
      adopted: 0,
      moved: 0,
      claimed: 0,
      skipped: 0,
      newGateways: [],
    };

    for (const gateway of plan.gateways) {
      await ensureGatewayRow(gateway);
      result.newGateways.push(`${gateway.gateway_id} (${gateway.parliament})`);
    }

    const canonicalByNode = await loadNewestCanonical(plan.adopt.map((entry) => entry.node_id));
    for (const entry of plan.adopt) {
      try {
        await Device.create({
          // Zigbee short addresses have no EUI64 and devices.eui64 is NOT NULL;
          // the fleet stores the node id in both, as the script did.
          eui64: entry.node_id,
          node_id: entry.node_id,
          lantern_id: entry.lantern_id,
          group_id: entry.group_id,
          otbr_id: entry.gateway_id,
          parlimen: entry.parlimen || null,
          lat: entry.lat,
          lon: entry.lon,
          status: 'commissioned',
          registered_at: now,
        });
        await seedLatestHeartbeat(
          entry.node_id,
          canonicalByNode.get(entry.node_id),
          entry.lat,
          entry.lon,
        );
        await recordOutcome(recorded, entry, 'adopted', now);
        result.adopted += 1;
      } catch (error) {
        console.warn(`[canonical-adopt] ${entry.node_id} (${entry.gateway_id}): ${error.message}`);
        await recordOutcome(recorded, { ...entry, reason: 'write_failed' }, 'skipped', now).catch(
          () => {},
        );
        result.skipped += 1;
      }
    }

    for (const entry of plan.move) {
      await Device.update(
        { otbr_id: entry.gateway_id, ...(entry.parlimen ? { parlimen: entry.parlimen } : {}) },
        { where: { id: entry.device_id } },
      );
      await recordOutcome(recorded, entry, 'adopted', now);
      console.log(
        `[canonical-adopt] ${entry.node_id} moved ${entry.from_gateway_id || '(none)'} -> ${entry.gateway_id}`,
      );
      result.moved += 1;
    }

    for (const entry of plan.claim) {
      await recordOutcome(recorded, entry, 'adopted', now);
      result.claimed += 1;
    }

    for (const entry of plan.skip) {
      if (await recordOutcome(recorded, entry, 'skipped', now)) {
        console.log(
          `[canonical-adopt] ${entry.node_id} (${entry.gateway_id || 'no gateway'}) stays on SELMOS: ${entry.reason}`,
        );
      }
      result.skipped += 1;
    }

    if (result.adopted || result.moved || result.claimed) {
      await loadAdoptedCanonicalNodes();
      // The map's cached snapshots hold fleet membership, which no overlay
      // refreshes: rebuild them now rather than when their TTL runs out.
      expireOverviewSnapshotsForFleetChange();
      invalidateLanternOverviewSnapshots();
      console.log(
        `[canonical-adopt] adopted=${result.adopted} moved=${result.moved} claimed=${result.claimed} ` +
          `skipped=${result.skipped} of ${result.heard} heard` +
          `${result.newGateways.length ? `; new gateways: ${result.newGateways.join(', ')}` : ''}` +
          ` (${Date.now() - startedAt} ms)`,
      );
    }
    return result;
  } finally {
    running = false;
  }
}

export function startCanonicalNodeAdoptionCron() {
  if (!AUTO_ADOPT_ENABLED || !isCanonicalOwnershipEnabled()) {
    console.log(
      '[canonical-adopt] disabled' +
        `${AUTO_ADOPT_ENABLED ? ' by CANONICAL_OWNED_NODES_ENABLED' : ' by CANONICAL_NODE_AUTO_ADOPT'}`,
    );
    return;
  }
  // Only the copy holding the lead (runtime/leadership.js): during a handover
  // the stopping copy must not run it beside the one taking over.
  const run = () =>
    (holdsLead() ? runCanonicalNodeAdoption() : Promise.resolve()).catch((error) =>
      console.warn('[canonical-adopt] run failed:', error.message),
    );
  setTimeout(() => {
    void run();
    setInterval(() => {
      void run();
    }, RUN_INTERVAL_MS).unref?.();
  }, FIRST_RUN_DELAY_MS).unref?.();
  console.log(
    `[canonical-adopt] every ${Math.round(RUN_INTERVAL_MS / 60_000)} min, first run in ${FIRST_RUN_DELAY_MS / 1000} s`,
  );
}
