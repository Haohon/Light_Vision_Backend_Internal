import sequelize from '../config/db.js';
import { QueryTypes } from 'sequelize';
import {
  controllerOutputsAt,
  controllerOutputsKey,
  isControllerHoldingLampOff,
} from '../services/lampFaultNodeOutputs.js';
import { operatingStatesAt } from '../services/lanternStateService.js';
import { isLitByPower } from '../services/engineLampBand.js';
import { historicalWindowOf } from '../utils/historicalWindow.js';

/*
|--------------------------------------------------------------------------
| Historical Lantern Snapshot
|--------------------------------------------------------------------------
| "What did this street look like at 23:00 last night?"
|
| The historical issue map only carries lanterns that raised a Rule Engine V2
| fault, so a zoomed-in street looks empty on a healthy night and a faulted
| lantern has nothing to show beyond its rule.  This endpoint returns every
| lantern inside the viewport together with the LAST heartbeat it sent inside
| the selected hour window (e.g. a fault at 23:00 whose final reading landed at
| 23:50 keeps that 23:50 reading), so the map can draw 3D lanterns in their
| historical state and open real telemetry for the hour being reviewed.
|--------------------------------------------------------------------------
*/

const MY_TZ = 'Asia/Kuala_Lumpur';
const MAX_LANTERNS = 4000;

const FAULT_RULE_IDS = Object.freeze([
  'R04',
  'R05',
  'R06',
  'R07',
  'R08',
  'R09',
  'R10',
  'R11',
  'R12',
  'R13',
  'R14',
  'R15',
  'R16',
  'R17',
  'R18',
  'R19',
  'R20',
  'R21',
  'R22',
]);

// Same mapping the historical issue map uses, so a lantern keeps one colour
// across the dots, the 3D model and the details panel.
const RULE_STATES = Object.freeze({
  R04: 'DAY_BURNER',
  R05: 'SENSOR_FAULT',
  R06: 'NODE_FAULT',
  R07: 'SENSOR_FAULT',
  R08: 'LANTERN_FAULT',
  R09: 'LANTERN_FAULT',
  R10: 'SUPPLY_FAULT',
  R11: 'SUPPLY_FAULT',
  R12: 'CRITICAL',
  R13: 'BLACKOUT',
  R14: 'ASSET_FAULT',
  R15: 'SUPPLY_FAULT',
  R16: 'INCOMPLETE_TELEMETRY',
  // The node's relay (user rule 2026-10-13: a fault judged the node's is
  // never called a lantern fault). R08 is the node's too while the
  // controller holds the lamp off: see withControllerOutputs.
  R18: 'NODE_FAULT',
  R17: 'NODE_FAULT',
  // Node Degraded (27 Oct): the node reports a failed command, the lamp obeyed.
  R21: 'NODE_FAULT',
  R22: 'NODE_FAULT',
});

const RULE_LABELS = Object.freeze({
  R04: 'Day burning',
  R05: 'AC voltage sensor fault',
  R06: 'GPS time failure',
  R07: 'ZCD sensor fault',
  R08: 'Commanded ON, drew 0.00W',
  R09: 'Commanded DIM, drew 0.00W',
  R10: 'Low supply voltage',
  R11: 'High supply voltage',
  R12: 'Power loss',
  R13: 'Blackout',
  R14: 'Pole leaning / impact',
  R15: 'Unstable supply / flicker',
  R16: 'Incomplete telemetry',
  R18: 'Relay stuck closed (commanded OFF, still drawing load)',
  R17: 'Controller not switching on (commanded ON, output held OFF)',
  R21: 'Node degraded (ON reported failed, lamp lit)',
  R22: 'Node degraded (OFF reported failed, lamp off)',
});

const isIsoDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '').trim());

const shiftIsoDate = (dateText, days) => {
  const base = new Date(`${dateText}T00:00:00.000+08:00`);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: MY_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(base.getTime() + days * 86400000));
};

const cleanParliament = (value) => {
  const text = String(value || '')
    .trim()
    .replace(/^P\.?\s*\d+\s*/i, '')
    .replace(/^parlimen\s+/i, '')
    .trim();
  return text || 'Unknown';
};

const number = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const iso = (value) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

/**
 * The hour the operator scrubbed to, clamped to "now" so the newest hour shows
 * data up to the present instead of an empty future window.
 */
