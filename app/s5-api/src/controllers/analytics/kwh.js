/*
 * Energy (kWh) queries shared by the night review and the dashboard.
 *
 * Moved verbatim out of analyticsController.js (split 30 Oct 2026). That file
 * still exports every name it did, so its importers are unchanged.
 */
import sequelize from '../../config/db.js';
import { QueryTypes } from 'sequelize';
import {
  clampInt,
  HIGH_USAGE_KWH_THRESHOLD,
  normalizedParlimenSql,
  normalizeParlimenFilter,
  normalizeTargetClass,
  normalizeText,
  parseDateEnd,
  parseDateStart,
  toNumber,
} from './shared.js';

function makeKwhQueryParts(query = {}, { paged = false, from: fromOverride, to: toOverride } = {}) {
  const targetClass = normalizeTargetClass(query.node_class);
  const replacements = {
    from: fromOverride !== undefined ? fromOverride : parseDateStart(query.from),
    to: toOverride !== undefined ? toOverride : parseDateEnd(query.to),
  };
  const filters = ['k.ts IS NOT NULL'];

  if (paged) {
    const limit = clampInt(query.limit, 50, 1, 200);
    const page = clampInt(query.page, 1, 1, 100000);
    replacements.limit = limit;
    replacements.offset = (page - 1) * limit;
  }

  const validGroupSql = (expr) => `
    CASE
      WHEN ${expr} IS NOT NULL
       AND btrim(${expr}) <> ''
       AND upper(btrim(${expr})) NOT IN ('0', '-', 'N/A', 'NULL')
      THEN btrim(${expr})
    END
  `;

  const resolvedGroupSql = `coalesce(
    ${validGroupSql('d.group_id')},
    ${validGroupSql('k.group_id')},
    ${validGroupSql('o_self.group_id')},
    ${validGroupSql('o_parent.group_id')}
  )`;

  const resolvedParlimenSql =
    "coalesce(nullif(btrim(d.parlimen), ''), o_parent.parlimen, o_self.parlimen, '')";
  const resolvedNodeClassSql = `CASE
    WHEN lower(coalesce(k.node_class, '')) IN ('node-otbr', 'otbr') THEN 'node-otbr'
    WHEN lower(coalesce(k.node_class, '')) IN ('node-ftd', 'ftd') THEN 'node-ftd'
    WHEN o_self.otbr_type = 'NODE_OTBR' THEN 'node-otbr'
    ELSE 'node-ftd'
  END`;

  const parlimen = normalizeParlimenFilter(query.parlimen);
  if (parlimen) {
    filters.push(`${normalizedParlimenSql(resolvedParlimenSql)} = :parlimen`);
    replacements.parlimen = parlimen;
  }

  if (query.group_id) {
    filters.push(`coalesce(${resolvedGroupSql}, '') = :group_id`);
    replacements.group_id = String(query.group_id).trim();
  }

  if (query.otbr_id) {
    filters.push("coalesce(k.otbr_id, d.otbr_id, o_self.otbr_id, '') = :otbr_id");
    replacements.otbr_id = String(query.otbr_id).trim();
  }

  if (targetClass !== 'all') {
    filters.push(`${resolvedNodeClassSql} = :node_class`);
    replacements.node_class = targetClass;
  }

  if (query.q) {
    filters.push(`(
      upper(coalesce(k.lantern_id, d.lantern_id, o_self.lantern_id, '')) LIKE :q OR
      upper(coalesce(k.eui64, k.node_id, d.eui64, d.node_id, o_self.eui64, o_self.otbr_id, '')) LIKE :q OR
      upper(coalesce(k.otbr_id, d.otbr_id, o_self.otbr_id, '')) LIKE :q
    )`);
    replacements.q = `%${String(query.q).trim().toUpperCase()}%`;
  }

  const baseCte = `
    WITH all_readings AS (
      SELECT
        k.*,
        coalesce(
          nullif(btrim(coalesce(k.lantern_id, d.lantern_id, o_self.lantern_id)), ''),
          nullif(btrim(coalesce(k.eui64, d.eui64, o_self.eui64)), ''),
          nullif(btrim(coalesce(k.node_id, d.node_id, o_self.otbr_id)), ''),
          nullif(btrim(coalesce(k.otbr_id, d.otbr_id, o_self.otbr_id)), '')
        ) AS identity_key,
        coalesce(k.lantern_id, d.lantern_id, o_self.lantern_id) AS resolved_lantern_id,
        coalesce(k.eui64, d.eui64, o_self.eui64) AS resolved_eui64,
        coalesce(k.node_id, d.node_id, o_self.otbr_id) AS resolved_node_id,
        coalesce(k.otbr_id, d.otbr_id, o_self.otbr_id) AS resolved_otbr_id,
        ${resolvedGroupSql} AS resolved_group_id,
        ${resolvedParlimenSql} AS resolved_parlimen,
        ${resolvedNodeClassSql} AS resolved_node_class
      FROM kwh_reports k
      LEFT JOIN devices d
        ON (
          upper(d.eui64) = upper(coalesce(k.eui64, k.node_id, ''))
          OR upper(d.node_id) = upper(coalesce(k.node_id, k.eui64, ''))
        )
      LEFT JOIN otbrs o_parent
        ON o_parent.otbr_id = coalesce(k.otbr_id, d.otbr_id)
      LEFT JOIN otbrs o_self
        ON (
          upper(o_self.eui64) = upper(coalesce(k.eui64, k.node_id, ''))
          OR upper(o_self.otbr_id) = upper(coalesce(k.eui64, k.node_id, ''))
        )
      WHERE ${filters.join(' AND ')}
    ),
    readings_in_range AS (
      SELECT *
      FROM all_readings
      WHERE (:from IS NULL OR ts >= :from)
        AND (:to IS NULL OR ts <= :to)
    ),
    grouped_raw AS (
      SELECT
        r.identity_key,
        (array_agg(r.resolved_lantern_id ORDER BY r.ts DESC))[1] AS lantern_id,
        (array_agg(r.resolved_eui64 ORDER BY r.ts DESC))[1] AS eui64,
        (array_agg(r.resolved_node_id ORDER BY r.ts DESC))[1] AS node_id,
        (array_agg(r.resolved_otbr_id ORDER BY r.ts DESC))[1] AS otbr_id,
        (array_agg(r.resolved_parlimen ORDER BY r.ts DESC))[1] AS parlimen,
        (array_agg(r.resolved_group_id ORDER BY r.ts DESC))[1] AS group_id,
        (array_agg(r.resolved_node_class ORDER BY r.ts DESC))[1] AS node_class,
        (array_agg(r.kwh_total ORDER BY r.ts DESC))[1] AS total_kwh,
        (array_agg(r.kwh_total ORDER BY r.ts DESC))[1] AS latest_range_kwh,
        (array_agg(r.kwh_total ORDER BY r.ts ASC))[1] AS first_range_kwh,
        (
          SELECT ar.kwh_total
          FROM all_readings ar
          WHERE ar.identity_key = r.identity_key
            AND :from IS NOT NULL
            AND ar.ts < :from
          ORDER BY ar.ts DESC
          LIMIT 1
        ) AS baseline_kwh,
        max(r.ts) AS latest_update_at,
        max(r.ts) FILTER (WHERE lower(coalesce(r.snapshot_type, '')) = 'morning') AS morning_update_at,
        max(r.ts) FILTER (WHERE lower(coalesce(r.snapshot_type, '')) = 'evening') AS evening_update_at,
        max(r.ts) FILTER (WHERE lower(coalesce(r.snapshot_type, '')) = 'boot') AS boot_update_at,
        (array_agg(r.kwh_total ORDER BY r.ts DESC) FILTER (WHERE lower(coalesce(r.snapshot_type, '')) = 'morning'))[1] AS morning_kwh,
        (array_agg(r.kwh_total ORDER BY r.ts DESC) FILTER (WHERE lower(coalesce(r.snapshot_type, '')) = 'evening'))[1] AS evening_kwh,
        (array_agg(r.kwh_total ORDER BY r.ts DESC) FILTER (WHERE lower(coalesce(r.snapshot_type, '')) = 'boot'))[1] AS boot_kwh,
        bool_or(r.measurement_valid IS TRUE) AS measurement_valid,
        bool_or(r.measurement_fresh IS TRUE) AS measurement_fresh
      FROM readings_in_range r
      WHERE r.identity_key IS NOT NULL
      GROUP BY r.identity_key
    ),
    grouped AS (
      SELECT
        g.*,
        greatest(
          coalesce(g.latest_range_kwh, 0) - coalesce(g.baseline_kwh, g.first_range_kwh, g.latest_range_kwh, 0),
          0
        )::float AS period_kwh,
        CASE
          WHEN g.morning_kwh IS NOT NULL AND night_evening.evening_kwh IS NOT NULL
          THEN greatest(coalesce(g.morning_kwh, 0) - coalesce(night_evening.evening_kwh, 0), 0)
          WHEN g.morning_kwh IS NOT NULL AND g.evening_kwh IS NOT NULL
          THEN greatest(coalesce(g.morning_kwh, 0) - coalesce(g.evening_kwh, 0), 0)
          ELSE 0
        END::float AS night_kwh,
        night_evening.evening_ts AS night_evening_update_at,
        (coalesce(g.latest_range_kwh, 0) <= coalesce(g.baseline_kwh, g.first_range_kwh, g.latest_range_kwh, 0)) AS zero_usage,
        (
          greatest(
            coalesce(g.latest_range_kwh, 0) - coalesce(g.baseline_kwh, g.first_range_kwh, g.latest_range_kwh, 0),
            0
          ) > ${HIGH_USAGE_KWH_THRESHOLD}
        ) AS abnormal_usage
      FROM grouped_raw g
      LEFT JOIN LATERAL (
        SELECT ar.kwh_total AS evening_kwh, ar.ts AS evening_ts
        FROM all_readings ar
        WHERE ar.identity_key = g.identity_key
          AND lower(coalesce(ar.snapshot_type, '')) = 'evening'
          AND g.morning_update_at IS NOT NULL
          AND ar.ts < g.morning_update_at
        ORDER BY ar.ts DESC
        LIMIT 1
      ) night_evening ON true
    )
  `;

  return { baseCte, replacements };
}

