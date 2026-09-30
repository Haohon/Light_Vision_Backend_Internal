import sequelize from '../config/db.js';
import { QueryTypes } from 'sequelize';
import { replayNightOperationV2ForDate } from './nightOperationV2ReplayService.js';

const MY_TIMEZONE = 'Asia/Kuala_Lumpur';
const LANTERN_POWER_ON_WATTS = Number(process.env.ANALYTICS_LANTERN_POWER_ON_WATTS || 10);
const HEARTBEAT_SEGMENT_CAP_MINUTES = Number(process.env.NIGHT_DAILY_HEARTBEAT_SEGMENT_CAP_MINUTES || 30);
const SWITCH_ON_GRACE_MINUTES = Math.max(0, Number(process.env.NIGHT_SWITCH_ON_GRACE_MINUTES || 120));

function malaysiaDateParts(date = new Date()) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: MY_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date).reduce((acc, part) => {
    acc[part.type] = part.value;
    return acc;
  }, {});
}

export function formatMalaysiaDate(date = new Date()) {
  const parts = malaysiaDateParts(date);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function addDaysToMalaysiaDate(dateText, days) {
  const base = new Date(`${dateText}T00:00:00.000+08:00`);
  return formatMalaysiaDate(new Date(base.getTime() + (days * 24 * 60 * 60 * 1000)));
}

export function resolveOperationDate(value) {
  const text = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  return formatMalaysiaDate(new Date());
}

export function nightWindowForOperationDate(operationDate) {
  const date = resolveOperationDate(operationDate);
  const previousDate = addDaysToMalaysiaDate(date, -1);
  return {
    operationDate: date,
    from: new Date(`${previousDate}T19:00:00.000+08:00`),
    to: new Date(`${date}T07:00:00.000+08:00`),
  };
}

function clampDays(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 1;
  return Math.max(1, Math.min(90, Math.trunc(parsed)));
}

function dateListEndingAt(operationDate, days) {
  const count = clampDays(days);
  const dates = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    dates.push(addDaysToMalaysiaDate(operationDate, -offset));
  }
  return dates;
}

export async function generateNightOperationDaily(options = {}) {
  const operationDate = resolveOperationDate(options.operationDate || options.operation_date);
  const dates = dateListEndingAt(operationDate, options.days || 1);
  const results = [];

  for (const date of dates) {
    results.push(await generateNightOperationDailyForDate(date));
  }

  return {
    operation_date: operationDate,
    days: dates.length,
    results,
    total_upserted: results.reduce((sum, row) => sum + row.upserted, 0),
  };
}