// A whole hour, or a 15- or 30-minute window inside it (utils/historicalWindow.js).
function hourWindow(dateText, hour, now = new Date(), { minute = 0, span = 60 } = {}) {
  const hourInt = Math.trunc(Number(hour));
  if (!Number.isFinite(hourInt) || hourInt < 0 || hourInt > 23) return null;
  // Hours 00:00-06:59 belong to the operation night that started the day before.
  const hourDate = hourInt >= 7 ? dateText : shiftIsoDate(dateText, 1);
  const from = new Date(
    `${hourDate}T${String(hourInt).padStart(2, '0')}:${String(span < 60 ? minute : 0).padStart(2, '0')}:00.000+08:00`,
  );
  const to = new Date(from.getTime() + span * 60_000 - 1);
  if (!Number.isFinite(from.getTime())) return null;
  if (from > now) return { from, to, isFuture: true };
  return { from, to: to < now ? to : now, isFuture: false };
}

/**
 * Derive the display state from the last reading of the window. A fault is the
 * rule engine's, stored with the reading; otherwise the reading says ON / DIM /
 * OFF by the engine's lamp band (engineLampBand.js), and a lantern that never
 * reported in the window is OFFLINE for that hour. Until 23 Oct this judged a
 * supply fault from the raw voltage on lines of its own (180 / 260 V; the
 * engine's are 206 / 260 V), called a lamp lit from 10 W and any reading above
 * 0 W "DIM".
 */
function deriveState(row) {
  const raw = String(row.raw_status || '')
    .trim()
    .toLowerCase();
  const final = String(row.final_status || '')
    .trim()
    .toLowerCase();

  if (!row.reported_at) return 'OFFLINE';
  if (raw === 'power_loss' || final === 'cut') return 'CRITICAL';
  if (raw === 'supply_fault') return 'SUPPLY_FAULT';
  if (raw === 'faulty' || final === 'fault') return 'LANTERN_FAULT';

  const power = number(row.pwr);
  const dim = number(row.dim);
  if (raw === 'off') return 'OFF';
  if (power !== null) {
    if (isLitByPower(power)) return dim !== null && dim > 0 && dim < 100 ? 'DIM' : 'ON';
    return 'OFF';
  }
  if (raw === 'on') return dim !== null && dim > 0 && dim < 100 ? 'DIM' : 'ON';
  return 'UNKNOWN';
}

async function loadViewportLanterns({ south, north, west, east, parlimen }) {
  const parlimenFilter = parlimen
    ? "AND upper(regexp_replace(btrim(coalesce(parlimen, '')), '^(P\\.?\\s*[0-9]+\\s*|PARLIMEN\\s+)', '', 'i')) = upper(:parlimen)"
    : '';

  return sequelize.query(
    `
    WITH candidates AS (
      SELECT
        s.node_id AS identity_key,
        coalesce(nullif(btrim(s.lantern_id), ''), s.node_id) AS lantern_id,
        s.node_id,
        '' AS eui64,
        coalesce(nullif(btrim(s.street_code), ''), '') AS group_id,
        coalesce(nullif(btrim(s.parliament), ''), '') AS parlimen,
        coalesce(s.pole_id, '') AS pole_id,
        s.lat,
        s.lon,
        'selmos' AS node_class
      FROM selmos_node_statuses s
      WHERE s.lat BETWEEN :south AND :north
        AND s.lon BETWEEN :west AND :east

      UNION ALL

      SELECT
        coalesce(nullif(btrim(d.lantern_id), ''), nullif(btrim(d.node_id), ''), d.eui64) AS identity_key,
        coalesce(nullif(btrim(d.lantern_id), ''), d.node_id, d.eui64) AS lantern_id,
        coalesce(d.node_id, '') AS node_id,
        coalesce(d.eui64, '') AS eui64,
        coalesce(nullif(btrim(d.group_id), ''), '') AS group_id,
        coalesce(nullif(btrim(d.parlimen), ''), nullif(btrim(o.parlimen), ''), '') AS parlimen,
        '' AS pole_id,
        d.lat,
        d.lon,
        's5' AS node_class
      FROM devices d
      LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
      WHERE d.lat BETWEEN :south AND :north
        AND d.lon BETWEEN :west AND :east
    )
    SELECT DISTINCT ON (identity_key) *
    FROM candidates
    WHERE identity_key IS NOT NULL
      AND btrim(identity_key) <> ''
      ${parlimenFilter}
    ORDER BY identity_key, node_class
    LIMIT ${MAX_LANTERNS + 1}
  `,
    {
      replacements: { south, north, west, east, parlimen: parlimen || '' },
      type: QueryTypes.SELECT,
    },
  );
}

