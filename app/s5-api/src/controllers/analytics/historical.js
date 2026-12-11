/*
 * The Historical map: hour rows, issue maps, the area panel, the trend and
 * the night warm-up.
 *
 * Moved verbatim out of analyticsController.js (split 30 Oct 2026). That file
 * still exports every name it did, so its importers are unchanged.
 */
import { fieldIssueOf } from '../../services/fieldIssueTypes.js';
import sequelize from '../../config/db.js';
import { QueryTypes } from 'sequelize';
import {
  isFieldReportReviewDue,
  loadRecentReplacements,
} from '../../services/lanternFieldReportService.js';
import {
  controllerOutputsAt,
  controllerOutputsKey,
  isControllerHoldingLampOff,
} from '../../services/lampFaultNodeOutputs.js';
import {
  countFromMs,
  countsAsLate,
  latePowerOnVerdictsFor,
} from '../../services/latePowerOnService.js';
import {
  installationOf,
  loadInstalledAssets,
  loadLanternStates,
} from '../../services/lanternStateService.js';
import {
  classifyHistoricalLantern,
  countHistoricalLanterns,
  fieldReportsForNight,
  heardWithin48h,
  hourlyReadingsForNight,
  lastAtOrBefore,
  LIFECYCLE_OF_REPORT,
  loadAreaLanterns,
  operatingTransitionsForNight,
  quarterReadingsForNight,
  readingHoursForNight,
  readingsForWindowEnd,
  reportOpenAt,
  underVoltageEventsForNight,
} from '../../services/historicalAreaStateService.js';
import { withoutReplacedEntries } from '../../services/replacedRegisterEntries.js';
import {
  historicalStoreRewritesSince,
  isQuietForFill,
  readStoredHourRows,
  readStoredNight,
  saveStoredHourRows,
  saveStoredNight,
  storedHourStarts,
  storedNightDates,
  storeLogicOf,
} from '../../services/historicalNightStore.js';
import {
  HISTORICAL_CARRY_SETTLED_MS,
  carriedHistoricalResults,
  carryRewritesSince,
} from '../../services/historicalResultCarry.js';
import { historicalWindowOf } from '../../utils/historicalWindow.js';
import {
  controlTargetAt,
  profileFor,
  loadControlProfiles,
} from '../../services/controlProfileService.js';
import {
  currentNewlyInstalledDays,
  loadAssetLifecycleSettings,
} from '../../services/assetLifecycleSettingsService.js';
import {
  blackoutMembersBetween,
  groupRecord,
  loadBlackoutGroupsBetween,
} from '../../services/blackoutClusterService.js';
import { optionalAccountUser } from '../../middleware/accountAccess.js';
import { seesMapDiagnostics } from '../../config/accountPermissions.js';
import {
  addDaysToMalaysiaDate,
  clampInt,
  nightOperationWindowForDate,
  normalizeParlimenFilter,
} from './shared.js';
import { holdsLead } from '../../runtime/leadership.js';
import {
  historicalPointMatcher,
  parseHistoricalMatch,
} from '../../services/historicalPointMatch.js';

// ---------------------------------------------------------------------------
// Historical issue-map endpoint
// ---------------------------------------------------------------------------
const HISTORICAL_STATUS_COLORS = {
  CRITICAL: '#ef4444',
  BLACKOUT: '#8b5cf6',
  LANTERN_FAULT: '#f43f5e',
  SUPPLY_FAULT: '#3b82f6',
  DAY_BURNER: '#f97316',
  SENSOR_FAULT: '#facc15',
  NODE_FAULT: '#c084fc',
  ASSET_FAULT: '#ec4899',
  LATE_ON: '#eab308',
  OFFLINE: '#64748b',
};

