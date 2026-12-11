import sequelize from '../config/db.js';
import { QueryTypes } from 'sequelize';
import { replayNightOperationV2ForDate } from './nightOperationV2ReplayService.js';
import { DEFAULT_SWITCH_ON_MINUTE, resolveSwitchWindow } from './nodeSwitchWindowService.js';
import { replacedKeysForNight } from './replacedRegisterEntries.js';
import { LAMP_DARK_BELOW_W } from './engineLampBand.js';

const MY_TIMEZONE = 'Asia/Kuala_Lumpur';
const HEARTBEAT_SEGMENT_CAP_MINUTES = Number(
  process.env.NIGHT_DAILY_HEARTBEAT_SEGMENT_CAP_MINUTES || 30,
);
const SWITCH_ON_GRACE_MINUTES = Math.max(
  0,
  Number(process.env.NIGHT_SWITCH_ON_GRACE_MINUTES || 120),
);
// An S3 lamp counts as switched on from this reading power -- the engine's
// lamp band (engineLampBand.js; below it the lamp is "not lighting"). S3 nodes
// draw 2-14 W while dark and send the dim output as a 0/1 bit, so the generic
// "any power, or a dim level" test below would call a dark S3 lantern lit.
// Until 23 Oct this read the retired V2 engine's setting.
const S3_LIT_WATTS = LAMP_DARK_BELOW_W;

/*
 * When each non-SELMOS (S3 / FTD) lantern was due to switch on this night: its
 * own time profile's first lit stage (nodeSwitchWindowService, the lookup the
 * rule engine and the switch-on carry-over use), on the evening that opens the
 * night. A profile that never lights the lamp gives no time, and the lantern
 * is not judged on switch-on. Until 2026-10-05 switch-on was computed for
 * SELMOS lanterns only, so once SELMOS stopped every lantern read "No data".
 */
async function expectedSwitchOnTimes(operationDate, transaction) {
  const nodes = await sequelize.query(
    `
    SELECT DISTINCT ON (identity_key) identity_key, lantern_id, eui64, node_id, group_id
    FROM (
      SELECT coalesce(nullif(btrim(lantern_id), ''), nullif(btrim(eui64), ''), nullif(btrim(node_id), '')) AS identity_key,
        lantern_id, eui64, node_id, group_id
      FROM devices
      UNION ALL
      SELECT coalesce(nullif(btrim(lantern_id), ''), nullif(btrim(eui64), ''), nullif(btrim(otbr_id), '')) AS identity_key,
        lantern_id, eui64, otbr_id AS node_id, group_id
      FROM otbrs
    ) catalog
    WHERE identity_key IS NOT NULL
  `,
    { type: QueryTypes.SELECT, transaction },
  );
  const evening = addDaysToMalaysiaDate(operationDate, -1);
  const times = [];
  for (const node of nodes) {
    const window = await resolveSwitchWindow(String(node.identity_key).trim().toUpperCase(), {
      eui64: node.eui64 || null,
      lantern_id: node.lantern_id || null,
      node_id: node.node_id || null,
      group_id: node.group_id || null,
    });
    const onMinute = Number(window?.onMinute);
    if (window?.onMinute === null || window?.onMinute === undefined || !Number.isFinite(onMinute))
      continue;
    // An evening switch-on falls on the evening's date, an after-midnight one
    // on the morning's.
    const date = onMinute >= 12 * 60 ? evening : operationDate;
    const at = new Date(Date.parse(`${date}T00:00:00+08:00`) + onMinute * 60 * 1000);
    // The morning switch-off bounds early off: a cut after it is the schedule.
    const offMinute = Number(window?.offMinute);
    const offAt =
      window?.offMinute !== null &&
      window?.offMinute !== undefined &&
      Number.isFinite(offMinute) &&
      offMinute < 12 * 60
        ? new Date(
            Date.parse(`${operationDate}T00:00:00+08:00`) + offMinute * 60 * 1000,
          ).toISOString()
        : null;
    times.push({
      identity_key: node.identity_key,
      expected_on_at: at.toISOString(),
      expected_off_at: offAt,
    });
  }
  return times;
}

