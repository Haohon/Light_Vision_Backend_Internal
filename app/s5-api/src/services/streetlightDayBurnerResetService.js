import { Op } from 'sequelize';
import sequelize from '../config/db.js';
import DeviceAlert from '../models/DeviceAlert.js';
import StreetlightRuleEvent from '../models/StreetlightRuleEvent.js';
import StreetlightRuleState from '../models/StreetlightRuleState.js';
import { deviceAlertToNotification } from './deviceAlertService.js';
import { RULE_ENGINE_VERSION } from './streetlightRuleEngineV2.js';
import { invalidateLanternOverviewSnapshots } from './lanternOverviewRevisionService.js';

const MALAYSIA_OFFSET_MS = 8 * 60 * 60 * 1000;

export function isMalaysiaOperationWindow(value = new Date()) {
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return false;
  const local = new Date(timestamp + MALAYSIA_OFFSET_MS);
  const hour = local.getUTCHours() + local.getUTCMinutes() / 60 + local.getUTCSeconds() / 3600;
  return hour >= 18 || hour <= 9;
}

export async function resetActiveDayBurnersForOperationWindow({ io = null, now = new Date() } = {}) {
  const evaluatedAt = new Date(now);
  if (!isMalaysiaOperationWindow(evaluatedAt)) {
    return { skipped: true, reason: 'outside_operation_window', resolved: 0 };
  }

  const updates = [];
  await sequelize.transaction(async (transaction) => {
    const states = await StreetlightRuleState.findAll({
      where: { active_rule_id: 'R04', status: 'ACTIVE' },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    for (const state of states) {
      const previousDecision = state.latest_decision || {};
      const evidence = {
        ...previousDecision,
        evaluated_at: evaluatedAt.toISOString(),
        lifecycle_status: 'RESOLVED',
        lifecycle_action: 'resolved_operation_window',
        active_rule_id: null,
        confirmed: false,
        lantern_faulty: false,
        resolution_reason: 'outside_day_burner_window_09_00_to_18_00_myt',
      };
      await StreetlightRuleEvent.create({
        identity_key: state.identity_key,
        node_id: state.node_id,
        data_source: state.data_source,
        rule_id: 'R04',
        transition: 'RESOLVED',
        occurred_at: evaluatedAt,
        source_timestamp: state.last_source_timestamp,
        rule_version: RULE_ENGINE_VERSION,
        config_version: RULE_ENGINE_VERSION,
        evidence,
        observation_id: null,
      }, { transaction });
      await state.update({
        active_rule_id: null,
        status: 'RESOLVED',
        candidate_rule_id: null,
        candidate_count: 0,
        clear_count: 0,
        first_active_at: null,
        last_evaluated_at: evaluatedAt,
        rule_version: RULE_ENGINE_VERSION,
        config_version: RULE_ENGINE_VERSION,
        latest_decision: evidence,
      }, { transaction });

      const alerts = await DeviceAlert.findAll({
        where: {
          alert_key: `streetlight:v2:${state.identity_key}:R04`,
          status: { [Op.in]: ['active', 'acknowledged'] },
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      for (const alert of alerts) {
        await alert.update({
          status: 'resolved',
          state: 'cleared',
          alarm: false,
          resolved_at: evaluatedAt,
          resolved_by: 'system',
          latest_payload: evidence,
        }, { transaction });
      }
      updates.push({
        identity_key: state.identity_key,
        node_id: state.node_id,
        group_id: state.group_id,
        source_timestamp: state.last_source_timestamp,
        alerts,
      });
    }
  });

  if (updates.length) invalidateLanternOverviewSnapshots();
  for (const update of updates) {
    for (const alert of update.alerts) {
      io?.emit?.('device_alert_resolved', deviceAlertToNotification(alert));
    }
    io?.emit?.('streetlight:classification-update', {
      identity_key: update.identity_key,
      node_id: update.node_id,
      group_id: update.group_id,
      rule_id: null,
      active_rule_id: null,
      candidate_rule_id: null,
      lifecycle_status: 'RESOLVED',
      lifecycle_action: 'resolved_operation_window',
      source_timestamp: update.source_timestamp,
      evaluated_at: evaluatedAt.toISOString(),
    });
  }

  return { skipped: false, resolved: updates.length };
}
