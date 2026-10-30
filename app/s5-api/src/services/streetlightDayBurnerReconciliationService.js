import { Op } from 'sequelize';
import sequelize from '../config/db.js';
import CanonicalNodeObservation from '../models/CanonicalNodeObservation.js';
import DeviceAlert from '../models/DeviceAlert.js';
import StreetlightRuleEvent from '../models/StreetlightRuleEvent.js';
import StreetlightRuleState from '../models/StreetlightRuleState.js';
import { deviceAlertToNotification } from './deviceAlertService.js';
import { invalidateLanternOverviewSnapshots } from './lanternOverviewRevisionService.js';
import { RULE_ENGINE_VERSION, classifyStreetlight } from './streetlightRuleEngine.js';

function commandResultFor(decision = {}) {
  const effectiveCommand = String(decision.effective_command || '').toUpperCase();
  if (!['OFF', 'ON', 'DIM'].includes(effectiveCommand)) return null;
  return {
    effective_command: effectiveCommand,
    source: 'r04_reconciliation',
    deterministic: true,
    evidence: decision.command_evidence || {},
  };
}

async function latestObservation(identityKey, transaction) {
  return CanonicalNodeObservation.findOne({
    where: { identity_key: identityKey },
    order: [
      ['source_timestamp', 'DESC NULLS LAST'],
      ['created_at', 'DESC'],
    ],
    transaction,
  });
}

async function resolveState(state, observation, decision, now, transaction, io) {
  const previousDecision = state.latest_decision || {};
  const evidence = {
    ...decision,
    lifecycle_status: 'RESOLVED',
    lifecycle_action: 'resolved_r04_reconciliation',
    active_rule_id: null,
    confirmed: false,
    lantern_faulty: false,
    resolution_reason: 'r04_reclassified_without_gps_or_relay_fault_evidence',
    reconciled_at: now.toISOString(),
  };
  await StreetlightRuleEvent.create(
    {
      identity_key: state.identity_key,
      node_id: state.node_id,
      data_source: state.data_source,
      rule_id: 'R04',
      transition: 'RESOLVED',
      occurred_at: now,
      source_timestamp: observation.source_timestamp,
      rule_version: RULE_ENGINE_VERSION,
      config_version: RULE_ENGINE_VERSION,
      evidence,
      observation_id: observation.id,
    },
    { transaction },
  );
  await state.update(
    {
      active_rule_id: null,
      status: 'RESOLVED',
      candidate_rule_id: null,
      candidate_count: 0,
      clear_count: 0,
      first_active_at: null,
      last_evaluated_at: now,
      rule_version: RULE_ENGINE_VERSION,
      config_version: RULE_ENGINE_VERSION,
      latest_decision: evidence,
    },
    { transaction },
  );

  const alerts = await DeviceAlert.findAll({
    where: {
      alert_key: `streetlight:v2:${state.identity_key}:R04`,
      status: { [Op.in]: ['active', 'acknowledged'] },
    },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  for (const alert of alerts) {
    await alert.update(
      {
        status: 'resolved',
        state: 'cleared',
        alarm: false,
        resolved_at: now,
        resolved_by: 'r04_reconciliation',
        latest_payload: { ...(alert.latest_payload || {}), ...evidence },
      },
      { transaction },
    );
    io?.emit?.('device_alert_resolved', deviceAlertToNotification(alert));
  }
  return {
    previous_rule_id: previousDecision.active_rule_id || 'R04',
    alerts_resolved: alerts.length,
  };
}

export async function reconcileActiveDayBurners({
  apply = false,
  identityKeys = [],
  limit = null,
  io = null,
  now = new Date(),
} = {}) {
  const where = { active_rule_id: 'R04', status: 'ACTIVE' };
  if (identityKeys.length) where.identity_key = { [Op.in]: identityKeys };
  const states = await StreetlightRuleState.findAll({
    where,
    order: [['identity_key', 'ASC']],
    ...(limit ? { limit } : {}),
  });
  const result = {
    apply,
    scanned: states.length,
    would_resolve: 0,
    resolved: 0,
    skipped: 0,
    details: [],
  };

  for (const state of states) {
    const observation = await latestObservation(state.identity_key);
    const canonical = observation?.canonical_payload;
    const commandResult = commandResultFor(state.latest_decision);
    if (!observation || !canonical || !commandResult) {
      result.skipped += 1;
      result.details.push({
        identity_key: state.identity_key,
        action: 'skipped',
        reason: 'missing_observation_or_command',
      });
      continue;
    }
    const observedAt = new Date(observation.source_timestamp || observation.received_at || now);
    const decision = classifyStreetlight(canonical, {
      now: new Date(observedAt.getTime() + 1),
      command_result: commandResult,
      rated_power_w: state.latest_decision?.evidence?.rated_power_w,
    });
    if (decision.primary_rule_id === 'R04') {
      result.details.push({ identity_key: state.identity_key, action: 'retained', rule_id: 'R04' });
      continue;
    }
    result.would_resolve += 1;
    if (!apply) {
      result.details.push({
        identity_key: state.identity_key,
        action: 'would_resolve',
        replacement_rule_id: decision.primary_rule_id,
      });
      continue;
    }
    const resolved = await sequelize.transaction(async (transaction) => {
      const locked = await StreetlightRuleState.findByPk(state.identity_key, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!locked || locked.active_rule_id !== 'R04' || locked.status !== 'ACTIVE') return null;
      return resolveState(locked, observation, decision, now, transaction, io);
    });
    if (resolved) {
      result.resolved += 1;
      result.details.push({
        identity_key: state.identity_key,
        action: 'resolved',
        replacement_rule_id: decision.primary_rule_id,
      });
    }
  }
  if (result.resolved) invalidateLanternOverviewSnapshots();
  return result;
}
