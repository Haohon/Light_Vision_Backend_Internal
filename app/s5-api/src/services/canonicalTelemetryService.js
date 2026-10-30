// src/services/canonicalTelemetryService.js
//
// Latest canonical heartbeat per node, for the nodes that have been migrated
// off the SELMOS poll (see config/canonicalOwnedNodes.js).
//
// These nodes have no `devices` row, so they have no latest_heartbeats
// snapshot either -- canonical_node_observations is where their most recent
// reading actually lives.
import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';

const CANONICAL_DATA_SOURCE = 'CANONICAL_HEARTBEAT_V1';

const normalize = (value) =>
  String(value || '')
    .trim()
    .replace(/^0x/i, '')
    .toUpperCase();

/**
 * Most recent canonical observation for each of `identities`.
 *
 * DISTINCT ON rides the (identity_key, source_timestamp) index, so this stays
 * one indexed pass rather than one query per node -- the overview builds this
 * for hundreds of nodes at a time.
 *
 * Ordered by source_timestamp then received_at: two readings can share a
 * device-reported timestamp (a controller that lost its clock reports the same
 * instant repeatedly), and the later arrival is the one to show.
 */
export async function fetchLatestCanonicalTelemetry(identities = []) {
  const keys = [...new Set(identities.map(normalize).filter(Boolean))];
  if (!keys.length) return new Map();

  // One LATERAL LIMIT 1 per identity rather than DISTINCT ON over the whole
  // IN list. These identities also carry every SELMOS_DB row they ever had,
  // and data_source is not in the index, so DISTINCT ON fetched each of those
  // rows from the heap only to discard it: 17s on a cold cache for the 267
  // owned nodes, against 0.5s walking each identity backwards to its newest
  // canonical row (verified identical, 2026-09-25). ARRAY[...] because
  // Sequelize expands an array replacement into a bare comma list.
  const rows = await sequelize.query(
    `
    SELECT
      o.identity_key,
      o.node_id,
      o.source_timestamp,
      o.received_at,
      o.parse_ok,
      o.canonical_payload
    FROM unnest(ARRAY[:keys]::text[]) AS k(identity_key)
    CROSS JOIN LATERAL (
      SELECT identity_key, node_id, source_timestamp, received_at, parse_ok, canonical_payload
      FROM canonical_node_observations c
      WHERE c.identity_key = k.identity_key
        AND c.data_source = :dataSource
      ORDER BY c.source_timestamp DESC, c.received_at DESC
      LIMIT 1
    ) o
  `,
    {
      replacements: { keys, dataSource: CANONICAL_DATA_SOURCE },
      type: QueryTypes.SELECT,
    },
  );

  const byIdentity = new Map();
  for (const row of rows) {
    const payload = row.canonical_payload || {};
    const reading = {
      identity_key: row.identity_key,
      node_id: row.node_id,
      source_timestamp:
        row.source_timestamp instanceof Date
          ? row.source_timestamp.toISOString()
          : row.source_timestamp,
      received_at:
        row.received_at instanceof Date ? row.received_at.toISOString() : row.received_at,
      parse_ok: row.parse_ok,
      vrms: payload.vrms ?? null,
      irms: payload.irms ?? null,
      power_w: payload.power_w ?? null,
      pf: payload.pf ?? null,
      brightness_percent: payload.brightness_percent ?? null,
      dc_v: payload.dc_v ?? null,
      zcd: payload.zcd ?? null,
      vsensor: payload.vsensor ?? null,
      gps_timefix: payload.gps_timefix ?? null,
      on_ctrl: payload.on_ctrl ?? null,
      off_ctrl: payload.off_ctrl ?? null,
      dim_ctrl: payload.dim_ctrl ?? null,
      lamp_ctrl: payload.lamp_ctrl ?? null,
      ack_code: payload.ack_code_label ?? null,
      device_timestamp_raw: payload.device_timestamp_raw ?? null,
      gateway_id: payload.gateway_id ?? null,
      node_class: payload.node_class ?? null,
    };
    for (const key of [row.identity_key, row.node_id]) {
      const normalized = normalize(key);
      if (normalized) byIdentity.set(normalized, reading);
    }
  }
  return byIdentity;
}
