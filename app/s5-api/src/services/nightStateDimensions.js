/*
 * A night, counted the way the live map counts (user rule 2026-10-13: "update
 * the statistics for last night based on how we define it in the live map").
 * The live map's right panel has four sections, and the Statistics night view
 * now shows the same four for the night under review:
 *
 *   Operating state   ON       lit (15 W or more) at some reading of the night
 *                     OFF      reported, never lit
 *                     UNKNOWN  no reading all night
 *   Device faults     Lantern  the lamp: R08 with the controller's ON output
 *                              set or not reported, R09, R14
 *                     Node     the controller: R08 with its ON output clear
 *                              and DIM or OFF set, R18, R17, R04, R05-R07
 *   Site issues       Group power loss (counted by blackout group), Supply
 *                     loss, Late power ON (the supply after the lantern's own
 *                     timetable switch-on), Over- / Under-voltage -- one per
 *                     lantern, in that order of precedence
 *   Asset conditions   field reports open during the night, by type; such a
 *                     lantern raises no device fault or site issue
 *
 * Built on the stored night (night_operation_lantern_daily): its outcome rule
 * and worst state, plus three things the night job does not keep -- the
 * controller's outputs (lampFaultNodeOutputs), the late power-ups
 * (latePowerOnService) and the field reports.
 */
import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import {
  controllerOutputsAt,
  controllerOutputsKey,
  isControllerHoldingLampOff,
} from './lampFaultNodeOutputs.js';
import { latePowerOnVerdictsFor } from './latePowerOnService.js';

export const LIFECYCLE_OF_REPORT = Object.freeze({
  project: 'PROJECT',
  accident: 'ACCIDENT',
  node_issue: 'PROJECT',
  decommissioned: 'DECOMMISSIONED',
});

const POWER_LOSS_STATES = new Set(['critical', 'power_cut', 'blackout']);
const NODE_STATES = new Set(['node_fault', 'sensor_fault', 'day_burner']);
const upper = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase();
const keysOf = (row) =>
  [row.identity_key, row.node_id, row.lantern_id, row.eui64].map(upper).filter(Boolean);
const addDays = (date, days) =>
  new Date(Date.parse(`${date}T12:00:00+08:00`) + days * 86400000 + 8 * 3600000)
    .toISOString()
    .slice(0, 10);

/*
 * The night's lamp faults that are the controller's: every R18, and an R08
 * whose controller was holding the lamp off by the night's last reading told
 * ON. Map identity -> { ruleId, nodeOutputs }.
 */
export async function nightControllerFaults(rows = [], { lookup = controllerOutputsAt } = {}) {
  const faults = new Map();
  const r08 = [];
  for (const row of rows) {
    const identity = upper(row.identity_key);
    const ruleId = upper(row.night_outcome_rule_id);
    if (!identity) continue;
    if (ruleId === 'R18') faults.set(identity, { ruleId, nodeOutputs: null });
    else if (ruleId === 'R08') r08.push({ identity, atMs: new Date(row.window_to).getTime() });
  }
  if (r08.length) {
    let outputs = new Map();
    try {
      outputs = await lookup(r08);
    } catch (error) {
      console.warn('[night-dimensions] controller outputs unavailable:', error.message);
    }
    for (const { identity, atMs } of r08) {
      const nodeOutputs = outputs.get(controllerOutputsKey(identity, atMs)) ?? null;
      if (isControllerHoldingLampOff(nodeOutputs))
        faults.set(identity, { ruleId: 'R08', nodeOutputs });
    }
  }
  return faults;
}

export function deviceFaultOf(row = {}, controllerFaults = new Map()) {
  const state = String(row.worst_state || '').toLowerCase();
  if (state === 'lantern_fault')
    return controllerFaults.has(upper(row.identity_key)) ? 'NODE' : 'LANTERN';
  if (state === 'asset_fault') return 'LANTERN';
  if (NODE_STATES.has(state)) return 'NODE';
  return null;
}