export async function generateNightOperationDailyForDate(operationDate, { transaction = null } = {}) {
  const { from, to } = nightWindowForOperationDate(operationDate);
  const earlyOffFrom = new Date(`${operationDate}T05:00:00.000+08:00`);
  const earlyOffTo = new Date(`${operationDate}T07:00:00.000+08:00`);

  const rows = await sequelize.query(`
    WITH node_catalog AS (
      SELECT
        coalesce(nullif(btrim(d.lantern_id), ''), nullif(btrim(d.eui64), ''), nullif(btrim(d.node_id), '')) AS identity_key,
        d.lantern_id,
        d.eui64,
        d.node_id,
        d.otbr_id,
        d.group_id,
        coalesce(o.parlimen, '') AS parlimen,
        'node-ftd' AS node_class,
        h.lantern_expected_state AS expected_state_snapshot,
        h.lantern_expected_pwm AS expected_pwm_snapshot
      FROM devices d
      LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
      LEFT JOIN latest_heartbeats h
        ON upper(h.node_id) = upper(coalesce(d.node_id, ''))
        OR upper(h.node_id) = upper(coalesce(d.eui64, ''))

      UNION ALL

      SELECT
        coalesce(nullif(btrim(o.lantern_id), ''), nullif(btrim(o.eui64), ''), nullif(btrim(o.otbr_id), '')) AS identity_key,
        o.lantern_id,
        o.eui64,
        o.eui64 AS node_id,
        o.otbr_id,
        o.group_id,
        coalesce(o.parlimen, '') AS parlimen,
        'node-otbr' AS node_class,
        h.lantern_expected_state AS expected_state_snapshot,
        h.lantern_expected_pwm AS expected_pwm_snapshot
      FROM otbrs o
      LEFT JOIN latest_heartbeats h
        ON upper(h.node_id) = upper(coalesce(o.eui64, ''))
        OR upper(h.node_id) = upper(coalesce(o.otbr_id, ''))
      WHERE o.otbr_type = 'NODE_OTBR'

      UNION ALL

      SELECT
        coalesce(nullif(btrim(s.lantern_id), ''), nullif(btrim(s.node_id), '')) AS identity_key,
        s.lantern_id,
        s.node_id AS eui64,
        s.node_id,
        NULL::text AS otbr_id,
        s.street_code AS group_id,
        coalesce(s.parliament, '') AS parlimen,
        'selmos' AS node_class,
        'ON' AS expected_state_snapshot,
        100::float AS expected_pwm_snapshot
      FROM selmos_node_statuses s
      WHERE nullif(btrim(coalesce(s.node_id, '')), '') IS NOT NULL
    ),
    nodes AS (
      SELECT DISTINCT ON (upper(identity_key))
        identity_key,
        lantern_id,
        eui64,
        node_id,
        otbr_id,
        group_id,
        parlimen,
        node_class,
        expected_state_snapshot,
        expected_pwm_snapshot
      FROM node_catalog
      WHERE nullif(btrim(coalesce(identity_key, '')), '') IS NOT NULL
      ORDER BY upper(identity_key), node_class
    ),
    heartbeat_source AS (
      SELECT
        n.identity_key,
        n.node_class,
        h.created_at,
        upper(coalesce(h.ack_code, '')) AS ack_code,
        h.vrms,
        h.irms,
        h.pwr,
        h.pf,
        h.dim_ctrl AS brightness,
        h.ac_status,
        h.dc_status,
        h.gps_timefix,
        h.zcd,
        h.vsensor,
        NULL::text AS selmos_final_status,
        n.expected_state_snapshot,
        n.expected_pwm_snapshot
      FROM nodes n
      JOIN heartbeats h
        ON h.created_at >= :from
       AND h.created_at <= :to
       AND (
          upper(coalesce(h.node_id, '')) = upper(coalesce(n.node_id, '')) OR
          upper(coalesce(h.node_id, '')) = upper(coalesce(n.eui64, '')) OR
          (
            n.node_class = 'node-otbr' AND (
              upper(coalesce(h.node_id, '')) = upper(coalesce(n.otbr_id, '')) OR
              upper(coalesce(h.otbr_id, '')) = upper(coalesce(n.otbr_id, ''))
            )
          )
       )

      UNION ALL

      SELECT
        n.identity_key,
        n.node_class,
        h.refresh_time AS created_at,
        -- Critical/"E2" classification must match the V2 rule engine's
        -- hasExplicitE2()/EXPLICIT_POWER_CUT_CODES standard (streetlightRuleEngineV2.js:90-98):
        -- the ONLY accepted power-cut evidence is a genuine controller
        -- acknowledgement code 'E2'. SELMOS's status/secondary_status/final_status
        -- columns ('power_loss', 'cut', ...) are SELMOS's own derived verdict, not
        -- an ack the node sent, and synthesizing 'E2' from them previously caused
        -- this daily pipeline's critical/early-off numbers to disagree with the
        -- authoritative V2 replay (see node 6426 false-positive incident referenced
        -- in streetlightRuleEngineV2.js).
        CASE
          WHEN upper(btrim(coalesce(h.ack_code, ''))) = 'E2'
          THEN 'E2'
          WHEN lower(coalesce(h.status, '')) = 'faulty'
          THEN 'FAULT'
          WHEN lower(coalesce(h.secondary_status, '')) = 'fault'
            OR lower(coalesce(h.final_status, '')) = 'fault'
          THEN 'SELMOS_SUSPECT'
          ELSE upper(coalesce(nullif(h.final_status, ''), nullif(h.status, ''), ''))
        END AS ack_code,
        h.voltage AS vrms,
        h.current AS irms,
        h.active_power AS pwr,
        NULL::double precision AS pf,
        h.dim AS brightness,
        CASE
          WHEN lower(coalesce(h.status, '')) = 'power_loss'
            OR lower(coalesce(h.secondary_status, '')) = 'cut'
            OR lower(coalesce(h.final_status, '')) = 'cut'
          THEN 0
          ELSE 1
        END AS ac_status,
        NULL::double precision AS dc_status,
        NULL::integer AS gps_timefix,
        NULL::integer AS zcd,
        NULL::integer AS vsensor,
        lower(coalesce(h.final_status, '')) AS selmos_final_status,
        n.expected_state_snapshot,
        n.expected_pwm_snapshot
      FROM nodes n
      JOIN selmos_heartbeats h
        ON n.node_class = 'selmos'
       AND h.refresh_time >= :from
       AND h.refresh_time <= :to
       AND h.node_id = n.node_id
    ),
    heartbeat_evidence AS (
      SELECT
        *,
        false AS no_load_candidate
      FROM heartbeat_source
    ),
    heartbeat_with_previous AS (
      SELECT
        *,
        lag(no_load_candidate) OVER (
          PARTITION BY identity_key ORDER BY created_at
        ) AS previous_no_load_candidate
      FROM heartbeat_evidence
    ),
    heartbeat_classified AS (
      SELECT
        *,
        CASE
          WHEN upper(coalesce(ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING') THEN 'critical'
          WHEN coalesce(pwr, 0) > :powerOnWatts THEN 'on'
          WHEN coalesce(pwr, 0) > 0 OR (coalesce(brightness, 0) > 0 AND coalesce(brightness, 0) < 100) THEN 'dim'
          ELSE 'off'
        END AS state,
        lead(created_at) OVER (PARTITION BY identity_key ORDER BY created_at) AS next_at
      FROM heartbeat_with_previous
    ),
    heartbeat_episode_flags AS (
      SELECT
        *,
        -- A single genuine E2 acknowledgement is sufficient evidence of a power cut,
        -- matching the authoritative V2 engine, which activates a fault on the first
        -- valid fault heartbeat. The previous two-consecutive-reading debounce made
        -- this pipeline disagree with the V2 critical count, because nodes typically
        -- send E2 exactly once before going silent.
        (state = 'critical') AS is_confirmed_critical,
        -- Marks only the first critical reading of an episode, so one outage counts
        -- as one event instead of one per heartbeat sample taken while it's ongoing.
        (
          state = 'critical'
          AND coalesce(lag(state) OVER (PARTITION BY identity_key ORDER BY created_at), '') <> 'critical'
        ) AS is_confirmed_critical_onset
      FROM heartbeat_classified
    ),
    heartbeat_segments AS (
      SELECT
        *,
        greatest(
          0,
          extract(epoch from (
            least(
              coalesce(next_at, :to),
              :to,
              created_at + (:segmentCapMinutes || ' minutes')::interval
            ) - created_at
          )) / 60
        ) AS minutes
      FROM heartbeat_episode_flags
      WHERE created_at < :to
    ),
    heartbeat_agg AS (
      SELECT
        identity_key,
        count(*)::int AS heartbeat_count,
        min(created_at) AS first_heartbeat_at,
        min(created_at) FILTER (WHERE state IN ('on', 'dim')) AS first_on_at,
        min(created_at) FILTER (
          WHERE is_confirmed_critical
            AND created_at >= :earlyOffFrom
            AND created_at < :earlyOffTo
        ) AS early_off_at,
        count(*) FILTER (
          WHERE is_confirmed_critical_onset
            AND created_at >= :earlyOffFrom
            AND created_at < :earlyOffTo
        )::int AS early_off_event_count,
        max(created_at) AS last_heartbeat_at,
        coalesce(sum(minutes), 0)::float AS reporting_minutes,
        coalesce(sum(minutes) FILTER (WHERE state IN ('on', 'dim', 'off', 'warning', 'lantern_fault', 'critical', 'supply_fault', 'sensor_fault', 'node_fault', 'blackout')), 0)::float AS online_minutes,
        coalesce(sum(minutes) FILTER (WHERE state = 'on'), 0)::float AS on_minutes,
        coalesce(sum(minutes) FILTER (WHERE state = 'dim'), 0)::float AS dim_minutes,
        coalesce(sum(minutes) FILTER (WHERE state = 'off'), 0)::float AS off_minutes,
        coalesce(sum(minutes) FILTER (WHERE state IN ('lantern_fault', 'sensor_fault', 'node_fault')), 0)::float AS fault_minutes,
        coalesce(sum(minutes) FILTER (WHERE state IN ('critical', 'supply_fault')), 0)::float AS power_loss_minutes,
        0::float AS blackout_minutes,
        count(*) FILTER (WHERE state IN ('lantern_fault', 'sensor_fault', 'node_fault'))::int AS fault_incident_count,
        count(*) FILTER (WHERE state IN ('critical', 'supply_fault'))::int AS power_loss_incident_count,
        count(*) FILTER (WHERE state = 'critical')::int AS critical_incident_count,
        count(*) FILTER (WHERE state = 'lantern_fault')::int AS lantern_fault_incident_count,
        count(*) FILTER (WHERE state = 'supply_fault')::int AS supply_fault_incident_count,
        count(*) FILTER (WHERE state = 'sensor_fault')::int AS sensor_fault_incident_count,
        count(*) FILTER (WHERE state = 'node_fault')::int AS node_fault_incident_count,
        count(*) FILTER (WHERE state = 'warning')::int AS warning_incident_count,
        0::int AS blackout_incident_count,
        (array_agg(vrms ORDER BY created_at DESC) FILTER (WHERE vrms IS NOT NULL))[1]::float AS latest_vrms,
        avg(vrms)::float AS avg_vrms,
        avg(irms)::float AS avg_irms,
        avg(pwr)::float AS avg_pwr,
        avg(pf)::float AS avg_pf,
        max(pwr)::float AS peak_pwr
      FROM heartbeat_segments
      GROUP BY identity_key
    ),
    kwh_readings AS (
      SELECT
        coalesce(
          nullif(btrim(coalesce(k.lantern_id, d.lantern_id, o_self.lantern_id)), ''),
          nullif(btrim(coalesce(k.eui64, d.eui64, o_self.eui64)), ''),
          nullif(btrim(coalesce(k.node_id, d.node_id, o_self.otbr_id)), ''),
          nullif(btrim(coalesce(k.otbr_id, d.otbr_id, o_self.otbr_id)), '')
        ) AS identity_key,
        k.ts,
        k.kwh_total
      FROM kwh_reports k
      LEFT JOIN devices d
        ON upper(d.eui64) = upper(coalesce(k.eui64, k.node_id, ''))
        OR upper(d.node_id) = upper(coalesce(k.node_id, k.eui64, ''))
      LEFT JOIN otbrs o_self
        ON upper(o_self.eui64) = upper(coalesce(k.eui64, k.node_id, ''))
        OR upper(o_self.otbr_id) = upper(coalesce(k.eui64, k.node_id, ''))
      WHERE k.ts IS NOT NULL
        AND k.ts <= :to
        AND k.kwh_total IS NOT NULL
    ),
    kwh_agg AS (
      SELECT
        r.identity_key,
        greatest(
          coalesce((array_agg(r.kwh_total ORDER BY r.ts DESC) FILTER (WHERE r.ts >= :from AND r.ts <= :to))[1], 0) -
          coalesce((
            SELECT rb.kwh_total
            FROM kwh_readings rb
            WHERE rb.identity_key = r.identity_key
              AND rb.ts < :from
            ORDER BY rb.ts DESC
            LIMIT 1
          ), (array_agg(r.kwh_total ORDER BY r.ts ASC) FILTER (WHERE r.ts >= :from AND r.ts <= :to))[1], 0),
          0
        )::float AS energy_kwh
      FROM kwh_readings r
      WHERE r.ts >= :from AND r.ts <= :to
      GROUP BY r.identity_key
    ),
    final_rows AS (
      SELECT
        :operationDate::date AS operation_date,
        n.identity_key,
        n.lantern_id,
        n.eui64,
        n.node_id,
        n.otbr_id,
        n.group_id,
        n.parlimen,
        n.node_class,
        :from::timestamptz AS window_from,
        :to::timestamptz AS window_to,
        coalesce(h.heartbeat_count, 0) AS heartbeat_count,
        h.first_heartbeat_at,
        h.last_heartbeat_at,
        CASE WHEN n.node_class = 'selmos' THEN h.first_on_at ELSE NULL END AS first_on_at,
        CASE
          WHEN n.node_class <> 'selmos' THEN 'no_data'
          WHEN coalesce(h.heartbeat_count, 0) = 0 THEN 'no_data'
          WHEN upper(coalesce(n.expected_state_snapshot, '')) <> 'ON'
            AND coalesce(n.expected_pwm_snapshot, 0) <= 0 THEN 'no_data'
          WHEN h.first_on_at IS NULL THEN 'never_on'
          WHEN h.first_on_at <= :from::timestamptz + (:switchOnGraceMinutes || ' minutes')::interval THEN 'on_time'
          ELSE 'late_on'
        END AS turn_on_status,
        CASE
          WHEN n.node_class = 'selmos' AND h.first_on_at IS NOT NULL
          THEN greatest(0, extract(epoch from (h.first_on_at - :from::timestamptz)) / 60)::float
          ELSE NULL
        END AS turn_on_delay_minutes,
        h.early_off_at,
        CASE
          WHEN coalesce(h.heartbeat_count, 0) = 0 THEN 'no_data'
          WHEN h.early_off_at IS NOT NULL THEN 'early_off'
          ELSE 'normal'
        END AS early_off_status,
        coalesce(h.early_off_event_count, 0) AS early_off_event_count,
        coalesce(h.reporting_minutes, 0) AS reporting_minutes,
        round((least(coalesce(h.reporting_minutes, 0), 720) / 720 * 100)::numeric, 2)::float AS completeness_pct,
        coalesce(h.online_minutes, 0) AS online_minutes,
        coalesce(h.on_minutes, 0) AS on_minutes,
        coalesce(h.dim_minutes, 0) AS dim_minutes,
        coalesce(h.off_minutes, 0) AS off_minutes,
        coalesce(h.fault_minutes, 0) AS fault_minutes,
        coalesce(h.power_loss_minutes, 0) AS power_loss_minutes,
        coalesce(h.blackout_minutes, 0) AS blackout_minutes,
        coalesce(h.fault_incident_count, 0) AS fault_incident_count,
        coalesce(h.power_loss_incident_count, 0) AS power_loss_incident_count,
        coalesce(h.blackout_incident_count, 0) AS blackout_incident_count,
        CASE
          WHEN coalesce(h.heartbeat_count, 0) = 0 THEN 'no_data'
          WHEN coalesce(h.blackout_minutes, 0) > 0 OR coalesce(h.critical_incident_count, 0) > 0 THEN 'critical'
          WHEN coalesce(h.supply_fault_incident_count, 0) > 0 THEN 'supply_fault'
          WHEN coalesce(h.sensor_fault_incident_count, 0) > 0 THEN 'sensor_fault'
          WHEN coalesce(h.node_fault_incident_count, 0) > 0 THEN 'node_fault'
          WHEN coalesce(h.lantern_fault_incident_count, 0) > 0 THEN 'lantern_fault'
          WHEN coalesce(h.warning_incident_count, 0) > 0 THEN 'warning'
          WHEN coalesce(h.off_minutes, 0) > 30 THEN 'warning'
          ELSE 'normal'
        END AS worst_state,
        h.avg_vrms,
        h.avg_irms,
        h.avg_pwr,
        h.avg_pf,
        h.peak_pwr,
        coalesce(k.energy_kwh, 0) AS energy_kwh,
        n.expected_state_snapshot,
        n.expected_pwm_snapshot,
        now() AS created_at,
        now() AS updated_at
      FROM nodes n
      LEFT JOIN heartbeat_agg h ON h.identity_key = n.identity_key
      LEFT JOIN kwh_agg k ON k.identity_key = n.identity_key
    ),
    upserted AS (
      INSERT INTO night_operation_lantern_daily (
        operation_date,
        identity_key,
        lantern_id,
        eui64,
        node_id,
        otbr_id,
        group_id,
        parlimen,
        node_class,
        window_from,
        window_to,
        heartbeat_count,
        first_heartbeat_at,
        last_heartbeat_at,
        first_on_at,
        turn_on_status,
        turn_on_delay_minutes,
        early_off_at,
        early_off_status,
        early_off_event_count,
        reporting_minutes,
        completeness_pct,
        online_minutes,
        on_minutes,
        dim_minutes,
        off_minutes,
        fault_minutes,
        power_loss_minutes,
        blackout_minutes,
        fault_incident_count,
        power_loss_incident_count,
        blackout_incident_count,
        worst_state,
        avg_vrms,
        avg_irms,
        avg_pwr,
        avg_pf,
        peak_pwr,
        energy_kwh,
        expected_state_snapshot,
        expected_pwm_snapshot,
        created_at,
        updated_at
      )
      SELECT
        operation_date,
        identity_key,
        lantern_id,
        eui64,
        node_id,
        otbr_id,
        group_id,
        parlimen,
        node_class,
        window_from,
        window_to,
        heartbeat_count,
        first_heartbeat_at,
        last_heartbeat_at,
        first_on_at,
        turn_on_status,
        turn_on_delay_minutes,
        early_off_at,
        early_off_status,
        early_off_event_count,
        reporting_minutes,
        completeness_pct,
        online_minutes,
        on_minutes,
        dim_minutes,
        off_minutes,
        fault_minutes,
        power_loss_minutes,
        blackout_minutes,
        fault_incident_count,
        power_loss_incident_count,
        blackout_incident_count,
        worst_state,
        avg_vrms,
        avg_irms,
        avg_pwr,
        avg_pf,
        peak_pwr,
        energy_kwh,
        expected_state_snapshot,
        expected_pwm_snapshot,
        created_at,
        updated_at
      FROM final_rows
      ON CONFLICT (operation_date, identity_key) DO UPDATE SET
        lantern_id = EXCLUDED.lantern_id,
        eui64 = EXCLUDED.eui64,
        node_id = EXCLUDED.node_id,
        otbr_id = EXCLUDED.otbr_id,
        group_id = EXCLUDED.group_id,
        parlimen = EXCLUDED.parlimen,
        node_class = EXCLUDED.node_class,
        window_from = EXCLUDED.window_from,
        window_to = EXCLUDED.window_to,
        heartbeat_count = EXCLUDED.heartbeat_count,
        first_heartbeat_at = EXCLUDED.first_heartbeat_at,
        last_heartbeat_at = EXCLUDED.last_heartbeat_at,
        first_on_at = EXCLUDED.first_on_at,
        turn_on_status = EXCLUDED.turn_on_status,
        turn_on_delay_minutes = EXCLUDED.turn_on_delay_minutes,
        early_off_at = EXCLUDED.early_off_at,
        early_off_status = EXCLUDED.early_off_status,
        early_off_event_count = EXCLUDED.early_off_event_count,
        reporting_minutes = EXCLUDED.reporting_minutes,
        completeness_pct = EXCLUDED.completeness_pct,
        online_minutes = EXCLUDED.online_minutes,
        on_minutes = EXCLUDED.on_minutes,
        dim_minutes = EXCLUDED.dim_minutes,
        off_minutes = EXCLUDED.off_minutes,
        fault_minutes = EXCLUDED.fault_minutes,
        power_loss_minutes = EXCLUDED.power_loss_minutes,
        blackout_minutes = EXCLUDED.blackout_minutes,
        fault_incident_count = EXCLUDED.fault_incident_count,
        power_loss_incident_count = EXCLUDED.power_loss_incident_count,
        blackout_incident_count = EXCLUDED.blackout_incident_count,
        worst_state = EXCLUDED.worst_state,
        avg_vrms = EXCLUDED.avg_vrms,
        avg_irms = EXCLUDED.avg_irms,
        avg_pwr = EXCLUDED.avg_pwr,
        avg_pf = EXCLUDED.avg_pf,
        peak_pwr = EXCLUDED.peak_pwr,
        energy_kwh = EXCLUDED.energy_kwh,
        expected_state_snapshot = coalesce(
          night_operation_lantern_daily.expected_state_snapshot,
          EXCLUDED.expected_state_snapshot
        ),
        expected_pwm_snapshot = coalesce(
          night_operation_lantern_daily.expected_pwm_snapshot,
          EXCLUDED.expected_pwm_snapshot
        ),
        updated_at = now()
      RETURNING worst_state, energy_kwh
    ),
    cleaned AS (
      DELETE FROM night_operation_lantern_daily stale
      WHERE stale.operation_date = :operationDate::date
        AND NOT EXISTS (
          SELECT 1
          FROM final_rows current_row
          WHERE current_row.identity_key = stale.identity_key
        )
      RETURNING stale.id
    )
    SELECT
      count(*)::int AS upserted,
      (SELECT count(*)::int FROM cleaned) AS deleted_stale,
      coalesce(sum(energy_kwh), 0)::float AS total_energy_kwh,
      count(*) FILTER (WHERE worst_state = 'normal')::int AS normal,
      count(*) FILTER (WHERE worst_state = 'warning')::int AS warning,
      -- No under_voltage/unclassified split here: this CTE only RETURNINGs
      -- worst_state, and this pass runs before the V2 replay assigns
      -- night_outcome_rule_id, so the rule is not knowable yet. The split is
      -- reported by getStoredNightSummary, which reads the replayed table.
      count(*) FILTER (WHERE worst_state = 'critical')::int AS critical,
      count(*) FILTER (WHERE worst_state = 'lantern_fault')::int AS lantern_faults,
      count(*) FILTER (WHERE worst_state = 'supply_fault')::int AS supply_fault,
      count(*) FILTER (WHERE worst_state = 'sensor_fault')::int AS sensor_fault,
      count(*) FILTER (WHERE worst_state = 'node_fault')::int AS node_fault,
      count(*) FILTER (WHERE worst_state IN ('critical', 'lantern_fault', 'supply_fault', 'sensor_fault', 'node_fault'))::int AS fault,
      count(*) FILTER (WHERE worst_state IN ('critical', 'supply_fault'))::int AS power_loss,
      count(*) FILTER (WHERE worst_state = 'blackout')::int AS blackout,
      count(*) FILTER (WHERE worst_state = 'no_data')::int AS no_data
    FROM upserted
  `, {
    replacements: {
      operationDate,
      from,
      to,
      powerOnWatts: LANTERN_POWER_ON_WATTS,
      switchOnGraceMinutes: SWITCH_ON_GRACE_MINUTES,
      segmentCapMinutes: HEARTBEAT_SEGMENT_CAP_MINUTES,
      earlyOffFrom,
      earlyOffTo,
    },
    type: QueryTypes.SELECT,
    transaction,
  });

  const summary = rows[0] || {};
  const v2Replay = await replayNightOperationV2ForDate(operationDate, {
    from,
    to,
    transaction,
  });
  const v2Counts = v2Replay.counts || {};
  return {
    operation_date: operationDate,
    window: {
      from: from.toISOString(),
      to: to.toISOString(),
    },
    upserted: Number(summary.upserted || 0),
    deleted_stale: Number(summary.deleted_stale || 0),
    total_energy_kwh: Number(summary.total_energy_kwh || 0),
    classification_authority: v2Replay.classification_authority,
    rule_version: v2Replay.rule_version,
    config_version: v2Replay.config_version,
    classification_replayed_at: v2Replay.replayed_at,
    normal: Number(v2Counts.normal || 0),
    warning: Number(v2Counts.warning || 0),
    pending_confirmation: Number(v2Counts.pending_confirmation || 0),
    incomplete_telemetry: Number(v2Counts.incomplete_telemetry || 0),
    critical: Number(v2Counts.critical || 0),
    lantern_faults: Number(v2Counts.lantern_fault || 0),
    supply_fault: Number(v2Counts.supply_fault || 0),
    sensor_fault: Number(v2Counts.sensor_fault || 0),
    node_fault: Number(v2Counts.node_fault || 0),
    day_burner: Number(v2Counts.day_burner || 0),
    asset_fault: Number(v2Counts.asset_fault || 0),
    fault: Number(v2Counts.critical || 0)
      + Number(v2Counts.blackout || 0)
      + Number(v2Counts.lantern_fault || 0)
      + Number(v2Counts.supply_fault || 0)
      + Number(v2Counts.sensor_fault || 0)
      + Number(v2Counts.node_fault || 0)
      + Number(v2Counts.day_burner || 0)
      + Number(v2Counts.asset_fault || 0),
    power_loss: Number(v2Counts.critical || 0),
    blackout: Number(v2Counts.blackout || 0),
    no_data: Number(v2Counts.no_data || 0),
    rule_counts: v2Replay.rule_counts,
    candidate_rule_counts: v2Replay.candidate_rule_counts,
  };
}
