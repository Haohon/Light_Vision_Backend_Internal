/*
 * Watches the rule engine's quality gate for readings it holds back although
 * they reached us on time.
 *
 * The gate (qualityFor) holds a reading `heartbeat_stale` when it was already
 * old on arrival, or stamped further ahead of our clock than a node clock runs.
 * A reading inside both limits must be judged. Before 22 Oct the gate allowed
 * 0 s ahead while the normalizer allowed 120 s: 3,470 readings from 1,768
 * lanterns on one evening were held for being a second or two "early", and
 * D1A8's power-up never cleared its "No power". Nothing reported it; an
 * operator found it on the map. This finds that class of fault -- any future
 * gate check that disagrees with its own limits -- within minutes, logs it,
 * and shows it on /api/health (`rule_engine_gate`).
 *
 * After fixing the gate, the readings it held can be judged again with
 * reevaluateHeldLateReadings.js.
 */
import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import { DEVICE_CLOCK_AHEAD_TOLERANCE_MS } from '../utils/deviceClock.js';
import { streetlightConfigForSource } from './streetlightRuleEngineV2.js';
import { holdsLead } from '../runtime/leadership.js';

const CHECK_EVERY_MS = 10 * 60 * 1000;
const FIRST_CHECK_AFTER_MS = 2 * 60 * 1000;
const LOOKBACK_MINUTES = 60;
const EXAMPLES = 10;

let lastResult = null;

/*
 * Whether a stored decision is a reading the gate held although it reached us
 * on time: no older than the source's stale window, and no further ahead of
 * the arrival than a node clock may run. Pure.
 */
export function heldOnTime(decision = {}, dataSource = null) {
  if (decision?.lifecycle_action !== 'quality_held') return false;
  if (decision?.quality?.reason !== 'heartbeat_stale') return false;
  const observedMs = Date.parse(decision.source_timestamp || '');
  const arrivedMs = Date.parse(decision.received_at || '');
  if (!Number.isFinite(observedMs) || !Number.isFinite(arrivedMs)) return false;
  const staleMs =
    streetlightConfigForSource(dataSource || decision.data_source).staleSeconds * 1000;
  const lagMs = arrivedMs - observedMs;
  return lagMs <= staleMs && -lagMs <= DEVICE_CLOCK_AHEAD_TOLERANCE_MS;
}

export async function checkRuleEngineGate({ lookbackMinutes = LOOKBACK_MINUTES } = {}) {
  const rows = await sequelize.query(
    `SELECT identity_key, data_source, active_rule_id, latest_decision
       FROM streetlight_rule_states
      WHERE updated_at > now() - make_interval(mins => :minutes)
        AND latest_decision->>'lifecycle_action' = 'quality_held'
        AND latest_decision->'quality'->>'reason' = 'heartbeat_stale'`,
    { replacements: { minutes: lookbackMinutes }, type: QueryTypes.SELECT },
  );
  const held = rows.filter((row) => heldOnTime(row.latest_decision, row.data_source));
  lastResult = {
    checked_at: new Date().toISOString(),
    lookback_minutes: lookbackMinutes,
    held_on_time: held.length,
    examples: held.slice(0, EXAMPLES).map((row) => ({
      identity_key: row.identity_key,
      ack_code: row.latest_decision.ack_code || null,
      source_timestamp: row.latest_decision.source_timestamp,
      received_at: row.latest_decision.received_at,
      active_rule_id: row.active_rule_id || null,
    })),
  };
  if (held.length) {
    console.warn(
      `[rule-engine-gate] ${held.length} lantern(s) had an on-time reading held as stale in the last ${lookbackMinutes} min;` +
        ' the quality gate disagrees with its own limits. Examples:',
      JSON.stringify(lastResult.examples),
    );
  }
  return lastResult;
}

export function ruleEngineGateStatus() {
  return lastResult;
}

export function startRuleEngineGateWatchdog() {
  // Only the copy holding the lead (runtime/leadership.js): during a handover
  // the stopping copy must not run it beside the one taking over.
  const run = () =>
    (holdsLead() ? checkRuleEngineGate() : Promise.resolve()).catch((error) =>
      console.warn('[rule-engine-gate] check failed:', error.message),
    );
  setTimeout(run, FIRST_CHECK_AFTER_MS).unref?.();
  setInterval(run, CHECK_EVERY_MS).unref?.();
}
