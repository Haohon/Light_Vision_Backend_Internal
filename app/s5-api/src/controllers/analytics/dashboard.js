/*
 * The dashboard summary, lantern operations, the energy trend, the power
 * projection and kWh history.
 *
 * Moved verbatim out of analyticsController.js (split 30 Oct 2026). That file
 * still exports every name it did, so its importers are unchanged.
 */
import sequelize from '../../config/db.js';
import { QueryTypes } from 'sequelize';
import {
  accumulatorWindow,
  ANALYTICS_NODES_CTE,
  clampInt,
  dashboardDateRange,
  EXPECTED_ON_END_HOUR,
  EXPECTED_ON_START_HOUR,
  findProfile,
  HIGH_POWER_RATIO,
  hoursBetween,
  isActualLanternOn,
  isExpectedLanternOn,
  isLanternOperationWindow,
  issueDetailFor,
  LANTERN_RATED_POWER_WATTS,
  LOW_POWER_RATIO,
  makeAnalyticsNodeFilter,
  makeLanternOperationNodeFilter,
  MY_TIMEZONE,
  normalizedParlimenSql,
  normalizeParlimenFilter,
  normalizeTargetClass,
  normalizeText,
  parseDateTime,
  profileArray,
  profileAverageDim,
  profileExpectedForNow,
  profileSegments,
  ratedPowerWatts,
  toBoolean,
  toNumber,
} from './shared.js';
import { normalizeSummaryRows } from './visualizationRows.js';
import {
  getKwhByParlimen,
  getKwhGlobalSummary,
  makeKwhQueryParts,
  mapKwhRowsByIdentity,
} from './kwh.js';

async function getEnergyTrend(req, from, to, range) {
  const query = req.query || {};
  const replacements = {
    from,
    to,
  };
  const filters = ['k.ts IS NOT NULL'];
  const targetClass = normalizeTargetClass(query.node_class);
  const bucketExpr =
    range === 'today'
      ? `date_trunc('hour', ts AT TIME ZONE '${MY_TIMEZONE}')`
      : `date_trunc('day', ts AT TIME ZONE '${MY_TIMEZONE}')`;
  const bucketLabel =
    range === 'today' ? "to_char(bucket, 'HH24:00')" : "to_char(bucket, 'YYYY-MM-DD')";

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

  return sequelize.query(
    `
    WITH all_readings AS (
      SELECT
        k.*,
        coalesce(
          nullif(btrim(coalesce(k.lantern_id, d.lantern_id, o_self.lantern_id)), ''),
          nullif(btrim(coalesce(k.eui64, d.eui64, o_self.eui64)), ''),
          nullif(btrim(coalesce(k.node_id, d.node_id, o_self.otbr_id)), ''),
          nullif(btrim(coalesce(k.otbr_id, d.otbr_id, o_self.otbr_id)), '')
        ) AS identity_key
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
      SELECT
        ${bucketExpr} AS bucket,
        *
      FROM all_readings
      WHERE (:from IS NULL OR ts >= :from)
        AND (:to IS NULL OR ts <= :to)
    ),
    bucketed_raw AS (
      SELECT
        r.bucket,
        r.identity_key,
        (array_agg(r.kwh_total ORDER BY r.ts DESC))[1] AS latest_bucket_kwh,
        (array_agg(r.kwh_total ORDER BY r.ts ASC))[1] AS first_bucket_kwh,
        min(r.ts) AS bucket_first_ts,
        max(r.ts) AS bucket_last_ts
      FROM readings_in_range r
      WHERE r.identity_key IS NOT NULL
      GROUP BY r.bucket, r.identity_key
    ),
    bucketed AS (
      SELECT
        b.*,
        previous.kwh_total AS previous_kwh,
        greatest(
          coalesce(b.latest_bucket_kwh, 0) - coalesce(previous.kwh_total, b.first_bucket_kwh, b.latest_bucket_kwh, 0),
          0
        )::float AS kwh
      FROM bucketed_raw b
      LEFT JOIN LATERAL (
        SELECT ar.kwh_total
        FROM all_readings ar
        WHERE ar.identity_key = b.identity_key
          AND ar.ts < b.bucket_first_ts
        ORDER BY ar.ts DESC
        LIMIT 1
      ) previous ON true
    )
    SELECT ${bucketLabel} AS label, coalesce(sum(kwh), 0)::float AS kwh
    FROM bucketed
    GROUP BY bucket
    ORDER BY bucket ASC
  `,
    { replacements, type: QueryTypes.SELECT },
  );
}

