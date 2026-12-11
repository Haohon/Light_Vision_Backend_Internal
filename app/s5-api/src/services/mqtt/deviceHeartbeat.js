// s5-api/src/services/mqtt/deviceHeartbeat.js
// Incoming: mainserver/node_ftd/{otbr_id}/snode/heartbeat/{eui64}, a Node-FTD
// heartbeat relayed by its Node-OTBR.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import LatestHeartbeat from '../../models/LatestHeartbeat.js';
import { queryStatusSummaryForAliases } from '../heartbeatStatusSummaryService.js';
import { evaluateAndPersistStreetlightHeartbeat } from '../streetlightLiveEvaluationService.js';
import { evaluateAndPersistPowerLoss } from '../blackoutService.js';
import { appendHeartbeatHistory } from '../heartbeatHistoryService.js';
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
  toFiniteNumber,
} from './common.js';
import {
  logHeartbeatTranslation,
  normalizeHeartbeatAckStatus,
  normalizeHeartbeatMeasurements,
  parsePipeHeartbeat,
} from './heartbeatPayload.js';
import { extractSnodeHeartbeatTopicParts } from './topics.js';

function extractNodeFtdHeartbeatTopicParts(topic) {
  // Preferred Node-FTD heartbeat topic, relayed by parent Node-OTBR:
  // mainserver/node_ftd/{parent_otbr_id}/snode/heartbeat/{ftd_eui64}
  const parts = topic.split('/');

  if (
    parts.length >= 6 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'node_ftd' &&
    parts[3] === 'snode' &&
    parts[4] === 'heartbeat'
  ) {
    return {
      otbr_id: normalizeString(parts[2]),
      parent_otbr_id: normalizeString(parts[2]),
      eui64: normalizeEui64(parts[5]),
      topic_family: 'node_ftd_relayed_heartbeat',
    };
  }

  return {
    otbr_id: null,
    parent_otbr_id: null,
    eui64: null,
    topic_family: null,
  };
}

function extractDeviceHeartbeatTopicParts(topic) {
  const modern = extractNodeFtdHeartbeatTopicParts(topic);
  if (modern.otbr_id) return modern;

  return extractSnodeHeartbeatTopicParts(topic);
}

