// src/controllers/deviceAlertController.js
import { Op, literal } from 'sequelize';
import sequelize from '../config/db.js';
import DeviceAlert from '../models/DeviceAlert.js';
import DeviceFaultEpisode from '../models/DeviceFaultEpisode.js';
import Ticket from '../models/Ticket.js';
import {
  acknowledgeAlertById,
  deviceAlertToNotification,
  resolveAlertById,
} from '../services/deviceAlertService.js';
import { BLACKOUT_CONFIG } from '../services/blackoutClassifier.js';

const ISSUE_OPEN_STATUSES = ['open', 'in_progress', 'on_hold'];
const blackoutFreshnessCutoff = () =>
  new Date(Date.now() - BLACKOUT_CONFIG.blackoutActiveWindowSeconds * 1000);

function applyLiveBlackoutFreshness(where) {
  where[Op.and] = [
    ...(Array.isArray(where[Op.and]) ? where[Op.and] : []),
    {
      [Op.or]: [
        { type: { [Op.ne]: 'blackout' } },
        {
          last_seen_at: {
            [Op.gte]: blackoutFreshnessCutoff(),
            [Op.lte]: new Date(),
          },
        },
      ],
    },
  ];
  return where;
}

function clampInt(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

function buildWhere(query = {}) {
  const where = {};

  for (const field of ['severity', 'type', 'event_code', 'eui64', 'otbr_id']) {
    if (query[field]) where[field] = String(query[field]).trim();
  }

  const status = String(query.status || '')
    .trim()
    .toLowerCase();
  if (status && status !== 'all') {
    where.status = status;
  }

  return where;
}

function alertOrder() {
  return [
    [literal("CASE WHEN status = 'resolved' THEN 1 ELSE 0 END"), 'ASC'],
    ['last_seen_at', 'DESC'],
  ];
}

function compactJson(value) {
  if (!value) return '-';
  try {
    return JSON.stringify(value).slice(0, 1200);
  } catch {
    return '-';
  }
}

function alertIssueTitle(alert) {
  return alert.event_name || alert.event_code || alert.type || 'Maintenance alert';
}

function alertDeviceId(alert) {
  return alert.eui64 || alert.node_id || alert.ftd_eui64 || alert.otbr_id || null;
}

function alertSite(alert) {
  return alert.group_id || alert.otbr_id || alert.parent_otbr_id || null;
}

function alertEpisodeKey(alert, alertKey) {
  const parsedStart = new Date(alert.first_seen_at || '');
  const startedAt = Number.isNaN(parsedStart.getTime())
    ? 'unknown-start'
    : parsedStart.toISOString();
  return `${alertKey}:${startedAt}`;
}

function maintenanceGroupScope(alert) {
  const payload = alert.latest_payload || {};
  const parlimen = String(
    alert.parlimen || alert.parliament || payload.parlimen || payload.parliament || 'UNKNOWN',
  )
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');
  const group = String(alert.group_id || payload.group_id || 'UNKNOWN')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');
  return `${parlimen}:${group}`;
}

function isCriticalGroupAlert(alert) {
  const severity = String(alert.severity || '')
    .trim()
    .toLowerCase();
  const type = String(alert.type || alert.event || '')
    .trim()
    .toLowerCase();
  return (
    Boolean(alert.group_id) &&
    (['critical', 'high', 'danger', 'error'].includes(severity) ||
      type.includes('blackout') ||
      type.includes('power'))
  );
}

function alertIssueDescription(alert, alertKey) {
  return [
    `source_alert_key=${alertKey}`,
    `source_alert_episode=${alertEpisodeKey(alert, alertKey)}`,
    `maintenance_group_scope=${isCriticalGroupAlert(alert) ? maintenanceGroupScope(alert) : '-'}`,
    `severity=${alert.severity || '-'}`,
    `status=${alert.status || '-'}`,
    `last_seen_at=${alert.last_seen_at ? new Date(alert.last_seen_at).toISOString() : '-'}`,
    `payload=${compactJson(alert.latest_payload)}`,
  ].join('\n');
}

async function findOrCreateIssueForAlert(alert) {
  const alertKey = alert.alert_key || `device_alert:${alert.id}`;
  const episodeKey = alertEpisodeKey(alert, alertKey);
  const isGroupIncident = isCriticalGroupAlert(alert);
  const groupScope = isGroupIncident ? maintenanceGroupScope(alert) : '';
  const lockKey = isGroupIncident
    ? `maintenance-group:${groupScope}`
    : `maintenance-episode:${episodeKey}`;

  return sequelize.transaction(async (transaction) => {
    // Multiple dashboards may observe the same incident simultaneously.
    // Serialize creation by group/episode so concurrent requests cannot both
    // pass the checks below and create duplicate tickets.
    await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:lockKey))', {
      replacements: { lockKey },
      transaction,
    });

    // An incident episode can create at most one ticket, even when that ticket
    // has already been resolved and the same live incident is still visible.
    const episodeTicket = await Ticket.findOne({
      where: {
        description: { [Op.like]: `%source_alert_episode=${episodeKey}%` },
      },
      order: [['updatedAt', 'DESC']],
      transaction,
    });
    if (episodeTicket) return { created: false, ticket: episodeTicket };

    // Tickets created before episode identities were introduced remain
    // idempotent for their original alert key.
    const legacyEpisodeTicket = await Ticket.findOne({
      where: {
        [Op.and]: [
          { description: { [Op.like]: `%source_alert_key=${alertKey}%` } },
          { description: { [Op.notLike]: '%source_alert_episode=%' } },
        ],
      },
      order: [['updatedAt', 'DESC']],
      transaction,
    });
    if (legacyEpisodeTicket) return { created: false, ticket: legacyEpisodeTicket };

    // A new critical alert for a group belongs to its current work item.
    // Once all group tickets are resolved, a genuinely new episode is allowed
    // to create a fresh To-do ticket.
    const existing = isGroupIncident
      ? await Ticket.findOne({
          where: {
            status: { [Op.in]: ISSUE_OPEN_STATUSES },
            [Op.or]: [
              { description: { [Op.like]: `%maintenance_group_scope=${groupScope}%` } },
              {
                [Op.and]: [
                  { site: alert.group_id },
                  { description: { [Op.notLike]: '%maintenance_group_scope=%' } },
                ],
              },
            ],
          },
          order: [['updatedAt', 'DESC']],
          transaction,
        })
      : null;
    if (existing) return { created: false, ticket: existing };

    const ticket = await Ticket.create(
      {
        title: alertIssueTitle(alert),
        device_id: alertDeviceId(alert),
        site: alertSite(alert),
        status: 'open',
        description: alertIssueDescription(alert, alertKey),
      },
      { transaction },
    );
    return { created: true, ticket };
  });
}

