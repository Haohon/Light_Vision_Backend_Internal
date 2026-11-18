/*
 * The Historical map's right panel, built like the live map's (user spec
 * 2026-10-20): Operating state, Control profile, Device faults, Site issues
 * and Asset conditions, for the reviewed hour instead of now. Each lantern is
 * classified the way the live map classifies it (src/features/map/
 * stateDimensions.js in the browser), as of the end of the hour:
 *
 *   Operating state   LIFECYCLE under a field report open then; UNKNOWN with
 *                     no reading in the 48 h before (the live retention);
 *                     else the stored state the transitions had then
 *                     (lanternStateService), else lit by the hour's own
 *                     reading (15 W) or OFF; from 21 Oct a lamp fault is OFF
 *                     and a stuck-lit one ON, as on the live map
 *   Device faults     the hour's faults -- the same rows the hex bars count
 *                     (historicalV2HourRows): Lantern for R08 / R09 / R14,
 *                     Node for R04, R06, R07, R16-R20, Node degraded for R05.
 *                     From 21 Oct the stored faults are the device fault
 *                     layers' (re-judged 29 Oct); before, an R08 whose
 *                     controller held the lamp off is the Node's
 *   Site issues       group power loss (a blackout group member, R13), power
 *                     loss (R12), late power ON (that evening's verdicts),
 *                     over-voltage (R11, R15), under-voltage (R10, standing)
 *   Asset conditions  the field report's type
 *   Control profile   the timetable's target at that time (P0 unless a stored
 *                     profile applies) or the manual command the hour's
 *                     reading carried (controlProfileService)
 *
 * The browser counts and filters on these tokens; it does not re-derive them,
 * since its own classifier reads the clock.
 */
import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import { DEVICE_FAULT_LAYERS_FROM_MS } from '../config/deviceFaultLayers.js';
import { RULE_CATALOG } from './streetlightRuleEngine.js';
import { isControllerHoldingLampOff } from './lampFaultNodeOutputs.js';
import { NOT_LIGHTING_RULE_IDS, STUCK_ON_RULE_IDS } from './lanternStateService.js';
import { controlOf } from './controlProfileService.js';
import { isLitByPower } from './engineLampBand.js';

export const LIFECYCLE_OF_REPORT = Object.freeze({
  project: 'PROJECT',
  accident: 'ACCIDENT',
  node_issue: 'PROJECT',
  decommissioned: 'DECOMMISSIONED',
});
// Every device fault the system detects is the lantern's (user rule 6 Nov
// 2026, "all blame to lantern fault"): the controller's rules count under
// Lantern fault too, and Node fault holds only what an operator reported by
// hand (facts.fieldIssue, fieldIssueTypes.js). Node degraded keeps its row.
const LANTERN_RULES = new Set(['R08', 'R09', 'R14']);
const NODE_RULES = new Set(['R04', 'R06', 'R07', 'R16', 'R17', 'R18', 'R19', 'R20']);
// Node degraded (user, 27 Oct): the node reported a failed command while its
// lamp obeyed. Its own panel row, as on the live map. Since 29 Oct the failed
// voltage sensor (R05, device fault layer 3) is filed here too.
const NODE_DEGRADED_RULES = new Set(['R05', 'R21', 'R22']);
// Not faults for an audience without diagnostics (DBKL; utils/mapAudience.js).
const DIAGNOSTIC_RULES = new Set(['R05', 'R06', 'R07', 'R16', 'R17', 'R19', 'R20']);
const RETENTION_MS = 48 * 60 * 60 * 1000;
const LAMP_COMMANDS = Object.freeze({ 0: 'OFF', 1: 'ON', 2: 'DIM' });

const upper = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase();
const finite = (value) =>
  value === null || value === undefined || value === ''
    ? null
    : Number.isFinite(Number(value))
      ? Number(value)
      : null;
const priorityOf = (ruleId) => RULE_CATALOG[ruleId]?.priority ?? 99;

// The command a reading in manual mode holds, or null.
export function manualCommandOfReading(reading = {}) {
  if (finite(reading.ctrl_mode) !== 1) return null;
  return LAMP_COMMANDS[finite(reading.lamp_ctrl)] || null;
}