export async function dashboardSummary(req, res, next) {
  try {
    const { from, to, range } = dashboardDateRange(req.query);
    const { whereSql, replacements: nodeReplacements } = makeAnalyticsNodeFilter(req.query);

    const [nodeRows, kwhRows, kwhSummary, trendRows] = await Promise.all([
      sequelize.query(
        `${ANALYTICS_NODES_CTE}
        SELECT *
        FROM classified
        ${whereSql}
      `,
        { replacements: nodeReplacements, type: QueryTypes.SELECT },
      ),
      getKwhByParlimen(req.query, from, to),
      getKwhGlobalSummary(req.query, from, to),
      getEnergyTrend(req, from, to, range),
    ]);

    const kwhByParlimen = new Map(
      kwhRows.map((row) => [
        normalizeParlimenFilter(row.parlimen),
        {
          kwh: toNumber(row.kwh),
          period_kwh: toNumber(row.period_kwh ?? row.kwh),
          night_kwh: toNumber(row.night_kwh),
          missing_reports: toNumber(row.missing_reports),
          zero_usage_count: toNumber(row.zero_usage_count),
          abnormal_usage_count: toNumber(row.abnormal_usage_count),
        },
      ]),
    );

    const totals = {
      total_lanterns: nodeRows.length,
      lantern_on: 0,
      lantern_off: 0,
      faulty: 0,
      power_cut_events: 0,
      lantern_late_on: 0,
      lantern_blackout: 0,
      today_kwh: 0,
      period_kwh: 0,
      night_kwh: 0,
      missing_reports: 0,
      zero_usage_count: 0,
      abnormal_usage_count: 0,
    };

    const parliamentMap = new Map();

    const referenceDate = new Date();
    const enrichedNodeRows = [];

    for (const row of nodeRows) {
      const hasData = row.has_lantern_data === true;
      const powerCut = toBoolean(row.is_powercut) === true;
      const faulty = toBoolean(row.is_faulty) === true;
      const operationWindow = isLanternOperationWindow(referenceDate);
      const expectedOn = hasData && isExpectedLanternOn(row, referenceDate);
      const actualOn = hasData && isActualLanternOn(row);
      const lateOn = hasData && expectedOn && !actualOn && !powerCut && !faulty;
      const blackout = hasData && operationWindow && expectedOn && !actualOn && powerCut;
      const on = hasData && !faulty && !powerCut && actualOn;
      const off = hasData && !faulty && !powerCut && !actualOn && !lateOn;
      const parliament = String(row.parlimen || 'Unknown').trim() || 'Unknown';
      let issueStatus = null;

      if (faulty) issueStatus = 'faulty';
      else if (blackout) issueStatus = 'blackout';
      else if (lateOn) issueStatus = 'late_on';
      else if (powerCut) issueStatus = 'power_cut';

      const enrichedRow = {
        ...row,
        expected_lantern_on: expectedOn,
        actual_lantern_on: actualOn,
        lantern_late_on: lateOn,
        lantern_blackout: blackout,
        issue_status: issueStatus,
      };
      enrichedNodeRows.push(enrichedRow);

      totals.power_cut_events += powerCut ? 1 : 0;
      totals.faulty += faulty ? 1 : 0;
      totals.lantern_late_on += lateOn ? 1 : 0;
      totals.lantern_blackout += blackout ? 1 : 0;
      totals.lantern_on += on ? 1 : 0;
      totals.lantern_off += off ? 1 : 0;

      if (!parliamentMap.has(parliament)) {
        parliamentMap.set(parliament, {
          parlimen: parliament,
          total: 0,
          lantern_on: 0,
          lantern_off: 0,
          faulty: 0,
          power_cut_events: 0,
          lantern_late_on: 0,
          lantern_blackout: 0,
          kwh: 0,
          period_kwh: 0,
          night_kwh: 0,
          missing_reports: 0,
          zero_usage_count: 0,
          abnormal_usage_count: 0,
        });
      }

      const bucket = parliamentMap.get(parliament);
      bucket.total += 1;
      bucket.lantern_on += on ? 1 : 0;
      bucket.lantern_off += off ? 1 : 0;
      bucket.faulty += faulty ? 1 : 0;
      bucket.power_cut_events += powerCut ? 1 : 0;
      bucket.lantern_late_on += lateOn ? 1 : 0;
      bucket.lantern_blackout += blackout ? 1 : 0;
    }

    for (const [parliament, row] of parliamentMap.entries()) {
      const kwhStats = kwhByParlimen.get(normalizeParlimenFilter(parliament)) || {
        kwh: 0,
        period_kwh: 0,
        night_kwh: 0,
        missing_reports: 0,
        zero_usage_count: 0,
        abnormal_usage_count: 0,
      };
      row.kwh = kwhStats.kwh;
      row.period_kwh = kwhStats.period_kwh ?? kwhStats.kwh;
      row.night_kwh = kwhStats.night_kwh;
      row.missing_reports = kwhStats.missing_reports;
      row.zero_usage_count = kwhStats.zero_usage_count;
      row.abnormal_usage_count = kwhStats.abnormal_usage_count;
      totals.period_kwh += row.period_kwh;
      totals.night_kwh += row.night_kwh;
      totals.missing_reports += row.missing_reports;
      totals.zero_usage_count += row.zero_usage_count;
      totals.abnormal_usage_count += row.abnormal_usage_count;
    }

    totals.today_kwh = totals.period_kwh;
    // Keep dashboard-level energy KPIs aligned with the kWh grouped summary.
    // Parliament totals above are retained for area table breakdown.
    totals.period_kwh = kwhSummary.period_energy;
    totals.today_kwh = kwhSummary.period_energy;
    totals.night_kwh = kwhSummary.night_energy;
    totals.missing_reports = kwhSummary.incomplete_reports;
    totals.zero_usage_count = kwhSummary.zero_usage_count;
    totals.abnormal_usage_count = kwhSummary.abnormal_usage_count;

    const faultList = enrichedNodeRows
      .filter((row) => row.issue_status)
      .slice(0, 30)
      .map((row) => ({
        lantern_id: row.lantern_id || row.node_id || row.eui64 || '-',
        eui64: row.eui64 || '',
        parlimen: row.parlimen || '',
        group_id: row.group_id || '',
        otbr_id: row.otbr_id || '',
        node_class: row.node_class || '',
        status: row.issue_status,
        detail: issueDetailFor(row),
        vrms: row.vrms,
        irms: row.irms,
        pwr: row.pwr,
        pf: row.pf,
        brightness: row.brightness,
        latest_update_at: row.ts_ms ? new Date(Number(row.ts_ms)).toISOString() : row.reported_time,
      }));

    const parliamentStats = normalizeSummaryRows([...parliamentMap.values()]).sort((a, b) =>
      a.parlimen.localeCompare(b.parlimen),
    );

    res.json({
      kpis: totals,
      energy_trend: trendRows.map((row) => ({
        label: row.label,
        kwh: toNumber(row.kwh),
      })),
      fault_list: faultList,
      energy_by_parlimen: parliamentStats.map((row) => ({
        zone: row.parlimen,
        parlimen: row.parlimen,
        kwh: row.kwh,
        period_kwh: row.period_kwh,
        night_kwh: row.night_kwh,
        total: row.total,
        faulty: row.faulty,
        power_cut_events: row.power_cut_events,
        lantern_late_on: row.lantern_late_on,
        lantern_blackout: row.lantern_blackout,
        missing_reports: row.missing_reports,
        zero_usage_count: row.zero_usage_count,
        abnormal_usage_count: row.abnormal_usage_count,
      })),
      power_summary: {
        highest_usage: kwhSummary.highest_usage,
        total_energy: kwhSummary.total_energy,
        period_energy: kwhSummary.period_energy,
        night_energy: kwhSummary.night_energy,
        reporting_nodes: kwhSummary.reporting_nodes,
        incomplete_reports: kwhSummary.incomplete_reports,
        zero_usage_count: kwhSummary.zero_usage_count,
        abnormal_usage_count: kwhSummary.abnormal_usage_count,
      },
      parliament_stats: parliamentStats,
    });
  } catch (e) {
    next(e);
  }
}

