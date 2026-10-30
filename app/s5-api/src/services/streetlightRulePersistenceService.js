import { Op } from 'sequelize';
import sequelize from '../config/db.js';
import CanonicalNodeObservation from '../models/CanonicalNodeObservation.js';
import StreetlightRuleEvent from '../models/StreetlightRuleEvent.js';
import StreetlightRuleState from '../models/StreetlightRuleState.js';
import {
  LANTERN_FAULT_RULE_IDS,
  RULE_CATALOG,
  classifyStreetlight,
  isCurrentRuleset,
  reduceStreetlightLifecycle,
} from './streetlightRuleEngine.js';
import { holdsFault, rebuildRuleState } from './rulesetReconciliationService.js';

const identityFor = (observation = {}, context = {}) =>
  String(context.identity_key || context.lantern_id || observation.node_id || '')
    .trim()
    .toUpperCase();

function observationRecord(identityKey, observation) {
  const rawIsObject =
    observation.raw_input &&
    typeof observation.raw_input === 'object' &&
    !Array.isArray(observation.raw_input);
  return {
    identity_key: identityKey,
    node_id: observation.node_id || null,
    data_source: observation.data_source,
    source_timestamp: observation.source_timestamp || null,
    received_at: observation.received_at || new Date(),
    message_id: observation.message_id || null,
    parse_ok: observation.parse_ok === true,
    parse_errors: observation.parse_errors || [],
    normalizer_version: observation.schema_version,
    canonical_payload: observation,
    raw_payload: rawIsObject ? observation.raw_input : null,
    raw_text: rawIsObject ? null : String(observation.raw_input ?? ''),
  };
}

async function findExistingObservation(identityKey, observation, transaction) {
  if (!observation.source_timestamp) return null;
  const where = {
    identity_key: identityKey,
    data_source: observation.data_source,
    source_timestamp: observation.source_timestamp,
    message_id: observation.message_id == null ? { [Op.is]: null } : observation.message_id,
  };
  // A device-reported source_timestamp is not always unique to one physical
  // reading: node 9194 sent an all-zero glitch sample and, ~24 minutes later,
  // its real 238 V recovery reading, both stamped source_timestamp 00:19:13.
  // With no message_id to disambiguate them, matching on source_timestamp
  // alone treated the second, distinct reading as "already stored" -- so it
  // was silently discarded before ever reaching rule evaluation, and the
  // fault the first (bad) sample had latched never got a chance to clear.
  // Only collapse same-timestamp rows when the raw payload also matches,
  // i.e. this really is the same physical transmission arriving twice.
  if (observation.message_id == null) {
    const rawIsObject =
      observation.raw_input &&
      typeof observation.raw_input === 'object' &&
      !Array.isArray(observation.raw_input);
    where[rawIsObject ? 'raw_payload' : 'raw_text'] = rawIsObject
      ? observation.raw_input
      : String(observation.raw_input ?? '');
  }
  return CanonicalNodeObservation.findOne({ where, transaction });
}

export function activeDecision(decision, transition) {
  const activeRuleId = transition.active_rule_id || null;
  const activeRule = activeRuleId ? RULE_CATALOG[activeRuleId] : null;
  return {
    ...decision,
    lifecycle_status: transition.status,
    lifecycle_action: transition.action,
    active_rule_id: activeRuleId,
    confirmed: activeRuleId !== null,
    lantern_faulty: LANTERN_FAULT_RULE_IDS.includes(activeRuleId),
    active_rule: activeRule ? { rule_id: activeRuleId, ...activeRule } : null,
    // The workbook's coexisting faults and per-rule latches: the next reading
    // of this lantern resumes from them (streetlightRuleEngine).
    secondary_rule_ids: transition.secondary_rule_ids ?? [],
    workbook_lifecycle: transition.workbook_lifecycle ?? null,
  };
}

const heldLifecycleActions = new Set([
  'duplicate_held',
  'out_of_order_held',
  'quality_held',
  'recovery_mismatch_held',
]);

