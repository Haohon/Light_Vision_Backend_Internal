/*
 * One-off: move latched R08 lantern faults to R18 where the reading behind
 * them shows the node holding the lamp OFF (commanded ON, dark, on_ctrl 0,
 * dim_ctrl 0, off_ctrl 1).
 *
 * A latched fault is only re-classified when its lantern sends a NEW reading,
 * so after R18 was added the existing R08 latches would otherwise stand until
 * each lantern next reports -- for a silent one, indefinitely. This takes each
 * ACTIVE R08 lantern's latest stored reading and evaluates it again, as of that
 * reading's own time, through the same live path a heartbeat takes (state,
 * rule events, alerts). Only lanterns that come out R18 are written; any other
 * result is left for the lantern's next reading to settle.
 *
 *   node reclassifyR08NodeHeldOff.js                 dry run
 *   node reclassifyR08NodeHeldOff.js --apply
 *   node reclassifyR08NodeHeldOff.js --identity 984B,9D7F --apply
 */
import sequelize from './src/config/db.js';
import CanonicalNodeObservation from './src/models/CanonicalNodeObservation.js';
import StreetlightRuleState from './src/models/StreetlightRuleState.js';
import {
  classifyStreetlightV2,
  streetlightConfigForSource,
} from './src/services/streetlightRuleEngineV2.js';
import { evaluateAndPersistStreetlightHeartbeat } from './src/services/streetlightLiveEvaluationService.js';

const argument = (name) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
};
const apply = process.argv.includes('--apply');
const identityKeys = String(argument('identity') || '')
  .split(',').map((value) => value.trim().toUpperCase()).filter(Boolean);

const increment = (counts, key) => { counts[key] = (counts[key] || 0) + 1; };

async function main() {
  const states = await StreetlightRuleState.findAll({
    where: {
      status: 'ACTIVE',
      active_rule_id: 'R08',
      ...(identityKeys.length ? { identity_key: identityKeys } : {}),
    },
    raw: true,
  });

  const outcomes = {};
  const planned = [];
  for (const state of states) {
    const decision = state.latest_decision || {};
    if (!decision.source_timestamp || !decision.data_source) {
      increment(outcomes, 'no_latest_reading');
      continue;
    }
    const stored = await CanonicalNodeObservation.findOne({
      where: {
        identity_key: state.identity_key,
        data_source: decision.data_source,
        source_timestamp: decision.source_timestamp,
      },
      order: [['id', 'DESC']],
      raw: true,
    });
    if (!stored?.canonical_payload) {
      increment(outcomes, 'reading_not_stored');
      continue;
    }
    const observation = stored.canonical_payload;
    // As of the reading itself, so its quality is judged the way it would have
    // been had it been evaluated on arrival.
    const at = new Date(Date.parse(observation.source_timestamp) + 1000);
    const commandResult = decision.command_evidence?.effective_command
      ? decision.command_evidence
      : { effective_command: decision.effective_command || 'UNKNOWN' };
    const rerun = classifyStreetlightV2(observation, {
      now: at,
      command_result: commandResult,
      expected_on: state.expected_on,
    }, streetlightConfigForSource(observation.data_source));
    const result = rerun.quality?.classifiable ? rerun.primary_rule_id || 'unmatched' : 'not_classifiable';
    increment(outcomes, result);
    if (result === 'R18') planned.push({ state, observation, at });
  }

  const applied = {};
  const failures = [];
  if (apply) {
    for (const { state, observation, at } of planned) {
      try {
        const evaluated = await evaluateAndPersistStreetlightHeartbeat({
          canonical_v2: observation,
          data_source: observation.data_source,
          lantern_id: state.identity_key,
          node_id: state.node_id || observation.node_id,
          group_id: state.group_id || null,
        }, { now: at, reevaluateStored: true });
        increment(applied, evaluated.rule_id || 'none');
      } catch (error) {
        failures.push(`${state.identity_key}: ${error?.message || error}`);
      }
    }
  }

  console.log(JSON.stringify({
    mode: apply ? 'apply' : 'dry_run',
    scanned_active_r08: states.length,
    rerun_result: outcomes,
    would_move_to_r18: planned.length,
    sample: planned.slice(0, 15).map(({ state }) => state.identity_key),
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
    // The live evaluation service's imports open connections of their own
    // (MQTT, sockets) that would otherwise keep a finished run alive.
    process.exit(process.exitCode ?? 0);
  });
