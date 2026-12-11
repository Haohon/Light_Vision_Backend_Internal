// s5-api/src/services/mqtt/otbrHeartbeat.js
// Incoming: mainserver/otbr_heartbeat/{otbr_id}.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import Otbr from '../../models/OTBR.js';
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

function extractOtbrIdFromOtbrHeartbeatTopic(topic) {
  // mainserver/otbr_heartbeat/{otbr_id}
  const parts = topic.split('/');

  if (parts.length >= 3 && parts[0] === 'mainserver' && parts[1] === 'otbr_heartbeat') {
    return parts[2];
  }

  return null;
}

/* =========================================================
   Optional OTBR JSON Heartbeat Handler
   Topic: mainserver/otbr_heartbeat/{otbr_id}
   ========================================================= */

export async function handleOtbrHeartbeat(topic, msgStr, io) {
  const parsed = safeJsonParse(msgStr);

  if (!parsed.ok) {
    console.warn('[MQTT][OTBR] otbr_heartbeat ignored: invalid JSON');
    return;
  }

  const payload = parsed.data;
  const topicOtbrId = extractOtbrIdFromOtbrHeartbeatTopic(topic);

  const otbrId = normalizeString(payload.otbr_id) || topicOtbrId;
  const eui64 = normalizeEui64(payload.eui64);
  const payloadOtbrType = normalizeOtbrTypeFromPayload(payload, null);
  const defaultOtbrType = payloadOtbrType || 'NODE_OTBR';
  const nodeClass = resolveNodeClassFromPayload(payload) || NODE_CLASSES.NODE_OTBR;
  const seenAt = new Date();

  if (!otbrId) {
    console.warn('[MQTT][OTBR] otbr_heartbeat ignored: missing otbr_id');
    return;
  }

  try {
    const [otbr, created] = await Otbr.findOrCreate({
      where: { otbr_id: otbrId },
      defaults: {
        otbr_id: otbrId,
        otbr_type: defaultOtbrType,
        eui64: eui64 && isValidEui64(eui64) ? eui64 : null,
        online: true,
        last_seen_at: seenAt,
        uptime_s: Number.isFinite(Number(payload.uptime_s)) ? Number(payload.uptime_s) : null,
        nat64_prefix: normalizeString(payload.nat64_prefix),
        ...buildNodeClassCreateFields(Otbr, nodeClass),
        dataset: buildDataset(
          {},
          'last_otbr_heartbeat',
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
        eui64: eui64 && isValidEui64(eui64) ? eui64 : otbr.eui64,
        online: true,
        last_seen_at: seenAt,
        uptime_s: Number.isFinite(Number(payload.uptime_s))
          ? Number(payload.uptime_s)
          : otbr.uptime_s,
        nat64_prefix: normalizeString(payload.nat64_prefix) || otbr.nat64_prefix,
        dataset: buildDataset(
          otbr.dataset,
          'last_otbr_heartbeat',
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

    io.emit('otbr_heartbeat_update', {
      otbr_id: otbrId,
      eui64,
      otbr_type: otbrType,
      node_class: nodeClass.name,
      node_class_code: nodeClass.code,
      node_class_id: nodeClass.id,
      online: true,
      last_seen_at: seenAt.toISOString(),
      payload,
    });

    console.log(
      `[MQTT][OTBR] heartbeat updated otbr_id=${otbrId} eui64=${eui64 || '-'} online=true`,
    );
  } catch (err) {
    console.error('[MQTT][OTBR] Failed to update otbr heartbeat:', err.message);
  }
}
