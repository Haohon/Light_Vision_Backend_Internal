/*
 * Statistics' insight sections: warnings by zone, repeated faults, fault
 * persistence, energy, resolution and reliability.
 *
 * Moved verbatim out of analyticsController.js (split 30 Oct 2026). That file
 * still exports every name it did, so its importers are unchanged.
 */
import sequelize from '../../config/db.js';
import { QueryTypes } from 'sequelize';
import { isSelmosMergeEnabled } from '../../services/selmosService.js';
import {
  addDaysToMalaysiaDate,
  cleanParliamentName,
  DEFAULT_EXPECTED_ON_START_HOUR,
  malaysiaDateParts,
  nightOperationFilters,
  nightOperationTrendDates,
  nightOperationWindow,
  nightOperationWindowForDate,
  normalizedParlimenSql,
  normalizeParlimenFilter,
  normalizeText,
  toNumber,
} from './shared.js';
import {
  classifyNightOperationRow,
  filterWarnings,
  getNightOperationDataset,
  getStoredNightSummary,
  isNightFaultStatus,
  makeDailyNightScopeFilter,
  makeWarningRow,
  makeZoneBucket,
  nightSummaryStatusKey,
  storedNightOperationTrendDates,
  summarizeNightOperationDataset,
  topWarningType,
} from './nightOperation.js';

export async function warningsByZone(req, res, next) {
  try {
    const window = nightOperationWindow(req.query || {});
    const dataset = await getNightOperationDataset(req.query || {}, window);
    const items = filterWarnings(dataset.warnings, req.query || {});
    const zoneMap = new Map();
    const lanternsByZone = new Map();

    for (const warning of items) {
      const zone = warning.zone || warning.group_id || 'Unknown';
      const bucket = makeZoneBucket(zoneMap, zone, { parlimen: warning.zone || 'Unknown' });
      const lanternKey = warning.lantern_id || warning.eui64 || warning.otbr_id || '';
      const lanternSet = lanternsByZone.get(zone) || new Set();
      if (lanternKey) lanternSet.add(lanternKey);
      lanternsByZone.set(zone, lanternSet);

      bucket.warning_count += 1;
      if (bucket[warning.severity] !== undefined) bucket[warning.severity] += 1;
      bucket.active_alerts += ['active', 'acknowledged'].includes(warning.status) ? 1 : 0;
      bucket.warning_types[warning.warning_type] =
        (bucket.warning_types[warning.warning_type] || 0) + 1;
      if (!bucket.last_seen_at || String(warning.time || '') > String(bucket.last_seen_at || '')) {
        bucket.last_seen_at = warning.time || null;
      }
    }

    const rows = [...zoneMap.values()]
      .map((row) => ({
        ...row,
        affected_lanterns: lanternsByZone.get(row.zone)?.size || 0,
        top_warning_type: topWarningType(row.warning_types),
      }))
      .sort((a, b) => b.warning_count - a.warning_count || a.zone.localeCompare(b.zone));

    return res.json({
      window: {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      },
      filters: nightOperationFilters(req.query || {}),
      rows,
    });
  } catch (e) {
    next(e);
  }
}