async function getKwhByParlimen(query = {}, from = null, to = null) {
  const { baseCte, replacements } = makeKwhQueryParts(query, { from, to });
  const rows = await sequelize.query(
    `${baseCte}
    SELECT
      coalesce(parlimen, '') AS parlimen,
      coalesce(sum(period_kwh), 0)::float AS kwh,
      coalesce(sum(period_kwh), 0)::float AS period_kwh,
      coalesce(sum(night_kwh), 0)::float AS night_kwh,
      count(*) FILTER (WHERE morning_update_at IS NULL)::int AS missing_morning,
      count(*) FILTER (WHERE evening_update_at IS NULL)::int AS missing_evening,
      count(*) FILTER (WHERE boot_update_at IS NULL)::int AS missing_boot,
      count(*) FILTER (WHERE zero_usage IS TRUE)::int AS zero_usage_count,
      count(*) FILTER (WHERE abnormal_usage IS TRUE)::int AS abnormal_usage_count,
      (
        count(*) FILTER (WHERE morning_update_at IS NULL) +
        count(*) FILTER (WHERE evening_update_at IS NULL) +
        count(*) FILTER (WHERE boot_update_at IS NULL)
      )::int AS missing_reports
    FROM grouped
    GROUP BY coalesce(parlimen, '')
  `,
    { replacements, type: QueryTypes.SELECT },
  );

  return rows;
}

