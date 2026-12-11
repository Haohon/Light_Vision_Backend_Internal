// s5-api/src/services/mqtt/deleteAcks.js
// FTD delete requests waiting for their ACK. The ACK arrives on
// mainserver/otbr_status (Node-OTBR) or mainserver/ftd_delete_response (R5).
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import { normalizeEui64, normalizeString } from './common.js';

export const pendingDeleteAcks = new Map();

export function resolvePendingDeleteAckFromPayload(data = {}, sourceTopic = null, io = null) {
  const otbrId = normalizeString(data.otbr_id);

  // Important:
  // For Node-OTBR result:
  //   eui64     = OTBR EUI64
  //   ftd_eui64 = target FTD EUI64
  const ftdEui = normalizeEui64(data.ftd_eui64 || data.target_eui64 || data.node_id || data.eui64);

  if (!otbrId || !ftdEui) {
    console.warn('[MQTT][DELETE_ACK] Missing otbr_id or target FTD EUI64', {
      sourceTopic,
      otbr_id: data.otbr_id,
      eui64: data.eui64,
      ftd_eui64: data.ftd_eui64,
      node_id: data.node_id,
    });
    return false;
  }

  const key = `${otbrId}:${ftdEui}`;
  const pending = pendingDeleteAcks.get(key);

  const ok =
    data.ok === 1 ||
    data.ok === true ||
    String(data.result || '').toLowerCase() === 'ok' ||
    String(data.result || '').toLowerCase() === 'success';

  const reason = data.reason || data.detail || data.leave_status || data.registry_status || null;

  if (pending) {
    clearTimeout(pending.timer);
    pendingDeleteAcks.delete(key);

    pending.resolve({
      ok,
      reason,
      raw: data,
      sourceTopic,
    });

    console.log('[MQTT][DELETE_ACK] Resolved pending delete ack', {
      key,
      ok,
      reason,
      sourceTopic,
    });
  } else {
    console.warn('[MQTT][DELETE_ACK] No pending delete ack found', {
      key,
      ok,
      reason,
      sourceTopic,
    });
  }

  if (io) {
    io.emit('ftd_delete_response', {
      ...data,
      ok: ok ? 1 : 0,
      eui64: ftdEui,
      otbr_id: otbrId,
      source_topic: sourceTopic,
    });
  }

  return Boolean(pending);
}
