import { Op, QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import LanternFieldReport from '../models/LanternFieldReport.js';
import LanternFieldReportPhoto from '../models/LanternFieldReportPhoto.js';
import { hasAccountPermission } from '../config/accountPermissions.js';
import {
  eventsByReport,
  fieldReportEventRow,
  recordFieldReportEvent,
} from '../services/fieldReportEvents.js';
import {
  chooseLifecyclePeriod,
  extendedLifecycleEnd,
  invalidateFieldReportCache,
  isFieldReportReviewDue,
  lifecycleEndFor,
  normalizeFieldReportIdentity,
} from '../services/lanternFieldReportService.js';
import {
  FIELD_ISSUE_TYPES,
  INSTALLATION_REPORT_TYPE,
  LIFECYCLE_REPORT_TYPES,
  isFieldIssueType,
} from '../services/fieldIssueTypes.js';
import {
  LIFECYCLE_PERIODS,
  REVIEWED_REPORT_TYPES,
  currentPeriodDays,
  loadAssetLifecycleSettings,
  validatePeriodDays,
} from '../services/assetLifecycleSettingsService.js';

/*
 * Field reports: a problem the field team found on site that the system did
 * not detect, entered by an operator. See LanternFieldReport for what an open
 * report does to the lantern on the map.
 */

// What an open report says about the lantern: the right panel's Asset
// lifecycle / exceptions rows (user rule 2026-10-13). node_issue -- a crew
// found it broken -- is listed with Project, as before. Every type takes the
// lantern out of service the same way (OFF, out of its fault and site-issue
// counts); only the row it is listed under differs. Project / Construction
// and Accident pole also run for a lifecycle period (REVIEWED_REPORT_TYPES).
//
// Since 6 Nov 2026 a report can also add one of the right panel's Device
// faults or Site issues by hand (FIELD_ISSUE_TYPES, fieldIssueTypes.js). Such
// a report keeps the lantern in service and is counted in its row instead.
export const FIELD_REPORT_PROBLEM_TYPES = Object.freeze([
  ...LIFECYCLE_REPORT_TYPES,
  ...Object.keys(FIELD_ISSUE_TYPES),
  INSTALLATION_REPORT_TYPE,
]);

// An installation older than the longest Newly Installed highlight period could
// never show (loadRecentReplacements looks back as far), so it is refused.
export const MAX_INSTALLATION_AGE_DAYS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;

/*
 * The fields of a "Newly installed" report (INSTALLATION_REPORT_TYPE): saved
 * closed as replaced, closed at the installation time, so Newly Installed runs
 * from when the lantern went in rather than from when it was recorded. An
 * optional new node id, as "Replace asset" takes, when the node was changed too.
 */
export function installationReportFields({
  installedAt,
  nowMs = Date.now(),
  replacementNodeId = null,
  user = null,
  note = null,
}) {
  if (installedAt.getTime() < nowMs - MAX_INSTALLATION_AGE_DAYS * DAY_MS) {
    return {
      error: `An installation more than ${MAX_INSTALLATION_AGE_DAYS} days ago is past every Newly Installed period`,
    };
  }
  const replacement = normalizeFieldReportIdentity(replacementNodeId);
  return {
    fields: {
      status: 'replaced',
      closed_at: installedAt,
      closed_by_id: user?.id || null,
      closed_by_name: actorName(user),
      close_note: note,
      lifecycle_action: 'installed',
      lifecycle_action_at: new Date(nowMs),
      lifecycle_action_by_id: user?.id || null,
      lifecycle_action_by_name: actorName(user),
      replacement_node_id:
        replacement && !['DEFAULT', 'NULL', '-'].includes(replacement) ? replacement : null,
    },
  };
}
const CLOSE_OUTCOMES = new Set(['repaired', 'cancelled']);
const LIST_STATUSES = new Set(['open', 'repaired', 'cancelled', 'restored', 'replaced']);
// report: evidence of the problem. repair: taken when it was closed.
// review: the latest state of the site at a lifecycle review (user, 21 Oct:
// e.g. Project / Construction found converted, decommissioned with a photo).
const PHOTO_KINDS = new Set(['report', 'repair', 'review']);
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
// The browser shrinks photos to well under this; the cap is for anything else
// that posts here. Base64 of this size still fits express.json's 2 MB limit.
const MAX_PHOTO_BYTES = 1_400_000;
const MAX_PHOTOS_PER_KIND = 3;
// A report can be reviewed more than once (extended, then decommissioned), each
// review with its own few photos.
const MAX_PHOTOS_FOR_KIND = { review: 9 };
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

function serializeReport(report, photos = [], events = []) {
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
    lifecycle_days: row.lifecycle_days ?? null,
    lifecycle_ends_at: row.lifecycle_ends_at ?? null,
    review_due: isFieldReportReviewDue(row),
    extended_count: row.extended_count ?? 0,
    lifecycle_action: row.lifecycle_action ?? null,
    lifecycle_action_at: row.lifecycle_action_at ?? null,
    lifecycle_action_by_name: row.lifecycle_action_by_name ?? null,
    lifecycle_note: row.lifecycle_note ?? null,
    previous_problem_type: row.previous_problem_type ?? null,
    replacement_node_id: row.replacement_node_id ?? null,
    hidden_from_map: row.problem_type === 'decommissioned' && row.hidden_from_map === true,
    hidden_at: row.hidden_at ?? null,
    hidden_by_name: row.hidden_by_name ?? null,
    photos: photos.map((photo) => ({
      id: photo.id,
      kind: photo.kind,
      content_type: photo.content_type,
      byte_size: photo.byte_size,
      uploaded_by_name: photo.uploaded_by_name,
      uploaded_at: photo.created_at || photo.createdAt,
    })),
    // Its history, oldest first (fieldReportEvents.js). Empty for a report
    // written before the history was kept (23 Nov 2026).
    events,
  };
}

