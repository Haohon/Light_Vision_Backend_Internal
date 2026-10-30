// src/services/deviceAlertService.js
import { UniqueConstraintError } from 'sequelize';
import DeviceAlert from '../models/DeviceAlert.js';

const SEVERITY_RANK = {
  info: 0,
  warning: 1,
  critical: 2,
};

function normalizeString(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
}

function toNumber(value) {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : null;
}

function parseBooleanLike(value) {
  if (value === true || value === false) return value;
  if (value === 1 || value === '1') return true;
  if (value === 0 || value === '0') return false;
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  if (['true', 'yes', 'on', 'active', 'alarm', 'triggered'].includes(text)) return true;
  if (['false', 'no', 'off', 'clear', 'cleared', 'normal', 'inactive'].includes(text)) return false;
  return null;
}

function normalizeSeverity(value) {
  const text = normalizeString(value)?.toLowerCase();
  if (['critical', 'danger', 'high', 'error'].includes(text)) return 'critical';
  if (['warning', 'warn', 'medium'].includes(text)) return 'warning';
  return 'info';
}

function strongerSeverity(a, b) {
  const left = normalizeSeverity(a);
  const right = normalizeSeverity(b);
  return SEVERITY_RANK[right] > SEVERITY_RANK[left] ? right : left;
}

function buildAlertMessage(alert = {}) {
  if (alert.type === 'blackout' || alert.event_code === 'BO-01') {
    return alert.status === 'resolved' || alert.state === 'cleared' || alert.alarm === false
      ? 'Group blackout resolved'
      : 'Group blackout active';
  }
  if (alert.type === 'power_loss' || alert.event_code === 'PL-01') {
    return alert.status === 'resolved' || alert.state === 'cleared' || alert.alarm === false
      ? 'Electrical power restored'
      : 'Electrical power loss confirmed';
  }
  if (alert.type === 'lantern_fault' || String(alert.event_code || '').startsWith('LF-')) {
    const label = alert.event_name || alert.event_code || 'Lantern fault';
    return alert.status === 'resolved' || alert.state === 'cleared' || alert.alarm === false
      ? `${label} resolved`
      : `${label} active`;
  }
  if (alert.status === 'resolved' || alert.state === 'cleared' || alert.alarm === false) {
    return 'Tilt alarm cleared';
  }
  if (alert.severity === 'critical') return 'Critical tilt impact detected';
  return 'Tilt vibration detected';
}

function getCreatedAt(row) {
  return row.createdAt || row.created_at || null;
}

function getUpdatedAt(row) {
  return row.updatedAt || row.updated_at || null;
}

export function buildTiltAlertKey(eui64, eventCode) {
  const normalizedEui64 = normalizeString(eui64)?.toUpperCase();
  const normalizedCode = normalizeString(eventCode)?.toUpperCase() || 'general';
  return `tilt_alarm:${normalizedEui64}:${normalizedCode}`;
}

function rawTiltPayload(event = {}) {
  return (
    event.payload ||
    event.raw_payload ||
    event.latest_payload ||
    event.raw?.payload ||
    event.raw ||
    {}
  );
}

function policyValue(event = {}, field) {
  const payload = rawTiltPayload(event);
  return event[field] ?? payload[field];
}

function normalizePolicyState(event = {}) {
  const state = normalizeString(
    policyValue(event, 'state') || policyValue(event, 'status'),
  )?.toLowerCase();
  if (['active', 'alarm', 'tilted', 'triggered', 'warning', 'fault'].includes(state))
    return 'active';
  if (['clear', 'cleared', 'normal', 'ok', 'idle', 'inactive', 'false'].includes(state))
    return 'cleared';

  const alarm = parseBooleanLike(policyValue(event, 'alarm') ?? policyValue(event, 'tilt_alarm'));
  return alarm === false ? 'cleared' : 'active';
}

function normalizePolicyEventCode(event = {}) {
  return normalizeString(policyValue(event, 'event_code'))?.toUpperCase() || 'general';
}

function activeEventsIncludes(value, eventCode) {
  const code = normalizeString(eventCode)?.toUpperCase();
  if (!code || code === 'general') return false;
  const codeNumber = Number(code.replace(/^T/, ''));
  const bitMask = Number.isFinite(codeNumber) && codeNumber > 0 ? 1 << (codeNumber - 1) : null;

  if (Array.isArray(value)) {
    return value.some((entry) => activeEventsIncludes(entry, code));
  }

  if (value && typeof value === 'object') {
    return Boolean(value[code] || value[code.toLowerCase()] || value[codeNumber]);
  }

  const numeric = toNumber(value);
  if (numeric !== null && bitMask !== null) {
    return (Math.trunc(numeric) & bitMask) !== 0;
  }

  const text = normalizeString(value)?.toUpperCase();
  if (!text) return false;
  return text
    .split(/[^A-Z0-9]+/)
    .filter(Boolean)
    .includes(code);
}