function addOperationBreakdown(map, key, patch) {
  const name = String(key || 'Unknown').trim() || 'Unknown';
  if (!map.has(name)) {
    map.set(name, {
      name,
      total_lanterns: 0,
      lantern_on: 0,
      lantern_off: 0,
      faulty: 0,
      low_power: 0,
      high_power: 0,
      expected_on_but_off: 0,
      power_cut: 0,
      consumed_kwh: 0,
      consumption_accumulator_kwh: 0,
      expected_kwh: 0,
      saved_kwh: 0,
      saving_pct: 0,
    });
  }

  const row = map.get(name);
  Object.entries(patch).forEach(([field, value]) => {
    row[field] = toNumber(row[field]) + toNumber(value);
  });
}

function finalizeOperationBreakdown(rows = []) {
  return rows.map((row) => {
    const expected = toNumber(row.expected_kwh);
    const saved = toNumber(row.saved_kwh);
    return {
      ...row,
      saving_pct: expected > 0 ? Number(((saved / expected) * 100).toFixed(1)) : 0,
      consumed_kwh: Number(toNumber(row.consumed_kwh).toFixed(3)),
      consumption_accumulator_kwh: Number(toNumber(row.consumption_accumulator_kwh).toFixed(3)),
      avg_consumption_accumulator_kwh:
        toNumber(row.total_lanterns) > 0
          ? Number(
              (toNumber(row.consumption_accumulator_kwh) / toNumber(row.total_lanterns)).toFixed(3),
            )
          : 0,
      expected_kwh: Number(expected.toFixed(3)),
      saved_kwh: Number(saved.toFixed(3)),
    };
  });
}

