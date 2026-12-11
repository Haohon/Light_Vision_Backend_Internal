// s5-api/src/services/mqtt/ftdJoinRequest.js
// Incoming: mainserver/node_otbr/{otbr_id}/ftd_join_request. Answers on
// otbr/{otbr_id}/ftd_join_response with a new or reused PSKd.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import { randomInt } from 'crypto';
import mqtt from '../../config/mqtt.js';
import Otbr from '../../models/OTBR.js';
import { saveCommissionLog } from '../commissionLogService.js';
import {
  NODE_CLASSES,
  findDeviceByEui64,
  isMqttPublishDisabled,
  isValidEui64,
  modelHasAttribute,
  normalizeEui64,
  normalizeNodeClassCode,
  normalizeNodeClassName,
  normalizeString,
  safeJsonParse,
} from './common.js';

const PSKD_ALLOWED_CHARS = 'ABCDEFGHJKLMNPRSTUVWXY0123456789';

const DEFAULT_GENERATED_PSKD_LENGTH = 12;

const DEFAULT_COMMISSION_TIMEOUT_S = 180;

const FTD_JOIN_RESPONSE_CACHE_MS = 5 * 60 * 1000;

const ftdJoinResponseCache = new Map();

function extractNodeOtbrFtdJoinRequestTopicParts(topic) {
  // mainserver/node_otbr/{otbr_id}/ftd_join_request
  const parts = topic.split('/');

  if (
    parts.length >= 4 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'node_otbr' &&
    parts[3] === 'ftd_join_request'
  ) {
    return {
      otbr_id: normalizeString(parts[2]),
    };
  }

  return {
    otbr_id: null,
  };
}

function generateRandomPskd(length = DEFAULT_GENERATED_PSKD_LENGTH) {
  let pskd = '';

  for (let i = 0; i < length; i += 1) {
    pskd += PSKD_ALLOWED_CHARS[randomInt(0, PSKD_ALLOWED_CHARS.length)];
  }

  return pskd;
}

function buildPskdHint(pskd) {
  const normalized = normalizeString(pskd);

  if (!normalized) return '';
  if (normalized.length <= 2) return '**';

  return `${normalized[0]}***${normalized[normalized.length - 1]}`;
}

function buildFtdJoinCacheKey(otbrId, ftdEui64, flag) {
  return `${otbrId}:${ftdEui64}:${flag || 'unknown'}`;
}

function getCachedFtdJoinResponse(cacheKey) {
  const cached = ftdJoinResponseCache.get(cacheKey);

  if (!cached) return null;

  const ageMs = Date.now() - cached.created_at_ms;

  if (ageMs > FTD_JOIN_RESPONSE_CACHE_MS) {
    ftdJoinResponseCache.delete(cacheKey);
    return null;
  }

  return cached;
}

function pruneExpiredFtdJoinResponses() {
  const nowMs = Date.now();

  for (const [cacheKey, cached] of ftdJoinResponseCache.entries()) {
    if (!cached || nowMs - cached.created_at_ms > FTD_JOIN_RESPONSE_CACHE_MS) {
      ftdJoinResponseCache.delete(cacheKey);
    }
  }
}

function setCachedFtdJoinResponse(cacheKey, responsePayload) {
  pruneExpiredFtdJoinResponses();

  ftdJoinResponseCache.set(cacheKey, {
    created_at_ms: Date.now(),
    response: responsePayload,
  });
}

async function publishFtdJoinResponse(otbrId, responsePayload) {
  const topic = `otbr/${otbrId}/ftd_join_response`;
  const message = JSON.stringify(responsePayload);

  const safeLogPayload = {
    ...responsePayload,
    pskd: responsePayload.pskd ? buildPskdHint(responsePayload.pskd) : undefined,
  };

  if (isMqttPublishDisabled()) {
    console.log('[DEV] MQTT publish skipped by DEV_DISABLE_MQTT_PUBLISH=true');
    return false;
  }

  return new Promise((resolve, reject) => {
    mqtt.publish(topic, message, { qos: 1 }, (err) => {
      if (err) {
        console.error(`[MQTT][FTD_JOIN] Failed to publish response topic=${topic}:`, err.message);
        reject(err);
        return;
      }

      console.log(
        `[MQTT][FTD_JOIN] Published response topic=${topic}: ${JSON.stringify(safeLogPayload)}`,
      );
      resolve();
    });
  });
}

