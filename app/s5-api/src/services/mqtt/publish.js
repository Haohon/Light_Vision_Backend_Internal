// s5-api/src/services/mqtt/publish.js
// Outgoing: every command the server sends to gateways and lanterns.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import mqtt from '../../config/mqtt.js';
import Otbr from '../../models/OTBR.js';
import { buildCleanTimeProfilePayload } from '../timeProfilePayload.js';
import {
  NODE_CLASSES,
  isMqttPublishDisabled,
  isValidEui64,
  normalizeEui64,
  normalizeString,
} from './common.js';
import { pendingDeleteAcks } from './deleteAcks.js';

const FTD_TIME_PROFILE_PUSH_ENABLED =
  String(process.env.FTD_TIME_PROFILE_PUSH_ENABLED || 'false')
    .trim()
    .toLowerCase() === 'true';

const FTD_TIME_PROFILE_BLOCK_REASON =
  'Node-FTD firmware 1.0.1 crashes on /snode/time_profile. Profile saved in server DB only. Use set_active_profile for existing device profiles.';

/* =========================================================
   Old Publish Helpers - DO NOT REMOVE
   ========================================================= */

export function publish(topic, message, options = { qos: 1 }) {
  if (isMqttPublishDisabled()) {
    console.log('[DEV] MQTT publish skipped by DEV_DISABLE_MQTT_PUBLISH=true');
    return Promise.resolve(false);
  }

  return new Promise((resolve, reject) => {
    mqtt.publish(topic, message, options, (err) => {
      if (err) {
        console.error(`[MQTT] Failed to publish to ${topic}:`, err);
        reject(err);
      } else {
        console.log(`[MQTT] Published to ${topic}: ${message}`);
        resolve();
      }
    });
  });
}

export async function publishFTDRegistration({ eui64, node_id, group_id, otbr_id }) {
  const otbr = await Otbr.findOne({
    where: { otbr_id },
  });

  if (!otbr) {
    throw new Error(`OTBR ${otbr_id} not found`);
  }

  const topic = `otbr/${otbr_id}/register_ftd`;
  const payload = JSON.stringify({
    eui64,
    node_id,
    group_id,
  });

  console.log(`[MQTT] Publishing FTD registration to ${topic}: ${payload}`);
  return publish(topic, payload);
}

export async function requestFTDDeletion({
  eui64,
  node_id,
  otbr_id,
  timeoutMs = 6000,
  forceDeleteDbOnly = false,
}) {
  const otbr = await Otbr.findOne({
    where: { otbr_id },
  });

  if (!otbr) {
    throw new Error(`OTBR ${otbr_id} not found`);
  }

  const euiUp = String(eui64 || '')
    .replace(/[^a-fA-F0-9]/g, '')
    .toUpperCase();

  const euiLower = euiUp.toLowerCase();

  if (!euiUp || euiUp.length !== 16) {
    throw new Error(`Invalid EUI64: ${eui64}`);
  }

  const otbrType = String(otbr.otbr_type || '')
    .trim()
    .toUpperCase()
    .replace(/-/g, '_');

  const isNodeOtbr = otbrType === 'NODE_OTBR';

  const topic = `otbr/${otbr_id}/delete_ftd`;

  /*
   * R5_OTBR / Raspberry Pi OTBR:
   * Keep old payload format to avoid breaking current implementation.
   *
   * NODE_OTBR:
   * Send compact action-based payload.
   * Node-OTBR must relay leave/reset command to Node-FTD.
   */
  const requestId = `del-${otbr_id}-${Date.now()}-${euiLower}`;

  const payloadObj = isNodeOtbr
    ? {
        action: 'ftd_leave_network',
        otbr_id,
        eui64: euiLower,
        node_id: euiLower,
        request_id: requestId,
      }
    : {
        eui64: euiUp,
        node_id,
      };

  const payload = JSON.stringify(payloadObj);

  console.log('[MQTT] Publishing FTD delete request', {
    topic,
    otbr_id,
    otbr_type: otbrType || 'R5_OTBR',
    eui64: isNodeOtbr ? euiLower : euiUp,
    payload_len: payload.length,
    request_id: requestId,
  });

  if (forceDeleteDbOnly) {
    return {
      ok: true,
      reason: 'force_delete_db_only',
      topic,
      otbr_type: otbrType || 'R5_OTBR',
      request_id: requestId,
    };
  }

  await publish(topic, payload, { qos: 1 });

  /*
   * Existing R5 delete ack uses uppercase key.
   * Keep the pending key uppercase for compatibility:
   *   `${otbr_id}:${EUI64_UPPER}`
   *
   * If Node-OTBR returns lowercase eui64, the ack handler should uppercase it.
   */
  const key = `${otbr_id}:${euiUp}`;

  return new Promise((resolve) => {
    const prev = pendingDeleteAcks.get(key);

    if (prev) {
      clearTimeout(prev.timer);
      pendingDeleteAcks.delete(key);
    }

    const timer = setTimeout(() => {
      pendingDeleteAcks.delete(key);

      resolve({
        ok: false,
        reason: 'timeout',
        topic,
        otbr_type: otbrType || 'R5_OTBR',
        request_id: requestId,
      });
    }, timeoutMs);

    pendingDeleteAcks.set(key, {
      resolve,
      timer,
    });
  });
}