export async function lanternOperations(req, res, next) {
  try {
    const { from, to, range } = dashboardDateRange(req.query);
    const accumulator = accumulatorWindow(req.query || {});
    const { whereSql, replacements: nodeReplacements } = makeLanternOperationNodeFilter(req.query);
    const page = clampInt(req.query.page, 1, 1, 100000);
    const limit = clampInt(req.query.limit, 50, 1, 500);

    const [nodeRows, kwhRows, accumulatorRows] = await Promise.all([
      sequelize.query(
        `${ANALYTICS_NODES_CTE}
        SELECT
          c.*,
          lp_node.profiles AS node_profiles,
          lp_node.active_profile AS node_active_profile,
          lp_group.profiles AS group_profiles,
          lp_group.active_profile AS group_active_profile
        FROM classified c
        LEFT JOIN lantern_profiles lp_node
          ON (
            upper(lp_node.lantern_id) = upper(coalesce(c.lantern_id, ''))
            OR upper(lp_node.eui64) = upper(coalesce(c.eui64, c.node_id, ''))
          )
        LEFT JOIN lantern_profiles lp_group
          ON upper(lp_group.lantern_id) = upper(concat('__GROUP__:', coalesce(c.group_id, '')))
        ${whereSql}
      `,
        { replacements: nodeReplacements, type: QueryTypes.SELECT },
      ),
      (async () => {
        const { baseCte, replacements } = makeKwhQueryParts(req.query, { from, to });
        return sequelize.query(
          `${baseCte}
          SELECT
            identity_key,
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
        `,
          { replacements, type: QueryTypes.SELECT },
        );
      })(),
      (async () => {
        const { baseCte, replacements } = makeKwhQueryParts(req.query, {
          from: accumulator.from,
          to: accumulator.to,
        });
        return sequelize.query(
          `${baseCte}
          SELECT
            identity_key,
            lantern_id,
            eui64,
            node_id,
            otbr_id,
            period_kwh,
            night_kwh
          FROM grouped
        `,
          { replacements, type: QueryTypes.SELECT },
        );
      })(),
    ]);

    const kwhByKey = new Map();
    for (const row of kwhRows) {
      const keys = [row.lantern_id, row.identity_key, row.eui64, row.node_id, row.otbr_id]
        .map((value) => normalizeText(value))
        .filter(Boolean);
      keys.forEach((key) => kwhByKey.set(key, row));
    }
    const accumulatorByKey = mapKwhRowsByIdentity(accumulatorRows);

    const referenceDate = new Date();
    const periodHours = hoursBetween(from, to);
    const periodDays = periodHours > 0 ? periodHours / 24 : 1;
    const defaultDailyOnHours =
      EXPECTED_ON_START_HOUR === EXPECTED_ON_END_HOUR
        ? 24
        : (EXPECTED_ON_END_HOUR - EXPECTED_ON_START_HOUR + 24) % 24 || 24;

    const totals = {
      total_lanterns: 0,
      lantern_on: 0,
      lantern_off: 0,
      faulty: 0,
      low_power: 0,
      high_power: 0,
      expected_on_but_off: 0,
      power_cut: 0,
      consumed_kwh: 0,
      consumption_accumulator_kwh: 0,
      avg_consumption_accumulator_kwh: 0,
      expected_kwh: 0,
      saved_kwh: 0,
      saving_pct: 0,
    };
    const parlimenMap = new Map();
    const groupMap = new Map();

    const rows = nodeRows.map((row) => {
      const kwh =
        [row.lantern_id, row.identity_key, row.eui64, row.node_id, row.otbr_id]
          .map((value) => kwhByKey.get(normalizeText(value)))
          .find(Boolean) || {};
      const accumulatorKwh =
        [row.lantern_id, row.identity_key, row.eui64, row.node_id, row.otbr_id]
          .map((value) => accumulatorByKey.get(normalizeText(value)))
          .find(Boolean) || {};

      const profileSource = profileArray(row.node_profiles).length
        ? 'lantern'
        : profileArray(row.group_profiles).length
          ? 'group'
          : 'fallback';
      const activeProfile =
        row.node_active_profile ?? row.auto_profile ?? row.group_active_profile ?? 0;
      const profile = findProfile(
        profileSource === 'lantern' ? row.node_profiles : row.group_profiles,
        activeProfile,
      );

      const expectedNow = profileExpectedForNow(profile, referenceDate);
      const expectedOn = profile ? expectedNow.expectedOn : isExpectedLanternOn(row, referenceDate);
      const expectedDim = expectedNow.dim || (expectedOn ? 100 : 0);
      const lanternRatedPowerW = ratedPowerWatts(row.rated_power_w);
      const expectedPowerW = expectedOn ? lanternRatedPowerW * (expectedDim / 100) : 0;
      const actualPowerW = toNumber(row.pwr ?? row.power);
      const powerDeltaW = actualPowerW - expectedPowerW;
      const actualOn = isActualLanternOn(row);
      const powerCut = toBoolean(row.is_powercut) === true;
      const faulty = toBoolean(row.is_faulty) === true;
      const lowPower =
        expectedOn &&
        actualOn &&
        !faulty &&
        !powerCut &&
        expectedPowerW > 0 &&
        actualPowerW < expectedPowerW * LOW_POWER_RATIO;
      const highPower =
        expectedOn &&
        actualOn &&
        !faulty &&
        !powerCut &&
        expectedPowerW > 0 &&
        actualPowerW > expectedPowerW * HIGH_POWER_RATIO;
      const expectedOnButOff = expectedOn && !actualOn && !faulty && !powerCut;
      const lanternOn = actualOn && !faulty && !powerCut;
      const lanternOff = !actualOn && !faulty && !powerCut;

      const dailyOnHours = profile
        ? profileSegments(profile).reduce((sum, segment) => sum + segment.durationMinutes, 0) / 60
        : defaultDailyOnHours;
      const averageDim = profile ? profileAverageDim(profile) : 100;
      const expectedKwh = Math.max(
        0,
        (lanternRatedPowerW * (averageDim / 100) * dailyOnHours * periodDays) / 1000,
      );
      const consumedKwh = toNumber(kwh.period_kwh);
      const consumptionAccumulatorKwh =
        accumulator.period === 'night'
          ? toNumber(accumulatorKwh.night_kwh)
          : toNumber(accumulatorKwh.period_kwh);
      const savedKwh = Math.max(0, expectedKwh - consumedKwh);
      const status = faulty
        ? 'faulty'
        : powerCut
          ? 'power_cut'
          : lanternOn
            ? 'on'
            : expectedOnButOff
              ? 'expected_on_but_off'
              : 'off';
      const powerBand = lowPower ? 'low_power' : highPower ? 'high_power' : 'normal';

      const patch = {
        total_lanterns: 1,
        lantern_on: lanternOn ? 1 : 0,
        lantern_off: lanternOff ? 1 : 0,
        faulty: faulty ? 1 : 0,
        low_power: lowPower ? 1 : 0,
        high_power: highPower ? 1 : 0,
        expected_on_but_off: expectedOnButOff ? 1 : 0,
        power_cut: powerCut ? 1 : 0,
        consumed_kwh: consumedKwh,
        consumption_accumulator_kwh: consumptionAccumulatorKwh,
        expected_kwh: expectedKwh,
        saved_kwh: savedKwh,
      };

      Object.entries(patch).forEach(([field, value]) => {
        totals[field] = toNumber(totals[field]) + toNumber(value);
      });
      addOperationBreakdown(parlimenMap, row.parlimen || 'Unknown', patch);
      addOperationBreakdown(groupMap, row.group_id || 'Ungrouped', patch);

      return {
        lantern_id: row.lantern_id || row.node_id || row.eui64 || '-',
        eui64: row.eui64 || '',
        node_id: row.node_id || '',
        otbr_id: row.otbr_id || '',
        parlimen: row.parlimen || 'Unknown',
        group_id: row.group_id || '',
        node_class: row.node_class || '',
        status,
        power_band: powerBand,
        rated_power_w: Number(lanternRatedPowerW.toFixed(2)),
        actual_power_w: Number(actualPowerW.toFixed(2)),
        expected_power_w: Number(expectedPowerW.toFixed(2)),
        power_delta_w: Number(powerDeltaW.toFixed(2)),
        expected_dim: Number(expectedDim.toFixed(1)),
        active_profile: activeProfile,
        profile_source: profileSource,
        consumed_kwh: Number(consumedKwh.toFixed(3)),
        consumption_accumulator_kwh: Number(consumptionAccumulatorKwh.toFixed(3)),
        accumulator_period: accumulator.period,
        expected_kwh: Number(expectedKwh.toFixed(3)),
        saved_kwh: Number(savedKwh.toFixed(3)),
        saving_pct: expectedKwh > 0 ? Number(((savedKwh / expectedKwh) * 100).toFixed(1)) : 0,
        latest_update_at: row.ts_ms ? new Date(Number(row.ts_ms)).toISOString() : row.reported_time,
      };
    });

    totals.consumed_kwh = Number(toNumber(totals.consumed_kwh).toFixed(3));
    totals.consumption_accumulator_kwh = Number(
      toNumber(totals.consumption_accumulator_kwh).toFixed(3),
    );
    totals.avg_consumption_accumulator_kwh =
      totals.total_lanterns > 0
        ? Number((totals.consumption_accumulator_kwh / totals.total_lanterns).toFixed(3))
        : 0;
    totals.expected_kwh = Number(toNumber(totals.expected_kwh).toFixed(3));
    totals.saved_kwh = Number(toNumber(totals.saved_kwh).toFixed(3));
    totals.saving_pct =
      totals.expected_kwh > 0
        ? Number(((totals.saved_kwh / totals.expected_kwh) * 100).toFixed(1))
        : 0;

    const sortedRows = rows.sort((a, b) => {
      const severity = {
        faulty: 5,
        power_cut: 4,
        expected_on_but_off: 3,
        low_power: 2,
        high_power: 2,
        on: 1,
        off: 0,
      };
      const av = Math.max(severity[a.status] || 0, severity[a.power_band] || 0);
      const bv = Math.max(severity[b.status] || 0, severity[b.power_band] || 0);
      if (av !== bv) return bv - av;
      return String(a.lantern_id).localeCompare(String(b.lantern_id));
    });

    res.json({
      range,
      from,
      to,
      accumulator_period: accumulator.period,
      accumulator_window: {
        from: accumulator.from.toISOString(),
        to: accumulator.to.toISOString(),
      },
      page,
      limit,
      total: sortedRows.length,
      thresholds: {
        rated_power_w: LANTERN_RATED_POWER_WATTS,
        low_power_ratio: LOW_POWER_RATIO,
        high_power_ratio: HIGH_POWER_RATIO,
      },
      kpis: totals,
      parlimen_breakdown: finalizeOperationBreakdown([...parlimenMap.values()]).sort(
        (a, b) => b.consumption_accumulator_kwh - a.consumption_accumulator_kwh,
      ),
      group_breakdown: finalizeOperationBreakdown([...groupMap.values()]).sort(
        (a, b) => b.consumption_accumulator_kwh - a.consumption_accumulator_kwh,
      ),
      rows: sortedRows.slice((page - 1) * limit, page * limit),
    });
  } catch (e) {
    next(e);
  }
}