async function upsertLatestHeartbeatFromMqtt({ device, eui64, heartbeat, ackCode, tsMs, io }) {
  if (!device) return;

  let fkNodeId = normalizeString(device.node_id);

  /*
   * latest_heartbeats.node_id is an FK to devices.node_id. Some registered
   * Node-FTD rows are created with only eui64 populated, so make the FK target
   * explicit before writing the latest heartbeat snapshot.
   */
  if (!fkNodeId) {
    const fallbackNodeId = normalizeEui64(eui64);

    if (fallbackNodeId && modelHasAttribute(device, 'node_id')) {
      try {
        await device.update({ node_id: fallbackNodeId });
        fkNodeId = fallbackNodeId;
      } catch (err) {
        console.warn(
          `[MQTT][S-NODE] skipped latest heartbeat upsert: failed to set Device.node_id ` +
            `eui64=${fallbackNodeId} error=${err.message}`,
        );
        return;
      }
    }
  }

  if (!fkNodeId) {
    console.warn(
      `[MQTT][S-NODE] skipped latest heartbeat upsert: missing node_id/eui64 eui64=${eui64 || '-'}`,
    );
    return;
  }

  const measurements = normalizeHeartbeatMeasurements(heartbeat);
  const gpsTimefix = toFiniteNumber(heartbeat.gps_timefix);
  const operationalState = await evaluateAndPersistStreetlightHeartbeat(
    {
      ...heartbeat,
      ...measurements,
      ack_code: ackCode,
      isOnline: true,
      ts_ms: tsMs,
      lantern_id: device.lantern_id || null,
      eui64,
      node_id: fkNodeId,
      group_id: device.group_id || null,
    },
    { io, now: new Date(tsMs) },
  );
  const powerState = await evaluateAndPersistPowerLoss(
    {
      ...heartbeat,
      ...measurements,
      raw_status: heartbeat.ack_code ?? heartbeat.status,
      ack_code: ackCode,
      availability_status: operationalState.availability_status,
      ts_ms: tsMs,
      lantern_id: device.lantern_id || null,
      eui64,
      node_id: fkNodeId,
      group_id: device.group_id || null,
    },
    { now: new Date(tsMs) },
  );

  await LatestHeartbeat.upsert({
    node_id: fkNodeId,
    status: ackCode,
    ack_code: ackCode,
    brightness: measurements.brightness,
    vrms: measurements.vrms,
    irms: measurements.irms,
    pwr: measurements.pwr,
    pf: measurements.pf,
    lat: device.lat ?? null,
    lon: device.lon ?? null,
    reported_time: normalizeString(heartbeat.timestamp) || new Date(tsMs).toISOString(),
    ts_ms: tsMs,
    gps_timefix: gpsTimefix,
    auto_profile: heartbeat.auto_profile ?? null,
    control_profile: heartbeat.control_profile ?? heartbeat.ctrl_profile ?? null,
    lantern_status: operationalState.lantern_status,
    lantern_fault: operationalState.lantern_fault,
    lantern_warning: operationalState.lantern_warning,
    lantern_fault_code: operationalState.lantern_fault_code,
    lantern_fault_label: operationalState.lantern_fault_label,
    lantern_fault_status: operationalState.lantern_fault_status,
    lantern_expected_pwm: operationalState.lantern_expected_pwm,
    lantern_expected_state: operationalState.lantern_expected_state,
    lantern_actual_state: operationalState.lantern_actual_state,
    availability_status: operationalState.availability_status,
    lantern_fault_reason: operationalState.lantern_fault_reason,
    ...powerState,
  });

  console.log(
    `[MQTT][LATEST_HEARTBEAT] upserted node_id=${fkNodeId} eui64=${eui64 || '-'} ack=${ackCode}`,
  );

  try {
    await appendHeartbeatHistory({
      ...heartbeat,
      ...measurements,
      ...operationalState,
      ...powerState,
      identity_key: device.lantern_id || eui64 || fkNodeId,
      lantern_id: device.lantern_id || null,
      eui64,
      node_id: fkNodeId,
      otbr_id: device.otbr_id || null,
      group_id: device.group_id || null,
      node_class: NODE_CLASSES.NODE_FTD.name,
      ack_code: ackCode,
      ts_ms: tsMs,
      created_at: new Date(tsMs),
    });
  } catch (err) {
    console.error('[MQTT][HEARTBEAT_HISTORY] failed to save FTD heartbeat history:', err.message);
  }

  return { ...operationalState, ...powerState };
}

/* =========================================================
   Device / S-NODE Heartbeat Handler
   ========================================================= */

