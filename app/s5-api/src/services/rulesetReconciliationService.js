/*
 * Ruleset integrity: every fault in the system is the CURRENT rule engine's.
 *
 * User, 22 Oct 2026: "after we used the new one, don't make the cache or
 * memory of the old one stuck or blended with our new one; the new rules
 * engine shall always overlap them and be at the top". That day the system
 * held 3,520 faults judged by the retired V2 engine (SELMOS readings, silent
 * since 1 Oct), 92 more from V2 on gateway lanterns, 3,588 alerts still active
 * for lanterns nobody had heard in 48 h, and latches the workbook engine had
 * raised under rules since changed (6AA9's "won't switch off" from 13 W of
 * standby current). A rule change never revisited what the old rules had
 * latched; the next reading resumed from it.
 *
 * Every decision carries the ruleset fingerprint (streetlightRuleEngine.js
 * RULESET_VERSION, from the engine's own code and settings). A rule state that
 * holds a fault under any other ruleset is rebuilt here:
 *   - heard in the last 48 h (the map's retention): its readings from that
 *     window are replayed through the current engine from a CLEAN slate -- no
 *     latch inherited -- and the result replaces the stored state, with the
 *     primary fault's change written to the history (now, never backdated),
 *     its alerts synced and its stored health updated;
 *   - not heard in 48 h, or not a gateway reading: there is nothing the
 *     current rules can judge, so the old fault and its alerts are removed and
 *     the lantern is UNKNOWN (silence is not a repair: open tickets stay).
 * Alerts no current fault explains are resolved, and every remaining alert
 * takes its rule's current type, name and severity.
 *
 * Runs at start-up whenever the ruleset changed, then every 30 min for any
 * straggler and any alert left without its fault. The live path rebuilds a
 * lantern on its first reading under a new ruleset (rebuildRuleState), so old
 * and new are never mixed in between.
 */
