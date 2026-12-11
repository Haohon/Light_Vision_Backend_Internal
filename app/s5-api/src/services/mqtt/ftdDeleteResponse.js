// s5-api/src/services/mqtt/ftdDeleteResponse.js
// Incoming: mainserver/ftd_delete_response/{eui64}.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import { resolvePendingDeleteAckFromPayload } from './deleteAcks.js';

// mainserver/ftd_delete_response/{eui64}: an R5 / Raspberry Pi OTBR's delete ACK.
export async function handleFtdDeleteResponse(topic, msgStr, io) {
  try {
    const data = JSON.parse(msgStr);
    resolvePendingDeleteAckFromPayload(data, topic, io);
  } catch (err) {
    console.error('[MQTT Handler] Failed to parse MQTT (ftd_delete_response):', err.message);
  }
}