export function evaluateTiltAlertPolicy(event = {}) {
  const payload = rawTiltPayload(event);
  const normalizedState = normalizePolicyState(event);
  const normalizedEventCode = normalizePolicyEventCode(event);
  const rawSeverity = normalizeString(event.severity || payload.severity)?.toLowerCase();
  const severity = normalizeSeverity(rawSeverity);

  if (normalizedState === 'cleared') {
    return {
      alertEligible: true,
      reason: 'cleared',
      normalizedState,
      normalizedEventCode,
    };
  }

  const activeEvents = policyValue(event, 'active_events');
  const impactDeltaMg = toNumber(policyValue(event, 'impact_delta_mg'));
  const impactShockMg = toNumber(policyValue(event, 'impact_shock_mg'));
  const magMg = toNumber(policyValue(event, 'mag_mg'));
  const vibrationRmsMg = toNumber(policyValue(event, 'vibration_rms_mg'));
  const reason = normalizeString(policyValue(event, 'reason'))?.toLowerCase();

  if (normalizedEventCode === 'T1') {
    return {
      alertEligible: true,
      reason: 'pole_leaning_active',
      normalizedState,
      normalizedEventCode,
    };
  }

  if (normalizedEventCode === 'T2') {
    if (impactDeltaMg !== null && impactDeltaMg >= 500) {
      return {
        alertEligible: true,
        reason: 'impact_delta_threshold',
        normalizedState,
        normalizedEventCode,
      };
    }
    if (impactShockMg !== null && impactShockMg >= 250) {
      return {
        alertEligible: true,
        reason: 'impact_shock_threshold',
        normalizedState,
        normalizedEventCode,
      };
    }
    if (severity === 'critical' && activeEventsIncludes(activeEvents, 'T2')) {
      return {
        alertEligible: true,
        reason: 'critical_active_t2',
        normalizedState,
        normalizedEventCode,
      };
    }
    return {
      alertEligible: false,
      reason: 'impact_below_threshold',
      normalizedState,
      normalizedEventCode,
    };
  }

  if (normalizedEventCode === 'T3') {
    if (magMg !== null && magMg <= 600) {
      return {
        alertEligible: true,
        reason: 'freefall_mag_threshold',
        normalizedState,
        normalizedEventCode,
      };
    }
    if (reason === 'low_g_release') {
      return { alertEligible: true, reason: 'low_g_release', normalizedState, normalizedEventCode };
    }
    if (severity === 'critical' && activeEventsIncludes(activeEvents, 'T3')) {
      return {
        alertEligible: true,
        reason: 'critical_active_t3',
        normalizedState,
        normalizedEventCode,
      };
    }
    return {
      alertEligible: false,
      reason: 'freefall_below_threshold',
      normalizedState,
      normalizedEventCode,
    };
  }

  if (normalizedEventCode === 'T4') {
    if (vibrationRmsMg !== null && vibrationRmsMg >= 150) {
      return {
        alertEligible: true,
        reason: 'vibration_rms_threshold',
        normalizedState,
        normalizedEventCode,
      };
    }
    return {
      alertEligible: false,
      reason: 'vibration_below_threshold',
      normalizedState,
      normalizedEventCode,
    };
  }

  if (normalizedEventCode === 'T5') {
    return {
      alertEligible: true,
      reason: 'sensor_fault_active',
      normalizedState,
      normalizedEventCode,
    };
  }

  const alertRequired = parseBooleanLike(policyValue(event, 'alert_required')) === true;
  const faultSeverity =
    ['critical', 'error', 'fault'].includes(rawSeverity) || severity === 'critical';
  return {
    alertEligible: alertRequired && faultSeverity,
    reason:
      alertRequired && faultSeverity ? 'unknown_critical_alert_required' : 'unknown_not_actionable',
    normalizedState,
    normalizedEventCode,
  };
}

/*
 * For an alert about to be reopened: unlink it from a blackout group that has
 * ended. A group merges its members' own No power alerts and, at switch-off,
 * resolves them -- still linked. When the lantern lost power again on a later
 * night the same row was reopened with the old link, so it stayed active but
 * hidden from every alert list, and no new group could take it in (64 alerts
 * on 19 Oct, linked to groups from 2 Oct on). A link to a group still open is
 * kept: the alert is part of it.
 */
export async function unlinkFromEndedGroup(
  alert,
  { findGroup = (id) => DeviceAlert.findByPk(id, { attributes: ['status'], raw: true }) } = {},
) {
  if (!alert?.merged_into_id) return {};
  const group = await findGroup(alert.merged_into_id);
  return !group || group.status === 'resolved' ? { merged_into_id: null } : {};
}

