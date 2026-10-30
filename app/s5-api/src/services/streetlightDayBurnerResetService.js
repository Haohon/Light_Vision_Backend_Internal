import { Op } from 'sequelize';
import sequelize from '../config/db.js';
import DeviceAlert from '../models/DeviceAlert.js';
import StreetlightRuleEvent from '../models/StreetlightRuleEvent.js';
import StreetlightRuleState from '../models/StreetlightRuleState.js';
import { deviceAlertToNotification } from './deviceAlertService.js';
import {
  LANTERN_FAULT_RULE_IDS,
  RULESET_VERSION,
  RULE_CATALOG,
  closeRuleLatch,
} from './streetlightRuleEngine.js';
import { invalidateLanternOverviewSnapshots } from './lanternOverviewRevisionService.js';

const MALAYSIA_OFFSET_MS = 8 * 60 * 60 * 1000;

export function isMalaysiaOperationWindow(value = new Date()) {
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return false;
  const local = new Date(timestamp + MALAYSIA_OFFSET_MS);
  const hour = local.getUTCHours() + local.getUTCMinutes() / 60 + local.getUTCSeconds() / 3600;
  return hour >= 18 || hour <= 9;
}

/*
 * The Rule Matrix's R04 clear: "after 18:00 for daylight overlay (R18 remains
 * if stuck ON)". The day burner is a daylight symptom, so it ends with the
 * window even when no reading arrives to end it.
 *
 * Through the rule engine's own latches (closeRuleLatch), never over them:
 * only the R04 latch closes; every other open fault stands and the most urgent
 * becomes the primary, with its alert. Until 22 Oct this job wrote "no fault"
 * over the whole state, stamped the old V2 engine's version and left the
 * latches in place -- so the next reading could bring R04 back, and a fault
 * standing beside it was hidden.
 */
export async function resetActiveDayBurnersForOperationWindow({
  io = null,
  now = new Date(),
} = {}) {
  const evaluatedAt = new Date(now);
  if (!isMalaysiaOperationWindow(evaluatedAt)) {
    return { skipped: true, reason: 'outside_operation_window', resolved: 0 };
  }

  const updates = [];
  await sequelize.transaction(async (transaction) => {
    const states = await StreetlightRuleState.findAll({
      where: {
        [Op.or]: [
          { active_rule_id: 'R04', status: 'ACTIVE' },
          sequelize.literal(`latest_decision->'workbook_lifecycle'->'rules' ? 'R04'`),
        ],
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    for (const state of states) {
      const previous = state.get({ plain: true });
      const transition = closeRuleLatch(previous, 'R04');
      if (!transition) continue;
      const activeRule = transition.active_rule_id ? RULE_CATALOG[transition.active_rule_id] : null;
      const decision = {
        ...(previous.latest_decision || {}),
        evaluated_at: evaluatedAt.toISOString(),
        lifecycle_status: transition.status,
        lifecycle_action: 'resolved_operation_window',
        active_rule_id: transition.active_rule_id,
        active_rule: activeRule ? { rule_id: transition.active_rule_id, ...activeRule } : null,
        confirmed: Boolean(transition.active_rule_id),
        lantern_faulty: LANTERN_FAULT_RULE_IDS.includes(transition.active_rule_id),
        secondary_rule_ids: transition.secondary_rule_ids,
        workbook_lifecycle: transition.workbook_lifecycle,
        engine_version: RULESET_VERSION,
        config_version: RULESET_VERSION,
        resolution_reason: 'outside_day_burner_window_09_00_to_18_00_myt',
      };
      const common = {
        identity_key: state.identity_key,
        node_id: state.node_id,
        data_source: state.data_source,
        occurred_at: evaluatedAt,
        source_timestamp: state.last_source_timestamp,
        rule_version: RULESET_VERSION,
        config_version: RULESET_VERSION,
        evidence: decision,
        observation_id: null,
      };
      if (previous.active_rule_id === 'R04') {
        await StreetlightRuleEvent.create(
          {
            ...common,
            rule_id: 'R04',
            transition: transition.active_rule_id ? 'RESOLVED_REPLACED' : 'RESOLVED',
          },
          { transaction },
        );
        if (transition.active_rule_id) {
          await StreetlightRuleEvent.create(
            { ...common, rule_id: transition.active_rule_id, transition: 'ACTIVATED' },
            { transaction },
          );
        }
      }
      await state.update(
        {
          active_rule_id: transition.active_rule_id,
          status: transition.status,
          candidate_rule_id: transition.candidate_rule_id,
          candidate_count: transition.candidate_count,
          clear_count: transition.clear_count,
          first_active_at:
            transition.active_rule_id && transition.first_active_at
              ? new Date(transition.first_active_at)
              : null,
          last_evaluated_at: evaluatedAt,
          rule_version: RULESET_VERSION,
          config_version: RULESET_VERSION,
          latest_decision: decision,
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
            resolved_at: evaluatedAt,
            resolved_by: 'system',
            latest_payload: decision,
          },
          { transaction },
        );
      }
      updates.push({
        identity_key: state.identity_key,
        node_id: state.node_id,
        group_id: state.group_id,
        source_timestamp: state.last_source_timestamp,
        active_rule_id: transition.active_rule_id,
        status: transition.status,
        decision,
        alerts,
      });
    }
  });

  if (updates.length) invalidateLanternOverviewSnapshots();
  // A fault standing beside the day burner becomes the primary: its alert is
  // raised as a reading would raise it (the live path's own alert sync).
  const { syncNodeAlert } = await import('./streetlightLiveEvaluationService.js');
  for (const update of updates) {
    for (const alert of update.alerts) {
      io?.emit?.('device_alert_resolved', deviceAlertToNotification(alert));
    }
    if (update.active_rule_id) {
      await syncNodeAlert(
        { node_id: update.node_id, lantern_id: update.identity_key, group_id: update.group_id },
        update.decision,
        evaluatedAt,
        io,
      ).catch((error) => console.warn('[day-burner-reset] alert sync failed:', error.message));
    }
    io?.emit?.('streetlight:classification-update', {
      identity_key: update.identity_key,
      node_id: update.node_id,
      group_id: update.group_id,
      rule_id: update.active_rule_id,
      active_rule_id: update.active_rule_id,
      candidate_rule_id: null,
      lifecycle_status: update.status,
      lifecycle_action: 'resolved_operation_window',
      source_timestamp: update.source_timestamp,
      evaluated_at: evaluatedAt.toISOString(),
    });
  }

  return { skipped: false, resolved: updates.length };
}