function projectionBucketMinutes(query = {}, from, to) {
  const explicit = clampInt(query.bucket_minutes, 0, 0, 1440);
  if (explicit > 0) return explicit;

  const hours = hoursBetween(from, to);
  if (hours <= 72) return 60;
  if (hours <= 24 * 14) return 180;
  return 1440;
}

function bucketStartMs(timestampMs, startMs, bucketMs) {
  if (!Number.isFinite(timestampMs)) return null;
  return startMs + Math.floor((timestampMs - startMs) / bucketMs) * bucketMs;
}

export async function groupPowerProjection(req, res, next) {
  try {
    const groupId = String(req.query.group_id || '').trim();
    if (!groupId) return res.status(400).json({ error: 'group_id is required' });

    const { from, to, range } = dashboardDateRange(req.query);
    if (!(from instanceof Date) || !(to instanceof Date) || to <= from) {
      return res.status(400).json({ error: 'Valid from/to date range is required' });
    }

    const bucketMinutes = projectionBucketMinutes(req.query, from, to);
    const bucketMs = bucketMinutes * 60 * 1000;
    const startMs = from.getTime();
    const endMs = to.getTime();
    const bucketCount = Math.max(1, Math.ceil((endMs - startMs) / bucketMs));
    const buckets = new Map();

    for (let index = 0; index < bucketCount; index += 1) {
      const ms = startMs + index * bucketMs;
      buckets.set(ms, {
        bucket_start: new Date(ms).toISOString(),
        bucket_end: new Date(Math.min(ms + bucketMs, endMs)).toISOString(),
        actual_power_w: 0,
        expected_power_w: 0,
        difference_w: 0,
        reporting_lanterns: 0,
        missing_rating_count: 0,
      });
    }

    const rows = await sequelize.query(
      `
        SELECT
          coalesce(
            nullif(btrim(coalesce(d.lantern_id, od.lantern_id)), ''),
            nullif(btrim(coalesce(d.eui64, od.eui64)), ''),
            nullif(btrim(coalesce(d.node_id, od.eui64, h.node_id)), '')
          ) AS identity_key,
          coalesce(d.lantern_id, od.lantern_id, h.node_id) AS lantern_id,
          coalesce(d.eui64, od.eui64, h.node_id) AS eui64,
          coalesce(d.node_id, od.eui64, h.node_id) AS node_id,
          coalesce(h.otbr_id, d.otbr_id, od.otbr_id) AS otbr_id,
          coalesce(d.group_id, od.group_id, '') AS group_id,
          h.pwr,
          h.created_at AS reported_time,
          h.auto_profile,
          ia.rated_power_w,
          lp_node.profiles AS node_profiles,
          lp_node.active_profile AS node_active_profile,
          lp_group.profiles AS group_profiles,
          lp_group.active_profile AS group_active_profile
        FROM heartbeats h
        LEFT JOIN devices d
          ON upper(d.node_id) = upper(h.node_id)
          OR upper(d.eui64) = upper(h.node_id)
        LEFT JOIN otbrs od
          ON upper(od.eui64) = upper(h.node_id)
          OR upper(od.otbr_id) = upper(h.node_id)
        LEFT JOIN LATERAL (
          SELECT rated_power_w
          FROM inventory_assets ia
          WHERE ia.asset_type = 'lantern'
            AND ia.status = 'installed'
            AND (
              upper(ia.lantern_id) = upper(coalesce(d.lantern_id, od.lantern_id, ''))
              OR upper(ia.eui64) = upper(coalesce(d.eui64, od.eui64, ''))
            )
          ORDER BY ia."updatedAt" DESC NULLS LAST, ia.id DESC
          LIMIT 1
        ) ia ON true
        LEFT JOIN lantern_profiles lp_node
          ON (
            upper(lp_node.lantern_id) = upper(coalesce(d.lantern_id, od.lantern_id, ''))
            OR upper(lp_node.eui64) = upper(coalesce(d.eui64, od.eui64, h.node_id, ''))
          )
        LEFT JOIN lantern_profiles lp_group
          ON upper(lp_group.lantern_id) = upper(concat('__GROUP__:', coalesce(d.group_id, od.group_id, '')))
        WHERE h.created_at >= :from
          AND h.created_at <= :to
          AND coalesce(d.group_id, od.group_id, '') = :group_id
          AND coalesce(
            nullif(btrim(coalesce(d.lantern_id, od.lantern_id)), ''),
            nullif(btrim(coalesce(d.eui64, od.eui64)), ''),
            nullif(btrim(coalesce(d.node_id, od.eui64, h.node_id)), '')
          ) IS NOT NULL
        ORDER BY h.created_at ASC
      `,
      {
        replacements: { from, to, group_id: groupId },
        type: QueryTypes.SELECT,
      },
    );

    const identityBuckets = new Map();
    for (const row of rows) {
      const rowDate = parseDateTime(row.reported_time);
      const rowMs = rowDate?.getTime();
      if (!Number.isFinite(rowMs) || rowMs < startMs || rowMs > endMs) continue;

      const start = bucketStartMs(rowMs, startMs, bucketMs);
      if (start === null || !buckets.has(start)) continue;

      const identity = normalizeText(
        row.identity_key || row.lantern_id || row.eui64 || row.node_id,
      );
      if (!identity) continue;
      const key = `${start}:${identity}`;

      if (!identityBuckets.has(key)) {
        const profileSource = profileArray(row.node_profiles).length
          ? 'lantern'
          : profileArray(row.group_profiles).length
            ? 'group'
            : 'fallback';
        const activeProfile =
          row.node_active_profile ?? row.auto_profile ?? row.group_active_profile ?? 0;
        const profile = findProfile(
          profileSource === 'lantern' ? row.node_profiles : row.group_profiles,
          activeProfile,
        );
        const referenceDate = new Date(start + Math.floor(bucketMs / 2));
        const expectedNow = profileExpectedForNow(profile, referenceDate);
        const expectedOn = profile
          ? expectedNow.expectedOn
          : isExpectedLanternOn(row, referenceDate);
        const expectedDim = expectedNow.dim || (expectedOn ? 100 : 0);
        const lanternRatedPowerW = ratedPowerWatts(row.rated_power_w);

        identityBuckets.set(key, {
          bucketStart: start,
          pwrSum: 0,
          pwrCount: 0,
          expectedPowerW: expectedOn ? lanternRatedPowerW * (expectedDim / 100) : 0,
          missingRating: !(
            Number.isFinite(Number(row.rated_power_w)) && Number(row.rated_power_w) > 0
          ),
        });
      }

      const item = identityBuckets.get(key);
      const actualPower = Number(row.pwr);
      if (Number.isFinite(actualPower)) {
        item.pwrSum += actualPower;
        item.pwrCount += 1;
      }
    }

    for (const item of identityBuckets.values()) {
      const bucket = buckets.get(item.bucketStart);
      if (!bucket) continue;
      bucket.reporting_lanterns += 1;
      bucket.expected_power_w += item.expectedPowerW;
      bucket.actual_power_w += item.pwrCount > 0 ? item.pwrSum / item.pwrCount : 0;
      bucket.missing_rating_count += item.missingRating ? 1 : 0;
    }

    const outputRows = [...buckets.values()].map((bucket) => {
      const actual = toNumber(bucket.actual_power_w);
      const expected = toNumber(bucket.expected_power_w);
      return {
        ...bucket,
        actual_power_w: Number(actual.toFixed(2)),
        expected_power_w: Number(expected.toFixed(2)),
        difference_w: Number((actual - expected).toFixed(2)),
      };
    });

    res.json({
      range,
      from,
      to,
      group_id: groupId,
      bucket_minutes: bucketMinutes,
      rows: outputRows,
      summary: {
        buckets: outputRows.length,
        reporting_lanterns: Math.max(...outputRows.map((row) => row.reporting_lanterns), 0),
        missing_rating_count: Math.max(...outputRows.map((row) => row.missing_rating_count), 0),
      },
    });
  } catch (e) {
    next(e);
  }
}