export function siteConditionOf(row = {}, { groupKeys = new Set(), lateMinutes = new Map() } = {}) {
  const state = String(row.worst_state || '').toLowerCase();
  if (POWER_LOSS_STATES.has(state)) {
    return keysOf(row).some((key) => groupKeys.has(key)) ? 'GROUP_POWER_LOSS' : 'POWER_LOSS';
  }
  if (lateMinutes.has(upper(row.identity_key))) return 'LATE_POWER_ON';
  if (state === 'supply_fault') return 'OVER_VOLTAGE';
  if (upper(row.night_outcome_rule_id) === 'R10') return 'UNDER_VOLTAGE';
  return null;
}

export function operatingStateOf(row = {}) {
  if (row.first_on_at) return 'ON';
  return String(row.worst_state || '').toLowerCase() === 'no_data' ? 'UNKNOWN' : 'OFF';
}

export function lifecycleOf(row = {}, reports = new Map()) {
  for (const key of keysOf(row)) {
    if (reports.has(key)) return reports.get(key);
  }
  return null;
}

// Everything one lantern's night is, on the four lines.
export function classifyNightLantern(row = {}, context = {}) {
  const lifecycle = lifecycleOf(row, context.reports);
  const controller = context.controllerFaults?.get(upper(row.identity_key)) || null;
  return {
    operating: operatingStateOf(row),
    device: lifecycle ? null : deviceFaultOf(row, context.controllerFaults),
    site: lifecycle ? null : siteConditionOf(row, context),
    lifecycle,
    node_outputs: controller?.nodeOutputs ?? null,
    late_power_on_min: context.lateMinutes?.get(upper(row.identity_key)) ?? null,
  };
}

async function fieldReportsDuring(window) {
  const rows = await sequelize.query(
    `
    SELECT identity_key, node_id, problem_type
    FROM lantern_field_reports
    WHERE found_at <= :to
      AND (closed_at IS NULL OR closed_at >= :from)
  `,
    { replacements: { from: window.from, to: window.to }, type: QueryTypes.SELECT },
  );
  const reports = new Map();
  for (const row of rows) {
    const lifecycle = LIFECYCLE_OF_REPORT[row.problem_type] || 'PROJECT';
    // On the node, never the lantern id (lanternFieldReportService).
    for (const key of [row.identity_key, row.node_id].map(upper).filter(Boolean)) {
      if (!reports.has(key)) reports.set(key, lifecycle);
    }
  }
  return reports;
}

/*
 * The context every lantern of the night is classified in: who the field
 * reports cover, who powered up late, which power losses were part of a
 * blackout group. Shared by the counts and the per-lantern rows, so they can
 * never disagree.
 */
export async function nightClassificationContext({
  operationDate,
  window,
  controllerFaults,
  blackoutGroups = [],
}) {
  const evening = addDays(operationDate, -1);
  const lateMinutes = new Map();
  let lateReady = true;
  try {
    const verdicts = await latePowerOnVerdictsFor(evening);
    for (const [identity, verdict] of verdicts || []) {
      if (verdict?.status === 'late')
        lateMinutes.set(upper(identity), Math.round(Number(verdict.delayMinutes) || 0));
    }
  } catch (error) {
    lateReady = false;
    console.warn('[night-dimensions] late power ON unavailable:', error.message);
  }
  let reports = new Map();
  try {
    reports = await fieldReportsDuring(window);
  } catch (error) {
    console.warn('[night-dimensions] field reports unavailable:', error.message);
  }
  const groupKeys = new Set();
  for (const group of blackoutGroups) {
    for (const member of group.members || []) {
      for (const key of member.keys || []) groupKeys.add(upper(key));
    }
  }
  return {
    evening,
    lateReady,
    lateMinutes,
    reports,
    groupKeys,
    controllerFaults: controllerFaults || new Map(),
  };
}

/*
 * The four sections' counts for the stored night under `whereSql` (the
 * Statistics area filter). Operating state is counted over every lantern;
 * the rest over the few that can carry one, classified by
 * classifyNightLantern.
 */
