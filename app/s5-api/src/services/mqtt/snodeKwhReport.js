// s5-api/src/services/mqtt/snodeKwhReport.js
// Incoming: mainserver/{otbr|node_ftd}/{otbr_id}/snode/kwh_report/{eui64}, a
// Node-FTD's cumulative kWh.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import { saveKwhReport } from '../kwhReportService.js';
import {
  NODE_CLASSES,
  buildDataset,
  findDeviceByEui64,
  isValidEui64,
  modelHasAttribute,
  normalizeEui64,
  normalizeString,
  safeJsonParse,
} from './common.js';

function extractSnodeKwhReportTopicParts(topic) {
  // Node-OTBR relayed Node-FTD cumulative kWh report:
  // mainserver/otbr/{otbr_id}/snode/kwh_report/{eui64}
  // Optional class-separated compatibility:
  // mainserver/node_ftd/{parent_otbr_id}/snode/kwh_report/{ftd_eui64}
  const parts = topic.split('/');

  if (
    parts.length >= 6 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'otbr' &&
    parts[3] === 'snode' &&
    parts[4] === 'kwh_report'
  ) {
    return {
      otbr_id: normalizeString(parts[2]),
      parent_otbr_id: normalizeString(parts[2]),
      eui64: normalizeEui64(parts[5]),
      topic_family: 'legacy_otbr_snode_kwh_report',
    };
  }

  if (
    parts.length >= 6 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'node_ftd' &&
    parts[3] === 'snode' &&
    parts[4] === 'kwh_report'
  ) {
    return {
      otbr_id: normalizeString(parts[2]),
      parent_otbr_id: normalizeString(parts[2]),
      eui64: normalizeEui64(parts[5]),
      topic_family: 'node_ftd_relayed_kwh_report',
    };
  }

  return {
    otbr_id: null,
    parent_otbr_id: null,
    eui64: null,
    topic_family: null,
  };
}

/* =========================================================
   Device / S-NODE kWh Report Handler
   Topic: mainserver/otbr/{otbr_id}/snode/kwh_report/{eui64}
   ========================================================= */

