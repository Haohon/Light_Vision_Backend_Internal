// src/services/deviceEventService.js
import DeviceEvent from '../models/DeviceEvent.js';

function normalizeString(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
}

function normalizeEui64(value) {
  const normalized = normalizeString(value);
  if (!normalized) return null;
  const cleaned = normalized.replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  return cleaned || null;
}

function toNumber(value) {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : null;
}

function toInteger(value) {
  const numberValue = toNumber(value);
  return numberValue === null ? null : Math.trunc(numberValue);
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

function cdegToDeg(value) {
  const numberValue = toNumber(value);
  return numberValue === null ? null : numberValue / 100;
}

function normalizeSeverity(value, fallback = 'info') {
  const text = normalizeString(value)?.toLowerCase();
  if (['critical', 'danger', 'high', 'error'].includes(text)) return 'critical';
  if (['warning', 'warn', 'medium'].includes(text)) return 'warning';
  if (['info', 'cleared', 'clear', 'normal', 'ok'].includes(text)) return 'info';
  return fallback;
}

function normalizeState(payload = {}, alarm = false) {
  const state = normalizeString(
    payload.state || payload.status || payload.alarm_state,
  )?.toLowerCase();
  if (['active', 'cleared'].includes(state)) return state;
  if (['clear', 'normal', 'ok', 'inactive', 'false'].includes(state)) return 'cleared';
  return alarm ? 'active' : 'cleared';
}

function normalizeAlarm(payload = {}) {
  for (const value of [payload.alarm, payload.tilt_alarm, payload.tilted, payload.alert_required]) {
    const parsed = parseBooleanLike(value);
    if (parsed !== null) return parsed;
  }
  return normalizeState(payload, false) === 'active';
}

function buildTiltMessage(event = {}) {
  if (event.state === 'cleared' || event.alarm === false) return 'Tilt alarm cleared';
  if (event.severity === 'critical') return 'Critical tilt impact detected';
  return 'Tilt vibration detected';
}

function getCreatedAt(row) {
  return row.createdAt || row.created_at || null;
}

function getUpdatedAt(row) {
  return row.updatedAt || row.updated_at || null;
}

export function normalizeTiltEventPayload(payload = {}, topic = null, topicParts = {}) {
  const alarm = normalizeAlarm(payload);
  const state = normalizeState(payload, alarm);
  const severity = normalizeSeverity(payload.severity, alarm ? 'warning' : 'info');
  const eui64 = normalizeEui64(payload.eui64 || payload.ftd_eui64 || topicParts.eui64);
  const ftdEui64 = normalizeEui64(payload.ftd_eui64 || payload.eui64 || topicParts.eui64);
  const otbrId = normalizeString(payload.otbr_id || topicParts.otbr_id);
  const eventCode = normalizeString(payload.event_code)?.toUpperCase();
  const source =
    normalizeString(payload.source || payload.event_source || payload.origin) || 'node_ftd';

  const normalized = {
    type: normalizeString(payload.type) || 'tilt_alarm',
    event: normalizeString(payload.event) || 'tilt_alarm',
    event_code: eventCode,
    event_name: normalizeString(payload.event_name),
    category: normalizeString(payload.category) || 'device_event',
    source,
    severity,
    state,
    alarm,
    alert_required: parseBooleanLike(payload.alert_required) ?? alarm,
    notification_required: parseBooleanLike(payload.notification_required) ?? true,
    otbr_id: otbrId,
    parent_otbr_id: normalizeString(payload.parent_otbr_id || payload.incoming_otbr_id || otbrId),
    eui64,
    ftd_eui64: ftdEui64 || eui64,
    node_id: normalizeString(payload.node_id),
    group_id: normalizeString(payload.group_id),
    msg_id: toInteger(payload.msg_id),
    seq: toInteger(payload.seq),
    tilt_angle_deg:
      toNumber(payload.tilt_angle_deg ?? payload.angle_deg ?? payload.angle) ??
      cdegToDeg(payload.tilt_angle_cdeg),
    roll_deg: toNumber(payload.roll_deg) ?? cdegToDeg(payload.roll_cdeg),
    pitch_deg: toNumber(payload.pitch_deg) ?? cdegToDeg(payload.pitch_cdeg),
    mag_mg: toInteger(payload.mag_mg),
    impact_shock_mg: toInteger(payload.impact_shock_mg),
    impact_delta_mg: toInteger(payload.impact_delta_mg),
    vibration_rms_mg: toInteger(payload.vibration_rms_mg),
    active_events: toInteger(payload.active_events),
    latched_events: toInteger(payload.latched_events),
    impact_count: toInteger(payload.impact_count),
    freefall_count: toInteger(payload.freefall_count),
    vibration_count: toInteger(payload.vibration_count),
    reject_count: toInteger(payload.reject_count),
    sensor_ok: parseBooleanLike(payload.sensor_ok),
    calibrated: parseBooleanLike(payload.calibrated),
    fault: toInteger(payload.fault),
    fault_name: normalizeString(payload.fault_name),
    topic,
    payload: payload.raw_payload || payload.payload || payload,
  };

  return {
    ...normalized,
    message: buildTiltMessage(normalized),
  };
}

export function deviceEventToNotification(row) {
  const event = typeof row?.get === 'function' ? row.get({ plain: true }) : row;
  if (!event) return null;
  const createdAt = getCreatedAt(event);
  const updatedAt = getUpdatedAt(event);

  return {
    ...event,
    id: event.id,
    kind: 'event',
    title: event.event_name || event.event_code || event.type || 'Tilt alarm',
    message: event.message || buildTiltMessage(event),
    source: event.source || event.topic || 'device_events',
    raw: event,
    target: {
      node_id: event.node_id || null,
      eui64: event.eui64 || event.ftd_eui64 || null,
      otbr_id: event.otbr_id || event.parent_otbr_id || null,
      group_id: event.group_id || null,
    },
    createdAt,
    updatedAt,
  };
}

export async function saveDeviceEventFromTilt(payload = {}, topic = null, topicParts = {}) {
  const normalized = normalizeTiltEventPayload(payload, topic, topicParts);
  const row = await DeviceEvent.create(normalized);
  return deviceEventToNotification(row);
}
