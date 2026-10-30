/*
 * The rule engine the system runs. Since 21 Oct 2026 that is the user's
 * workbook (streetlightRuleEngineWorkbook.js), switched on with field
 * thresholds; streetlightRuleEngineV2.js stays for its normalizers and the
 * area correlation, which the workbook shares.
 *
 * Callers classify, reduce and read rule definitions through here, never the
 * engines directly. The lifecycle comes back in V2's shape -- one active rule
 * per lantern, the one the event log records -- with the workbook's own
 * per-rule latches carried in `workbook_lifecycle` (stored on the rule
 * state's latest_decision) and the coexisting faults in `secondary_rule_ids`.
 *
 * Rule numbers are the workbook's. R17 is control stuck OFF and R18 control
 * stuck ON, the reverse of V2: history written before the switch was
 * renumbered (swapR17R18.js at the app root).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  WORKBOOK_CONFIG,
  WORKBOOK_ENGINE_VERSION,
  WORKBOOK_RULE_CATALOG,
  classifyStreetlightWorkbook,
  deriveSignalHealth,
  reduceWorkbookLifecycle,
} from './streetlightRuleEngineWorkbook.js';

/*
 * The ruleset: the engine's own code and settings, fingerprinted. Every
 * decision and every rule state carries it (rule_version / config_version),
 * so a fault can always be traced to the exact rules that raised it.
 *
 * It changes by itself whenever any rule, threshold or helper changes -- no
 * one has to remember to bump a version. On 21-22 Oct the rules changed four
 * times under one unchanged version string, so faults raised under the old
 * rules stayed latched and blended with the new (6AA9's "won't switch off",
 * raised on 13 W of standby current). A rule state on any other ruleset is
 * rebuilt by the current one before anything else touches it
 * (rulesetReconciliationService.js).
 */
const RULESET_SOURCES = [
  './streetlightRuleEngineWorkbook.js',
  './streetlightRuleEngine.js',
  './streetlightRuleEngineV2.js',
  '../utils/deviceClock.js',
];
function rulesetFingerprint() {
  const hash = createHash('sha256');
  for (const source of RULESET_SOURCES) {
    try {
      hash.update(readFileSync(new URL(source, import.meta.url)));
    } catch {
      hash.update(source);
    }
  }
  hash.update(JSON.stringify(WORKBOOK_CONFIG));
  hash.update(JSON.stringify(WORKBOOK_RULE_CATALOG));
  return hash.digest('hex').slice(0, 12);
}
export const RULESET_VERSION = `${WORKBOOK_ENGINE_VERSION}+${rulesetFingerprint()}`;
export const isCurrentRuleset = (version) => String(version || '') === RULESET_VERSION;

export const RULE_ENGINE_VERSION = RULESET_VERSION;
export const RULE_CATALOG = WORKBOOK_RULE_CATALOG;
export const RULE_ENGINE_CONFIG = WORKBOOK_CONFIG;

// The rules that say the lantern itself is at fault: the lamp or driver
// (R08 / R09) -- the Rule Matrix's "Lantern Fault" and nothing else. A control
// stuck ON (R18) is the controller's (Node Degraded), not the lantern's (user,
// 22 Oct: one meaning per rule).
export const LANTERN_FAULT_RULE_IDS = Object.freeze(['R08', 'R09']);

export function classifyStreetlight(observation = {}, context = {}, config = {}) {
  const decision = classifyStreetlightWorkbook(observation, context, config);
  return { ...decision, engine_version: RULESET_VERSION, config_version: RULESET_VERSION };
}

const HELD = new Set(['out_of_order_held', 'duplicate_held', 'quality_held']);
const byPriority = ([a], [b]) =>
  (RULE_CATALOG[a]?.priority ?? 999) - (RULE_CATALOG[b]?.priority ?? 999) || a.localeCompare(b);

// The workbook latches behind a stored (or in-memory) lifecycle state. A
// state written before the switch has only V2's single active rule, which
// carries over as an active latch.
function workbookStateOf(previous = {}) {
  const stored =
    previous.workbook_lifecycle || previous.latest_decision?.workbook_lifecycle || null;
  const rules =
    stored?.rules ??
    (previous.active_rule_id
      ? {
          [previous.active_rule_id]: {
            status: 'ACTIVE',
            candidate_count: 0,
            clear_count: 0,
            first_active_at: previous.first_active_at ?? null,
          },
        }
      : {});
  return {
    rules,
    last_source_timestamp: previous.last_source_timestamp ?? null,
    last_received_at: previous.last_received_at ?? stored?.last_received_at ?? null,
  };
}

/*
 * One reading through the workbook lifecycle, returned as V2's transition:
 * `action` is activated / replaced / resolved / updated for the primary rule,
 * which is what appendTransitionEvents writes to the event log.
 */
