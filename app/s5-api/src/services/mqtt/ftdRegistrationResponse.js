// s5-api/src/services/mqtt/ftdRegistrationResponse.js
// Incoming: mainserver/ftd_response/{eui64}.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import { findDeviceByEui64 } from './common.js';

// mainserver/ftd_response/{eui64}: an OTBR's answer to an FTD registration.
export async function handleFtdRegistrationResponse(msgStr, io) {
  try {
    const data = JSON.parse(msgStr);

    if (data.commissioned === 1) {
      const eui = (data.eui64 || '').toUpperCase();

      const device = await findDeviceByEui64(eui);

      if (device) {
        await device.update({ status: 'commissioned' });
        console.log(`[MQTT] Device ${eui} status -> commissioned`);
      } else {
        console.warn(`[MQTT] Device ${eui} not found in DB`);
      }
    }

    io.emit('ftd_registration_response', data);
  } catch (err) {
    console.error('[MQTT Handler] Failed to parse MQTT (ftd_response):', err.message);
  }
}
