// s5-api/src/services/mqtt/incomingLog.js
// The one log line written for every incoming MQTT message.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import { normalizeEui64, normalizeString, parseBooleanLike, safeJsonParse } from './common.js';
import {
  formatNumberUnit,
  normalizeTiltSeverity,
  resolvePitchDeg,
  resolveRollDeg,
  resolveTiltAlarmActive,
  resolveTiltAngleDeg,
} from './tiltPayload.js';
import { extractSnodeTiltAlarmTopicParts } from './topics.js';

function isSnodeTiltAlarmTopic(topic = '') {
  return (
    topic.startsWith('mainserver/tilt_alarm/') ||
    ((topic.startsWith('mainserver/otbr/') || topic.startsWith('mainserver/node_ftd/')) &&
      topic.includes('/snode/tilt_alarm/'))
  );
}

function formatBool01(value) {
  const parsed = parseBooleanLike(value);
  if (parsed === null) return '-';
  return parsed ? '1' : '0';
}

export function logIncomingMqttMessage(topic, msgStr) {
  if (isSnodeTiltAlarmTopic(topic)) {
    const parsed = safeJsonParse(msgStr);

    if (!parsed.ok) {
      console.warn(
        `[MQTT][RX][TILT] status=json_invalid topic=${topic} error=${parsed.error.message}`,
      );
      return;
    }

    const payload = parsed.data || {};
    const topicParts = extractSnodeTiltAlarmTopicParts(topic);
    const alarmActive = resolveTiltAlarmActive(payload);
    const severity = normalizeTiltSeverity(payload, alarmActive).toUpperCase();
    const state = alarmActive ? 'ACTIVE' : 'CLEARED';
    const eui64 =
      normalizeEui64(payload.ftd_eui64 || payload.eui64 || payload.node_id) ||
      topicParts.eui64 ||
      '-';
    const otbrId = normalizeString(payload.otbr_id) || topicParts.otbr_id || '-';
    const eventCode = normalizeString(payload.event_code) || '-';
    const eventName = normalizeString(payload.event_name) || normalizeString(payload.event) || '-';
    const faultName = normalizeString(payload.fault_name) || '-';

    console.log(
      `[MQTT][RX][TILT] otbr=${otbrId} eui64=${eui64} msg=${payload.msg_id ?? '-'} seq=${payload.seq ?? '-'} ` +
        `event=${eventCode}/${eventName} state=${state} alarm=${alarmActive ? 1 : 0} severity=${severity}`,
    );

    console.log(
      `[MQTT][RX][TILT][SENSOR] angle=${formatNumberUnit(resolveTiltAngleDeg(payload), 'deg', 2)} ` +
        `roll=${formatNumberUnit(resolveRollDeg(payload), 'deg', 2)} pitch=${formatNumberUnit(resolvePitchDeg(payload), 'deg', 2)} ` +
        `mag=${formatNumberUnit(payload.mag_mg, 'mg')} shock=${formatNumberUnit(payload.impact_shock_mg, 'mg')} ` +
        `delta=${formatNumberUnit(payload.impact_delta_mg, 'mg')} vib_rms=${formatNumberUnit(payload.vibration_rms_mg, 'mg')}`,
    );

    console.log(
      `[MQTT][RX][TILT][STATE] active_events=${payload.active_events ?? '-'} latched_events=${payload.latched_events ?? '-'} ` +
        `impact_count=${payload.impact_count ?? '-'} freefall_count=${payload.freefall_count ?? '-'} ` +
        `vibration_count=${payload.vibration_count ?? '-'} reject_count=${payload.reject_count ?? '-'} ` +
        `sensor_ok=${formatBool01(payload.sensor_ok)} calibrated=${formatBool01(payload.calibrated)} fault=${payload.fault ?? '-'}:${faultName}`,
    );

    return;
  }

  const maxPayloadLogLen = Number(process.env.MQTT_LOG_PAYLOAD_MAX_LEN || 500);
  const shouldLogRawPayload = !['false', '0', 'off', 'none'].includes(
    String(process.env.MQTT_LOG_RAW_PAYLOAD || 'compact')
      .trim()
      .toLowerCase(),
  );

  if (!shouldLogRawPayload) {
    console.log(`[MQTT] Message on ${topic}`);
    return;
  }

  if (msgStr.length > maxPayloadLogLen) {
    console.log(
      `[MQTT] Message on ${topic}: ${msgStr.slice(0, maxPayloadLogLen)}... <truncated len=${msgStr.length}>`,
    );
    return;
  }

  console.log(`[MQTT] Message on ${topic}: ${msgStr}`);
}