/*
 * One lantern at the end of the reviewed hour. `facts`:
 *   lifecycle        PROJECT / ACCIDENT / DECOMMISSIONED or null
 *   heardWithin48h   a reading in the 48 h before
 *   reading          the hour's last reading { power_w, ctrl_mode, lamp_ctrl } or null
 *   stored           the stored operating state then { state, source, confirmed } or null
 *   rules            the hour's faults [{ rule_id, node_outputs, blackout_group_id }]
 *   underVoltage     R10 standing at the hour's end
 *   lateMinutes      late power ON minutes that evening, or null
 *   newlyInstalled   within the highlight period then
 *   fieldIssue       an issue an operator reported by hand, open then
 *                    ({ section, row }, fieldIssueTypes.js) or null
 */
export function classifyHistoricalLantern(lantern = {}, facts = {}, options = {}) {
  const verdict = classifyDetectedLantern(lantern, facts, options);
  const issue = verdict.lifecycle ? null : facts.fieldIssue || null;
  if (!issue) return { ...verdict, field_issue: null };
  // The report wins its section over what was detected.
  return {
    ...verdict,
    [issue.section]: issue.row,
    field_issue: issue.row,
  };
}

function classifyDetectedLantern(
  lantern = {},
  facts = {},
  { hideDiagnostics = false, controlProfiles = null, atMs = Date.now() } = {},
) {
  const lifecycle = facts.lifecycle || null;
  const reading = facts.reading || null;
  const base = {
    lifecycle,
    newly_installed: facts.newlyInstalled === true,
    fresh: Boolean(reading),
    inferred: false,
    device: null,
    site: null,
    rule_id: null,
    control_target: null,
    control_source: null,
    late_power_on_min: null,
  };
  if (lifecycle) return { ...base, operating: 'LIFECYCLE' };

  // The target applies to every lantern in service, a silent one too.
  const manual = reading ? manualCommandOfReading(reading) : null;
  // `timetableTarget`, when given, is the lantern's timetable target worked
  // out once for the hour (a night classifies ~40k lanterns 24 times).
  let control = null;
  if (facts.timetableTarget !== undefined) {
    const timetable = facts.timetableTarget;
    if (manual && manual !== timetable) control = { target: manual, source: 'MANUAL' };
    else if (timetable) control = { target: timetable, source: 'TIMETABLE' };
  } else if (controlProfiles) {
    control = controlOf(
      { lantern_id: lantern.lantern_id, group_id: lantern.group_id, manual_command: manual },
      controlProfiles,
      atMs,
    );
  }
  const withControl = {
    ...base,
    control_target: control?.target || null,
    control_source: control?.source || null,
  };

  if (!facts.heardWithin48h) return { ...withControl, operating: 'UNKNOWN' };

  const stored =
    facts.stored && ['ON', 'OFF'].includes(upper(facts.stored.state)) ? facts.stored : null;
  const power = finite(reading?.power_w);
  // No stored state: lit by the engine's lamp band (engineLampBand.js).
  const operating = stored ? upper(stored.state) : isLitByPower(power) ? 'ON' : 'OFF';
  const inferred = Boolean(
    stored && upper(stored.source) === 'SCHEDULE' && stored.confirmed === false,
  );

  const rules = (facts.rules || [])
    .map((row) => ({ ...row, rule_id: upper(row.rule_id) }))
    .filter((row) => row.rule_id && !(hideDiagnostics && DIAGNOSTIC_RULES.has(row.rule_id)));
  let device = null;
  let deviceRule = null;
  for (const row of rules) {
    let kind = null;
    if (row.rule_id === 'R08') {
      kind =
        atMs < DEVICE_FAULT_LAYERS_FROM_MS && isControllerHoldingLampOff(row.node_outputs)
          ? 'NODE'
          : 'LANTERN';
    } else if (LANTERN_RULES.has(row.rule_id)) kind = 'LANTERN';
    else if (NODE_RULES.has(row.rule_id)) kind = 'NODE';
    else if (NODE_DEGRADED_RULES.has(row.rule_id)) kind = 'NODE_DEGRADED';
    // Detected on the node, blamed on the lantern (6 Nov).
    if (kind === 'NODE') kind = 'LANTERN';
    if (kind && (!deviceRule || priorityOf(row.rule_id) < priorityOf(deviceRule))) {
      device = kind;
      deviceRule = row.rule_id;
    }
  }
  const has = (id) => rules.some((row) => row.rule_id === id);
  const late = finite(facts.lateMinutes);
  let site = null;
  if (has('R13') || rules.some((row) => row.rule_id === 'R12' && row.blackout_group_id))
    site = 'GROUP_POWER_LOSS';
  else if (has('R12')) site = 'POWER_LOSS';
  else if (late !== null) site = 'LATE_POWER_ON';
  else if (has('R11') || has('R15')) site = 'OVER_VOLTAGE';
  else if (facts.underVoltage && !hideDiagnostics) site = 'UNDER_VOLTAGE';

  // ON / OFF for a fault as the live map sets it (lanternStateService
  // operatingFromReading): a lamp that does not light is OFF, one stuck lit is
  // ON, whatever the command. The stored transitions were written under the
  // faults of their day, which the re-judged history no longer has.
  let operatingShown = operating;
  if (
    atMs >= DEVICE_FAULT_LAYERS_FROM_MS &&
    operating !== 'UNKNOWN' &&
    !['GROUP_POWER_LOSS', 'POWER_LOSS'].includes(site)
  ) {
    if (NOT_LIGHTING_RULE_IDS.has(deviceRule)) operatingShown = 'OFF';
    else if (STUCK_ON_RULE_IDS.has(deviceRule)) operatingShown = 'ON';
  }

  const siteRule =
    {
      GROUP_POWER_LOSS: has('R13') ? 'R13' : 'R12',
      POWER_LOSS: 'R12',
      OVER_VOLTAGE: has('R11') ? 'R11' : 'R15',
      UNDER_VOLTAGE: 'R10',
    }[site] || null;
  return {
    ...withControl,
    operating: operatingShown,
    inferred: inferred && operatingShown === operating,
    device,
    site,
    // The rule the lantern is shown for: a power loss outranks a device fault,
    // as on the live map.
    rule_id: ['GROUP_POWER_LOSS', 'POWER_LOSS'].includes(site) ? siteRule : deviceRule || siteRule,
    late_power_on_min: late,
  };
}