export async function publishFtdHeartbeatPoll({
  otbrId,
  targetEui64,
  targetNodeId = null,
  targetIpv6 = null,
  requestId = null,
  reason = 'manual_poll',
}) {
  const normalizedOtbrId = normalizeString(otbrId);
  const normalizedEui64 = normalizeEui64(targetEui64);

  if (!normalizedOtbrId) {
    throw new Error('otbr_id is required');
  }

  if (!normalizedEui64 || !isValidEui64(normalizedEui64)) {
    throw new Error('valid target_eui64 is required');
  }

  const pollRequestId =
    normalizeString(requestId) || `poll-${normalizedOtbrId}-${normalizedEui64}-${Date.now()}`;

  const payload = {
    event: 'poll_ftd_heartbeat',
    cmd: 'poll',
    command: 'poll_heartbeat',
    request_id: pollRequestId,
    otbr_id: normalizedOtbrId,
    target_type: 'eui64',
    target_value: normalizedEui64,
    target_eui64: normalizedEui64,
    node_id: normalizeString(targetNodeId),
    target_ipv6: normalizeString(targetIpv6),
    node_class: NODE_CLASSES.NODE_FTD.name,
    node_class_code: NODE_CLASSES.NODE_FTD.code,
    node_class_id: NODE_CLASSES.NODE_FTD.id,
    requested_ack: 'H1',
    reason: normalizeString(reason) || 'manual_poll',
    requested_at: new Date().toISOString(),
  };

  const topic = `otbr/${normalizedOtbrId}/poll_ftd`;
  const message = JSON.stringify(payload);

  await publish(topic, message, { qos: 1 });

  return {
    topic,
    payload,
  };
}

export async function publishOtbrHeartbeatPoll({
  otbrId,
  requestId = null,
  reason = 'manual_poll',
}) {
  const normalizedOtbrId = normalizeString(otbrId);

  if (!normalizedOtbrId) {
    throw new Error('otbr_id is required');
  }

  const pollRequestId = normalizeString(requestId) || `poll-otbr-${normalizedOtbrId}-${Date.now()}`;

  const payload = {
    event: 'poll_otbr_heartbeat',
    cmd: 'poll_heartbeat',
    command: 'poll_heartbeat',
    request_id: pollRequestId,
    otbr_id: normalizedOtbrId,
    target: 'node_otbr_self',
    node_class: NODE_CLASSES.NODE_OTBR.name,
    node_class_code: NODE_CLASSES.NODE_OTBR.code,
    node_class_id: NODE_CLASSES.NODE_OTBR.id,
    requested_ack: 'H1',
    reason: normalizeString(reason) || 'manual_poll',
    requested_at: new Date().toISOString(),
  };

  const topic = `otbr/${normalizedOtbrId}/poll_heartbeat`;
  const message = JSON.stringify(payload);

  await publish(topic, message, { qos: 1 });

  return {
    topic,
    payload,
  };
}

export async function publishFtdHeartbeatPollAll({
  otbrId,
  requestId = null,
  reason = 'scheduled_15min_poll',
  intervalMs = 1000,
  timeoutMs = 3000,
}) {
  const normalizedOtbrId = normalizeString(otbrId);

  if (!normalizedOtbrId) {
    throw new Error('otbr_id is required');
  }

  const safeIntervalMs = Number.isFinite(Number(intervalMs))
    ? Math.max(250, Math.min(10000, Number(intervalMs)))
    : 1000;

  const safeTimeoutMs = Number.isFinite(Number(timeoutMs))
    ? Math.max(1000, Math.min(15000, Number(timeoutMs)))
    : 3000;

  const pollRequestId = normalizeString(requestId) || `pollall-${normalizedOtbrId}-${Date.now()}`;

  const payload = {
    event: 'poll_ftd_all',
    cmd: 'poll_all',
    command: 'poll_all_heartbeats',
    request_id: pollRequestId,
    otbr_id: normalizedOtbrId,
    target: 'all_commissioned_ftds',
    node_class: NODE_CLASSES.NODE_OTBR.name,
    node_class_code: NODE_CLASSES.NODE_OTBR.code,
    node_class_id: NODE_CLASSES.NODE_OTBR.id,
    requested_ack: 'H1',
    reason: normalizeString(reason) || 'scheduled_15min_poll',
    interval_ms: safeIntervalMs,
    timeout_ms: safeTimeoutMs,
    requested_at: new Date().toISOString(),
  };

  const topic = `otbr/${normalizedOtbrId}/poll_ftd_all`;
  const message = JSON.stringify(payload);

  await publish(topic, message, { qos: 1 });

  return {
    topic,
    payload,
  };
}