function malaysiaDateParts(date = new Date()) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: MY_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .formatToParts(date)
    .reduce((acc, part) => {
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
  return formatMalaysiaDate(new Date(base.getTime() + days * 24 * 60 * 60 * 1000));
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

export async function generateNightOperationDailyForDate(
  operationDate,
  { transaction = null } = {},
) {
  const { from, to } = nightWindowForOperationDate(operationDate);
  const earlyOffFrom = new Date(`${operationDate}T05:00:00.000+08:00`);
  const earlyOffTo = new Date(`${operationDate}T07:00:00.000+08:00`);
  const switchOnTimes = await expectedSwitchOnTimes(operationDate, transaction);
  // Entries replaced on their pole and already silent that night are not
  // lanterns of the night, as on the live and Historical maps (10 Nov).
  const replacedKeys = await replacedKeysForNight(from);

  const rows = await sequelize.query(
    `
    WITH switch_on AS (
      SELECT identity_key, expected_on_at, expected_off_at
      FROM jsonb_to_recordset(CAST(:switchOn AS jsonb)) AS s(identity_key text, expected_on_at timestamptz, expected_off_at timestamptz)
    ),
    node_catalog AS (
      SELECT
        coalesce(nullif(btrim(d.lantern_id), ''), nullif(btrim(d.eui64), ''), nullif(btrim(d.node_id), '')) AS identity_key,
        d.lantern_id,
        d.eui64,
        d.node_id,
        d.otbr_id,
        d.group_id,
        coalesce(nullif(btrim(d.parlimen), ''), o.parlimen, '') AS parlimen,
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
      -- A gateway is a lantern only when one is registered on it (otbr-876164
      -- is RND TESTING 01). The S3 gateways are stored as NODE_OTBR too, by
      -- the Kafka consumer and the node adoption service, with no lantern_id;
      -- counted as lanterns, a site's own gateway went into early off with
      -- the lanterns it lost power alongside (s3-gw-01 and s3-gw-48, 7 Oct).
      WHERE o.otbr_type = 'NODE_OTBR'
        AND nullif(btrim(coalesce(o.lantern_id, '')), '') IS NOT NULL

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
        AND NOT (
          upper(identity_key) IN (:replacedKeys)
          OR upper(coalesce(node_id, '')) IN (:replacedKeys)
          OR upper(coalesce(eui64, '')) IN (:replacedKeys)
        )
      ORDER BY upper(identity_key), node_class
    ),
    -- Node identity -> its alias keys (identity_key, node_id, eui64), to match
    -- canonical rows and rule events by plain equality (a hash join).
    node_keys AS (
      SELECT DISTINCT ON (k.key)
        k.key,
        n.identity_key,
        least(:earlyOffTo::timestamptz, coalesce(so.expected_off_at, :earlyOffTo::timestamptz)) AS cut_until
      FROM nodes n
      CROSS JOIN LATERAL (VALUES
        (upper(nullif(btrim(coalesce(n.identity_key, '')), ''))),
        (upper(nullif(btrim(coalesce(n.node_id, '')), ''))),
        (upper(nullif(btrim(coalesce(n.eui64, '')), '')))
      ) AS k(key)
      LEFT JOIN switch_on so ON so.identity_key = n.identity_key
      WHERE k.key IS NOT NULL
      ORDER BY k.key, n.identity_key
    ),
    /*
     * A node's heartbeats in the legacy table, matched by plain equality on its
     * keys (7 Dec 2026). The same rule as before -- a heartbeat whose node_id is
     * the node's node_id or eui64, or for a gateway lantern its otbr_id, or
     * whose otbr_id is that gateway's -- but no longer one OR condition per
     * pair of rows, which Postgres can only test by comparing every node with
     * every heartbeat of the night (~38k x ~160k): the morning passes took
     * ~1 h 50 m each on that alone. A pair matched twice still counts once.
     */
    legacy_node_keys AS (
      SELECT DISTINCT n.identity_key, k.key, k.on_otbr
      FROM nodes n
      CROSS JOIN LATERAL (VALUES
        (upper(coalesce(n.node_id, '')), false),
        (upper(coalesce(n.eui64, '')), false),
        (CASE WHEN n.node_class = 'node-otbr' THEN upper(coalesce(n.otbr_id, '')) END, false),
        (CASE WHEN n.node_class = 'node-otbr' THEN upper(coalesce(n.otbr_id, '')) END, true)
      ) AS k(key, on_otbr)
      WHERE k.key IS NOT NULL
    ),
    legacy_night_heartbeats AS MATERIALIZED (
      SELECT
        h.id,
        upper(coalesce(h.node_id, '')) AS node_key,
        upper(coalesce(h.otbr_id, '')) AS otbr_key,
        h.created_at,
        h.ack_code,
        h.vrms,
        h.irms,
        h.pwr,
        h.pf,
        h.dim_ctrl,
        h.ac_status,
        h.dc_status,
        h.gps_timefix,
        h.zcd,
        h.vsensor
      FROM heartbeats h
      WHERE h.created_at >= :from
        AND h.created_at <= :to
    ),
    legacy_pairs AS (
      SELECT k.identity_key, h.id
      FROM legacy_node_keys k
      JOIN legacy_night_heartbeats h ON h.node_key = k.key
      WHERE NOT k.on_otbr
      UNION
      SELECT k.identity_key, h.id
      FROM legacy_node_keys k
      JOIN legacy_night_heartbeats h ON h.otbr_key = k.key
      WHERE k.on_otbr
    ),
    legacy_heartbeat_source AS (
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
      FROM legacy_pairs p
      JOIN nodes n ON n.identity_key = p.identity_key
      JOIN legacy_night_heartbeats h ON h.id = p.id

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
    /*
     * Per-node fallback to the canonical (Kafka gateway) stream, mirroring
     * the V2 replay's: a node whose readings never reached the legacy tables
     * above is read from canonical_node_observations instead. The legacy
     * heartbeats table gets a node's readings only once it owns a devices
     * row, so on 6 Oct the 106 lanterns of s3-gw-48 / s3-gw-46 (moved to
     * devices that morning) and 9D7F, 0148 and 7470 (never moved) were
     * classified by the replay yet recorded with no readings at all: switch-on
     * "No data", absent from reporting, coverage and every count. A node with
     * legacy rows keeps them -- device-owned nodes are written to both from
     * the same message, and counting both would double every reading.
     */
    canonical_heartbeat_window AS MATERIALIZED (
      SELECT upper(identity_key) AS key, source_timestamp, canonical_payload AS p
      FROM canonical_node_observations
      WHERE data_source = 'CANONICAL_HEARTBEAT_V1'
        AND source_timestamp >= :from
        AND source_timestamp <= :to
    ),
    legacy_identities AS (
      SELECT DISTINCT identity_key FROM legacy_heartbeat_source
    ),
    canonical_heartbeat_source AS (
      SELECT
        nk.identity_key,
        n.node_class,
        c.source_timestamp AS created_at,
        upper(coalesce(c.p->>'ack_code_raw', '')) AS ack_code,
        CASE WHEN pg_input_is_valid(c.p->>'vrms', 'float8') THEN (c.p->>'vrms')::float8 END AS vrms,
        CASE WHEN pg_input_is_valid(c.p->>'irms', 'float8') THEN (c.p->>'irms')::float8 END AS irms,
        CASE WHEN pg_input_is_valid(c.p->>'power_w', 'float8') THEN (c.p->>'power_w')::float8 END AS pwr,
        CASE WHEN pg_input_is_valid(c.p->>'pf', 'float8') THEN (c.p->>'pf')::float8 END AS pf,
        (CASE WHEN pg_input_is_valid(c.p->>'dim_ctrl', 'float8') THEN (c.p->>'dim_ctrl')::float8 END)::int AS brightness,
        (CASE WHEN pg_input_is_valid(c.p->>'ac_status', 'float8') THEN (c.p->>'ac_status')::float8 END)::int AS ac_status,
        CASE WHEN pg_input_is_valid(c.p->>'dc_v', 'float8') THEN (c.p->>'dc_v')::float8 END AS dc_status,
        (CASE WHEN pg_input_is_valid(c.p->>'gps_timefix', 'float8') THEN (c.p->>'gps_timefix')::float8 END)::int AS gps_timefix,
        (CASE WHEN pg_input_is_valid(c.p->>'zcd', 'float8') THEN (c.p->>'zcd')::float8 END)::int AS zcd,
        CASE WHEN pg_input_is_valid(c.p->>'vsensor', 'float8') THEN (c.p->>'vsensor')::float8 END AS vsensor,
        NULL::text AS selmos_final_status,
        n.expected_state_snapshot,
        n.expected_pwm_snapshot,
        'canonical'::text AS data_origin
      FROM canonical_heartbeat_window c
      JOIN node_keys nk ON nk.key = c.key
      JOIN nodes n ON n.identity_key = nk.identity_key
      WHERE NOT EXISTS (SELECT 1 FROM legacy_identities li WHERE li.identity_key = nk.identity_key)
    ),
    heartbeat_source AS (
      SELECT *, 'legacy'::text AS data_origin FROM legacy_heartbeat_source
      UNION ALL
      SELECT * FROM canonical_heartbeat_source
    ),
    -- Canonical-fallback nodes without a timetable of their own (no devices
    -- row, so expectedSwitchOnTimes never saw them) are judged against the
    -- default switch-on, like any S3 lantern without a profile.
    switch_on_all AS (
      SELECT identity_key, expected_on_at, expected_off_at FROM switch_on
      UNION ALL
      SELECT DISTINCT c.identity_key, :defaultSwitchOnAt::timestamptz, NULL::timestamptz
      FROM canonical_heartbeat_source c
      WHERE NOT EXISTS (SELECT 1 FROM switch_on so WHERE so.identity_key = c.identity_key)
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
          -- Lit from the engine's 15 W; DIM is a lit lamp at a reduced level.
          -- Until 23 Oct any reading above 0 W under a 10 W line was 'dim': a
          -- dark lamp's standby draw counted as lit.
          WHEN coalesce(pwr, 0) >= :lampLitFromWatts AND coalesce(brightness, 0) > 0 AND coalesce(brightness, 0) < 100 THEN 'dim'
          WHEN coalesce(pwr, 0) >= :lampLitFromWatts THEN 'on'
          ELSE 'off'
        END AS state,
        lead(created_at) OVER (PARTITION BY identity_key ORDER BY created_at) AS next_at
      FROM heartbeat_with_previous
    ),
    -- S3 / FTD: the first reading at less than lamp power after the switch-on
    -- grace. "Late" needs this evidence: a lantern first HEARD lit after the
    -- grace may simply not have been heard earlier -- on 1 Oct s3-gw-55
    -- delivered a third of its usual readings 20:00-21:30, and 47 of the 50
    -- lanterns that read "late" had sent nothing at all before their first lit
    -- reading.
    dark_after_grace AS (
      SELECT hc.identity_key, min(hc.created_at) AS first_dark_after_grace_at
      FROM heartbeat_classified hc
      JOIN switch_on_all so ON so.identity_key = hc.identity_key
      WHERE coalesce(hc.pwr, 0) < :litWatts
        AND hc.created_at >= so.expected_on_at + (:switchOnGraceMinutes || ' minutes')::interval
      GROUP BY hc.identity_key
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
        bool_or(data_origin = 'canonical') AS from_canonical,
        min(created_at) AS first_heartbeat_at,
        min(created_at) FILTER (WHERE state IN ('on', 'dim')) AS first_on_at,
        min(created_at) FILTER (WHERE coalesce(pwr, 0) >= :litWatts) AS first_lit_at,
        -- The onset, as the event count below: a lantern still reporting the
        -- power loss it went into before 05:00 is not an early off.
        min(created_at) FILTER (
          WHERE is_confirmed_critical_onset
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
    -- Early off: every lantern whose power cut BEGAN between 05:00 and its
    -- switch-off (07:00 unless its own timetable says earlier), +1 per
    -- lantern. A cut already standing at 05:00 is not an early off (user rule,
    -- 7 Oct, replacing the 6 Oct "standing counts too"): BF1C, cut at 02:41
    -- and still out, belongs to the night, not to the morning, which is also
    -- how the historical 05:00 and 06:00 hours treat it. A new cut inside the
    -- window still counts when an earlier one had cleared. It is read from the
    -- power-cut faults the V2 engine raised
    -- from the canonical heartbeats -- R12 power loss (an explicit E2, or
    -- mains below 120 V with ZCD = 0, only while the timetable says ON) and
    -- R13 area blackout -- which is exactly what the historical map shows.
    -- An explicit E2 inside the window counts too: the engine's stale gate
    -- can drop an E2 that arrives late (canonical-e2-dropped-as-stale).
    --
    -- It used to read only E2s in the legacy heartbeats table, which a node
    -- has only once it owns a devices row. On 6 Oct the historical map showed
    -- RND TESTING 01-03 cut since the 19:00 switch-on and 9D7F cut at 06:57,
    -- and early off read 0. Device-owned nodes appear in both sources, so
    -- final_rows combines them with least()/greatest(), never adds them.
    -- Both sliced by time first, on (rule_id, occurred_at) and
    -- (data_source, source_timestamp): joined to the node keys before that,
    -- the planner probed per key and a trial was cancelled after 3 minutes.
    -- Faults from 2 h before the window opens, so a timetable that switches
    -- on before 19:00 is covered; an R12 is only ever raised while ON.
    -- The 2 h lookback stays: it is what shows a lantern was already cut.
    power_cut_transitions AS MATERIALIZED (
      SELECT upper(identity_key) AS key, occurred_at AS at, id, transition
      FROM streetlight_rule_events
      WHERE rule_id IN ('R12', 'R13')
        AND occurred_at >= :from::timestamptz - interval '2 hours'
        AND occurred_at < :earlyOffTo
    ),
    explicit_power_cuts AS MATERIALIZED (
      SELECT upper(identity_key) AS key, source_timestamp AS at
      FROM canonical_node_observations
      WHERE data_source = 'CANONICAL_HEARTBEAT_V1'
        AND source_timestamp >= :earlyOffFrom
        AND source_timestamp < :earlyOffTo
        AND upper(coalesce(canonical_payload->>'ack_code_raw', '')) = 'E2'
    ),
    -- An activation begins a cut unless the lantern was already in one: the
    -- previous power-cut transition was an activation, or an R12/R13 swap,
    -- which the engine writes as RESOLVED_REPLACED then ACTIVATED at the same
    -- instant (ordered by id, as the historical map orders them).
    power_cut_onsets AS (
      SELECT key, at
      FROM (
        SELECT key, at, transition,
          lag(transition) OVER w AS previous_transition,
          lag(at) OVER w AS previous_at
        FROM power_cut_transitions
        WINDOW w AS (PARTITION BY key ORDER BY at, id)
      ) t
      WHERE transition = 'ACTIVATED'
        AND NOT coalesce(
          previous_transition = 'ACTIVATED'
            OR (previous_transition = 'RESOLVED_REPLACED' AND previous_at = at),
          false
        )
    ),
    -- An E2 begins a cut only on a lantern that was not already cut.
    explicit_power_cut_onsets AS (
      SELECT x.key, x.at
      FROM explicit_power_cuts x
      WHERE coalesce((
        SELECT t.transition
        FROM power_cut_transitions t
        WHERE t.key = x.key AND t.at <= x.at
        ORDER BY t.at DESC, t.id DESC
        LIMIT 1
      ), '') <> 'ACTIVATED'
    ),
    power_cut_evidence AS (
      SELECT nk.identity_key, o.at, false AS is_e2, nk.cut_until
      FROM power_cut_onsets o
      JOIN node_keys nk ON nk.key = o.key
      UNION ALL
      SELECT nk.identity_key, x.at, true, nk.cut_until
      FROM explicit_power_cut_onsets x
      JOIN node_keys nk ON nk.key = x.key
    ),
    canonical_early_off AS (
      SELECT
        identity_key,
        min(at) AS early_off_at,
        -- One cut usually shows as both its E2 and the R12 it raised.
        greatest(
          count(*) FILTER (WHERE NOT is_e2),
          CASE WHEN bool_or(is_e2) THEN 1 ELSE 0 END
        )::int AS early_off_event_count
      FROM power_cut_evidence
      -- Inside the window, which ends at the lantern's own switch-off: one
      -- whose switch-off is before 05:00 is off on schedule.
      WHERE at >= :earlyOffFrom AND at < cut_until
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
        -- SELMOS: as before. S3 / FTD: the first reading at lamp power
        -- (S3_LIT_WATTS) against the lantern's own switch-on time.
        CASE WHEN sp.selmos_path THEN h.first_on_at ELSE h.first_lit_at END AS first_on_at,
        CASE
          WHEN sp.selmos_path THEN :from::timestamptz
          ELSE so.expected_on_at
        END AS expected_on_at,
        CASE
          WHEN sp.selmos_path THEN (CASE
            WHEN coalesce(h.heartbeat_count, 0) = 0 THEN 'no_data'
            WHEN upper(coalesce(n.expected_state_snapshot, '')) <> 'ON'
              AND coalesce(n.expected_pwm_snapshot, 0) <= 0 THEN 'no_data'
            WHEN h.first_on_at IS NULL THEN 'never_on'
            WHEN h.first_on_at <= :from::timestamptz + (:switchOnGraceMinutes || ' minutes')::interval THEN 'on_time'
            ELSE 'late_on'
          END)
          WHEN coalesce(h.heartbeat_count, 0) = 0 THEN 'no_data'
          WHEN so.expected_on_at IS NULL THEN 'no_data'
          WHEN h.first_lit_at IS NULL THEN 'never_on'
          WHEN h.first_lit_at <= so.expected_on_at + (:switchOnGraceMinutes || ' minutes')::interval THEN 'on_time'
          -- Seen dark after the grace, then lit: late.
          WHEN dg.first_dark_after_grace_at < h.first_lit_at THEN 'late_on'
          -- First heard after the grace, and already lit: nothing shows it
          -- was ever dark, so it is not called late.
          ELSE 'on_time'
        END AS turn_on_status,
        CASE
          WHEN sp.selmos_path AND h.first_on_at IS NOT NULL
          THEN greatest(0, extract(epoch from (h.first_on_at - :from::timestamptz)) / 60)::float
          -- Only where the time is known: lit within the grace, or seen dark
          -- after it. First heard late and already lit, the delay is unknown.
          WHEN NOT sp.selmos_path AND h.first_lit_at IS NOT NULL AND so.expected_on_at IS NOT NULL
            AND (h.first_lit_at <= so.expected_on_at + (:switchOnGraceMinutes || ' minutes')::interval
              OR dg.first_dark_after_grace_at < h.first_lit_at)
          THEN greatest(0, extract(epoch from (h.first_lit_at - so.expected_on_at)) / 60)::float
          ELSE NULL
        END AS turn_on_delay_minutes,
        least(h.early_off_at, ceo.early_off_at) AS early_off_at,
        CASE
          -- A cut is evidence on its own, even from a node with no other
          -- reading this pipeline can see (canonical_early_off).
          WHEN least(h.early_off_at, ceo.early_off_at) IS NOT NULL THEN 'early_off'
          WHEN coalesce(h.heartbeat_count, 0) = 0 THEN 'no_data'
          ELSE 'normal'
        END AS early_off_status,
        greatest(coalesce(h.early_off_event_count, 0), coalesce(ceo.early_off_event_count, 0)) AS early_off_event_count,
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
      LEFT JOIN switch_on_all so ON so.identity_key = n.identity_key
      -- The SELMOS switch-on rule only for readings that came from SELMOS; a
      -- selmos-class node read from the canonical stream is an S3 lantern.
      CROSS JOIN LATERAL (
        SELECT (n.node_class = 'selmos' AND NOT coalesce(h.from_canonical, false)) AS selmos_path
      ) sp
      LEFT JOIN dark_after_grace dg ON dg.identity_key = n.identity_key
      LEFT JOIN canonical_early_off ceo ON ceo.identity_key = n.identity_key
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
        expected_on_at,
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
        expected_on_at,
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
        expected_on_at = EXCLUDED.expected_on_at,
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
        -- Keep a replayed verdict until the replay below rewrites it. That
        -- replay takes ~50 min; when a restart killed it, this line had
        -- already put the pre-rule worst_state back while the rule columns
        -- kept the earlier replay's, and the night read Lantern 0 / Node 0
        -- (26 Oct: 6 R08 and 543 R17 stored as warning/normal).
        worst_state = CASE
          WHEN night_operation_lantern_daily.classification_replayed_at IS NULL
            THEN EXCLUDED.worst_state
          ELSE night_operation_lantern_daily.worst_state
        END,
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
  `,
    {
      replacements: {
        operationDate,
        from,
        to,
        // Lit from the engine's 15 W (engineLampBand.js), not a line of its own.
        lampLitFromWatts: LAMP_DARK_BELOW_W,
        litWatts: S3_LIT_WATTS,
        defaultSwitchOnAt: new Date(
          Date.parse(`${addDaysToMalaysiaDate(operationDate, -1)}T00:00:00+08:00`) +
            DEFAULT_SWITCH_ON_MINUTE * 60 * 1000,
        ),
        switchOn: JSON.stringify(switchOnTimes),
        switchOnGraceMinutes: SWITCH_ON_GRACE_MINUTES,
        segmentCapMinutes: HEARTBEAT_SEGMENT_CAP_MINUTES,
        earlyOffFrom,
        earlyOffTo,
        // Never an empty IN (): '' matches no identity.
        replacedKeys: replacedKeys.length ? replacedKeys : [''],
      },
      type: QueryTypes.SELECT,
      transaction,
    },
  );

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
    fault:
      Number(v2Counts.critical || 0) +
      Number(v2Counts.blackout || 0) +
      Number(v2Counts.lantern_fault || 0) +
      Number(v2Counts.supply_fault || 0) +
      Number(v2Counts.sensor_fault || 0) +
      Number(v2Counts.node_fault || 0) +
      Number(v2Counts.day_burner || 0) +
      Number(v2Counts.asset_fault || 0),
    power_loss: Number(v2Counts.critical || 0),
    blackout: Number(v2Counts.blackout || 0),
    no_data: Number(v2Counts.no_data || 0),
    rule_counts: v2Replay.rule_counts,
    candidate_rule_counts: v2Replay.candidate_rule_counts,
  };
}