export async function repeatedFaultLocations(req, res, next) {
  try {
    const operationDates = nightOperationTrendDates(req.query || {});
    const firstNight = operationDates[0] ? nightOperationWindowForDate(operationDates[0]) : null;
    const lastNight = operationDates.at(-1)
      ? nightOperationWindowForDate(operationDates.at(-1))
      : null;
    const window =
      firstNight && lastNight
        ? { from: firstNight.from, to: lastNight.to }
        : nightOperationWindow(req.query || {});
    const dataset = await getNightOperationDataset(req.query || {}, window);
    const faultWarnings = dataset.warnings.filter(
      (warning) =>
        warning.severity === 'high' ||
        String(warning.warning_type || '').includes('FAULT') ||
        String(warning.warning_type || '').startsWith('FAILED_TO_TURN'),
    );

    const includeSelmos = req.query?.include_selmos !== 'false' && isSelmosMergeEnabled();
    if (includeSelmos) {
      let parlimenFilter = '';
      const parlimen = normalizeParlimenFilter(req.query.parlimen);
      const replacements = {
        from: window.from,
        to: window.to,
      };

      if (parlimen) {
        parlimenFilter = `AND ${normalizedParlimenSql('s.parliament')} = :parlimen`;
        replacements.parlimen = parlimen;
      }

      const selmosRows = await sequelize.query(
        `
        SELECT
          s.node_id AS identity_key,
          s.lantern_id,
          s.node_id AS eui64,
          s.node_id,
          s.street_code AS group_id,
          s.parliament AS parlimen,
          h.refresh_time AS operation_date,
          lower(h.secondary_status) AS selmos_fault
        FROM selmos_heartbeats h
        JOIN selmos_node_statuses s ON s.node_id = h.node_id
        WHERE h.refresh_time >= :from
          AND h.refresh_time <= :to
          ${parlimenFilter}
          AND lower(h.secondary_status) IN ('fault', 'cut')
      `,
        {
          replacements,
          type: QueryTypes.SELECT,
        },
      );

      for (const row of selmosRows) {
        row.night_heartbeat_at = row.operation_date;
        row.zone = cleanParliamentName(row.parlimen);
        row.source = 'selmos';

        if (row.selmos_fault === 'cut') {
          faultWarnings.push(
            makeWarningRow('CRITICAL_FAULT', row, {
              severity: 'high',
              status: 'active',
              time: row.operation_date,
              source: 'selmos',
            }),
          );
        } else if (row.selmos_fault === 'fault') {
          faultWarnings.push(
            makeWarningRow('LANTERN_FAULT', row, {
              severity: 'high',
              status: 'active',
              time: row.operation_date,
              source: 'selmos',
            }),
          );
        }
      }
    }

    const locationMap = new Map();
    const dailyParliamentMap = new Map();
    const sourceCounts = {};

    const operationDateForWarningTime = (value) => {
      const date = value instanceof Date ? value : new Date(value || '');
      if (Number.isNaN(date.getTime())) return null;
      const parts = malaysiaDateParts(date);
      const malaysiaDate = `${parts.year}-${parts.month}-${parts.day}`;
      const hour = Number(parts.hour);
      return hour >= DEFAULT_EXPECTED_ON_START_HOUR
        ? addDaysToMalaysiaDate(malaysiaDate, 1)
        : malaysiaDate;
    };

    for (const warning of faultWarnings) {
      const zone = cleanParliamentName(warning.zone || 'Unknown');
      const jalanId = warning.jalan_id || warning.group_id || warning.otbr_id || 'Unknown';
      const source = String(warning.source || 's5').toLowerCase();
      const operationDate = operationDateForWarningTime(warning.time);
      const key = `${normalizeText(zone)}|${normalizeText(jalanId)}`;
      if (!locationMap.has(key)) {
        locationMap.set(key, {
          zone,
          parlimen: zone,
          jalan_id: jalanId,
          group_id: warning.group_id || null,
          occurrences: 0,
          affected_lanterns: new Set(),
          warning_types: {},
          source_counts: {},
          source_affected_lanterns: {},
          latest_warning_at: null,
          linked_event_ids: new Set(),
          linked_alert_ids: new Set(),
        });
      }

      const row = locationMap.get(key);
      row.occurrences += 1;
      row.source_counts[source] = (row.source_counts[source] || 0) + 1;
      if (!row.source_affected_lanterns[source]) row.source_affected_lanterns[source] = new Set();
      if (warning.lantern_id || warning.eui64)
        row.source_affected_lanterns[source].add(warning.lantern_id || warning.eui64);
      sourceCounts[source] = (sourceCounts[source] || 0) + 1;
      if (warning.lantern_id || warning.eui64)
        row.affected_lanterns.add(warning.lantern_id || warning.eui64);
      row.warning_types[warning.warning_type] = (row.warning_types[warning.warning_type] || 0) + 1;
      if (warning.linked_event_id) row.linked_event_ids.add(warning.linked_event_id);
      if (warning.linked_alert_id) row.linked_alert_ids.add(warning.linked_alert_id);
      if (
        !row.latest_warning_at ||
        String(warning.time || '') > String(row.latest_warning_at || '')
      ) {
        row.latest_warning_at = warning.time || null;
      }

      if (operationDate) {
        const dailyKey = `${operationDate}|${normalizeText(zone)}`;
        if (!dailyParliamentMap.has(dailyKey)) {
          dailyParliamentMap.set(dailyKey, {
            date: operationDate,
            parlimen: zone,
            faults: 0,
            affected_lanterns: new Set(),
            warning_types: {},
            source_counts: {},
            source_affected_lanterns: {},
            latest_warning_at: null,
          });
        }
        const dailyRow = dailyParliamentMap.get(dailyKey);
        dailyRow.faults += 1;
        dailyRow.source_counts[source] = (dailyRow.source_counts[source] || 0) + 1;
        if (!dailyRow.source_affected_lanterns[source])
          dailyRow.source_affected_lanterns[source] = new Set();
        if (warning.lantern_id || warning.eui64)
          dailyRow.source_affected_lanterns[source].add(warning.lantern_id || warning.eui64);
        if (warning.lantern_id || warning.eui64)
          dailyRow.affected_lanterns.add(warning.lantern_id || warning.eui64);
        dailyRow.warning_types[warning.warning_type] =
          (dailyRow.warning_types[warning.warning_type] || 0) + 1;
        if (
          !dailyRow.latest_warning_at ||
          String(warning.time || '') > String(dailyRow.latest_warning_at || '')
        ) {
          dailyRow.latest_warning_at = warning.time || null;
        }
      }
    }

    const rows = [...locationMap.values()]
      .filter((row) => row.occurrences > 1)
      .map((row) => ({
        zone: row.zone,
        parlimen: row.parlimen,
        jalan_id: row.jalan_id,
        group_id: row.group_id,
        occurrences: row.occurrences,
        affected_lanterns: row.affected_lanterns.size,
        warning_types: row.warning_types,
        source_counts: row.source_counts,
        source_affected_counts: Object.fromEntries(
          Object.entries(row.source_affected_lanterns || {}).map(([source, lanterns]) => [
            source,
            lanterns.size,
          ]),
        ),
        top_warning_type: topWarningType(row.warning_types),
        latest_warning_at: row.latest_warning_at,
        linked_event_ids: [...row.linked_event_ids],
        linked_alert_ids: [...row.linked_alert_ids],
      }))
      .sort((a, b) => b.occurrences - a.occurrences || a.zone.localeCompare(b.zone));

    const dailyByParliament = [...dailyParliamentMap.values()]
      .map((row) => ({
        date: row.date,
        parlimen: row.parlimen,
        faults: row.affected_lanterns.size,
        affected_lanterns: row.affected_lanterns.size,
        fault_samples: row.faults,
        source_affected_counts: Object.fromEntries(
          Object.entries(row.source_affected_lanterns || {}).map(([source, lanterns]) => [
            source,
            lanterns.size,
          ]),
        ),
        warning_types: row.warning_types,
        source_counts: row.source_counts,
        top_warning_type: topWarningType(row.warning_types),
        latest_warning_at: row.latest_warning_at,
      }))
      .sort(
        (a, b) =>
          String(a.date).localeCompare(String(b.date)) ||
          b.faults - a.faults ||
          a.parlimen.localeCompare(b.parlimen),
      );

    return res.json({
      window: {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      },
      filters: nightOperationFilters(req.query || {}),
      operation_dates: operationDates,
      source_counts: sourceCounts,
      daily_by_parliament: dailyByParliament,
      rows,
    });
  } catch (e) {
    next(e);
  }
}