// The same shape as the browser's countStateDimensions, so the live panel
// renders it as it is.
export function emptyHistoricalCounts() {
  return {
    total: 0,
    fresh: 0,
    operating: { ON: 0, OFF: 0, LIFECYCLE: 0, UNKNOWN: 0 },
    inferred: { ON: 0, OFF: 0 },
    device: { LANTERN: 0, NODE: 0, NODE_DEGRADED: 0 },
    site: {
      GROUP_POWER_LOSS: 0,
      POWER_LOSS: 0,
      LATE_POWER_ON: 0,
      OVER_VOLTAGE: 0,
      UNDER_VOLTAGE: 0,
    },
    lifecycle: { PROJECT: 0, ACCIDENT: 0, DECOMMISSIONED: 0 },
    newlyInstalled: 0,
    lifecycleReviewDue: 0,
    blackoutGroups: 0,
    latePowerOnStreets: 0,
    control: { ON: 0, DIM: 0, OFF: 0, TIMETABLE: 0, MANUAL: 0 },
  };
}

export function countHistoricalLanterns(entries = []) {
  const counts = emptyHistoricalCounts();
  const groups = new Set();
  const lateStreets = new Set();
  for (const { lantern, verdict, reviewDue = false, blackoutGroupId = null } of entries) {
    counts.total += 1;
    if (verdict.fresh) counts.fresh += 1;
    counts.operating[verdict.operating] = (counts.operating[verdict.operating] || 0) + 1;
    if (verdict.inferred && counts.inferred[verdict.operating] !== undefined)
      counts.inferred[verdict.operating] += 1;
    if (verdict.device) counts.device[verdict.device] += 1;
    if (verdict.site) counts.site[verdict.site] += 1;
    if (verdict.site === 'GROUP_POWER_LOSS' && blackoutGroupId) groups.add(String(blackoutGroupId));
    // Reported by hand: a group of its own.
    else if (verdict.field_issue === 'GROUP_POWER_LOSS')
      groups.add(`reported:${upper(lantern.identity_key)}`);
    if (verdict.site === 'LATE_POWER_ON')
      lateStreets.add(upper(lantern.group_id) || upper(lantern.identity_key));
    if (verdict.lifecycle) counts.lifecycle[verdict.lifecycle] += 1;
    if (reviewDue) counts.lifecycleReviewDue += 1;
    if (verdict.newly_installed) counts.newlyInstalled += 1;
    if (verdict.control_target) counts.control[verdict.control_target] += 1;
    if (verdict.control_source) counts.control[verdict.control_source] += 1;
  }
  counts.blackoutGroups = groups.size;
  counts.latePowerOnStreets = lateStreets.size;
  return counts;
}