export async function nightStateDimensions({
  whereSql,
  replacements,
  context,
  blackoutGroupCount = 0,
  window = null,
}) {
  const lateKeys = [...context.lateMinutes.keys()];
  const reportKeys = [...context.reports.keys()];
  const [[totals], candidates] = await Promise.all([
    sequelize.query(
      `
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE d.first_on_at IS NOT NULL)::int AS lit,
        count(*) FILTER (WHERE d.first_on_at IS NULL AND d.worst_state = 'no_data')::int AS unknown
      FROM night_operation_lantern_daily d
      ${whereSql}
    `,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query(
      `
      SELECT d.identity_key, d.lantern_id, d.node_id, d.eui64, d.group_id,
             d.worst_state, d.night_outcome_rule_id, d.first_on_at
      FROM night_operation_lantern_daily d
      ${whereSql}
        AND (
          d.worst_state IN ('lantern_fault', 'asset_fault', 'node_fault', 'sensor_fault', 'day_burner',
                            'critical', 'power_cut', 'blackout', 'supply_fault')
          OR d.night_outcome_rule_id = 'R10'
          OR upper(d.identity_key) IN (:dimension_keys)
          OR upper(coalesce(d.node_id, '')) IN (:dimension_keys)
        )
    `,
      {
        // A list that cannot be empty: IN () is a syntax error.
        replacements: { ...replacements, dimension_keys: [...lateKeys, ...reportKeys, ''] },
        type: QueryTypes.SELECT,
      },
    ),
  ]);

  const dimensions = {
    total: Number(totals?.total || 0),
    operating: { ON: 0, OFF: 0, UNKNOWN: 0 },
    device: { LANTERN: 0, NODE: 0 },
    site: {
      GROUP_POWER_LOSS: 0,
      POWER_LOSS: 0,
      LATE_POWER_ON: 0,
      OVER_VOLTAGE: 0,
      UNDER_VOLTAGE: 0,
    },
    blackout_groups: blackoutGroupCount,
    late_power_on: { evening: context.evening, ready: context.lateReady, lanterns: 0, streets: 0 },
    lifecycle: { PROJECT: 0, ACCIDENT: 0, DECOMMISSIONED: 0 },
  };
  dimensions.operating.ON = Number(totals?.lit || 0);
  dimensions.operating.UNKNOWN = Number(totals?.unknown || 0);
  dimensions.operating.OFF = Math.max(
    0,
    dimensions.total - dimensions.operating.ON - dimensions.operating.UNKNOWN,
  );

  const lateStreets = new Set();
  const deviceByIdentity = new Map();
  for (const row of candidates) {
    const verdict = classifyNightLantern(row, context);
    if (verdict.lifecycle) dimensions.lifecycle[verdict.lifecycle] += 1;
    if (verdict.device) {
      dimensions.device[verdict.device] += 1;
      deviceByIdentity.set(upper(row.identity_key), verdict.device);
    }
    if (verdict.site) dimensions.site[verdict.site] += 1;
    if (verdict.site === 'LATE_POWER_ON')
      lateStreets.add(upper(row.group_id) || upper(row.identity_key));
  }
  dimensions.late_power_on.lanterns = dimensions.site.LATE_POWER_ON;
  dimensions.late_power_on.streets = lateStreets.size;

  // New this night or carried in (the specification's first safeguard): a
  // device fault the engine raised inside the night window is new; one it was
  // already holding at dusk was carried over from an earlier night.
  dimensions.device_new = { LANTERN: 0, NODE: 0 };
  if (window?.from && window?.to && deviceByIdentity.size) {
    try {
      const raised = await sequelize.query(
        `
        SELECT DISTINCT upper(identity_key) AS identity_key
        FROM streetlight_rule_events
        WHERE transition = 'ACTIVATED'
          AND rule_id IN ('R04', 'R05', 'R06', 'R07', 'R08', 'R09', 'R14', 'R16', 'R17', 'R18', 'R19', 'R20')
          AND coalesce(source_timestamp, occurred_at) BETWEEN :from AND :to
          AND upper(identity_key) IN (:keys)
      `,
        {
          replacements: { from: window.from, to: window.to, keys: [...deviceByIdentity.keys()] },
          type: QueryTypes.SELECT,
        },
      );
      for (const row of raised) {
        const device = deviceByIdentity.get(row.identity_key);
        if (device) dimensions.device_new[device] += 1;
      }
    } catch (error) {
      console.warn('[night-dimensions] new faults unavailable:', error.message);
    }
  }
  return dimensions;
}