/*
 * Night-by-night fault persistence, read from the stored rule-engine verdicts.
 *
 * repeated-fault-locations rebuilds seven nights of raw warnings on every call
 * (~60s, past the client's timeout) and counts heartbeat samples, so a lantern
 * that reported 30 times in one broken night looked like 30 repeats. This
 * answers the maintenance question per lantern-night instead: out of the last N
 * stored nights, how many was each lantern broken, and did the broken ones get
 * fixed. night_operation_lantern_daily holds exactly one verdict per lantern per
 * night, so the whole span is one indexed scan (~1s for 7 nights).
 *
 * "Broken" is the rule category, not worst_state: the two agree on a
 * consolidated night, but a consolidation pass that fails part-way can leave
 * worst_state holding a pre-rule classification while the rule columns are
 * right. A lantern whose health is UNKNOWN sent nothing usable that night; it
 * is neither broken nor fixed, and it is never counted as a repair.
 */
const PERSISTENCE_BROKEN_CATEGORIES = ['LANTERN_FAULT', 'POWER_FAULT', 'NODE_FAULT', 'AREA_FAULT'];
const PERSISTENCE_STREET_LIMIT = 50;
const PERSISTENCE_STREET_LANTERN_LIMIT = 200;

export async function faultPersistence(req, res, next) {
  try {
    const query = { ...(req.query || {}), days: req.query?.days || 7 };
    const dates = await storedNightOperationTrendDates(query);
    const filters = nightOperationFilters(req.query || {});
    const nightCount = dates.length;
    // "Still broken" is five of seven nights, scaled for longer spans (22 of 30).
    const stillBrokenMin = Math.max(2, Math.ceil((nightCount * 5) / 7));
    const empty = {
      filters,
      dates,
      night_count: nightCount,
      thresholds: { still_broken_min_nights: stillBrokenMin },
      summary: {
        total_lanterns: 0,
        ever_broken: 0,
        still_broken: 0,
        keeps_coming_back: 0,
        one_night: 0,
        on_and_off: 0,
        broken_last_night: 0,
        fixed: 0,
        newly_broken: 0,
        stopped_reporting: 0,
      },
      nights_broken: [],
      nightly_flow: [],
      problems: [],
      streets: [],
      parliaments: [],
    };
    if (!nightCount) return res.json(empty);

    const scope = makeDailyNightScopeFilter(req.query || {}, 'd');
    const replacements = {
      ...scope.replacements,
      dates,
      last_date: dates.at(-1),
      broken_categories: PERSISTENCE_BROKEN_CATEGORIES,
      still_broken_min: stillBrokenMin,
      street_limit: PERSISTENCE_STREET_LIMIT,
      street_lantern_limit: PERSISTENCE_STREET_LANTERN_LIMIT,
    };

    const [result] = await sequelize.query(
      `
      WITH w AS (
        SELECT
          d.identity_key,
          d.operation_date,
          coalesce(nullif(d.lantern_id, ''), nullif(d.eui64, ''), d.identity_key) AS lantern_id,
          nullif(d.group_id, '') AS group_id,
          d.parlimen,
          d.night_outcome_rule_id,
          -- R10 under-voltage was filed as POWER_FAULT until the 2026-09-18
          -- config and as POWER_WARNING since; it is a warning to the UI, so it
          -- is excluded outright to keep a 30-night span on one definition.
          coalesce(d.rule_category IN (:broken_categories) AND d.night_outcome_rule_id IS DISTINCT FROM 'R10', false) AS broken,
          (d.health_status IS NULL OR d.health_status = 'UNKNOWN') AS silent
        FROM night_operation_lantern_daily d
        WHERE d.operation_date IN (:dates)
          ${scope.filters.length ? `AND ${scope.filters.join(' AND ')}` : ''}
      ),
      seq AS (
        SELECT
          w.*,
          lag(w.broken) OVER lantern_nights AS prev_broken,
          lag(w.silent) OVER lantern_nights AS prev_silent,
          coalesce(bool_or(w.broken) OVER (lantern_nights ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), false) AS broken_before
        FROM w
        WINDOW lantern_nights AS (PARTITION BY w.identity_key ORDER BY w.operation_date)
      ),
      -- Broken, then seen working, then broken again. Silent nights are skipped
      -- so a lantern that merely went quiet between two broken nights is not
      -- mistaken for one that was repaired and failed again.
      reported AS (
        SELECT
          identity_key,
          broken,
          lag(broken) OVER (PARTITION BY identity_key ORDER BY operation_date) AS prev_reported_broken,
          coalesce(bool_or(broken) OVER (PARTITION BY identity_key ORDER BY operation_date ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), false) AS broken_before
        FROM w
        WHERE NOT silent
      ),
      on_off AS (
        SELECT DISTINCT identity_key
        FROM reported
        WHERE broken AND prev_reported_broken IS FALSE AND broken_before
      ),
      p AS (
        SELECT
          s.identity_key,
          max(s.lantern_id) AS lantern_id,
          max(s.group_id) AS group_id,
          max(s.parlimen) AS parlimen,
          count(*) FILTER (WHERE s.broken)::int AS broken_nights,
          bool_or(s.broken AND s.operation_date = :last_date::date) AS broken_last_night,
          max(s.operation_date) FILTER (WHERE s.broken)::text AS last_broken_date,
          mode() WITHIN GROUP (ORDER BY s.night_outcome_rule_id) FILTER (WHERE s.broken) AS main_rule,
          (o.identity_key IS NOT NULL) AS on_and_off
        FROM seq s
        LEFT JOIN on_off o ON o.identity_key = s.identity_key
        GROUP BY s.identity_key, o.identity_key
      ),
      pb AS (
        SELECT
          p.*,
          CASE
            WHEN p.broken_nights >= :still_broken_min THEN 'still_broken'
            WHEN p.broken_nights >= 2 THEN 'keeps_coming_back'
            WHEN p.broken_nights = 1 THEN 'one_night'
            ELSE NULL
          END AS bucket
        FROM p
      ),
      flow AS (
        SELECT
          operation_date::text AS date,
          count(*) FILTER (WHERE broken)::int AS broken,
          -- Seen working the night before; a light that was silent and comes back
          -- broken may have been broken all along, so it is not "new".
          count(*) FILTER (WHERE broken AND prev_broken IS FALSE AND prev_silent IS FALSE)::int AS newly_broken,
          count(*) FILTER (WHERE prev_broken AND NOT broken AND NOT silent)::int AS fixed,
          count(*) FILTER (WHERE prev_broken AND silent)::int AS stopped_reporting
        FROM seq
        GROUP BY operation_date
      ),
      street AS (
        SELECT
          pb.group_id,
          max(pb.parlimen) AS parlimen,
          count(*)::int AS lanterns,
          count(*) FILTER (WHERE pb.bucket = 'still_broken')::int AS still_broken,
          count(*) FILTER (WHERE pb.bucket = 'keeps_coming_back')::int AS keeps_coming_back,
          count(*) FILTER (WHERE pb.bucket = 'one_night')::int AS one_night,
          count(*) FILTER (WHERE pb.broken_last_night)::int AS broken_last_night,
          mode() WITHIN GROUP (ORDER BY pb.main_rule) FILTER (WHERE pb.broken_nights >= 2) AS main_rule,
          max(pb.last_broken_date) AS last_broken_date
        FROM pb
        WHERE pb.group_id IS NOT NULL
        GROUP BY pb.group_id
      ),
      top_street AS (
        SELECT *
        FROM street
        WHERE still_broken + keeps_coming_back > 0
        ORDER BY still_broken + keeps_coming_back DESC, still_broken DESC, group_id
        LIMIT :street_limit
      ),
      street_lanterns AS (
        SELECT group_id, json_agg(json_build_object(
          'lantern_id', lantern_id,
          'broken_nights', broken_nights,
          'broken_last_night', broken_last_night,
          'main_rule', main_rule,
          'last_broken_date', last_broken_date
        ) ORDER BY broken_nights DESC, lantern_id) AS lanterns
        FROM (
          SELECT pb.*, row_number() OVER (PARTITION BY pb.group_id ORDER BY pb.broken_nights DESC, pb.lantern_id) AS rn
          FROM pb
          JOIN top_street t ON t.group_id = pb.group_id
          WHERE pb.broken_nights >= 2
        ) ranked
        WHERE rn <= :street_lantern_limit
        GROUP BY group_id
      )
      SELECT
        (SELECT json_build_object(
          'total_lanterns', count(*),
          'ever_broken', count(*) FILTER (WHERE bucket IS NOT NULL),
          'still_broken', count(*) FILTER (WHERE bucket = 'still_broken'),
          'keeps_coming_back', count(*) FILTER (WHERE bucket = 'keeps_coming_back'),
          'one_night', count(*) FILTER (WHERE bucket = 'one_night'),
          'on_and_off', count(*) FILTER (WHERE on_and_off),
          'broken_last_night', count(*) FILTER (WHERE broken_last_night)
        ) FROM pb) AS summary,
        (SELECT coalesce(json_agg(x ORDER BY x.nights), '[]'::json) FROM (
          SELECT broken_nights AS nights, count(*)::int AS lanterns,
            count(*) FILTER (WHERE broken_last_night)::int AS broken_last_night
          FROM pb WHERE broken_nights > 0 GROUP BY broken_nights
        ) x) AS nights_broken,
        (SELECT coalesce(json_agg(f ORDER BY f.date), '[]'::json) FROM flow f) AS nightly_flow,
        (SELECT coalesce(json_agg(r ORDER BY r.still_broken + r.keeps_coming_back DESC), '[]'::json) FROM (
          SELECT main_rule AS rule_id,
            count(*) FILTER (WHERE bucket = 'still_broken')::int AS still_broken,
            count(*) FILTER (WHERE bucket = 'keeps_coming_back')::int AS keeps_coming_back,
            count(*) FILTER (WHERE bucket = 'one_night')::int AS one_night
          FROM pb WHERE bucket IS NOT NULL GROUP BY main_rule
        ) r) AS problems,
        (SELECT coalesce(json_agg(json_build_object(
          'group_id', t.group_id,
          'parlimen', t.parlimen,
          'lanterns', t.lanterns,
          'still_broken', t.still_broken,
          'keeps_coming_back', t.keeps_coming_back,
          'one_night', t.one_night,
          'broken_last_night', t.broken_last_night,
          'main_rule', t.main_rule,
          'last_broken_date', t.last_broken_date,
          'repeat_lanterns', coalesce(sl.lanterns, '[]'::json)
        ) ORDER BY t.still_broken + t.keeps_coming_back DESC, t.still_broken DESC, t.group_id), '[]'::json)
          FROM top_street t LEFT JOIN street_lanterns sl ON sl.group_id = t.group_id) AS streets,
        (SELECT coalesce(json_agg(z ORDER BY z.still_broken + z.keeps_coming_back DESC), '[]'::json) FROM (
          SELECT parlimen,
            count(*)::int AS lanterns,
            count(*) FILTER (WHERE bucket = 'still_broken')::int AS still_broken,
            count(*) FILTER (WHERE bucket = 'keeps_coming_back')::int AS keeps_coming_back,
            count(*) FILTER (WHERE bucket = 'one_night')::int AS one_night
          FROM pb GROUP BY parlimen
        ) z) AS parliaments
    `,
      { replacements, type: QueryTypes.SELECT },
    );

    // The first night has no "night before" inside the span, so it has no flow.
    const nightlyFlow = (result?.nightly_flow || []).slice(1);
    const flowTotals = nightlyFlow.reduce(
      (totals, row) => ({
        fixed: totals.fixed + row.fixed,
        newly_broken: totals.newly_broken + row.newly_broken,
        stopped_reporting: totals.stopped_reporting + row.stopped_reporting,
      }),
      { fixed: 0, newly_broken: 0, stopped_reporting: 0 },
    );

    // Several raw spellings ("P.121 Lembah Pantai", "Parlimen Lembah Pantai")
    // collapse to one display name, so merge after cleaning.
    const parliamentMap = new Map();
    for (const row of result?.parliaments || []) {
      const name = cleanParliamentName(row.parlimen);
      const bucket = parliamentMap.get(name) || {
        parlimen: name,
        lanterns: 0,
        still_broken: 0,
        keeps_coming_back: 0,
        one_night: 0,
      };
      bucket.lanterns += row.lanterns;
      bucket.still_broken += row.still_broken;
      bucket.keeps_coming_back += row.keeps_coming_back;
      bucket.one_night += row.one_night;
      parliamentMap.set(name, bucket);
    }
    const parliaments = [...parliamentMap.values()]
      .filter((row) => row.still_broken + row.keeps_coming_back + row.one_night > 0)
      .sort(
        (a, b) =>
          b.still_broken + b.keeps_coming_back - (a.still_broken + a.keeps_coming_back) ||
          a.parlimen.localeCompare(b.parlimen),
      );

    return res.json({
      ...empty,
      summary: { ...empty.summary, ...(result?.summary || {}), ...flowTotals },
      nights_broken: result?.nights_broken || [],
      nightly_flow: nightlyFlow,
      problems: result?.problems || [],
      streets: (result?.streets || []).map((row) => ({
        ...row,
        parlimen: cleanParliamentName(row.parlimen),
      })),
      parliaments,
    });
  } catch (e) {
    next(e);
  }
}

