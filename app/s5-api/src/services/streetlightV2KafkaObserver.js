import { Op, col, fn, where } from 'sequelize';
import kafka from '../config/kafka.js';
import Device from '../models/Device.js';
import { normalizeKafkaHeartbeat } from './streetlightRuleEngineV2.js';
import { evaluateAndPersistStreetlightHeartbeat } from './streetlightLiveEvaluationService.js';

let observerStarted = false;
let consumer = null;

const normalizeIdentity = (value) =>
  String(value || '')
    .trim()
    .replace(/^0x/i, '')
    .toUpperCase();

async function findDevice(identity) {
  const normalized = normalizeIdentity(identity);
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

export async function startStreetlightV2KafkaObserver(io = null) {
  if (observerStarted) return;
  observerStarted = true;
  consumer = kafka.consumer({
    groupId: process.env.SL_V2_KAFKA_GROUP_ID || 'streetlight-rule-engine-v2',
  });
  try {
    await consumer.connect();
    await consumer.subscribe({ topic: 'heartbeat', fromBeginning: false });
    await consumer.run({
      eachMessage: async ({ topic, message }) => {
        const receivedAt = new Date();
        try {
          const raw = JSON.parse(message.value?.toString() || '{}');
          const identity = normalizeIdentity(raw.eui64 || raw.EUI64 || raw.eui_64 || raw.node_id);
          if (!identity) return;
          const device = await findDevice(identity);
          const canonical = normalizeKafkaHeartbeat(raw, { receivedAt, topic });
          await evaluateAndPersistStreetlightHeartbeat(
            {
              ...raw,
              canonical_v2: canonical,
              data_source: 'KAFKA_HEARTBEAT',
              lantern_id: device?.lantern_id || raw.lantern_id || null,
              eui64: device?.eui64 || raw.eui64 || identity,
              node_id: device?.node_id || raw.node_id || identity,
              group_id: device?.group_id || raw.group_id || null,
              otbr_id: device?.otbr_id || raw.otbr_id || null,
            },
            { io, now: receivedAt },
          );
        } catch (error) {
          console.error('[streetlight-v2][kafka-observer] evaluation failed:', error.message);
        }
      },
    });
    console.log('[streetlight-v2] Kafka heartbeat observer started');
  } catch (error) {
    observerStarted = false;
    console.error('[streetlight-v2][kafka-observer] initialization failed:', error.message);
    try {
      await consumer?.disconnect();
    } catch {
      // Preserve the original initialization failure.
    }
    consumer = null;
  }
}

export async function stopStreetlightV2KafkaObserver() {
  await consumer?.disconnect();
  consumer = null;
  observerStarted = false;
}