export async function lanternKwhHistory(req, res, next) {
  try {
    const limit = clampInt(req.query.limit, 50, 1, 200);
    const page = clampInt(req.query.page, 1, 1, 100000);
    const { baseCte, replacements } = makeKwhQueryParts(req.query, { paged: true });
    replacements.limit = limit;
    replacements.offset = (page - 1) * limit;

    const rows = await sequelize.query(
      `${baseCte}
      SELECT
        identity_key,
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
        latest_range_kwh,
        first_range_kwh,
        baseline_kwh,
        latest_update_at,
        morning_update_at,
        evening_update_at,
        boot_update_at,
        night_evening_update_at,
        measurement_valid,
        measurement_fresh,
        zero_usage,
        abnormal_usage
      FROM grouped
      ORDER BY latest_update_at DESC NULLS LAST
      LIMIT :limit OFFSET :offset
    `,
      { replacements, type: QueryTypes.SELECT },
    );

    const countRows = await sequelize.query(
      `${baseCte}
      SELECT count(*)::int AS total
      FROM grouped
    `,
      { replacements, type: QueryTypes.SELECT },
    );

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

    res.json({
      rows,
      total: Number(countRows[0]?.total || 0),
      page,
      limit,
      summary: {
        total_energy: toNumber(summary.total_energy),
        period_energy: toNumber(summary.period_energy),
        night_energy: toNumber(summary.night_energy),
        reporting_nodes: toNumber(summary.reporting_nodes),
        incomplete_reports: toNumber(summary.incomplete_reports),
        zero_usage_count: toNumber(summary.zero_usage_count),
        abnormal_usage_count: toNumber(summary.abnormal_usage_count),
        highest_usage: topRows[0] || null,
      },
    });
  } catch (e) {
    next(e);
  }
}

