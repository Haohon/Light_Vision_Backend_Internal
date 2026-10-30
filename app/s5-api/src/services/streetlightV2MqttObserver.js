import { Op, fn, col, where } from 'sequelize';
import mqtt from '../config/mqtt.js';
import Device from '../models/Device.js';
import { normalizeCompactHeartbeat } from './streetlightRuleEngineV2.js';
import { evaluateAndPersistStreetlightHeartbeat } from './streetlightLiveEvaluationService.js';

let observerStarted = false;

function parseCompactTimestamp(value) {
  const token = String(value || '').trim();
  if (!token) return null;
  if (/^\d{10,13}$/.test(token)) {
    const numeric = Number(token);
    return new Date(token.length === 10 ? numeric * 1000 : numeric).toISOString();
  }
  const explicit = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(token);
  if (!explicit) return null;
  const ms = Date.parse(token);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function topicIdentity(topic = '') {
  const parts = String(topic).split('/');
  const heartbeatIndex = parts.lastIndexOf('heartbeat');
  return heartbeatIndex >= 0 ? String(parts[heartbeatIndex + 1] || '').trim() : '';
}

async function findDevice(identity) {
  const normalized = String(identity || '')
    .trim()
    .replace(/^0x/i, '')
    .toUpperCase();
  if (!normalized) return null;
  return Device.findOne({
    where: {
      [Op.or]: [
        where(fn('upper', col('eui64')), normalized),
        where(fn('upper', col('node_id')), normalized),
      ],
    },
  });
}

export function startStreetlightV2MqttObserver(io = null) {
  if (observerStarted) return;
  observerStarted = true;
  mqtt.on('message', (topic, payload) => {
    if (!String(topic).includes('heartbeat')) return;
    const raw = payload.toString();
    if (!raw.includes('|')) return;
    void (async () => {
      const receivedAt = new Date();
      const canonical = normalizeCompactHeartbeat(raw, {
        receivedAt,
        parseTimestamp: parseCompactTimestamp,
      });
      const payloadIdentity = canonical.node_id || raw.split('|')[1] || null;
      const identity = payloadIdentity || topicIdentity(topic);
      const device = await findDevice(identity);
      await evaluateAndPersistStreetlightHeartbeat(
        {
          canonical_v2: { ...canonical, node_id: canonical.node_id || identity },
          data_source: 'COMPACT_HEARTBEAT',
          lantern_id: device?.lantern_id || null,
          eui64: device?.eui64 || identity,
          node_id: device?.node_id || identity,
          group_id: device?.group_id || null,
          otbr_id: device?.otbr_id || null,
        },
        { io, now: receivedAt },
      );
    })().catch((error) => {
      console.error('[streetlight-v2][mqtt-observer] evaluation failed:', error.message);
    });
  });
  console.log('[streetlight-v2] passive exact-format MQTT observer started');
}
