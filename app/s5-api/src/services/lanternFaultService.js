import { Op } from 'sequelize';
import DeviceAlert from '../models/DeviceAlert.js';
import InventoryAsset from '../models/InventoryAsset.js';
import LanternCommandExpectation from '../models/LanternCommandExpectation.js';
import LanternFaultState from '../models/LanternFaultState.js';
import LanternModel from '../models/LanternModel.js';
import { deviceAlertToNotification } from './deviceAlertService.js';
import { getExpectedProfileState } from './timeProfileJobService.js';
import {
  classifyLanternFault,
  FAULT_LABELS,
  finiteLanternNumber as finite,
  LANTERN_FAULT_CONFIG,
  nextFaultLifecycle,
} from './lanternFaultClassifier.js';
export {
  classifyLanternFault,
  FAULT_LABELS,
  LANTERN_FAULT_CONFIG,
  nextFaultLifecycle,
} from './lanternFaultClassifier.js';

export function canonicalLanternIdentity(values = {}) {
  const value =
    values.lantern_id || values.lanternId || values.eui64 || values.node_id || values.otbr_id;
  return value == null ? null : String(value).trim().toUpperCase() || null;
}

export async function persistManualLanternExpectation(device, command, dim) {
  const identityKey = canonicalLanternIdentity(device);
  if (!identityKey || ['reset', 'find_me'].includes(command)) return null;
  if (command === 'auto') {
    await LanternCommandExpectation.destroy({ where: { identity_key: identityKey } });
    return null;
  }
  const expectedPwm =
    command === 'turn_off' ? 0 : command === 'turn_on' ? (finite(dim) ?? 100) : finite(dim);
  if (expectedPwm === null) return null;
  const payload = {
    identity_key: identityKey,
    lantern_id: device.lantern_id || null,
    eui64: device.eui64 || null,
    node_id: device.node_id || null,
    expected_pwm: expectedPwm,
    command,
    commanded_at: new Date(),
  };
  await LanternCommandExpectation.upsert(payload);
  return payload;
}

async function resolveExpectedPwm(identity, at) {
  const manual = await LanternCommandExpectation.findOne({
    where: {
      [Op.or]: [
        { identity_key: identity.identity_key },
        identity.lantern_id ? { lantern_id: identity.lantern_id } : null,
        identity.eui64 ? { eui64: identity.eui64 } : null,
        identity.node_id ? { node_id: identity.node_id } : null,
      ].filter(Boolean),
    },
    order: [['commanded_at', 'DESC']],
  });
  if (manual) {
    return {
      expected_pwm: finite(manual.expected_pwm),
      source: 'manual_command',
      changed_at: manual.commanded_at,
    };
  }
  try {
    const profile = await getExpectedProfileState({ ...identity, at });
    return {
      expected_pwm: finite(profile.expected_brightness),
      source: profile.profile_source,
      changed_at: null,
    };
  } catch {
    return { expected_pwm: null, source: 'unknown', changed_at: null };
  }
}

export async function resolveExpectedLanternState(values = {}, at = new Date()) {
  const identityKey = canonicalLanternIdentity(values);
  if (!identityKey)
    return { expected_pwm: null, expected_on: null, source: 'unknown', changed_at: null };
  const expected = await resolveExpectedPwm(
    {
      identity_key: identityKey,
      lantern_id: values.lantern_id || null,
      eui64: values.eui64 || null,
      node_id: values.node_id || null,
      group_id: values.group_id || null,
    },
    at,
  );
  return {
    ...expected,
    expected_on: expected.expected_pwm == null ? null : expected.expected_pwm > 0,
  };
}

export async function resolveRatedPower(identity) {
  const identifiers = [
    identity.lantern_id ? { lantern_id: identity.lantern_id } : null,
    identity.eui64 ? { eui64: identity.eui64 } : null,
  ].filter(Boolean);
  if (!identifiers.length) return null;
  const asset = await InventoryAsset.findOne({
    where: {
      asset_type: 'lantern',
      [Op.or]: identifiers,
    },
    order: [['updatedAt', 'DESC']],
  });
  if (!asset) return null;
  if (finite(asset.rated_power_w) !== null) return finite(asset.rated_power_w);
  if (!asset.lantern_model_id) return null;
  const model = await LanternModel.findByPk(asset.lantern_model_id);
  return finite(model?.rated_power_w);
}

function alertPayload(identity, code, classification, now, active) {
  return {
    type: 'lantern_fault',
    event: 'lantern_fault',
    event_code: code,
    event_name: FAULT_LABELS[code],
    severity: code === 'LF-05' ? 'warning' : 'critical',
    state: active ? 'active' : 'cleared',
    alarm: active,
    eui64: identity.eui64 || null,
    ftd_eui64: identity.eui64 || null,
    node_id: identity.node_id || null,
    group_id: identity.group_id || null,
    last_seen_at: now,
    latest_payload: classification,
  };
}

