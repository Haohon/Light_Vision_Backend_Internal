import { Op } from 'sequelize';
import sequelize from '../config/db.js';
import BlackoutState from '../models/BlackoutState.js';
import DeviceAlert from '../models/DeviceAlert.js';
import LanternFaultState from '../models/LanternFaultState.js';
import { deviceAlertToNotification } from './deviceAlertService.js';
import { isDarkByPower } from './engineLampBand.js';
import { nextFaultLifecycle } from './lanternFaultClassifier.js';
import {
  BLACKOUT_CONFIG,
  isWithinBlackoutActiveWindow,
  nextBlackoutLifecycle,
} from './blackoutClassifier.js';

const MIN_RATIO = Math.max(0, Math.min(1, Number(process.env.SELMOS_BLACKOUT_MIN_RATIO || 0.75)));
const MIN_AFFECTED = Math.max(1, Number(process.env.SELMOS_BLACKOUT_MIN_AFFECTED || 1));
// 1 bulk snapshot raises a SELMOS group blackout and 1 clears it (the
// resolution count comes from BLACKOUT_CONFIG), like every other detector.
const ACTIVATION_EVALUATIONS = Math.max(
  1,
  Number(process.env.SELMOS_BLACKOUT_ACTIVATION_EVALUATIONS || 1),
);
const AFFECTED_STATUSES = new Set(['power_loss', 'supply_fault', 'faulty']);
const DEVICE_ALERT_RULES = Object.freeze({
  power_loss: {
    type: 'power_loss',
    event_code: 'PL-01',
    event_name: 'SELMOS Electrical Power Loss',
    severity: 'critical',
    health_status: 'CRITICAL',
    fault_code: 'SUPPLY_POWER_CUT',
  },
  supply_fault: {
    type: 'supply_fault',
    event_code: 'SF-01',
    event_name: 'SELMOS Supply Fault',
    severity: 'warning',
    health_status: 'SUPPLY_FAULT',
    fault_code: 'SUPPLY_ELECTRICAL_FAULT',
  },
  faulty: {
    type: 'lantern_fault',
    event_code: 'LF-SELMOS',
    event_name: 'SELMOS Lantern Fault',
    severity: 'warning',
    health_status: 'FAULTY',
    fault_code: 'SELMOS_LANTERN_FAULT',
  },
});

const text = (value, fallback = '') => String(value ?? '').trim() || fallback;
const slug = (value) =>
  text(value, 'UNKNOWN')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'UNKNOWN';

function scopeKey(parlimen, groupId) {
  return `${text(parlimen, 'SELMOS').toUpperCase()}|${text(groupId, 'UNKNOWN').toUpperCase()}`;
}

function incidentScopeKey(parlimen, groupId) {
  const normalize = (value, fallback) =>
    text(value, fallback)
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || fallback;
  return `selmos:${normalize(parlimen, 'SELMOS')}:${normalize(groupId, 'UNKNOWN')}`;
}

function deviceScopeKey(row = {}) {
  return `${text(row.parliament || row.parliament_id, 'SELMOS').toUpperCase()}|${text(row.node_id || row.lantern_id, 'UNKNOWN').toUpperCase()}`;
}

export function selmosDeviceAlertKey(row = {}, rule = {}) {
  return `selmos:device:${slug(deviceScopeKey(row))}:${slug(rule.type)}`;
}

function selmosFaultIdentityKey(row = {}) {
  return `SELMOS:${deviceScopeKey(row)}`;
}