export async function nightEnergyPattern(req, res, next) {
  try {
    const dates = nightOperationTrendDates(req.query || {});

    // Same sequential-await problem as nightOperationTrend; see the note there.
    // The v2 frontend now derives this series from the trend response, but the
    // endpoint stays correct and bounded for any other caller.
    const ENERGY_PATTERN_CONCURRENCY = 6;
    const collected = new Array(dates.length).fill(null);
    for (let start = 0; start < dates.length; start += ENERGY_PATTERN_CONCURRENCY) {
      const slice = dates.slice(start, start + ENERGY_PATTERN_CONCURRENCY);
      const settled = await Promise.all(
        slice.map(async (date, offset) => {
          const stored = await getStoredNightSummary(date, {
            ...(req.query || {}),
            summary_only: 'true',
          });
          return {
            index: start + offset,
            row: stored
              ? {
                  date,
                  window: stored.window,
                  total_night_kwh: stored.summary.total_night_kwh,
                  avg_night_kwh: stored.summary.avg_night_kwh,
                  reporting_lanterns:
                    stored.summary.total_lanterns - stored.summary.missing_kwh_report,
                  missing_kwh_report: stored.summary.missing_kwh_report,
                  source: 'night_operation_lantern_daily',
                }
              : null,
          };
        }),
      );
      settled.forEach(({ index, row }) => {
        collected[index] = row;
      });
    }
    const rows = collected.filter(Boolean);

    return res.json({
      filters: nightOperationFilters(req.query || {}),
      range: {
        from: dates[0] || null,
        to: dates[dates.length - 1] || null,
      },
      rows,
    });
  } catch (e) {
    next(e);
  }
}

