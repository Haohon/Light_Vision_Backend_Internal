import sequelize from '../config/db.js';
import { QueryTypes } from 'sequelize';
import { optionalAccountUser } from '../middleware/accountAccess.js';
import { seesMapDiagnostics } from '../config/accountPermissions.js';
import {
  controllerOutputsAt,
  controllerOutputsKey,
  isControllerHoldingLampOff,
} from '../services/lampFaultNodeOutputs.js';
import {
  blackoutMembersBetween,
  loadBlackoutGroupsBetween,
} from '../services/blackoutClusterService.js';
import { fieldIssueOf } from '../services/fieldIssueTypes.js';
import { fieldReportsForNight } from '../services/historicalAreaStateService.js';
import { countsAsLate, latePowerOnVerdictsFor } from '../services/latePowerOnService.js';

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

/*
 * The incident types are the Historical / live map panel's Device faults and
 * Site issues rows (user, 30 Nov 2026: "align with the correct field"), filed
 * the way historicalAreaStateService.classifyHistoricalLantern files them:
 *
 *   Lantern fault     R08 / R09 / R14, and every rule detected on the node
 *                     (R04, R06, R07, R16-R20) -- "all blame to lantern
 *                     fault", user rule 6 Nov 2026
 *   Node fault        only an issue reported by hand (Field report tab)
 *   Node degraded     R05, R21, R22
 *   Group power loss  R13, or an R12 power loss inside a blackout group
 *   Individual supply loss  an R12 power loss on its own
 *   Late power ON     that evening's late verdicts (latePowerOnService)
 *   Under/over-voltage  R10, R11, R15
 *
 * The panel there counts a lantern once per section; this list has one
 * marker per lantern, so a lantern takes the first of its rows in
 * INCIDENT_TYPE_RANK, the order the live map draws a lantern's marker in.
 */
const INCIDENT_TYPES = Object.freeze({
  lantern_fault: {
    label: 'Lantern fault',
    hint: 'Lamp not lighting when told ON, or a fault found on its node',
    color: '#ef4444',
    icon: 'lantern',
    section: 'device',
  },
  node_fault: {
    label: 'Node fault',
    hint: 'Reported from the field (Field report tab)',
    color: '#a855f7',
    icon: 'controller',
    section: 'device',
  },
  node_degraded: {
    label: 'Node degraded',
    hint: 'Voltage sensor reads 0 V while the supply is on',
    color: '#fbbf24',
    icon: 'sensor',
    section: 'device',
  },
  group_power_loss: {
    label: 'Group power loss / Blackout',
    hint: 'Lanterns on one street that lost power together',
    color: '#f43f5e',
    icon: 'blackout',
    section: 'site',
  },
  supply_loss: {
    label: 'Individual supply loss',
    hint: 'A lantern that lost power on its own (power cut / E2)',
    color: '#f59e0b',
    icon: 'bolt',
    section: 'site',
  },
  late_power_on: {
    label: 'Late power ON',
    hint: "Power came after the lantern's timetable switch-on",
    color: '#38bdf8',
    icon: 'clock',
    section: 'site',
  },
  voltage: {
    label: 'Under-voltage / Over-voltage',
    hint: 'Supply below 206 V or above 260 V, or unstable',
    color: '#eab308',
    icon: 'wave',
    section: 'site',
  },
  other: {
    label: 'Other / Unknown',
    hint: 'Unclassified events',
    color: '#94a3b8',
    icon: 'other',
    section: null,
  },
});

const RULE_TO_TYPE = Object.freeze({
  R04: 'lantern_fault',
  R05: 'node_degraded',
  R06: 'lantern_fault',
  R07: 'lantern_fault',
  R08: 'lantern_fault',
  R09: 'lantern_fault',
  R10: 'voltage',
  R11: 'voltage',
  R12: 'supply_loss',
  R13: 'group_power_loss',
  R14: 'lantern_fault',
  R15: 'voltage',
  R16: 'lantern_fault',
  R17: 'lantern_fault',
  R18: 'lantern_fault',
  R19: 'lantern_fault',
  R20: 'lantern_fault',
  R21: 'node_degraded',
  R22: 'node_degraded',
});

// One marker per lantern: a power loss first, as the live map draws it, then
// the device faults, then the rest of the site issues in the panel's order.
const INCIDENT_TYPE_RANK = Object.freeze({
  group_power_loss: 1,
  supply_loss: 2,
  lantern_fault: 3,
  node_fault: 4,
  node_degraded: 5,
  late_power_on: 6,
  voltage: 7,
  other: 8,
});
const rankOfType = (type) => INCIDENT_TYPE_RANK[type] ?? 99;