function observationTimestampMs(row = {}) {
  const value = row.refresh_time || row.generate_time;
  if (!value) return null;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

export function isFreshSelmosObservation(row = {}, now = new Date()) {
  const observedAt = row.refresh_time || row.generate_time;
  return isWithinBlackoutActiveWindow(observedAt, now);
}

export function nextSelmosFaultTransition(current = {}, row = {}) {
  const status = text(row.status).toLowerCase();
  const heartbeatTsMs = observationTimestampMs(row);
  if (heartbeatTsMs !== null && Number(current.last_heartbeat_ts_ms) === heartbeatTsMs) {
    return { ...current, action: 'held', activate_code: null, resolve_code: null };
  }
  if (status === 'power_loss' || status === 'supply_fault') {
    return {
      ...current,
      active_code: null,
      status: current.active_code ? 'RESOLVED' : 'NORMAL',
      candidate_code: null,
      candidate_count: 0,
      normal_count: 0,
      activate_code: null,
      resolve_code: current.active_code || null,
      action: current.active_code ? 'resolved' : 'counted',
    };
  }
  return nextFaultLifecycle(current, {
    classification_code: status === 'faulty' ? 'LF-SELMOS' : null,
    availability_status: status === 'offline' ? 'STALE' : 'ONLINE',
  });
}

function devicePayload(row = {}, rule = {}, previous = {}, now = new Date()) {
  const observedAt = row.refresh_time || row.generate_time || now;
  return {
    ...previous,
    source: 'selmos_api',
    scope_key: deviceScopeKey(row),
    parlimen: text(row.parliament || row.parliament_id, 'SELMOS'),
    group_id: text(row.street_code || row.group_id) || null,
    lantern_id: text(row.lantern_id || row.node_id),
    node_id: text(row.node_id || row.lantern_id),
    health_status: rule.health_status,
    fault_code: rule.fault_code,
    classified_status: text(row.status).toLowerCase(),
    voltage: row.voltage ?? null,
    current: row.current ?? null,
    active_power: row.active_power ?? null,
    brightness: row.dim ?? null,
    dim_level: row.dim ?? null,
    final_status: row.final_status ?? null,
    secondary_status: row.secondary_status ?? null,
    observed_at: new Date(observedAt).toISOString(),
    evaluated_at: now.toISOString(),
  };
}

async function createDeviceAlert(row, rule, now, io) {
  const nodeId = text(row.node_id || row.lantern_id);
  const observedAt = row.refresh_time || row.generate_time || now;
  const alertKey = selmosDeviceAlertKey(row, rule);
  const reusable = await DeviceAlert.findOne({ where: { alert_key: alertKey } });
  if (reusable) return updateDeviceAlert(reusable, row, rule, now, io);
  const alert = await DeviceAlert.create({
    alert_key: alertKey,
    type: rule.type,
    event: rule.type,
    event_code: rule.event_code,
    event_name: rule.event_name,
    severity: rule.severity,
    status: 'active',
    state: 'active',
    alarm: true,
    node_id: nodeId,
    group_id: text(row.street_code || row.group_id) || null,
    first_seen_at: observedAt,
    last_seen_at: observedAt,
    count: 1,
    latest_payload: devicePayload(row, rule, {}, now),
  });
  io?.emit?.('device_alert_update', deviceAlertToNotification(alert));
  return alert;
}

async function updateDeviceAlert(alert, row, rule, now, io) {
  const previous = alert.latest_payload || {};
  const nextPayload = devicePayload(row, rule, previous, now);
  const distinctObservation = nextPayload.observed_at !== previous.observed_at;
  const reopening = alert.status === 'resolved';
  await alert.update({
    alert_key: selmosDeviceAlertKey(row, rule),
    event_code: rule.event_code,
    event_name: rule.event_name,
    severity: rule.severity,
    status: reopening ? 'active' : alert.status,
    state: 'active',
    alarm: true,
    node_id: text(row.node_id || row.lantern_id),
    group_id: text(row.street_code || row.group_id) || null,
    last_seen_at: row.refresh_time || row.generate_time || now,
    count: Number(alert.count || 0) + (distinctObservation ? 1 : 0),
    acknowledged_at: reopening ? null : alert.acknowledged_at,
    acknowledged_by: reopening ? null : alert.acknowledged_by,
    resolved_at: null,
    resolved_by: null,
    latest_payload: nextPayload,
  });
  io?.emit?.('device_alert_update', deviceAlertToNotification(alert));
}

async function resolveDeviceAlert(alert, now, io) {
  await alert.update({
    status: 'resolved',
    state: 'cleared',
    alarm: false,
    resolved_at: now,
    resolved_by: 'system',
    latest_payload: { ...(alert.latest_payload || {}), resolved_at: now.toISOString() },
  });
  io?.emit?.('device_alert_resolved', deviceAlertToNotification(alert));
}

export async function reconcileSelmosDeviceAlerts(rows = [], { now = new Date(), io = null } = {}) {
  const [openAlerts, faultStates] = await Promise.all([
    DeviceAlert.findAll({
      where: {
        alert_key: { [Op.like]: 'selmos:device:%' },
        status: { [Op.in]: ['active', 'acknowledged'] },
      },
      order: [['first_seen_at', 'DESC']],
    }),
    LanternFaultState.findAll({ where: { identity_key: { [Op.like]: 'SELMOS:%' } } }),
  ]);
  const openByScope = new Map();
  for (const alert of openAlerts) {
    const scope = alert.latest_payload?.scope_key;
    if (scope && !openByScope.has(scope)) openByScope.set(scope, alert);
  }
  const faultStateByIdentity = new Map(faultStates.map((state) => [state.identity_key, state]));
  const seenScopes = new Set();
  const activeScopes = new Set();
  let created = 0;
  let updated = 0;
  let resolved = 0;
  let faultCandidates = 0;
  let faultConfirmed = 0;
  let faultSuppressedOff = 0;

  for (const row of rows) {
    const scope = deviceScopeKey(row);
    seenScopes.add(scope);
    // A stored SELMOS status is historical evidence once its telemetry is one
    // hour old. Treat it as offline so stale fault labels cannot keep device
    // alerts or notification cards active.
    const rawStatus = isFreshSelmosObservation(row, now)
      ? text(row.status).toLowerCase()
      : 'offline';
    let rule = DEVICE_ALERT_RULES[rawStatus];
    const existing = openByScope.get(scope);

    const faultIdentity = selmosFaultIdentityKey(row);
    let faultState = faultStateByIdentity.get(faultIdentity);
    if (rawStatus === 'faulty' || faultState) {
      const current = faultState?.get ? faultState.get({ plain: true }) : faultState || {};
      const transition = nextSelmosFaultTransition(current, row);
      const heartbeatTsMs = observationTimestampMs(row);
      const values = {
        identity_key: faultIdentity,
        lantern_id: row.lantern_id || row.node_id || null,
        node_id: row.node_id || row.lantern_id || null,
        active_code: transition.active_code || null,
        active_label: transition.active_code ? 'SELMOS Lantern Fault' : null,
        status: transition.status || 'NORMAL',
        first_seen_at: transition.activate_code
          ? now
          : transition.resolve_code
            ? null
            : current.first_seen_at,
        last_seen_at: now,
        candidate_code: transition.candidate_code || null,
        candidate_count: Number(transition.candidate_count || 0),
        normal_count: Number(transition.normal_count || 0),
        availability_status: rawStatus === 'offline' ? 'STALE' : 'ONLINE',
        classification_reason:
          rawStatus === 'faulty' ? 'selmos_confirmed_low_load' : 'selmos_normal',
        latest_measurements: {
          voltage: row.voltage ?? null,
          current: row.current ?? null,
          active_power: row.active_power ?? null,
          dim: row.dim ?? null,
          final_status: row.final_status ?? null,
        },
        last_heartbeat_ts_ms: heartbeatTsMs,
      };
      if (faultState?.update) {
        await faultState.update(values);
      } else {
        faultState = await LanternFaultState.create(values);
        faultStateByIdentity.set(faultIdentity, faultState);
      }
      if (transition.candidate_code) faultCandidates += 1;
      if (transition.active_code) faultConfirmed += 1;
      rule = transition.active_code
        ? DEVICE_ALERT_RULES.faulty
        : rule?.type === 'lantern_fault'
          ? null
          : rule;
    }
    if (
      String(row.final_status || '')
        .trim()
        .toLowerCase() === 'off' &&
      row.active_power !== null &&
      row.active_power !== undefined &&
      Number(row.dim) >= 100 &&
      isDarkByPower(row.active_power)
    ) {
      faultSuppressedOff += 1;
    }

    if (!rule) {
      if (existing) {
        await resolveDeviceAlert(existing, now, io);
        resolved += 1;
      }
      continue;
    }

    activeScopes.add(scope);
    if (existing && existing.type === rule.type) {
      const stable = await DeviceAlert.findOne({
        where: { alert_key: selmosDeviceAlertKey(row, rule) },
      });
      if (stable && stable.id !== existing.id) {
        await resolveDeviceAlert(existing, now, io);
        await updateDeviceAlert(stable, row, rule, now, io);
        resolved += 1;
      } else {
        await updateDeviceAlert(existing, row, rule, now, io);
      }
      updated += 1;
    } else {
      if (existing) {
        await resolveDeviceAlert(existing, now, io);
        resolved += 1;
      }
      await createDeviceAlert(row, rule, now, io);
      created += 1;
    }
  }

  for (const alert of openAlerts) {
    const scope = alert.latest_payload?.scope_key;
    if (!scope || !seenScopes.has(scope) || activeScopes.has(scope)) continue;
    if (alert.status !== 'resolved') {
      await resolveDeviceAlert(alert, now, io);
      resolved += 1;
    }
  }

  return {
    evaluated_devices: rows.length,
    active_devices: activeScopes.size,
    created,
    updated,
    resolved,
    fault_candidates: faultCandidates,
    fault_confirmed: faultConfirmed,
    fault_suppressed_off: faultSuppressedOff,
  };
}

export function buildSelmosGroupSnapshots(rows = [], now = new Date()) {
  const groups = new Map();
  for (const row of rows) {
    const groupId = text(row.street_code || row.group_id);
    if (!groupId) continue;
    const parlimen = text(row.parliament || row.parliament_id, 'SELMOS');
    const key = scopeKey(parlimen, groupId);
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        parlimen,
        group_id: groupId,
        total: 0,
        fresh: 0,
        stale: 0,
        affected: 0,
        affected_lantern_ids: [],
        status_counts: {},
        latest_supporting_observation_at: null,
      });
    }
    const group = groups.get(key);
    group.total += 1;
    if (!isFreshSelmosObservation(row, now)) {
      group.stale += 1;
      group.status_counts.stale = Number(group.status_counts.stale || 0) + 1;
      continue;
    }

    const status = text(row.status, 'unknown').toLowerCase();
    const observedAtMs = observationTimestampMs(row);
    group.fresh += 1;
    group.status_counts[status] = Number(group.status_counts[status] || 0) + 1;
    if (AFFECTED_STATUSES.has(status)) {
      group.affected += 1;
      group.affected_lantern_ids.push(text(row.lantern_id || row.node_id, 'Unknown lantern'));
      const previousMs = new Date(group.latest_supporting_observation_at || 0).getTime();
      if (observedAtMs !== null && observedAtMs > previousMs) {
        group.latest_supporting_observation_at = new Date(observedAtMs).toISOString();
      }
    }
  }
  return groups;
}