export const HISTORICAL_V2_HOURS = Object.freeze([
  7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 0, 1, 2, 3, 4, 5, 6,
]);
export const HISTORICAL_V2_NIGHT_HOURS = HISTORICAL_V2_HOURS;
const HISTORICAL_V2_FAULT_RULES = Object.freeze([
  'R04',
  'R05',
  'R06',
  'R07',
  'R08',
  'R09',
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

function historicalV2StatusForRule(ruleId) {
  const id = String(ruleId || '')
    .trim()
    .toUpperCase();
  if (id === 'R04') return 'DAY_BURNER';
  if (['R05', 'R07', 'R19'].includes(id)) return 'SENSOR_FAULT';
  if (id === 'R16') return 'INCOMPLETE_TELEMETRY';
  // R18 relay stuck closed is the node's relay (user rule 2026-10-13: a fault
  // judged the node's is never called a lantern fault).
  if (['R06', 'R18', 'R17', 'R20', 'R21', 'R22'].includes(id)) return 'NODE_FAULT';
  if (['R08', 'R09'].includes(id)) return 'LANTERN_FAULT';
  // R10 returns null below: under-voltage is a warning, so the historical
  // taxonomy has no fault bucket for it and it is not counted as one.
  if (['R11', 'R15'].includes(id)) return 'SUPPLY_FAULT';
  if (id === 'R12') return 'CRITICAL';
  // Blackout on this screen is the blackout group, counted in groups (below);
  // an R13 lantern is a power loss like any other. R13 has never fired on a
  // real street.
  if (id === 'R13') return 'CRITICAL';
  if (id === 'R14') return 'ASSET_FAULT';
  return null;
}

/*
 * Blackout groups (blackoutClusterService) in the reviewed hour.
 *
 * Their lanterns stay one Critical Fault each (user, 8 Oct: "show normal
 * critical fault ... by individual"), so every hour's counts are what they
 * were before groups were recorded. Blackout counts the GROUPS: a group is in
 * an hour when one of its lanterns' power losses counts in that hour -- the
 * 05:59 cut is the 05:00 hour's, like any other cut -- and blackout_lanterns
 * counts those critical faults. Neither is part of all_faults. Matched on the
 * event's identity_key alone, in the map and the trend alike.
 */
const historicalIdentity = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase();

const isGroupedPowerLoss = (identityKey, ruleId, members) =>
  historicalIdentity(ruleId) === 'R12' && Boolean(members?.has(historicalIdentity(identityKey)));

// Marks the hour's power losses that were a group's with that group. New
// objects: an hour's rows are cached and shared between requests.
export function markHistoricalBlackoutRows(rows = [], members = new Map()) {
  if (!members.size) return rows;
  return rows.map((row) => {
    if (!isGroupedPowerLoss(row.identity_key, row.night_outcome_rule_id, members)) return row;
    const { group } = members.get(historicalIdentity(row.identity_key));
    return { ...row, blackout_group_id: group.id, blackout_group_name: group.name };
  });
}

// The groups among an hour's rows, with the lanterns whose power loss put
// them there, most lanterns first.
function historicalHourBlackoutGroups(groups = [], rows = []) {
  const lanternsByGroup = new Map();
  for (const row of rows) {
    if (!row.blackout_group_id) continue;
    const lanterns = lanternsByGroup.get(row.blackout_group_id) || new Set();
    lanterns.add(row.lantern_id || row.identity_key);
    lanternsByGroup.set(row.blackout_group_id, lanterns);
  }
  return groups
    .filter((group) => lanternsByGroup.has(group.id))
    .map((group) => {
      const lanterns = [...lanternsByGroup.get(group.id)].sort();
      return {
        ...groupRecord(group),
        critical_count: lanterns.length,
        critical_lanterns: lanterns,
      };
    })
    .sort(
      (a, b) =>
        b.critical_count - a.critical_count ||
        String(a.started_at).localeCompare(String(b.started_at)),
    );
}

// A failed lookup leaves the hour as it was before groups were recorded.
async function historicalBlackoutGroups(from, to) {
  try {
    return await loadBlackoutGroupsBetween(from, to);
  } catch (error) {
    console.warn('[analytics] historical blackout groups unavailable:', error.message);
    return [];
  }
}

/*
 * A row's status: its rule's, except R08 on a lantern whose controller was
 * holding the lamp off at the moment reviewed, which is the node's fault as on
 * the live map (lampFaultNodeOutputs.isControllerHoldingLampOff). Its
 * `node_outputs` is stamped by withHistoricalControllerOutputs.
 */
// Every fault detected on a node is the lantern's (user rule 6 Nov 2026, "all
// blame to lantern fault"): the controller's and the sensors' rules are
// counted and drawn as LANTERN_FAULT, as on the live map. The voltage sensor
// reading 0 V (R05) and the failed-result-bit rules keep Node degraded.
const NODE_DEGRADED_RULE_IDS = new Set(['R05', 'R21', 'R22']);
function historicalV2StatusForRow(row = {}) {
  const ruleId = String(row.night_outcome_rule_id || row.rule_id || '')
    .trim()
    .toUpperCase();
  if (ruleId === 'R08' && isControllerHoldingLampOff(row.node_outputs)) return 'LANTERN_FAULT';
  const status = historicalV2StatusForRule(ruleId);
  if ((status === 'NODE_FAULT' || status === 'SENSOR_FAULT') && !NODE_DEGRADED_RULE_IDS.has(ruleId))
    return 'LANTERN_FAULT';
  return status;
}

const isR08Row = (row) =>
  String(row?.night_outcome_rule_id || row?.rule_id || '')
    .trim()
    .toUpperCase() === 'R08';

// Copies of the R08 rows carrying the controller's outputs as of `at`; the
// others untouched. Rows are often a cache's, so they are never mutated.
async function withHistoricalControllerOutputs(rows = [], at) {
  const atMs = at instanceof Date ? at.getTime() : Number(at);
  const r08 = rows.filter((row) => isR08Row(row) && row.identity_key);
  if (!r08.length || !Number.isFinite(atMs)) return rows;
  let outputs;
  try {
    outputs = await controllerOutputsAt(r08.map((row) => ({ identity: row.identity_key, atMs })));
  } catch (error) {
    console.warn('[historical] controller outputs unavailable:', error.message);
    return rows;
  }
  return rows.map((row) =>
    isR08Row(row) && row.identity_key
      ? { ...row, node_outputs: outputs.get(controllerOutputsKey(row.identity_key, atMs)) ?? null }
      : row,
  );
}

function emptyHistoricalV2Counts() {
  return {
    critical: 0,
    blackout: 0,
    blackout_lanterns: 0,
    supply_fault: 0,
    lantern_fault: 0,
    day_burner: 0,
    sensor_fault: 0,
    node_fault: 0,
    asset_fault: 0,
    all_faults: 0,
  };
}

function historicalV2CountKey(status) {
  const keys = {
    CRITICAL: 'critical',
    SUPPLY_FAULT: 'supply_fault',
    LANTERN_FAULT: 'lantern_fault',
    DAY_BURNER: 'day_burner',
    SENSOR_FAULT: 'sensor_fault',
    NODE_FAULT: 'node_fault',
    ASSET_FAULT: 'asset_fault',
  };
  return keys[status] || null;
}

export function countHistoricalV2Outcomes(rows = []) {
  const uniqueRows = new Map();
  rows.forEach((row) => {
    const identity = row.identity_key || row.lantern_id || row.node_id || row.eui64;
    const ruleId = row.night_outcome_rule_id || row.rule_id;
    const key = `${String(identity || '').toUpperCase()}|${String(ruleId || '').toUpperCase()}`;
    if (identity && ruleId && !uniqueRows.has(key)) uniqueRows.set(key, row);
  });
  const counts = emptyHistoricalV2Counts();
  const groups = new Set();
  for (const row of uniqueRows.values()) {
    const key = historicalV2CountKey(historicalV2StatusForRow(row));
    if (!key) continue;
    counts[key] += 1;
    counts.all_faults += 1;
    if (row.blackout_group_id) {
      groups.add(row.blackout_group_id);
      counts.blackout_lanterns += 1;
    }
  }
  counts.blackout = groups.size;
  return counts;
}

function historicalV2ConfirmedAt(row = {}, fallback = null) {
  const candidates = [
    row.confirmed_at,
    row.classification_evidence?.outcome_decision?.source_timestamp,
    row.classification_evidence?.outcome_decision?.evaluated_at,
    row.first_heartbeat_at,
    fallback,
  ];
  for (const candidate of candidates) {
    const parsed = candidate instanceof Date ? candidate : new Date(candidate || '');
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return null;
}

// `minute` / `span`: a 15- or 30-minute window inside the hour
// (utils/historicalWindow.js); `hourStart` and `snapshotAt` are then that
// window's start and end, and everything judged on them follows.
export function getHistoricalV2HourContext(
  calendarDate,
  hour,
  now = new Date(),
  { minute = 0, span = 60 } = {},
) {
  const numericHour = Number(hour);
  if (!Number.isFinite(numericHour) || numericHour < 0 || numericHour > 23) return null;
  const hourInt = Math.floor(numericHour);
  const nextDate = addDaysToMalaysiaDate(calendarDate, 1);
  const hourDate = hourInt >= 7 ? calendarDate : nextDate;
  const windowMinute = span < 60 ? minute : 0;
  const hourStart = new Date(
    `${hourDate}T${String(hourInt).padStart(2, '0')}:${String(windowMinute).padStart(2, '0')}:00.000+08:00`,
  );
  const snapshotAt = new Date(hourStart.getTime() + span * 60_000 - 1);

  if (!Number.isFinite(hourStart.getTime())) return null;

  // If this hour starts in the future, it has not occurred yet.
  const isFuture = hourStart.getTime() > now.getTime();
  if (isFuture) {
    return {
      calendarDate,
      hour: hourInt,
      minute: windowMinute,
      span,
      isFuture: true,
      isDaytime: false,
      operationDate: null,
      window: null,
      hourStart: null,
      snapshotAt: null,
    };
  }

  // Daytime window (07:00 to 18:59): streetlights off / daytime.
  if (hourInt >= 7 && hourInt < 19) {
    return {
      calendarDate,
      hour: hourInt,
      minute: windowMinute,
      span,
      isFuture: false,
      isDaytime: true,
      operationDate: null,
      window: null,
      hourStart,
      snapshotAt,
    };
  }

  // Night hours (19:00 to 23:59 and 00:00 to 06:59): belongs to the night operation for nextDate.
  return {
    calendarDate,
    hour: hourInt,
    minute: windowMinute,
    span,
    isFuture: false,
    isDaytime: false,
    operationDate: nextDate,
    window: nightOperationWindowForDate(nextDate),
    hourStart,
    snapshotAt,
  };
}

/*
 * Per-operation-date cache for the V2 outcome rows.
 *
 * The rows for an operation date are IDENTICAL for all 24 hours of that date --
 * sendHistoricalV2IssueMap filters them by hour after the fact -- yet scrubbing
 * the historical rail re-ran the whole query on every step. The query is the
 * expensive half of the endpoint: three LEFT JOIN LATERAL location lookups per
 * fault row, each matching on lantern_id/eui64/node_id with OR, which Postgres
 * cannot serve from a single index.
 *
 * A finished operation date never changes, so it is held for 10 minutes. The
 * in-progress date is still being written by the nightly service, so it gets a
 * short window instead -- long enough to cover an hour-by-hour scrub, short
 * enough that a running night stays current.
 */
const HISTORICAL_V2_ROWS_TTL_MS = 10 * 60_000;
const HISTORICAL_V2_ROWS_TTL_TODAY_MS = 30_000;

function historicalV2Feature(row) {
  const status = historicalV2StatusForRow(row);
  const lat = Number(row.lat);
  const lon = Number(row.lon);
  if (!status || !Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0))
    return null;
  const confirmedAt = historicalV2ConfirmedAt(row, row.window_to);
  const activeAtNightEnd =
    String(row.lifecycle_status || '').toUpperCase() === 'ACTIVE' &&
    String(row.active_rule_id || '').toUpperCase() ===
      String(row.night_outcome_rule_id || '').toUpperCase();
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: {
      id: row.identity_key,
      lantern_id: row.lantern_id || row.node_id || row.eui64 || row.identity_key,
      eui64: row.eui64 || '',
      node_id: row.node_id || '',
      node_class: row.node_class || '',
      parlimen: row.parlimen || 'Unknown',
      group_id: row.group_id || '',
      otbr_id: row.otbr_id || '',
      status,
      state: status,
      color: HISTORICAL_STATUS_COLORS[status] || '#64748b',
      /*
       * `source`, `classification_authority` and `count_semantics` are NOT
       * repeated here.
       *
       * All three are constants that the response already carries at its top
       * level, and no client reads them off a feature (verified across the v2
       * frontend). On the peak hour of a night -- 2,612 features, 2.87MB --
       * they cost 395KB of identical strings, and `final_lifecycle_status`,
       * `first_heartbeat_at` and `peak_power`, which nothing reads at all,
       * cost another 199KB. Together ~21% of the payload the browser had to
       * download, parse and walk on every hour step.
       */
      rule_id: row.night_outcome_rule_id,
      night_outcome_rule_id: row.night_outcome_rule_id,
      // R08 only: the controller's ON/DIM/OFF outputs at the reviewed moment,
      // which decide whether it is the lamp's fault or the node's.
      ...(row.node_outputs !== undefined ? { node_outputs: row.node_outputs } : {}),
      // Set when this power loss was part of a blackout group (markHistoricalBlackoutRows).
      blackout_group_id: row.blackout_group_id || null,
      blackout_group_name: row.blackout_group_name || null,
      active_rule_id: activeAtNightEnd ? row.active_rule_id : null,
      rule_version: row.rule_version || null,
      config_version: row.config_version || null,
      rule_category: row.rule_category || null,
      health_status: row.health_status || null,
      fault_code: row.fault_code || null,
      fault_domain: row.fault_domain || null,
      severity: row.severity || null,
      priority: row.priority ?? null,
      confirmed_at: confirmedAt?.toISOString() || null,
      sampled_at: confirmedAt?.toISOString() || null,
      last_heartbeat_at: row.last_heartbeat_at || null,
      power: row.avg_pwr ?? null,
      voltage: row.avg_vrms ?? null,
      // The fault above is what the lantern was last known to be carrying.
      // When false, no telemetry arrived from it inside the reviewed window,
      // so the fault is retained evidence rather than a live observation --
      // the map marks it, it does not drop it. Absent (night-outcome rows,
      // which are built from readings that did arrive) means fresh.
      telemetry_fresh: row.telemetry_fresh === false ? false : true,
    },
  };
}

// How far back a standing-state query looks for the activation that put a
// lantern into its current fault. A fault latched a week ago and never
// resolved is still a fault, but the lookback keeps the scan bounded as the
// event log grows rather than walking all history on every hour scrub.
const HISTORICAL_V2_STANDING_LOOKBACK_DAYS = Math.max(
  1,
  Number(process.env.HISTORICAL_V2_STANDING_LOOKBACK_DAYS || 30) || 30,
);

/*
 * What an hour of historical review counts.
 *
 * Two kinds of row, and a lantern needs only one of them:
 *
 *   (a) a V2 ACTIVATED transition stamped inside the hour -- the fault began
 *       here;
 *   (b) a fault that was already ACTIVE when the hour opened and was still
 *       unresolved when it closed, on a lantern that reported since this
 *       evening's 18:00 (night hours, 18:00-07:59) or inside the hour
 *       (08:00-17:59); see historicalCarryFromMs.
 *
 * (b) is the half this used to be missing, and its absence was visible: an R12
 * power loss that latched at 19:00 and was still being re-confirmed by a
 * heartbeat every 15 minutes appeared in the 19:00 bucket and in no bucket
 * after it, so 01:00 reported zero critical faults while the live drawer for
 * the same lantern read "R12 - Power loss - ACTIVE, ongoing since 19:00".
 * An hour is a state of the network, not a list of the minute's new alarms.
 *
 * Until 17 Nov 2026 (b) also needed a reading INSIDE the hour, so a lantern
 * that went silent after its fault dropped off every later hour of the night
 * (7360: R08 re-confirmed at 23:42, absent at 00:00). The user's rule: through
 * the night a lantern keeps its last state; by day only fresh heartbeats count.
 *
 * Still true, and still the point of the "v2" in the name: no raw SELMOS
 * status or voltage reading may manufacture a fault. Every row here is a V2
 * rule activation the engine persisted.
 */
/*
 * When a silent lantern keeps its last fault (user, 17 Nov 2026).
 *
 *  - Night, 18:00 to 07:59 Malaysia time: a lantern keeps the last state its
 *    heartbeats showed since THIS EVENING's 18:00. A fault carried into a
 *    window needs a reading since 18:00 and must not have been resolved
 *    since; e.g. an R08 re-confirmed at 23:42 still shows at 00:00 with
 *    nothing heard then, and one heard at 18:20 still shows at 18:45.
 *  - Day, 08:00 to 17:59: no carrying. A fault shows only on a lantern that
 *    reported inside that window, so the day is judged on fresh heartbeats.
 *
 * Why the night starts at 18:00 (user, 19 Nov 2026): 7360 held R08 and
 * reported at 18:50 and 18:55, then not again until 20:04. With the night
 * starting at 19:00 it showed at 18:45, vanished for the whole 19:00 hour and
 * came back at 20:00. The user then asked for the 18:00-18:59 windows to carry
 * as well, so a fault heard at 18:20 no longer drops out at 18:30 and 18:45.
 * 18:00 is where the Historical window and its "Lit 18:00-07:00" band begin.
 *
 * Last night's faults still do not carry: they need a heartbeat from this
 * evening (18:00 onwards) before they count again.
 *
 * Listed in both storeLogicOf fingerprints below, so kept nights and hours are
 * rebuilt whenever this changes.
 */
const HISTORICAL_CARRY_NIGHT_FROM_HOUR = 18;
const HISTORICAL_CARRY_NIGHT_TO_HOUR = 8;
const HISTORICAL_MYT_OFFSET_MS = 8 * 60 * 60 * 1000;
const HISTORICAL_DAY_MS = 24 * 60 * 60 * 1000;

// The earliest reading that can keep a fault standing in the window that
// starts at `fromMs`: this evening's 18:00 at night (18:00-07:59), the
// window's own start by day (08:00-17:59).
export function historicalCarryFromMs(fromMs) {
  const local = fromMs + HISTORICAL_MYT_OFFSET_MS;
  const hour = new Date(local).getUTCHours();
  if (hour >= HISTORICAL_CARRY_NIGHT_TO_HOUR && hour < HISTORICAL_CARRY_NIGHT_FROM_HOUR) {
    return fromMs;
  }
  let since =
    Math.floor(local / HISTORICAL_DAY_MS) * HISTORICAL_DAY_MS +
    HISTORICAL_CARRY_NIGHT_FROM_HOUR * 60 * 60 * 1000;
  if (since > local) since -= HISTORICAL_DAY_MS;
  return since - HISTORICAL_MYT_OFFSET_MS;
}

const HISTORICAL_V2_MAP_COUNT_SEMANTICS = 'hourly_v2_standing_or_activated_faults';

/*
 * The clock an hour of historical review is measured on.
 *
 * `occurred_at` is when the engine INGESTED a heartbeat; `source_timestamp` is
 * when the lantern took the reading. For the canonical stream they are the
 * same instant. For SELMOS -- which is polled, not pushed -- they are not: the
 * lag was ~20 minutes at the median and ~32 at p95 on 2026-09-16, and 1,160 of
 * that night's 2,174 SELMOS activations (53.4%) were filed under a different
 * hour than the reading they came from.
 *
 * A historical review asks "what was faulted AT 06:00", so it has to be the
 * reading's own clock. Ingest time answers "what did we learn between 06:00
 * and 07:00", which is a live-monitoring question and the reason this screen
 * disagreed with the night report's Early OFF tile for the same two hours.
 *
 * Switching the axis reorders almost nothing -- 72 of 273,157 events (0.03%)
 * change position within their lantern's sequence -- so the lifecycle the
 * intervals are built from survives intact, and `source_timestamp` is never
 * null on this table.
 */
const HISTORICAL_V2_OBSERVED_AT = 'coalesce(e.source_timestamp, e.occurred_at)';

async function historicalV2EventsOutcomeRows(
  from,
  to,
  {
    includeLocations = false,
    dedupe = true,
    // Include faults that were already standing when the window opened and had
    // not been resolved when it closed, on lanterns that reported inside it.
    // See HISTORICAL_V2_MAP_COUNT_SEMANTICS for why an hour needs these.
    carryStanding = true,
    // When set, each row is marked with whether the lantern actually reported
    // telemetry within this many seconds before `to`, as `telemetry_fresh`.
    //
    // This used to be a filter that DROPPED stale rows, on the same
    // "stale heartbeat outranks fault severity" rule the live overview applied.
    // Both are gone: a latched fault on a lantern that has stopped reporting is
    // still the last thing known about that lantern, so the reviewed hour keeps
    // showing it and reports the silence as staleness instead. The probe is
    // retained as a projected flag so the map can mark those rows.
    freshTelemetrySeconds = null,
    // Every activation whose interval reaches into [from, to] -- one per
    // event, with its id as `event_id` -- rather than one window's faults: the
    // rows a night's 15- and 30-minute windows are cut from in memory
    // (historicalNightActivations). No reporting probe and no dedupe.
    intersecting = false,
  } = {},
) {
  if (intersecting) dedupe = false;
  const locationSelect = includeLocations
    ? ', coalesce(device_location.lat, otbr_location.lat, selmos_location.lat, f.lat) AS lat, coalesce(device_location.lon, otbr_location.lon, selmos_location.lon, f.lon) AS lon'
    : '';
  const locationJoin = includeLocations
    ? `
    LEFT JOIN LATERAL (
      SELECT d.lat, d.lon
      FROM devices d
      WHERE d.lantern_id IN (f.identity_key, f.lantern_id)
         OR d.eui64 IN (f.identity_key, f.eui64, f.node_id)
         OR d.node_id IN (f.identity_key, f.node_id, f.eui64)
      LIMIT 1
    ) device_location ON true
    LEFT JOIN LATERAL (
      SELECT o.lat, o.lon
      FROM otbrs o
      WHERE o.lantern_id IN (f.identity_key, f.lantern_id)
         OR o.eui64 IN (f.identity_key, f.eui64, f.node_id)
         OR o.otbr_id IN (f.identity_key, f.otbr_id, f.node_id)
      LIMIT 1
    ) otbr_location ON true
    LEFT JOIN LATERAL (
      SELECT s.lat, s.lon
      FROM selmos_node_statuses s
      WHERE s.node_id IN (f.identity_key, f.node_id, f.lantern_id)
         OR s.lantern_id IN (f.identity_key, f.lantern_id, f.node_id)
      LIMIT 1
    ) selmos_location ON true
  `
    : '';

  // Runs before the identity/location enrichment below, so it may only
  // reference columns that exist on streetlight_rule_events itself. For
  // SELMOS-sourced states identity_key is the SELMOS node id, so these two
  // cover the fleet (verified: this gate reproduces the live map's fault set
  // exactly for the current hour).
  const freshnessProbe = freshTelemetrySeconds
    ? `EXISTS (
        SELECT 1
        FROM selmos_heartbeats sh
        -- Two equality probes OR-ed, NOT a node_id IN (a, b).
        --
        -- The IN form looks equivalent and reads better, but measured on this
        -- fleet it was consistently ~2x SLOWER (hour 22: 4.96s -> 9.96s, hour
        -- 23: 4.48s -> 10.51s, min of 3 runs each). Postgres plans the OR as
        -- two index scans BitmapOr-ed together and the IN as one ScalarArrayOp
        -- scan over selmos_heartbeats_node_id_refresh_time; on a 4.7M-row,
        -- 4.9GB table the former wins here. Do not "tidy" this into an IN.
        WHERE (sh.node_id = f.identity_key OR sh.node_id = f.node_id)
          AND sh.refresh_time > :freshFrom
          AND sh.refresh_time <= :to
      )`
    : 'true';

  // Reduce to the surviving faults on the bare event table FIRST, then enrich.
  // Every identity/location lookup here (selmos_node_statuses, devices, otbrs,
  // and the optional laterals) matches on OR-ed id columns, which cannot use an
  // index well and costs about a scan apiece per row. Enriching before the
  // DISTINCT ON meant paying that for every event in the lookback window; a
  // standing-state query spans ~30 days rather than one hour, which took the
  // daytime map to ~4s per hour -- unusable for slider scrubbing. Deduplicating
  // and gating first leaves only the handful of rows that survive.
  // A carried-in fault may have latched well before the reviewed hour, so the
  // event scan has to reach back far enough to find the activation that put
  // the lantern where it is. Without carry-in, one hour of events is all the
  // window needs.
  const lookbackMs = HISTORICAL_V2_STANDING_LOOKBACK_DAYS * 24 * 60 * 60 * 1000;
  const eventsFrom = intersecting
    ? new Date(new Date(from).getTime() - lookbackMs)
    : carryStanding
      ? new Date(new Date(to).getTime() - lookbackMs)
      : from;

  // Still ACTIVE at the end of the window, and the lantern reported between
  // historicalCarryFromMs(from) and the window's end: since this evening's
  // 18:00 at night, inside the window by day (user, 17 + 19 Nov 2026). Probed on
  // `source_timestamp`, the clock the hour itself is measured on
  // (HISTORICAL_V2_OBSERVED_AT).
  const carriedStanding = intersecting
    ? `OR coalesce(e.superseded_at, 'infinity'::timestamptz) > :from`
    : carryStanding
      ? `OR (
        coalesce(e.superseded_at, 'infinity'::timestamptz) > :to
        AND EXISTS (
          SELECT 1
          FROM canonical_node_observations o
          WHERE o.identity_key = e.identity_key
            AND o.source_timestamp >= :carryFrom
            AND o.source_timestamp <= :to
        )
      )`
      : '';

  // The interval pass carries only the columns it needs; the full event row
  // (with its ~1.2KB `evidence`) is fetched by id for the few survivors.
  //
  // The lookback covers the whole event table (it only starts 2026-08-27), so
  // sorting `e.*` for the window meant sorting ~400k wide rows on every hour
  // requested: ~500MB of external-merge temp files per call, ~100GB a day,
  // which is what saturated the disk and froze the VM. Narrow, the same sort
  // fits in work_mem. Verified identical output (2026-09-24 hour 19: 1,742
  // rows, EXCEPT ALL empty both ways).
  const rows = await sequelize.query(
    `
    WITH window_events AS (
      SELECT e.id,
             e.identity_key,
             e.rule_id,
             e.transition,
             ${HISTORICAL_V2_OBSERVED_AT} AS observed_at,
             -- The engine holds ONE active rule per lantern, so the next event
             -- of any kind for that lantern is what closes this one's
             -- interval. R10 is deliberately NOT filtered out here even though
             -- it is never counted as a fault: an R10 activation is still the
             -- engine moving the lantern off whatever it was carrying, and
             -- dropping it would leave the replaced fault looking standing.
             -- Ties break by id, which the engine writes in order
             -- (RESOLVED_REPLACED first, then the ACTIVATED that replaced it).
             lead(${HISTORICAL_V2_OBSERVED_AT}) OVER (
               PARTITION BY e.identity_key ORDER BY ${HISTORICAL_V2_OBSERVED_AT}, e.id
             ) AS superseded_at
      FROM streetlight_rule_events e
      -- Bounded on the reading's own clock, NOT on occurred_at. An event may
      -- be ingested well after the hour it describes -- a SELMOS power cut
      -- typically is -- and bounding on ingest would put it out of reach of
      -- the hour it actually belongs to.
      WHERE ${HISTORICAL_V2_OBSERVED_AT} >= :eventsFrom
        AND ${HISTORICAL_V2_OBSERVED_AT} <= :to
    ),
    surviving AS (
      ${dedupe ? 'SELECT DISTINCT ON (e.identity_key, e.rule_id)' : 'SELECT'} e.id, e.observed_at, e.superseded_at
      FROM window_events e
      WHERE e.transition = 'ACTIVATED'
        -- R10 under-voltage is absent: it is a warning, so the historical
        -- review has no fault to show for it. Keep in step with
        -- HISTORICAL_V2_FAULT_RULES.
        AND e.rule_id IN ('R04', 'R05', 'R06', 'R07', 'R08', 'R09', 'R11', 'R12', 'R13', 'R14', 'R15', 'R16', 'R17', 'R18', 'R19', 'R20')
        AND (
          e.observed_at >= :from
          ${carriedStanding}
        )
      ${
        dedupe
          ? `
      -- Keep one V2 activation per lantern and rule in the requested window.
      -- The id column breaks same-timestamp ties deterministically; it must
      -- not be reduced to one row per lantern because two V2 fault types are
      -- two legitimate hourly issues.
      ORDER BY e.identity_key, e.rule_id, e.observed_at DESC, e.id DESC`
          : ''
      }
    ),
    latest_raw AS (
      SELECT e.*, s.observed_at, s.superseded_at
      FROM surviving s
      JOIN streetlight_rule_events e ON e.id = s.id
    ),
    active_raw AS (
      SELECT f.*, ${freshnessProbe} AS telemetry_fresh
      FROM latest_raw f
    ),
    latest_events AS (
      SELECT
        ${intersecting ? 'e.id AS event_id,' : ''}
        e.identity_key,
        e.node_id,
        coalesce(s.lantern_id, d.lantern_id, e.identity_key) AS lantern_id,
        coalesce(d.eui64, s.node_id, '') AS eui64,
        coalesce(d.otbr_id, '') AS otbr_id,
        coalesce(d.group_id, s.street_code, '') AS group_id,
        coalesce(nullif(btrim(d.parlimen), ''), o.parlimen, s.parliament, '') AS parlimen,
        'selmos' AS node_class,
        e.rule_id AS night_outcome_rule_id,
        e.rule_id AS active_rule_id,
        'ACTIVE' AS lifecycle_status,
        e.transition,
        e.occurred_at,
        e.source_timestamp,
        e.rule_version,
        e.config_version,
        e.evidence,
        e.evidence #>> '{fault_code}' AS fault_code,
        e.evidence #>> '{fault_domain}' AS fault_domain,
        e.evidence #>> '{severity}' AS severity,
        e.evidence #>> '{health_status}' AS health_status,
        e.evidence #>> '{rule_category}' AS rule_category,
        (e.evidence #>> '{priority}')::int AS priority,
        (e.evidence #>> '{evidence,power_w}')::double precision AS avg_pwr,
        (e.evidence #>> '{evidence,vrms}')::double precision AS avg_vrms,
        (e.evidence #>> '{evidence,irms}')::double precision AS avg_irms,
        e.observed_at AS confirmed_at,
        e.telemetry_fresh,
        coalesce(d.lat, s.lat) AS lat,
        coalesce(d.lon, s.lon) AS lon
      FROM active_raw e
      LEFT JOIN selmos_node_statuses s ON s.node_id = e.identity_key OR s.lantern_id = e.identity_key
      LEFT JOIN devices d ON d.node_id = e.identity_key OR d.lantern_id = e.identity_key OR d.eui64 = e.identity_key
      LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
    )
    SELECT f.*${locationSelect}
    FROM latest_events f
    ${locationJoin}
    ORDER BY f.parlimen NULLS LAST, f.group_id NULLS LAST, f.identity_key
  `,
    {
      replacements: {
        from,
        to,
        eventsFrom,
        ...(carryStanding && !intersecting
          ? { carryFrom: new Date(historicalCarryFromMs(new Date(from).getTime())) }
          : {}),
        ...(freshTelemetrySeconds
          ? { freshFrom: new Date(new Date(to).getTime() - freshTelemetrySeconds * 1000) }
          : {}),
      },
      type: QueryTypes.SELECT,
    },
  );

  if (!dedupe) return rows;

  // Location enrichment can match more than one historical location row for
  // the same lantern. The event itself is still one heartbeat/rule issue, so
  // never let enrichment multiply the hourly count.
  const uniqueRows = new Map();
  rows.forEach((row) => {
    const identity = row.identity_key || row.lantern_id || row.node_id || row.eui64;
    const ruleId = row.night_outcome_rule_id || row.rule_id;
    const key = `${String(identity || '').toUpperCase()}|${String(ruleId || '').toUpperCase()}`;
    if (identity && ruleId && !uniqueRows.has(key)) uniqueRows.set(key, row);
  });
  return Array.from(uniqueRows.values());
}

// One hour's rows are the same for every viewport and parliament: those
// filters run in JS on the result. The Live Map warm-up, the Historical tab
// and every other browser ask for the same few hours, and a browser that
// aborts and re-asks never cancels the query already running -- on 2026-09-25
// four hours were requested 24 times in one hour, 20 of them aborted, each a
// full event-table scan. Same TTLs as historicalV2OutcomeRows; bounded low
// because a peak hour is ~2,600 rows carrying their evidence.
//
// Performance pass (user, 21 Oct): the cache held 8 hours, so stepping through
// a night -- 24 hours, against the night before -- kept rebuilding hours at
// 1.1-4.4 s each. Rows are cached without the event's `evidence` (1.2-3 KB
// each, read by neither historicalV2Feature nor countHistoricalV2Outcomes),
// which makes four nights affordable; an hour that ended over 6 hours ago keeps
// 2 hours (late readings land within hours, not days); and an expired hour is
// served at once while it is rebuilt behind it, up to six of its lifetimes old.
const HISTORICAL_V2_HOUR_ROWS_CACHE_MAX = 96;
const HISTORICAL_V2_ROWS_TTL_SETTLED_MS = 2 * 60 * 60_000;
const HISTORICAL_SETTLED_AFTER_MS = 6 * 60 * 60_000;
const historicalV2HourRowsCache = new Map();
const historicalV2HourRowsInFlight = new Map();
// 15- and 30-minute windows (asked for on demand, about 2 s each cold): their
// own, smaller cache, so stepping through quarters never evicts the hours the
// warm-up keeps.
const HISTORICAL_V2_SUB_HOUR_ROWS_CACHE_MAX = 32;
const historicalV2SubHourRowsCache = new Map();
const hourRowsCacheOf = (ctx) =>
  ctx?.span && ctx.span < 60 ? historicalV2SubHourRowsCache : historicalV2HourRowsCache;
const hourRowsCacheMaxOf = (ctx) =>
  ctx?.span && ctx.span < 60
    ? HISTORICAL_V2_SUB_HOUR_ROWS_CACHE_MAX
    : HISTORICAL_V2_HOUR_ROWS_CACHE_MAX;

const slimHourRow = ({ evidence, ...row }) => row;

// The code a kept hour's rows came from (historicalNightStore.js).
const HISTORICAL_HOUR_ROWS_STORE_LOGIC = storeLogicOf(
  historicalV2EventsOutcomeRows,
  slimHourRow,
  historicalCarryFromMs,
);

// A whole hour (not a 15/30-minute part), judged to its end, that ended over 6
// hours ago: it no longer changes unless re-judged, so its rows are kept.
function isKeepableHour(ctx, snapshotAsOf) {
  if (ctx?.span && ctx.span < 60) return false;
  if (snapshotAsOf.getTime() < ctx.snapshotAt.getTime()) return false;
  return Date.now() - ctx.snapshotAt.getTime() > HISTORICAL_SETTLED_AFTER_MS;
}

async function keptOrBuiltHourRows(ctx, snapshotAsOf) {
  const keepable = isKeepableHour(ctx, snapshotAsOf);
  const builtAt = new Date(Date.now() - 60_000);
  const key = { hourStart: ctx.hourStart, snapshotAt: ctx.snapshotAt };
  if (keepable) {
    const kept = await readStoredHourRows({
      ...key,
      logic: HISTORICAL_HOUR_ROWS_STORE_LOGIC,
    }).catch((error) => {
      console.warn('[historical-store] hour rows unreadable:', error.message);
      return null;
    });
    if (kept) return kept;
  }
  const rows = (
    await historicalV2EventsOutcomeRows(ctx.hourStart, snapshotAsOf, {
      includeLocations: true,
      carryStanding: true,
    })
  ).map(slimHourRow);
  if (keepable) {
    saveStoredHourRows({ ...key, logic: HISTORICAL_HOUR_ROWS_STORE_LOGIC, builtAt, rows }).catch(
      (error) => console.warn('[historical-store] hour rows not kept:', error.message),
    );
  }
  return rows;
}

function historicalV2HourRowsTtlMs(ctx, snapshotAsOf) {
  if (snapshotAsOf.getTime() < ctx.snapshotAt.getTime()) return HISTORICAL_V2_ROWS_TTL_TODAY_MS;
  return Date.now() - ctx.snapshotAt.getTime() > HISTORICAL_SETTLED_AFTER_MS
    ? HISTORICAL_V2_ROWS_TTL_SETTLED_MS
    : HISTORICAL_V2_ROWS_TTL_MS;
}

function refreshHistoricalV2HourRows(ctx, snapshotAsOf, cacheKey) {
  const pending = historicalV2HourRowsInFlight.get(cacheKey);
  if (pending) return pending;
  const build = keptOrBuiltHourRows(ctx, snapshotAsOf)
    .then((slim) => {
      const ttl = historicalV2HourRowsTtlMs(ctx, snapshotAsOf);
      const cache = hourRowsCacheOf(ctx);
      cache.delete(cacheKey);
      cache.set(cacheKey, {
        rows: slim,
        expiresAt: Date.now() + ttl,
        staleUntil: Date.now() + 6 * ttl,
      });
      while (cache.size > hourRowsCacheMaxOf(ctx)) cache.delete(cache.keys().next().value);
      return slim;
    })
    .finally(() => historicalV2HourRowsInFlight.delete(cacheKey));
  historicalV2HourRowsInFlight.set(cacheKey, build);
  return build;
}

// `awaitRefresh`: the warm-up waits for a stale hour's rebuild, so it works
// through a night one query at a time instead of starting them all at once.
async function historicalV2HourRows(ctx, snapshotAsOf, { awaitRefresh = false } = {}) {
  const cacheKey = `${ctx.hourStart.toISOString()}|${ctx.snapshotAt.toISOString()}`;
  const cached = hourRowsCacheOf(ctx).get(cacheKey);
  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.rows;
  if (cached && cached.staleUntil > now && !awaitRefresh) {
    refreshHistoricalV2HourRows(ctx, snapshotAsOf, cacheKey).catch((error) => {
      console.warn('[historical] hour rows refresh failed:', error.message);
    });
    return cached.rows;
  }
  return refreshHistoricalV2HourRows(ctx, snapshotAsOf, cacheKey);
}

async function sendHistoricalV2IssueMap(res, calendarDate, hour, query = {}) {
  const now = new Date();
  const { minute, span } = historicalWindowOf(query);
  const ctx = getHistoricalV2HourContext(calendarDate, hour, now, { minute, span });

  const emptyResponse = (modeText) =>
    res.json({
      date: calendarDate,
      operation_date: calendarDate,
      hour,
      minute,
      span,
      mode: modeText,
      classification_authority: 'streetlight_rule_engine_v2',
      count_semantics: HISTORICAL_V2_MAP_COUNT_SEMANTICS,
      window: {
        from: ctx?.hourStart
          ? ctx.hourStart.toISOString()
          : new Date(
              `${calendarDate}T${String(hour).padStart(2, '0')}:00:00.000+08:00`,
            ).toISOString(),
        to: ctx?.snapshotAt
          ? ctx.snapshotAt.toISOString()
          : new Date(
              `${calendarDate}T${String(hour).padStart(2, '0')}:59:59.999+08:00`,
            ).toISOString(),
      },
      snapshot_at: ctx?.snapshotAt ? ctx.snapshotAt.toISOString() : null,
      available_hours: HISTORICAL_V2_HOURS,
      total_features: 0,
      total_aggregates: 0,
      summary: emptyHistoricalV2Counts(),
      data: { type: 'FeatureCollection', features: [] },
    });

  if (!ctx || ctx.isFuture) {
    return emptyResponse('Rule Engine V2 outcome (future window)');
  }

  // Faults the network was carrying in this hour: activated inside it, or
  // still standing at its close on a lantern that reported inside it. No
  // nightly aggregate and no raw status reading can enter this snapshot.
  const snapshotAsOf = ctx.snapshotAt.getTime() > now.getTime() ? now : ctx.snapshotAt;
  let eventRows = null;
  if (span < 60) {
    try {
      eventRows = await historicalSubHourMapRows(calendarDate, hour, ctx);
    } catch (error) {
      console.warn('[historical] sub-hour window from the night failed:', error.message);
    }
  }
  if (!eventRows) eventRows = await historicalV2HourRows(ctx, snapshotAsOf);
  const hourGroups = await historicalBlackoutGroups(ctx.hourStart, snapshotAsOf);
  const allCandidateRows = await withHistoricalControllerOutputs(
    markHistoricalBlackoutRows(
      eventRows,
      blackoutMembersBetween(hourGroups, ctx.hourStart.getTime(), snapshotAsOf.getTime()),
    ),
    snapshotAsOf,
  );

  const snapshotRows = allCandidateRows.filter((row) => {
    if (
      query.parlimen &&
      normalizeParlimenFilter(row.parlimen) !== normalizeParlimenFilter(query.parlimen)
    )
      return false;
    const lat = Number(row.lat);
    const lon = Number(row.lon);
    const bounds = [query.north, query.south, query.east, query.west].map(Number);
    if (bounds.every(Number.isFinite)) {
      const [north, south, east, west] = bounds;
      if (!(lat >= south && lat <= north && lon >= west && lon <= east)) return false;
    }
    return true;
  });
  const features = snapshotRows.map(historicalV2Feature).filter(Boolean);

  return res.json({
    date: calendarDate,
    operation_date: calendarDate,
    hour,
    minute,
    span,
    mode: 'Rule Engine V2 heartbeat-classified issue window',
    classification_authority: 'streetlight_rule_engine_v2',
    count_semantics: HISTORICAL_V2_MAP_COUNT_SEMANTICS,
    window: {
      from: ctx.hourStart.toISOString(),
      to: ctx.snapshotAt.toISOString(),
    },
    snapshot_at: ctx.snapshotAt.toISOString(),
    available_hours: HISTORICAL_V2_HOURS,
    total_features: features.length,
    total_aggregates: 0,
    summary: countHistoricalV2Outcomes(snapshotRows),
    // The groups counted in this hour (summary.blackout), each with the
    // critical faults inside it.
    blackout_groups: historicalHourBlackoutGroups(hourGroups, snapshotRows),
    data: { type: 'FeatureCollection', features },
  });
}

/**
 * The hourly measure the map draws, for a whole operation day in one query.
 *
 * The map and this series sit in the same panel, so they must agree hour for
 * hour -- the panel read as self-contradicting once already, when the chart
 * plotted discrete daily outcomes against the map's hourly count. The rule
 * here is therefore a deliberate transcription of the map's own, and any
 * change to HISTORICAL_V2_MAP_COUNT_SEMANTICS has to land in both: a fault
 * counts for an hour when it activated inside it, or when it was still
 * standing at its close and the lantern reported inside it.
 *
 * Twenty-four point-in-time queries would be twenty-four scans of the event
 * log; the activation intervals are built once here and each hour is matched
 * against them.
 *
 * Returns hour-start epoch ms -> Map of "identity|rule" -> ruleId rather than
 * counts, because the caller needs both: a count per hour, and a day total
 * that does not count a lantern six times for carrying one fault through six
 * hours.
 */
/*
 * historicalV2IssuesByHour, cached per hour and shared by whoever asks first:
 * the trend (07:00-07:00) and the Historical panel's night (18:00-18:00) ask
 * for overlapping hours at the same moment, and each hour is a scan of the
 * event log. A finished hour is kept 30 minutes, one still running a minute.
 */
const HISTORICAL_HOUR_ISSUES_CACHE_MAX = 400;
const historicalHourIssuesCache = new Map();

/*
 * The area each lantern's issues count under, resolved exactly as the scoped
 * issues query resolves it (device, then its gateway, then SELMOS, the
 * "PARLIMEN " prefix dropped), cached 30 minutes per lantern.
 */
const HISTORICAL_IDENTITY_AREA_TTL_MS = 30 * 60_000;
const historicalIdentityAreaCache = new Map();

async function historicalIdentityAreas(identities = []) {
  const now = Date.now();
  const missing = [...new Set(identities)].filter(
    (id) => !(historicalIdentityAreaCache.get(id)?.expiresAt > now),
  );
  for (let index = 0; index < missing.length; index += 2000) {
    const batch = missing.slice(index, index + 2000);
    const rows = await sequelize.query(
      `
      WITH ids AS (SELECT DISTINCT unnest(ARRAY[:ids]::text[]) AS identity_key)
      SELECT i.identity_key,
             upper(regexp_replace(coalesce(nullif(btrim(d.parlimen), ''), o.parlimen, s.parliament, ''), '^PARLIMEN\\s+', '', 'i')) AS area
      FROM ids i
      LEFT JOIN selmos_node_statuses s ON s.node_id = i.identity_key OR s.lantern_id = i.identity_key
      LEFT JOIN devices d ON d.node_id = i.identity_key OR d.lantern_id = i.identity_key OR d.eui64 = i.identity_key
      LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
    `,
      { replacements: { ids: batch }, type: QueryTypes.SELECT },
    );
    const areas = new Map(batch.map((id) => [id, new Set()]));
    rows.forEach((row) => areas.get(row.identity_key)?.add(row.area));
    areas.forEach((set, id) =>
      historicalIdentityAreaCache.set(id, {
        areas: set,
        expiresAt: now + HISTORICAL_IDENTITY_AREA_TTL_MS,
      }),
    );
  }
  if (historicalIdentityAreaCache.size > 60_000) {
    for (const [id, entry] of historicalIdentityAreaCache)
      if (entry.expiresAt <= now) historicalIdentityAreaCache.delete(id);
  }
  return historicalIdentityAreaCache;
}

/*
 * An area's issues are the city's, filtered by each lantern's area. The
 * scoped SQL re-ran the whole event scan plus a location join per area and
 * per day -- 2.3-3.1 s for each of the three trend days an area click asks for
 * (performance pass, 21 Oct) -- while the city's hours are already warm. Same
 * membership test as its WHERE: any of the lantern's resolved areas.
 */
async function historicalV2IssuesByHourCached(hourWindows = [], { parlimen = null } = {}) {
  const scopeKey = normalizeParlimenFilter(parlimen) || '';
  if (scopeKey) {
    const city = await historicalV2IssuesByHourCached(hourWindows);
    const identities = [];
    city.forEach((issues) =>
      issues.forEach((_, key) => identities.push(key.slice(0, key.lastIndexOf('|')))),
    );
    const areas = await historicalIdentityAreas(identities);
    const scoped = new Map();
    city.forEach((issues, hourMs) => {
      const inArea = new Map();
      issues.forEach((ruleId, key) => {
        if (areas.get(key.slice(0, key.lastIndexOf('|')))?.areas.has(scopeKey))
          inArea.set(key, ruleId);
      });
      scoped.set(hourMs, inArea);
    });
    return scoped;
  }
  const scope = '';
  const nowMs = Date.now();
  const result = new Map();
  const pending = [];
  const missing = [];
  for (const window of hourWindows) {
    const key = `${scope}|${window.hourStart.toISOString()}|${window.snapshotAt.toISOString()}`;
    const hit = historicalHourIssuesCache.get(key);
    if (hit && hit.expiresAt > nowMs)
      pending.push(hit.promise.then((issues) => result.set(window.hourStart.getTime(), issues)));
    else missing.push({ window, key });
  }
  if (missing.length) {
    const batch = historicalV2IssuesByHour(
      missing.map((entry) => entry.window),
      { parlimen },
    );
    for (const { window, key } of missing) {
      const finished = window.snapshotAt.getTime() < nowMs - 60_000;
      const settled = window.snapshotAt.getTime() < nowMs - HISTORICAL_SETTLED_AFTER_MS;
      const promise = batch.then((byHour) => byHour.get(window.hourStart.getTime()) || new Map());
      historicalHourIssuesCache.delete(key);
      historicalHourIssuesCache.set(key, {
        promise,
        expiresAt:
          nowMs + (settled ? HISTORICAL_V2_ROWS_TTL_SETTLED_MS : finished ? 30 * 60_000 : 60_000),
      });
      promise.catch(() => historicalHourIssuesCache.delete(key));
      pending.push(promise.then((issues) => result.set(window.hourStart.getTime(), issues)));
    }
    while (historicalHourIssuesCache.size > HISTORICAL_HOUR_ISSUES_CACHE_MAX) {
      historicalHourIssuesCache.delete(historicalHourIssuesCache.keys().next().value);
    }
  }
  await Promise.all(pending);
  return result;
}

async function historicalV2IssuesByHour(hourWindows = [], { parlimen = null } = {}) {
  const windows = hourWindows.filter(
    (entry) =>
      entry?.hourStart instanceof Date &&
      entry?.snapshotAt instanceof Date &&
      Number.isFinite(entry.hourStart.getTime()) &&
      Number.isFinite(entry.snapshotAt.getTime()) &&
      entry.snapshotAt >= entry.hourStart,
  );
  if (!windows.length) return new Map();

  const dayEnd = new Date(Math.max(...windows.map((entry) => entry.snapshotAt.getTime())));
  const dayStart = new Date(Math.min(...windows.map((entry) => entry.hourStart.getTime())));
  const eventsFrom = new Date(
    dayStart.getTime() - HISTORICAL_V2_STANDING_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
  );

  // The identity -> parliament resolution costs a scan apiece on OR-ed id
  // columns. Only join it when a filter actually needs it: on the unscoped
  // city trend it roughly doubles the query on this dataset.
  const scoped = Boolean(normalizeParlimenFilter(parlimen));
  const locationCte = scoped
    ? `, ids AS (SELECT DISTINCT identity_key FROM issues),
    loc AS (
      SELECT i.identity_key, coalesce(nullif(btrim(d.parlimen), ''), o.parlimen, s.parliament, '') AS parlimen
      FROM ids i
      LEFT JOIN selmos_node_statuses s ON s.node_id = i.identity_key OR s.lantern_id = i.identity_key
      LEFT JOIN devices d ON d.node_id = i.identity_key OR d.lantern_id = i.identity_key OR d.eui64 = i.identity_key
      LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
    )`
    : '';
  const locationJoin = scoped ? 'JOIN loc ON loc.identity_key = i.identity_key' : '';
  const locationFilter = scoped
    ? `WHERE upper(regexp_replace(coalesce(loc.parlimen, ''), '^PARLIMEN\\s+', '', 'i')) = :parlimen`
    : '';

  const rows = await sequelize.query(
    `
    -- ARRAY[...] rather than CAST(:hourStarts AS timestamptz[]): Sequelize
    -- expands an array replacement into a bare comma-separated list, which
    -- only parses inside an ARRAY constructor. The two arrays are unnested
    -- together so each hour keeps its own end, which matters for the hour
    -- that is still running and ends at "now".
    WITH hours AS (
      SELECT * FROM unnest(
        ARRAY[:hourStarts]::timestamptz[],
        ARRAY[:hourEnds]::timestamptz[],
        ARRAY[:carryFroms]::timestamptz[]
      ) AS h(h_start, h_end, carry_from)
    ),
    window_events AS (
      SELECT e.identity_key, e.rule_id, e.transition, e.id,
             ${HISTORICAL_V2_OBSERVED_AT} AS observed_at,
             -- See the map's copy of this window: every rule id participates,
             -- R10 included, because closing an interval is about the engine
             -- moving off a rule, not about which rules are counted. Both run
             -- on the reading's clock (HISTORICAL_V2_OBSERVED_AT), which is
             -- what keeps the series and the map agreeing hour for hour.
             lead(${HISTORICAL_V2_OBSERVED_AT}) OVER (
               PARTITION BY e.identity_key ORDER BY ${HISTORICAL_V2_OBSERVED_AT}, e.id
             ) AS superseded_at
      FROM streetlight_rule_events e
      WHERE ${HISTORICAL_V2_OBSERVED_AT} >= :eventsFrom
        AND ${HISTORICAL_V2_OBSERVED_AT} <= :dayEnd
    ),
    activations AS (
      SELECT * FROM window_events
      WHERE transition = 'ACTIVATED'
        -- R10 under-voltage is a warning, not a fault. Keep in step with
        -- HISTORICAL_V2_FAULT_RULES and the map's query.
        AND rule_id IN ('R04', 'R05', 'R06', 'R07', 'R08', 'R09', 'R11', 'R12', 'R13', 'R14', 'R15', 'R16', 'R17', 'R18', 'R19', 'R20')
    ),
    -- The two halves of the measure, kept apart so each is a plain join the
    -- planner can hash rather than one OR it has to evaluate row by row.
    -- UNION, not UNION ALL: a fault that both started in an hour and was
    -- still standing at its close is one issue.
    issues AS (
      -- (a) activated inside the hour.
      SELECT h.h_start, a.identity_key, a.rule_id
      FROM hours h
      JOIN activations a
        ON a.observed_at >= h.h_start
       AND a.observed_at <= h.h_end
      UNION
      -- (b) already standing when the hour opened, still unresolved at its
      -- close, and the lantern reported between the hour's carry_from and its
      -- close (historicalCarryFromMs: this evening's 18:00 at night, the
      -- hour's own start by day). One index probe per candidate on
      -- (identity_key, source_timestamp), the map's own condition.
      SELECT h.h_start, a.identity_key, a.rule_id
      FROM hours h
      JOIN activations a
        ON a.observed_at < h.h_start
       -- Each hour looks back exactly as far as the map does for that same
       -- hour. One window for the whole day (the earliest hour's) would let a
       -- later hour count faults the map itself excludes.
       AND a.observed_at >= h.h_start - CAST(:lookbackDays AS int) * interval '1 day'
       AND coalesce(a.superseded_at, 'infinity'::timestamptz) > h.h_end
      WHERE EXISTS (
        SELECT 1
        FROM canonical_node_observations o
        WHERE o.identity_key = a.identity_key
          AND o.source_timestamp >= h.carry_from
          AND o.source_timestamp <= h.h_end
      )
    )${locationCte}
    SELECT i.h_start, i.identity_key, i.rule_id
    FROM issues i
    ${locationJoin}
    ${locationFilter}
  `,
    {
      replacements: {
        eventsFrom,
        dayStart,
        dayEnd,
        hourStarts: windows.map((entry) => entry.hourStart.toISOString()),
        hourEnds: windows.map((entry) => entry.snapshotAt.toISOString()),
        carryFroms: windows.map((entry) =>
          new Date(historicalCarryFromMs(entry.hourStart.getTime())).toISOString(),
        ),
        lookbackDays: HISTORICAL_V2_STANDING_LOOKBACK_DAYS,
        ...(scoped ? { parlimen: normalizeParlimenFilter(parlimen) } : {}),
      },
      type: QueryTypes.SELECT,
    },
  );

  const byHour = new Map();
  for (const row of rows) {
    const key = new Date(row.h_start).getTime();
    let issues = byHour.get(key);
    if (!issues) {
      issues = new Map();
      byHour.set(key, issues);
    }
    // Keyed by lantern AND rule: two V2 fault types on one lantern are two
    // legitimate issues, exactly as the map counts them.
    issues.set(
      `${String(row.identity_key).toUpperCase()}|${String(row.rule_id).toUpperCase()}`,
      row.rule_id,
    );
  }
  return byHour;
}

// Counts an hour's issue map the same way countHistoricalV2Outcomes counts
// rows, so the two paths can never bucket a rule differently. groupOf
// (issueKey, ruleId) names the blackout group a power loss was part of, as
// markHistoricalBlackoutRows does on the map.
// statusOf(issueKey, ruleId) is the issue's status in that hour; by default
// its rule's.
function countHistoricalV2RuleIds(ruleIdsByIssue, groupOf = null, statusOf = null) {
  const counts = emptyHistoricalV2Counts();
  if (!ruleIdsByIssue) return counts;
  const groups = new Set();
  for (const [issueKey, ruleId] of ruleIdsByIssue) {
    const key = historicalV2CountKey(
      statusOf ? statusOf(issueKey, ruleId) : historicalV2StatusForRule(ruleId),
    );
    if (!key) continue;
    counts[key] += 1;
    counts.all_faults += 1;
    const groupId = groupOf?.(issueKey, ruleId);
    if (groupId) {
      groups.add(groupId);
      counts.blackout_lanterns += 1;
    }
  }
  counts.blackout = groups.size;
  return counts;
}

/*
 * The trend is one query over a whole operation day of observations (~20s on a
 * cold disk, several hundred MB of sort spill) and it had no cache: the Live
 * map's Historical warm-up asks for three days on every page load, so every
 * reload re-ran all three beside the live requests. Same TTL policy as the
 * rows cache above: a finished operation day is held for 10 minutes, the one
 * still running for 30 seconds. Concurrent identical requests share one build.
 */
const HISTORICAL_V2_TREND_CACHE_MAX = 64;
const historicalV2TrendCache = new Map();
const historicalV2TrendInFlight = new Map();

// A day's trend: under way 30 s, finished 10 min, settled (ended over 6 h
// ago) 2 h; an expired one is served at once while it is rebuilt behind it,
// up to six of its lifetimes old (performance pass, 21 Oct).
function refreshHistoricalV2Trend(calendarDate, query, cacheKey) {
  let build = historicalV2TrendInFlight.get(cacheKey);
  if (build) return build;
  build = buildHistoricalV2IssueTrend(calendarDate, query)
    .then((result) => {
      const dayEndMs = new Date(
        `${addDaysToMalaysiaDate(calendarDate, 1)}T06:59:59.999+08:00`,
      ).getTime();
      const ttl = !result.dayFinished
        ? HISTORICAL_V2_ROWS_TTL_TODAY_MS
        : Date.now() - dayEndMs > HISTORICAL_SETTLED_AFTER_MS
          ? HISTORICAL_V2_ROWS_TTL_SETTLED_MS
          : HISTORICAL_V2_ROWS_TTL_MS;
      historicalV2TrendCache.delete(cacheKey);
      historicalV2TrendCache.set(cacheKey, {
        payload: result.payload,
        expiresAt: Date.now() + ttl,
        staleUntil: Date.now() + 6 * ttl,
      });
      if (historicalV2TrendCache.size > HISTORICAL_V2_TREND_CACHE_MAX) {
        historicalV2TrendCache.delete(historicalV2TrendCache.keys().next().value);
      }
      return result;
    })
    .finally(() => {
      historicalV2TrendInFlight.delete(cacheKey);
    });
  historicalV2TrendInFlight.set(cacheKey, build);
  return build;
}

async function historicalV2TrendPayload(calendarDate, query = {}, { awaitRefresh = false } = {}) {
  const cacheKey = `${calendarDate}|${normalizeParlimenFilter(query.parlimen) || ''}`;
  const cached = historicalV2TrendCache.get(cacheKey);
  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.payload;
  if (cached && cached.staleUntil > now && !awaitRefresh) {
    refreshHistoricalV2Trend(calendarDate, query, cacheKey).catch((error) => {
      console.warn('[historical-trend] refresh failed:', error.message);
    });
    return cached.payload;
  }
  return (await refreshHistoricalV2Trend(calendarDate, query, cacheKey)).payload;
}

// Always true once answered, so historicalIssueTrend never falls through to
// the retired raw-telemetry trend below -- whatever `res.json` returns.
async function sendHistoricalV2IssueTrend(res, calendarDate, query = {}) {
  res.json(await historicalV2TrendPayload(calendarDate, query));
  return true;
}

async function buildHistoricalV2IssueTrend(calendarDate, query = {}) {
  const now = new Date();
  const startOfDay = new Date(`${calendarDate}T07:00:00.000+08:00`);
  const nextDate = addDaysToMalaysiaDate(calendarDate, 1);
  const endOfDay = new Date(`${nextDate}T06:59:59.999+08:00`);
  const effectiveEnd = now < endOfDay ? now : endOfDay;

  const hourContexts = HISTORICAL_V2_HOURS.map((hour) => ({
    hour,
    ctx: getHistoricalV2HourContext(calendarDate, hour, now),
  }));

  const windows = hourContexts
    .filter(({ ctx }) => ctx && !ctx.isFuture && ctx.hourStart)
    .map(({ hour, ctx }) => ({
      hour,
      hourStart: ctx.hourStart,
      // An hour that is still running can only be reviewed up to now, the
      // same clamp the map applies to its own snapshot instant.
      snapshotAt: ctx.snapshotAt > now ? now : ctx.snapshotAt,
    }));

  const issuesByHour = await historicalV2IssuesByHourCached(windows, { parlimen: query.parlimen });
  const dayGroups = windows.length ? await historicalBlackoutGroups(startOfDay, effectiveEnd) : [];
  const windowByHour = new Map(windows.map((entry) => [entry.hour, entry]));

  // Each R08 issue judged at its own hour's end, as the map judges that hour
  // (withHistoricalControllerOutputs): the node's fault while its controller
  // was holding the lamp off.
  const identityOfIssue = (issueKey) => issueKey.slice(0, issueKey.lastIndexOf('|'));
  const hourEndMs = (entry) => entry.snapshotAt.getTime();
  const r08Pairs = [];
  for (const entry of windows) {
    (issuesByHour.get(entry.hourStart.getTime()) || new Map()).forEach((ruleId, issueKey) => {
      if (String(ruleId).toUpperCase() === 'R08')
        r08Pairs.push({ identity: identityOfIssue(issueKey), atMs: hourEndMs(entry) });
    });
  }
  let outputsAt = new Map();
  if (r08Pairs.length) {
    try {
      outputsAt = await controllerOutputsAt(r08Pairs);
    } catch (error) {
      console.warn('[historical-trend] controller outputs unavailable:', error.message);
    }
  }
  const statusAt = (atMs) => (issueKey, ruleId) =>
    historicalV2StatusForRow({
      rule_id: ruleId,
      node_outputs: outputsAt.get(controllerOutputsKey(identityOfIssue(issueKey), atMs)) ?? null,
    });
  // The day headline takes each issue's status from the last hour it stood in.
  const dayStatus = new Map();

  // Union of the hours, so a lantern carrying one fault through six hours is
  // one lantern in the day headline rather than six. A power loss that was
  // part of a blackout group in any hour keeps that group in the headline.
  const dayIssues = new Map();
  const dayGroupOf = new Map();

  const trendData = hourContexts.map(({ hour, ctx }) => {
    if (!ctx || ctx.isFuture) {
      return {
        hour,
        time: `${String(hour).padStart(2, '0')}:00`,
        critical: null,
        blackout: null,
        blackout_lanterns: null,
        supply_fault: null,
        lantern_fault: null,
        day_burner: null,
        sensor_fault: null,
        node_fault: null,
        asset_fault: null,
        all_faults: null,
        total: null,
      };
    }

    const issues = issuesByHour.get(ctx.hourStart.getTime()) || new Map();
    const hourEnd = windowByHour.get(hour)?.snapshotAt || ctx.snapshotAt;
    const members = blackoutMembersBetween(dayGroups, ctx.hourStart.getTime(), hourEnd.getTime());
    const groupOf = (issueKey, ruleId) => {
      const identity = issueKey.slice(0, issueKey.lastIndexOf('|'));
      return isGroupedPowerLoss(identity, ruleId, members) ? members.get(identity).group.id : null;
    };
    const statusOf = statusAt(hourEnd.getTime());
    issues.forEach((ruleId, key) => {
      dayIssues.set(key, ruleId);
      dayStatus.set(key, statusOf(key, ruleId));
      const groupId = groupOf(key, ruleId);
      if (groupId && !dayGroupOf.has(key)) dayGroupOf.set(key, groupId);
    });
    const hourly = countHistoricalV2RuleIds(issues, groupOf, statusOf);

    return {
      hour,
      time: `${String(hour).padStart(2, '0')}:00`,
      ...hourly,
      total: hourly.all_faults,
    };
  });

  const summary = countHistoricalV2RuleIds(
    dayIssues,
    (issueKey) => dayGroupOf.get(issueKey) || null,
    (issueKey, ruleId) => dayStatus.get(issueKey) || historicalV2StatusForRule(ruleId),
  );

  const peakStandingHour = trendData.reduce((max, current) => {
    if (current.all_faults === null || current.all_faults === undefined) return max;
    if (!max || current.all_faults > max.all_faults) return current;
    return max;
  }, null);

  const maxCriticalHour = trendData.reduce((max, current) => {
    if (current.critical === null || current.critical === undefined) return max;
    if (!max || current.critical > max.critical) return current;
    return max;
  }, null);

  const payload = {
    date: calendarDate,
    operation_date: calendarDate,
    mode: 'Rule Engine V2 hourly standing issues',
    classification_authority: 'streetlight_rule_engine_v2',
    count_semantics: HISTORICAL_V2_MAP_COUNT_SEMANTICS,
    series_semantics: HISTORICAL_V2_MAP_COUNT_SEMANTICS,
    // The day total is the union of the hours, not their sum.
    summary_semantics: 'operation_day_unique_lantern_faults',
    window: {
      from: startOfDay.toISOString(),
      to: endOfDay.toISOString(),
    },
    snapshot_at: effectiveEnd.toISOString(),
    available_hours: HISTORICAL_V2_HOURS,
    total_features: summary.all_faults,
    total_aggregates: 0,
    peak_critical_hour: maxCriticalHour?.hour ?? null,
    peak_heartbeat_issue_hour: peakStandingHour?.hour ?? null,
    peak_heartbeat_issue_count: peakStandingHour?.all_faults ?? null,
    summary,
    trend: trendData,
    trendData,
  };
  return { payload, dayFinished: now >= endOfDay };
}

/**
 * GET /analytics/historical-issue-map
 *
 * Query params:
 *   date         – YYYY-MM-DD (required)
 *   hour         – 0..23 (required)
 *   north, south, east, west – viewport bounds (optional)
 *   zoom         – map zoom level (optional, used for aggregate grid sizing)
 *   aggregate    – if truthy, also return aggregate bar features
 *   issues_only  – if truthy, only return lanterns with an active issue
 *   parlimen     – optional parliament filter
 */
/*
 * The Historical map's right panel, laid out like the live one (user spec
 * 2026-10-20): every lantern of the scope classified on the live map's four
 * sections plus the Control profile, as of the end of the reviewed hour
 * (historicalAreaStateService). The faults are the hex bars' own hour rows,
 * so a count here and the bars never disagree. `parlimen` scopes it to an
 * area; `points=1` also returns each lantern (packed), for an area's lantern
 * view and for hex bars built from one panel row.
 */
const HISTORICAL_AREA_POINT_FIELDS = [
  'identity_key',
  'lantern_id',
  'node_id',
  'eui64',
  'group_id',
  'lat',
  'lng',
  'operating',
  'inferred',
  'device',
  'site',
  'lifecycle',
  'newly_installed',
  'control_target',
  'control_source',
  'rule_id',
  'fresh',
  'late_power_on_min',
  'field_report_type',
  'blackout_group_id',
  // The lantern's last reading inside the hour, for the drawer's Last
  // Heartbeat; null when it sent none.
  'last_heartbeat_at',
  // True for a project / accident lantern whose period has ended (the panel's
  // Pending Review row), else null. Without it the panel's own count of the
  // lanterns read 0 against the counts' 16 (27 Nov 2026). Last, so a website
  // from before reads the other fields unchanged.
  'review_due',
];
const HISTORICAL_PLACEHOLDER_KEYS = new Set(['DEFAULT', 'NULL', '-', '1', '2', '']);

/*
 * A whole operation night (18:00 to 18:00), read once and classified hour by
 * hour: the panel's hour and the chart of a picked row then come from the
 * same classification, so the chart's point at an hour is the row's number at
 * that hour (user, 2026-10-20). The faults are the hourly V2 issues the trend
 * plots (historicalV2IssuesByHour, the map's own standing-or-activated rule).
 */
const HISTORICAL_NIGHT_HOURS = [
  18, 19, 20, 21, 22, 23, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17,
];
const historicalOperationDateOf = (date, hour) =>
  hour >= 7 && hour <= 17 ? addDaysToMalaysiaDate(date, -1) : date;
const HISTORICAL_NIGHT_CACHE_MAX = 6;
const historicalNightCache = new Map();

function historicalNightWindows(opDate, now) {
  return HISTORICAL_NIGHT_HOURS.map((hour) => {
    const requestDate = hour >= 7 && hour <= 17 ? addDaysToMalaysiaDate(opDate, 1) : opDate;
    return { hour, ctx: getHistoricalV2HourContext(requestDate, hour, now) };
  }).filter((window) => window.ctx && !window.ctx.isFuture && window.ctx.hourStart);
}

/*
 * A night's inputs that belong to the night itself -- its readings, faults,
 * events and verdicts -- and so never change once it has settled (unless it is
 * re-judged; see historicalNightStore.js). These are what a cold night spends
 * its time on, and what is kept in the database for a settled night.
 * `track.incomplete` is set when any of them fell back to an empty answer: such
 * a night is drawn, as before, but never kept.
 */
async function loadHistoricalNightInputs(opDate, windows, fromMs, toMs, now, track) {
  const settled = (promise, fallback, label) =>
    promise.catch((error) => {
      track.incomplete = true;
      console.warn(`[historical-night] ${label} unavailable:`, error.message);
      return fallback;
    });
  const evenings = [addDaysToMalaysiaDate(opDate, -1), opDate];
  const [
    heardHours,
    readingsByHour,
    underEvents,
    transitions,
    reports,
    issuesByHour,
    groups,
    ...lateLists
  ] = await Promise.all([
    readingHoursForNight(fromMs, toMs),
    hourlyReadingsForNight(fromMs, toMs),
    settled(underVoltageEventsForNight(fromMs, toMs), new Map(), 'under-voltage'),
    settled(operatingTransitionsForNight(toMs), new Map(), 'operating states'),
    settled(fieldReportsForNight(fromMs, toMs), new Map(), 'field reports'),
    historicalV2IssuesByHourCached(
      windows.map(({ ctx }) => ({
        hourStart: ctx.hourStart,
        snapshotAt: new Date(Math.min(ctx.snapshotAt.getTime(), now.getTime())),
      })),
    ),
    settled(historicalBlackoutGroups(new Date(fromMs), new Date(toMs)), [], 'blackout groups'),
    ...evenings.map((evening) =>
      settled(latePowerOnVerdictsFor(evening), new Map(), 'late power ON'),
    ),
  ]);
  // The controller outputs behind each hour's lamp-not-lighting faults, in one
  // lookup for the night.
  const r08Pairs = [];
  for (const { ctx } of windows) {
    const atMs = Math.min(ctx.snapshotAt.getTime(), now.getTime());
    for (const [key, ruleId] of issuesByHour.get(ctx.hourStart.getTime()) || []) {
      if (String(ruleId).toUpperCase() === 'R08')
        r08Pairs.push({ identity: key.slice(0, key.lastIndexOf('|')), atMs });
    }
  }
  const outputs = r08Pairs.length
    ? await settled(controllerOutputsAt(r08Pairs), new Map(), 'controller outputs')
    : new Map();
  return {
    heardHours,
    readingsByHour,
    underEvents,
    transitions,
    reports,
    issuesByHour,
    groups,
    outputs,
    lateLists,
  };
}

// What may legitimately change after the night (the register, profiles,
// install dates, settings): read fresh every time, kept or not.
function loadHistoricalNightCurrent() {
  const settled = (promise, fallback, label) =>
    promise.catch((error) => {
      console.warn(`[historical-night] ${label} unavailable:`, error.message);
      return fallback;
    });
  return Promise.all([
    // A silent entry on a pole another node now reports from is not drawn
    // (replacedRegisterEntries.js, 10 Nov).
    loadAreaLanterns({}).then(withoutReplacedEntries),
    settled(loadControlProfiles(), null, 'control profiles'),
    settled(loadLanternStates(), new Map(), 'lantern states'),
    settled(loadInstalledAssets(), new Map(), 'installed assets'),
    settled(loadAssetLifecycleSettings(), null, 'lifecycle settings'),
    settled(loadRecentReplacements(), new Map(), 'replacements'),
  ]).then(([lanterns, profiles, states, assets, settings, replacements]) => ({
    lanterns,
    profiles,
    states,
    assets,
    settings,
    replacements,
  }));
}

// The code a kept night's inputs came from (historicalNightStore.js).
const HISTORICAL_NIGHT_STORE_LOGIC = storeLogicOf(
  loadHistoricalNightInputs,
  readingHoursForNight,
  hourlyReadingsForNight,
  underVoltageEventsForNight,
  operatingTransitionsForNight,
  fieldReportsForNight,
  historicalV2IssuesByHourCached,
  historicalV2IssuesByHour,
  historicalCarryFromMs,
  historicalBlackoutGroups,
  latePowerOnVerdictsFor,
  controllerOutputsAt,
);

// A night is kept once it is complete and ended over 6 hours ago -- the point
// after which late readings stop landing (HISTORICAL_SETTLED_AFTER_MS).
function isKeepableNight(windows, nowMs) {
  if (windows.length !== HISTORICAL_NIGHT_HOURS.length) return false;
  const endMs = windows[windows.length - 1].ctx.snapshotAt.getTime();
  return nowMs - endMs > HISTORICAL_SETTLED_AFTER_MS;
}

async function loadHistoricalNight(opDate, { keep = true, awaitKeep = false } = {}) {
  const now = new Date();
  const windows = historicalNightWindows(opDate, now);
  if (!windows.length) return { opDate, windows, finished: false };
  const fromMs = windows[0].ctx.hourStart.getTime();
  const toMs = Math.min(windows[windows.length - 1].ctx.snapshotAt.getTime(), now.getTime());
  const keepable = keep && isKeepableNight(windows, now.getTime());
  // A minute's margin, so a re-judge that commits while this builds is never
  // older than the build it should invalidate.
  const builtAt = new Date(now.getTime() - 60_000);
  const currentPromise = loadHistoricalNightCurrent();
  let inputs = null;
  if (keepable) {
    inputs = await readStoredNight({ opDate, logic: HISTORICAL_NIGHT_STORE_LOGIC }).catch(
      (error) => {
        console.warn(`[historical-store] night ${opDate} unreadable:`, error.message);
        return null;
      },
    );
  }
  if (!inputs) {
    const track = { incomplete: false };
    inputs = await loadHistoricalNightInputs(opDate, windows, fromMs, toMs, now, track);
    if (keepable && !track.incomplete) {
      const keeping = saveStoredNight({
        opDate,
        logic: HISTORICAL_NIGHT_STORE_LOGIC,
        fromMs,
        toMs,
        builtAt,
        inputs,
      }).catch((error) =>
        console.warn(`[historical-store] night ${opDate} not kept:`, error.message),
      );
      if (awaitKeep) await keeping;
    }
  }
  const { lanterns, profiles, states, assets, settings, replacements } = await currentPromise;
  const {
    heardHours,
    readingsByHour,
    underEvents,
    transitions,
    reports,
    issuesByHour,
    groups,
    outputs,
    lateLists,
  } = inputs;
  const evenings = [addDaysToMalaysiaDate(opDate, -1), opDate];
  // Each evening's late lanterns, shown from 20:00 on (user, 18 Nov 2026):
  // first heard at or after 20:00 (countsAsLate, which reads the 'cleared'
  // verdicts kept before that day too); the hours before 20:00 show none.
  const lateByEvening = new Map(
    evenings.map((evening, index) => {
      const minutes = new Map();
      for (const [identity, verdict] of lateLists[index] || []) {
        if (!countsAsLate(verdict, evening)) continue;
        minutes.set(String(identity).toUpperCase(), Math.round(Number(verdict.delayMinutes) || 0));
      }
      return [evening, { minutes, countFrom: countFromMs(evening) }];
    }),
  );
  // Everything about a lantern that does not change from hour to hour, found
  // once for the night: its keys, its histories and when it was installed.
  const days = Number(settings?.newly_installed?.days) || currentNewlyInstalledDays();
  const firstOf = (map, keys) => {
    for (const key of keys) if (map.has(key)) return map.get(key);
    return null;
  };
  const entries = lanterns.map((lantern) => {
    const keys = [lantern.identity_key, lantern.node_id, lantern.eui64]
      .map((value) =>
        String(value ?? '')
          .trim()
          .toUpperCase(),
      )
      .filter((key) => !HISTORICAL_PLACEHOLDER_KEYS.has(key));
    const installation = installationOf(firstOf(states, keys), firstOf(assets, keys), {
      nowMs: toMs,
      days,
      replacedAt: firstOf(replacements, keys),
    });
    const installedMs = installation?.installedAt
      ? new Date(installation.installedAt).getTime()
      : NaN;
    return {
      lantern,
      keys,
      parlimenKey: normalizeParlimenFilter(lantern.parlimen),
      heard: keys.map((key) => heardHours.get(key)).filter(Boolean),
      transitions: firstOf(transitions, keys),
      under: keys.map((key) => underEvents.get(key)).filter(Boolean),
      reports: keys.map((key) => reports.get(key)).filter(Boolean),
      installedMs: Number.isFinite(installedMs) ? installedMs : null,
    };
  });
  return {
    entries,
    newlyInstalledMs: days * 86400000,
    opDate,
    windows,
    finished:
      windows.length === HISTORICAL_NIGHT_HOURS.length &&
      toMs >= windows[windows.length - 1].ctx.snapshotAt.getTime(),
    lanterns,
    heardHours,
    readingsByHour,
    underEvents,
    transitions,
    reports,
    issuesByHour,
    groups,
    outputs,
    profiles,
    lateByEvening,
    // When this build began reading its inputs: a judged window carries into
    // the next rebuild only if it had settled by then (historicalResultCarry).
    inputsAtMs: now.getTime(),
    hourResults: new Map(),
    subResults: new Map(),
  };
}

/*
 * A night under way is rebuilt each minute, a finished one every 2 hours
 * (was 30 minutes); in between, an expired night is served at once while it
 * is rebuilt behind it -- up to 10 minutes old under way, 6 hours finished --
 * so stepping hours never waits on the 3-14 s rebuild (performance pass,
 * user 21 Oct). `awaitRefresh`: the warm-up waits for the rebuild instead.
 */
function buildHistoricalNight(opDate) {
  const promise = loadHistoricalNight(opDate).then((night) => withCarriedResults(opDate, night));
  const entry = { promise, night: null, expiresAt: Date.now() + 60_000, staleUntil: 0 };
  promise.then(
    (night) => {
      const finished = night.finished === true;
      Object.assign(entry, {
        night,
        expiresAt: Date.now() + (finished ? 2 * 60 * 60_000 : 60_000),
        staleUntil: Date.now() + (finished ? 6 * 60 * 60_000 : 10 * 60_000),
      });
      const current = historicalNightCache.get(opDate);
      // A rebuild replaces the night it refreshes only once it has landed.
      if (current !== entry && (!current?.night || current.rebuild === entry)) {
        historicalNightCache.delete(opDate);
        historicalNightCache.set(opDate, entry);
      }
    },
    () => {
      const current = historicalNightCache.get(opDate);
      if (current === entry) historicalNightCache.delete(opDate);
      else if (current?.rebuild === entry) current.rebuild = null;
    },
  );
  return entry;
}

/*
 * The hours the night being replaced had already judged, carried into its
 * rebuild when they had settled (historicalResultCarry.js). Without the
 * rewrite list nothing is carried: the rebuild judges afresh, as before.
 */
async function withCarriedResults(opDate, night) {
  const previous = historicalNightCache.get(opDate)?.night;
  if (!previous?.hourResults || !night?.hourResults || previous === night) return night;
  try {
    const sinceMs = carryRewritesSince([
      ...previous.hourResults.values(),
      ...previous.subResults.values(),
    ]);
    if (sinceMs === null) return night;
    const rewrites = await historicalStoreRewritesSince(sinceMs);
    if (!rewrites) return night;
    const nowMs = Date.now();
    night.hourResults = carriedHistoricalResults(previous.hourResults, { nowMs, rewrites });
    night.subResults = carriedHistoricalResults(previous.subResults, {
      nowMs,
      rewrites,
      max: HISTORICAL_SUB_HOUR_RESULTS_MAX,
    });
  } catch (error) {
    console.warn(`[historical] night ${opDate}: judged hours not carried:`, error.message);
  }
  return night;
}

async function historicalNight(opDate, { awaitRefresh = false } = {}) {
  const cached = historicalNightCache.get(opDate);
  const now = Date.now();
  // Fresh, or its first build still running: wait for that one.
  if (cached && (cached.expiresAt > now || !cached.night)) return cached.promise;
  if (cached?.night && cached.staleUntil > now) {
    if (!cached.rebuild) cached.rebuild = buildHistoricalNight(opDate);
    return awaitRefresh ? cached.rebuild.promise : cached.night;
  }
  const entry = buildHistoricalNight(opDate);
  historicalNightCache.delete(opDate);
  historicalNightCache.set(opDate, entry);
  while (historicalNightCache.size > HISTORICAL_NIGHT_CACHE_MAX)
    historicalNightCache.delete(historicalNightCache.keys().next().value);
  return entry.promise;
}

/*
 * Keeps the night Historical opens on (the latest operation night, from its
 * 18:00) and the night before it -- the "vs yesterday" comparison -- built
 * ahead of the first visit: every elapsed hour's issue-map rows and the
 * panel's night, one query at a time, every 10 minutes. Only what has expired
 * is rebuilt, so a settled night costs nothing between its 2-hour refreshes.
 */
let historicalWarmupRunning = false;
export async function warmHistoricalNights({ now = new Date() } = {}) {
  if (historicalWarmupRunning) return { skipped: true };
  historicalWarmupRunning = true;
  const started = Date.now();
  let hours = 0;
  try {
    const shifted = new Date(now.getTime() + 8 * 60 * 60_000);
    const today = shifted.toISOString().slice(0, 10);
    const latest = shifted.getUTCHours() >= 18 ? today : addDaysToMalaysiaDate(today, -1);
    for (const opDate of [latest, addDaysToMalaysiaDate(latest, -1)]) {
      for (const { ctx } of historicalNightWindows(opDate, new Date())) {
        const asOf = ctx.snapshotAt.getTime() > Date.now() ? new Date() : ctx.snapshotAt;
        await historicalV2HourRows(ctx, asOf, { awaitRefresh: true });
        hours += 1;
      }
      const night = await historicalNight(opDate, { awaitRefresh: true });
      // The city's panel counts of every settled hour, with and without the
      // diagnostics, so the first step onto an hour and a picked row's chart
      // (historical-area-series, every hour of both nights) find them judged
      // (user, 27 Nov 2026). Rebuilds carry them for half an hour, so each is
      // judged about once per half hour; already judged ones cost nothing.
      for (const window of night?.windows || []) {
        if (window.ctx.snapshotAt.getTime() + HISTORICAL_CARRY_SETTLED_MS > Date.now()) continue;
        for (const hideDiagnostics of [false, true]) {
          classifyHistoricalNightHour(night, window, { hideDiagnostics });
          await new Promise((resolve) => setImmediate(resolve));
        }
      }
    }
    // The two nights' 15- and 30-minute parts, so the first step below an
    // hour finds them read (user, 2 Nov). One at a time; only what expired,
    // which for the finished night before is once every 2 hours.
    for (const opDate of [latest, addDaysToMalaysiaDate(latest, -1)]) {
      const frame = historicalNightFrame(opDate);
      if (!frame.windows.length) continue;
      const options = { awaitRefresh: true };
      await historicalSubHourIssues(frame, 15, options);
      await historicalNightActivations(frame, options);
      await historicalQuarterReadings(frame, options);
      await historicalSubHourIssues(frame, 30, options);
    }
    // The trend days the tab asks for on opening (the night's date, the day
    // before and the day after), and one area's, which resolves every
    // lantern's area for the area trends.
    for (const date of [
      addDaysToMalaysiaDate(latest, -1),
      latest,
      addDaysToMalaysiaDate(latest, 1),
    ]) {
      await historicalV2TrendPayload(date, {}, { awaitRefresh: true });
    }
    await historicalV2TrendPayload(latest, { parlimen: 'SEPUTEH' }, { awaitRefresh: true });
    return { hours, ms: Date.now() - started };
  } catch (error) {
    console.warn('[historical-warm] failed:', error.message);
    return { hours, error: error.message };
  } finally {
    historicalWarmupRunning = false;
  }
}

export function startHistoricalWarmup({ firstDelayMs = 3 * 60_000, everyMs = 10 * 60_000 } = {}) {
  const run = () =>
    warmHistoricalNights().then((result) => {
      if (result?.ms > 5000)
        console.log(`[historical-warm] ${result.hours} hours warm in ${result.ms} ms`);
    });
  const first = setTimeout(run, firstDelayMs);
  const timer = setInterval(run, everyMs);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

/*
 * Keeps the last 30 settled nights in the database before anyone opens them
 * (historicalNightStore.js). One step per run -- a night's inputs, or the
 * hours of a night already kept -- and only in quiet time: the operators'
 * heavy-job windows, no backup, load and disk low (isQuietForFill). A cold night
 * is ~50 s of reading, its hours ~2-5 s each, with a pause between hours. It
 * builds outside the in-memory caches, so it never pushes out the nights the
 * operators are looking at. A night older than 30 is kept on its first visit.
 */
const HISTORICAL_STORE_FILL_NIGHTS = 30;
const HISTORICAL_STORE_FILL_HOUR_PAUSE_MS = 3000;
let historicalStoreFillRunning = false;
export async function fillHistoricalStore({ nights = HISTORICAL_STORE_FILL_NIGHTS } = {}) {
  if (historicalStoreFillRunning) return { skipped: 'already running' };
  historicalStoreFillRunning = true;
  try {
    const quiet = await isQuietForFill();
    if (!quiet.quiet) return { skipped: quiet.why };
    const shifted = new Date(Date.now() + 8 * 60 * 60_000);
    const today = shifted.toISOString().slice(0, 10);
    const latest = shifted.getUTCHours() >= 18 ? today : addDaysToMalaysiaDate(today, -1);
    const keptNights = await storedNightDates({ logic: HISTORICAL_NIGHT_STORE_LOGIC });
    for (let back = 0; back <= nights; back += 1) {
      const opDate = addDaysToMalaysiaDate(latest, -back);
      const windows = historicalNightWindows(opDate, new Date());
      if (!isKeepableNight(windows, Date.now())) continue;
      if (!keptNights.has(opDate)) {
        const started = Date.now();
        await loadHistoricalNight(opDate, { awaitKeep: true });
        return { night: opDate, ms: Date.now() - started };
      }
      const fromMs = windows[0].ctx.hourStart.getTime();
      const toMs = windows[windows.length - 1].ctx.hourStart.getTime() + 1;
      const keptHours = await storedHourStarts({
        fromMs,
        toMs,
        logic: HISTORICAL_HOUR_ROWS_STORE_LOGIC,
      });
      const missing = windows.filter(({ ctx }) => !keptHours.has(ctx.hourStart.getTime()));
      if (!missing.length) continue;
      const started = Date.now();
      let built = 0;
      for (const { ctx } of missing) {
        if (built && built % 6 === 0 && !(await isQuietForFill()).quiet) break;
        await keptOrBuiltHourRows(ctx, ctx.snapshotAt);
        built += 1;
        await new Promise((resolve) => setTimeout(resolve, HISTORICAL_STORE_FILL_HOUR_PAUSE_MS));
      }
      return { hours: opDate, built, ms: Date.now() - started };
    }
    return { idle: true };
  } catch (error) {
    console.warn('[historical-store] fill failed:', error.message);
    return { error: error.message };
  } finally {
    historicalStoreFillRunning = false;
  }
}

// First run an hour after start: never heavy work on a freshly started API.
export function startHistoricalStoreFill({
  firstDelayMs = 60 * 60_000,
  everyMs = 10 * 60_000,
} = {}) {
  const run = () =>
    // Only the copy holding the lead (runtime/leadership.js).
    (holdsLead() ? fillHistoricalStore() : Promise.resolve(null)).then((result) => {
      if (result?.night || result?.hours) console.log('[historical-store] kept', result);
    });
  const first = setTimeout(run, firstDelayMs);
  const timer = setInterval(run, everyMs);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

// For the store check script: build a night with or without the kept copy.
export const loadHistoricalNightForCheck = (opDate, options) =>
  loadHistoricalNight(opDate, options);
export const classifyHistoricalNightHourForCheck = (...args) =>
  classifyHistoricalNightHour(...args);
export const historicalHourRowsForCheck = async (calendarDate, hour) => {
  const ctx = getHistoricalV2HourContext(calendarDate, hour, new Date());
  const live = (
    await historicalV2EventsOutcomeRows(ctx.hourStart, ctx.snapshotAt, {
      includeLocations: true,
      carryStanding: true,
    })
  ).map(slimHourRow);
  await keptOrBuiltHourRows(ctx, ctx.snapshotAt);
  return { ctx, live, logic: HISTORICAL_HOUR_ROWS_STORE_LOGIC };
};

// One hour of a night, for the scope: counts, and each lantern when asked.
// A 15- or 30-minute window (historicalSubHourWindow) brings its own faults,
// readings and controller outputs; an hour reads the night's.
//
// `match` (tokens, with withPoints): only the lanterns matching one of them
// are kept (historicalPointMatch.js, 9 Dec 2026). That result is cached on
// its own key and holds a few hundred lanterns instead of the city's 40,000;
// the counts are the whole scope's either way.
function classifyHistoricalNightHour(
  night,
  window,
  { parlimen = null, group = null, hideDiagnostics = false, withPoints = false, match = null },
) {
  // A street inside the area, as the panel scopes it (the chart of a picked
  // row then follows the same street).
  const groupKey = group ? String(group).trim().toUpperCase() : null;
  const subHour = Boolean(window.span && window.span < 60);
  const results = subHour ? night.subResults : night.hourResults;
  const scopeKey = `${window.hour}|${subHour ? `${window.minute}+${window.span}` : '60'}|${parlimen || ''}|${groupKey || ''}|${hideDiagnostics ? 'dbkl' : 'all'}`;
  const matcher =
    withPoints && match ? historicalPointMatcher(match, HISTORICAL_AREA_POINT_FIELDS) : null;
  const cacheKey = matcher ? `${scopeKey}|match:${match.join(',')}` : scopeKey;
  const cached = results.get(cacheKey);
  if (cached && (!withPoints || cached.points)) return cached;
  // The window's every lantern already judged: its matching ones, at once.
  if (matcher) {
    const full = results.get(scopeKey);
    if (full?.points) return { ...full, points: full.points.filter(matcher), match };
  }
  const { ctx } = window;
  const hourStartMs = ctx.hourStart.getTime();
  const atMs = Math.min(ctx.snapshotAt.getTime(), Date.now());
  const first = (map, keys) => {
    for (const key of keys) if (map.has(key)) return map.get(key);
    return null;
  };
  const members = blackoutMembersBetween(night.groups, hourStartMs, atMs);
  const rulesByKey = new Map();
  for (const [issueKey, rawRule] of window.issues || night.issuesByHour.get(hourStartMs) || []) {
    const identity = issueKey.slice(0, issueKey.lastIndexOf('|'));
    const ruleId = String(rawRule).toUpperCase();
    const grouped = isGroupedPowerLoss(identity, ruleId, members);
    const entry = {
      rule_id: ruleId,
      node_outputs:
        ruleId === 'R08'
          ? ((window.outputs || night.outputs).get(controllerOutputsKey(identity, atMs)) ?? null)
          : undefined,
      blackout_group_id: grouped ? members.get(historicalIdentity(identity)).group.id : null,
    };
    const list = rulesByKey.get(identity) || [];
    list.push(entry);
    rulesByKey.set(identity, list);
  }
  const readings = window.readings || night.readingsByHour.get(hourStartMs) || new Map();
  const hourDate = new Date(hourStartMs + 8 * 3600000).toISOString().slice(0, 10);
  const lateOfEvening = night.lateByEvening.get(
    window.hour >= 19 ? hourDate : addDaysToMalaysiaDate(hourDate, -1),
  );
  const lateMinutes =
    !lateOfEvening || hourStartMs < lateOfEvening.countFrom ? new Map() : lateOfEvening.minutes;
  const timetableByProfile = new Map();
  const timetableOf = (lantern) => {
    if (!night.profiles) return null;
    const { profile } = profileFor(lantern, night.profiles);
    if (!profile) return null;
    if (!timetableByProfile.has(profile))
      timetableByProfile.set(profile, controlTargetAt(profile, atMs).target);
    return timetableByProfile.get(profile);
  };
  const scope = parlimen ? normalizeParlimenFilter(parlimen) : null;
  // One shared verdict per timetable target for the silent lanterns.
  const silentVerdicts = new Map();
  const silentVerdict = (target) => {
    if (!silentVerdicts.has(target)) {
      silentVerdicts.set(
        target,
        classifyHistoricalLantern(
          {},
          { heardWithin48h: false, timetableTarget: target },
          { hideDiagnostics, atMs },
        ),
      );
    }
    return silentVerdicts.get(target);
  };

  const entries = [];
  const points = [];
  for (const entry of night.entries) {
    if (scope && entry.parlimenKey !== scope) continue;
    const { lantern, keys } = entry;
    if (
      groupKey &&
      String(lantern.group_id || '')
        .trim()
        .toUpperCase() !== groupKey
    )
      continue;
    let report = null;
    for (const spans of entry.reports) {
      report = reportOpenAt(spans, atMs);
      if (report) break;
    }
    const rules = [];
    const seenRules = new Set();
    for (const key of keys) {
      for (const rule of rulesByKey.get(key) || []) {
        if (seenRules.has(rule.rule_id)) continue;
        seenRules.add(rule.rule_id);
        rules.push(rule);
      }
    }
    const heard = entry.heard.some((list) => heardWithin48h(list, hourStartMs, atMs));
    // Most of the city has not been heard for 48 h and carries no report:
    // UNKNOWN on its timetable target, with nothing else to look up.
    if (!heard && !entry.reports.length && !withPoints) {
      const target = timetableOf(lantern);
      entries.push({
        lantern,
        verdict: silentVerdict(target),
        reviewDue: false,
        blackoutGroupId: null,
      });
      continue;
    }
    const stored = entry.transitions ? lastAtOrBefore(entry.transitions, atMs) : null;
    const under = entry.under.some((list) => lastAtOrBefore(list, atMs)?.active);
    const reading = first(readings, keys);
    const verdict = classifyHistoricalLantern(
      lantern,
      {
        // An issue reported by hand keeps the lantern in service and is
        // counted in its own row (fieldIssueTypes.js).
        lifecycle:
          report && !fieldIssueOf(report.problem_type)
            ? LIFECYCLE_OF_REPORT[report.problem_type] || 'PROJECT'
            : null,
        fieldIssue: report ? fieldIssueOf(report.problem_type) : null,
        heardWithin48h: heard,
        reading,
        stored,
        rules,
        underVoltage: under,
        lateMinutes: first(lateMinutes, keys),
        newlyInstalled:
          entry.installedMs !== null &&
          entry.installedMs <= atMs &&
          atMs - entry.installedMs < night.newlyInstalledMs,
        timetableTarget: timetableOf(lantern),
      },
      { hideDiagnostics, atMs },
    );
    const blackoutGroupId = rules.find((rule) => rule.blackout_group_id)?.blackout_group_id || null;
    const reviewDue = report ? isFieldReportReviewDue({ ...report, status: 'open' }, atMs) : false;
    entries.push({ lantern, verdict, reviewDue, blackoutGroupId });
    if (!withPoints) continue;
    const readAt = reading?.source_timestamp ? new Date(reading.source_timestamp).getTime() : NaN;
    const point = [
      lantern.identity_key,
      lantern.lantern_id,
      lantern.node_id || null,
      lantern.eui64 || null,
      lantern.group_id || null,
      Number(lantern.lat),
      Number(lantern.lon),
      verdict.operating,
      verdict.inferred || null,
      verdict.device,
      verdict.site,
      verdict.lifecycle,
      verdict.newly_installed || null,
      verdict.control_target,
      verdict.control_source,
      verdict.rule_id,
      verdict.fresh || null,
      verdict.late_power_on_min,
      report?.problem_type || null,
      blackoutGroupId,
      Number.isFinite(readAt) ? new Date(readAt).toISOString() : null,
      reviewDue ? true : null,
    ];
    if (!matcher || matcher(point)) points.push(point);
  }
  const result = {
    counts: countHistoricalLanterns(entries),
    points: withPoints ? points : null,
    // The tokens the points were cut to, or null when they are every lantern.
    match: matcher ? match : null,
    controlProfiles: night.profiles,
    judgedAt: atMs,
    window: ctx,
    // What a rebuild needs to decide whether to carry it (historicalResultCarry).
    inputsAtMs: night.inputsAtMs,
    computedAtMs: Date.now(),
  };
  results.set(cacheKey, result);
  // Sub-hour results are many (96 quarters a night) and each carries every
  // lantern of an area: only the last few are kept.
  if (subHour)
    while (results.size > HISTORICAL_SUB_HOUR_RESULTS_MAX)
      results.delete(results.keys().next().value);
  return result;
}

/*
 * A 15- or 30-minute window of a night (user, 23 Oct: "see by 15 minute and
 * 30 minute and 1 hour window data change"). Judged exactly as an hour is,
 * on the window's own faults (activated inside it, or standing at its close on
 * a lantern that reported inside it -- the hour's rule, on the shorter
 * window), its operating states at its close, and each lantern's last reading
 * in the hour up to that close (the live map's "reported within the last
 * hour"). The night's readings by quarter hour and its sub-hour faults are
 * read once, on the first such window asked for, and kept like the night:
 * a finished night 2 hours, one under way 1-5 minutes. Nothing is stored.
 *
 * Performance (user, 2 Nov: "after 15 or 30 minute the data load very slow"):
 * an expired part is served at once while it is read again behind it, as the
 * night is (it used to hold the next window for its 1-2 s rebuild every
 * minute of a night under way), and the map's windows are cut from the night
 * in memory too (historicalSubHourMapRows).
 */
const HISTORICAL_SUB_HOUR_RESULTS_MAX = 24;
const HISTORICAL_SUB_HOUR_CACHE_MAX = 6;
const historicalQuarterReadingsCache = new Map();
const historicalSubHourIssuesCache = new Map();
const historicalNightActivationsCache = new Map();

// How long a night's part is kept, and how long after that it may still be
// served while it is rebuilt.
const nightPartLife = (night, underWayMs) =>
  night.finished
    ? { ttlMs: 2 * 60 * 60_000, staleMs: 6 * 60 * 60_000 }
    : { ttlMs: underWayMs, staleMs: 10 * 60_000 };

// `awaitRefresh`: the warm-up waits for an expired part's rebuild.
function cachedNightPart(cache, key, { ttlMs, staleMs }, build, { awaitRefresh = false } = {}) {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now) return hit.promise;
  if (hit?.settled && hit.staleUntil > now) {
    if (!hit.refresh) {
      hit.refresh = build().then(
        (value) => {
          const fresh = {
            promise: Promise.resolve(value),
            expiresAt: Date.now() + ttlMs,
            staleUntil: Date.now() + staleMs,
            settled: true,
          };
          if (cache.get(key) === hit) cache.set(key, fresh);
          return value;
        },
        (error) => {
          hit.refresh = null;
          throw error;
        },
      );
      hit.refresh.catch((error) => {
        console.warn('[historical] night part refresh failed:', error.message);
      });
    }
    return awaitRefresh ? hit.refresh : hit.promise;
  }
  const entry = {
    promise: build(),
    expiresAt: now + ttlMs,
    staleUntil: now + staleMs,
    settled: false,
  };
  entry.promise.then(
    () => {
      entry.settled = true;
    },
    () => {
      if (cache.get(key) === entry) cache.delete(key);
    },
  );
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > HISTORICAL_SUB_HOUR_CACHE_MAX) cache.delete(cache.keys().next().value);
  return entry.promise;
}

// What a night's 15- and 30-minute parts need of it -- its hours and whether
// it has ended -- without building the night itself (3-14 s cold): the map
// asks for a window alongside the panel, not after it.
function historicalNightFrame(opDate, now = new Date()) {
  const windows = historicalNightWindows(opDate, now);
  const last = windows[windows.length - 1];
  return {
    opDate,
    windows,
    finished:
      windows.length === HISTORICAL_NIGHT_HOURS.length &&
      now.getTime() >= last.ctx.snapshotAt.getTime(),
  };
}

function historicalNightSpan(night, nowMs = Date.now()) {
  const fromMs = night.windows[0].ctx.hourStart.getTime();
  const toMs = Math.min(night.windows[night.windows.length - 1].ctx.snapshotAt.getTime(), nowMs);
  return { fromMs, toMs };
}

function historicalQuarterReadings(night, options) {
  const { fromMs, toMs } = historicalNightSpan(night);
  return cachedNightPart(
    historicalQuarterReadingsCache,
    night.opDate,
    nightPartLife(night, 5 * 60_000),
    () => quarterReadingsForNight(fromMs, toMs),
    options,
  );
}

// Every elapsed window of `span` in the night, with its faults and the
// controller outputs behind its lamp-not-lighting ones, in one batch.
// `builtAtMs`: a window that had not ended by then holds part of its faults.
function historicalSubHourIssues(night, span, options) {
  return cachedNightPart(
    historicalSubHourIssuesCache,
    `${night.opDate}|${span}`,
    nightPartLife(night, 60_000),
    async () => {
      const nowMs = Date.now();
      const windows = [];
      for (const { ctx } of night.windows) {
        for (let minute = 0; minute < 60; minute += span) {
          const startMs = ctx.hourStart.getTime() + minute * 60_000;
          if (startMs > nowMs) break;
          windows.push({
            hourStart: new Date(startMs),
            snapshotAt: new Date(Math.min(startMs + span * 60_000 - 1, nowMs)),
          });
        }
      }
      const issues = await historicalV2IssuesByHourCached(windows);
      const pairs = [];
      for (const window of windows) {
        for (const [key, ruleId] of issues.get(window.hourStart.getTime()) || []) {
          if (String(ruleId).toUpperCase() === 'R08')
            pairs.push({
              identity: key.slice(0, key.lastIndexOf('|')),
              atMs: window.snapshotAt.getTime(),
            });
        }
      }
      const outputs = pairs.length
        ? await controllerOutputsAt(pairs).catch(() => new Map())
        : new Map();
      return { issues, outputs, builtAtMs: nowMs };
    },
    options,
  );
}

/*
 * Every fault activation reaching into the night, once, with its lantern's
 * location: by lantern|rule, oldest first. A 15- or 30-minute window of the
 * map is cut from it (historicalSubHourMapRows). 1,565 activations on the
 * night of 1 Nov, 0.4 s to scan.
 */
function historicalNightActivations(night, options) {
  const { fromMs, toMs } = historicalNightSpan(night);
  return cachedNightPart(
    historicalNightActivationsCache,
    night.opDate,
    nightPartLife(night, 60_000),
    async () => {
      const rows = await historicalV2EventsOutcomeRows(new Date(fromMs), new Date(toMs), {
        includeLocations: true,
        intersecting: true,
      });
      return { toMs, byKey: indexNightActivations(rows) };
    },
    options,
  );
}

// The night's activations by lantern|rule, oldest first, each event once: a
// location join can repeat an event, and the window's query keeps the first
// copy in the rows' order, so this does too. `order` is that order.
export function indexNightActivations(rows = []) {
  const byKey = new Map();
  rows.forEach((raw, order) => {
    const { evidence, event_id: eventId, ...row } = raw;
    const key = `${String(row.identity_key).toUpperCase()}|${String(row.night_outcome_rule_id).toUpperCase()}`;
    let events = byKey.get(key);
    if (!events) {
      events = new Map();
      byKey.set(key, events);
    }
    if (!events.has(eventId))
      events.set(eventId, {
        row,
        order,
        observedMs: new Date(row.confirmed_at).getTime(),
        eventId: Number(eventId),
      });
  });
  const sorted = new Map();
  byKey.forEach((events, key) =>
    sorted.set(
      key,
      [...events.values()].sort((a, b) => a.observedMs - b.observedMs || a.eventId - b.eventId),
    ),
  );
  return sorted;
}

// A window's rows: for each of its faults (`issues`, keyed lantern|rule), the
// lantern's latest activation by `endMs`, in the rows' order. Null when one
// has none here.
export function subHourWindowRows(issues, byKey, endMs) {
  const picked = [];
  for (const key of issues.keys()) {
    const events = byKey.get(key) || [];
    let latest = null;
    for (let index = events.length - 1; index >= 0 && !latest; index -= 1)
      if (events[index].observedMs <= endMs) latest = events[index];
    if (!latest) return null;
    picked.push(latest);
  }
  return picked.sort((a, b) => a.order - b.order).map((entry) => entry.row);
}

/*
 * One 15- or 30-minute window of the map, from the night in memory
 * (performance, user 2 Nov). Its faults are the panel's own for the window
 * (historicalSubHourIssues), so the bars and the panel count the same set;
 * each is drawn from its lantern's latest activation by the window's close,
 * the row the window's own query keeps (that activation is the one standing
 * or begun in the window). Each window used to be that query -- a 30-day scan
 * of the event log, 1.4-4.2 s cold -- so stepping quarters outran the map.
 *
 * Null when the night's parts do not cover the window -- one still running,
 * or one read before it ended -- and the caller asks the window's query.
 */
async function historicalSubHourMapRows(calendarDate, hour, ctx) {
  const endMs = ctx.snapshotAt.getTime();
  if (endMs > Date.now()) return null;
  const night = historicalNightFrame(historicalOperationDateOf(calendarDate, hour));
  if (!night.windows.length) return null;
  const [sub, activations] = await Promise.all([
    historicalSubHourIssues(night, ctx.span),
    historicalNightActivations(night),
  ]);
  const issues = sub.issues.get(ctx.hourStart.getTime());
  if (!issues || endMs > sub.builtAtMs || endMs > activations.toMs) return null;
  return subHourWindowRows(issues, activations.byKey, endMs);
}

async function historicalSubHourWindow(night, hourWindow, { minute, span }) {
  const startMs = hourWindow.ctx.hourStart.getTime() + minute * 60_000;
  const nowMs = Date.now();
  if (startMs > nowMs) return null;
  const ctx = {
    ...hourWindow.ctx,
    minute,
    span,
    hourStart: new Date(startMs),
    snapshotAt: new Date(startMs + span * 60_000 - 1),
  };
  const [byQuarter, sub] = await Promise.all([
    historicalQuarterReadings(night),
    historicalSubHourIssues(night, span),
  ]);
  // A window that had not ended when the batch was read: its own faults now.
  let issues = sub.issues.get(startMs);
  if (!issues || Math.min(ctx.snapshotAt.getTime(), nowMs) > sub.builtAtMs) {
    const fresh = await historicalV2IssuesByHourCached([
      { hourStart: ctx.hourStart, snapshotAt: new Date(Math.min(ctx.snapshotAt.getTime(), nowMs)) },
    ]);
    issues = fresh.get(startMs) || new Map();
  }
  return {
    hour: hourWindow.hour,
    minute,
    span,
    ctx,
    issues,
    readings: readingsForWindowEnd(byQuarter, Math.min(ctx.snapshotAt.getTime(), nowMs)),
    outputs: sub.outputs,
  };
}

export async function historicalAreaState(req, res, next) {
  try {
    const query = req.query || {};
    const dateStr = String(query.date || '').trim();
    const hour = clampInt(query.hour, null, 0, 23);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || hour === null) {
      return res.status(400).json({ error: 'date (YYYY-MM-DD) and hour (0-23) are required' });
    }
    const parlimen = normalizeParlimenFilter(query.parlimen) || null;
    const { minute, span } = historicalWindowOf(query);
    const hideDiagnostics = !seesMapDiagnostics(await optionalAccountUser(req));
    const night = await historicalNight(historicalOperationDateOf(dateStr, hour));
    const hourWindow = night.windows.find((entry) => entry.hour === hour);
    const window =
      hourWindow && span < 60
        ? await historicalSubHourWindow(night, hourWindow, { minute, span })
        : hourWindow;
    if (!window) {
      return res.json({
        date: dateStr,
        hour,
        minute,
        span,
        future: true,
        counts: null,
        point_fields: HISTORICAL_AREA_POINT_FIELDS,
        points: [],
      });
    }
    const wantsPoints = ['1', 'true'].includes(String(query.points || '').toLowerCase());
    const result = classifyHistoricalNightHour(night, window, {
      parlimen,
      hideDiagnostics,
      withPoints: wantsPoints,
      // Only the lanterns of the picked rows (historicalPointMatch.js).
      match: wantsPoints ? parseHistoricalMatch(query.match) : null,
    });
    return res.json({
      date: dateStr,
      hour,
      minute,
      span,
      parlimen,
      window: { from: window.ctx.hourStart.toISOString(), to: window.ctx.snapshotAt.toISOString() },
      judged_at: new Date(result.judgedAt).toISOString(),
      counts: result.counts,
      control_profiles: result.controlProfiles,
      // Present when the points are only the lanterns matching these tokens;
      // the counts are the whole scope's either way.
      ...(wantsPoints && result.match ? { match: result.match } : {}),
      point_fields: HISTORICAL_AREA_POINT_FIELDS,
      // Asked for by an area, and by the city view once a row is picked: its
      // hex bars are then built from that row's lanterns.
      points: wantsPoints ? result.points : [],
    });
  } catch (error) {
    return next(error);
  }
}