// A field report's issue row (fieldIssueTypes.js) -> its incident type.
const FIELD_ROW_TO_TYPE = Object.freeze({
  LANTERN: 'lantern_fault',
  NODE: 'node_fault',
  NODE_DEGRADED: 'node_degraded',
  GROUP_POWER_LOSS: 'group_power_loss',
  POWER_LOSS: 'supply_loss',
  LATE_POWER_ON: 'late_power_on',
  UNDER_VOLTAGE: 'voltage',
  OVER_VOLTAGE: 'voltage',
});

/*
 * The rule an incident is presented under: R08 on a lantern whose controller
 * was holding the lamp off (ON output clear, DIM or OFF set) is R17's failure
 * -- told ON, the node never switched the lamp -- so it takes R17's words
 * while keeping its own rule id; both are a Lantern fault. `nodeOutputs` is
 * from the latest reading told ON at the moment judged (controllerOutputsAt).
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

const LOCATED_COLUMNS = `
  ids.identity_key,
  coalesce(nullif(btrim(coalesce(s.lantern_id, d.lantern_id)), ''), ids.identity_key) AS lantern_id,
  coalesce(d.eui64, '') AS eui64,
  coalesce(d.node_id, s.node_id, ids.identity_key) AS node_id,
  coalesce(nullif(btrim(coalesce(d.group_id, s.street_code)), ''), '') AS group_id,
  coalesce(nullif(btrim(d.parlimen), ''), nullif(btrim(coalesce(o.parlimen, s.parliament)), ''), '') AS parlimen,
  coalesce(s.pole_id, '') AS pole_id,
  coalesce(d.lat, s.lat) AS lat,
  coalesce(d.lon, s.lon) AS lon
`;

const upper = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase();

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
      SELECT ${LOCATED_COLUMNS}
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

// Where the lanterns a late power ON or a field report adds are, as the rule
// events' lanterns are located above. Upper-cased identity -> row.
async function locateIdentities(keys = []) {
  if (!keys.length) return new Map();
  const rows = await sequelize.query(
    `
    WITH ids AS (SELECT DISTINCT unnest(ARRAY[:keys]::text[]) AS identity_key)
    SELECT ${LOCATED_COLUMNS}
    FROM ids
    ${LOCATION_JOIN}
  `,
    { replacements: { keys }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [upper(row.identity_key), row]));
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

// Every rule transition from `from` to `to`, by lantern, oldest first: enough
// to know which faults were open on each night of the window, including one
// opened before it.
async function loadHistoryEvents(from, to, ruleIds = FAULT_RULE_IDS) {
  const rows = await sequelize.query(
    `
    SELECT e.identity_key, e.rule_id, e.transition, e.occurred_at
    FROM streetlight_rule_events e
    WHERE e.occurred_at >= :from
      AND e.occurred_at < :to
      AND e.rule_id IN (:rule_ids)
    ORDER BY e.identity_key, e.occurred_at ASC, e.id ASC
  `,
    { replacements: { from, to, rule_ids: ruleIds }, type: QueryTypes.SELECT },
  );
  const byLantern = new Map();
  for (const row of rows) {
    if (!byLantern.has(row.identity_key)) byLantern.set(row.identity_key, []);
    byLantern.get(row.identity_key).push(row);
  }
  return byLantern;
}

// The keys of the lanterns that sent data on each evening with a stored night
// report. An evening missing here has no report at all and is not judged.
async function loadReportingNights(firstEvening, lastEvening) {
  const rows = await sequelize.query(
    `
    SELECT operation_date::text AS evening, identity_key, lantern_id, eui64, node_id
    FROM night_operation_lantern_daily
    WHERE operation_date BETWEEN :first AND :last
      AND worst_state <> 'no_data'
  `,
    { replacements: { first: firstEvening, last: lastEvening }, type: QueryTypes.SELECT },
  );
  const nights = new Map();
  for (const row of rows) {
    if (!nights.has(row.evening)) nights.set(row.evening, new Set());
    const keys = nights.get(row.evening);
    for (const key of [row.identity_key, row.lantern_id, row.eui64, row.node_id].map(upper))
      if (key) keys.add(key);
  }
  return nights;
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
 * Several faults still open: the first by type (INCIDENT_TYPE_RANK), then by
 * rule priority. `typeOfRule` files a rule for this lantern (an R12 is a group
 * power loss inside a blackout group).
 */
