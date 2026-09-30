import { Op, QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import LanternFieldReport from '../models/LanternFieldReport.js';
import LanternFieldReportPhoto from '../models/LanternFieldReportPhoto.js';
import {
  invalidateFieldReportCache,
  normalizeFieldReportIdentity,
} from '../services/lanternFieldReportService.js';

/*
 * Field reports: a problem the field team found on site that the system did
 * not detect, entered by an operator. See LanternFieldReport for what an open
 * report does to the lantern on the map.
 */

export const FIELD_REPORT_PROBLEM_TYPES = Object.freeze(['node_issue']);
const CLOSE_OUTCOMES = new Set(['repaired', 'cancelled']);
const LIST_STATUSES = new Set(['open', 'repaired', 'cancelled']);
const PHOTO_KINDS = new Set(['report', 'repair']);
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
// The browser shrinks photos to well under this; the cap is for anything else
// that posts here. Base64 of this size still fits express.json's 2 MB limit.
const MAX_PHOTO_BYTES = 1_400_000;
const MAX_PHOTOS_PER_KIND = 3;
// A report's found time may be a little ahead of the server's clock (a phone
// set a minute fast), but not by more.
const FOUND_AT_FUTURE_TOLERANCE_MS = 10 * 60 * 1000;

const text = (value, maxLength = 255) => {
  const trimmed = String(value ?? '').trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
};

const finiteOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const actorName = (user) => user?.display_name || user?.username || null;

function httpError(status, message, extra = {}) {
  return Object.assign(new Error(message), { status, extra });
}

function sendError(res, next, error) {
  if (error?.status) return res.status(error.status).json({ error: error.message, ...error.extra });
  return next(error);
}

function serializeReport(report, photos = []) {
  const row = typeof report.toJSON === 'function' ? report.toJSON() : report;
  return {
    id: row.id,
    identity_key: row.identity_key,
    lantern_id: row.lantern_id,
    node_id: row.node_id,
    eui64: row.eui64,
    pole_id: row.pole_id,
    parlimen: row.parlimen,
    group_id: row.group_id,
    jalan: row.jalan,
    lat: row.lat,
    lng: row.lng,
    problem_type: row.problem_type,
    note: row.note,
    found_at: row.found_at,
    status: row.status,
    reported_by_name: row.reported_by_name,
    reported_at: row.created_at || row.createdAt,
    closed_at: row.closed_at,
    closed_by_name: row.closed_by_name,
    close_note: row.close_note,
    updated_at: row.updated_at || row.updatedAt,
    photos: photos.map((photo) => ({
      id: photo.id,
      kind: photo.kind,
      content_type: photo.content_type,
      byte_size: photo.byte_size,
      uploaded_by_name: photo.uploaded_by_name,
      uploaded_at: photo.created_at || photo.createdAt,
    })),
  };
}

async function photosByReport(reportIds) {
  if (!reportIds.length) return new Map();
  const photos = await LanternFieldReportPhoto.findAll({
    where: { report_id: { [Op.in]: reportIds } },
    attributes: { exclude: ['data'] },
    order: [['id', 'ASC']],
    raw: true,
  });
  const grouped = new Map();
  for (const photo of photos) {
    if (!grouped.has(photo.report_id)) grouped.set(photo.report_id, []);
    grouped.get(photo.report_id).push(photo);
  }
  return grouped;
}

// The pole number, street and parliament come from SELMOS rather than the
// browser: the map payload does not carry pole_id, and the report should
// record where the lantern is registered, not what a client claimed.
async function lookupSelmosContext(nodeId) {
  if (!nodeId) return null;
  const [row] = await sequelize.query(
    `SELECT pole_id, street_code, parliament, lat, lon
       FROM selmos_node_statuses
      WHERE node_id = :nodeId
      LIMIT 1`,
    { replacements: { nodeId }, type: QueryTypes.SELECT },
  );
  return row || null;
}

const usablePoleId = (value) => {
  const pole = text(value, 64);
  return pole && pole.toLowerCase() !== 'default' ? pole : null;
};

export async function listFieldReports(req, res, next) {
  try {
    const where = {};
    const status = String(req.query.status || 'open').trim().toLowerCase();
    if (status !== 'all') {
      if (!LIST_STATUSES.has(status)) throw httpError(400, 'Unknown report status');
      where.status = status;
    }
    const identity = normalizeFieldReportIdentity(req.query.node_id || req.query.identity);
    if (identity) where.identity_key = identity;
    const limit = Math.max(1, Math.min(500, Number.parseInt(req.query.limit, 10) || 200));
    const reports = await LanternFieldReport.findAll({
      where,
      order: [['created_at', 'DESC']],
      limit,
    });
    const photos = await photosByReport(reports.map((report) => report.id));
    return res.json({ rows: reports.map((report) => serializeReport(report, photos.get(report.id))) });
  } catch (error) {
    return sendError(res, next, error);
  }
}

export async function getFieldReport(req, res, next) {
  try {
    const report = await LanternFieldReport.findByPk(req.params.id);
    if (!report) throw httpError(404, 'Report not found');
    const photos = await photosByReport([report.id]);
    return res.json(serializeReport(report, photos.get(report.id)));
  } catch (error) {
    return sendError(res, next, error);
  }
}

export async function createFieldReport(req, res, next) {
  try {
    const body = req.body || {};
    const nodeId = text(body.node_id, 64);
    const eui64 = text(body.eui64, 64);
    const identityKey = normalizeFieldReportIdentity(nodeId || eui64);
    if (!identityKey || ['DEFAULT', 'NULL', '-'].includes(identityKey)) {
      throw httpError(400, 'A node id is required to report a lantern');
    }
    const problemType = String(body.problem_type || 'node_issue').trim().toLowerCase();
    if (!FIELD_REPORT_PROBLEM_TYPES.includes(problemType)) throw httpError(400, 'Unknown problem type');

    const foundAt = new Date(body.found_at || Date.now());
    if (Number.isNaN(foundAt.getTime())) throw httpError(400, 'When the problem was found is not a valid date');
    if (foundAt.getTime() > Date.now() + FOUND_AT_FUTURE_TOLERANCE_MS) {
      throw httpError(400, 'When the problem was found cannot be in the future');
    }

    const selmos = await lookupSelmosContext(nodeId ? nodeId.toUpperCase() : null);
    try {
      const report = await LanternFieldReport.create({
        identity_key: identityKey,
        lantern_id: text(body.lantern_id, 64),
        node_id: nodeId,
        eui64,
        pole_id: usablePoleId(selmos?.pole_id) || usablePoleId(body.pole_id),
        parlimen: text(selmos?.parliament) || text(body.parlimen),
        group_id: text(body.group_id),
        jalan: text(selmos?.street_code) || text(body.jalan),
        lat: finiteOrNull(body.lat) ?? finiteOrNull(selmos?.lat),
        lng: finiteOrNull(body.lng) ?? finiteOrNull(selmos?.lon),
        problem_type: problemType,
        note: text(body.note, 2000),
        found_at: foundAt,
        status: 'open',
        reported_by_id: req.accountUser?.id || null,
        reported_by_name: actorName(req.accountUser),
      });
      invalidateFieldReportCache();
      return res.status(201).json(serializeReport(report));
    } catch (error) {
      if (error?.name !== 'SequelizeUniqueConstraintError') throw error;
      const existing = await LanternFieldReport.findOne({ where: { identity_key: identityKey, status: 'open' } });
      throw httpError(409, 'This lantern already has an open report', {
        report: existing ? serializeReport(existing) : null,
      });
    }
  } catch (error) {
    return sendError(res, next, error);
  }
}

export async function closeFieldReport(req, res, next) {
  try {
    const outcome = String(req.body?.outcome || '').trim().toLowerCase();
    if (!CLOSE_OUTCOMES.has(outcome)) throw httpError(400, 'Choose repaired or wrong lantern');
    const note = text(req.body?.note, 2000);
    if (!note) throw httpError(400, 'A note is required');

    const report = await LanternFieldReport.findByPk(req.params.id);
    if (!report) throw httpError(404, 'Report not found');
    if (report.status !== 'open') throw httpError(409, 'This report is already closed');

    await report.update({
      status: outcome,
      close_note: note,
      closed_at: new Date(),
      closed_by_id: req.accountUser?.id || null,
      closed_by_name: actorName(req.accountUser),
    });
    invalidateFieldReportCache();
    const photos = await photosByReport([report.id]);
    return res.json(serializeReport(report, photos.get(report.id)));
  } catch (error) {
    return sendError(res, next, error);
  }
}

// One photo per request, as a data URL or bare base64, so a report with three
// photos never has to fit one JSON body.
export async function addFieldReportPhoto(req, res, next) {
  try {
    const report = await LanternFieldReport.findByPk(req.params.id);
    if (!report) throw httpError(404, 'Report not found');
    const kind = String(req.body?.kind || 'report').trim().toLowerCase();
    if (!PHOTO_KINDS.has(kind)) throw httpError(400, 'Unknown photo kind');

    const raw = String(req.body?.data || '');
    const match = raw.match(/^data:([a-z/+-]+);base64,(.*)$/i);
    const contentType = String(match?.[1] || req.body?.content_type || '').toLowerCase();
    if (!PHOTO_TYPES.has(contentType)) throw httpError(400, 'Photos must be JPEG, PNG or WebP');
    const data = Buffer.from(match ? match[2] : raw, 'base64');
    if (!data.length) throw httpError(400, 'The photo is empty');
    if (data.length > MAX_PHOTO_BYTES) throw httpError(413, 'The photo is too large');

    const existing = await LanternFieldReportPhoto.count({ where: { report_id: report.id, kind } });
    if (existing >= MAX_PHOTOS_PER_KIND) throw httpError(409, `At most ${MAX_PHOTOS_PER_KIND} photos can be attached`);

    const photo = await LanternFieldReportPhoto.create({
      report_id: report.id,
      kind,
      content_type: contentType,
      byte_size: data.length,
      data,
      uploaded_by_name: actorName(req.accountUser),
    });
    return res.status(201).json({
      id: photo.id,
      kind: photo.kind,
      content_type: photo.content_type,
      byte_size: photo.byte_size,
      uploaded_by_name: photo.uploaded_by_name,
      uploaded_at: photo.created_at || photo.createdAt,
    });
  } catch (error) {
    return sendError(res, next, error);
  }
}

export async function getFieldReportPhoto(req, res, next) {
  try {
    const photo = await LanternFieldReportPhoto.findOne({
      where: { id: req.params.photoId, report_id: req.params.id },
    });
    if (!photo) throw httpError(404, 'Photo not found');
    res.set('Content-Type', photo.content_type);
    res.set('Cache-Control', 'private, max-age=86400, immutable');
    return res.send(photo.data);
  } catch (error) {
    return sendError(res, next, error);
  }
}
