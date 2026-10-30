// src/controllers/kwhController.js
import { Op, col, fn, literal, where as sequelizeWhere } from 'sequelize';
import KwhReport from '../models/KwhReport.js';
import { saveKwhReport as persistKwhReport } from '../services/kwhReportService.js';

function parsePositiveInt(value, fallback, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

function normalizeText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text ? text : null;
}

function normalizeEui64(value) {
  const text = normalizeText(value);
  return text ? text.replace(/[^a-fA-F0-9]/g, '').toUpperCase() : null;
}

function buildKwhWhere(query = {}, forcedNodeId = null) {
  const and = [];

  const nodeId = normalizeEui64(forcedNodeId || query.node_id);
  const eui64 = normalizeEui64(query.eui64);

  if (nodeId) {
    and.push({ node_id: nodeId });
  }

  if (eui64) {
    and.push({ eui64 });
  }

  if (query.group || query.group_id) {
    and.push({ group_id: String(query.group || query.group_id).trim() });
  }

  if (query.otbr_id) {
    and.push({ otbr_id: String(query.otbr_id).trim() });
  }

  if (query.lantern_id) {
    and.push({ lantern_id: String(query.lantern_id).trim() });
  }

  if (query.report_type) {
    and.push({ report_type: String(query.report_type).trim() });
  }

  if (query.report_slot) {
    and.push({ report_slot: String(query.report_slot).trim() });
  }

  if (query.snapshot_type) {
    and.push({ snapshot_type: String(query.snapshot_type).trim() });
  }

  // Use report timestamp first, fallback to DB created timestamp.
  // kwh_reports uses Sequelize "createdAt", not created_at.
  const reportTimeExpr = fn('COALESCE', col('ts'), col('createdAt'));

  if (query.from) {
    and.push(
      sequelizeWhere(reportTimeExpr, {
        [Op.gte]: new Date(query.from),
      }),
    );
  }

  if (query.to) {
    and.push(
      sequelizeWhere(reportTimeExpr, {
        [Op.lt]: new Date(query.to),
      }),
    );
  }

  if (!query.from && !query.to && query.days) {
    const days = parsePositiveInt(query.days, 30, 365);
    const fromDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    and.push(
      sequelizeWhere(reportTimeExpr, {
        [Op.gte]: fromDate,
      }),
    );
  }

  return and.length ? { [Op.and]: and } : {};
}

/**
 * Existing/general API:
 * GET /api/kwh
 * GET /api/kwh?node_id=9888E0FFFE7A1DFC
 * GET /api/kwh?days=30
 * GET /api/kwh?from=2026-06-09T19:00:00&to=2026-06-10T07:00:00
 *
 * Also can be reused for:
 * GET /api/devices/kwh-reports
 */
export async function getKwh(req, res, next) {
  try {
    const limit = parsePositiveInt(req.query.limit, 500, 10000);
    const orderDir = String(req.query.order || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    const rows = await KwhReport.findAll({
      where: buildKwhWhere(req.query),
      order: [[literal('COALESCE("ts", "createdAt")'), orderDir]],
      limit,
    });

    res.json({
      ok: true,
      count: rows.length,
      rows,
    });
  } catch (e) {
    next(e);
  }
}

/**
 * Node-specific API:
 * GET /api/devices/:nodeId/kwh-reports
 * GET /api/devices/:nodeId/kwh-reports?days=30
 * GET /api/devices/:nodeId/kwh-reports?from=...&to=...
 */
export async function getNodeKwhReports(req, res, next) {
  try {
    const nodeId = normalizeEui64(req.params.nodeId);
    const limit = parsePositiveInt(req.query.limit, 500, 10000);
    const orderDir = String(req.query.order || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    const rows = await KwhReport.findAll({
      where: buildKwhWhere(req.query, nodeId),
      order: [[literal('COALESCE("ts", "createdAt")'), orderDir]],
      limit,
    });

    res.json({
      ok: true,
      node_id: nodeId,
      count: rows.length,
      rows,
    });
  } catch (e) {
    next(e);
  }
}

// Existing function for kafka_handler / MQTT persistence flow.
// Keep this so old imports do not break.
export async function saveKwhReport(data) {
  try {
    await persistKwhReport(data);
    console.log(`[DB] ✅ Kwh report saved for ${data.node_id}`);
  } catch (err) {
    console.error('[DB] ❌ Error saving Kwh report:', err.message);
  }
}