export function deviceAlertToNotification(row) {
  const alert = typeof row?.get === 'function' ? row.get({ plain: true }) : row;
  if (!alert) return null;
  const createdAt = getCreatedAt(alert);
  const updatedAt = getUpdatedAt(alert);
  const isUnread = alert.status === 'active' && !alert.acknowledged_at;

  return {
    ...alert,
    id: alert.id,
    kind: 'alert',
    is_unread: isUnread,
    title: alert.event_name || alert.event_code || alert.type || 'Tilt alarm',
    message: buildAlertMessage(alert),
    source: 'device_alerts',
    raw: alert,
    target: {
      node_id: alert.node_id || null,
      eui64: alert.eui64 || alert.ftd_eui64 || null,
      otbr_id: alert.otbr_id || alert.parent_otbr_id || null,
      group_id: alert.group_id || null,
      parlimen: alert.latest_payload?.parlimen || null,
    },
    createdAt,
    updatedAt,
  };
}

function baseAlertPayload(event = {}, payload = {}) {
  return {
    type: event.type || 'tilt_alarm',
    event: event.event || 'tilt_alarm',
    event_code: normalizeString(event.event_code)?.toUpperCase() || null,
    event_name: event.event_name || null,
    severity: normalizeSeverity(event.severity),
    state: event.state || null,
    alarm: event.alarm === true,
    otbr_id: event.otbr_id || null,
    parent_otbr_id: event.parent_otbr_id || event.otbr_id || null,
    eui64: event.eui64 || event.ftd_eui64 || null,
    ftd_eui64: event.ftd_eui64 || event.eui64 || null,
    node_id: event.node_id || null,
    group_id: event.group_id || null,
    latest_event_id: event.id || null,
    latest_payload: payload || event.raw || event,
  };
}

function isUniqueConstraintError(err) {
  return err instanceof UniqueConstraintError || err?.name === 'SequelizeUniqueConstraintError';
}

async function updateActiveTiltAlert(existing, base, now) {
  const reopening = existing.status === 'resolved';
  const updatePayload = {
    ...base,
    status: reopening ? 'active' : existing.status,
    state: 'active',
    alarm: true,
    severity: strongerSeverity(existing.severity, base.severity),
    last_seen_at: now,
    count: reopening ? 1 : Number(existing.count || 0) + 1,
    resolved_at: reopening ? null : existing.resolved_at,
    resolved_by: reopening ? null : existing.resolved_by,
    acknowledged_at: reopening ? null : existing.acknowledged_at,
    acknowledged_by: reopening ? null : existing.acknowledged_by,
  };

  if (reopening) {
    updatePayload.first_seen_at = now;
  }

  await existing.update(updatePayload);

  return {
    alert: deviceAlertToNotification(existing),
    action: reopening ? 'reopened' : 'updated',
    resolved: false,
  };
}

export async function upsertOrResolveTiltAlert({ event, payload } = {}) {
  if (!event?.eui64 && !event?.ftd_eui64) {
    return { alert: null, action: 'skipped', resolved: false };
  }

  const now = new Date();
  const alertKey = buildTiltAlertKey(event.eui64 || event.ftd_eui64, event.event_code);
  const existing = await DeviceAlert.findOne({ where: { alert_key: alertKey } });
  const base = baseAlertPayload(event, payload);
  const shouldResolve = event.alarm === false || event.state === 'cleared';

  if (shouldResolve) {
    if (!existing || !['active', 'acknowledged'].includes(existing.status)) {
      return { alert: null, action: 'not_found', resolved: false };
    }

    await existing.update({
      ...base,
      status: 'resolved',
      state: 'cleared',
      alarm: false,
      last_seen_at: now,
      resolved_at: now,
      resolved_by: 'system',
    });

    return {
      alert: deviceAlertToNotification(existing),
      action: 'resolved',
      resolved: true,
    };
  }

  if (!existing) {
    try {
      const created = await DeviceAlert.create({
        alert_key: alertKey,
        ...base,
        status: 'active',
        state: 'active',
        alarm: true,
        first_seen_at: now,
        last_seen_at: now,
        count: 1,
      });

      return {
        alert: deviceAlertToNotification(created),
        action: 'created',
        resolved: false,
      };
    } catch (err) {
      if (!isUniqueConstraintError(err)) throw err;
      const racedAlert = await DeviceAlert.findOne({ where: { alert_key: alertKey } });
      if (!racedAlert) throw err;
      return updateActiveTiltAlert(racedAlert, base, now);
    }
  }

  return updateActiveTiltAlert(existing, base, now);
}

export async function acknowledgeAlertById(id, acknowledgedBy = 'operator') {
  const alert = await DeviceAlert.findByPk(id);
  if (!alert) return null;
  if (alert.status === 'active') {
    await alert.update({
      status: 'acknowledged',
      acknowledged_at: new Date(),
      acknowledged_by: acknowledgedBy,
    });
  }
  return deviceAlertToNotification(alert);
}

export async function resolveAlertById(id, resolvedBy = 'operator') {
  const alert = await DeviceAlert.findByPk(id);
  if (!alert) return null;
  if (['active', 'acknowledged'].includes(alert.status)) {
    await alert.update({
      status: 'resolved',
      state: 'cleared',
      alarm: false,
      resolved_at: new Date(),
      resolved_by: resolvedBy,
    });
  }
  return deviceAlertToNotification(alert);
}