const safeDerivedText = (value, fallback = '', maxLength = 180) =>
  String(value ?? '')
    .trim()
    .slice(0, maxLength) || fallback;

const normalizeScopePart = (value, fallback = 'UNKNOWN') =>
  safeDerivedText(value, fallback)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || fallback;

const blackoutScopeKey = (source, parlimen, groupId) =>
  `${normalizeScopePart(source, 'DERIVED').toLowerCase()}:${normalizeScopePart(parlimen)}:${normalizeScopePart(groupId)}`;

export async function createIssueFromDerivedBlackout(req, res, next) {
  try {
    const groupId = safeDerivedText(req.body?.group_id || req.body?.target?.group_id);
    if (!groupId) return res.status(400).json({ error: 'group_id is required' });
    const parlimen = safeDerivedText(
      req.body?.parlimen || req.body?.target?.parlimen,
      'Unknown parliament',
    );
    const source = 'derived';
    const scopeKey = blackoutScopeKey(source, parlimen, groupId);
    const now = new Date();
    let alert = await DeviceAlert.findOne({
      where: {
        type: 'blackout',
        scope_key: {
          [Op.like]: `%:${normalizeScopePart(parlimen)}:${normalizeScopePart(groupId)}`,
        },
        status: { [Op.in]: ['active', 'acknowledged'] },
      },
      order: [['last_seen_at', 'DESC']],
    });

    if (!alert) {
      const slug = (value) =>
        safeDerivedText(value, 'UNKNOWN')
          .toUpperCase()
          .replace(/[^A-Z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '');
      const incidentId = `BO-DERIVED-${slug(parlimen)}-${slug(groupId)}-${now.getTime()}`;
      alert = await DeviceAlert.create({
        alert_key: `blackout:derived:${slug(parlimen)}:${slug(groupId)}:${incidentId}`,
        type: 'blackout',
        event: 'blackout',
        event_code: 'BO-01',
        event_name: 'Group Blackout',
        severity: 'critical',
        status: 'active',
        state: 'active',
        alarm: true,
        group_id: groupId,
        scope_key: scopeKey,
        source,
        first_seen_at: now,
        last_seen_at: now,
        count: Math.max(1, Number(req.body?.count || req.body?.affected_count || 1)),
        latest_payload: {
          source: safeDerivedText(req.body?.source, 'analytics_overview'),
          incident_id: incidentId,
          parlimen,
          group_id: groupId,
          affected_count: Number(req.body?.affected_count || req.body?.count || 0),
          denominator_count: Number(req.body?.total || req.body?.required_count || 0),
          affected_lantern_ids: Array.isArray(req.body?.affected_lantern_ids)
            ? req.body.affected_lantern_ids.slice(0, 1000)
            : [],
          derived_from_overview: true,
        },
      });
      req.app.get('io')?.emit?.('device_alert_update', deviceAlertToNotification(alert));
    }

    const result = await findOrCreateIssueForAlert(alert);
    return res
      .status(result.created ? 201 : 200)
      .json({ ...result, alert: deviceAlertToNotification(alert) });
  } catch (err) {
    return next(err);
  }
}

function groupView(value) {
  const normalized = String(value || 'active')
    .trim()
    .toLowerCase();
  return ['active', 'recent', 'recurring', 'archive', 'all'].includes(normalized)
    ? normalized
    : 'active';
}

function queryDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export async function listBlackoutIncidentGroups(req, res, next) {
  try {
    const page = clampInt(req.query.page, 1, 1, 1000000);
    const limit = clampInt(req.query.limit, 25, 1, 100);
    const offset = (page - 1) * limit;
    const view = groupView(req.query.view);
    const replacements = {
      limit,
      offset,
      search: `%${String(req.query.search || '').trim()}%`,
      parlimen: String(req.query.parlimen || '').trim(),
      group_id: String(req.query.group_id || '').trim(),
      source: String(req.query.source || '')
        .trim()
        .toLowerCase(),
      date_from: queryDate(req.query.date_from),
      date_to: queryDate(req.query.date_to),
      view,
    };
    const [result] = await sequelize.query(
      `
      WITH filtered AS (
        SELECT
          d.*,
          COALESCE(d.scope_key,
            LOWER(COALESCE(d.source, CASE WHEN d.alert_key LIKE 'blackout:selmos:%' THEN 'selmos' ELSE 'native' END))
            || ':' || UPPER(REGEXP_REPLACE(COALESCE(d.latest_payload->>'parlimen', 'UNKNOWN'), '[^A-Za-z0-9]+', '_', 'g'))
            || ':' || UPPER(REGEXP_REPLACE(COALESCE(d.group_id, d.latest_payload->>'group_id', 'UNKNOWN'), '[^A-Za-z0-9]+', '_', 'g'))
          ) AS effective_scope_key,
          UPPER(REGEXP_REPLACE(COALESCE(d.latest_payload->>'parlimen', 'UNKNOWN'), '[^A-Za-z0-9]+', '_', 'g'))
            || ':' || UPPER(REGEXP_REPLACE(COALESCE(d.group_id, d.latest_payload->>'group_id', 'UNKNOWN'), '[^A-Za-z0-9]+', '_', 'g'))
            AS operational_scope_key,
          COALESCE(d.source, CASE WHEN d.alert_key LIKE 'blackout:selmos:%' THEN 'selmos' WHEN d.alert_key LIKE 'blackout:derived:%' THEN 'derived' ELSE 'native' END) AS effective_source,
          COALESCE(d.latest_payload->>'parlimen', 'Unknown parliament') AS parliament,
          COALESCE(d.group_id, d.latest_payload->>'group_id', 'Unknown group') AS blackout_group
        FROM device_alerts d
        WHERE d.type = 'blackout'
          AND (:parlimen = '' OR COALESCE(d.latest_payload->>'parlimen', '') ILIKE :parlimen)
          AND (:group_id = '' OR COALESCE(d.group_id, d.latest_payload->>'group_id', '') ILIKE :group_id)
          AND (:source = '' OR LOWER(COALESCE(d.source, CASE WHEN d.alert_key LIKE 'blackout:selmos:%' THEN 'selmos' WHEN d.alert_key LIKE 'blackout:derived:%' THEN 'derived' ELSE 'native' END)) = :source)
          AND (:search = '%%' OR COALESCE(d.latest_payload->>'parlimen', '') ILIKE :search OR COALESCE(d.group_id, d.latest_payload->>'group_id', '') ILIKE :search)
          AND (CAST(:date_from AS TIMESTAMPTZ) IS NULL OR d.first_seen_at >= :date_from)
          AND (CAST(:date_to AS TIMESTAMPTZ) IS NULL OR d.first_seen_at < CAST(:date_to AS TIMESTAMPTZ) + INTERVAL '1 day')
      ),
      grouped AS (
        SELECT
          operational_scope_key AS scope_key,
          STRING_AGG(DISTINCT effective_source, ', ' ORDER BY effective_source) AS source,
          MAX(parliament) AS parliament,
          MAX(blackout_group) AS blackout_group,
          BOOL_OR(status IN ('active', 'acknowledged') AND merged_into_id IS NULL
            AND last_seen_at >= NOW() - INTERVAL '1 hour' AND last_seen_at <= NOW()) AS is_active,
          MAX(first_seen_at) FILTER (WHERE status IN ('active', 'acknowledged')
            AND merged_into_id IS NULL AND last_seen_at >= NOW() - INTERVAL '1 hour'
            AND last_seen_at <= NOW()) AS current_started_at,
          MAX(last_seen_at) AS last_activity_at,
          MAX(resolved_at) AS last_resolved_at,
          COUNT(*) FILTER (WHERE merged_into_id IS NULL) AS total_episodes,
          COUNT(*) FILTER (WHERE merged_into_id IS NULL AND first_seen_at >= NOW() - INTERVAL '7 days') AS episodes_7d,
          COUNT(*) FILTER (WHERE merged_into_id IS NOT NULL) AS merged_duplicates,
          BOOL_AND(archived_at IS NOT NULL) AS is_archived,
          MAX(COALESCE((latest_payload->>'affected_count')::INTEGER, 0)) FILTER
            (WHERE status IN ('active', 'acknowledged')
              AND last_seen_at >= NOW() - INTERVAL '1 hour' AND last_seen_at <= NOW()) AS affected_count,
          MAX(COALESCE((latest_payload->>'denominator_count')::INTEGER, 0)) FILTER
            (WHERE status IN ('active', 'acknowledged')
              AND last_seen_at >= NOW() - INTERVAL '1 hour' AND last_seen_at <= NOW()) AS denominator_count
        FROM filtered
        GROUP BY operational_scope_key
      ),
      visible AS (
        SELECT *,
          CASE WHEN is_active THEN 'active' ELSE 'resolved' END AS current_status
        FROM grouped
        WHERE
          (:view = 'all')
          OR (:view = 'active' AND is_active AND NOT is_archived)
          OR (:view = 'recent' AND NOT is_active AND NOT is_archived AND last_resolved_at >= NOW() - INTERVAL '48 hours')
          OR (:view = 'recurring' AND NOT is_active AND NOT is_archived AND episodes_7d >= 2)
          OR (:view = 'archive' AND (is_archived OR (NOT is_active AND last_resolved_at < NOW() - INTERVAL '48 hours')))
      )
      SELECT *, COUNT(*) OVER()::INTEGER AS full_count
      FROM visible
      ORDER BY is_active DESC, last_activity_at DESC
      LIMIT :limit OFFSET :offset
    `,
      { replacements },
    );
    const items = result.map(({ full_count: _count, ...item }) => item);
    const total = Number(result[0]?.full_count || 0);
    return res.json({ success: true, items, total, page, limit, view });
  } catch (err) {
    return next(err);
  }
}

export async function listDeviceFaultHistory(req, res, next) {
  try {
    const page = clampInt(req.query.page, 1, 1, 1000000);
    const limit = clampInt(req.query.limit, 25, 1, 100);
    const offset = (page - 1) * limit;
    const status = String(req.query.status || 'all')
      .trim()
      .toLowerCase();
    const replacements = {
      limit,
      offset,
      search: `%${String(req.query.search || '').trim()}%`,
      parliament: String(req.query.parliament || '').trim(),
      status: ['active', 'resolved'].includes(status) ? status : 'all',
      date_from: queryDate(req.query.date_from),
      date_to: queryDate(req.query.date_to),
    };
    const historySql = `
      WITH filtered AS (
        SELECT e.*, (al.status = 'resolved') AS source_alert_resolved
        FROM device_fault_episodes e
        LEFT JOIN device_alerts al ON al.id = e.source_alert_id
        WHERE (:search = '%%'
          OR e.identity_key ILIKE :search
          OR COALESCE(e.lantern_id, '') ILIKE :search
          OR COALESCE(e.eui64, '') ILIKE :search
          OR COALESCE(e.node_id, '') ILIKE :search
          OR COALESCE(e.group_id, '') ILIKE :search)
          AND (CAST(:date_from AS TIMESTAMPTZ) IS NULL OR e.started_at >= :date_from)
          AND (CAST(:date_to AS TIMESTAMPTZ) IS NULL OR e.started_at < CAST(:date_to AS TIMESTAMPTZ) + INTERVAL '1 day')
      ), grouped AS (
        SELECT
          identity_key,
          MAX(lantern_id) AS lantern_id,
          MAX(eui64) AS eui64,
          MAX(node_id) AS node_id,
          MAX(group_id) AS group_id,
          COALESCE((ARRAY_REMOVE(ARRAY_AGG(parliament ORDER BY started_at DESC), NULL))[1], 'Unknown parliament') AS parliament,
          STRING_AGG(DISTINCT source, ', ' ORDER BY source) AS source,
          -- An episode only counts as an open fault while its source alert is
          -- also still open. A duplicate episode row can be left behind as
          -- 'active' when an alert re-fires, and that orphan otherwise pins the
          -- lantern to "Still faulty" forever even though its recovery timeline
          -- shows every real episode recovered.
          BOOL_OR(status = 'active' AND NOT COALESCE(source_alert_resolved, false)) AS is_faulty,
          COUNT(*)::INTEGER AS total_episodes,
          COUNT(*) FILTER (WHERE status = 'resolved' OR COALESCE(source_alert_resolved, false))::INTEGER AS recovered_episodes,
          MAX(started_at) AS last_fault_started_at,
          MAX(started_at) FILTER (WHERE status = 'active' AND NOT COALESCE(source_alert_resolved, false)) AS current_fault_started_at,
          MAX(recovered_at) AS last_recovered_at,
          COALESCE(SUM(COALESCE(recovery_seconds,
            CASE WHEN status = 'active' AND NOT COALESCE(source_alert_resolved, false)
              THEN EXTRACT(EPOCH FROM (NOW() - started_at))::INTEGER ELSE 0 END)), 0)::BIGINT AS total_fault_seconds,
          (ARRAY_AGG(fault_code ORDER BY started_at DESC))[1] AS latest_fault_code,
          (ARRAY_AGG(fault_label ORDER BY started_at DESC))[1] AS latest_fault_label,
          ARRAY_REMOVE(ARRAY_AGG(DISTINCT fault_label), NULL) AS fault_types
        FROM filtered
        GROUP BY identity_key
      ), visible AS (
        SELECT *, COUNT(*) OVER() AS full_count
        FROM grouped
        WHERE (
          (:status = 'all')
          OR (:status = 'active' AND is_faulty)
          OR (:status = 'resolved' AND NOT is_faulty)
        )
        -- Filter on each lantern's attributed parliament (its most recent
        -- non-null tag across all episodes), not on the raw per-episode row.
        -- A lantern's currently-open episode is written before parliament
        -- resolution completes, so filtering the raw row would drop every
        -- still-faulty lantern from every parliament view: the row list would
        -- go empty while the summary cards (grouped the same way) kept
        -- showing a non-zero "faulty now" count for that parliament.
        AND (:parliament = '' OR UPPER(TRIM(parliament)) = UPPER(:parliament) OR (UPPER(:parliament) = 'UNKNOWN' AND UPPER(TRIM(parliament)) = 'UNKNOWN PARLIAMENT'))
        ORDER BY is_faulty DESC, COALESCE(current_fault_started_at, last_recovered_at, last_fault_started_at) DESC
      )
      SELECT * FROM visible LIMIT :limit OFFSET :offset
    `;
    const summarySql = `
      WITH filtered AS (
        SELECT e.*, (al.status = 'resolved') AS source_alert_resolved
        FROM device_fault_episodes e
        LEFT JOIN device_alerts al ON al.id = e.source_alert_id
        WHERE (:search = '%%'
          OR e.identity_key ILIKE :search
          OR COALESCE(e.lantern_id, '') ILIKE :search
          OR COALESCE(e.eui64, '') ILIKE :search
          OR COALESCE(e.node_id, '') ILIKE :search
          OR COALESCE(e.group_id, '') ILIKE :search)
          AND (CAST(:date_from AS TIMESTAMPTZ) IS NULL OR e.started_at >= :date_from)
          AND (CAST(:date_to AS TIMESTAMPTZ) IS NULL OR e.started_at < CAST(:date_to AS TIMESTAMPTZ) + INTERVAL '1 day')
      ), assets AS (
        SELECT
          identity_key,
          COALESCE((ARRAY_REMOVE(ARRAY_AGG(parliament ORDER BY started_at DESC), NULL))[1], 'Unknown parliament') AS parliament,
          BOOL_OR(status = 'active' AND NOT COALESCE(source_alert_resolved, false)) AS is_faulty,
          COUNT(*)::INTEGER AS total_episodes,
          COUNT(*) FILTER (WHERE status = 'resolved' OR COALESCE(source_alert_resolved, false))::INTEGER AS recovered_episodes,
          COALESCE(SUM(COALESCE(recovery_seconds,
            CASE WHEN status = 'active' AND NOT COALESCE(source_alert_resolved, false)
              THEN EXTRACT(EPOCH FROM (NOW() - started_at))::INTEGER ELSE 0 END)), 0)::BIGINT AS total_fault_seconds,
          MAX(COALESCE(recovered_at, last_fault_at, started_at)) AS latest_activity_at
        FROM filtered
        GROUP BY identity_key
      ), visible AS (
        SELECT * FROM assets
        WHERE (:status = 'all')
          OR (:status = 'active' AND is_faulty)
          OR (:status = 'resolved' AND NOT is_faulty)
      )
      SELECT
        parliament,
        COUNT(*)::INTEGER AS lantern_count,
        COUNT(*) FILTER (WHERE is_faulty)::INTEGER AS faulty_lanterns,
        COUNT(*) FILTER (WHERE NOT is_faulty)::INTEGER AS recovered_lanterns,
        SUM(total_episodes)::INTEGER AS total_episodes,
        SUM(recovered_episodes)::INTEGER AS recovered_episodes,
        SUM(total_fault_seconds)::BIGINT AS total_fault_seconds,
        MAX(latest_activity_at) AS latest_activity_at
      FROM visible
      GROUP BY parliament
      ORDER BY faulty_lanterns DESC, lantern_count DESC, parliament ASC
    `;
    const [[rows], [parliamentSummary]] = await Promise.all([
      sequelize.query(historySql, { replacements }),
      sequelize.query(summarySql, { replacements }),
    ]);
    const items = rows.map(({ full_count: _fullCount, ...row }) => row);
    return res.json({
      items,
      total: Number(rows[0]?.full_count || 0),
      parliament_summary: parliamentSummary,
      page,
      limit,
    });
  } catch (err) {
    return next(err);
  }
}

export async function listDeviceFaultEpisodes(req, res, next) {
  try {
    const page = clampInt(req.query.page, 1, 1, 1000000);
    const limit = clampInt(req.query.limit, 25, 1, 100);
    const offset = (page - 1) * limit;
    const identityKey = String(req.params.identityKey || '')
      .trim()
      .toUpperCase();
    if (!identityKey) return res.status(400).json({ error: 'identityKey is required' });
    const { count, rows } = await DeviceFaultEpisode.findAndCountAll({
      where: { identity_key: identityKey },
      order: [['started_at', 'DESC']],
      limit,
      offset,
    });

    // An episode row can be left behind as 'active' when its alert re-fires,
    // so the stored status alone would show "Still faulty" in the recovery
    // timeline for an episode whose alert has already been resolved. Present
    // the same orphan-aware view the list and summary use, and carry the alert
    // resolution timestamp so the row can show when it actually recovered.
    const items = rows.map((row) => row.get({ plain: true }));
    const openAlertIds = [
      ...new Set(
        items
          .filter((item) => item.status === 'active' && item.source_alert_id)
          .map((item) => item.source_alert_id),
      ),
    ];
    if (openAlertIds.length) {
      const alerts = await DeviceAlert.findAll({
        where: { id: { [Op.in]: openAlertIds } },
        attributes: ['id', 'status', 'resolved_at'],
      });
      const resolvedAlerts = new Map(
        alerts
          .filter((alert) => alert.status === 'resolved')
          .map((alert) => [alert.id, alert.resolved_at]),
      );
      items.forEach((item) => {
        if (item.status !== 'active' || !resolvedAlerts.has(item.source_alert_id)) return;
        const recoveredAt = resolvedAlerts.get(item.source_alert_id) || item.last_fault_at;
        item.status = 'resolved';
        item.recovered_at = item.recovered_at || recoveredAt;
        item.recovery_method = item.recovery_method || 'source_alert_resolved';
        if (item.recovery_seconds === null || item.recovery_seconds === undefined) {
          const started = new Date(item.started_at).getTime();
          const ended = new Date(recoveredAt).getTime();
          item.recovery_seconds =
            Number.isFinite(started) && Number.isFinite(ended)
              ? Math.max(0, Math.round((ended - started) / 1000))
              : null;
        }
      });
    }

    return res.json({ items, total: count, page, limit });
  } catch (err) {
    return next(err);
  }
}

export async function listBlackoutIncidentEpisodes(req, res, next) {
  try {
    const page = clampInt(req.query.page, 1, 1, 1000000);
    const limit = clampInt(req.query.limit, 25, 1, 100);
    const operationalScope = String(req.params.scopeKey || '');
    const { rows, count } = await DeviceAlert.findAndCountAll({
      where: { type: 'blackout', scope_key: { [Op.like]: `%:${operationalScope}` } },
      order: [
        ['first_seen_at', 'DESC'],
        ['id', 'DESC'],
      ],
      limit,
      offset: (page - 1) * limit,
    });
    return res.json({
      success: true,
      items: rows.map((row) => ({
        ...deviceAlertToNotification(row),
        scope_key: row.scope_key,
        source: row.source,
        archived_at: row.archived_at,
        archived_reason: row.archived_reason,
        merged_into_id: row.merged_into_id,
      })),
      total: count,
      page,
      limit,
    });
  } catch (err) {
    return next(err);
  }
}

export async function listDeviceAlerts(req, res, next) {
  try {
    const limit = clampInt(req.query.limit, 100, 1, 500);
    const page = clampInt(req.query.page, 1, 1, 1000000);
    const offset =
      req.query.offset !== undefined
        ? clampInt(req.query.offset, 0, 0, 1000000)
        : (page - 1) * limit;
    const where = buildWhere(req.query);
    // An alert merged into another (a lantern's No power inside a blackout
    // group, or a duplicate) is listed through the one it was merged into.
    where.merged_into_id = null;

    if (!req.query.status) {
      where.status = { [Op.in]: ['active', 'acknowledged'] };
      applyLiveBlackoutFreshness(where);
    }

    const { rows, count } = await DeviceAlert.findAndCountAll({
      where,
      order: alertOrder(),
      limit,
      offset,
    });

    res.json({
      success: true,
      items: rows.map(deviceAlertToNotification),
      total: count,
    });
  } catch (err) {
    next(err);
  }
}

export async function listActiveDeviceAlerts(req, res, next) {
  try {
    const limit = clampInt(req.query.limit, 100, 1, 500);
    const page = clampInt(req.query.page, 1, 1, 1000000);
    const offset =
      req.query.offset !== undefined
        ? clampInt(req.query.offset, 0, 0, 1000000)
        : (page - 1) * limit;

    const where = applyLiveBlackoutFreshness({
      ...buildWhere(req.query),
      status: { [Op.in]: ['active', 'acknowledged'] },
      // Listed through the alert it was merged into (see listDeviceAlerts).
      merged_into_id: null,
    });
    const { rows, count } = await DeviceAlert.findAndCountAll({
      where,
      order: alertOrder(),
      limit,
      offset,
    });

    res.json({
      success: true,
      items: rows.map(deviceAlertToNotification),
      total: count,
    });
  } catch (err) {
    next(err);
  }
}

export async function getDeviceAlert(req, res, next) {
  try {
    const row = await DeviceAlert.findByPk(req.params.id);
    if (!row) return res.status(404).json({ error: 'Alert not found' });
    return res.json(deviceAlertToNotification(row));
  } catch (err) {
    return next(err);
  }
}

export async function acknowledgeDeviceAlert(req, res, next) {
  try {
    const alert = await acknowledgeAlertById(req.params.id, 'operator');
    if (!alert) return res.status(404).json({ error: 'Alert not found' });
    console.log(
      `DEVICE_ALERT|action=ack|id=${alert.id}|key=${alert.alert_key || '-'}|` +
        `eui64=${alert.eui64 || '-'}|event_code=${alert.event_code || 'general'}|status=${alert.status || '-'}`,
    );
    return res.json(alert);
  } catch (err) {
    return next(err);
  }
}

export async function resolveDeviceAlert(req, res, next) {
  try {
    const alert = await resolveAlertById(req.params.id, 'operator');
    if (!alert) return res.status(404).json({ error: 'Alert not found' });
    console.log(
      `DEVICE_ALERT|action=resolve|id=${alert.id}|key=${alert.alert_key || '-'}|` +
        `eui64=${alert.eui64 || '-'}|event_code=${alert.event_code || 'general'}|status=${alert.status || '-'}`,
    );
    return res.json(alert);
  } catch (err) {
    return next(err);
  }
}

export async function createIssueFromDeviceAlert(req, res, next) {
  try {
    const alert = await DeviceAlert.findByPk(req.params.id);
    if (!alert) return res.status(404).json({ error: 'Alert not found' });

    const alertKey = alert.alert_key || `device_alert:${alert.id}`;
    const result = await findOrCreateIssueForAlert(alert);
    const ticket = result.ticket;

    console.log(
      `DEVICE_ALERT|action=create_issue|id=${alert.id}|key=${alertKey}|ticket_id=${ticket.id}|` +
        `eui64=${alert.eui64 || '-'}|event_code=${alert.event_code || 'general'}`,
    );

    return res.status(result.created ? 201 : 200).json(result);
  } catch (err) {
    return next(err);
  }
}
