import { Op, QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import CanonicalNodeObservation from '../models/CanonicalNodeObservation.js';
import DeviceAlert from '../models/DeviceAlert.js';
import SelmosNodeStatus from '../models/SelmosNodeStatus.js';
import StreetlightRuleEvent from '../models/StreetlightRuleEvent.js';
import StreetlightRuleState from '../models/StreetlightRuleState.js';
import {
  normalizeSelmosObservation,
  streetlightConfigForSource,
} from './streetlightRuleEngineV2.js';
import {
  RULE_CATALOG,
  classifyStreetlight,
  reduceStreetlightLifecycle,
} from './streetlightRuleEngine.js';
import { SELMOS_SOURCE_TIMEZONE_OFFSET } from './selmosService.js';

const ACTIVE_LANTERN_RULES = Object.freeze(['R08', 'R09']);
const RECOVERY_RULE_BY_ACTIVE_RULE = Object.freeze({ R08: 'R02', R09: 'R03' });

const normalizeIdentity = (value) =>
  String(value || '')
    .trim()
    .toUpperCase();

const increment = (target, key) => {
  const normalized = String(key || 'UNKNOWN');
  target[normalized] = Number(target[normalized] || 0) + 1;
};

const asIso = (value) => {
  const timestamp = new Date(value || 0).getTime();
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
};

function recoveryCommand(activeRuleId) {
  return activeRuleId === 'R09' ? 'DIM' : 'ON';
}

function observationPayload(row = {}) {
  return row.canonical_payload && typeof row.canonical_payload === 'object'
    ? row.canonical_payload
    : {};
}

export function buildStoredSelmosRecoveryObservation(row = {}, state = {}) {
  const receivedAt = row.raw_synced_at || row.last_synced_at || row.updated_at || new Date();
  const rawPayload =
    row.raw_payload && typeof row.raw_payload === 'object' && !Array.isArray(row.raw_payload)
      ? row.raw_payload
      : {};
  const canonical = normalizeSelmosObservation(
    {
      ...row,
      raw_payload: rawPayload,
    },
    {
      sourceTimezoneOffset: SELMOS_SOURCE_TIMEZONE_OFFSET,
      receivedAt,
      dimCtrlIsPercent: false,
      commandSemanticsConfirmed: false,
    },
  );
  const identityKey = normalizeIdentity(state.identity_key || row.node_id);
  return {
    id: null,
    identity_key: identityKey,
    node_id: row.node_id || state.node_id || identityKey,
    data_source: canonical.data_source || 'SELMOS_DB',
    source_timestamp: canonical.source_timestamp,
    received_at: canonical.received_at,
    message_id: canonical.message_id || null,
    parse_ok: canonical.parse_ok === true,
    parse_errors: canonical.parse_errors || [],
    normalizer_version: canonical.schema_version,
    canonical_payload: canonical,
    raw_payload: rawPayload,
    reconciliation_source: 'selmos_node_status_raw_snapshot',
  };
}

function recoveryContext(activeRuleId, observation, options = {}) {
  const effectiveCommand = recoveryCommand(activeRuleId);
  const sourceContext = observation.source_context || {};
  return {
    now: options.now || observation.received_at,
    command_result: {
      effective_command: effectiveCommand,
      source: 'lantern_recovery_reconciliation',
      deterministic: true,
      evidence: {
        active_rule_id: activeRuleId,
        required_recovery_rule_id: RECOVERY_RULE_BY_ACTIVE_RULE[activeRuleId],
      },
    },
    gps_time_valid: Number(observation.gps_timefix) > 0,
    on_envelope: sourceContext.on_envelope,
    dim_envelope: sourceContext.dim_envelope,
  };
}

export function evaluateLanternRecoveryObservation(state = {}, observationRow = {}, options = {}) {
  const activeRuleId = String(state.active_rule_id || '').toUpperCase();
  const requiredRuleId = RECOVERY_RULE_BY_ACTIVE_RULE[activeRuleId];
  if (!requiredRuleId || String(state.status || '').toUpperCase() !== 'ACTIVE') {
    return { eligible: false, reason: 'state_not_active_lantern_fault' };
  }

  const observation = {
    ...observationPayload(observationRow),
    data_source: observationRow.data_source || observationPayload(observationRow).data_source,
    source_timestamp: asIso(
      observationRow.source_timestamp || observationPayload(observationRow).source_timestamp,
    ),
    received_at: asIso(
      observationRow.received_at || observationPayload(observationRow).received_at,
    ),
  };
  const sourceTimestampMs = new Date(observation.source_timestamp || 0).getTime();
  const previousTimestampMs = new Date(state.last_source_timestamp || 0).getTime();
  if (!Number.isFinite(sourceTimestampMs) || sourceTimestampMs <= previousTimestampMs) {
    return { eligible: false, reason: 'not_newer_than_state' };
  }

  const config = streetlightConfigForSource(observation.data_source, options.config || {});
  const decision = classifyStreetlight(
    observation,
    recoveryContext(activeRuleId, observation, options),
    config,
  );
  if (!decision.quality?.classifiable) {
    return { eligible: false, reason: decision.quality?.reason || 'not_classifiable', decision };
  }
  if (decision.primary_rule_id !== requiredRuleId) {
    return {
      eligible: false,
      reason: 'recovery_rule_mismatch',
      required_rule_id: requiredRuleId,
      observed_rule_id: decision.primary_rule_id || null,
      decision,
    };
  }

  const transition = reduceStreetlightLifecycle(state, decision, config);
  return {
    eligible: transition.action === 'resolved',
    reason: transition.action === 'resolved' ? 'eligible' : transition.action,
    required_rule_id: requiredRuleId,
    decision,
    transition,
    config,
  };
}

export function planLanternRecoveryObservations(state, observations = []) {
  if (!observations.length) return { proposal: null, reason: 'no_newer_observation' };
  const activeRuleId = state.active_rule_id;
  const requiredRuleId = RECOVERY_RULE_BY_ACTIVE_RULE[activeRuleId];
  let workingState = { ...state };
  let recovery = null;
  let finalEvaluation = null;
  let lastReason = 'no_qualifying_recovery';
  for (const observation of observations) {
    const payload = {
      ...observationPayload(observation),
      data_source: observation.data_source || observationPayload(observation).data_source,
      source_timestamp: asIso(
        observation.source_timestamp || observationPayload(observation).source_timestamp,
      ),
      received_at: asIso(observation.received_at || observationPayload(observation).received_at),
    };
    const sourceTimestampMs = new Date(payload.source_timestamp || 0).getTime();
    const previousTimestampMs = new Date(workingState.last_source_timestamp || 0).getTime();
    if (!Number.isFinite(sourceTimestampMs) || sourceTimestampMs <= previousTimestampMs) {
      lastReason = 'not_newer_than_state';
      continue;
    }
    const config = streetlightConfigForSource(payload.data_source);
    const decision = classifyStreetlight(payload, recoveryContext(activeRuleId, payload), config);
    if (!decision.quality?.classifiable) {
      lastReason = decision.quality?.reason || 'not_classifiable';
      continue;
    }
    const transition = reduceStreetlightLifecycle(workingState, decision, config);
    finalEvaluation = { observation, decision, transition, config };
    if (
      !recovery &&
      workingState.active_rule_id === activeRuleId &&
      decision.primary_rule_id === requiredRuleId &&
      transition.action === 'resolved'
    ) {
      recovery = finalEvaluation;
    }
    workingState = { ...workingState, ...transition };
    lastReason =
      decision.primary_rule_id === requiredRuleId ? transition.action : 'recovery_rule_mismatch';
  }
  if (!recovery) return { proposal: null, reason: lastReason };
  if (workingState.active_rule_id) {
    return { proposal: null, reason: `later_active_rule_${workingState.active_rule_id}` };
  }
  return {
    proposal: {
      state,
      observation: recovery.observation,
      observations,
      required_rule_id: requiredRuleId,
      recovery,
      final: finalEvaluation,
      final_state: workingState,
    },
    reason: 'eligible',
  };
}

async function loadActiveLanternStates({ identityKeys = [], limit = null } = {}) {
  const normalizedKeys = identityKeys.map(normalizeIdentity).filter(Boolean);
  return StreetlightRuleState.findAll({
    where: {
      status: 'ACTIVE',
      active_rule_id: { [Op.in]: ACTIVE_LANTERN_RULES },
      ...(normalizedKeys.length ? { identity_key: { [Op.in]: normalizedKeys } } : {}),
    },
    order: [['identity_key', 'ASC']],
    ...(Number.isInteger(limit) && limit > 0 ? { limit } : {}),
    raw: true,
  });
}

async function loadNewerObservations(states = []) {
  if (!states.length) return new Map();
  const identities = states.map((state) => state.identity_key);
  const rows = await sequelize.query(
    `
    SELECT o.*
    FROM canonical_node_observations o
    JOIN streetlight_rule_states s ON s.identity_key = o.identity_key
    WHERE s.identity_key IN (:identities)
      AND s.status = 'ACTIVE'
      AND s.active_rule_id IN ('R08', 'R09')
      AND o.source_timestamp > s.last_source_timestamp
    ORDER BY o.identity_key ASC, o.source_timestamp ASC, o.id ASC
  `,
    {
      replacements: { identities },
      type: QueryTypes.SELECT,
    },
  );
  const byIdentity = new Map();
  for (const row of rows) {
    const key = normalizeIdentity(row.identity_key);
    if (!byIdentity.has(key)) byIdentity.set(key, []);
    byIdentity.get(key).push(row);
  }
  return byIdentity;
}

async function appendNewerStoredSelmosObservations(states = [], byIdentity = new Map()) {
  if (!states.length) return byIdentity;
  const stateByIdentity = new Map();
  const identities = [];
  for (const state of states) {
    for (const value of [state.identity_key, state.node_id]) {
      const key = normalizeIdentity(value);
      if (!key) continue;
      stateByIdentity.set(key, state);
      identities.push(key);
    }
  }
  if (!identities.length) return byIdentity;
  const rows = await SelmosNodeStatus.findAll({
    where: {
      node_id: { [Op.in]: [...new Set(identities)] },
      raw_reported_at: { [Op.not]: null },
    },
    raw: true,
  });
  for (const row of rows) {
    const state = stateByIdentity.get(normalizeIdentity(row.node_id));
    if (!state) continue;
    const observation = buildStoredSelmosRecoveryObservation(row, state);
    const sourceMs = new Date(observation.source_timestamp || 0).getTime();
    const previousMs = new Date(state.last_source_timestamp || 0).getTime();
    if (!Number.isFinite(sourceMs) || sourceMs <= previousMs) continue;
    const key = normalizeIdentity(state.identity_key);
    const existing = byIdentity.get(key) || [];
    const alreadyCanonical = existing.some(
      (candidate) =>
        String(candidate.data_source || '') === observation.data_source &&
        new Date(candidate.source_timestamp || 0).getTime() === sourceMs &&
        String(candidate.message_id || '') === String(observation.message_id || ''),
    );
    if (!alreadyCanonical) existing.push(observation);
    existing.sort(
      (left, right) =>
        new Date(left.source_timestamp || 0).getTime() -
          new Date(right.source_timestamp || 0).getTime() ||
        Number(left.id || Number.MAX_SAFE_INTEGER) - Number(right.id || Number.MAX_SAFE_INTEGER),
    );
    byIdentity.set(key, existing);
  }
  return byIdentity;
}

async function loadMetadata(states = []) {
  const identities = [
    ...new Set(
      states
        .flatMap((state) => [state.identity_key, state.node_id])
        .map(normalizeIdentity)
        .filter(Boolean),
    ),
  ];
  if (!identities.length) return new Map();
  const rows = await SelmosNodeStatus.findAll({
    attributes: ['node_id', 'parliament', 'street_code'],
    where: { node_id: { [Op.in]: identities } },
    raw: true,
  });
  return new Map(rows.map((row) => [normalizeIdentity(row.node_id), row]));
}

function lifecycleDecision(decision, transition) {
  const activeRuleId = transition.active_rule_id || null;
  const activeRule = activeRuleId ? RULE_CATALOG[activeRuleId] : null;
  return {
    ...decision,
    lifecycle_status: transition.status,
    lifecycle_action: transition.action,
    active_rule_id: activeRuleId,
    confirmed: Boolean(activeRuleId),
    lantern_faulty: ['R08', 'R09'].includes(activeRuleId),
    active_rule: activeRule ? { rule_id: activeRuleId, ...activeRule } : null,
    reconciliation: {
      type: 'global_lantern_recovery',
      observation_id: transition.observation_id || null,
    },
  };
}

async function applyProposal(proposal) {
  return sequelize.transaction(async (transaction) => {
    const current = await StreetlightRuleState.findByPk(proposal.state.identity_key, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!current) return { applied: false, reason: 'state_missing' };
    const currentValues = current.get({ plain: true });
    if (
      currentValues.status !== 'ACTIVE' ||
      currentValues.active_rule_id !== proposal.state.active_rule_id
    ) {
      return { applied: false, reason: 'state_changed' };
    }

    const observations = [];
    for (const proposedObservation of proposal.observations) {
      let observation = proposedObservation.id
        ? await CanonicalNodeObservation.findByPk(proposedObservation.id, { transaction })
        : null;
      if (
        !observation &&
        proposedObservation.reconciliation_source === 'selmos_node_status_raw_snapshot'
      ) {
        const payload = observationPayload(proposedObservation);
        observation = await CanonicalNodeObservation.findOne({
          where: {
            identity_key: currentValues.identity_key,
            data_source: proposedObservation.data_source,
            source_timestamp: proposedObservation.source_timestamp,
            message_id:
              proposedObservation.message_id == null
                ? { [Op.is]: null }
                : proposedObservation.message_id,
          },
          transaction,
        });
        if (!observation) {
          observation = await CanonicalNodeObservation.create(
            {
              identity_key: currentValues.identity_key,
              node_id: proposedObservation.node_id || currentValues.node_id,
              data_source: proposedObservation.data_source,
              source_timestamp: proposedObservation.source_timestamp,
              received_at: proposedObservation.received_at,
              message_id: proposedObservation.message_id || null,
              parse_ok: proposedObservation.parse_ok === true,
              parse_errors: proposedObservation.parse_errors || [],
              normalizer_version: proposedObservation.normalizer_version,
              canonical_payload: payload,
              raw_payload: proposedObservation.raw_payload || payload.raw_input || null,
              raw_text: null,
            },
            { transaction },
          );
        }
      }
      if (!observation) return { applied: false, reason: 'observation_missing' };
      observations.push(observation);
    }
    observations.sort(
      (left, right) =>
        new Date(left.source_timestamp || 0).getTime() -
          new Date(right.source_timestamp || 0).getTime() || Number(left.id) - Number(right.id),
    );
    const replayed = planLanternRecoveryObservations(
      currentValues,
      observations.map((observation) => observation.get({ plain: true })),
    );
    if (!replayed.proposal) return { applied: false, reason: replayed.reason };
    const recovery = replayed.proposal.recovery;
    const final = replayed.proposal.final;
    const finalState = replayed.proposal.final_state;
    const recoveryObservation = recovery.observation;
    const finalObservation = final.observation;

    const occurredAt = new Date(recovery.decision.evaluated_at);
    const recoveryTransition = {
      ...recovery.transition,
      observation_id: recoveryObservation.id,
    };
    const recoveryDecision = lifecycleDecision(recovery.decision, recoveryTransition);
    const finalTransition = {
      ...final.transition,
      observation_id: finalObservation.id,
    };
    const finalDecision = lifecycleDecision(final.decision, finalTransition);
    await StreetlightRuleEvent.create(
      {
        identity_key: currentValues.identity_key,
        node_id: recoveryObservation.node_id || currentValues.node_id,
        data_source: recoveryObservation.data_source,
        rule_id: currentValues.active_rule_id,
        transition: 'RESOLVED',
        occurred_at: occurredAt,
        source_timestamp: recoveryObservation.source_timestamp,
        rule_version: recovery.decision.engine_version,
        config_version: recovery.decision.config_version,
        evidence: recoveryDecision,
        observation_id: recoveryObservation.id,
      },
      { transaction },
    );

    await current.update(
      {
        data_source: finalObservation.data_source || currentValues.data_source,
        active_rule_id: null,
        status: finalState.status,
        candidate_rule_id: null,
        candidate_count: 0,
        clear_count: 0,
        first_active_at: null,
        last_source_timestamp: finalState.last_source_timestamp,
        last_evaluated_at: finalState.last_evaluated_at,
        rule_version: final.decision.engine_version,
        config_version: final.decision.config_version,
        latest_decision: finalDecision,
      },
      { transaction },
    );

    const alertKey = `streetlight:v2:${currentValues.identity_key}:${currentValues.active_rule_id}`;
    const alerts = await DeviceAlert.findAll({
      where: {
        alert_key: alertKey,
        status: { [Op.in]: ['active', 'acknowledged'] },
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    const resolvedAt = new Date();
    for (const alert of alerts) {
      await alert.update(
        {
          status: 'resolved',
          state: 'cleared',
          alarm: false,
          resolved_at: resolvedAt,
          resolved_by: 'streetlight_v2_reconciliation',
          latest_payload: {
            ...(alert.latest_payload || {}),
            resolution_reason: 'healthy_lantern_observation',
            recovery_rule_id: recovery.decision.primary_rule_id,
            recovery_observation_id: recoveryObservation.id,
            reconciled_at: resolvedAt.toISOString(),
          },
        },
        { transaction },
      );
    }

    return {
      applied: true,
      identity_key: currentValues.identity_key,
      resolved_rule_id: currentValues.active_rule_id,
      recovery_rule_id: recovery.decision.primary_rule_id,
      observation_id: recoveryObservation.id,
      resolved_alerts: alerts.length,
    };
  });
}

function proposalItem(proposal, metadata) {
  return {
    identity_key: proposal.state.identity_key,
    node_id: proposal.state.node_id,
    group_id: proposal.state.group_id || metadata?.street_code || 'UNKNOWN',
    parliament: metadata?.parliament || 'UNKNOWN',
    active_rule_id: proposal.state.active_rule_id,
    recovery_rule_id: proposal.required_rule_id,
    observation_id: proposal.observation.id,
    observation_source: proposal.observation.reconciliation_source || 'canonical_node_observations',
    data_source: proposal.observation.data_source,
    source_timestamp: asIso(proposal.observation.source_timestamp),
    received_at: asIso(proposal.observation.received_at),
  };
}

export async function reconcileActiveLanternFaults({
  apply = false,
  identityKeys = [],
  limit = null,
  sampleLimit = 100,
} = {}) {
  const states = await loadActiveLanternStates({ identityKeys, limit });
  const observationsByIdentity = await loadNewerObservations(states);
  const [, metadataByIdentity] = await Promise.all([
    appendNewerStoredSelmosObservations(states, observationsByIdentity),
    loadMetadata(states),
  ]);
  const beforeByRule = {};
  const proposedByRule = {};
  const proposedByParliament = {};
  const proposedByGroup = {};
  const skippedByReason = {};
  const proposals = [];

  for (const state of states) {
    increment(beforeByRule, state.active_rule_id);
    const planned = planLanternRecoveryObservations(
      state,
      observationsByIdentity.get(normalizeIdentity(state.identity_key)) || [],
    );
    if (!planned.proposal) {
      increment(skippedByReason, planned.reason);
      continue;
    }
    const metadata = metadataByIdentity.get(normalizeIdentity(state.node_id || state.identity_key));
    const item = proposalItem(planned.proposal, metadata);
    planned.proposal.item = item;
    proposals.push(planned.proposal);
    increment(proposedByRule, item.active_rule_id);
    increment(proposedByParliament, item.parliament);
    increment(proposedByGroup, item.group_id);
  }

  const applyResults = [];
  if (apply) {
    for (const proposal of proposals) {
      applyResults.push(await applyProposal(proposal));
    }
  }
  const applied = applyResults.filter((result) => result.applied);
  const applySkippedByReason = {};
  applyResults
    .filter((result) => !result.applied)
    .forEach((result) => increment(applySkippedByReason, result.reason));

  const afterStates = apply ? await loadActiveLanternStates({ identityKeys, limit: null }) : [];
  const afterByRule = {};
  afterStates.forEach((state) => increment(afterByRule, state.active_rule_id));

  return {
    mode: apply ? 'apply' : 'dry_run',
    scanned_active_lantern_faults: states.length,
    before_by_rule: beforeByRule,
    proposed_resolutions: proposals.length,
    proposed_by_rule: proposedByRule,
    proposed_by_parliament: proposedByParliament,
    proposed_by_group: proposedByGroup,
    skipped_by_reason: skippedByReason,
    applied_resolutions: applied.length,
    resolved_alerts: applied.reduce((sum, result) => sum + Number(result.resolved_alerts || 0), 0),
    apply_skipped_by_reason: applySkippedByReason,
    ...(apply ? { after_by_rule: afterByRule } : {}),
    sample: proposals.slice(0, sampleLimit).map((proposal) => proposal.item),
    sample_truncated: proposals.length > sampleLimit,
  };
}
