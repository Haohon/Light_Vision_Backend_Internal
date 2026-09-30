// s5-api/src/services/otbrCommissioningAdapter.js
import {
  publishFTDRegistration,
  publishOtbrCommission,
} from './mqttHandler.js';

export const OTBR_TYPES = {
  NODE_OTBR: 'NODE_OTBR',
  R5_OTBR: 'R5_OTBR',
};

/**
 * Project rule:
 * - NODE_OTBR = ESP32-C6 Node-OTBR
 * - R5_OTBR   = Raspberry Pi OTBR / R5 OTBR
 *
 * Any legacy Raspberry Pi naming is normalized to R5_OTBR.
 */
export function normalizeOtbrType(otbr) {
  const raw = String(
    otbr?.otbr_type ||
    otbr?.type ||
    otbr?.platform ||
    otbr?.mode ||
    ''
  )
    .trim()
    .toUpperCase()
    .replace(/-/g, '_');

  if (raw === 'NODE_OTBR') {
    return OTBR_TYPES.NODE_OTBR;
  }

  if (
    raw === 'R5_OTBR' ||
    raw === 'RPI_OTBR' ||
    raw === 'RASPBERRY_PI_OTBR' ||
    raw === 'RASPBERRYPI_OTBR'
  ) {
    return OTBR_TYPES.R5_OTBR;
  }

  /**
   * Safe default:
   * Your existing production/legacy OTBR is R5/Raspberry Pi OTBR.
   * If a Node-OTBR sends gateway_status/heartbeat properly, mqttHandler
   * should already update otbr_type to NODE_OTBR.
   */
  return OTBR_TYPES.R5_OTBR;
}

/**
 * Sends commissioning request using the correct OTBR implementation.
 *
 * NODE_OTBR:
 *   Uses existing publishOtbrCommission()
 *   Topic: otbr/{otbr_id}/commission
 *
 * R5_OTBR:
 *   Uses existing publishFTDRegistration()
 *   Topic: otbr/{otbr_id}/register_ftd
 */
export async function sendCommissioningToOtbr({
  otbr,
  request_id,
  targets,
}) {
  if (!otbr) {
    throw new Error('OTBR is required');
  }

  if (!Array.isArray(targets) || targets.length === 0) {
    throw new Error('targets must be a non-empty array');
  }

  const otbr_id = otbr.otbr_id;
  const otbrType = normalizeOtbrType(otbr);

  if (!otbr_id) {
    throw new Error('otbr.otbr_id is required');
  }

  if (otbrType === OTBR_TYPES.NODE_OTBR) {
    const devices = targets.map((target) => ({
      eui64: target.eui64,
      node_id: target.node_id || target.eui64,
      group_id: target.group_id || null,
      request_id,
    }));

    await publishOtbrCommission(otbr_id, devices);

    return {
      ok: true,
      otbr_type: otbrType,
      publish_mode: 'node_otbr_commission_batch',
      topic_hint: `otbr/${otbr_id}/commission`,
      count: devices.length,
    };
  }

  if (otbrType === OTBR_TYPES.R5_OTBR) {
    const results = [];

    for (const target of targets) {
      await publishFTDRegistration({
        otbr_id,
        eui64: target.eui64,
        node_id: target.node_id || target.eui64,
        group_id: target.group_id || null,
      });

      results.push({
        eui64: target.eui64,
        node_id: target.node_id || target.eui64,
        status: 'sent',
        publish_mode: 'r5_otbr_register_ftd',
        topic_hint: `otbr/${otbr_id}/register_ftd`,
      });
    }

    return {
      ok: true,
      otbr_type: otbrType,
      publish_mode: 'r5_otbr_register_ftd',
      count: results.length,
      results,
    };
  }

  throw new Error(`Unsupported OTBR type: ${otbrType}`);
}