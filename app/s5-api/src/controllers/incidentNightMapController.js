import sequelize from '../config/db.js';
import { QueryTypes } from 'sequelize';
import { optionalAccountUser } from '../middleware/accountAccess.js';
import { seesMapDiagnostics } from '../config/accountPermissions.js';
import {
  controllerOutputsAt,
  controllerOutputsKey,
  isControllerHoldingLampOff,
} from '../services/lampFaultNodeOutputs.js';

/*
|--------------------------------------------------------------------------
| Incident Night Map
|--------------------------------------------------------------------------
| Historical, per-lantern incident view for one operation night.
|
| An operation night for date D runs 19:00 (D) -> 07:00 (D+1) Malaysia time.
| Every lantern that raised at least one Rule Engine V2 fault transition in
| that window becomes one incident marker.  Markers are never clustered by the
| client, so this endpoint returns each lantern individually together with the
| parliament -> group -> incident-type hierarchy the navigator renders.
|--------------------------------------------------------------------------
*/

const MY_TZ = 'Asia/Kuala_Lumpur';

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

// What an account without map.diagnostics (the DBKL role) is shown here:
// site issues -- R12 power loss, R13 blackout, R11 high voltage, R15 flicker,
// R14 asset event -- and lantern faults -- R08, R09, R18. Not the controller
// and sensor diagnostics (R05, R06, R07, R17, R19, R20), the day burner
// (R04), the R10 low-voltage warning or R16. Applied to the rule events before each
// lantern's night is reduced, so a lantern with both a hidden and a shown
// fault keeps the shown one, and repeat counts count only these rules.
const AUDIENCE_INCIDENT_RULE_IDS = Object.freeze([
  'R08',
  'R09',
  'R11',
  'R12',
  'R13',
  'R14',
  'R15',
  'R18',
]);

async function incidentRuleIdsFor(req) {
  return seesMapDiagnostics(await optionalAccountUser(req))
    ? FAULT_RULE_IDS
    : AUDIENCE_INCIDENT_RULE_IDS;
}

const RESOLVING_TRANSITIONS = new Set(['RESOLVED', 'RESOLVED_REPLACED', 'CLEARED', 'RECOVERED']);

const INCIDENT_TYPES = Object.freeze({
  lantern_fault: {
    label: 'Lantern Fault',
    hint: 'Commanded ON/DIM, drew 0.00W',
    color: '#ef4444',
    icon: 'lantern',
  },
  supply_fault: {
    label: 'Supply Fault / Blackout',
    hint: 'Voltage anomaly or power loss',
    color: '#f59e0b',
    icon: 'bolt',
  },
  controller_fault: {
    label: 'Controller Fault',
    hint: 'Controller not switching the lamp, GPS time or day burning',
    color: '#a855f7',
    icon: 'controller',
  },
  telemetry_incomplete: {
    label: 'Incomplete Telemetry',
    hint: 'Missing required status fields',
    color: '#38bdf8',
    icon: 'telemetry',
  },
  sensor_fault: {
    label: 'Sensor Fault',
    hint: 'ZCD or voltage sensor failure',
    color: '#fbbf24',
    icon: 'sensor',
  },
  other: {
    label: 'Other / Unknown',
    hint: 'Unclassified events',
    color: '#94a3b8',
    icon: 'other',
  },
});

const RULE_TO_TYPE = Object.freeze({
  R04: 'controller_fault',
  R05: 'sensor_fault',
  R06: 'controller_fault',
  R07: 'sensor_fault',
  R08: 'lantern_fault',
  R09: 'lantern_fault',
  R10: 'supply_fault',
  R11: 'supply_fault',
  R12: 'supply_fault',
  R13: 'supply_fault',
  R14: 'other',
  R15: 'supply_fault',
  R16: 'telemetry_incomplete',
  // The node's relay (user rule 2026-10-13: a fault judged the node's is never
  // called a lantern fault). R08 is the controller's too while it holds the
  // lamp off: see controllerJudgedRule.
  R18: 'controller_fault',
  R17: 'controller_fault',
  R21: 'controller_fault',
  R22: 'controller_fault',
});

