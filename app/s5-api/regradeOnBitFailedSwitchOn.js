/*
 * One-off, 22 Oct 2026: re-grade open lamp faults (R08) whose controller
 * failed to switch the lamp on.
 *
 * The control-bit stand-in counted a failed switch-on only for ON/DIM/OFF bits
 * 0/0/1. By the Signal Contract ("a failed command sets the corresponding
 * result bit 0") and the fleet's readings it is the ON bit alone: 0/1/1
 * lanterns such as 90C3 are dark every night with a powered driver (Node Fault
 * Matrix row 2) and were graded R08 although R08 needs a controller proven
 * healthy. The engine now reads the ON bit; this applies it to the lanterns
 * already latched, by evaluating each one's latest stored reading again as of
 * its arrival in Kafka, through the live path (rule state, rule events,
 * alerts, then the stored lantern state). Only lanterns that reading now makes
 * R17 are written; the rest re-grade on their next reading.
 *
 *   node regradeOnBitFailedSwitchOn.js            dry run
 *   node regradeOnBitFailedSwitchOn.js --apply
 */
import sequelize from './src/config/db.js';
import CanonicalNodeObservation from './src/models/CanonicalNodeObservation.js';
import StreetlightRuleState from './src/models/StreetlightRuleState.js';
import { Op } from 'sequelize';
import { evaluationClock, streetlightConfigForSource } from './src/services/streetlightRuleEngineV2.js';
import { classifyStreetlight, reduceStreetlightLifecycle } from './src/services/streetlightRuleEngine.js';
import { evaluateAndPersistStreetlightHeartbeat, prepareStreetlightEvaluation } from './src/services/streetlightLiveEvaluationService.js';
import { recordHeartbeatState } from './src/services/lanternStateService.js';

const SOURCE = 'CANONICAL_HEARTBEAT_V1';
const apply = process.argv.includes('--apply');
const valuesFor = (state, observation) => ({
  canonical_v2: observation,
  data_source: SOURCE,
  lantern_id: state.identity_key,
  node_id: state.node_id || observation.node_id,
  eui64: observation.eui64 || null,
  group_id: state.group_id || null,
});

async function main() {
  const states = await StreetlightRuleState.findAll({
    where: {
      data_source: SOURCE,
      active_rule_id: 'R08',
      status: 'ACTIVE',
      last_source_timestamp: { [Op.gt]: new Date(Date.now() - 48 * 60 * 60 * 1000) },
    },
    raw: true,
  });
  const config = streetlightConfigForSource(SOURCE);
  const planned = [];
  const skipped = {};
  for (const state of states) {
    const stored = await CanonicalNodeObservation.findOne({
      where: { identity_key: state.identity_key, data_source: SOURCE, source_timestamp: state.last_source_timestamp },
      order: [['id', 'DESC']],
      raw: true,
    });
    if (!stored?.canonical_payload) {
      skipped.reading_not_stored = (skipped.reading_not_stored || 0) + 1;
      continue;
    }
    const observation = stored.canonical_payload;
    const at = evaluationClock(observation, new Date());
    // The live path's own inputs (timetable expectation, command, current
    // sensor history), so the preview is what --apply writes.
    const values = valuesFor(state, observation);
    const prepared = await prepareStreetlightEvaluation(values, at);
    const decision = classifyStreetlight(prepared.canonical, prepared.context, prepared.evaluationConfig);
    // As the persistence layer re-evaluates a stored reading: its own
    // timestamp is not a duplicate of itself.
    const preview = reduceStreetlightLifecycle({ ...state, last_source_timestamp: null }, decision, config);
    if (preview.active_rule_id === 'R17') planned.push({ state, observation, at, values });
    else skipped[`stays_${preview.active_rule_id || 'none'}`] = (skipped[`stays_${preview.active_rule_id || 'none'}`] || 0) + 1;
  }

  const applied = {};
  const failures = [];
  if (apply) {
    for (const { state, observation, at, values } of planned) {
      try {
        const evaluated = await evaluateAndPersistStreetlightHeartbeat(values, { now: at, reevaluateStored: true });
        const persisted = evaluated.streetlight_v2 || {};
        // The stored lantern state (health beside the operating state), which
        // a re-evaluation of a stored reading does not write by itself.
        await recordHeartbeatState({
          identityKey: persisted.state?.identity_key || state.identity_key,
          nodeId: observation.node_id || state.node_id || null,
          canonical: observation,
          decision: persisted.decision,
          ruleState: persisted.state,
        });
        const key = persisted.state?.active_rule_id || 'none';
        applied[key] = (applied[key] || 0) + 1;
      } catch (error) {
        failures.push(`${state.identity_key}: ${error?.message || error}`);
      }
    }
  }

  console.log(JSON.stringify({
    mode: apply ? 'apply' : 'dry_run',
    open_r08: states.length,
    to_regrade: planned.length,
    lanterns: planned.map(({ state }) => state.identity_key).sort(),
    unchanged: skipped,
    ...(apply ? { applied_active_rule: applied, failures: failures.slice(0, 20), failure_count: failures.length } : {}),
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
