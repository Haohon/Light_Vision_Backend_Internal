// s5-api/src/services/mqtt/otbrSelfHeartbeat.js
// Incoming: mainserver/node_otbr/{otbr_id}/heartbeat/{eui64}, a Node-OTBR's own
// heartbeat (and the legacy mainserver/otbr/+/snode/heartbeat/+ when it is one).
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import Otbr from '../../models/OTBR.js';
import Device from '../../models/Device.js';
import { queryStatusSummaryForAliases } from '../heartbeatStatusSummaryService.js';
import { evaluateAndPersistStreetlightHeartbeat } from '../streetlightLiveEvaluationService.js';
import { evaluateAndPersistPowerLoss } from '../blackoutService.js';
import { appendHeartbeatHistory } from '../heartbeatHistoryService.js';
import {
  NODE_CLASSES,
  buildDataset,
  buildNodeClassCreateFields,
  isValidEui64,
  normalizeEui64,
  normalizeString,
} from './common.js';
import {
  logHeartbeatTranslation,
  normalizeHeartbeatAckStatus,
  normalizeHeartbeatMeasurements,
  parsePipeHeartbeat,
} from './heartbeatPayload.js';
import { extractSnodeHeartbeatTopicParts } from './topics.js';

function extractNodeOtbrSelfHeartbeatTopicParts(topic) {
  // Preferred Node-OTBR self heartbeat topic:
  // mainserver/node_otbr/{otbr_id}/heartbeat/{otbr_eui64}
  const parts = topic.split('/');

  if (
    parts.length >= 5 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'node_otbr' &&
    parts[3] === 'heartbeat'
  ) {
    return {
      otbr_id: normalizeString(parts[2]),
      eui64: normalizeEui64(parts[4]),
      topic_family: 'node_otbr_self_heartbeat',
    };
  }

  return {
    otbr_id: null,
    eui64: null,
    topic_family: null,
  };
}

function extractOtbrSelfHeartbeatTopicParts(topic) {
  const modern = extractNodeOtbrSelfHeartbeatTopicParts(topic);
  if (modern.otbr_id) return modern;

  return extractSnodeHeartbeatTopicParts(topic);
}

/* =========================================================
   S-NODE Heartbeat Identity Resolver
   Topic: mainserver/otbr/{otbr_id}/snode/heartbeat/{eui64}
   ========================================================= */

async function resolveHeartbeatIdentity({ topicOtbrId, eui64 }) {
  const normalizedEui64 = normalizeEui64(eui64);

  if (!normalizedEui64) {
    return {
      type: 'unknown',
      reason: 'missing_eui64',
    };
  }

  const otbr = await Otbr.findOne({
    where: { eui64: normalizedEui64 },
  });

  if (otbr) {
    return {
      type: 'otbr',
      otbr,
      reason:
        otbr.otbr_id === topicOtbrId
          ? 'matched_otbr_eui64_and_topic_otbr_id'
          : 'matched_otbr_eui64_only',
    };
  }

  const device = await Device.findOne({
    where: { eui64: normalizedEui64 },
  });

  if (device) {
    return {
      type: 'device',
      device,
      reason: 'matched_device_eui64',
    };
  }

  return {
    type: 'unknown',
    reason: 'eui64_not_found_in_otbr_or_device_table',
  };
}

