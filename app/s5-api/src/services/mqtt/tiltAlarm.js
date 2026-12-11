// s5-api/src/services/mqtt/tiltAlarm.js
// Incoming: tilt alarms, on mainserver/tilt_alarm/+/+ and
// mainserver/{otbr|node_ftd}/+/snode/tilt_alarm/+.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import { normalizeTiltEventPayload } from '../tiltEventPayload.js';
import {
  buildTiltAlertKey,
  evaluateTiltAlertPolicy,
  upsertOrResolveTiltAlert,
} from '../deviceAlertService.js';
import {
  NODE_CLASSES,
  applyNodeClassUpdateFields,
  findDeviceByEui64,
  isValidEui64,
  modelHasAttribute,
  normalizeEui64,
  normalizeNodeClassCode,
  normalizeNodeClassName,
  normalizeString,
  parseBooleanLike,
  safeJsonParse,
  toFiniteNumber,
} from './common.js';
import {
  formatNumberUnit,
  normalizeTiltSeverity,
  resolvePitchDeg,
  resolveRollDeg,
  resolveTiltAlarmActive,
  resolveTiltAngleDeg,
} from './tiltPayload.js';
import { extractSnodeTiltAlarmTopicParts } from './topics.js';

function logTiltAccepted(eventForUi = {}, topicFamily = null) {
  const state =
    normalizeString(eventForUi.state)?.toUpperCase() || (eventForUi.alarm ? 'ACTIVE' : 'CLEARED');
  const severity = normalizeString(eventForUi.severity)?.toUpperCase() || '-';
  const eventCode = normalizeString(eventForUi.event_code) || '-';
  const eventName = normalizeString(eventForUi.event_name) || '-';

  console.log(
    `[MQTT][TILT][ACCEPTED] otbr=${eventForUi.otbr_id || '-'} eui64=${eventForUi.eui64 || '-'} ` +
      `node_id=${eventForUi.node_id || '-'} group=${eventForUi.group_id || '-'} state=${state} ` +
      `severity=${severity} event=${eventCode}/${eventName} msg=${eventForUi.msg_id ?? '-'} seq=${eventForUi.seq ?? '-'} ` +
      `topic_family=${topicFamily || '-'}`,
  );

  console.log(
    `[MQTT][TILT][ACCEPTED][SENSOR] angle=${formatNumberUnit(eventForUi.tilt_angle_deg, 'deg', 2)} ` +
      `roll=${formatNumberUnit(eventForUi.roll_deg, 'deg', 2)} pitch=${formatNumberUnit(eventForUi.pitch_deg, 'deg', 2)} ` +
      `mag=${formatNumberUnit(eventForUi.mag_mg, 'mg')} active_events=${eventForUi.active_events ?? '-'} ` +
      `latched_events=${eventForUi.latched_events ?? '-'} alert=${eventForUi.alert_required ? 1 : 0}`,
  );
}

function tiltPolicyLogMetrics(event = {}, policy = {}) {
  if (policy.normalizedEventCode === 'T2') {
    return `|impact_delta_mg=${event.impact_delta_mg ?? '-'}|impact_shock_mg=${event.impact_shock_mg ?? '-'}`;
  }
  if (policy.normalizedEventCode === 'T3') {
    return `|mag_mg=${event.mag_mg ?? '-'}|reason=${event.payload?.reason || event.reason || '-'}`;
  }
  if (policy.normalizedEventCode === 'T4') {
    return `|vibration_rms_mg=${event.vibration_rms_mg ?? '-'}`;
  }
  return '';
}

/* =========================================================
   Device / S-NODE Tilt Alarm Handler
   Topic: mainserver/otbr/{otbr_id}/snode/tilt_alarm/{eui64}
   ========================================================= */

