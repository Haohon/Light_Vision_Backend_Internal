/*
 * One-off: classify the readings the rule engine held as `heartbeat_stale`
 * only because our Kafka consumer reached them late.
 *
 * Until 2026-10-19 the engine measured a canonical reading's age at the moment
 * our consumer handled it. From 18 Oct the consumer ran hours behind at night,
 * so nearly every reading was held and never classified (6A33's 19:02:30 E2
 * reached Kafka at 19:02:35 and us at 19:14:42: no R12, no supply loss). The
 * engine now judges a reading as of its arrival in Kafka (evaluationClock), but
 * a lantern that has gone silent since -- as one that lost power does -- sends
 * nothing more to correct it.
 *
 * This takes every canonical lantern whose newest evaluation was such a held
 * reading, newer than the last reading the engine applied, and evaluates that
 * stored reading again as of its arrival in Kafka, through the live path a
 * heartbeat takes (rule state, rule events, alerts, then the stored lantern
 * state). A reading that was already stale when it reached Kafka stays held.
 *
 * 22 Oct: the same for readings held for a stamp a second or two ahead of our
 * clock (D1A8's 19:27:30 power-up reached us at 19:27:28.6 and never cleared
 * its R12). The engine now allows clockAheadToleranceSeconds; run this after
 * any fix to the engine's quality gate.
 *
 *   node reevaluateHeldLateReadings.js                 dry run
 *   node reevaluateHeldLateReadings.js --apply
 *   node reevaluateHeldLateReadings.js --identity 6A33 --apply
 */
import { Op } from 'sequelize';
import sequelize from './src/config/db.js';
import CanonicalNodeObservation from './src/models/CanonicalNodeObservation.js';
import StreetlightRuleState from './src/models/StreetlightRuleState.js';
import {
  evaluationClock,
  streetlightConfigForSource,
} from './src/services/streetlightRuleEngineV2.js';
// The preview runs the engine the live path runs (the workbook since 21 Oct).
import { classifyStreetlight } from './src/services/streetlightRuleEngine.js';
import { evaluateAndPersistStreetlightHeartbeat } from './src/services/streetlightLiveEvaluationService.js';
import { recordHeartbeatState } from './src/services/lanternStateService.js';

const SOURCE = 'CANONICAL_HEARTBEAT_V1';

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
      data_source: SOURCE,
      [Op.and]: [sequelize.literal(`latest_decision->'quality'->>'reason' = 'heartbeat_stale'`)],
      ...(identityKeys.length ? { identity_key: identityKeys } : {}),
    },
    raw: true,
  });

  const outcomes = {};
  const planned = [];
  for (const state of states) {
    const decision = state.latest_decision || {};
    const heldMs = Date.parse(decision.source_timestamp || '');
    const appliedMs = Date.parse(state.last_source_timestamp || '');
    if (!Number.isFinite(heldMs)) {
      increment(outcomes, 'no_held_reading');
      continue;
    }
    if (Number.isFinite(appliedMs) && heldMs <= appliedMs) {
      increment(outcomes, 'older_than_applied');
      continue;
    }
    const stored = await CanonicalNodeObservation.findOne({
      where: { identity_key: state.identity_key, data_source: SOURCE, source_timestamp: decision.source_timestamp },
      order: [['id', 'DESC']],
      raw: true,
    });
    if (!stored?.canonical_payload) {
      increment(outcomes, 'reading_not_stored');
      continue;
    }
    const observation = stored.canonical_payload;
    // As of its arrival in Kafka: what the live path now does.
    const at = evaluationClock(observation, new Date());
    const commandResult = decision.command_evidence?.effective_command
      ? decision.command_evidence
      : { effective_command: decision.effective_command || 'UNKNOWN' };
    const rerun = classifyStreetlight(observation, {
      now: at,
      command_result: commandResult,
      expected_on: state.expected_on,
    }, streetlightConfigForSource(SOURCE));
    const result = rerun.quality?.classifiable ? rerun.primary_rule_id || 'unmatched' : `held_${rerun.quality?.reason}`;
    increment(outcomes, result);
    if (rerun.quality?.classifiable) planned.push({ state, observation, at, preview: result });
  }

  const applied = {};
  const failures = [];
  if (apply) {
    for (const { state, observation, at } of planned) {
      try {
        const evaluated = await evaluateAndPersistStreetlightHeartbeat({
          canonical_v2: observation,
          data_source: SOURCE,
          lantern_id: state.identity_key,
          node_id: state.node_id || observation.node_id,
          eui64: observation.eui64 || null,
          group_id: state.group_id || null,
        }, { now: at, reevaluateStored: true });
        // The stored lantern state (health beside the operating state), which
        // a re-evaluation of a stored reading does not write by itself.
        const persisted = evaluated.streetlight_v2 || {};
        await recordHeartbeatState({
          identityKey: persisted.state?.identity_key || state.identity_key,
          nodeId: observation.node_id || state.node_id || null,
          canonical: observation,
          decision: persisted.decision,
          ruleState: persisted.state,
        });
        increment(applied, persisted.state?.active_rule_id || 'none');
      } catch (error) {
        failures.push(`${state.identity_key}: ${error?.message || error}`);
      }
    }
  }

  console.log(JSON.stringify({
    mode: apply ? 'apply' : 'dry_run',
    scanned_held: states.length,
    rerun_result: outcomes,
    to_reevaluate: planned.length,
    r12: planned.filter((row) => row.preview === 'R12').map(({ state }) => state.identity_key).slice(0, 40),
    // Each lantern: the rule standing now -> what its held reading says.
    lanterns: planned.slice(0, 60).map(({ state, observation, preview }) => (
      `${state.identity_key} ${state.active_rule_id || '-'} -> ${preview} (${observation.ack_code_label || '?'} ${observation.source_timestamp})`
    )),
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