/** Last selmos reading per node inside the window. */
async function loadSelmosHeartbeats(nodeIds, from, to) {
  if (!nodeIds.length) return [];
  return sequelize.query(
    `
    SELECT DISTINCT ON (h.node_id)
      h.node_id,
      h.refresh_time AS reported_at,
      h.raw_reported_at,
      h.status AS raw_status,
      h.final_status,
      h.secondary_status,
      h.ack_code,
      coalesce(h.vrms, h.voltage) AS vrms,
      coalesce(h.irms, h.current) AS irms,
      coalesce(h.pwr, h.active_power) AS pwr,
      h.pf,
      coalesce(h.dim_ctrl, h.dim) AS dim,
      h.on_ctrl,
      h.off_ctrl,
      h.lamp_ctrl,
      h.ctrl_mode
    FROM selmos_heartbeats h
    WHERE h.node_id IN (:node_ids)
      AND h.refresh_time >= :from
      AND h.refresh_time <= :to
    ORDER BY h.node_id, h.refresh_time DESC
  `,
    {
      replacements: { node_ids: nodeIds, from, to },
      type: QueryTypes.SELECT,
    },
  );
}

/** Last S5/OTBR reading per node inside the window. */
async function loadNativeHeartbeats(nodeIds, from, to) {
  if (!nodeIds.length) return [];
  return sequelize.query(
    `
    SELECT DISTINCT ON (h.node_id)
      h.node_id,
      h.created_at AS reported_at,
      h.ack_code,
      h.vrms,
      h.irms,
      h.pwr,
      h.pf,
      h.dim_ctrl AS dim,
      h.on_ctrl,
      h.off_ctrl,
      h.lamp_ctrl,
      h.ctrl_mode,
      h.ac_status,
      h.gps_timefix,
      h.zcd
    FROM heartbeats h
    WHERE h.node_id IN (:node_ids)
      AND h.created_at >= :from
      AND h.created_at <= :to
    ORDER BY h.node_id, h.created_at DESC
  `,
    {
      replacements: { node_ids: nodeIds, from, to },
      type: QueryTypes.SELECT,
    },
  );
}

/**
 * Confirmed V2 fault outcomes still open at the end of the window. Bounded to a
 * 30-day lookback so the scan stays cheap; a fault older than that is stale
 * enough that the hour's own reading describes the lantern better.
 */
const FAULT_LOOKBACK_DAYS = 30;

async function loadWindowFaults(from, to) {
  const lookbackFrom = new Date(to.getTime() - FAULT_LOOKBACK_DAYS * 86400000);
  const rows = await sequelize.query(
    `
    SELECT DISTINCT ON (e.identity_key)
      e.identity_key,
      e.rule_id,
      e.transition,
      e.occurred_at
    FROM streetlight_rule_events e
    WHERE e.occurred_at <= :to
      AND e.occurred_at >= :lookback_from
      AND e.rule_id IN (:rule_ids)
    ORDER BY e.identity_key, e.occurred_at DESC
  `,
    {
      replacements: { to, lookback_from: lookbackFrom, rule_ids: FAULT_RULE_IDS },
      type: QueryTypes.SELECT,
    },
  );

  const faults = new Map();
  for (const row of rows) {
    // Only a rule still open at the end of the window describes this hour.
    if (String(row.transition).toUpperCase() !== 'ACTIVATED') continue;
    faults.set(row.identity_key, {
      identity_key: row.identity_key,
      rule_id: row.rule_id,
      state: RULE_STATES[row.rule_id] || 'LANTERN_FAULT',
      label: RULE_LABELS[row.rule_id] || row.rule_id,
      since: iso(row.occurred_at),
      started_in_window: new Date(row.occurred_at) >= from,
    });
  }
  return faults;
}