export async function handleSnodeKwhReport(topic, msgStr, io) {
  const topicParts = extractSnodeKwhReportTopicParts(topic);
  const parsed = safeJsonParse(msgStr);

  if (!parsed.ok) {
    console.error('[MQTT][KWH] Invalid kwh_report JSON:', parsed.error.message);
    return;
  }

  const payload = parsed.data;
  const topicOtbrId = normalizeString(topicParts.otbr_id);
  const payloadOtbrId = normalizeString(payload.otbr_id);
  const otbrId = payloadOtbrId || topicOtbrId;

  const topicEui64 = normalizeEui64(topicParts.eui64);
  const payloadEui64 = normalizeEui64(payload.eui64);
  const eui64 = payloadEui64 || topicEui64;

  if (!topicOtbrId || !otbrId) {
    console.warn(`[MQTT][KWH] rejected kwh_report: missing otbr_id topic=${topic}`);
    return;
  }

  if (payloadOtbrId && topicOtbrId && payloadOtbrId !== topicOtbrId) {
    console.warn(
      `[MQTT][KWH][SECURITY] rejected kwh_report: topic/payload otbr_id mismatch ` +
        `topic_otbr_id=${topicOtbrId} payload_otbr_id=${payloadOtbrId} topic=${topic}`,
    );
    return;
  }

  if (!eui64 || !isValidEui64(eui64)) {
    console.warn(`[MQTT][KWH] rejected kwh_report: invalid eui64 topic=${topic}`);
    return;
  }

  if (topicEui64 && payloadEui64 && topicEui64 !== payloadEui64) {
    console.warn(
      `[MQTT][KWH][SECURITY] rejected kwh_report: topic/payload eui64 mismatch ` +
        `topic_eui64=${topicEui64} payload_eui64=${payloadEui64} otbr_id=${otbrId}`,
    );
    return;
  }

  const totalKwh = Number(payload.total_kwh);
  const totalWh = Number(payload.total_wh);

  if (!Number.isFinite(totalKwh) && !Number.isFinite(totalWh)) {
    console.warn(
      `[MQTT][KWH] rejected kwh_report: missing total_kwh/total_wh eui64=${eui64} otbr_id=${otbrId}`,
    );
    return;
  }

  const reportType = normalizeString(payload.report_type) || 'unknown';
  const reportSlot = normalizeString(payload.report_slot) || null;
  const msgId = payload.msg_id ?? null;
  const seenAt = new Date();
  const seenAtIso = seenAt.toISOString();

  try {
    const device = await findDeviceByEui64(eui64);
    let deviceMeta = {};

    if (!device) {
      console.warn(
        `[MQTT][KWH] kwh_report received but device not found eui64=${eui64} otbr_id=${otbrId}`,
      );
    } else {
      deviceMeta = {
        node_id: device.node_id || null,
        lantern_id: device.lantern_id || null,
        group_id: device.group_id || payload.group_id || null,
      };
      const registeredOtbrId = normalizeString(device.otbr_id);

      if (registeredOtbrId && registeredOtbrId !== otbrId) {
        console.warn(
          `[MQTT][KWH][SECURITY] rejected kwh_report: FTD bound to different OTBR ` +
            `eui64=${eui64} registered=${registeredOtbrId} incoming=${otbrId}`,
        );
        return;
      }

      const updatePayload = {};

      if (modelHasAttribute(device, 'otbr_id') && !registeredOtbrId) {
        updatePayload.otbr_id = otbrId;
      }

      if (modelHasAttribute(device, 'online')) {
        updatePayload.online = true;
      }

      if (modelHasAttribute(device, 'last_seen_at')) {
        updatePayload.last_seen_at = seenAt;
      }

      if (modelHasAttribute(device, 'dataset')) {
        updatePayload.dataset = buildDataset(
          device.dataset,
          'last_kwh_report',
          {
            ...payload,
            otbr_id: otbrId,
            eui64,
            total_kwh: Number.isFinite(totalKwh) ? totalKwh : null,
            total_wh: Number.isFinite(totalWh) ? totalWh : null,
            report_type: reportType,
            report_slot: reportSlot,
            msg_id: msgId,
            node_class: NODE_CLASSES.NODE_FTD.name,
            node_class_code: NODE_CLASSES.NODE_FTD.code,
            node_class_id: NODE_CLASSES.NODE_FTD.id,
            topic_family: topicParts.topic_family,
            received_at: seenAtIso,
          },
          topic,
        );
      }

      if (Object.keys(updatePayload).length > 0) {
        await device.update(updatePayload);
      }
    }

    await saveKwhReport({
      ...payload,
      ...deviceMeta,
      otbr_id: otbrId,
      eui64,
      total_kwh: Number.isFinite(totalKwh) ? totalKwh : null,
      total_wh: Number.isFinite(totalWh) ? totalWh : null,
      report_type: reportType,
      report_slot: reportSlot,
      node_class: NODE_CLASSES.NODE_FTD.name,
      raw_payload: payload,
    });

    io.emit('snode_kwh_report_update', {
      otbr_id: otbrId,
      parent_otbr_id: otbrId,
      eui64,
      report_type: reportType,
      report_slot: reportSlot,
      msg_id: msgId,
      total_kwh: Number.isFinite(totalKwh) ? totalKwh : null,
      total_wh: Number.isFinite(totalWh) ? totalWh : null,
      node_running_hours: Number.isFinite(Number(payload.node_running_hours))
        ? Number(payload.node_running_hours)
        : null,
      lantern_running_hours: Number.isFinite(Number(payload.lantern_running_hours))
        ? Number(payload.lantern_running_hours)
        : null,
      measurement_valid: Boolean(payload.measurement_valid),
      measurement_fresh: Boolean(payload.measurement_fresh),
      received_at: seenAtIso,
      payload,
    });

    console.log(
      `[MQTT][KWH] accepted otbr_id=${otbrId} eui64=${eui64} ` +
        `msg_id=${msgId ?? '-'} report_type=${reportType} total_kwh=${Number.isFinite(totalKwh) ? totalKwh : '-'} ` +
        `total_wh=${Number.isFinite(totalWh) ? totalWh : '-'}`,
    );
  } catch (err) {
    console.error('[MQTT][KWH] Failed to handle kwh_report:', err.message);
  }
}