async function activateAlert(identity, code, classification, now, io) {
  const alertKey = `lantern_fault:${identity.identity_key}:${code}`;
  const payload = alertPayload(identity, code, classification, now, true);
  const [alert] = await DeviceAlert.findOrCreate({
    where: { alert_key: alertKey },
    defaults: {
      alert_key: alertKey,
      status: 'active',
      count: 0,
      first_seen_at: now,
      ...payload,
    },
  });
  const reopening = alert.status === 'resolved';
  await alert.update({
    ...payload,
    status: reopening ? 'active' : alert.status,
    first_seen_at: reopening ? now : alert.first_seen_at,
    resolved_at: null,
    resolved_by: null,
    acknowledged_at: reopening ? null : alert.acknowledged_at,
    acknowledged_by: reopening ? null : alert.acknowledged_by,
    count: Number(alert.count || 0) + 1,
  });
  io?.emit?.('device_alert_update', deviceAlertToNotification(alert));
}

async function resolveAlert(identity, code, classification, now, io) {
  if (!code) return;
  const alert = await DeviceAlert.findOne({
    where: { alert_key: `lantern_fault:${identity.identity_key}:${code}` },
  });
  if (!alert || alert.status === 'resolved') return;
  await alert.update({
    ...alertPayload(identity, code, classification, now, false),
    status: 'resolved',
    resolved_at: now,
    resolved_by: 'system',
  });
  io?.emit?.('device_alert_resolved', deviceAlertToNotification(alert));
}

export async function evaluateAndPersistLanternFault(
  values = {},
  { io = null, now = new Date() } = {},
) {
  const identityKey = canonicalLanternIdentity(values);
  if (!identityKey) throw new Error('Lantern identity is required');
  const identity = {
    identity_key: identityKey,
    lantern_id: values.lantern_id || null,
    eui64: values.eui64 || null,
    node_id: values.node_id || null,
    group_id: values.group_id || null,
  };
  const stateIdentity = {
    identity_key: identity.identity_key,
    lantern_id: identity.lantern_id,
    eui64: identity.eui64,
    node_id: identity.node_id,
  };
  const expected = await resolveExpectedPwm(identity, now);
  const ratedPower = await resolveRatedPower(identity);
  const changedAtMs = expected.changed_at ? new Date(expected.changed_at).getTime() : null;
  const classification = classifyLanternFault({
    ...values,
    expected_pwm: expected.expected_pwm,
    rated_power_w: ratedPower,
    now,
    in_settling_grace:
      Number.isFinite(changedAtMs) &&
      now.getTime() - changedAtMs < LANTERN_FAULT_CONFIG.settlingGraceSeconds * 1000,
  });
  const [state] = await LanternFaultState.findOrCreate({
    where: { identity_key: identityKey },
    defaults: { ...stateIdentity, availability_status: classification.availability_status },
  });

  const heartbeatTsMs = finite(values.ts_ms ?? values.ts ?? values.timestamp ?? values.time_stamp);
  const duplicateHeartbeat =
    heartbeatTsMs !== null && Number(state.last_heartbeat_ts_ms) === heartbeatTsMs;
  const transition = duplicateHeartbeat
    ? { ...state.get({ plain: true }), action: 'held', activate_code: null, resolve_code: null }
    : nextFaultLifecycle(state.get({ plain: true }), classification);
  if (transition.resolve_code)
    await resolveAlert(identity, transition.resolve_code, classification, now, io);
  if (transition.activate_code)
    await activateAlert(identity, transition.activate_code, classification, now, io);
  if (transition.action === 'updated' && transition.active_code) {
    await activateAlert(identity, transition.active_code, classification, now, io);
  }
  await state.update({
    ...stateIdentity,
    active_code: transition.active_code,
    active_label: transition.active_code ? FAULT_LABELS[transition.active_code] : null,
    status: transition.status,
    first_seen_at: transition.activate_code
      ? now
      : transition.resolve_code
        ? null
        : state.first_seen_at,
    candidate_code: transition.candidate_code,
    candidate_count: transition.candidate_count,
    normal_count: transition.normal_count,
    expected_pwm: classification.expected_pwm,
    expected_state: classification.expected_state,
    actual_state: classification.actual_state,
    availability_status: classification.availability_status,
    classification_reason: classification.classification_reason,
    latest_measurements: classification.measurements,
    last_heartbeat_ts_ms: heartbeatTsMs,
    last_seen_at: now,
  });

  const active = state.active_code != null;
  const mainsAvailable =
    classification.measurements.vrms !== null
      ? classification.measurements.vrms >= LANTERN_FAULT_CONFIG.voltageMin
      : null;
  return {
    ...classification,
    lantern_fault_code: state.active_code,
    lantern_fault_label: state.active_label,
    lantern_fault_status: state.status,
    lantern_expected_pwm: classification.expected_pwm,
    lantern_expected_state: classification.expected_state,
    lantern_actual_state: classification.actual_state,
    availability_status: classification.availability_status,
    lantern_fault_reason: classification.classification_reason,
    expected_source: expected.source,
    rated_power_w: ratedPower,
    lantern_state_source: 'measured_v04',
    lantern_fault: active ? 1 : 0,
    lantern_status: active ? 'FAULTY' : 'HEALTHY',
    lantern_warning:
      !active && classification.classification_code ? classification.classification_code : null,
    lamp_state: active ? 'fault' : classification.actual_state.toLowerCase(),
    isFaultyLantern: active,
    is_lamp_on: classification.actual_state === 'ON',
    expected_lamp_on:
      classification.expected_state === 'UNKNOWN' ? null : classification.expected_state === 'ON',
    mains_available: mainsAvailable,
    measurement_valid_for_fault: classification.classification_reason !== 'invalid_measurement',
    is_daylight_burner: classification.classification_code === 'LF-02',
  };
}