/*
 * The R08 faults among `lanterns`, re-judged with the controller's outputs as
 * of `at` (lampFaultNodeOutputs.controllerOutputsAt), the same judgement the
 * historical map makes for the hour: with its ON output clear and DIM or OFF
 * set, the controller was holding the lamp off and the fault is the node's.
 * Returns identity -> fault, copied where changed.
 */
async function withControllerOutputs(faults, lanterns, at) {
  const r08 = [];
  for (const lantern of lanterns) {
    const fault = faultOf(faults, lantern);
    if (fault?.rule_id === 'R08') r08.push({ lantern, fault });
  }
  if (!r08.length) return (lantern) => faultOf(faults, lantern);
  const atMs = at.getTime();
  let outputs = new Map();
  try {
    outputs = await controllerOutputsAt(
      r08.map(({ fault }) => ({ identity: fault.identity_key, atMs })),
    );
  } catch (error) {
    console.warn('[historical-snapshot] controller outputs unavailable:', error.message);
  }
  const judged = new Map();
  for (const { lantern, fault } of r08) {
    const nodeOutputs = outputs.get(controllerOutputsKey(fault.identity_key, atMs)) ?? null;
    judged.set(
      lantern,
      isControllerHoldingLampOff(nodeOutputs)
        ? { ...fault, node_outputs: nodeOutputs, state: 'NODE_FAULT', label: RULE_LABELS.R17 }
        : { ...fault, node_outputs: nodeOutputs },
    );
  }
  return (lantern) => judged.get(lantern) || faultOf(faults, lantern);
}

const faultOf = (faults, lantern) =>
  faults.get(lantern.identity_key) ||
  faults.get(lantern.lantern_id) ||
  faults.get(lantern.node_id) ||
  null;

/**
 * GET /api/analytics/historical-lantern-snapshot
 *
 * Query params:
 *   date   YYYY-MM-DD (required)
 *   hour   0..23 (required)
 *   north, south, east, west  viewport bounds (required)
 *   parlimen  optional filter
 */