/*
 * Every hour of a night's panel counts, for the chart of a picked row (user,
 * 2026-10-20): `date` is the night's operation date (its 18:00). Each hour is
 * the same classification historicalAreaState serves for it.
 */
export async function historicalAreaSeries(req, res, next) {
  try {
    const query = req.query || {};
    const opDate = String(query.date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(opDate))
      return res.status(400).json({ error: 'date (YYYY-MM-DD) is required' });
    const parlimen = normalizeParlimenFilter(query.parlimen) || null;
    const group = parlimen ? String(query.group || '').trim() || null : null;
    const hideDiagnostics = !seesMapDiagnostics(await optionalAccountUser(req));
    const night = await historicalNight(opDate);
    // One hour at a time with a yield between, so a cold area (~70 ms an
    // hour) never holds every other request for a second or two.
    const hours = [];
    for (const hour of HISTORICAL_NIGHT_HOURS) {
      const window = night.windows.find((entry) => entry.hour === hour);
      hours.push({
        hour,
        counts: window
          ? classifyHistoricalNightHour(night, window, { parlimen, group, hideDiagnostics }).counts
          : null,
      });
      await new Promise((resolve) => setImmediate(resolve));
    }
    return res.json({ date: opDate, parlimen, group, hours });
  } catch (error) {
    return next(error);
  }
}