function isBlackout(group) {
  return (
    group.total > 0 && group.affected >= MIN_AFFECTED && group.affected / group.total >= MIN_RATIO
  );
}

export function nextSelmosBlackoutTransition(current = {}, group = {}) {
  const blackout = isBlackout(group);
  return nextBlackoutLifecycle(
    current,
    {
      affected_count: blackout ? group.affected : 0,
      denominator_count: Number(group.total || 0),
    },
    {
      ...BLACKOUT_CONFIG,
      blackoutActivationEvaluations: ACTIVATION_EVALUATIONS,
    },
  );
}

function payloadFor(group, previous = {}, now = new Date()) {
  const ratio = group.total > 0 ? group.affected / group.total : 0;
  return {
    ...previous,
    source: 'selmos_api',
    incident_id: previous.incident_id || null,
    scope_key: incidentScopeKey(group.parlimen, group.group_id),
    parlimen: group.parlimen,
    group_id: group.group_id,
    affected_count: group.affected,
    denominator_count: group.total,
    fresh_count: group.fresh,
    stale_count: group.stale,
    affected_ratio: ratio,
    peak_affected_count: Math.max(Number(previous.peak_affected_count || 0), group.affected),
    affected_lantern_ids: group.affected_lantern_ids,
    status_counts: group.status_counts,
    latest_supporting_observation_at: group.latest_supporting_observation_at,
    evaluated_at: now.toISOString(),
    threshold: { min_ratio: MIN_RATIO, min_affected: MIN_AFFECTED },
  };
}