/* ------------------------------------------------------------- data access */

const PARLIMEN_EXPR =
  "upper(regexp_replace(btrim(coalesce(%s, '')), '^(P\\.?\\s*[0-9]+\\s*|PARLIMEN\\s+)', '', 'i'))";

// Every lantern the live map draws in the scope: SELMOS nodes and devices,
// with a position.
export async function loadAreaLanterns({ parlimen = null } = {}) {
  const filter = parlimen
    ? `AND ${PARLIMEN_EXPR.replace('%s', 'parlimen')} = upper(:parlimen)`
    : '';
  return sequelize.query(
    `
    WITH candidates AS (
      SELECT s.node_id AS identity_key,
             coalesce(nullif(btrim(s.lantern_id), ''), s.node_id) AS lantern_id,
             s.node_id, '' AS eui64,
             coalesce(nullif(btrim(s.street_code), ''), '') AS group_id,
             coalesce(nullif(btrim(s.parliament), ''), '') AS parlimen,
             s.lat, s.lon, 'selmos' AS node_class
      FROM selmos_node_statuses s
      UNION ALL
      SELECT coalesce(nullif(btrim(d.lantern_id), ''), nullif(btrim(d.node_id), ''), d.eui64) AS identity_key,
             coalesce(nullif(btrim(d.lantern_id), ''), d.node_id, d.eui64) AS lantern_id,
             coalesce(d.node_id, '') AS node_id, coalesce(d.eui64, '') AS eui64,
             coalesce(nullif(btrim(d.group_id), ''), '') AS group_id,
             coalesce(nullif(btrim(d.parlimen), ''), nullif(btrim(o.parlimen), ''), '') AS parlimen,
             d.lat, d.lon, 's5' AS node_class
      FROM devices d
      LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
    )
    SELECT DISTINCT ON (identity_key) *
    FROM candidates
    WHERE identity_key IS NOT NULL AND btrim(identity_key) <> ''
      AND lat IS NOT NULL AND lon IS NOT NULL AND NOT (lat = 0 AND lon = 0)
      ${filter}
    ORDER BY identity_key, node_class
  `,
    { replacements: { parlimen: parlimen || '' }, type: QueryTypes.SELECT },
  );
}

// Identities with any reading in the 48 h before `atMs`: one range scan of the
// time index (0.26 s for the city), never one probe per lantern (4 min 48 s).
export async function identitiesHeardBefore(atMs) {
  const rows = await sequelize.query(
    `
    SELECT DISTINCT upper(identity_key) AS identity_key
    FROM canonical_node_observations
    WHERE source_timestamp > :from AND source_timestamp <= :to
  `,
    {
      replacements: { from: new Date(atMs - RETENTION_MS), to: new Date(atMs) },
      type: QueryTypes.SELECT,
    },
  );
  return new Set(rows.map((row) => row.identity_key));
}

// Each identity's last reading inside the hour, with what decides lit and
// manual: one hour of rows, laid down together on disk.
export async function lastReadingsInWindow(fromMs, toMs) {
  const rows = await sequelize.query(
    `
    SELECT DISTINCT ON (upper(identity_key)) upper(identity_key) AS identity_key, source_timestamp,
           canonical_payload->>'power_w' AS power_w,
           canonical_payload->>'ctrl_mode' AS ctrl_mode,
           canonical_payload->>'lamp_ctrl' AS lamp_ctrl
    FROM canonical_node_observations
    WHERE source_timestamp >= :from AND source_timestamp <= :to
    ORDER BY upper(identity_key), source_timestamp DESC
  `,
    { replacements: { from: new Date(fromMs), to: new Date(toMs) }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.identity_key, row]));
}

// Under-voltage still standing at `atMs` (R10 is a warning, so the hour's
// fault rows leave it out).
export async function underVoltageAt(atMs) {
  const rows = await sequelize.query(
    `
    SELECT identity_key FROM (
      SELECT DISTINCT ON (identity_key) upper(identity_key) AS identity_key, transition
      FROM streetlight_rule_events
      WHERE rule_id = 'R10' AND occurred_at <= :to AND occurred_at >= :from
      ORDER BY identity_key, occurred_at DESC
    ) latest WHERE transition = 'ACTIVATED'
  `,
    {
      replacements: { from: new Date(atMs - 30 * 86400000), to: new Date(atMs) },
      type: QueryTypes.SELECT,
    },
  );
  return new Set(rows.map((row) => row.identity_key));
}