export async function missingKwhReports(req, res, next) {
  try {
    const limit = clampInt(req.query.limit, 50, 1, 500);
    const { baseCte, replacements } = makeKwhQueryParts(req.query);
    replacements.limit = limit;

    const missingCte = `${baseCte}
      , missing AS (
        SELECT
          lantern_id,
          eui64,
          node_id,
          otbr_id,
          parlimen,
          group_id,
          node_class,
          latest_update_at AS last_report_at,
          total_kwh AS last_kwh,
          'Morning'::text AS expected_report,
          'missing'::text AS status
        FROM grouped
        WHERE morning_update_at IS NULL

        UNION ALL

        SELECT
          lantern_id,
          eui64,
          node_id,
          otbr_id,
          parlimen,
          group_id,
          node_class,
          latest_update_at AS last_report_at,
          total_kwh AS last_kwh,
          'Evening'::text AS expected_report,
          'missing'::text AS status
        FROM grouped
        WHERE evening_update_at IS NULL

        UNION ALL

        SELECT
          lantern_id,
          eui64,
          node_id,
          otbr_id,
          parlimen,
          group_id,
          node_class,
          latest_update_at AS last_report_at,
          total_kwh AS last_kwh,
          'Boot'::text AS expected_report,
          'missing'::text AS status
        FROM grouped
        WHERE boot_update_at IS NULL
      )
    `;

    const rows = await sequelize.query(
      `${missingCte}
      SELECT *
      FROM missing
      ORDER BY last_report_at DESC NULLS LAST, lantern_id ASC NULLS LAST, eui64 ASC NULLS LAST
      LIMIT :limit
    `,
      { replacements, type: QueryTypes.SELECT },
    );

    const summaryRows = await sequelize.query(
      `${missingCte}
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE expected_report = 'Morning')::int AS missing_morning_count,
        count(*) FILTER (WHERE expected_report = 'Evening')::int AS missing_evening_count,
        count(*) FILTER (WHERE expected_report = 'Boot')::int AS missing_boot_count
      FROM missing
    `,
      { replacements, type: QueryTypes.SELECT },
    );

    const summary = summaryRows[0] || {};
    const total = Number(summary.total || 0);

    res.json({
      rows,
      total,
      limit,
      summary: {
        missing_reports: total,
        total_missing: total,
        missing_morning_count: Number(summary.missing_morning_count || 0),
        missing_evening_count: Number(summary.missing_evening_count || 0),
        missing_boot_count: Number(summary.missing_boot_count || 0),
      },
    });
  } catch (e) {
    next(e);
  }
}