function normalRuleId(state = {}) {
  if (state.active_rule_id) return null;
  const ruleId = state.latest_decision?.primary_rule_id || null;
  return ruleId && RULE_CATALOG[ruleId]?.health === 'NORMAL' ? ruleId : null;
}

export function describeStreetlightClassificationChange(
  previous = {},
  transition = {},
  decision = {},
) {
  if (heldLifecycleActions.has(transition.action)) return null;

  const before = {
    active_rule_id: previous.active_rule_id || null,
    candidate_rule_id: previous.candidate_rule_id || null,
    lifecycle_status: previous.status || 'NORMAL',
    normal_rule_id: normalRuleId(previous),
  };
  const afterState = {
    active_rule_id: transition.active_rule_id || null,
    latest_decision: decision,
  };
  const after = {
    active_rule_id: transition.active_rule_id || null,
    candidate_rule_id: transition.candidate_rule_id || null,
    lifecycle_status: transition.status || before.lifecycle_status,
    normal_rule_id: normalRuleId(afterState),
  };
  const changed = Object.keys(before).some((key) => before[key] !== after[key]);
  return changed ? { before, after } : null;
}

async function appendTransitionEvents({
  identityKey,
  observation,
  observationId,
  decision,
  previous,
  transition,
  transaction,
}) {
  // When the reading reached us, so a fault worked through from a backlog is
  // filed in the hour it happened (rule engine's evaluationClock).
  const occurredAt = decision.as_of || decision.evaluated_at || new Date();
  const common = {
    identity_key: identityKey,
    node_id: observation.node_id || null,
    data_source: observation.data_source || null,
    occurred_at: occurredAt,
    source_timestamp: observation.source_timestamp || null,
    rule_version: decision.engine_version,
    config_version: decision.config_version,
    evidence: decision,
    observation_id: observationId,
  };
  if (transition.action === 'replaced' && previous.active_rule_id) {
    await StreetlightRuleEvent.create(
      {
        ...common,
        rule_id: previous.active_rule_id,
        transition: 'RESOLVED_REPLACED',
      },
      { transaction },
    );
  }
  if (['activated', 'replaced'].includes(transition.action) && transition.active_rule_id) {
    await StreetlightRuleEvent.create(
      {
        ...common,
        rule_id: transition.active_rule_id,
        transition: 'ACTIVATED',
      },
      { transaction },
    );
  }
  if (transition.action === 'resolved' && previous.active_rule_id) {
    await StreetlightRuleEvent.create(
      {
        ...common,
        rule_id: previous.active_rule_id,
        transition: 'RESOLVED',
      },
      { transaction },
    );
  }
}

