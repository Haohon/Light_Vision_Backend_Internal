// s5-api/src/services/mqtt/tiltPayload.js
// Reading tilt alarm payloads: angles, severity and display text.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import { normalizeString, parseBooleanLike, toFiniteNumber } from './common.js';

export function resolveTiltAlarmActive(payload = {}) {
  for (const value of [
    payload.alarm,
    payload.tilt_alarm,
    payload.tilted,
    payload.alert_required,
    payload.notification_required,
  ]) {
    const parsed = parseBooleanLike(value);
    if (parsed !== null) return parsed;
  }

  const state = normalizeString(
    payload.state || payload.status || payload.alarm_state,
  )?.toLowerCase();

  if (state) {
    if (['active', 'alarm', 'tilted', 'triggered', 'warning', 'fault'].includes(state)) return true;
    if (['clear', 'cleared', 'normal', 'ok', 'idle', 'inactive', 'false'].includes(state))
      return false;
  }

  return false;
}

export function normalizeTiltSeverity(payload = {}, alarmActive = false) {
  const severity = normalizeString(payload.severity)?.toLowerCase();

  if (['critical', 'error', 'warning', 'info', 'cleared'].includes(severity)) {
    return severity;
  }

  return alarmActive ? 'warning' : 'cleared';
}

export function formatNumberUnit(value, unit = '', decimals = null) {
  if (value === null || value === undefined || value === '') return '-';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return String(value);
  const rendered = Number.isInteger(decimals) ? numeric.toFixed(decimals) : String(numeric);
  return unit ? `${rendered}${unit}` : rendered;
}

function cdegToDeg(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric / 100 : null;
}

export function resolveTiltAngleDeg(payload = {}) {
  const direct = toFiniteNumber(payload.tilt_angle_deg ?? payload.angle_deg ?? payload.angle);
  if (direct !== null) return direct;
  return cdegToDeg(payload.tilt_angle_cdeg);
}

export function resolveRollDeg(payload = {}) {
  const direct = toFiniteNumber(payload.roll_deg);
  if (direct !== null) return direct;
  return cdegToDeg(payload.roll_cdeg);
}

export function resolvePitchDeg(payload = {}) {
  const direct = toFiniteNumber(payload.pitch_deg);
  if (direct !== null) return direct;
  return cdegToDeg(payload.pitch_cdeg);
}