export async function handleOtbrSelfHeartbeat({ topic, msgStr, io }) {
  const topicParts = extractOtbrSelfHeartbeatTopicParts(topic);
  const heartbeat = parsePipeHeartbeat(msgStr);
  logHeartbeatTranslation('NODE_OTBR_SELF', topic, msgStr, heartbeat);
  const topicOtbrId = normalizeString(topicParts.otbr_id);
  const topicEui64 = normalizeEui64(topicParts.eui64);
  const payloadEui64 = normalizeEui64(heartbeat.eui64);
  const eui64 = topicEui64 || payloadEui64;

  if (topicEui64 && payloadEui64 && topicEui64 !== payloadEui64) {
    console.warn(
      `[MQTT][OTBR][SECURITY] rejected self heartbeat: topic/payload eui64 mismatch ` +
        `topic_eui64=${topicEui64} payload_eui64=${payloadEui64} otbr_id=${topicOtbrId}`,
    );
    return true;
  }

  if (!topicOtbrId || !eui64) {
    console.warn('[MQTT][OTBR] self heartbeat ignored: invalid topic/payload');
    return;
  }

  let identity = await resolveHeartbeatIdentity({
    topicOtbrId,
    eui64,
  });

  if (identity.type !== 'otbr' && topicParts.topic_family === 'node_otbr_self_heartbeat') {
    let otbr = await Otbr.findOne({
      where: { otbr_id: topicOtbrId },
    });

    if (!otbr && eui64 && isValidEui64(eui64)) {
      const createdAt = new Date();
      [otbr] = await Otbr.findOrCreate({
        where: { otbr_id: topicOtbrId },
        defaults: {
          otbr_id: topicOtbrId,
          otbr_type: 'NODE_OTBR',
          eui64,
          online: true,
          last_seen_at: createdAt,
          ...buildNodeClassCreateFields(Otbr, NODE_CLASSES.NODE_OTBR),
          dataset: buildDataset(
            {},
            'first_node_otbr_self_heartbeat',
            {
              eui64,
              topic_family: topicParts.topic_family,
              node_class: NODE_CLASSES.NODE_OTBR.name,
              node_class_code: NODE_CLASSES.NODE_OTBR.code,
              node_class_id: NODE_CLASSES.NODE_OTBR.id,
            },
            topic,
          ),
        },
      });
    }

    if (otbr) {
      identity = {
        type: 'otbr',
        otbr,
        reason: 'topic_node_otbr_self_heartbeat',
      };
    }
  }

  if (identity.type === 'otbr') {
    const seenAt = new Date();
    const tsMs = seenAt.getTime();
    const otbrId = identity.otbr.otbr_id || topicOtbrId;
    const ackCode = normalizeHeartbeatAckStatus(heartbeat.ack_code || heartbeat.status, 'H1');

    let statusCounts24h = null;

    const { vrms, irms, pwr, pf, brightness } = normalizeHeartbeatMeasurements(heartbeat);

    const operationalState = await evaluateAndPersistStreetlightHeartbeat(
      {
        ...heartbeat,
        ack_code: ackCode,
        isOnline: true,
        vrms,
        irms,
        pwr,
        powerW: pwr,
        brightness,
        ts_ms: tsMs,
        lantern_id: identity.otbr.lantern_id || null,
        eui64,
        node_id: identity.otbr.eui64 || null,
        otbr_id: otbrId,
        group_id: identity.otbr.group_id || null,
      },
      { io, now: seenAt },
    );
    const powerState = await evaluateAndPersistPowerLoss(
      {
        ...heartbeat,
        vrms,
        irms,
        pwr,
        raw_status: heartbeat.ack_code ?? heartbeat.status,
        ack_code: ackCode,
        availability_status: operationalState.availability_status,
        ts_ms: tsMs,
        lantern_id: identity.otbr.lantern_id || null,
        eui64,
        node_id: identity.otbr.eui64 || null,
        group_id: identity.otbr.group_id || null,
      },
      { now: seenAt },
    );
    Object.assign(operationalState, powerState);

    const normalizedHeartbeat = {
      ...heartbeat,
      ack_code: ackCode,
      status: ackCode,
      ts_ms: tsMs,
      status_counts_24h: statusCounts24h,

      // Canonical scale aliases for NODE_OTBR frontend consumers.
      vrms,
      irms,
      pwr,
      powerW: pwr,
      pf,
      brightness,
      lamp_state: operationalState.lamp_state,
      lantern_status: operationalState.lantern_status,
      lantern_fault: operationalState.lantern_fault,
      lantern_warning: operationalState.lantern_warning,
      isFaultyLantern: operationalState.isFaultyLantern,
      is_lamp_on: operationalState.is_lamp_on,
      expected_lamp_on: operationalState.expected_lamp_on,
      mains_available: operationalState.mains_available,
      measurement_valid_for_fault: operationalState.measurement_valid_for_fault,
      is_daylight_burner: operationalState.is_daylight_burner,
      lantern_fault_reason: operationalState.lantern_fault_reason,
      lantern_fault_code: operationalState.lantern_fault_code,
      lantern_fault_label: operationalState.lantern_fault_label,
      lantern_fault_status: operationalState.lantern_fault_status,
      lantern_expected_pwm: operationalState.lantern_expected_pwm,
      lantern_expected_state: operationalState.lantern_expected_state,
      lantern_actual_state: operationalState.lantern_actual_state,
      availability_status: operationalState.availability_status,
      mains_status: operationalState.mains_status,
      power_loss_status: operationalState.power_loss_status,
      power_loss_reason: operationalState.power_loss_reason,
      blackout_status: operationalState.blackout_status,
      blackout_group_id: operationalState.blackout_group_id,
      blackout_incident_id: operationalState.blackout_incident_id,

      // Keep raw values with explicit scale names while preserving old keys above.
      irms_x1000: heartbeat.irms_x1000 ?? heartbeat.irms_x100,
      pwr_x100: heartbeat.pwr_x100 ?? heartbeat.pwr_x10,
      pf_x1000: heartbeat.pf_x1000 ?? heartbeat.pf_x100,
    };

    try {
      await appendHeartbeatHistory({
        ...normalizedHeartbeat,
        identity_key: identity.otbr.lantern_id || eui64 || otbrId,
        lantern_id: identity.otbr.lantern_id || null,
        eui64,
        node_id: eui64 || otbrId,
        otbr_id: otbrId,
        group_id: identity.otbr.group_id || null,
        parlimen: identity.otbr.parlimen || null,
        node_class: NODE_CLASSES.NODE_OTBR.name,
        created_at: seenAt,
      });
    } catch (err) {
      console.error(
        '[MQTT][HEARTBEAT_HISTORY] failed to save OTBR heartbeat history:',
        err.message,
      );
    }

    try {
      statusCounts24h = await queryStatusSummaryForAliases([eui64, otbrId, topicOtbrId]);
    } catch (summaryError) {
      console.error(
        `[MQTT][OTBR] status summary query failed for ${eui64 || otbrId}:`,
        summaryError.message,
      );
    }

    normalizedHeartbeat.status_counts_24h = statusCounts24h;

    await identity.otbr.update({
      online: true,
      last_seen_at: seenAt,
      dataset: {
        ...(identity.otbr.dataset || {}),
        last_self_heartbeat: {
          ...normalizedHeartbeat,
          node_class: NODE_CLASSES.NODE_OTBR.name,
          node_class_code: NODE_CLASSES.NODE_OTBR.code,
          node_class_id: NODE_CLASSES.NODE_OTBR.id,
          topic_family: topicParts.topic_family,
        },
        last_self_heartbeat_raw: msgStr,
        last_self_heartbeat_topic: topic,
        last_self_heartbeat_at: seenAt.toISOString(),
        self_heartbeat_reason: identity.reason,
        node_class: NODE_CLASSES.NODE_OTBR.name,
        node_class_code: NODE_CLASSES.NODE_OTBR.code,
        node_class_id: NODE_CLASSES.NODE_OTBR.id,
        status_counts_24h: statusCounts24h,
      },
    });

    io.emit('otbr_self_heartbeat_update', {
      otbr_id: otbrId,
      eui64,
      online: true,
      last_seen_at: seenAt.toISOString(),
      ack_code: ackCode,
      status: ackCode,
      status_counts_24h: statusCounts24h,
      heartbeat: normalizedHeartbeat,
    });

    console.log(
      `[MQTT][OTBR] self heartbeat updated otbr_id=${otbrId} eui64=${eui64} ack=${ackCode} counts=${JSON.stringify(statusCounts24h)} reason=${identity.reason}`,
    );

    return true;
  }

  if (identity.type === 'device') {
    return false;
  }

  console.warn(
    `[MQTT][HEARTBEAT] Unknown heartbeat source otbr_id=${topicOtbrId} eui64=${eui64} reason=${identity.reason}`,
  );

  return true;
}