export function reduceStreetlightLifecycle(previous = {}, decision = {}, config = {}) {
  const current = workbookStateOf(previous);
  const wb = reduceWorkbookLifecycle(current, decision, config);
  const lifecycle = {
    rules: wb.rules ?? current.rules,
    secondary_rule_ids: wb.secondary_rule_ids ?? previous.secondary_rule_ids ?? [],
    last_received_at: wb.last_received_at ?? current.last_received_at,
  };
  if (HELD.has(wb.action)) {
    return {
      ...previous,
      action: wb.action,
      last_evaluated_at: decision.evaluated_at ?? previous.last_evaluated_at ?? null,
      workbook_lifecycle: lifecycle,
      secondary_rule_ids: lifecycle.secondary_rule_ids,
    };
  }
  const before = previous.active_rule_id || null;
  const after = wb.active_rule_id || null;
  const pending =
    Object.entries(lifecycle.rules)
      .filter(([, latch]) => latch.status !== 'ACTIVE')
      .sort(byPriority)[0] || null;
  let action;
  if (!before && after) action = 'activated';
  else if (before && after && before !== after) action = 'replaced';
  else if (before && !after) action = 'resolved';
  else if (after) action = 'updated';
  else if (pending) action = 'counted';
  else action = decision.status === 'HELD' ? 'unclassified' : 'normal';
  const status = after
    ? 'ACTIVE'
    : action === 'resolved'
      ? 'RESOLVED'
      : pending
        ? 'CANDIDATE'
        : decision.status === 'HELD'
          ? 'UNKNOWN'
          : 'NORMAL';
  return {
    active_rule_id: after,
    status,
    candidate_rule_id: pending?.[0] ?? null,
    candidate_count: Number(pending?.[1]?.candidate_count || 0),
    clear_count: Number(after ? lifecycle.rules[after]?.clear_count || 0 : 0),
    last_source_timestamp: decision.source_timestamp ?? previous.last_source_timestamp ?? null,
    last_received_at: lifecycle.last_received_at,
    last_evaluated_at: decision.evaluated_at ?? null,
    rule_version: decision.engine_version,
    config_version: decision.config_version,
    latest_decision: decision,
    action,
    workbook_lifecycle: lifecycle,
    secondary_rule_ids: lifecycle.secondary_rule_ids,
    rule_transitions: wb.transitions || [],
  };
}

/*
 * Close one rule's latch without a reading: the Rule Matrix's time-based
 * clears (R04 "after 18:00 for daylight overlay"). Every other latch stands
 * and the most urgent of them becomes the primary, exactly as a reading would
 * leave it. Returns the V2-shaped transition, or null when the rule is not
 * latched. Until 22 Oct the 18:00 job wrote "no fault" over the state and
 * stamped V2's version, leaving the latches in place to come back.
 */
export function closeRuleLatch(previous = {}, ruleId) {
  const current = workbookStateOf(previous);
  if (!current.rules?.[ruleId]) return null;
  const rules = Object.fromEntries(
    Object.entries(current.rules)
      .filter(([id]) => id !== ruleId)
      .map(([id, latch]) => [id, { ...latch }]),
  );
  const active = Object.entries(rules)
    .filter(([, latch]) => latch.status === 'ACTIVE')
    .sort(byPriority)
    .map(([id]) => id);
  const pending =
    Object.entries(rules)
      .filter(([, latch]) => latch.status !== 'ACTIVE')
      .sort(byPriority)[0] || null;
  const before = previous.active_rule_id || null;
  const after = active[0] ?? null;
  let action = 'normal';
  if (before && after && before !== after) action = 'replaced';
  else if (before && !after) action = 'resolved';
  else if (after) action = 'updated';
  const lifecycle = {
    rules,
    secondary_rule_ids: active.slice(1),
    last_received_at: current.last_received_at,
  };
  return {
    active_rule_id: after,
    status: after
      ? 'ACTIVE'
      : action === 'resolved'
        ? 'RESOLVED'
        : pending
          ? 'CANDIDATE'
          : 'NORMAL',
    candidate_rule_id: pending?.[0] ?? null,
    candidate_count: Number(pending?.[1]?.candidate_count || 0),
    clear_count: Number(after ? rules[after]?.clear_count || 0 : 0),
    first_active_at: after ? (rules[after]?.first_active_at ?? null) : null,
    rule_version: RULESET_VERSION,
    config_version: RULESET_VERSION,
    action,
    workbook_lifecycle: lifecycle,
    secondary_rule_ids: lifecycle.secondary_rule_ids,
  };
}

// The workbook's voltage-sensor health (Signal Contract vsen_health, with its
// stand-ins), for callers that judge a reading outside the engine. PF is not
// read: the workbook keeps it out of every rule and operating state.
export function isVoltageSensorFailed(reading = {}) {
  return (
    deriveSignalHealth({
      vrms: reading.vrms,
      irms: reading.irms,
      power_w: reading.power_w ?? reading.power,
      zcd: reading.zcd,
      vsensor: reading.vsensor,
      ac_status: reading.ac_status ?? reading.acStatus,
      ack_code_label: reading.ack ?? reading.ack_code_label,
    }).vsen.state === 'FAIL'
  );
}