export async function handleSnodeTiltAlarm(topic, msgStr, io) {
  const topicParts = extractSnodeTiltAlarmTopicParts(topic);
  const parsed = safeJsonParse(msgStr);

  if (!parsed.ok) {
    console.error('[MQTT][TILT] Invalid tilt_alarm JSON:', parsed.error.message);
    return;
  }

  const payload = parsed.data || {};
  const topicOtbrId = normalizeString(topicParts.otbr_id);
  const payloadOtbrId = normalizeString(payload.otbr_id);
  const otbrId = payloadOtbrId || topicOtbrId;

  const topicEui64 = normalizeEui64(topicParts.eui64);
  const payloadEui64 = normalizeEui64(payload.ftd_eui64 || payload.eui64 || payload.node_id);
  const eui64 = payloadEui64 || topicEui64;

  if (!topicOtbrId || !otbrId) {
    console.warn(`[MQTT][TILT] rejected tilt_alarm: missing otbr_id topic=${topic}`);
    return;
  }

  if (payloadOtbrId && topicOtbrId && payloadOtbrId !== topicOtbrId) {
    console.warn(
      `[MQTT][TILT][SECURITY] rejected tilt_alarm: topic/payload otbr_id mismatch ` +
        `topic_otbr_id=${topicOtbrId} payload_otbr_id=${payloadOtbrId} topic=${topic}`,
    );
    return;
  }

  if (!eui64 || !isValidEui64(eui64)) {
    console.warn(`[MQTT][TILT] rejected tilt_alarm: invalid eui64 topic=${topic}`);
    return;
  }

  if (topicEui64 && payloadEui64 && topicEui64 !== payloadEui64) {
    console.warn(
      `[MQTT][TILT][SECURITY] rejected tilt_alarm: topic/payload eui64 mismatch ` +
        `topic_eui64=${topicEui64} payload_eui64=${payloadEui64} otbr_id=${otbrId}`,
    );
    return;
  }

  const alarmActive = resolveTiltAlarmActive(payload);
  const severity = normalizeTiltSeverity(payload, alarmActive);
  const seenAt = new Date();
  const seenAtIso = seenAt.toISOString();

  const normalizedEvent = {
    event: 'tilt_alarm',
    type: 'tilt_alarm',
    category: 'snode_event',
    source: normalizeString(payload.source) || 'node_ftd',
    relay_source: normalizeString(payload.relay_source) || 'node_otbr',

    otbr_id: otbrId,
    parent_otbr_id: otbrId,
    incoming_otbr_id: topicOtbrId,
    eui64,
    ftd_eui64: eui64,

    node_class: NODE_CLASSES.NODE_FTD.name,
    node_class_code: NODE_CLASSES.NODE_FTD.code,
    node_class_id: NODE_CLASSES.NODE_FTD.id,

    alarm: alarmActive,
    tilt_alarm: alarmActive,
    state: alarmActive ? 'active' : 'cleared',
    severity,
    alert_required: alarmActive,
    msg_id: toFiniteNumber(payload.msg_id),
    seq: toFiniteNumber(payload.seq),

    x_raw: payload.x_raw ?? payload.x ?? null,
    y_raw: payload.y_raw ?? payload.y ?? null,
    z_raw: payload.z_raw ?? payload.z ?? null,
    angle_deg: payload.angle_deg ?? payload.angle ?? null,
    threshold_deg: payload.threshold_deg ?? payload.threshold ?? null,

    tilt_angle_deg: resolveTiltAngleDeg(payload),
    roll_deg: resolveRollDeg(payload),
    pitch_deg: resolvePitchDeg(payload),
    tilt_angle_cdeg: toFiniteNumber(payload.tilt_angle_cdeg),
    roll_cdeg: toFiniteNumber(payload.roll_cdeg),
    pitch_cdeg: toFiniteNumber(payload.pitch_cdeg),
    mag_mg: toFiniteNumber(payload.mag_mg),
    impact_shock_mg: toFiniteNumber(payload.impact_shock_mg),
    impact_delta_mg: toFiniteNumber(payload.impact_delta_mg),
    vibration_rms_mg: toFiniteNumber(payload.vibration_rms_mg),
    active_events: toFiniteNumber(payload.active_events),
    latched_events: toFiniteNumber(payload.latched_events),
    impact_count: toFiniteNumber(payload.impact_count),
    freefall_count: toFiniteNumber(payload.freefall_count),
    vibration_count: toFiniteNumber(payload.vibration_count),
    reject_count: toFiniteNumber(payload.reject_count),
    event_code: normalizeString(payload.event_code),
    event_name: normalizeString(payload.event_name),
    sensor_ok: parseBooleanLike(payload.sensor_ok),
    calibrated: parseBooleanLike(payload.calibrated),
    fault: toFiniteNumber(payload.fault),
    fault_name: normalizeString(payload.fault_name),

    peer_ipv6: normalizeString(payload.peer_ipv6),
    stable_ipv6: normalizeString(payload.stable_ipv6 || payload.ftd_ipv6 || payload.ipv6),
    source_uri: normalizeString(payload.source_uri) || 'snode/tilt_alarm',
    topic_family: topicParts.topic_family,
    source_topic: topic,

    gateway_received_at: normalizeString(payload.gateway_received_at),
    server_received_at: seenAtIso,
    received_at: seenAtIso,

    raw_payload: payload,
  };

  try {
    const device = await findDeviceByEui64(eui64);

    if (!device) {
      console.warn(
        `[MQTT][TILT][UNKNOWN] tilt_alarm received but device not registered eui64=${eui64} otbr_id=${otbrId}`,
      );

      io.emit('unknown_snode_tilt_alarm', {
        ...normalizedEvent,
        reason: 'device_not_registered',
      });

      return;
    }

    const deviceNodeClass =
      normalizeNodeClassName(device.node_class) ||
      normalizeNodeClassCode(device.node_class_code) ||
      normalizeNodeClassCode(device.node_class_id) ||
      NODE_CLASSES.NODE_FTD;

    if (deviceNodeClass.name !== NODE_CLASSES.NODE_FTD.name) {
      console.warn(
        `[MQTT][TILT] rejected tilt_alarm: device is not node-ftd ` +
          `eui64=${eui64} node_class=${deviceNodeClass.name} incoming_otbr_id=${otbrId}`,
      );
      return;
    }

    const registeredOtbrId = normalizeString(device.otbr_id);

    if (registeredOtbrId && registeredOtbrId !== otbrId) {
      console.warn(
        `[MQTT][TILT][SECURITY] rejected tilt_alarm: FTD registered to different OTBR ` +
          `eui64=${eui64} registered=${registeredOtbrId} incoming=${otbrId}`,
      );

      io.emit('unknown_snode_tilt_alarm', {
        ...normalizedEvent,
        reason: 'ftd_registered_to_different_otbr',
        registered_otbr_id: registeredOtbrId,
      });

      return;
    }

    const updatePayload = {};

    if (modelHasAttribute(device, 'otbr_id') && !registeredOtbrId) {
      updatePayload.otbr_id = otbrId;
    }

    if (modelHasAttribute(device, 'online')) {
      updatePayload.online = true;
    }

    if (modelHasAttribute(device, 'last_seen_at')) {
      updatePayload.last_seen_at = seenAt;
    }

    applyNodeClassUpdateFields(device, updatePayload, NODE_CLASSES.NODE_FTD);

    if (modelHasAttribute(device, 'dataset')) {
      updatePayload.dataset = {
        ...(device.dataset || {}),
        last_tilt_alarm: {
          ...normalizedEvent,
          node_id: device.node_id || null,
          lantern_id: device.lantern_id || null,
          group_id: device.group_id || payload.group_id || null,
          registered_otbr_id: registeredOtbrId || otbrId,
          device_known: true,
        },
        last_tilt_alarm_raw: msgStr,
        last_tilt_alarm_topic: topic,
        last_tilt_alarm_at: seenAtIso,
      };
    }

    if (Object.keys(updatePayload).length > 0) {
      await device.update(updatePayload);
    }

    const eventForUi = {
      ...normalizedEvent,
      node_id: device.node_id || null,
      lantern_id: device.lantern_id || null,
      group_id: device.group_id || payload.group_id || null,
      registered_otbr_id: registeredOtbrId || otbrId,
      device_known: true,
      marker_target: 'node-ftd',
      update_scope: 'device',
    };

    const tiltEvent = normalizeTiltEventPayload(eventForUi, topic, topicParts);
    const alertPolicy = evaluateTiltAlertPolicy(tiltEvent);
    const lifecycleKey = buildTiltAlertKey(
      tiltEvent.eui64 || tiltEvent.ftd_eui64,
      tiltEvent.event_code,
    );
    console.log(
      `DEVICE_EVENT|action=receive|key=${lifecycleKey || '-'}|` +
        `eui64=${tiltEvent.eui64 || '-'}|event_code=${alertPolicy.normalizedEventCode || tiltEvent.event_code || 'general'}|` +
        `state=${alertPolicy.normalizedState || tiltEvent.state || '-'}`,
    );

    if (alertPolicy.normalizedState === 'cleared') {
      const alertResult = await upsertOrResolveTiltAlert({
        event: tiltEvent,
        payload: normalizedEvent.raw_payload,
      });

      if (alertResult?.alert && alertResult.resolved) {
        console.log(
          `DEVICE_ALERT|action=resolve|id=${alertResult.alert.id || '-'}|key=${alertResult.alert.alert_key || '-'}|` +
            `eui64=${alertResult.alert.eui64 || '-'}|event_code=${alertResult.alert.event_code || 'general'}|status=${alertResult.alert.status || '-'}`,
        );
      } else {
        console.log(
          `DEVICE_ALERT|action=clear_noop|key=${lifecycleKey || '-'}|eui64=${tiltEvent.eui64 || '-'}|` +
            `event_code=${alertPolicy.normalizedEventCode || tiltEvent.event_code || 'general'}|reason=no_active_alert`,
        );
      }
    } else if (alertPolicy.alertEligible) {
      const alertResult = await upsertOrResolveTiltAlert({
        event: tiltEvent,
        payload: normalizedEvent.raw_payload,
      });

      if (alertResult?.alert && ['active', 'acknowledged'].includes(alertResult.alert.status)) {
        const alertAction =
          {
            created: 'create',
            updated: 'update',
            reopened: 'reopen',
          }[alertResult.action] ||
          alertResult.action ||
          'update';
        const ackReset = alertAction === 'reopen' ? '|ack_reset=1' : '';
        console.log(
          `DEVICE_ALERT|action=${alertAction}|id=${alertResult.alert.id || '-'}|key=${alertResult.alert.alert_key || '-'}|` +
            `eui64=${alertResult.alert.eui64 || '-'}|event_code=${alertResult.alert.event_code || 'general'}|status=${alertResult.alert.status || '-'}` +
            ackReset,
        );
      }
    } else {
      console.log(
        `DEVICE_ALERT|action=suppress|key=${lifecycleKey || '-'}|eui64=${tiltEvent.eui64 || '-'}|` +
          `event_code=${alertPolicy.normalizedEventCode || tiltEvent.event_code || 'general'}|reason=${alertPolicy.reason || 'not_actionable'}` +
          tiltPolicyLogMetrics(tiltEvent, alertPolicy),
      );
    }

    logTiltAccepted(tiltEvent, topicParts.topic_family);
  } catch (err) {
    console.error('[MQTT][TILT] Failed to handle tilt_alarm:', err.message);
  }
}