/*
 * The rule an incident is presented under: R08 on a lantern whose controller
 * was holding the lamp off (ON output clear, DIM or OFF set) is R17's failure
 * -- told ON, the node never switched the lamp -- so it takes R17's type and
 * words while keeping its own rule id. `nodeOutputs` is from the latest
 * reading told ON at the moment judged (controllerOutputsAt).
 */
const typeOf = (ruleId, nodeOutputs) =>
  ruleId === 'R08' && isControllerHoldingLampOff(nodeOutputs)
    ? RULE_TO_TYPE.R17
    : RULE_TO_TYPE[ruleId] || 'other';
const ruleLabelOf = (ruleId, nodeOutputs) =>
  ruleId === 'R08' && isControllerHoldingLampOff(nodeOutputs)
    ? RULE_LABELS.R17
    : RULE_LABELS[ruleId] || ruleId;

async function outputsFor(pairs, label) {
  if (!pairs.length) return new Map();
  try {
    return await controllerOutputsAt(pairs);
  } catch (error) {
    console.warn(`[${label}] controller outputs unavailable:`, error.message);
    return new Map();
  }
}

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

// Lower number wins when a lantern holds several open faults at once.
const RULE_PRIORITY = Object.freeze({
  R13: 1,
  R14: 2,
  R12: 5,
  R05: 10,
  R07: 10,
  R11: 10,
  R08: 20,
  R09: 20,
  R10: 20,
  R15: 20,
  R18: 20,
  R17: 20,
  R04: 30,
  R06: 40,
  R21: 45,
  R22: 45,
  R16: 50,
});

const SEVERITY_BY_RULE = Object.freeze({
  R12: 'critical',
  R13: 'critical',
  R14: 'critical',
  R06: 'minor',
  R16: 'minor',
});

const isIsoDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '').trim());

const malaysiaToday = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: MY_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

const shiftIsoDate = (dateText, days) => {
  const base = new Date(`${dateText}T00:00:00.000+08:00`);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: MY_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(base.getTime() + days * 86400000));
};

// Operation night for date D: 19:00 D -> 07:00 D+1 (Malaysia time).
const operationNightWindow = (dateText) => ({
  from: new Date(`${dateText}T19:00:00.000+08:00`),
  to: new Date(`${shiftIsoDate(dateText, 1)}T07:00:00.000+08:00`),
});

const cleanParliament = (value) => {
  const text = String(value || '')
    .trim()
    .replace(/^P\.?\s*\d+\s*/i, '')
    .replace(/^parlimen\s+/i, '')
    .trim();
  return text || 'Unknown';
};

const clampInt = (value, fallback, min, max) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
};

// Trim empty values so a 5k-feature night payload stays lean on the wire.
const compact = (record) => {
  const output = {};
  for (const [key, value] of Object.entries(record)) {
    if (value === null || value === undefined || value === '') continue;
    if (Array.isArray(value) && value.length === 0) continue;
    output[key] = value;
  }
  return output;
};

const iso = (value) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

const LOCATION_JOIN = `
  LEFT JOIN LATERAL (
    SELECT d.lantern_id, d.eui64, d.node_id, d.group_id, d.otbr_id, d.lat, d.lon, d.parlimen
    FROM devices d
    WHERE d.node_id = ids.identity_key
       OR d.lantern_id = ids.identity_key
       OR d.eui64 = ids.identity_key
    LIMIT 1
  ) d ON true
  LEFT JOIN LATERAL (
    SELECT s.lantern_id, s.node_id, s.street_code, s.parliament, s.pole_id, s.lat, s.lon
    FROM selmos_node_statuses s
    WHERE s.node_id = ids.identity_key
       OR s.lantern_id = ids.identity_key
    LIMIT 1
  ) s ON true
  LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
`;