export async function historicalLanternSnapshot(req, res, next) {
  try {
    const query = req.query || {};
    const dateText = isIsoDate(query.date) ? String(query.date).trim() : '';
    const hour = Number(query.hour);
    if (!dateText || !Number.isFinite(hour)) {
      return res.status(400).json({ error: 'date (YYYY-MM-DD) and hour (0-23) are required' });
    }

    const bounds = {
      north: Number(query.north),
      south: Number(query.south),
      east: Number(query.east),
      west: Number(query.west),
    };
    if (!Object.values(bounds).every(Number.isFinite)) {
      return res
        .status(400)
        .json({ error: 'north, south, east and west viewport bounds are required' });
    }

    const { minute, span } = historicalWindowOf(query);
    const window = hourWindow(dateText, hour, new Date(), { minute, span });
    if (!window) return res.status(400).json({ error: 'Invalid date/hour combination' });

    const empty = (reason) =>
      res.json({
        date: dateText,
        hour,
        minute,
        span,
        window: { from: window.from.toISOString(), to: window.to.toISOString() },
        snapshot_at: window.to.toISOString(),
        reason,
        total: 0,
        truncated: false,
        data: { type: 'FeatureCollection', features: [] },
      });

    if (window.isFuture) return empty('future_window');

    const lanterns = await loadViewportLanterns({
      ...bounds,
      parlimen: String(query.parlimen || '').trim(),
    });
    if (!lanterns.length) return empty('no_lanterns_in_viewport');

    const truncated = lanterns.length > MAX_LANTERNS;
    const visible = truncated ? lanterns.slice(0, MAX_LANTERNS) : lanterns;

    const selmosIds = visible
      .filter((row) => row.node_class === 'selmos')
      .map((row) => row.node_id);
    const nativeIds = visible
      .filter((row) => row.node_class === 's5' && row.node_id)
      .map((row) => row.node_id);

    const [selmosRows, nativeRows, faults] = await Promise.all([
      loadSelmosHeartbeats(selmosIds, window.from, window.to),
      loadNativeHeartbeats(nativeIds, window.from, window.to),
      loadWindowFaults(window.from, window.to),
    ]);

    const heartbeats = new Map();
    for (const row of [...nativeRows, ...selmosRows]) heartbeats.set(row.node_id, row);
    const judgedAt = new Date(Math.min(window.to.getTime(), Date.now()));
    const faultFor = await withControllerOutputs(faults, visible, judgedAt);
    // The stored operating state as of the hour's end, from the transitions
    // (lanternStateService), for lanterns that have them -- the heartbeat or
    // lit-cycle change that set it, not a guess from the hour's last reading.
    let operatingAt = new Map();
    try {
      operatingAt = await operatingStatesAt(
        visible.map((lantern) => lantern.identity_key),
        judgedAt.getTime(),
      );
    } catch (error) {
      console.warn('[historical-snapshot] operating states unavailable:', error.message);
    }

    const features = visible
      .map((lantern) => {
        const heartbeat = heartbeats.get(lantern.node_id) || {};
        const fault = faultFor(lantern);
        const stored = operatingAt.get(String(lantern.identity_key || '').toUpperCase()) || null;
        const derived = deriveState(heartbeat);
        const storedState = stored && ['ON', 'OFF'].includes(stored.state) ? stored.state : null;
        const state = fault ? fault.state : storedState || derived;

        return {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [Number(lantern.lon), Number(lantern.lat)] },
          properties: {
            id: lantern.identity_key,
            lantern_id: lantern.lantern_id,
            node_id: lantern.node_id || '',
            eui64: lantern.eui64 || '',
            group_id: lantern.group_id || '',
            parlimen: cleanParliament(lantern.parlimen),
            pole_id: lantern.pole_id || '',
            node_class: lantern.node_class,
            lat: Number(lantern.lat),
            lon: Number(lantern.lon),
            state,
            reported_state: derived,
            ...(stored
              ? {
                  operating_state: stored.state,
                  state_source: stored.source === 'SCHEDULE' ? 'schedule' : 'telemetry',
                  state_confirmed: stored.confirmed !== false,
                }
              : {}),
            is_fault: Boolean(fault),
            rule_id: fault?.rule_id || null,
            fault_label: fault?.label || null,
            ...(fault?.node_outputs !== undefined ? { node_outputs: fault.node_outputs } : {}),
            fault_since: fault?.since || null,
            fault_started_in_window: fault?.started_in_window ?? null,
            has_heartbeat: Boolean(heartbeat.reported_at),
            // The last reading inside the reviewed hour, not the live one.
            last_heartbeat_at: iso(heartbeat.reported_at),
            raw_reported_at: iso(heartbeat.raw_reported_at),
            ack_code: heartbeat.ack_code || null,
            raw_status: heartbeat.raw_status || null,
            final_status: heartbeat.final_status || null,
            secondary_status: heartbeat.secondary_status || null,
            vrms: number(heartbeat.vrms),
            irms: number(heartbeat.irms),
            pwr: number(heartbeat.pwr),
            pf: number(heartbeat.pf),
            dim: number(heartbeat.dim),
            on_ctrl: number(heartbeat.on_ctrl),
            off_ctrl: number(heartbeat.off_ctrl),
            lamp_ctrl: number(heartbeat.lamp_ctrl),
            ctrl_mode: number(heartbeat.ctrl_mode),
            ac_status: number(heartbeat.ac_status),
            gps_timefix: number(heartbeat.gps_timefix),
            zcd: number(heartbeat.zcd),
          },
        };
      })
      .filter(
        (feature) =>
          Number.isFinite(feature.geometry.coordinates[0]) &&
          Number.isFinite(feature.geometry.coordinates[1]),
      );

    const counts = features.reduce(
      (totals, feature) => {
        const key = feature.properties.state;
        totals[key] = (totals[key] || 0) + 1;
        if (feature.properties.has_heartbeat) totals.reporting += 1;
        return totals;
      },
      { reporting: 0 },
    );

    return res.json({
      date: dateText,
      hour,
      minute,
      span,
      window: { from: window.from.toISOString(), to: window.to.toISOString() },
      snapshot_at: window.to.toISOString(),
      classification_authority: 'streetlight_rule_engine_v2',
      count_semantics: 'last_heartbeat_within_selected_hour',
      total: features.length,
      truncated,
      max_lanterns: MAX_LANTERNS,
      counts,
      data: { type: 'FeatureCollection', features },
    });
  } catch (error) {
    return next(error);
  }
}

export default { historicalLanternSnapshot };
