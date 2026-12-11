// s5-api/src/services/mqtt/nodeOtbrKwhReport.js
// Incoming: mainserver/node_otbr/{otbr_id}/kwh_report/{eui64}, a Node-OTBR's
// own cumulative kWh.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import Otbr from '../../models/OTBR.js';
import { saveKwhReport } from '../kwhReportService.js';
import {
  NODE_CLASSES,
  applyNodeClassUpdateFields,
  buildDataset,
  buildNodeClassCreateFields,
  isValidEui64,
  normalizeEui64,
  normalizeString,
  safeJsonParse,
} from './common.js';

function extractNodeOtbrKwhReportTopicParts(topic) {
  // Node-OTBR own cumulative kWh report:
  // mainserver/node_otbr/{otbr_id}/kwh_report/{otbr_eui64}
  const parts = topic.split('/');

  if (
    parts.length >= 5 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'node_otbr' &&
    parts[3] === 'kwh_report'
  ) {
    return {
      otbr_id: normalizeString(parts[2]),
      eui64: normalizeEui64(parts[4]),
      topic_family: 'node_otbr_self_kwh_report',
    };
  }

  return {
    otbr_id: null,
    eui64: null,
    topic_family: null,
  };
}

/* =========================================================
   Node-OTBR Own kWh Report Handler
   Topic: mainserver/node_otbr/{otbr_id}/kwh_report/{otbr_eui64}
   ========================================================= */

export async function handleNodeOtbrKwhReport(topic, msgStr, io) {
  const topicParts = extractNodeOtbrKwhReportTopicParts(topic);
  const parsed = safeJsonParse(msgStr);

  if (!parsed.ok) {
    console.error('[MQTT][OTBR_KWH] Invalid kwh_report JSON:', parsed.error.message);
    return;
  }

  const payload = parsed.data;
  const topicOtbrId = normalizeString(topicParts.otbr_id);
  const payloadOtbrId = normalizeString(payload.otbr_id);
  const otbrId = payloadOtbrId || topicOtbrId;

  const topicEui64 = normalizeEui64(topicParts.eui64);
  const payloadEui64 = normalizeEui64(payload.eui64 || payload.otbr_eui64);
  const eui64 = payloadEui64 || topicEui64;

  if (!topicOtbrId || !otbrId) {
    console.warn(`[MQTT][OTBR_KWH] rejected kwh_report: missing otbr_id topic=${topic}`);
    return;
  }

  if (payloadOtbrId && topicOtbrId && payloadOtbrId !== topicOtbrId) {
    console.warn(
      `[MQTT][OTBR_KWH][SECURITY] rejected kwh_report: topic/payload otbr_id mismatch ` +
        `topic_otbr_id=${topicOtbrId} payload_otbr_id=${payloadOtbrId} topic=${topic}`,
    );
    return;
  }

  if (!eui64 || !isValidEui64(eui64)) {
    console.warn(`[MQTT][OTBR_KWH] rejected kwh_report: invalid eui64 topic=${topic}`);
    return;
  }

  if (topicEui64 && payloadEui64 && topicEui64 !== payloadEui64) {
    console.warn(
      `[MQTT][OTBR_KWH][SECURITY] rejected kwh_report: topic/payload eui64 mismatch ` +
        `topic_eui64=${topicEui64} payload_eui64=${payloadEui64} otbr_id=${otbrId}`,
    );
    return;
  }

  const totalKwh = Number(payload.total_kwh);
  const totalWh = Number(payload.total_wh);

  if (!Number.isFinite(totalKwh) && !Number.isFinite(totalWh)) {
    console.warn(
      `[MQTT][OTBR_KWH] rejected kwh_report: missing total_kwh/total_wh eui64=${eui64} otbr_id=${otbrId}`,
    );
    return;
  }

  const reportType = normalizeString(payload.report_type) || 'unknown';
  const reportSlot = normalizeString(payload.report_slot) || null;
  const msgId = payload.msg_id ?? null;
  const seenAt = new Date();
  const seenAtIso = seenAt.toISOString();
  const nodeClass = NODE_CLASSES.NODE_OTBR;

  try {
    const [otbr] = await Otbr.findOrCreate({
      where: { otbr_id: otbrId },
      defaults: {
        otbr_id: otbrId,
        otbr_type: 'NODE_OTBR',
        eui64,
        online: true,
        last_seen_at: seenAt,
        ...buildNodeClassCreateFields(Otbr, nodeClass),
        dataset: buildDataset(
          {},
          'last_kwh_report',
          {
            ...payload,
            otbr_id: otbrId,
            eui64,
            otbr_eui64: eui64,
            total_kwh: Number.isFinite(totalKwh) ? totalKwh : null,
            total_wh: Number.isFinite(totalWh) ? totalWh : null,
            report_type: reportType,
            report_slot: reportSlot,
            msg_id: msgId,
            node_class: nodeClass.name,
            node_class_code: nodeClass.code,
            node_class_id: nodeClass.id,
            topic_family: topicParts.topic_family,
            received_at: seenAtIso,
          },
          topic,
        ),
      },
    });

    const updatePayload = {
      eui64: eui64 || otbr.eui64,
      online: true,
      last_seen_at: seenAt,
      dataset: buildDataset(
        otbr.dataset,
        'last_kwh_report',
        {
          ...payload,
          otbr_id: otbrId,
          eui64,
          otbr_eui64: eui64,
          total_kwh: Number.isFinite(totalKwh) ? totalKwh : null,
          total_wh: Number.isFinite(totalWh) ? totalWh : null,
          report_type: reportType,
          report_slot: reportSlot,
          msg_id: msgId,
          node_class: nodeClass.name,
          node_class_code: nodeClass.code,
          node_class_id: nodeClass.id,
          topic_family: topicParts.topic_family,
          received_at: seenAtIso,
        },
        topic,
      ),
    };

    applyNodeClassUpdateFields(otbr, updatePayload, nodeClass);
    await otbr.update(updatePayload);

    await saveKwhReport({
      ...payload,
      node_id: otbrId,
      lantern_id: otbr.lantern_id || null,
      group_id: payload.group_id || otbr.group_id || null,
      otbr_id: otbrId,
      eui64,
      otbr_eui64: eui64,
      total_kwh: Number.isFinite(totalKwh) ? totalKwh : null,
      total_wh: Number.isFinite(totalWh) ? totalWh : null,
      report_type: reportType,
      report_slot: reportSlot,
      node_class: nodeClass.name,
      raw_payload: payload,
    });

    io.emit('otbr_kwh_report_update', {
      otbr_id: otbrId,
      eui64,
      otbr_eui64: eui64,
      node_class: nodeClass.name,
      node_class_code: nodeClass.code,
      node_class_id: nodeClass.id,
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
      `[MQTT][OTBR_KWH] accepted otbr_id=${otbrId} eui64=${eui64} ` +
        `msg_id=${msgId ?? '-'} report_type=${reportType} total_kwh=${Number.isFinite(totalKwh) ? totalKwh : '-'} ` +
        `total_wh=${Number.isFinite(totalWh) ? totalWh : '-'}`,
    );
  } catch (err) {
    console.error('[MQTT][OTBR_KWH] Failed to handle kwh_report:', err.message);
  }
}