export function publishToOtbr(otbrId, subtopic, payloadObj = {}) {
  if (!otbrId) {
    console.warn('[MQTT] publishToOtbr called without otbrId');
    return Promise.resolve(false);
  }

  const topic = `otbr/${otbrId}/${subtopic}`;
  const msg = JSON.stringify(payloadObj);

  console.log('[MQTT] Publishing to', topic, msg);

  return publish(topic, msg, { qos: 0 });
}

export function publishSetActiveProfile(otbrId, targetType, targetValue, activeProfile) {
  const payload = {
    target_type: targetType,
    target_value: targetValue,
    active_profile: Number(activeProfile),
  };
  if (targetType === 'eui64') payload.eui64 = targetValue;

  return publishToOtbr(otbrId, 'set_active_profile', payload);
}

export async function publishTimeProfile(otbrId, payload) {
  if (!FTD_TIME_PROFILE_PUSH_ENABLED) {
    const error = new Error(FTD_TIME_PROFILE_BLOCK_REASON);
    error.code = 'FTD_TIME_PROFILE_PUSH_DISABLED';
    console.warn(
      'TIME_PROFILE_JOB|event=blocked reason=ftd_time_profile_push_disabled target_type=time_profile target_value=-',
    );
    throw error;
  }

  const topic = `otbr/${otbrId}/set_time_profile`;
  // OTBR receives a routeable envelope whose firmware portion is flat.
  const cleanPayload = buildCleanTimeProfilePayload(otbrId, payload);
  const msg = JSON.stringify(cleanPayload);
  const target = cleanPayload.target_value || cleanPayload.eui64 || '-';

  console.log(
    `TIME_PROFILE_SERVER|event=build_payload target=${target} index=${cleanPayload.index}`,
  );
  console.log(`TIME_PROFILE_SERVER|event=publish otbr_id=${otbrId} topic=${topic} payload=${msg}`);
  return publish(topic, msg);
}

export async function publishOtbrCommission(otbr_id, devices) {
  if (!otbr_id || !Array.isArray(devices) || devices.length === 0) {
    console.warn('[MQTT] publishOtbrCommission called with invalid args', {
      otbr_id,
      devices,
    });

    return [];
  }

  const topic = `otbr/${otbr_id}/commission`;

  const action = String(
    process.env.NODE_OTBR_COMMISSION_ACTION || 'commissioner_start_joiner_add',
  ).trim();

  const pskd = String(process.env.NODE_OTBR_COMMISSION_PSKD || 'S5N0DE800').trim();

  const timeout = Number(process.env.NODE_OTBR_COMMISSION_TIMEOUT_S || 300);

  const results = [];

  for (const device of devices) {
    const eui64 = String(device.eui64 || device.node_id || '')
      .replace(/[^a-fA-F0-9]/g, '')
      .toLowerCase();

    if (!eui64) {
      console.warn('[MQTT] Skipped commission device with missing eui64:', device);
      continue;
    }

    const requestId =
      device.request_id || device.requestId || `comm-${otbr_id}-${Date.now()}-${eui64}`;

    /**
     * Keep payload small for Node-OTBR / EG912 MQTT receive buffer.
     *
     * Node-OTBR must execute:
     *   ot commissioner state
     *   ot commissioner start      // if not active
     *   ot commissioner joiner add <eui64> <pskd> <timeout>
     */
    const payloadObj = {
      action,
      otbr_id,
      eui64,
      pskd,
      timeout,
      request_id: requestId,
    };

    const msg = JSON.stringify(payloadObj);

    console.log('[MQTT] Publishing Node-OTBR commission command', {
      topic,
      payload_len: msg.length,
      action,
      otbr_id,
      eui64,
      timeout,
      request_id: requestId,
      pskd_hint: pskd.length >= 2 ? `${pskd[0]}***${pskd[pskd.length - 1]}` : '***',
    });

    await publish(topic, msg, { qos: 1 });

    results.push({
      topic,
      eui64,
      action,
      timeout,
      request_id: requestId,
      payload_len: msg.length,
      status: 'published',
    });
  }

  return results;
}