function reduceLanternEvents(events, windowEnd, typeOfRule = (ruleId) => typeOf(ruleId)) {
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
      (a, b) =>
        rankOfType(typeOfRule(a[0])) - rankOfType(typeOfRule(b[0])) ||
        (RULE_PRIORITY[a[0]] ?? 99) - (RULE_PRIORITY[b[0]] ?? 99) ||
        a[1].at - b[1].at,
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

// A side lookup that fails leaves the night as the rule events have it.
const settled = (promise, fallback, label) =>
  Promise.resolve(promise).catch((error) => {
    console.warn(`[incident-night-map] ${label} unavailable:`, error.message);
    return fallback;
  });

// Every key a lantern may be filed under, upper-cased, once each.
const identityKeysOf = (identityKey, place = {}) => [
  ...new Set(
    [identityKey, place.lantern_id, place.node_id, place.eui64].map(upper).filter(Boolean),
  ),
];

const firstCountOf = (counts, keys) => {
  for (const key of keys) if (counts.has(key)) return counts.get(key);
  return 0;
};

/*
|--------------------------------------------------------------------------
| Status and history rules (user, 3 Dec 2026)
|--------------------------------------------------------------------------
| A lantern is an incident on a night when a fault was open for at least
| MIN_FAULT_MS between 19:00 and 07:00 -- including one that opened on an
| earlier night and never closed -- or its power came after 20:00. Shorter
| blips (a 25 s power loss as the feeder switches on) are not incidents.
|
| How the night ended: Still affected when a fault is open at 06:50, just
| before the feeders switch off at about 06:59 and open a "power loss" on
| every lantern they feed; otherwise Recovered.
|
| History over the window: each night is a fault night (F), a clean night
| (.) or a night with no data (?). A run is a stretch of fault nights with no
| clean night between them; a night with no data never ends a run.
|   new          one run, started on the selected night
|   continuous   one run, started on an earlier night
|   reoccurring  two runs or more: faulty, a clean night, faulty again
*/
export const MIN_FAULT_MS = 10 * 60 * 1000;
export const STATUS_CHECK_BEFORE_END_MS = 10 * 60 * 1000;
// How far before the window a fault may have opened and still be open.
const HISTORY_LOOKBACK_DAYS = 30;

// One lantern's rule events, oldest first -> the spans each rule was open.
export function faultIntervalsOf(events = []) {
  const open = new Map();
  const spans = [];
  for (const event of events) {
    const ruleId = String(event.rule_id || '').toUpperCase();
    const atMs = new Date(event.occurred_at).getTime();
    if (!Number.isFinite(atMs)) continue;
    const transition = String(event.transition || '').toUpperCase();
    if (transition === 'ACTIVATED') {
      if (!open.has(ruleId)) open.set(ruleId, atMs);
    } else if (RESOLVING_TRANSITIONS.has(transition) && open.has(ruleId)) {
      spans.push({ ruleId, fromMs: open.get(ruleId), toMs: atMs });
      open.delete(ruleId);
    }
  }
  for (const [ruleId, fromMs] of open) spans.push({ ruleId, fromMs, toMs: Infinity });
  return spans;
}

export const overlapMs = (span, fromMs, toMs) =>
  Math.max(0, Math.min(span.toMs, toMs) - Math.max(span.fromMs, fromMs));

// The spans that make the night [fromMs, toMs) a fault night.
export const faultSpansIn = (spans, fromMs, toMs) =>
  spans.filter((span) => overlapMs(span, fromMs, toMs) >= MIN_FAULT_MS);

export const openAt = (spans, atMs) =>
  spans.filter((span) => span.fromMs <= atMs && span.toMs > atMs);

// 06:50 for a finished night; now while the night is still running.
export const statusCheckMs = (nightToMs, nowMs = Date.now()) =>
  Math.min(nightToMs - STATUS_CHECK_BEFORE_END_MS, nowMs);

/*
 * The night-by-night pattern and history of one lantern. `evenings` are the
 * window's operation dates, oldest first, the selected night last.
 * `covered` holds the evenings the rule engine was running at all; `reporting`
 * maps an evening with a stored night report to the keys that sent data that
 * night (an evening without one is taken as reporting). `listed` forces the
 * selected night to F: the lantern is on the map because of it.
 */
export function nightHistory({
  spans = [],
  lateEvenings = new Set(),
  evenings = [],
  covered = new Set(evenings),
  reporting = new Map(),
  keys = [],
  nowMs = Date.now(),
  listed = true,
}) {
  const last = evenings.length - 1;
  const pattern = evenings
    .map((evening, index) => {
      if (index === last && listed) return 'F';
      if (!covered.has(evening)) return '?';
      const { from, to } = operationNightWindow(evening);
      const endMs = Math.min(to.getTime(), nowMs);
      if (lateEvenings.has(evening) || faultSpansIn(spans, from.getTime(), endMs).length)
        return 'F';
      const sent = reporting.get(evening);
      return !sent || keys.some((key) => sent.has(key)) ? '.' : '?';
    })
    .join('');
  const runs = (pattern.replace(/\?/g, '').match(/F+/g) || []).length;
  const earlier = pattern.slice(0, last).replace(/\?/g, '');
  const history = runs >= 2 ? 'reoccurring' : earlier.endsWith('F') ? 'continuous' : 'new';
  return { pattern, runs, history };
}

// Of several faults open at once, the one the marker shows (INCIDENT_TYPE_RANK,
// then RULE_PRIORITY, then the oldest).
const primarySpanOf = (spans, typeOfRule) =>
  [...spans].sort(
    (a, b) =>
      rankOfType(typeOfRule(a.ruleId)) - rankOfType(typeOfRule(b.ruleId)) ||
      (RULE_PRIORITY[a.ruleId] ?? 99) - (RULE_PRIORITY[b.ruleId] ?? 99) ||
      a.fromMs - b.fromMs,
  )[0] || null;

const sectionOfType = (type) => INCIDENT_TYPES[type]?.section ?? null;

const typeFields = (type, hint = null) => ({
  incident_type: type,
  type_label: INCIDENT_TYPES[type].label,
  type_hint: hint || INCIDENT_TYPES[type].hint,
});

const lateLabel = (minutes) => `Power came ${minutes} min after the timetable switch-on`;
const lateMinutesOf = (verdict) => Math.max(0, Math.round(Number(verdict?.delayMinutes) || 0));
const REPORTED_LABEL = 'Reported from the field';

/*
 * Each lantern's late power ON on this night, and on how many of the window's
 * evenings its power came late (the 20:00 rule, countsAsLate). Keyed by the
 * upper-cased identity the verdicts carry.
 */
export function lateVerdictsOf(evenings = [], lists = []) {
  const tonight = new Map();
  const count = new Map();
  const nights = new Map(); // key -> Set of the evenings its power came late
  const night = evenings[evenings.length - 1];
  evenings.forEach((evening, index) => {
    for (const [identity, verdict] of lists[index] || []) {
      if (!countsAsLate(verdict, evening)) continue;
      const key = upper(identity);
      if (!key) continue;
      count.set(key, (count.get(key) || 0) + 1);
      if (!nights.has(key)) nights.set(key, new Set());
      nights.get(key).add(evening);
      if (evening === night) tonight.set(key, verdict);
    }
  });
  return { tonight, count, nights };
}

/*
 * A lantern's record takes what the rule events do not hold. A report wins
 * over what was detected in its own section (Device faults or Site issues),
 * as on the panel, and across sections when it ranks first; open at the
 * night's end, it keeps the lantern affected. Late power ON is filed only
 * where it ranks first -- over an under/over-voltage or nothing.
 */
export function applyLatePowerOn(record, verdict) {
  const minutes = lateMinutesOf(verdict);
  record.late_power_on_min = minutes;
  if (rankOfType('late_power_on') < rankOfType(record.incident_type))
    Object.assign(record, typeFields('late_power_on', lateLabel(minutes)));
  return record;
}

export function applyReportedIssue(record, report) {
  const { type, span, openAtEnd } = report;
  const wins =
    sectionOfType(type) === sectionOfType(record.incident_type) ||
    rankOfType(type) < rankOfType(record.incident_type);
  if (!wins) return record;
  Object.assign(record, typeFields(type, REPORTED_LABEL), { field_report_id: span.id });
  if (openAtEnd) Object.assign(record, { status: 'affected', recovered_at: null });
  return record;
}

// A lantern known only from a report: affected while it is open.
export function reportedIncident({ type, span, openAtEnd }, nightEndMs) {
  const foundMs = Date.parse(span.found_at);
  const closedMs = openAtEnd ? null : Date.parse(span.closed_at);
  const endMs = Number.isFinite(closedMs) ? closedMs : nightEndMs;
  return {
    status: openAtEnd ? 'affected' : 'recovered',
    ...typeFields(type, REPORTED_LABEL),
    rule_label: REPORTED_LABEL,
    severity: 'major',
    detected_at: iso(Number.isFinite(foundMs) ? new Date(foundMs) : null),
    recovered_at: iso(Number.isFinite(closedMs) ? new Date(closedMs) : null),
    last_update_at: iso(new Date(Number.isFinite(closedMs) ? closedMs : foundMs)),
    duration_seconds: Number.isFinite(foundMs)
      ? Math.max(0, Math.round((endMs - foundMs) / 1000))
      : null,
    field_report_id: span.id,
  };
}

// A lantern known only from its late power-up: the power came, so nothing is
// still out by the night's end; it was out for the delay.
export function lateIncident(verdict) {
  const minutes = lateMinutesOf(verdict);
  const powerUpMs = Date.parse(verdict?.powerUpAt || '');
  const powerUpAt = Number.isFinite(powerUpMs) ? new Date(powerUpMs) : null;
  return {
    status: 'recovered',
    ...typeFields('late_power_on', lateLabel(minutes)),
    rule_label: lateLabel(minutes),
    severity: 'minor',
    detected_at: iso(powerUpAt ? new Date(powerUpMs - minutes * 60000) : null),
    recovered_at: iso(powerUpAt),
    last_update_at: iso(powerUpAt),
    duration_seconds: minutes * 60,
    late_power_on_min: minutes,
  };
}

/*
 * What the rule events do not hold: an issue an operator reported by hand
 * (the only source of Node fault) and that evening's late power ON. Each
 * joins its lantern's rule record when there is one and is a record of its
 * own otherwise, located as the rule events' lanterns are.
 */
async function addReportedAndLateIncidents(
  records,
  { reports, late, nightEndMs, repeatThreshold, parlimenFilter, groupFilter },
) {
  const recordByKey = new Map();
  for (const record of records) {
    for (const key of identityKeysOf(record.id, record)) {
      if (!recordByKey.has(key)) recordByKey.set(key, record);
    }
  }

  // One entry per lantern: its report -- the one open at the night's end,
  // else the latest -- and its late verdict.
  const entries = new Map();
  const entryFor = (keys) => {
    const entry = keys.map((key) => entries.get(key)).find(Boolean) || {
      keys: new Set(),
      report: null,
      late: null,
    };
    for (const key of keys) {
      entry.keys.add(key);
      entries.set(key, entry);
    }
    return entry;
  };
  const seen = new Set();
  for (const spans of reports.values()) {
    for (const span of spans) {
      if (seen.has(span.id)) continue;
      seen.add(span.id);
      const issue = fieldIssueOf(span.problem_type);
      const keys = [span.identity_key, span.node_id].map(upper).filter(Boolean);
      if (!issue || !keys.length) continue;
      const entry = entryFor(keys);
      const report = {
        span,
        type: FIELD_ROW_TO_TYPE[issue.row] || 'other',
        openAtEnd: span.toMs > nightEndMs,
      };
      const current = entry.report;
      if (
        !current ||
        (report.openAtEnd && !current.openAtEnd) ||
        (report.openAtEnd === current.openAtEnd && span.fromMs > current.span.fromMs)
      )
        entry.report = report;
    }
  }
  for (const [key, verdict] of late.tonight) entryFor([key]).late = verdict;

  const standalone = [];
  for (const entry of new Set(entries.values())) {
    const record = [...entry.keys].map((key) => recordByKey.get(key)).find(Boolean);
    if (!record) {
      standalone.push(entry);
      continue;
    }
    if (entry.report) applyReportedIssue(record, entry.report);
    if (entry.late) applyLatePowerOn(record, entry.late);
  }
  if (!standalone.length) return;

  const places = await settled(
    locateIdentities(standalone.map((entry) => [...entry.keys][0])),
    new Map(),
    'lantern locations',
  );
  for (const entry of standalone) {
    const identity = [...entry.keys][0];
    const place = places.get(identity) || {};
    const parliament = cleanParliament(place.parlimen);
    const groupId = String(place.group_id || '').trim();
    if (parlimenFilter && parliament.toLowerCase() !== parlimenFilter) continue;
    if (groupFilter && groupId.toLowerCase() !== groupFilter) continue;
    const coordinate = (value) =>
      value === null || value === undefined || !Number.isFinite(Number(value))
        ? null
        : Number(value);
    const occurrences = firstCountOf(late.count, [...entry.keys]);
    const record = {
      id: identity,
      lantern_id: place.lantern_id || identity,
      node_id: place.node_id || '',
      eui64: place.eui64 || '',
      pole_id: place.pole_id || '',
      parliament,
      group_id: groupId,
      lat: coordinate(place.lat),
      lon: coordinate(place.lon),
      ...(entry.report ? reportedIncident(entry.report, nightEndMs) : lateIncident(entry.late)),
      occurrences_window: occurrences,
      nights_window: occurrences,
      repeated: occurrences >= repeatThreshold,
    };
    if (entry.report && entry.late) applyLatePowerOn(record, entry.late);
    records.push(record);
  }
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
    const nightEndMs = Math.min(to.getTime(), Date.now());
    const nightStarted = nightEndMs > from.getTime();
    // The recurrence window's evenings, oldest first; the last is this night's.
    const evenings = Array.from({ length: windowDays }, (_, index) =>
      shiftIsoDate(dateText, index - (windowDays - 1)),
    );
    const historyFrom = new Date(recurrenceFrom.getTime() - HISTORY_LOOKBACK_DAYS * 86400000);
    const [
      events,
      recurrence,
      history,
      reporting,
      groupTotals,
      blackoutGroups,
      reports,
      ...lateLists
    ] = await Promise.all([
      loadNightEvents(from, to, ruleIds),
      loadRecurrenceCounts(recurrenceFrom, to, ruleIds),
      settled(loadHistoryEvents(historyFrom, to, ruleIds), new Map(), 'fault history'),
      settled(loadReportingNights(evenings[0], dateText), new Map(), 'reporting nights'),
      loadGroupTotals(),
      nightStarted
        ? settled(loadBlackoutGroupsBetween(from, new Date(nightEndMs)), [], 'blackout groups')
        : [],
      nightStarted
        ? settled(fieldReportsForNight(from.getTime(), nightEndMs), new Map(), 'field reports')
        : new Map(),
      ...evenings.map((evening) =>
        settled(latePowerOnVerdictsFor(evening), new Map(), 'late power ON'),
      ),
    ]);
    const blackoutMembers = nightStarted
      ? blackoutMembersBetween(blackoutGroups, from.getTime(), nightEndMs)
      : new Map();
    const late = lateVerdictsOf(evenings, lateLists);

    const byLantern = new Map();
    for (const event of events) {
      if (!byLantern.has(event.identity_key)) byLantern.set(event.identity_key, []);
      byLantern.get(event.identity_key).push(event);
    }

    // Each lantern's fault spans across the window and the lookback before it.
    const fromMs = from.getTime();
    const checkMs = statusCheckMs(to.getTime());
    const spansByLantern = new Map();
    for (const [identityKey, rows] of history)
      spansByLantern.set(identityKey, faultIntervalsOf(rows));
    for (const [identityKey, rows] of byLantern)
      if (!spansByLantern.has(identityKey)) spansByLantern.set(identityKey, faultIntervalsOf(rows));
    const spansByKey = new Map();
    for (const [identityKey, spans] of spansByLantern) spansByKey.set(upper(identityKey), spans);
    // The evenings the rule engine was running at all; the others have no data.
    const covered = new Set(
      evenings.filter((evening) => {
        const window = operationNightWindow(evening);
        const [a, b] = [window.from.getTime(), window.to.getTime()];
        for (const rows of history.values())
          for (const row of rows) {
            const atMs = new Date(row.occurred_at).getTime();
            if (atMs >= a && atMs < b) return true;
          }
        return false;
      }),
    );

    const records = [];
    const r08Records = [];
    for (const [identityKey, lanternEvents] of byLantern) {
      const head = lanternEvents[0];
      const parliament = cleanParliament(head.parlimen);
      const groupId = String(head.group_id || '').trim();
      if (parlimenFilter && parliament.toLowerCase() !== parlimenFilter) continue;
      if (groupFilter && groupId.toLowerCase() !== groupFilter) continue;

      const keys = identityKeysOf(identityKey, head);
      const inBlackoutGroup = keys.some((key) => blackoutMembers.has(key));
      const typeOfRule = (ruleId) =>
        ruleId === 'R12' && inBlackoutGroup ? 'group_power_loss' : typeOf(ruleId);
      const outcome = reduceLanternEvents(lanternEvents, to, typeOfRule);
      if (!outcome.primaryRule) continue;

      // How the night ended: what is open at 06:50, before the switch-off
      // opens a power loss on every lantern the feeder serves.
      const tonightSpans = faultSpansIn(spansByLantern.get(identityKey) || [], fromMs, nightEndMs);
      const openSpans = openAt(tonightSpans, checkMs);
      const isAffected = openSpans.length > 0;
      const shown = isAffected ? primarySpanOf(openSpans, typeOfRule) : null;
      const primaryRule = shown ? shown.ruleId : outcome.primaryRule;
      const detectedAt = shown ? new Date(shown.fromMs) : outcome.detectedAt;
      const lastEndMs = Math.max(
        0,
        ...tonightSpans.map((span) => span.toMs).filter((ms) => Number.isFinite(ms)),
      );
      const recoveredAt = isAffected
        ? null
        : lastEndMs
          ? new Date(Math.min(lastEndMs, nightEndMs))
          : outcome.recoveredAt;
      const endedAt = recoveredAt || new Date(nightEndMs);
      const durationSeconds = detectedAt
        ? Math.max(0, Math.round((endedAt.getTime() - detectedAt.getTime()) / 1000))
        : null;

      const incidentType = typeOfRule(primaryRule);
      // An R08 is judged as the night ended, or as it recovered.
      if (primaryRule === 'R08') {
        r08Records.push({
          index: records.length,
          identity: identityKey,
          atMs: Math.min((recoveredAt || to).getTime(), Date.now()),
        });
      }
      const stats = recurrence.get(identityKey) || { activations: 0, nights: 0 };
      // An evening the power came late is an occurrence too.
      const occurrences =
        Math.max(stats.activations, outcome.activationCount) + firstCountOf(late.count, keys);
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
        status: isAffected ? 'affected' : 'recovered',
        incident_type: incidentType,
        type_label: INCIDENT_TYPES[incidentType].label,
        type_hint: RULE_LABELS[primaryRule] || INCIDENT_TYPES[incidentType].hint,
        rule_id: primaryRule,
        rule_label: RULE_LABELS[primaryRule] || primaryRule,
        open_rules: openSpans.length > 1 ? openSpans.map((span) => span.ruleId) : [],
        rules: outcome.rules.length > 1 ? outcome.rules : [],
        severity: SEVERITY_BY_RULE[primaryRule] || 'major',
        detected_at: iso(detectedAt),
        recovered_at: iso(recoveredAt),
        last_update_at: iso(outcome.lastEventAt),
        duration_seconds: durationSeconds,
        occurrences_window: occurrences,
        nights_window: stats.nights,
        repeated: occurrences >= repeatThreshold,
        evidence: compact(outcome.evidence),
        _ruleFault: tonightSpans.length > 0,
      });
    }

    const r08Outputs = await outputsFor(r08Records, 'incident-night-map');
    for (const { index, identity, atMs } of r08Records) {
      const record = records[index];
      const nodeOutputs = r08Outputs.get(controllerOutputsKey(identity, atMs)) ?? null;
      // A Lantern fault either way; only the words follow the controller.
      Object.assign(record, {
        node_outputs: nodeOutputs,
        type_hint: ruleLabelOf('R08', nodeOutputs),
        rule_label: ruleLabelOf('R08', nodeOutputs),
      });
    }

    await addReportedAndLateIncidents(records, {
      reports,
      late,
      nightEndMs,
      repeatThreshold,
      parlimenFilter,
      groupFilter,
    });

    // A fault that opened on an earlier night and was still open tonight has
    // no event in tonight's window; it is an incident all the same.
    const recordByKey = new Map();
    for (const record of records)
      for (const key of identityKeysOf(record.id, record))
        if (!recordByKey.has(key)) recordByKey.set(key, record);
    const carried = [];
    for (const [identityKey, spans] of spansByLantern) {
      if (byLantern.has(identityKey)) continue;
      const tonightSpans = faultSpansIn(spans, fromMs, nightEndMs);
      if (tonightSpans.length) carried.push({ identityKey, tonightSpans });
    }
    const carriedPlaces = carried.length
      ? await settled(
          locateIdentities(carried.map(({ identityKey }) => upper(identityKey))),
          new Map(),
          'carried-over lantern locations',
        )
      : new Map();
    for (const { identityKey, tonightSpans } of carried) {
      const place = carriedPlaces.get(upper(identityKey)) || {};
      const keys = identityKeysOf(identityKey, place);
      const inBlackoutGroup = keys.some((key) => blackoutMembers.has(key));
      const typeOfRule = (ruleId) =>
        ruleId === 'R12' && inBlackoutGroup ? 'group_power_loss' : typeOf(ruleId);
      const openSpans = openAt(tonightSpans, checkMs);
      const shown = primarySpanOf(openSpans.length ? openSpans : tonightSpans, typeOfRule);
      const type = typeOfRule(shown.ruleId);
      const lastEndMs = Math.max(
        0,
        ...tonightSpans.map((span) => span.toMs).filter((ms) => Number.isFinite(ms)),
      );
      const recoveredAt = openSpans.length ? null : new Date(Math.min(lastEndMs, nightEndMs));
      const fields = {
        incident_type: type,
        type_label: INCIDENT_TYPES[type].label,
        type_hint: RULE_LABELS[shown.ruleId] || INCIDENT_TYPES[type].hint,
        rule_id: shown.ruleId,
        rule_label: RULE_LABELS[shown.ruleId] || shown.ruleId,
        severity: SEVERITY_BY_RULE[shown.ruleId] || 'major',
        detected_at: iso(new Date(shown.fromMs)),
      };
      const existing = keys.map((key) => recordByKey.get(key)).find(Boolean);
      if (existing) {
        // A late power ON or a report on the same lantern: the open fault
        // decides how the night ended, and the marker shows whichever ranks
        // first.
        if (openSpans.length) Object.assign(existing, { status: 'affected', recovered_at: null });
        if (rankOfType(type) < rankOfType(existing.incident_type)) Object.assign(existing, fields);
        existing._ruleFault = true;
        continue;
      }
      const parliament = cleanParliament(place.parlimen);
      const groupId = String(place.group_id || '').trim();
      if (parlimenFilter && parliament.toLowerCase() !== parlimenFilter) continue;
      if (groupFilter && groupId.toLowerCase() !== groupFilter) continue;
      const coordinate = (value) =>
        value === null || value === undefined || !Number.isFinite(Number(value))
          ? null
          : Number(value);
      const stats = recurrence.get(identityKey) || { activations: 0, nights: 0 };
      const occurrences = stats.activations + firstCountOf(late.count, keys);
      const record = {
        id: identityKey,
        lantern_id: place.lantern_id || identityKey,
        node_id: place.node_id || '',
        eui64: place.eui64 || '',
        pole_id: place.pole_id || '',
        parliament,
        group_id: groupId,
        lat: coordinate(place.lat),
        lon: coordinate(place.lon),
        status: openSpans.length ? 'affected' : 'recovered',
        ...fields,
        recovered_at: iso(recoveredAt),
        last_update_at: iso(new Date(shown.fromMs)),
        duration_seconds: Math.max(
          0,
          Math.round(((recoveredAt ? recoveredAt.getTime() : nightEndMs) - shown.fromMs) / 1000),
        ),
        occurrences_window: occurrences,
        nights_window: stats.nights,
        carried_over: true,
        _ruleFault: true,
      };
      records.push(record);
      for (const key of keys) if (!recordByKey.has(key)) recordByKey.set(key, record);
    }

    // Blips are not incidents; a lantern that sent nothing tonight is No
    // signal, not an incident. A late power ON or a field report keeps it.
    const reportingTonight = reporting.get(dateText);
    let noSignal = 0;
    const kept = records.filter((record) => {
      const vouched = record.late_power_on_min != null || Boolean(record.field_report_id);
      if (!vouched && !record._ruleFault) return false;
      if (
        !vouched &&
        reportingTonight &&
        !identityKeysOf(record.id, record).some((key) => reportingTonight.has(key))
      ) {
        noSignal += 1;
        return false;
      }
      return true;
    });
    records.length = 0;
    records.push(...kept);

    // Each lantern's last nights: New, Continuous or Reoccurring.
    const nowMs = Date.now();
    for (const record of records) {
      const keys = identityKeysOf(record.id, record);
      const spans = keys.map((key) => spansByKey.get(key)).find(Boolean) || [];
      const lateEvenings = keys.map((key) => late.nights.get(key)).find(Boolean) || new Set();
      const night = nightHistory({
        spans,
        lateEvenings,
        evenings,
        covered,
        reporting,
        keys,
        nowMs,
      });
      Object.assign(record, {
        history: night.history,
        fault_runs: night.runs,
        night_pattern: night.pattern,
        repeated: night.history === 'reoccurring',
      });
      delete record._ruleFault;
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
      new: records.filter((record) => record.history === 'new').length,
      continuous: records.filter((record) => record.history === 'continuous').length,
      reoccurring: records.filter((record) => record.history === 'reoccurring').length,
      no_signal: noSignal,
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
      // The status rules this payload follows (user, 3 Dec 2026).
      status_rules: {
        min_fault_minutes: MIN_FAULT_MS / 60000,
        status_check: '10 minutes before the night ends (06:50)',
        history: 'reoccurring = 2 runs of fault nights or more',
        evenings,
        evenings_with_data: evenings.filter((evening) => covered.has(evening)),
      },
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

export { AUDIENCE_INCIDENT_RULE_IDS, INCIDENT_TYPES, INCIDENT_TYPE_RANK, RULE_TO_TYPE };
export default { incidentNightMap, incidentNightTimeline, incidentNightDates };