async function getKwhGlobalSummary(query = {}, from = null, to = null) {
  const { baseCte, replacements } = makeKwhQueryParts(query, { from, to });

  const summaryRows = await sequelize.query(
    `${baseCte}
    SELECT
      coalesce(sum(total_kwh), 0)::float AS total_energy,
      coalesce(sum(period_kwh), 0)::float AS period_energy,
      coalesce(sum(night_kwh), 0)::float AS night_energy,
      count(*)::int AS reporting_nodes,
      count(*) FILTER (WHERE morning_update_at IS NULL OR evening_update_at IS NULL OR boot_update_at IS NULL)::int AS incomplete_reports,
      count(*) FILTER (WHERE zero_usage IS TRUE)::int AS zero_usage_count,
      count(*) FILTER (WHERE abnormal_usage IS TRUE)::int AS abnormal_usage_count
    FROM grouped
  `,
    { replacements, type: QueryTypes.SELECT },
  );

  const topRows = await sequelize.query(
    `${baseCte}
    SELECT
      lantern_id,
      eui64,
      node_id,
      otbr_id,
      parlimen,
      group_id,
      node_class,
      total_kwh,
      period_kwh,
      night_kwh,
      latest_update_at
    FROM grouped
    ORDER BY period_kwh DESC NULLS LAST, latest_update_at DESC NULLS LAST
    LIMIT 1
  `,
    { replacements, type: QueryTypes.SELECT },
  );

  const summary = summaryRows[0] || {};
  return {
    total_energy: toNumber(summary.total_energy),
    period_energy: toNumber(summary.period_energy),
    night_energy: toNumber(summary.night_energy),
    reporting_nodes: toNumber(summary.reporting_nodes),
    incomplete_reports: toNumber(summary.incomplete_reports),
    zero_usage_count: toNumber(summary.zero_usage_count),
    abnormal_usage_count: toNumber(summary.abnormal_usage_count),
    highest_usage: topRows[0] || null,
  };
}

function identityKeysForRow(row = {}) {
  return [row.lantern_id, row.identity_key, row.eui64, row.node_id, row.otbr_id]
    .map((value) => normalizeText(value))
    .filter(Boolean);
}

function mapKwhRowsByIdentity(rows = []) {
  const map = new Map();
  for (const row of rows) {
    identityKeysForRow(row).forEach((key) => map.set(key, row));
  }
  return map;
}

function hasRequiredNightKwhReports(row = {}) {
  if (!row || !Object.keys(row).length) return false;
  return !!row.morning_update_at && !!(row.night_evening_update_at || row.evening_update_at);
}

// Used by the other analytics modules.
export {
  getKwhByParlimen,
  getKwhGlobalSummary,
  hasRequiredNightKwhReports,
  identityKeysForRow,
  makeKwhQueryParts,
  mapKwhRowsByIdentity,
};