// The field reports open at `atMs`, by node and identity (never the lantern id).
export async function fieldReportsAt(atMs) {
  const rows = await sequelize.query(
    `
    SELECT id, identity_key, node_id, problem_type, lifecycle_ends_at
    FROM lantern_field_reports
    WHERE found_at <= :at AND (closed_at IS NULL OR closed_at > :at)
  `,
    { replacements: { at: new Date(atMs) }, type: QueryTypes.SELECT },
  );
  const reports = new Map();
  for (const row of rows) {
    for (const key of [row.identity_key, row.node_id].map(upper).filter(Boolean)) {
      if (!reports.has(key)) reports.set(key, row);
    }
  }
  return reports;
}

// Every lantern's stored operating state as of `atMs` (the transitions table
// is small: 91k rows on 20 Oct), by identity.
export async function operatingStatesAtAll(atMs) {
  const rows = await sequelize.query(
    `
    SELECT DISTINCT ON (identity_key) upper(identity_key) AS identity_key, to_state, source, confirmed
    FROM lantern_state_transitions
    WHERE kind = 'OPERATING' AND effective_at <= :at
    ORDER BY identity_key, effective_at DESC, id DESC
  `,
    { replacements: { at: new Date(atMs) }, type: QueryTypes.SELECT },
  );
  return new Map(
    rows.map((row) => [
      row.identity_key,
      { state: row.to_state, source: row.source, confirmed: row.confirmed },
    ]),
  );
}

/* ------------------------------------------------------- a whole night at once
 *
 * The Historical chart plots the picked panel row hour by hour (user,
 * 2026-10-20), so a night's 24 hours are classified together: each input is
 * read once for the whole night, as ordered lists per lantern, and every hour
 * asks the lists for its own instant. One hour took ~2 s on its own; asked
 * 24 times that was 45-50 s.
 */