async function loadNightEvents(from, to, ruleIds = FAULT_RULE_IDS) {
  return sequelize.query(
    `
    WITH ev AS (
      SELECT e.id, e.identity_key, e.rule_id, e.transition, e.occurred_at, e.source_timestamp, e.evidence
      FROM streetlight_rule_events e
      WHERE e.occurred_at >= :from
        AND e.occurred_at < :to
        AND e.rule_id IN (:rule_ids)
    ),
    ids AS (SELECT DISTINCT identity_key FROM ev),
    located AS (
      SELECT
        ids.identity_key,
        coalesce(nullif(btrim(coalesce(s.lantern_id, d.lantern_id)), ''), ids.identity_key) AS lantern_id,
        coalesce(d.eui64, '') AS eui64,
        coalesce(d.node_id, s.node_id, ids.identity_key) AS node_id,
        coalesce(nullif(btrim(coalesce(d.group_id, s.street_code)), ''), '') AS group_id,
        coalesce(nullif(btrim(d.parlimen), ''), nullif(btrim(coalesce(o.parlimen, s.parliament)), ''), '') AS parlimen,
        coalesce(s.pole_id, '') AS pole_id,
        coalesce(d.lat, s.lat) AS lat,
        coalesce(d.lon, s.lon) AS lon
      FROM ids
      ${LOCATION_JOIN}
    )
    SELECT ev.*, l.lantern_id, l.eui64, l.node_id, l.group_id, l.parlimen, l.pole_id, l.lat, l.lon
    FROM ev
    JOIN located l ON l.identity_key = ev.identity_key
    ORDER BY ev.identity_key, ev.occurred_at ASC, ev.id ASC
  `,
    {
      replacements: { from, to, rule_ids: ruleIds },
      type: QueryTypes.SELECT,
    },
  );
}

async function loadRecurrenceCounts(from, to, ruleIds = FAULT_RULE_IDS) {
  const rows = await sequelize.query(
    `
    SELECT
      e.identity_key,
      count(*) FILTER (WHERE e.transition = 'ACTIVATED') AS activations,
      count(DISTINCT date_trunc('day', (e.occurred_at - interval '7 hours') AT TIME ZONE 'Asia/Kuala_Lumpur'))
        FILTER (WHERE e.transition = 'ACTIVATED') AS nights
    FROM streetlight_rule_events e
    WHERE e.occurred_at >= :from
      AND e.occurred_at < :to
      AND e.rule_id IN (:rule_ids)
    GROUP BY e.identity_key
  `,
    {
      replacements: { from, to, rule_ids: ruleIds },
      type: QueryTypes.SELECT,
    },
  );
  const map = new Map();
  for (const row of rows) {
    map.set(row.identity_key, {
      activations: Number(row.activations) || 0,
      nights: Number(row.nights) || 0,
    });
  }
  return map;
}