import { Op, QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import CanonicalNodeObservation from '../models/CanonicalNodeObservation.js';
import StreetlightRuleEvent from '../models/StreetlightRuleEvent.js';
import StreetlightRuleState from '../models/StreetlightRuleState.js';
import SystemSetting from '../models/SystemSetting.js';
import {
  RULESET_VERSION,
  RULE_CATALOG,
  classifyStreetlight,
  isCurrentRuleset,
  reduceStreetlightLifecycle,
} from './streetlightRuleEngine.js';
import { evaluationClock, streetlightConfigForSource } from './streetlightRuleEngineV2.js';
import { activeDecision } from './streetlightRulePersistenceService.js';
import { resolveSwitchWindow } from './nodeSwitchWindowService.js';
import { cycleAt, currentSensorHistory } from './lanternStateService.js';
import { invalidateLanternOverviewSnapshots } from './lanternOverviewRevisionService.js';
import { holdsLead } from '../runtime/leadership.js';

const CANONICAL = 'CANONICAL_HEARTBEAT_V1';
export const RULESET_EVIDENCE_WINDOW_MS = 48 * 60 * 60 * 1000;
const SETTING_KEY = 'rule_engine_ruleset';
const CHECK_EVERY_MS = 30 * 60 * 1000;
const FIRST_RUN_AFTER_MS = 45 * 1000;

const upper = (value) =>
  String(value || '')
    .trim()
    .toUpperCase();
const ms = (value) => {
  const parsed = value instanceof Date ? value.getTime() : Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : NaN;
};

// The lamp command the node reports, as the live path reads it.
function commandFromLampCtrl(observation = {}) {
  const value = Number(observation.lamp_ctrl);
  if (
    ![0, 1, 2].includes(value) ||
    observation.lamp_ctrl === null ||
    observation.lamp_ctrl === undefined
  )
    return undefined;
  return {
    effective_command: value === 0 ? 'OFF' : value === 1 ? 'ON' : 'DIM',
    source: 'raw_lamp_ctrl',
    deterministic: true,
    evidence: { lamp_ctrl: value },
  };
}

// Whether a rule state holds a fault, a pending one or a latch.
export function holdsFault(state = {}) {
  const status = upper(state.status);
  const rules = state.latest_decision?.workbook_lifecycle?.rules;
  return (
    Boolean(state.active_rule_id) ||
    ['ACTIVE', 'CANDIDATE'].includes(status) ||
    Boolean(rules && Object.keys(rules).length)
  );
}

/*
 * A lantern's readings through the current engine from a clean slate. Each is
 * judged as the live path judges it: as of its arrival in Kafka, with the
 * command it reports, its own timetable's expectation and the current-sensor
 * history. Pure, given its inputs.
 */
export function replayLatches(
  observations = [],
  { window = null, currentSensor = null, config = {} } = {},
) {
  let state = {};
  let decision = null;
  for (const observation of observations) {
    const arrived = evaluationClock(
      observation,
      new Date(ms(observation.received_at) || ms(observation.source_timestamp) + 1),
    );
    const atMs = arrived.getTime();
    decision = classifyStreetlight(
      observation,
      {
        now: arrived,
        command_result: commandFromLampCtrl(observation),
        expected_on:
          window && Number.isFinite(window.onMinute)
            ? cycleAt(window, atMs).phase === 'ACTIVE'
            : undefined,
        current_sensor: currentSensor,
        gps_time_valid: Number(observation.gps_timefix) > 0,
      },
      config,
    );
    state = reduceStreetlightLifecycle(state, decision, config);
  }
  return { state, decision, readings: observations.length };
}

async function readingsBefore(identityKey, untilMs, transaction) {
  const rows = await CanonicalNodeObservation.findAll({
    where: {
      identity_key: identityKey,
      data_source: CANONICAL,
      source_timestamp: {
        [Op.gte]: new Date(untilMs - RULESET_EVIDENCE_WINDOW_MS),
        [Op.lte]: new Date(untilMs),
      },
    },
    attributes: ['canonical_payload', 'received_at'],
    order: [
      ['source_timestamp', 'ASC'],
      ['id', 'ASC'],
    ],
    raw: true,
    transaction,
  });
  return rows
    .filter((row) => row.canonical_payload && typeof row.canonical_payload === 'object')
    .map((row) => ({
      ...row.canonical_payload,
      received_at: row.canonical_payload.received_at || row.received_at,
    }));
}

async function appendRulesetEvents({ previous, after, decision, now, transaction, evidence }) {
  const before = previous.active_rule_id || null;
  if (before === after) return;
  const common = {
    identity_key: previous.identity_key,
    node_id: previous.node_id || null,
    data_source: previous.data_source || null,
    occurred_at: now,
    source_timestamp: previous.last_source_timestamp || null,
    rule_version: RULESET_VERSION,
    config_version: RULESET_VERSION,
    evidence: { ...(decision || {}), ruleset_rebuild: evidence },
    observation_id: null,
  };
  if (before) {
    await StreetlightRuleEvent.create(
      { ...common, rule_id: before, transition: after ? 'RESOLVED_REPLACED' : 'RESOLVED' },
      { transaction },
    );
  }
  if (after)
    await StreetlightRuleEvent.create(
      { ...common, rule_id: after, transition: 'ACTIVATED' },
      { transaction },
    );
}

/*
 * Rebuild one locked rule state under the current ruleset. `stateRow` is the
 * Sequelize instance, locked FOR UPDATE inside `transaction`. Returns what to
 * do once committed (alerts, stored health), or null when already current.
 */
export async function rebuildRuleState(
  stateRow,
  { transaction, now = new Date(), write = true } = {},
) {
  // A copy: get({ plain: true }) hands back the row's own dataValues, which
  // the update below overwrites (the first run reported "changed 0").
  const previous = { ...stateRow.get({ plain: true }) };
  if (isCurrentRuleset(previous.rule_version)) return null;
  const nowMs = now.getTime();
  const lastMs = ms(previous.last_source_timestamp);
  const fromGateway = upper(previous.data_source).startsWith('CANONICAL');
  let replay = null;
  let lastObservation = null;
  if (fromGateway && Number.isFinite(lastMs) && nowMs - lastMs <= RULESET_EVIDENCE_WINDOW_MS) {
    const readings = await readingsBefore(previous.identity_key, lastMs, transaction);
    if (readings.length) {
      const nodeKey = upper(previous.node_id || previous.identity_key);
      const window = await resolveSwitchWindow(nodeKey, { node_id: nodeKey }).catch(() => null);
      const currentSensor = await currentSensorHistory(previous.identity_key).catch(() => null);
      replay = replayLatches(readings, {
        window,
        currentSensor,
        config: streetlightConfigForSource(CANONICAL),
      });
      lastObservation = readings[readings.length - 1];
    }
  }

  const evidence = {
    at: now.toISOString(),
    ruleset: RULESET_VERSION,
    previous_ruleset: previous.rule_version || null,
    previous_rule_id: previous.active_rule_id || null,
    replayed_readings: replay?.readings ?? 0,
    reason: replay ? 'replayed_under_current_rules' : 'no_reading_in_48h_to_judge',
  };
  let fields;
  if (replay) {
    const transition = replay.state;
    const after = transition.active_rule_id || null;
    const latch = after ? transition.workbook_lifecycle?.rules?.[after] : null;
    fields = {
      active_rule_id: after,
      status: transition.status || 'NORMAL',
      candidate_rule_id: transition.candidate_rule_id || null,
      candidate_count: Number(transition.candidate_count || 0),
      clear_count: Number(transition.clear_count || 0),
      // The same fault keeps the date it has stood since (90C3: 28 Sept); only a
      // different one starts from the replay's.
      first_active_at: !after
        ? null
        : after === (previous.active_rule_id || null) && previous.first_active_at
          ? previous.first_active_at
          : latch?.first_active_at
            ? new Date(latch.first_active_at)
            : null,
      latest_decision: {
        ...activeDecision(replay.decision, transition),
        ruleset_rebuild: evidence,
      },
    };
  } else {
    fields = {
      active_rule_id: null,
      status: 'UNKNOWN',
      candidate_rule_id: null,
      candidate_count: 0,
      clear_count: 0,
      first_active_at: null,
      latest_decision: {
        ...(previous.latest_decision || {}),
        active_rule_id: null,
        active_rule: null,
        lifecycle_status: 'UNKNOWN',
        lifecycle_action: 'ruleset_no_evidence',
        confirmed: false,
        lantern_faulty: false,
        secondary_rule_ids: [],
        workbook_lifecycle: { rules: {}, secondary_rule_ids: [], last_received_at: null },
        engine_version: RULESET_VERSION,
        config_version: RULESET_VERSION,
        ruleset_rebuild: evidence,
      },
    };
  }
  fields.rule_version = RULESET_VERSION;
  fields.config_version = RULESET_VERSION;
  fields.last_evaluated_at = now;

  if (write) {
    await appendRulesetEvents({
      previous,
      after: fields.active_rule_id,
      decision: fields.latest_decision,
      now,
      transaction,
      evidence,
    });
    await stateRow.update(fields, { transaction });
  }
  return {
    identity_key: previous.identity_key,
    node_id: previous.node_id,
    group_id: previous.group_id,
    before: previous.active_rule_id || null,
    after: fields.active_rule_id,
    cleared: !replay,
    decision: fields.latest_decision,
    ruleState: { ...previous, ...fields },
    lastObservation,
  };
}

// After commit: the lantern's alerts and stored health, as a reading leaves them.
export async function settleRebuiltLantern(result, { now = new Date() } = {}) {
  if (!result) return;
  const { syncNodeAlert } = await import('./streetlightLiveEvaluationService.js');
  await syncNodeAlert(
    { node_id: result.node_id, lantern_id: result.identity_key, group_id: result.group_id },
    { ...result.decision, active_rule_id: result.after },
    now,
  ).catch((error) =>
    console.warn('[ruleset] alert sync failed:', result.identity_key, error.message),
  );
  if (result.cleared) {
    await sequelize
      .query(
        `UPDATE lantern_states SET health_state = 'UNKNOWN', health_rule_id = NULL, updated_at = now()
        WHERE identity_key = :key AND health_rule_id IS NOT NULL`,
        { replacements: { key: upper(result.identity_key) } },
      )
      .catch(() => {});
  } else if (result.lastObservation) {
    const { recordHeartbeatState } = await import('./lanternStateService.js');
    await recordHeartbeatState({
      identityKey: result.identity_key,
      nodeId: result.node_id,
      canonical: result.lastObservation,
      decision: result.decision,
      ruleState: result.ruleState,
    }).catch((error) =>
      console.warn('[ruleset] lantern state not recorded:', result.identity_key, error.message),
    );
  }
}

const STALE_STATE_SQL = `
  SELECT identity_key FROM streetlight_rule_states
   WHERE coalesce(rule_version, '') <> :version
     AND (status IN ('ACTIVE', 'CANDIDATE') OR active_rule_id IS NOT NULL
          OR coalesce(latest_decision->'workbook_lifecycle'->'rules', '{}'::jsonb) <> '{}'::jsonb)`;

export async function countStatesOnOlderRulesets() {
  const [row] = await sequelize.query(`SELECT count(*)::int AS n FROM (${STALE_STATE_SQL}) s`, {
    replacements: { version: RULESET_VERSION },
    type: QueryTypes.SELECT,
  });
  return row?.n ?? 0;
}

/*
 * Alerts no current fault explains: an engine alert whose lantern's current
 * rule state does not hold that rule ACTIVE. Then every remaining alert takes
 * its rule's current type, name and severity.
 */
async function sweepAlerts({ apply, now }) {
  const orphans = await sequelize.query(
    `
    SELECT a.id FROM device_alerts a
      LEFT JOIN streetlight_rule_states s
        ON a.alert_key = 'streetlight:v2:' || s.identity_key || ':' || s.active_rule_id AND s.status = 'ACTIVE'
     WHERE a.status IN ('active', 'acknowledged') AND a.alert_key LIKE 'streetlight:v2:%'
       AND a.event_code <> 'R13' AND s.identity_key IS NULL`,
    { type: QueryTypes.SELECT },
  );
  let refreshed = 0;
  if (apply && orphans.length) {
    const payload = JSON.stringify({
      resolution_reason: 'not_raised_by_current_ruleset',
      ruleset: RULESET_VERSION,
      resolved_by_ruleset_at: now.toISOString(),
    });
    await sequelize.query(
      `
      UPDATE device_alerts SET status = 'resolved', state = 'cleared', alarm = false, resolved_at = :now, resolved_by = 'system',
             latest_payload = coalesce(latest_payload, '{}'::jsonb) || CAST(:payload AS jsonb), updated_at = now()
       WHERE id IN (:ids)`,
      { replacements: { now, payload, ids: orphans.map((row) => row.id) } },
    );
  }
  if (apply) {
    const { v2AlertTypeFor } = await import('./streetlightLiveEvaluationService.js');
    for (const [ruleId, rule] of Object.entries(RULE_CATALOG)) {
      if (rule.health === 'NORMAL' || ruleId === 'R13') continue;
      const type = v2AlertTypeFor({ rule_id: ruleId, ...rule });
      const [, meta] = await sequelize.query(
        `
        UPDATE device_alerts SET type = :type, event = :type, event_name = :label, severity = :severity, updated_at = now()
         WHERE status IN ('active', 'acknowledged') AND alert_key LIKE 'streetlight:v2:%' AND event_code = :ruleId
           AND (type IS DISTINCT FROM :type OR event_name IS DISTINCT FROM :label OR severity IS DISTINCT FROM :severity)`,
        { replacements: { type, label: rule.label, severity: rule.severity, ruleId } },
      );
      refreshed += meta?.rowCount ?? 0;
    }
  }
  return { orphan_alerts: orphans.length, alerts_refreshed: refreshed };
}

let running = null;
let lastResult = null;

export async function reconcileRuleset({
  apply = true,
  now = new Date(),
  identities = null,
} = {}) {
  if (running) return running;
  running = (async () => {
    const startedAt = Date.now();
    const keys = identities
      ? identities.map(upper)
      : (
          await sequelize.query(STALE_STATE_SQL, {
            replacements: { version: RULESET_VERSION },
            type: QueryTypes.SELECT,
          })
        ).map((row) => row.identity_key);
    const summary = {
      ruleset: RULESET_VERSION,
      mode: apply ? 'apply' : 'dry_run',
      candidates: keys.length,
      rebuilt: 0,
      cleared: 0,
      changed: 0,
      unchanged: 0,
      failures: 0,
      changes: {},
      examples: {},
    };
    for (const key of keys) {
      try {
        let result = null;
        await sequelize.transaction(async (transaction) => {
          const row = await StreetlightRuleState.findByPk(key, {
            transaction,
            lock: transaction.LOCK.UPDATE,
          });
          if (!row || !holdsFault(row.get({ plain: true }))) return;
          result = await rebuildRuleState(row, { transaction, now, write: apply });
        });
        if (!result) continue;
        if (result.cleared) summary.cleared += 1;
        else summary.rebuilt += 1;
        if (result.before !== result.after) {
          summary.changed += 1;
          const change = `${result.before || '-'} -> ${result.after || (result.cleared ? 'unknown' : '-')}`;
          summary.changes[change] = (summary.changes[change] || 0) + 1;
          summary.examples[change] = summary.examples[change] || [];
          if (summary.examples[change].length < 4)
            summary.examples[change].push(result.identity_key);
        } else summary.unchanged += 1;
        if (apply) await settleRebuiltLantern(result, { now });
      } catch (error) {
        summary.failures += 1;
        if (summary.failures <= 5) console.warn('[ruleset] rebuild failed:', key, error.message);
      }
    }
    Object.assign(summary, await sweepAlerts({ apply, now }));
    summary.duration_ms = Date.now() - startedAt;
    summary.finished_at = new Date().toISOString();
    if (apply) {
      invalidateLanternOverviewSnapshots();
      await SystemSetting.upsert({
        key: SETTING_KEY,
        value: summary,
        updated_by_name: 'Rule engine',
      }).catch(() => {});
    }
    lastResult = summary;
    return summary;
  })().finally(() => {
    running = null;
  });
  return running;
}

export async function rulesetStatus() {
  const stored = await SystemSetting.findByPk(SETTING_KEY, { raw: true }).catch(() => null);
  return {
    ruleset: RULESET_VERSION,
    last_reconciliation: lastResult || stored?.value || null,
    states_on_older_rulesets: await countStatesOnOlderRulesets().catch(() => null),
  };
}

let statusCache = null;
export const cachedRulesetStatus = () => statusCache;

export function startRulesetReconciliation() {
  const run = async () => {
    // Only the copy holding the lead (runtime/leadership.js).
    if (!holdsLead()) return;
    try {
      const behind = await countStatesOnOlderRulesets();
      if (behind > 0) {
        const summary = await reconcileRuleset({ apply: true });
        console.log(
          `[ruleset] ${RULESET_VERSION}: rebuilt ${summary.rebuilt}, cleared ${summary.cleared}, changed ${summary.changed}, ` +
            `orphan alerts ${summary.orphan_alerts}, alerts refreshed ${summary.alerts_refreshed}, failures ${summary.failures} (${summary.duration_ms} ms)`,
        );
      } else {
        // Nothing to rebuild: still no alert may outlive the fault it names.
        const swept = await sweepAlerts({ apply: true, now: new Date() });
        if (swept.orphan_alerts || swept.alerts_refreshed) {
          console.log(
            `[ruleset] orphan alerts resolved ${swept.orphan_alerts}, alerts refreshed ${swept.alerts_refreshed}`,
          );
        }
      }
      statusCache = await rulesetStatus();
    } catch (error) {
      console.warn('[ruleset] reconciliation failed:', error.message);
    }
  };
  setTimeout(run, FIRST_RUN_AFTER_MS).unref?.();
  setInterval(run, CHECK_EVERY_MS).unref?.();
}