// The last entry at or before `atMs` of a list sorted by `at`, or null.
export function lastAtOrBefore(list = [], atMs) {
  let low = 0;
  let high = list.length - 1;
  let found = null;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (list[middle].at <= atMs) {
      found = list[middle];
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

// Each identity's reading hours (bucket start, newest reading in it) from
// 48 h before the night to its end: "heard in the 48 h before" for any hour.
export async function readingHoursForNight(fromMs, toMs) {
  const rows = await sequelize.query(
    `
    SELECT upper(identity_key) AS identity_key,
           date_trunc('hour', source_timestamp) AS bucket,
           max(source_timestamp) AS newest
    FROM canonical_node_observations
    WHERE source_timestamp > :from AND source_timestamp <= :to
    GROUP BY 1, 2
  `,
    {
      replacements: { from: new Date(fromMs - RETENTION_MS), to: new Date(toMs) },
      type: QueryTypes.SELECT,
    },
  );
  const byIdentity = new Map();
  for (const row of rows) {
    const list = byIdentity.get(row.identity_key) || [];
    list.push({ at: new Date(row.bucket).getTime(), newest: new Date(row.newest).getTime() });
    byIdentity.set(row.identity_key, list);
  }
  for (const list of byIdentity.values()) list.sort((a, b) => a.at - b.at);
  return byIdentity;
}

// Heard in the 48 h up to the end of the hour starting `hourStartMs`.
export function heardWithin48h(list = [], hourStartMs, hourEndMs) {
  const latest = lastAtOrBefore(list, hourStartMs);
  return Boolean(latest && latest.newest > hourEndMs - RETENTION_MS);
}

// Each identity's last reading of every hour of the night.
async function queryHourlyReadings(fromMs, toMs) {
  return sequelize.query(
    `
    SELECT DISTINCT ON (upper(identity_key), date_trunc('hour', source_timestamp))
           upper(identity_key) AS identity_key,
           date_trunc('hour', source_timestamp) AS bucket,
           source_timestamp,
           canonical_payload->>'power_w' AS power_w,
           canonical_payload->>'ctrl_mode' AS ctrl_mode,
           canonical_payload->>'lamp_ctrl' AS lamp_ctrl
    FROM canonical_node_observations
    WHERE source_timestamp >= :from AND source_timestamp <= :to
    ORDER BY upper(identity_key), date_trunc('hour', source_timestamp), source_timestamp DESC
  `,
    { replacements: { from: new Date(fromMs), to: new Date(toMs) }, type: QueryTypes.SELECT },
  );
}

/*
 * A settled night's hourly readings kept in the database (user, 11 Nov 2026:
 * opening an old night in Historical took minutes after every restart). The
 * query above reads the whole night's readings -- ~21 s cold on the HDD --
 * and their answer never changes once the night is over and late Kafka
 * readings have arrived (SETTLED_AFTER_MS). Kept as one compact row per
 * window; a failure only means the query runs as before.
 */
const HOURLY_STORE = 'historical_hourly_readings';
const SETTLED_AFTER_MS = 6 * 60 * 60 * 1000;
let hourlyStoreReady = null;
function ensureHourlyStore() {
  if (!hourlyStoreReady) {
    hourlyStoreReady = sequelize
      .query(
        `CREATE TABLE IF NOT EXISTS ${HOURLY_STORE} (
           from_ms bigint NOT NULL,
           to_ms bigint NOT NULL,
           kept_at timestamptz NOT NULL DEFAULT now(),
           rows jsonb NOT NULL,
           PRIMARY KEY (from_ms, to_ms)
         )`,
      )
      .then(
        () => true,
        (error) => {
          console.warn('[historical] hourly readings store unavailable:', error.message);
          hourlyStoreReady = null;
          return false;
        },
      );
  }
  return hourlyStoreReady;
}

const toByHour = (rows) => {
  const byHour = new Map();
  for (const row of rows) {
    const hourMs = new Date(row.bucket).getTime();
    const readings = byHour.get(hourMs) || new Map();
    readings.set(row.identity_key, row);
    byHour.set(hourMs, readings);
  }
  return byHour;
};

export async function hourlyReadingsForNight(fromMs, toMs, { nowMs = Date.now() } = {}) {
  const settled = toMs <= nowMs - SETTLED_AFTER_MS;
  if (settled && (await ensureHourlyStore())) {
    try {
      const [kept] = await sequelize.query(
        `SELECT rows FROM ${HOURLY_STORE} WHERE from_ms = :fromMs AND to_ms = :toMs`,
        { replacements: { fromMs, toMs }, type: QueryTypes.SELECT },
      );
      if (kept?.rows) {
        // [identity, bucket ms, reading ms, power_w, ctrl_mode, lamp_ctrl]
        return toByHour(
          kept.rows.map(([identity, bucketMs, readingMs, powerW, ctrlMode, lampCtrl]) => ({
            identity_key: identity,
            bucket: new Date(bucketMs),
            source_timestamp: new Date(readingMs),
            power_w: powerW,
            ctrl_mode: ctrlMode,
            lamp_ctrl: lampCtrl,
          })),
        );
      }
    } catch (error) {
      console.warn('[historical] kept hourly readings unreadable:', error.message);
    }
  }
  const rows = await queryHourlyReadings(fromMs, toMs);
  if (settled && (await ensureHourlyStore())) {
    const compact = rows.map((row) => [
      row.identity_key,
      new Date(row.bucket).getTime(),
      new Date(row.source_timestamp).getTime(),
      row.power_w ?? null,
      row.ctrl_mode ?? null,
      row.lamp_ctrl ?? null,
    ]);
    sequelize
      .query(
        `INSERT INTO ${HOURLY_STORE} (from_ms, to_ms, rows) VALUES (:fromMs, :toMs, CAST(:rows AS jsonb))
         ON CONFLICT (from_ms, to_ms) DO NOTHING`,
        { replacements: { fromMs, toMs, rows: JSON.stringify(compact) } },
      )
      .catch((error) => console.warn('[historical] hourly readings not kept:', error.message));
  }
  return toByHour(rows);
}

// Each identity's last reading of every quarter hour of the night, for the
// Historical rail's 15- and 30-minute windows (asked for only when one is
// viewed). Quarter-start epoch ms -> identity -> reading.
export const QUARTER_MS = 15 * 60_000;
export async function quarterReadingsForNight(fromMs, toMs) {
  const rows = await sequelize.query(
    `
    SELECT DISTINCT ON (upper(identity_key), bucket)
           upper(identity_key) AS identity_key,
           bucket,
           source_timestamp,
           power_w,
           ctrl_mode,
           lamp_ctrl
    FROM (
      SELECT identity_key,
             date_trunc('hour', source_timestamp)
               + floor(extract(minute FROM source_timestamp) / 15) * interval '15 minutes' AS bucket,
             source_timestamp,
             canonical_payload->>'power_w' AS power_w,
             canonical_payload->>'ctrl_mode' AS ctrl_mode,
             canonical_payload->>'lamp_ctrl' AS lamp_ctrl
      FROM canonical_node_observations
      WHERE source_timestamp >= :from AND source_timestamp <= :to
    ) q
    ORDER BY upper(identity_key), bucket, source_timestamp DESC
  `,
    { replacements: { from: new Date(fromMs), to: new Date(toMs) }, type: QueryTypes.SELECT },
  );
  const byQuarter = new Map();
  for (const row of rows) {
    const quarterMs = new Date(row.bucket).getTime();
    const readings = byQuarter.get(quarterMs) || new Map();
    readings.set(row.identity_key, row);
    byQuarter.set(quarterMs, readings);
  }
  return byQuarter;
}

/*
 * The readings a window ending at `endMs` is judged on: each lantern's last
 * reading in the hour up to that instant -- the live map's "reported within
 * the last hour". For a whole hour that is the hour's own readings.
 */
export function readingsForWindowEnd(byQuarter, endMs) {
  const lastQuarter = Math.floor(endMs / QUARTER_MS) * QUARTER_MS;
  const merged = new Map();
  for (let quarter = lastQuarter - 3 * QUARTER_MS; quarter <= lastQuarter; quarter += QUARTER_MS) {
    for (const [identity, reading] of byQuarter.get(quarter) || []) merged.set(identity, reading);
  }
  return merged;
}

// Each identity's R10 transitions up to the night's end (30-day lookback).
export async function underVoltageEventsForNight(fromMs, toMs) {
  const rows = await sequelize.query(
    `
    SELECT upper(identity_key) AS identity_key, transition, occurred_at
    FROM streetlight_rule_events
    WHERE rule_id = 'R10' AND occurred_at <= :to AND occurred_at >= :from
    ORDER BY identity_key, occurred_at
  `,
    {
      replacements: { from: new Date(fromMs - 30 * 86400000), to: new Date(toMs) },
      type: QueryTypes.SELECT,
    },
  );
  const byIdentity = new Map();
  for (const row of rows) {
    const list = byIdentity.get(row.identity_key) || [];
    list.push({
      at: new Date(row.occurred_at).getTime(),
      active: String(row.transition).toUpperCase() === 'ACTIVATED',
    });
    byIdentity.set(row.identity_key, list);
  }
  return byIdentity;
}

// Each identity's operating transitions up to the night's end.
export async function operatingTransitionsForNight(toMs) {
  const rows = await sequelize.query(
    `
    SELECT upper(identity_key) AS identity_key, to_state, source, confirmed, effective_at
    FROM lantern_state_transitions
    WHERE kind = 'OPERATING' AND effective_at <= :to
    ORDER BY identity_key, effective_at, id
  `,
    { replacements: { to: new Date(toMs) }, type: QueryTypes.SELECT },
  );
  const byIdentity = new Map();
  for (const row of rows) {
    const list = byIdentity.get(row.identity_key) || [];
    list.push({
      at: new Date(row.effective_at).getTime(),
      state: row.to_state,
      source: row.source,
      confirmed: row.confirmed,
    });
    byIdentity.set(row.identity_key, list);
  }
  return byIdentity;
}

// The field reports open at any moment of the night, with their span.
export async function fieldReportsForNight(fromMs, toMs) {
  const rows = await sequelize.query(
    `
    SELECT id, identity_key, node_id, problem_type, lifecycle_ends_at, found_at, closed_at
    FROM lantern_field_reports
    WHERE found_at <= :to AND (closed_at IS NULL OR closed_at > :from)
  `,
    { replacements: { from: new Date(fromMs), to: new Date(toMs) }, type: QueryTypes.SELECT },
  );
  const byKey = new Map();
  for (const row of rows) {
    const span = {
      ...row,
      fromMs: new Date(row.found_at).getTime(),
      toMs: row.closed_at ? new Date(row.closed_at).getTime() : Infinity,
    };
    for (const key of [row.identity_key, row.node_id].map(upper).filter(Boolean)) {
      const list = byKey.get(key) || [];
      list.push(span);
      byKey.set(key, list);
    }
  }
  return byKey;
}

export const reportOpenAt = (spans = [], atMs) =>
  spans.find((span) => span.fromMs <= atMs && span.toMs > atMs) || null;