export async function handleDeviceHeartbeat(topic, msgStr, io) {
  const topicParts = extractDeviceHeartbeatTopicParts(topic);
  const heartbeat = parsePipeHeartbeat(msgStr);
  logHeartbeatTranslation('NODE_FTD_RELAYED', topic, msgStr, heartbeat);

  const topicOtbrId = normalizeString(topicParts.otbr_id);
  const topicEui64 = normalizeEui64(topicParts.eui64);
  const payloadEui64 = normalizeEui64(heartbeat.eui64);
  const eui64 = topicEui64 || payloadEui64;

  if (!topicOtbrId) {
    console.warn(`[MQTT][S-NODE] rejected heartbeat: missing topic otbr_id topic=${topic}`);
    return;
  }

  if (!eui64 || !isValidEui64(eui64)) {
    console.warn(
      `[MQTT][S-NODE] rejected heartbeat: invalid eui64 topic=${topic} payload=${msgStr}`,
    );
    return;
  }

  if (!payloadEui64 || !isValidEui64(payloadEui64)) {
    console.warn(
      `[MQTT][S-NODE] rejected heartbeat: invalid payload eui64 topic=${topic} payload=${msgStr}`,
    );
    return;
  }

  if (topicEui64 && topicEui64 !== payloadEui64) {
    console.warn(
      `[MQTT][S-NODE][SECURITY] rejected heartbeat: topic/payload eui64 mismatch ` +
        `topic_eui64=${topicEui64} payload_eui64=${payloadEui64} otbr_id=${topicOtbrId}`,
    );

    io.emit('unknown_snode_heartbeat', {
      reason: 'topic_payload_eui64_mismatch',
      otbr_id: topicOtbrId,
      topic_eui64: topicEui64,
      payload_eui64: payloadEui64,
      topic,
      payload: msgStr,
      received_at: new Date().toISOString(),
    });

    return;
  }

  const device = await findDeviceByEui64(eui64);

  if (!device) {
    console.warn(
      `[MQTT][S-NODE][UNKNOWN] rejected heartbeat: device not registered ` +
        `eui64=${eui64} incoming_otbr_id=${topicOtbrId}`,
    );

    io.emit('unknown_snode_heartbeat', {
      reason: 'device_not_registered',
      otbr_id: topicOtbrId,
      eui64,
      topic,
      payload: msgStr,
      heartbeat,
      received_at: new Date().toISOString(),
    });

    return;
  }

  const deviceNodeClass =
    normalizeNodeClassName(device.node_class) ||
    normalizeNodeClassCode(device.node_class_code) ||
    normalizeNodeClassCode(device.node_class_id);

  if (deviceNodeClass && deviceNodeClass.name !== NODE_CLASSES.NODE_FTD.name) {
    console.warn(
      `[MQTT][S-NODE] rejected heartbeat: device is not node-ftd ` +
        `eui64=${eui64} node_class=${deviceNodeClass.name} incoming_otbr_id=${topicOtbrId}`,
    );

    return;
  }

  const registeredOtbrId = normalizeString(device.otbr_id);

  if (!registeredOtbrId) {
    console.warn(
      `[MQTT][S-NODE][UNBOUND] rejected heartbeat: FTD has no registered OTBR ` +
        `eui64=${eui64} incoming_otbr_id=${topicOtbrId}`,
    );

    io.emit('unknown_snode_heartbeat', {
      reason: 'ftd_not_bound_to_otbr',
      incoming_otbr_id: topicOtbrId,
      eui64,
      topic,
      payload: msgStr,
      heartbeat,
      received_at: new Date().toISOString(),
    });

    return;
  }

  if (registeredOtbrId !== topicOtbrId) {
    console.warn(
      `[MQTT][S-NODE][SECURITY] rejected heartbeat: FTD registered to different OTBR ` +
        `eui64=${eui64} registered_otbr_id=${registeredOtbrId} incoming_otbr_id=${topicOtbrId}`,
    );

    io.emit('unknown_snode_heartbeat', {
      reason: 'ftd_registered_to_different_otbr',
      registered_otbr_id: registeredOtbrId,
      incoming_otbr_id: topicOtbrId,
      eui64,
      topic,
      payload: msgStr,
      heartbeat,
      received_at: new Date().toISOString(),
    });

    return;
  }

  const nodeClass = NODE_CLASSES.NODE_FTD;
  const seenAt = new Date();
  const ackCode = normalizeHeartbeatAckStatus(heartbeat.ack_code || heartbeat.status, 'H1');
  const tsMs = seenAt.getTime();

  let statusCounts24h = null;

  const updatePayload = {};

  /*
   * Do NOT overwrite otbr_id here.
   * Binding was already validated above.
   */

  if (modelHasAttribute(device, 'online')) {
    updatePayload.online = true;
  }

  if (modelHasAttribute(device, 'last_seen_at')) {
    updatePayload.last_seen_at = seenAt;
  }

  if (modelHasAttribute(device, 'last_heartbeat_at')) {
    updatePayload.last_heartbeat_at = seenAt;
  }

  /*
   * Do NOT set:
   *   updatePayload.status = 'online'
   *
   * Your DB crashed because devices.status enum does not accept "online".
   * Keep "status" for lifecycle state such as commissioned/registered/etc.
   * Use "online" boolean for runtime availability.
   */

  applyNodeClassUpdateFields(device, updatePayload, nodeClass);

  if (Object.keys(updatePayload).length > 0) {
    await device.update(updatePayload);
  }

  const persistedOperationalState = await upsertLatestHeartbeatFromMqtt({
    device,
    eui64,
    heartbeat,
    ackCode,
    tsMs,
    io,
  });

  try {
    statusCounts24h = await queryStatusSummaryForAliases([eui64, device.node_id]);
  } catch (summaryError) {
    console.error(`[MQTT][S-NODE] status summary query failed for ${eui64}:`, summaryError.message);
  }

  if (modelHasAttribute(device, 'dataset')) {
    await device.update({
      dataset: {
        ...(device.dataset || {}),
        last_snode_heartbeat: {
          ...heartbeat,
          ack_code: ackCode,
          status: ackCode,
          ts_ms: tsMs,
          status_counts_24h: statusCounts24h,
        },
        last_snode_heartbeat_raw: msgStr,
        last_snode_heartbeat_topic: topic,
        last_snode_heartbeat_at: seenAt.toISOString(),
        registered_otbr_id: registeredOtbrId,
        incoming_otbr_id: topicOtbrId,
        parent_otbr_id: topicOtbrId,
        topic_family: topicParts.topic_family,
        node_class: nodeClass.name,
        node_class_code: nodeClass.code,
        node_class_id: nodeClass.id,
        status_counts_24h: statusCounts24h,
      },
    });
  }

  const { vrms, irms, pwr, pf, brightness } = normalizeHeartbeatMeasurements(heartbeat);
  const operationalState =
    persistedOperationalState ||
    (await evaluateAndPersistStreetlightHeartbeat(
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
        lantern_id: device.lantern_id || null,
        eui64,
        node_id: normalizeString(device.node_id) || null,
        otbr_id: topicOtbrId,
        group_id: device.group_id || null,
      },
      { io, now: seenAt },
    ));

  const normalizedFtdHeartbeat = {
    ...heartbeat,
    id: eui64,
    eui64,
    node_id: normalizeString(device.node_id) || null,
    otbr_id: topicOtbrId,
    parent_otbr_id: topicOtbrId,
    incoming_otbr_id: topicOtbrId,
    registered_otbr_id: registeredOtbrId,
    topic_family: topicParts.topic_family,
    source_topic: topic,
    node_class: nodeClass.name,
    node_class_code: nodeClass.code,
    node_class_id: nodeClass.id,
    ack_code: ackCode,
    status: ackCode,
    ts_ms: tsMs,
    timestamp: seenAt.toISOString(),
    last_seen_at: seenAt.toISOString(),
    online: true,
    status_counts_24h: statusCounts24h,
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
    marker_target: 'node-ftd',
    update_scope: 'device',
  };

  /*
   * Realtime UI contract:
   * - Generic `heartbeat` updates the Node-FTD marker/lantern cache.
   * - `snode_heartbeat_update` is a detailed event, but intentionally does
   *   NOT expose top-level `otbr_id`. Older frontend code used top-level
   *   otbr_id as a marker key and accidentally patched the parent Node-OTBR
   *   marker with FTD heartbeat values. Use parent_otbr_id instead.
   */
  io.emit('heartbeat', normalizedFtdHeartbeat);

  io.emit('snode_heartbeat_update', {
    parent_otbr_id: topicOtbrId,
    incoming_otbr_id: topicOtbrId,
    registered_otbr_id: registeredOtbrId,
    target_eui64: eui64,
    marker_eui64: eui64,
    eui64,
    topic_family: topicParts.topic_family,
    source_topic: topic,
    node_class: nodeClass.name,
    node_class_code: nodeClass.code,
    node_class_id: nodeClass.id,
    online: true,
    last_seen_at: seenAt.toISOString(),
    ack_code: ackCode,
    status: ackCode,
    status_counts_24h: statusCounts24h,
    heartbeat: normalizedFtdHeartbeat,
    marker_target: 'node-ftd',
    update_scope: 'device',
  });

  console.log(
    `[MQTT][S-NODE] heartbeat accepted node_class=${nodeClass.name} parent_otbr_id=${topicOtbrId} eui64=${eui64} ` +
      `ack=${ackCode} topic_family=${topicParts.topic_family} reason=registered_ftd_bound_to_otbr`,
  );
}