export async function resolutionTime(req, res, next) {
  try {
    const { from, to } = nightOperationWindow(req.query || {});
    const filters = [];
    const replacements = { from, to };

    if (req.query?.severity) {
      filters.push('lower(coalesce(da.severity, :default_severity)) = :severity');
      replacements.severity = String(req.query.severity).trim().toLowerCase();
      replacements.default_severity = '';
    }
    if (req.query?.group_id) {
      filters.push("coalesce(da.group_id, '') = :group_id");
      replacements.group_id = String(req.query.group_id).trim();
    }
    if (req.query?.otbr_id) {
      filters.push("coalesce(da.otbr_id, da.parent_otbr_id, '') = :otbr_id");
      replacements.otbr_id = String(req.query.otbr_id).trim();
    }

    const whereSql = filters.length ? `AND ${filters.join(' AND ')}` : '';
    const rows = await sequelize.query(
      `
      SELECT
        coalesce(nullif(lower(da.severity), ''), 'info') AS priority,
        count(*)::int AS resolved_count,
        avg(extract(epoch from (da.resolved_at - coalesce(da.first_seen_at, da.created_at))) / 60)::float AS avg_resolution_minutes,
        percentile_cont(0.5) WITHIN GROUP (
          ORDER BY extract(epoch from (da.resolved_at - coalesce(da.first_seen_at, da.created_at))) / 60
        )::float AS median_resolution_minutes,
        max(extract(epoch from (da.resolved_at - coalesce(da.first_seen_at, da.created_at))) / 60)::float AS max_resolution_minutes
      FROM device_alerts da
      WHERE da.resolved_at IS NOT NULL
        AND da.resolved_at >= :from
        AND da.resolved_at <= :to
        ${whereSql}
      GROUP BY coalesce(nullif(lower(da.severity), ''), 'info')
      ORDER BY
        CASE coalesce(nullif(lower(da.severity), ''), 'info')
          WHEN 'critical' THEN 0
          WHEN 'high' THEN 1
          WHEN 'warning' THEN 2
          WHEN 'medium' THEN 3
          WHEN 'low' THEN 4
          ELSE 5
        END
    `,
      { replacements, type: QueryTypes.SELECT },
    );

    return res.json({
      window: {
        from: from.toISOString(),
        to: to.toISOString(),
      },
      filters: nightOperationFilters(req.query || {}),
      rows: rows.map((row) => ({
        priority: row.priority,
        resolved_count: toNumber(row.resolved_count),
        avg_resolution_minutes: Number(toNumber(row.avg_resolution_minutes).toFixed(1)),
        median_resolution_minutes: Number(toNumber(row.median_resolution_minutes).toFixed(1)),
        max_resolution_minutes: Number(toNumber(row.max_resolution_minutes).toFixed(1)),
      })),
    });
  } catch (e) {
    next(e);
  }
}

