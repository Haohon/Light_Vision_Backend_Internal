// src/controllers/heartbeatController.js
import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import { saveHeartbeatToDB } from '../models/Heartbeat.js';

/**
 * Existing function used by backend/MQTT flow.
 * Keep this so old imports do not break.
 */
export async function saveHeartbeat(data) {
  try {
    await saveHeartbeatToDB(data);
    console.log(`[DB] Heartbeat saved for ${data.node_id}`);
  } catch (err) {
    console.error('[DB] Error saving heartbeat:', err.message);
  }
}

function parsePositiveInt(value, fallback, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

function normalizeNodeId(value) {
  if (!value) return null;
  return String(value).trim().toUpperCase();
}

function buildHeartbeatWhere({ nodeId, query = {} }) {
  const where = [];
  const replacements = {};

  const normalizedNodeId = normalizeNodeId(nodeId || query.node_id);

  if (normalizedNodeId) {
    where.push('node_id = :nodeId');
    replacements.nodeId = normalizedNodeId;
  }

  if (query.from) {
    where.push('created_at >= :from');
    replacements.from = query.from;
  }

  if (query.to) {
    where.push('created_at < :to');
    replacements.to = query.to;
  }

  if (!query.from && !query.to && query.days) {
    const days = parsePositiveInt(query.days, 30, 365);
    const fromDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    where.push('created_at >= :daysFrom');
    replacements.daysFrom = fromDate.toISOString();
  }

  return {
    whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '',
    replacements,
  };
}

/**
 * GET /api/devices/heartbeats
 * GET /api/devices/heartbeats?limit=100
 * GET /api/devices/heartbeats?days=30
 * GET /api/devices/heartbeats?node_id=9888E0FFFE7A1DFC
 */
export async function listHeartbeats(req, res) {
  try {
    const limit = parsePositiveInt(req.query.limit, 500, 5000);

    const { whereSql, replacements } = buildHeartbeatWhere({
      query: req.query,
    });

    const rows = await sequelize.query(
      `
      SELECT *
      FROM heartbeats
      ${whereSql}
      ORDER BY created_at DESC
      LIMIT :limit
      `,
      {
        replacements: {
          ...replacements,
          limit,
        },
        type: QueryTypes.SELECT,
      },
    );

    return res.json({
      ok: true,
      count: rows.length,
      rows,
    });
  } catch (err) {
    console.error('[HEARTBEATS] listHeartbeats failed:', err);
    return res.status(500).json({
      ok: false,
      error: 'Failed to fetch heartbeat history',
      detail: err.message,
    });
  }
}

/**
 * GET /api/devices/:nodeId/heartbeats
 * GET /api/devices/:nodeId/heartbeats?days=30
 * GET /api/devices/:nodeId/heartbeats?from=2026-06-09T19:00:00&to=2026-06-10T07:00:00
 */
export async function listNodeHeartbeats(req, res) {
  try {
    const nodeId = normalizeNodeId(req.params.nodeId);
    const limit = parsePositiveInt(req.query.limit, 500, 5000);

    const { whereSql, replacements } = buildHeartbeatWhere({
      nodeId,
      query: req.query,
    });

    const rows = await sequelize.query(
      `
      SELECT *
      FROM heartbeats
      ${whereSql}
      ORDER BY created_at DESC
      LIMIT :limit
      `,
      {
        replacements: {
          ...replacements,
          limit,
        },
        type: QueryTypes.SELECT,
      },
    );

    return res.json({
      ok: true,
      node_id: nodeId,
      count: rows.length,
      rows,
    });
  } catch (err) {
    console.error('[HEARTBEATS] listNodeHeartbeats failed:', err);
    return res.status(500).json({
      ok: false,
      error: 'Failed to fetch node heartbeat history',
      detail: err.message,
    });
  }
}