async function loadGroupTotals() {
  const rows = await sequelize.query(
    `
    SELECT
      coalesce(nullif(btrim(s.street_code), ''), '') AS group_id,
      coalesce(nullif(btrim(s.parliament), ''), '') AS parlimen,
      count(*) AS lantern_total
    FROM selmos_node_statuses s
    WHERE coalesce(nullif(btrim(s.street_code), ''), '') <> ''
    GROUP BY 1, 2
  `,
    { type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({
    groupId: row.group_id,
    parliament: cleanParliament(row.parlimen),
    lanternTotal: Number(row.lantern_total) || 0,
  }));
}

function evidenceSummary(evidence) {
  if (!evidence || typeof evidence !== 'object') return {};
  const inner = evidence.evidence && typeof evidence.evidence === 'object' ? evidence.evidence : {};
  return {
    power_w: inner.power_w ?? inner.pwr ?? null,
    vrms: inner.vrms ?? null,
    irms: inner.irms ?? null,
    dim: inner.dim ?? inner.dim_ctrl ?? null,
    expected_state: inner.expected_state ?? evidence.expected_state ?? null,
    fault_code: evidence.fault_code ?? null,
    health_status: evidence.health_status ?? null,
  };
}

/**
 * Reduce one lantern's ordered event list into a single incident record for
 * the night.  Rules opened and never resolved leave the lantern "affected";
 * everything resolved before the window closed leaves it "recovered".
 */
function reduceLanternEvents(events, windowEnd) {
  const open = new Map(); // rule_id -> first ACTIVATED time still open
  const activated = []; // every ACTIVATED event this night
  const resolved = []; // every resolving event this night
  const rulesSeen = new Set();

  for (const event of events) {
    const ruleId = String(event.rule_id || '').toUpperCase();
    rulesSeen.add(ruleId);
    const at = new Date(event.occurred_at);
    if (String(event.transition).toUpperCase() === 'ACTIVATED') {
      activated.push({ ruleId, at, evidence: event.evidence });
      if (!open.has(ruleId)) open.set(ruleId, { at, evidence: event.evidence });
    } else if (RESOLVING_TRANSITIONS.has(String(event.transition).toUpperCase())) {
      resolved.push({ ruleId, at });
      open.delete(ruleId);
    }
  }

  const isAffected = open.size > 0;
  let primaryRule = null;
  let detectedAt = null;
  let primaryEvidence = null;

  if (isAffected) {
    const ranked = [...open.entries()].sort(
      (a, b) => (RULE_PRIORITY[a[0]] ?? 99) - (RULE_PRIORITY[b[0]] ?? 99) || a[1].at - b[1].at,
    );
    [primaryRule] = ranked[0];
    detectedAt = ranked[0][1].at;
    primaryEvidence = ranked[0][1].evidence;
  } else if (activated.length) {
    const last = activated[activated.length - 1];
    primaryRule = last.ruleId;
    primaryEvidence = last.evidence;
    detectedAt = activated.find((item) => item.ruleId === primaryRule)?.at || last.at;
  } else if (resolved.length) {
    primaryRule = resolved[resolved.length - 1].ruleId;
    detectedAt = new Date(events[0].occurred_at);
  }

  const lastEventAt = events.length ? new Date(events[events.length - 1].occurred_at) : null;
  const recoveredAt = isAffected ? null : resolved.length ? resolved[resolved.length - 1].at : null;
  const endedAt = recoveredAt || (windowEnd < new Date() ? windowEnd : new Date());
  const durationSeconds = detectedAt
    ? Math.max(0, Math.round((endedAt.getTime() - detectedAt.getTime()) / 1000))
    : null;

  return {
    isAffected,
    primaryRule,
    detectedAt,
    recoveredAt,
    lastEventAt,
    durationSeconds,
    activationCount: activated.length,
    openRules: [...open.keys()],
    rules: [...rulesSeen],
    evidence: evidenceSummary(primaryEvidence),
  };
}

function buildHierarchy(records, groupTotals) {
  const parliaments = new Map();
  const totalsByGroup = new Map();
  for (const total of groupTotals) {
    totalsByGroup.set(`${total.parliament}::${total.groupId}`, total.lanternTotal);
  }

  for (const record of records) {
    const parliamentKey = record.parliament;
    if (!parliaments.has(parliamentKey)) {
      parliaments.set(parliamentKey, {
        parliament: parliamentKey,
        still_affected: 0,
        recovered: 0,
        repeated: 0,
        total: 0,
        groups: new Map(),
      });
    }
    const parliament = parliaments.get(parliamentKey);
    const groupKey = record.group_id || 'UNGROUPED';
    if (!parliament.groups.has(groupKey)) {
      parliament.groups.set(groupKey, {
        group_id: groupKey,
        parliament: parliamentKey,
        lantern_total: totalsByGroup.get(`${parliamentKey}::${groupKey}`) || 0,
        still_affected: 0,
        recovered: 0,
        repeated: 0,
        total: 0,
        types: new Map(),
      });
    }
    const group = parliament.groups.get(groupKey);
    const typeKey = record.incident_type;
    if (!group.types.has(typeKey)) {
      group.types.set(typeKey, {
        type: typeKey,
        label: INCIDENT_TYPES[typeKey].label,
        hint: INCIDENT_TYPES[typeKey].hint,
        color: INCIDENT_TYPES[typeKey].color,
        still_affected: 0,
        recovered: 0,
        repeated: 0,
        total: 0,
      });
    }
    const type = group.types.get(typeKey);

    for (const bucket of [parliament, group, type]) {
      bucket.total += 1;
      if (record.status === 'affected') bucket.still_affected += 1;
      else bucket.recovered += 1;
      if (record.repeated) bucket.repeated += 1;
    }
  }

  return [...parliaments.values()]
    .map((parliament) => ({
      ...parliament,
      groups: [...parliament.groups.values()]
        .map((group) => ({
          ...group,
          types: [...group.types.values()].sort((a, b) => b.total - a.total),
        }))
        .sort((a, b) => b.still_affected - a.still_affected || b.total - a.total),
    }))
    .sort((a, b) => b.still_affected - a.still_affected || b.total - a.total);
}

/**
 * GET /api/analytics/incident-night-map
 *
 * Query params:
 *   date            YYYY-MM-DD, evening the operation night starts (required)
 *   parlimen        optional parliament filter
 *   group_id        optional group filter
 *   window_days     recurrence lookback, default 7
 *   repeat_threshold  activations that mark a lantern "repeated", default 3
 */
export async function incidentNightMap(req, res, next) {
  try {
    const query = req.query || {};
    const dateText = isIsoDate(query.date) ? String(query.date).trim() : '';
    if (!dateText) {
      return res.status(400).json({ error: 'date (YYYY-MM-DD) is required' });
    }

    const windowDays = clampInt(query.window_days, 7, 1, 30);
    const repeatThreshold = clampInt(query.repeat_threshold, 3, 2, 20);
    const parlimenFilter = String(query.parlimen || '')
      .trim()
      .toLowerCase();
    const groupFilter = String(query.group_id || '')
      .trim()
      .toLowerCase();

    const { from, to } = operationNightWindow(dateText);
    const recurrenceFrom = operationNightWindow(shiftIsoDate(dateText, -(windowDays - 1))).from;

    const ruleIds = await incidentRuleIdsFor(req);
    const [events, recurrence, groupTotals] = await Promise.all([
      loadNightEvents(from, to, ruleIds),
      loadRecurrenceCounts(recurrenceFrom, to, ruleIds),
      loadGroupTotals(),
    ]);

    const byLantern = new Map();
    for (const event of events) {
      if (!byLantern.has(event.identity_key)) byLantern.set(event.identity_key, []);
      byLantern.get(event.identity_key).push(event);
    }

    const records = [];
    const r08Records = [];
    for (const [identityKey, lanternEvents] of byLantern) {
      const head = lanternEvents[0];
      const parliament = cleanParliament(head.parlimen);
      const groupId = String(head.group_id || '').trim();
      if (parlimenFilter && parliament.toLowerCase() !== parlimenFilter) continue;
      if (groupFilter && groupId.toLowerCase() !== groupFilter) continue;

      const outcome = reduceLanternEvents(lanternEvents, to);
      if (!outcome.primaryRule) continue;

      const incidentType = RULE_TO_TYPE[outcome.primaryRule] || 'other';
      // An R08 is judged as the night ended, or as it recovered.
      if (outcome.primaryRule === 'R08') {
        r08Records.push({
          index: records.length,
          identity: identityKey,
          atMs: Math.min((outcome.recoveredAt || to).getTime(), Date.now()),
        });
      }
      const stats = recurrence.get(identityKey) || { activations: 0, nights: 0 };
      const occurrences = Math.max(stats.activations, outcome.activationCount);
      const lat = Number(head.lat);
      const lon = Number(head.lon);

      records.push({
        id: identityKey,
        lantern_id: head.lantern_id || identityKey,
        node_id: head.node_id || '',
        eui64: head.eui64 || '',
        pole_id: head.pole_id || '',
        parliament,
        group_id: groupId,
        lat: Number.isFinite(lat) ? lat : null,
        lon: Number.isFinite(lon) ? lon : null,
        status: outcome.isAffected ? 'affected' : 'recovered',
        incident_type: incidentType,
        type_label: INCIDENT_TYPES[incidentType].label,
        type_hint: RULE_LABELS[outcome.primaryRule] || INCIDENT_TYPES[incidentType].hint,
        rule_id: outcome.primaryRule,
        rule_label: RULE_LABELS[outcome.primaryRule] || outcome.primaryRule,
        open_rules: outcome.openRules.length > 1 ? outcome.openRules : [],
        rules: outcome.rules.length > 1 ? outcome.rules : [],
        severity: SEVERITY_BY_RULE[outcome.primaryRule] || 'major',
        detected_at: iso(outcome.detectedAt),
        recovered_at: iso(outcome.recoveredAt),
        last_update_at: iso(outcome.lastEventAt),
        duration_seconds: outcome.durationSeconds,
        occurrences_window: occurrences,
        nights_window: stats.nights,
        repeated: occurrences >= repeatThreshold,
        evidence: compact(outcome.evidence),
      });
    }

    const r08Outputs = await outputsFor(r08Records, 'incident-night-map');
    for (const { index, identity, atMs } of r08Records) {
      const record = records[index];
      const nodeOutputs = r08Outputs.get(controllerOutputsKey(identity, atMs)) ?? null;
      const type = typeOf('R08', nodeOutputs);
      Object.assign(record, {
        node_outputs: nodeOutputs,
        incident_type: type,
        type_label: INCIDENT_TYPES[type].label,
        type_hint: ruleLabelOf('R08', nodeOutputs),
        rule_label: ruleLabelOf('R08', nodeOutputs),
      });
    }

    const mappable = records.filter((record) => record.lat !== null && record.lon !== null);
    const hierarchy = buildHierarchy(records, groupTotals);
    const impactedGroups = new Set(
      records.map((record) => `${record.parliament}::${record.group_id}`),
    );
    const mappedGroups = new Set(
      mappable.map((record) => `${record.parliament}::${record.group_id}`),
    );

    const summary = {
      still_affected: records.filter((record) => record.status === 'affected').length,
      recovered: records.filter((record) => record.status === 'recovered').length,
      repeated: records.filter((record) => record.repeated).length,
      total_incidents: records.length,
      mapped_groups: mappedGroups.size,
      impacted_groups: impactedGroups.size,
      mapped_lanterns: mappable.length,
      unmapped_lanterns: records.length - mappable.length,
      parliaments: hierarchy.length,
    };

    return res.json({
      date: dateText,
      operation_night: `${dateText} 19:00 → ${shiftIsoDate(dateText, 1)} 07:00`,
      window: { from: from.toISOString(), to: to.toISOString() },
      recurrence_window: {
        from: recurrenceFrom.toISOString(),
        to: to.toISOString(),
        days: windowDays,
      },
      repeat_threshold: repeatThreshold,
      classification_authority: 'streetlight_rule_engine_v2',
      count_semantics: 'per_lantern_operation_night_outcome',
      incident_types: INCIDENT_TYPES,
      summary,
      hierarchy,
      data: {
        type: 'FeatureCollection',
        features: mappable.map((record) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [record.lon, record.lat] },
          properties: compact(record),
        })),
      },
      unmapped: records
        .filter((record) => record.lat === null || record.lon === null)
        .map((record) => record.id),
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/analytics/incident-night-map/timeline
 *
 * Every rule transition for one lantern, across the recurrence window, so the
 * details panel can render the full incident timeline.
 *
 * Query params: identity_key (required), date (required), window_days
 */
export async function incidentNightTimeline(req, res, next) {
  try {
    const query = req.query || {};
    const identityKey = String(query.identity_key || query.id || '').trim();
    const dateText = isIsoDate(query.date) ? String(query.date).trim() : '';
    if (!identityKey || !dateText) {
      return res.status(400).json({ error: 'identity_key and date (YYYY-MM-DD) are required' });
    }
    const windowDays = clampInt(query.window_days, 7, 1, 30);
    const { from, to } = operationNightWindow(dateText);
    const recurrenceFrom = operationNightWindow(shiftIsoDate(dateText, -(windowDays - 1))).from;
    const ruleIds = await incidentRuleIdsFor(req);

    const rows = await sequelize.query(
      `
      SELECT e.rule_id, e.transition, e.occurred_at, e.source_timestamp, e.evidence
      FROM streetlight_rule_events e
      WHERE e.identity_key = :identity_key
        AND e.occurred_at >= :from
        AND e.occurred_at < :to
        AND e.rule_id IN (:rule_ids)
      ORDER BY e.occurred_at ASC
    `,
      {
        replacements: {
          identity_key: identityKey,
          from: recurrenceFrom,
          to,
          rule_ids: ruleIds,
        },
        type: QueryTypes.SELECT,
      },
    );

    // Each R08 transition judged at its own instant.
    const atOf = (row) => new Date(row.source_timestamp || row.occurred_at).getTime();
    const r08Outputs = await outputsFor(
      rows
        .filter((row) => String(row.rule_id || '').toUpperCase() === 'R08')
        .map((row) => ({ identity: identityKey, atMs: atOf(row) })),
      'incident-night-timeline',
    );
    const entries = rows.map((row) => {
      const ruleId = String(row.rule_id || '').toUpperCase();
      const nodeOutputs =
        ruleId === 'R08'
          ? (r08Outputs.get(controllerOutputsKey(identityKey, atOf(row))) ?? null)
          : undefined;
      const type = typeOf(ruleId, nodeOutputs);
      return {
        rule_id: ruleId,
        rule_label: ruleLabelOf(ruleId, nodeOutputs),
        ...(nodeOutputs !== undefined ? { node_outputs: nodeOutputs } : {}),
        incident_type: type,
        type_label: INCIDENT_TYPES[type].label,
        transition: String(row.transition || '').toUpperCase(),
        occurred_at: iso(row.occurred_at),
        source_timestamp: iso(row.source_timestamp),
        in_selected_night: new Date(row.occurred_at) >= from && new Date(row.occurred_at) < to,
        evidence: evidenceSummary(row.evidence),
      };
    });

    return res.json({
      identity_key: identityKey,
      date: dateText,
      window: { from: from.toISOString(), to: to.toISOString() },
      recurrence_window: {
        from: recurrenceFrom.toISOString(),
        to: to.toISOString(),
        days: windowDays,
      },
      total: entries.length,
      night_total: entries.filter((entry) => entry.in_selected_night).length,
      entries,
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * GET /api/analytics/incident-night-map/dates
 *
 * Operation nights that actually carry incident data, for the date picker.
 */
export async function incidentNightDates(req, res, next) {
  try {
    const days = clampInt(req.query?.days, 30, 1, 180);
    const today = malaysiaToday();
    const from = operationNightWindow(shiftIsoDate(today, -(days - 1))).from;
    const ruleIds = await incidentRuleIdsFor(req);

    const rows = await sequelize.query(
      `
      SELECT
        to_char(date_trunc('day', (e.occurred_at - interval '7 hours') AT TIME ZONE 'Asia/Kuala_Lumpur'), 'YYYY-MM-DD') AS night_date,
        count(*) FILTER (WHERE e.transition = 'ACTIVATED') AS activations,
        count(DISTINCT e.identity_key) AS lanterns
      FROM streetlight_rule_events e
      WHERE e.occurred_at >= :from
        AND e.rule_id IN (:rule_ids)
        AND extract(hour FROM e.occurred_at AT TIME ZONE 'Asia/Kuala_Lumpur') NOT BETWEEN 7 AND 18
      GROUP BY 1
      ORDER BY 1 DESC
    `,
      {
        replacements: { from, rule_ids: ruleIds },
        type: QueryTypes.SELECT,
      },
    );

    return res.json({
      days,
      nights: rows.map((row) => ({
        date: row.night_date,
        activations: Number(row.activations) || 0,
        lanterns: Number(row.lanterns) || 0,
      })),
    });
  } catch (error) {
    return next(error);
  }
}

export { AUDIENCE_INCIDENT_RULE_IDS };
export default { incidentNightMap, incidentNightTimeline, incidentNightDates };