export async function lanternReliability(req, res, next) {
  try {
    const window = nightOperationWindow(req.query || {});
    const dataset = await getNightOperationDataset(req.query || {}, window);
    const zoneMap = new Map();

    for (const { row, kwh } of dataset.rows) {
      const zone = row.parlimen || 'Unknown';
      const bucket = makeZoneBucket(zoneMap, zone, { parlimen: zone });
      const classification = classifyNightOperationRow(row, kwh);
      const statusKey = nightSummaryStatusKey(classification.status);
      bucket.total_lanterns = (bucket.total_lanterns || 0) + 1;
      bucket.normal = (bucket.normal || 0) + (classification.status === 'normal' ? 1 : 0);
      bucket.warning = (bucket.warning || 0) + (classification.status === 'warning' ? 1 : 0);
      bucket.critical = (bucket.critical || 0) + (classification.status === 'critical' ? 1 : 0);
      bucket.supply_fault =
        (bucket.supply_fault || 0) + (classification.status === 'supply_fault' ? 1 : 0);
      bucket.sensor_fault =
        (bucket.sensor_fault || 0) + (classification.status === 'sensor_fault' ? 1 : 0);
      bucket.node_fault =
        (bucket.node_fault || 0) + (classification.status === 'node_fault' ? 1 : 0);
      bucket.lantern_faults =
        (bucket.lantern_faults || 0) + (statusKey === 'lantern_faults' ? 1 : 0);
      bucket.fault = (bucket.fault || 0) + (isNightFaultStatus(classification.status) ? 1 : 0);
      bucket.no_data = (bucket.no_data || 0) + (classification.status === 'no_data' ? 1 : 0);
      bucket.missing_heartbeat =
        (bucket.missing_heartbeat || 0) + (classification.missingHeartbeat ? 1 : 0);
    }

    const rows = [...zoneMap.values()]
      .map((row) => {
        const total = toNumber(row.total_lanterns);
        const reliable = toNumber(row.normal);
        return {
          zone: row.zone,
          parlimen: row.parlimen,
          total_lanterns: total,
          normal: reliable,
          warning: toNumber(row.warning),
          fault: toNumber(row.fault),
          no_data: toNumber(row.no_data),
          missing_heartbeat: toNumber(row.missing_heartbeat),
          reliability_pct: total > 0 ? Number(((reliable / total) * 100).toFixed(1)) : 0,
          heartbeat_reporting_rate_pct:
            total > 0
              ? Number((((total - toNumber(row.missing_heartbeat)) / total) * 100).toFixed(1))
              : 0,
        };
      })
      .sort((a, b) => a.reliability_pct - b.reliability_pct || b.total_lanterns - a.total_lanterns);

    return res.json({
      window: {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      },
      filters: nightOperationFilters(req.query || {}),
      rows,
    });
  } catch (e) {
    next(e);
  }
}