async function updateDeviceFtdJoinDataset(device, topic, sourcePayload, responsePayload, reason) {
  if (!device || !modelHasAttribute(device, 'dataset')) {
    return;
  }

  const safeResponse = {
    ...responsePayload,
    pskd: undefined,
    pskd_hint: responsePayload.pskd ? buildPskdHint(responsePayload.pskd) : undefined,
  };

  const updatePayload = {
    dataset: {
      ...(device.dataset || {}),
      last_ftd_join_request: sourcePayload,
      last_ftd_join_request_topic: topic,
      last_ftd_join_response: safeResponse,
      last_ftd_join_result: responsePayload.authorized ? 'authorized' : 'rejected',
      last_ftd_join_reason: reason || responsePayload.reason || null,
      last_ftd_join_at: new Date().toISOString(),
    },
  };

  await device.update(updatePayload);
}

export async function handleNodeOtbrFtdJoinRequest(topic, msgStr, io) {
  const parsed = safeJsonParse(msgStr);
  const topicParts = extractNodeOtbrFtdJoinRequestTopicParts(topic);
  const topicOtbrId = normalizeString(topicParts.otbr_id);

  if (!parsed.ok) {
    console.error('[MQTT][FTD_JOIN] Invalid JSON:', parsed.error.message);
    return;
  }

  const payload = parsed.data;
  const payloadOtbrId = normalizeString(payload.otbr_id);
  const otbrId = payloadOtbrId || topicOtbrId;
  const requestId = normalizeString(payload.request_id) || `${otbrId || 'unknown'}-${Date.now()}`;
  const ftdEui64 = normalizeEui64(payload.ftd_eui64 || payload.eui64);
  const ftdIpv6 = normalizeString(payload.ftd_ipv6 || payload.ipv6 || payload.peer_ipv6);
  const peerIpv6 = normalizeString(payload.peer_ipv6);
  const flag = normalizeString(payload.flag) || 'unknown';
  const nowIso = new Date().toISOString();

  async function reject(reason, detail = null, device = null) {
    if (!otbrId) {
      console.warn(`[MQTT][FTD_JOIN] Drop without response: ${reason}`);
      return;
    }

    const responsePayload = {
      event: 'ftd_join_response',
      request_id: requestId,
      otbr_id: otbrId,
      ftd_eui64: ftdEui64,
      ftd_ipv6: ftdIpv6,
      peer_ipv6: peerIpv6,
      authorized: false,
      action: 'none',
      reason,
      detail,
      timestamp: new Date().toISOString(),
    };

    await publishFtdJoinResponse(otbrId, responsePayload);

    if (device) {
      await updateDeviceFtdJoinDataset(device, topic, payload, responsePayload, reason);
    }

    io.emit('ftd_join_request_update', {
      ...responsePayload,
      source_payload: payload,
    });
  }

  if (!topicOtbrId || !otbrId) {
    await reject('missing_otbr_id');
    return;
  }

  if (payloadOtbrId && topicOtbrId && payloadOtbrId !== topicOtbrId) {
    await reject('topic_payload_otbr_id_mismatch', `topic=${topicOtbrId} payload=${payloadOtbrId}`);
    return;
  }

  if (!ftdEui64 || !isValidEui64(ftdEui64)) {
    await reject('invalid_ftd_eui64');
    return;
  }

  if (!ftdIpv6) {
    await reject('missing_ftd_ipv6');
    return;
  }

  const otbr = await Otbr.findOne({
    where: { otbr_id: otbrId },
  });

  if (!otbr) {
    await reject('otbr_not_registered');
    return;
  }

  const device = await findDeviceByEui64(ftdEui64);

  if (!device) {
    await reject('ftd_not_registered');
    return;
  }

  const deviceNodeClass =
    normalizeNodeClassName(device.node_class) ||
    normalizeNodeClassCode(device.node_class_code) ||
    normalizeNodeClassCode(device.node_class_id) ||
    NODE_CLASSES.NODE_FTD;

  if (deviceNodeClass.name !== NODE_CLASSES.NODE_FTD.name) {
    await reject('device_is_not_node_ftd', `node_class=${deviceNodeClass.name}`, device);
    return;
  }

  const registeredOtbrId = normalizeString(device.otbr_id);

  if (!registeredOtbrId) {
    await reject('ftd_not_bound_to_otbr', null, device);
    return;
  }

  if (registeredOtbrId !== otbrId) {
    await reject(
      'ftd_registered_to_different_otbr',
      `registered=${registeredOtbrId} incoming=${otbrId}`,
      device,
    );
    return;
  }

  if (flag !== 'factory_pskd') {
    const responsePayload = {
      event: 'ftd_join_response',
      request_id: requestId,
      otbr_id: otbrId,
      ftd_eui64: ftdEui64,
      ftd_ipv6: ftdIpv6,
      authorized: false,
      action: 'none',
      reason: 'no_pskd_required',
      detail: `flag=${flag}`,
      timestamp: nowIso,
    };

    await publishFtdJoinResponse(otbrId, responsePayload);
    await updateDeviceFtdJoinDataset(device, topic, payload, responsePayload, 'no_pskd_required');

    io.emit('ftd_join_request_update', {
      ...responsePayload,
      source_payload: payload,
    });

    console.log(
      `[MQTT][FTD_JOIN] No PSKd generated eui64=${ftdEui64} otbr_id=${otbrId} flag=${flag}`,
    );
    return;
  }

  const cacheKey = buildFtdJoinCacheKey(otbrId, ftdEui64, flag);
  const cached = getCachedFtdJoinResponse(cacheKey);

  let responsePayload;

  if (cached) {
    responsePayload = {
      ...cached.response,
      request_id: requestId,
      reused: true,
      timestamp: nowIso,
    };
  } else {
    const pskd = generateRandomPskd();

    responsePayload = {
      event: 'ftd_join_response',
      request_id: requestId,
      otbr_id: otbrId,
      ftd_eui64: ftdEui64,
      ftd_ipv6: ftdIpv6,
      peer_ipv6: peerIpv6 || '',
      authorized: true,
      action: 'send_pskd_and_add_joiner',
      pskd,
      pskd_hint: buildPskdHint(pskd),
      commission_timeout_s: DEFAULT_COMMISSION_TIMEOUT_S,
      timestamp: nowIso,
    };

    setCachedFtdJoinResponse(cacheKey, responsePayload);
  }

  await publishFtdJoinResponse(otbrId, responsePayload);
  await updateDeviceFtdJoinDataset(
    device,
    topic,
    payload,
    responsePayload,
    responsePayload.reused ? 'reused_cached_pskd' : 'generated_pskd',
  );

  await saveCommissionLog({
    otbr_id: otbrId,
    target_id: ftdEui64,
    status: 'INFO',
    step: responsePayload.reused ? 'server_reused_pskd' : 'server_generated_pskd',
    message: responsePayload.reused
      ? 'Reused cached PSKd for Node-OTBR relayed FTD join request'
      : 'Generated PSKd for Node-OTBR relayed FTD join request',
    payload: {
      ...payload,
      pskd_hint: responsePayload.pskd_hint,
      pskd: undefined,
      authorized: true,
      commission_timeout_s: responsePayload.commission_timeout_s,
    },
    created_at: new Date(),
  });

  io.emit('ftd_join_request_update', {
    ...responsePayload,
    pskd: undefined,
    source_payload: payload,
  });

  console.log(
    `[MQTT][FTD_JOIN] authorized otbr_id=${otbrId} eui64=${ftdEui64} ` +
      `pskd=${responsePayload.pskd_hint} reused=${responsePayload.reused ? 1 : 0}`,
  );
}
