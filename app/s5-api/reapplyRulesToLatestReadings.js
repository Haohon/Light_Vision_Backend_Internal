/*
 * One-off, after a rule change: re-judge every open fault on its latest stored
 * Kafka reading under the current rules, so a fault the new rules would not
 * raise (or would name differently) changes now rather than at the lantern's
 * next heartbeat -- which for a lantern on a de-energised feeder is tonight.
 *
 * Written for the Node Fault Matrix rules of 19 Oct: 155 of 162 open R05
 * voltage-sensor faults were power-cut (E2) messages, and an R18 whose current
 * sensor cannot be verified is now shown Unverified.
 *
 * Each reading is judged through the live path's own inputs
 * (prepareStreetlightEvaluation: timetable, command, current-sensor history),
 * as of its arrival in Kafka. Only lanterns whose verdict differs from the open
 * fault are re-evaluated (reevaluateStored), then their stored lantern state is
 * refreshed (recordHeartbeatState). Faults held by the lifecycle's own rules
 * (a lamp fault clears only above 20 W) stay held.
 *
 *   node reapplyRulesToLatestReadings.js            dry run
 *   node reapplyRulesToLatestReadings.js --apply
 */
import sequelize from './src/config/db.js';
import CanonicalNodeObservation from './src/models/CanonicalNodeObservation.js';
import StreetlightRuleState from './src/models/StreetlightRuleState.js';
import { classifyStreetlightV2, evaluationClock } from './src/services/streetlightRuleEngineV2.js';
import {
  evaluateAndPersistStreetlightHeartbeat,
  prepareStreetlightEvaluation,
} from './src/services/streetlightLiveEvaluationService.js';
import { recordHeartbeatState } from './src/services/lanternStateService.js';

const SOURCE = 'CANONICAL_HEARTBEAT_V1';
const apply = process.argv.includes('--apply');
const increment = (counts, key) => { counts[key] = (counts[key] || 0) + 1; };
const r18Kind = (evidence = {}) => (evidence.current_unverified ? 'unverified'
  : evidence.relay_failed_off ? 'relay_failed_off' : 'output_held');

async function main() {
  const states = await StreetlightRuleState.findAll({
    where: { data_source: SOURCE, status: 'ACTIVE' },
    raw: true,
  });
  const outcomes = {};
  const planned = [];
  for (const state of states) {
    const decision = state.latest_decision || {};
    if (!decision.source_timestamp) { increment(outcomes, 'no_latest_reading'); continue; }
    const stored = await CanonicalNodeObservation.findOne({
      where: { identity_key: state.identity_key, data_source: SOURCE, source_timestamp: decision.source_timestamp },
      order: [['id', 'DESC']],
      raw: true,
    });
    if (!stored?.canonical_payload) { increment(outcomes, 'reading_not_stored'); continue; }
    const observation = stored.canonical_payload;
    const at = evaluationClock(observation, new Date());
    const values = {
      canonical_v2: observation,
      data_source: SOURCE,
      lantern_id: state.identity_key,
      node_id: state.node_id || observation.node_id,
      eui64: observation.eui64 || null,
      group_id: state.group_id || null,
    };
    const prepared = await prepareStreetlightEvaluation(values, at);
    const rerun = classifyStreetlightV2(prepared.canonical, prepared.context, prepared.evaluationConfig);
    if (!rerun.quality?.classifiable) { increment(outcomes, `held_${rerun.quality?.reason}`); continue; }
    // Against the verdict the previous rules gave this same reading (stored
    // with it), not against the open fault: a lamp fault held through the
    // morning switch-off is the lifecycle working, not a rule change.
    const before = decision.primary_rule_id || (decision.quality?.classifiable === false ? 'held' : 'unmatched');
    const after = rerun.primary_rule_id || 'unmatched';
    const beforeKind = before === 'R18' ? r18Kind((decision.candidates || []).find((c) => c.rule_id === 'R18')?.evidence) : null;
    const afterKind = after === 'R18' ? r18Kind(rerun.candidates.find((c) => c.rule_id === 'R18')?.evidence) : null;
    // A relay that was simply not recorded before is the same verdict.
    const sameR18 = before === 'R18' && after === 'R18' && (beforeKind === afterKind || (beforeKind === 'output_held' && afterKind === 'output_held'));
    const key = `open ${state.active_rule_id}: reading ${before}${beforeKind ? ` (${beforeKind})` : ''} -> ${after}${afterKind ? ` (${afterKind})` : ''}`;
    if ((before === after && before !== 'R18') || sameR18) { increment(outcomes, 'unchanged'); continue; }
    increment(outcomes, key);
    planned.push({ state, observation, values, at, key });
  }

  const applied = {};
  const failures = [];
  if (apply) {
    for (const { state, observation, values, at } of planned) {
      try {
        const evaluated = await evaluateAndPersistStreetlightHeartbeat(values, { now: at, reevaluateStored: true });
        const persisted = evaluated.streetlight_v2 || {};
        await recordHeartbeatState({
          identityKey: persisted.state?.identity_key || state.identity_key,
          nodeId: observation.node_id || state.node_id || null,
          canonical: observation,
          decision: persisted.decision,
          ruleState: persisted.state,
        });
        increment(applied, `${persisted.state?.active_rule_id || 'none'} (${persisted.state?.status || '?'})`);
      } catch (error) {
        failures.push(`${state.identity_key}: ${error?.message || error}`);
      }
    }
  }
  console.log(JSON.stringify({
    mode: apply ? 'apply' : 'dry_run',
    open_faults_scanned: states.length,
    outcomes,
    to_reapply: planned.length,
    sample: Object.fromEntries([...new Set(planned.map((p) => p.key))].map((k) => [k, planned.filter((p) => p.key === k).slice(0, 4).map((p) => p.state.identity_key)])),
    ...(apply ? { applied_now: applied, failures: failures.slice(0, 20), failure_count: failures.length } : {}),
  }, null, 2));
}

main()
  .catch((error) => {
    console.error(error.stack || error.message || error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await sequelize.close();
    process.exit(process.exitCode ?? 0);
  });