export async function historicalIssueMap(req, res, next) {
  try {
    const query = req.query || {};
    const dateStr = String(query.date || '').trim();
    const hour = clampInt(query.hour, null, 0, 23);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || hour === null) {
      return res.status(400).json({ error: 'date (YYYY-MM-DD) and hour (0-23) are required' });
    }

    // There is one historical authority: the V2 heartbeat-window replay.
    // Never fall through to the retired raw telemetry classifier, even when an
    // old client sends snapshot=telemetry.
    return await sendHistoricalV2IssueMap(res, dateStr, hour, query);
  } catch (e) {
    next(e);
  }
}

export async function historicalIssueTrend(req, res, next) {
  try {
    const query = req.query || {};
    const dateStr = String(query.date || '').trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return res.status(400).json({ error: 'date (YYYY-MM-DD) is required' });
    }

    // The trend uses the same V2 heartbeat-window authority as the map. Never
    // fall through to the retired raw telemetry classifier, even when an old
    // client sends snapshot=telemetry.
    return await sendHistoricalV2IssueTrend(res, dateStr, query);
  } catch (e) {
    next(e);
  }
}

// Used by the other analytics modules.
export {
  HISTORICAL_V2_FAULT_RULES,
  HISTORICAL_V2_OBSERVED_AT,
  historicalBlackoutGroups,
  historicalV2StatusForRow,
};