export async function nightOperationInsights(req, res, next) {
  try {
    const window = nightOperationWindow(req.query || {});
    const dataset = await getNightOperationDataset(req.query || {}, window);
    const summary = summarizeNightOperationDataset(dataset);
    const zoneRows = [];
    const zoneMap = new Map();

    for (const warning of dataset.warnings) {
      const bucket = makeZoneBucket(zoneMap, warning.zone || warning.group_id || 'Unknown', {
        parlimen: warning.zone || 'Unknown',
      });
      bucket.warning_count += 1;
      bucket.warning_types[warning.warning_type] =
        (bucket.warning_types[warning.warning_type] || 0) + 1;
    }

    for (const row of zoneMap.values()) {
      zoneRows.push({
        zone: row.zone,
        warning_count: row.warning_count,
        top_warning_type: topWarningType(row.warning_types),
      });
    }
    zoneRows.sort((a, b) => b.warning_count - a.warning_count || a.zone.localeCompare(b.zone));

    const recommendations = [];
    if (summary.missing_heartbeat > 0) {
      recommendations.push({
        priority: 'high',
        category: 'reporting',
        title: 'Investigate missing heartbeat reporting',
        metric: summary.missing_heartbeat,
        detail: `${summary.missing_heartbeat} lanterns did not report heartbeat during the night window.`,
      });
    }
    if (summary.missing_kwh_report > 0) {
      recommendations.push({
        priority: 'medium',
        category: 'energy_reporting',
        title: 'Follow up missing kWh reports',
        metric: summary.missing_kwh_report,
        detail: `${summary.missing_kwh_report} lanterns are missing evening or morning cumulative kWh reports.`,
      });
    }
    if (zoneRows[0]?.warning_count > 0) {
      recommendations.push({
        priority: 'medium',
        category: 'zone_focus',
        title: 'Prioritize highest-warning zone',
        metric: zoneRows[0].warning_count,
        detail: `${zoneRows[0].zone} has the highest warning count for this night window.`,
      });
    }
    if (summary.operation_compliance_pct < 95 && summary.total_lanterns > 0) {
      recommendations.push({
        priority: 'high',
        category: 'operation_compliance',
        title: 'Review non-compliant lantern operations',
        metric: summary.operation_compliance_pct,
        detail: `Night operation compliance is ${summary.operation_compliance_pct}%.`,
      });
    }

    return res.json({
      window: {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      },
      filters: nightOperationFilters(req.query || {}),
      summary,
      top_zones: zoneRows.slice(0, 5),
      recommendations,
    });
  } catch (e) {
    next(e);
  }
}