// The report as the browser sees it after a write: its photos and history.
async function serializeWithDetails(report) {
  const [photos, events] = await Promise.all([
    photosByReport([report.id]),
    eventsByReport([report.id]),
  ]);
  return serializeReport(report, photos.get(report.id), events.get(report.id));
}

// Saves a report change and its history line together: neither without the other.
async function updateWithEvent(report, fields, event) {
  await sequelize.transaction(async (transaction) => {
    await report.update(fields, { transaction });
    await recordFieldReportEvent(fieldReportEventRow({ reportId: report.id, ...event }), {
      transaction,
    });
  });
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
    const status = String(req.query.status || 'open')
      .trim()
      .toLowerCase();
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
    const ids = reports.map((report) => report.id);
    const [photos, events] = await Promise.all([photosByReport(ids), eventsByReport(ids)]);
    return res.json({
      rows: reports.map((report) =>
        serializeReport(report, photos.get(report.id), events.get(report.id)),
      ),
    });
  } catch (error) {
    return sendError(res, next, error);
  }
}

export async function getFieldReport(req, res, next) {
  try {
    const report = await LanternFieldReport.findByPk(req.params.id);
    if (!report) throw httpError(404, 'Report not found');
    return res.json(await serializeWithDetails(report));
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
    const problemType = String(body.problem_type || 'node_issue')
      .trim()
      .toLowerCase();
    if (!FIELD_REPORT_PROBLEM_TYPES.includes(problemType))
      throw httpError(400, 'Unknown problem type');
    // "Node found broken" is no longer offered (user, 6 Nov 2026): a broken
    // node is a Node fault report. The reports already open keep their type.
    if (problemType === 'node_issue') throw httpError(400, 'Report a broken node as a Node fault');

    const isInstallation = problemType === INSTALLATION_REPORT_TYPE;
    const what = isInstallation ? 'When the lantern was installed' : 'When the problem was found';
    const foundAt = new Date(body.found_at || Date.now());
    if (Number.isNaN(foundAt.getTime())) throw httpError(400, `${what} is not a valid date`);
    if (foundAt.getTime() > Date.now() + FOUND_AT_FUTURE_TOLERANCE_MS) {
      throw httpError(400, `${what} cannot be in the future`);
    }
    const installation = isInstallation
      ? installationReportFields({
          installedAt: foundAt,
          replacementNodeId: text(body.replacement_node_id, 64),
          user: req.accountUser,
          note: text(body.note, 2000),
        })
      : null;
    if (installation?.error) throw httpError(400, installation.error);

    const selmos = await lookupSelmosContext(nodeId ? nodeId.toUpperCase() : null);
    // A project / construction or accident report runs from its start date
    // for the duration or to the expiry date the operator gave, else for the
    // period set under Settings > Asset conditions.
    let lifecycle = { days: null, endsAt: null };
    if (REVIEWED_REPORT_TYPES.includes(problemType)) {
      await loadAssetLifecycleSettings();
      const period = LIFECYCLE_PERIODS[problemType];
      lifecycle = chooseLifecyclePeriod({
        foundAt,
        days: body.lifecycle_days,
        endsAt: body.lifecycle_ends_at,
        defaultDays: currentPeriodDays(problemType),
        min: period.min,
        max: period.max,
      });
      if (lifecycle.error) throw httpError(400, lifecycle.error);
    }
    try {
      const note = text(body.note, 2000);
      const report = await sequelize.transaction(async (transaction) => {
        const created = await LanternFieldReport.create(
          {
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
            note,
            found_at: foundAt,
            lifecycle_days: lifecycle.days,
            lifecycle_ends_at: lifecycle.endsAt,
            status: 'open',
            reported_by_id: req.accountUser?.id || null,
            reported_by_name: actorName(req.accountUser),
            // A "Newly installed" record is saved already closed (see above).
            ...(installation ? installation.fields : {}),
          },
          { transaction },
        );
        await recordFieldReportEvent(
          fieldReportEventRow({
            reportId: created.id,
            action: isInstallation ? 'installed' : 'reported',
            at: created.created_at || created.createdAt || new Date(),
            user: req.accountUser,
            note,
            data: {
              problem_type: problemType,
              found_at: foundAt,
              lifecycle_days: lifecycle.days,
              lifecycle_ends_at: lifecycle.endsAt,
              replacement_node_id: installation?.fields.replacement_node_id ?? null,
            },
          }),
          { transaction },
        );
        return created;
      });
      invalidateFieldReportCache();
      return res.status(201).json(await serializeWithDetails(report));
    } catch (error) {
      if (error?.name !== 'SequelizeUniqueConstraintError') throw error;
      const existing = await LanternFieldReport.findOne({
        where: { identity_key: identityKey, status: 'open' },
      });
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
    const outcome = String(req.body?.outcome || '')
      .trim()
      .toLowerCase();
    if (!CLOSE_OUTCOMES.has(outcome)) throw httpError(400, 'Choose repaired or wrong lantern');
    const note = text(req.body?.note, 2000);
    if (!note) throw httpError(400, 'A note is required');

    const report = await LanternFieldReport.findByPk(req.params.id);
    if (!report) throw httpError(404, 'Report not found');
    if (report.status !== 'open') throw httpError(409, 'This report is already closed');

    const now = new Date();
    await updateWithEvent(
      report,
      {
        status: outcome,
        close_note: note,
        closed_at: now,
        closed_by_id: req.accountUser?.id || null,
        closed_by_name: actorName(req.accountUser),
      },
      { action: outcome, at: now, user: req.accountUser, note },
    );
    invalidateFieldReportCache();
    return res.json(await serializeWithDetails(report));
  } catch (error) {
    return sendError(res, next, error);
  }
}

/*
 * The operator's lifecycle review (user, 2026-10-15; the "Asset Lifecycle
 * Review" card): at the end of a project / construction or accident period
 * the marker and status stay as they are until the operator chooses one of
 *   { action: 'restore', status: 'in_service', note } -- back in service:
 *        the report is closed as restored
 *   { action: 'restore', status: <type>, note }       -- update the status to
 *        another condition; a project / accident starts a new period today
 *   { action: 'extend', days, note }                  -- status unchanged,
 *        for `days` more (project / construction and accident only)
 *   { action: 'decommission', note }                  -- permanent, no expiry
 *   { action: 'replace', replacement_node_id?, note } -- a new lantern or node
 *        was fitted: closed as replaced, and Newly Installed from today
 * Remarks are required for each. Allowed before the period ends too.
 */
export async function updateFieldReportLifecycle(req, res, next) {
  try {
    const action = String(req.body?.action || '')
      .trim()
      .toLowerCase();
    const note = text(req.body?.note, 2000);
    const report = await LanternFieldReport.findByPk(req.params.id);
    if (!report) throw httpError(404, 'Report not found');
    if (report.status !== 'open') throw httpError(409, 'This report is already closed');
    // A reported issue has no lifecycle: it is closed as repaired or the
    // wrong lantern.
    if (isFieldIssueType(report.problem_type))
      throw httpError(409, 'A reported issue is closed, not reviewed');
    if (!note) throw httpError(400, 'Operator remarks are required');
    const now = new Date();
    const by = {
      lifecycle_action_at: now,
      lifecycle_action_by_id: req.accountUser?.id || null,
      lifecycle_action_by_name: actorName(req.accountUser),
      lifecycle_note: note,
    };
    const closedBy = {
      closed_at: now,
      closed_by_id: req.accountUser?.id || null,
      closed_by_name: actorName(req.accountUser),
      close_note: note,
    };
    // The history line every answer below writes with its change.
    const event = { at: now, user: req.accountUser, note };
    if (action === 'extend') {
      if (!REVIEWED_REPORT_TYPES.includes(report.problem_type)) {
        throw httpError(
          409,
          'Only a project / construction or accident report has a lifecycle period',
        );
      }
      const { days, error } = validatePeriodDays(report.problem_type, req.body?.days);
      if (error) throw httpError(400, error);
      const endsAt = extendedLifecycleEnd(report, days, now.getTime());
      await updateWithEvent(
        report,
        {
          ...by,
          lifecycle_action: 'extended',
          lifecycle_days: days,
          lifecycle_ends_at: endsAt,
          extended_count: Number(report.extended_count || 0) + 1,
        },
        {
          ...event,
          action: 'extended',
          data: { days, from_ends_at: report.lifecycle_ends_at, to_ends_at: endsAt },
        },
      );
    } else if (action === 'decommission') {
      if (report.problem_type === 'decommissioned')
        throw httpError(409, 'This lantern is already decommissioned');
      await updateWithEvent(
        report,
        {
          ...by,
          lifecycle_action: 'decommissioned',
          previous_problem_type: report.problem_type,
          problem_type: 'decommissioned',
          lifecycle_days: null,
          lifecycle_ends_at: null,
        },
        { ...event, action: 'decommissioned', data: { from_type: report.problem_type } },
      );
    } else if (action === 'restore') {
      const status = String(req.body?.status || 'in_service')
        .trim()
        .toLowerCase();
      if (status === 'in_service') {
        await updateWithEvent(
          report,
          {
            ...by,
            ...closedBy,
            lifecycle_action: 'restored',
            status: 'restored',
          },
          { ...event, action: 'restored', data: { from_type: report.problem_type } },
        );
      } else {
        if (
          !LIFECYCLE_REPORT_TYPES.includes(status) ||
          status === 'decommissioned' ||
          status === 'node_issue'
        ) {
          throw httpError(400, 'Choose back in service or another condition');
        }
        if (status === report.problem_type)
          throw httpError(400, 'The lantern is already in this condition');
        let lifecycle = { days: null, endsAt: null };
        if (REVIEWED_REPORT_TYPES.includes(status)) {
          await loadAssetLifecycleSettings();
          const days = currentPeriodDays(status);
          lifecycle = { days, endsAt: lifecycleEndFor(now, days) };
        }
        await updateWithEvent(
          report,
          {
            ...by,
            lifecycle_action: 'updated',
            previous_problem_type: report.problem_type,
            problem_type: status,
            lifecycle_days: lifecycle.days,
            lifecycle_ends_at: lifecycle.endsAt,
            extended_count: 0,
          },
          {
            ...event,
            action: 'updated',
            data: {
              from_type: report.problem_type,
              to_type: status,
              days: lifecycle.days,
              to_ends_at: lifecycle.endsAt,
            },
          },
        );
      }
    } else if (action === 'replace') {
      const replacement = normalizeFieldReportIdentity(text(req.body?.replacement_node_id, 64));
      const replacementNodeId =
        replacement && !['DEFAULT', 'NULL', '-'].includes(replacement) ? replacement : null;
      await updateWithEvent(
        report,
        {
          ...by,
          ...closedBy,
          lifecycle_action: 'replaced',
          status: 'replaced',
          replacement_node_id: replacementNodeId,
        },
        {
          ...event,
          action: 'replaced',
          data: { from_type: report.problem_type, replacement_node_id: replacementNodeId },
        },
      );
    } else {
      throw httpError(400, 'Choose restore, extend, decommission or replace');
    }
    invalidateFieldReportCache();
    return res.json(await serializeWithDetails(report));
  } catch (error) {
    return sendError(res, next, error);
  }
}

/*
 * Hide a decommissioned lantern from the live map, or show it again (user,
 * 2026-10-16). { hidden: true | false }. Only an open decommissioned report.
 */
export async function setFieldReportMapVisibility(req, res, next) {
  try {
    if (typeof req.body?.hidden !== 'boolean')
      throw httpError(400, 'Say whether to hide or show the lantern');
    const report = await LanternFieldReport.findByPk(req.params.id);
    if (!report) throw httpError(404, 'Report not found');
    if (report.status !== 'open' || report.problem_type !== 'decommissioned') {
      throw httpError(409, 'Only a decommissioned lantern can be hidden from the map');
    }
    const now = new Date();
    await updateWithEvent(
      report,
      req.body.hidden
        ? {
            hidden_from_map: true,
            hidden_at: now,
            hidden_by_name: actorName(req.accountUser),
          }
        : { hidden_from_map: false, hidden_at: null, hidden_by_name: null },
      { action: req.body.hidden ? 'hidden' : 'shown', at: now, user: req.accountUser },
    );
    invalidateFieldReportCache();
    return res.json(await serializeWithDetails(report));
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
    const kind = String(req.body?.kind || 'report')
      .trim()
      .toLowerCase();
    if (!PHOTO_KINDS.has(kind)) throw httpError(400, 'Unknown photo kind');
    // An account that can only add reports adds the photos of what was found;
    // the repair and review photos go with closing and reviewing.
    if (kind !== 'report' && !hasAccountPermission(req.accountUser, 'incidents.manage'))
      throw httpError(403, 'Only the photos of what was found can be added');

    const raw = String(req.body?.data || '');
    const match = raw.match(/^data:([a-z/+-]+);base64,(.*)$/i);
    const contentType = String(match?.[1] || req.body?.content_type || '').toLowerCase();
    if (!PHOTO_TYPES.has(contentType)) throw httpError(400, 'Photos must be JPEG, PNG or WebP');
    const data = Buffer.from(match ? match[2] : raw, 'base64');
    if (!data.length) throw httpError(400, 'The photo is empty');
    if (data.length > MAX_PHOTO_BYTES) throw httpError(413, 'The photo is too large');

    const existing = await LanternFieldReportPhoto.count({ where: { report_id: report.id, kind } });
    const cap = MAX_PHOTOS_FOR_KIND[kind] ?? MAX_PHOTOS_PER_KIND;
    if (existing >= cap) throw httpError(409, `At most ${cap} photos can be attached`);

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
