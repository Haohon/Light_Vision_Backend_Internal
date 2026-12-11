// s5-api/src/services/mqtt/commissionStatus.js
// Incoming: mainserver/commission_status/{otbr_id}/{target}.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import Device from '../../models/Device.js';
import { saveCommissionLog } from '../commissionLogService.js';

// mainserver/commission_status/{otbr_id}/{target}: a commissioning step's result.
export async function handleCommissionStatus(topic, msgStr, io) {
  try {
    const parts = topic.split('/');

    const otbr_id = parts[2] || 'unknown_otbr';
    const target_id = parts[3] || 'unknown_target';

    let payload;

    try {
      payload = JSON.parse(msgStr);
    } catch (err) {
      console.error('[MQTT Handler] Invalid JSON on commission_status:', err.message);

      payload = {
        raw: msgStr,
        parse_error: err.message,
      };
    }

    const status = payload.status || 'INFO';
    const step = payload.step || 'unknown_step';

    const messageText = payload.message || (payload.details && payload.details.raw_cli) || null;

    const node_id = payload.node_id || null;
    const eui64 = payload.eui64 || target_id || null;
    const reason = payload.reason || null;
    const timestamp = payload.timestamp || new Date().toISOString();
    const created_at = new Date(timestamp);

    if (status === 'success' && eui64) {
      try {
        const euiUp = eui64.toUpperCase();
        const euiLower = eui64.toLowerCase();

        let device = await Device.findOne({
          where: { eui64: euiUp },
        });

        if (!device) {
          device = await Device.findOne({
            where: { eui64: euiLower },
          });
        }

        if (!device && node_id) {
          device = await Device.findOne({
            where: { node_id },
          });
        }

        if (!device) {
          console.warn(
            '[MQTT Handler] Commission success but device not found in DB:',
            'eui64=',
            eui64,
            'node_id=',
            node_id,
          );
        } else {
          if (device.status !== 'commissioned') {
            await device.update({ status: 'commissioned' });

            console.log(
              `[MQTT Handler] Device ${device.eui64} marked as COMMISSIONED (node_id=${device.node_id})`,
            );
          } else {
            console.log(`[MQTT Handler] Device ${device.eui64} already commissioned — no change`);
          }
        }
      } catch (err) {
        console.error('[MQTT Handler] Failed to update device status:', err.message);
      }
    }

    io.emit('commission_status_update', {
      otbr_id,
      node_id,
      eui64,
      status,
      reason,
      step,
      message: messageText,
      timestamp,
    });

    const logRow = await saveCommissionLog({
      otbr_id,
      target_id,
      status,
      step,
      message: messageText,
      payload,
      created_at,
    });

    if (logRow) {
      console.log(`[MQTT] Commission log saved: ${otbr_id} / ${target_id} / ${status} / ${step}`);
    } else {
      console.log(
        `[MQTT] Commission log skipped (already commissioned): ${otbr_id} / ${target_id} / ${status} / ${step}`,
      );
    }
  } catch (err) {
    console.error('[MQTT Handler] Failed to handle commission_status:', err.message);
  }
}
