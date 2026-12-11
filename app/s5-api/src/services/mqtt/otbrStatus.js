// s5-api/src/services/mqtt/otbrStatus.js
// Incoming: mainserver/otbr_status/{otbr_id}.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import Otbr from '../../models/OTBR.js';
import { handleOtaStatusMessage } from '../otaRolloutService.js';
import {
  NODE_CLASSES,
  applyNodeClassUpdateFields,
  buildDataset,
  buildNodeClassCreateFields,
  isValidEui64,
  normalizeEui64,
  normalizeOtbrTypeFromPayload,
  normalizeString,
  resolveNodeClassFromPayload,
  safeJsonParse,
} from './common.js';
import { resolvePendingDeleteAckFromPayload } from './deleteAcks.js';

function resolveOnlineFromPayload(payload = {}) {
  const status = normalizeString(payload.status)?.toLowerCase();

  if (!status) return true;

  return ['online', 'running', 'ready', 'up', 'connected'].includes(status);
}

function extractOtbrIdFromStatusTopic(topic) {
  // mainserver/otbr_status/{otbr_id}
  const parts = topic.split('/');

  if (parts.length >= 3 && parts[0] === 'mainserver' && parts[1] === 'otbr_status') {
    return parts[2];
  }

  return null;
}

/* =========================================================
   OTBR Gateway Status Handler
   Topic: mainserver/otbr_status/{otbr_id}
   ========================================================= */

async function handleOtbrGatewayStatus(topic, msgStr, io) {
  const parsed = safeJsonParse(msgStr);

  if (!parsed.ok) {
    console.error('[MQTT][OTBR] Invalid gateway_status JSON:', parsed.error.message);
    return;
  }

  const payload = parsed.data;
  const topicOtbrId = extractOtbrIdFromStatusTopic(topic);

  const otbrId = normalizeString(payload.otbr_id) || topicOtbrId;
  const eui64 = normalizeEui64(payload.eui64);
  const payloadOtbrType = normalizeOtbrTypeFromPayload(payload, null);
  const defaultOtbrType = payloadOtbrType || 'NODE_OTBR';
  const nodeClass = resolveNodeClassFromPayload(payload) || NODE_CLASSES.NODE_OTBR;
  const isOnline = resolveOnlineFromPayload(payload);
  const seenAt = new Date();

  if (!otbrId) {
    console.warn('[MQTT][OTBR] gateway_status ignored: missing otbr_id');
    return;
  }

  if (eui64 && !isValidEui64(eui64)) {
    console.warn(`[MQTT][OTBR] gateway_status ignored: invalid eui64=${eui64}`);
    return;
  }

  try {
    const [otbr, created] = await Otbr.findOrCreate({
      where: { otbr_id: otbrId },
      defaults: {
        otbr_id: otbrId,
        otbr_type: defaultOtbrType,
        eui64,
        online: isOnline,
        last_seen_at: seenAt,
        uptime_s: Number.isFinite(Number(payload.uptime_s)) ? Number(payload.uptime_s) : null,
        nat64_prefix: normalizeString(payload.nat64_prefix),
        ...buildNodeClassCreateFields(Otbr, nodeClass),
        dataset: buildDataset(
          {},
          'last_gateway_status',
          {
            ...payload,
            node_class: nodeClass.name,
            node_class_code: nodeClass.code,
            node_class_id: nodeClass.id,
          },
          topic,
        ),
      },
    });

    const otbrType = payloadOtbrType || otbr.otbr_type || defaultOtbrType;

    if (!created) {
      const updatePayload = {
        otbr_type: otbrType,
        eui64: eui64 || otbr.eui64,
        online: isOnline,
        last_seen_at: seenAt,
        uptime_s: Number.isFinite(Number(payload.uptime_s))
          ? Number(payload.uptime_s)
          : otbr.uptime_s,
        nat64_prefix: normalizeString(payload.nat64_prefix) || otbr.nat64_prefix,
        dataset: buildDataset(
          otbr.dataset,
          'last_gateway_status',
          {
            ...payload,
            node_class: nodeClass.name,
            node_class_code: nodeClass.code,
            node_class_id: nodeClass.id,
          },
          topic,
        ),
      };

      applyNodeClassUpdateFields(otbr, updatePayload, nodeClass);
      await otbr.update(updatePayload);
    }

    io.emit('otbr_status_update', {
      otbr_id: otbrId,
      eui64,
      otbr_type: otbrType,
      node_class: nodeClass.name,
      node_class_code: nodeClass.code,
      node_class_id: nodeClass.id,
      online: isOnline,
      status: isOnline ? 'online' : 'offline',
      last_seen_at: seenAt.toISOString(),
      payload,
    });

    console.log(
      `[MQTT][OTBR] gateway_status updated otbr_id=${otbrId} eui64=${eui64 || '-'} type=${otbrType} online=${isOnline}`,
    );
  } catch (err) {
    console.error('[MQTT][OTBR] Failed to update gateway_status:', err.message);
  }
}

// mainserver/otbr_status/{otbr_id}: a Node-OTBR delete ACK, an OTA update
// status, or the gateway's own status.
export async function handleOtbrStatusMessage(topic, msgStr, io) {
  try {
    const data = JSON.parse(msgStr);

    /*
     * Node-OTBR delete/decommission ACK.
     *
     * Node-OTBR returns delete results through the generic OTBR status
     * topic, while R5/Raspberry Pi OTBR continues using the legacy
     * mainserver/ftd_delete_response/{eui64} topic.
     *
     * Keep this branch event-specific so normal OTBR status and the
     * existing R5 arrangement are not disturbed.
     */
    if (data?.event === 'delete_ftd_result') {
      resolvePendingDeleteAckFromPayload(data, topic, io);
      return;
    }

    if (await handleOtaStatusMessage(topic, data, io)) {
      return;
    }
    if (data?.event === 'ota_update_status') {
      return;
    }
  } catch (err) {
    console.error('[MQTT][OTBR_STATUS] Failed to parse/handle OTBR status:', err.message);
  }

  await handleOtbrGatewayStatus(topic, msgStr, io);
}