async function createIncident(group, now, io, transaction = null) {
  const incidentId = `BO-SELMOS-${slug(group.parlimen)}-${slug(group.group_id)}-${now.getTime()}`;
  const latestPayload = payloadFor(group, { incident_id: incidentId }, now);
  const supportingObservedAt = group.latest_supporting_observation_at || now;
  const alert = await DeviceAlert.create(
    {
      alert_key: `blackout:selmos:${slug(group.parlimen)}:${slug(group.group_id)}:${incidentId}`,
      type: 'blackout',
      event: 'blackout',
      event_code: 'BO-01',
      event_name: 'SELMOS Group Blackout',
      severity: 'critical',
      status: 'active',
      state: 'active',
      alarm: true,
      group_id: group.group_id,
      scope_key: incidentScopeKey(group.parlimen, group.group_id),
      source: 'selmos',
      first_seen_at: supportingObservedAt,
      last_seen_at: supportingObservedAt,
      count: 1,
      latest_payload: latestPayload,
    },
    { transaction },
  );
  io?.emit?.('device_alert_update', deviceAlertToNotification(alert));
  return alert;
}

async function updateIncident(alert, group, now, io, transaction = null, reopening = false) {
  const supportingObservedAt = group.latest_supporting_observation_at || alert.last_seen_at;
  await alert.update(
    {
      ...(reopening
        ? {
            status: 'active',
            resolved_at: null,
            resolved_by: null,
            acknowledged_at: null,
            acknowledged_by: null,
          }
        : {}),
      state: 'active',
      alarm: true,
      group_id: group.group_id,
      scope_key: incidentScopeKey(group.parlimen, group.group_id),
      source: 'selmos',
      last_seen_at: supportingObservedAt,
      count: Number(alert.count || 0) + 1,
      latest_payload: payloadFor(group, alert.latest_payload || {}, now),
    },
    { transaction },
  );
  io?.emit?.('device_alert_update', deviceAlertToNotification(alert));
}

