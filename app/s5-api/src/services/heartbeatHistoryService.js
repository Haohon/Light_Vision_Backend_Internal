import Heartbeat from '../models/Heartbeat.js';

const text = (value) => String(value || '').trim() || null;
const finite = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export function finalLanternState(values = {}) {
  if (String(values.availability_status || '').toUpperCase() !== 'ONLINE') return 'offline';
  if (String(values.blackout_status || '').toUpperCase() === 'ACTIVE') return 'blackout';
  if (String(values.power_loss_status || '').toUpperCase() === 'ACTIVE') return 'power_loss';
  if (String(values.lantern_fault_status || '').toUpperCase() === 'ACTIVE') return 'faulty';
  if (String(values.lantern_actual_state || '').toUpperCase() === 'OFF') return 'off';
  // The engine could not tell lit from dark (15-20 W, or a current it does not
  // trust): not a lit reading.
  if (String(values.lantern_actual_state || '').toUpperCase() === 'UNKNOWN') return 'unknown';
  const brightness = finite(values.brightness ?? values.lantern_expected_pwm);
  return brightness !== null && brightness < 100 ? 'dim' : 'on';
}

export async function appendHeartbeatHistory(values = {}) {
  const identityKey = text(
    values.identity_key || values.lantern_id || values.eui64 || values.node_id || values.otbr_id,
  );
  if (!identityKey) return null;
  const createdAt =
    values.created_at instanceof Date
      ? values.created_at
      : new Date(finite(values.ts_ms) || Date.now());

  return Heartbeat.create({
    ...values,
    identity_key: identityKey,
    lantern_id: text(values.lantern_id),
    eui64: text(values.eui64),
    node_id: text(values.node_id || values.eui64 || values.otbr_id),
    group_id: text(values.group_id),
    parlimen: text(values.parlimen),
    node_class: text(values.node_class),
    ack_code: text(values.ack_code || values.status),
    time_stamp: text(values.time_stamp || values.timestamp || values.reported_time),
    brightness: finite(values.brightness),
    vrms: finite(values.vrms),
    irms: finite(values.irms),
    pwr: finite(values.pwr ?? values.powerW),
    pf: finite(values.pf),
    lantern_expected_pwm: finite(values.lantern_expected_pwm),
    current_state: finalLanternState(values),
    raw_payload: values.raw_payload || values,
    created_at: createdAt,
  });
}