export async function evaluateAndPersistStreetlightV2(observation = {}, context = {}, config = {}) {
  const identityKey = identityFor(observation, context);
  if (!identityKey) throw new Error('Street-light V2 evaluation requires an identity');

  // A one-off re-classification of a reading that is already stored (see
  // reclassifyR08NodeHeldOff.js). It must find that reading, never store a
  // second copy of it.
  const reevaluateStored = context.reevaluate_stored === true;

  return sequelize.transaction(async (transaction) => {
    let storedObservation = await findExistingObservation(identityKey, observation, transaction);
    const duplicateObservation = Boolean(storedObservation);
    if (!storedObservation && reevaluateStored) {
      throw new Error(
        `reevaluate_stored: no stored observation for ${identityKey} at ${observation.source_timestamp}`,
      );
    }
    if (!storedObservation) {
      storedObservation = await CanonicalNodeObservation.create(
        observationRecord(identityKey, observation),
        { transaction },
      );
    }

    const decision = classifyStreetlight(observation, context, config);
    const [state, ruleStateCreated] = await StreetlightRuleState.findOrCreate({
      where: { identity_key: identityKey },
      defaults: {
        identity_key: identityKey,
        node_id: observation.node_id,
        data_source: observation.data_source,
      },
      transaction,
    });
    await state.reload({ transaction, lock: transaction.LOCK.UPDATE });
    // Never resume from latches an older ruleset raised (user, 22 Oct: the
    // new engine always on top). A lantern still holding faults from another
    // ruleset is first rebuilt by the current one from its stored readings --
    // the same rebuild the start-up reconciliation runs -- and this reading is
    // applied on top of that.
    if (
      !reevaluateStored &&
      !ruleStateCreated &&
      !isCurrentRuleset(state.rule_version) &&
      holdsFault(state.get({ plain: true }))
    ) {
      await rebuildRuleState(state, { transaction, now: new Date() });
      await state.reload({ transaction });
    }
    const previous = state.get({ plain: true });
    const engineChanged =
      duplicateObservation &&
      (reevaluateStored ||
        String(previous.rule_version || '') !== String(decision.engine_version || '') ||
        String(previous.config_version || '') !== String(decision.config_version || ''));
    const duplicateHeld = duplicateObservation && !engineChanged;
    // A physical observation stays idempotent within one ruleset. After a
    // ruleset deployment, evaluate that same evidence exactly once under the
    // new version so stale classifications do not survive until a device emits
    // a different timestamp.
    const lifecycleInput = engineChanged ? { ...previous, last_source_timestamp: null } : previous;
    const transition = duplicateHeld
      ? { ...previous, action: 'duplicate_held' }
      : reduceStreetlightLifecycle(lifecycleInput, decision, config);
    const classificationChange = describeStreetlightClassificationChange(
      previous,
      transition,
      decision,
    );

    if (!duplicateHeld) {
      await appendTransitionEvents({
        identityKey,
        observation,
        observationId: storedObservation.id,
        decision,
        previous,
        transition,
        transaction,
      });
      await state.update(
        {
          node_id: observation.node_id || state.node_id,
          group_id: context.group_id || state.group_id,
          expected_on: context.expected_on ?? state.expected_on,
          data_source: observation.data_source || state.data_source,
          active_rule_id: transition.active_rule_id || null,
          status: transition.status || state.status,
          candidate_rule_id: transition.candidate_rule_id || null,
          candidate_count: Number(transition.candidate_count || 0),
          clear_count: Number(transition.clear_count || 0),
          first_active_at: ['activated', 'replaced'].includes(transition.action)
            ? new Date(decision.as_of || decision.evaluated_at)
            : transition.action === 'resolved'
              ? null
              : state.first_active_at,
          last_source_timestamp: transition.last_source_timestamp || state.last_source_timestamp,
          last_evaluated_at: transition.last_evaluated_at || decision.evaluated_at,
          rule_version: transition.rule_version || decision.engine_version,
          config_version: transition.config_version || decision.config_version,
          latest_decision: activeDecision(decision, transition),
        },
        { transaction },
      );
    }

    return {
      observation_id: storedObservation.id,
      // The engine had never seen this identity: its first reading ever,
      // which is when a new node was first heard (lanternStateService).
      rule_state_created: ruleStateCreated === true,
      duplicate_observation: duplicateObservation,
      reclassified_for_ruleset_change: engineChanged,
      classification_changed: Boolean(classificationChange),
      classification_change: classificationChange,
      decision: activeDecision(decision, transition),
      state: { ...transition, identity_key: identityKey },
    };
  });
}

export async function getStreetlightV2State(identityKey) {
  const rawKey = String(identityKey || '').trim();
  if (!rawKey) return null;
  const upperKey = rawKey.toUpperCase();
  let state = await StreetlightRuleState.findByPk(upperKey, { raw: true });
  if (state) return state;
  state = await StreetlightRuleState.findOne({
    where: {
      [Op.or]: [
        { identity_key: rawKey },
        { identity_key: upperKey },
        { node_id: rawKey },
        { node_id: upperKey },
        { identity_key: { [Op.iLike]: rawKey } },
        { node_id: { [Op.iLike]: rawKey } },
      ],
    },
    raw: true,
  });
  return state || null;
}