async function resolveIncident(alert, group, now, io, transaction = null) {
  const fallback = alert.latest_payload || {};
  const snapshot = group || {
    key: fallback.scope_key,
    parlimen: fallback.parlimen,
    group_id: alert.group_id || fallback.group_id,
    total: Number(fallback.denominator_count || 0),
    affected: 0,
    affected_lantern_ids: [],
    status_counts: {},
  };
  await alert.update(
    {
      status: 'resolved',
      state: 'cleared',
      alarm: false,
      last_seen_at: now,
      resolved_at: now,
      resolved_by: 'system',
      latest_payload: payloadFor(snapshot, fallback, now),
    },
    { transaction },
  );
  io?.emit?.('device_alert_resolved', deviceAlertToNotification(alert));
}

export async function reconcileSelmosBlackoutIncidents(
  rows = [],
  { now = new Date(), io = null } = {},
) {
  const groups = buildSelmosGroupSnapshots(rows, now);
  const openAlerts = await DeviceAlert.findAll({
    where: {
      alert_key: { [Op.like]: 'blackout:selmos:%' },
      status: { [Op.in]: ['active', 'acknowledged'] },
    },
    order: [['first_seen_at', 'DESC']],
  });
  const openByScope = new Map(
    openAlerts.map((alert) => [
      alert.scope_key ||
        incidentScopeKey(
          alert.latest_payload?.parlimen,
          alert.group_id || alert.latest_payload?.group_id,
        ),
      alert,
    ]),
  );
  const activeScopes = new Set();
  const evaluatedScopes = new Set();
  let created = 0;
  let updated = 0;
  let resolved = 0;

  const evaluateGroup = async (group) =>
    sequelize.transaction(async (transaction) => {
      const stableScope = incidentScopeKey(group.parlimen, group.group_id);
      evaluatedScopes.add(stableScope);
      const stateKey = `SELMOS:${stableScope}`;
      const existingAtStart = openByScope.get(stableScope);
      const [state] = await BlackoutState.findOrCreate({
        where: { group_id: stateKey },
        defaults: {
          group_id: stateKey,
          status: existingAtStart ? 'ACTIVE' : 'NORMAL',
          incident_id: existingAtStart?.latest_payload?.incident_id || null,
          first_seen_at: existingAtStart?.first_seen_at || null,
        },
        transaction,
      });
      await state.reload({ transaction, lock: transaction.LOCK.UPDATE });
      const lifecycleState = { ...state.get({ plain: true }) };
      if (existingAtStart && lifecycleState.status !== 'ACTIVE') {
        lifecycleState.status = 'ACTIVE';
        lifecycleState.incident_id =
          existingAtStart.latest_payload?.incident_id || lifecycleState.incident_id;
        lifecycleState.first_seen_at =
          existingAtStart.first_seen_at || lifecycleState.first_seen_at;
        lifecycleState.activation_count = 0;
        lifecycleState.restoration_count = 0;
      }
      let transition = nextSelmosBlackoutTransition(lifecycleState, group);
      let existing = existingAtStart;
      // The live view is intentionally stricter than lifecycle history: an open
      // SELMOS blackout may remain active only while its current fresh snapshot
      // still satisfies the configured affected ratio.
      if (existing && !isBlackout(group)) {
        transition = {
          ...transition,
          status: 'RESOLVED',
          activation_count: 0,
          restoration_count: 0,
          affected_count: group.affected,
          denominator_count: group.total,
          affected_ratio: group.total > 0 ? group.affected / group.total : 0,
          action: 'resolved',
        };
      }
      if (!existing && transition.action === 'activated') {
        existing = await DeviceAlert.findOne({
          where: {
            scope_key: stableScope,
            status: 'resolved',
            resolved_at: { [Op.gte]: new Date(now.getTime() - 30 * 60 * 1000) },
            merged_into_id: null,
          },
          order: [['resolved_at', 'DESC']],
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
      }
      if (transition.action === 'activated') {
        if (existing) {
          await updateIncident(existing, group, now, io, transaction, true);
          updated += 1;
        } else {
          existing = await createIncident(group, now, io, transaction);
          created += 1;
        }
        openByScope.set(stableScope, existing);
      } else if (transition.action === 'updated' && existing) {
        await updateIncident(existing, group, now, io, transaction);
        updated += 1;
      } else if (transition.action === 'resolved' && existing) {
        await resolveIncident(existing, group, now, io, transaction);
        openByScope.delete(stableScope);
        resolved += 1;
      }
      const persistedStatus =
        existing && transition.action !== 'resolved' ? 'ACTIVE' : transition.status;
      if (persistedStatus === 'ACTIVE') activeScopes.add(stableScope);
      await state.update(
        {
          ...transition,
          status: persistedStatus,
          incident_id:
            persistedStatus === 'ACTIVE'
              ? existing?.latest_payload?.incident_id || state.incident_id
              : state.incident_id,
          affected_lantern_ids: group.affected_lantern_ids,
          first_seen_at: transition.action === 'activated' ? now : state.first_seen_at,
          last_seen_at: now,
          resolved_at: transition.action === 'resolved' ? now : null,
        },
        { transaction },
      );
    });

  for (const group of groups.values()) {
    await evaluateGroup(group);
  }

  for (const alert of openAlerts) {
    const key =
      alert.scope_key ||
      incidentScopeKey(
        alert.latest_payload?.parlimen,
        alert.group_id || alert.latest_payload?.group_id,
      );
    if (!key || activeScopes.has(key) || evaluatedScopes.has(key)) continue;
    const fallback = alert.latest_payload || {};
    await evaluateGroup({
      key: fallback.scope_key,
      parlimen: fallback.parlimen,
      group_id: alert.group_id || fallback.group_id,
      total: Number(fallback.denominator_count || 0),
      affected: 0,
      affected_lantern_ids: [],
      status_counts: {},
    });
  }

  return {
    evaluated_groups: groups.size,
    active_groups: activeScopes.size,
    created,
    updated,
    resolved,
    threshold: {
      min_ratio: MIN_RATIO,
      min_affected: MIN_AFFECTED,
      activation_evaluations: ACTIVATION_EVALUATIONS,
    },
  };
}

export default { reconcileSelmosBlackoutIncidents, reconcileSelmosDeviceAlerts };
