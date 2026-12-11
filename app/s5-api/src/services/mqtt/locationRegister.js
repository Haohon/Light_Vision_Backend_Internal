// s5-api/src/services/mqtt/locationRegister.js
// Incoming: mainserver/otbr/{otbr_id}/snode/location_register/{eui64}.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import Otbr from '../../models/OTBR.js';
import Device from '../../models/Device.js';
import {
  NODE_CLASSES,
  applyNodeClassUpdateFields,
  buildDataset,
  buildNodeClassCreateFields,
  isValidEui64,
  modelHasAttribute,
  normalizeEui64,
  normalizeString,
  resolveNodeClassFromPayload,
  safeJsonParse,
} from './common.js';
import { publish } from './publish.js';

function extractSnodeLocationRegisterTopicParts(topic) {
  // mainserver/otbr/{otbr_id}/snode/location_register/{eui64}
  const parts = topic.split('/');

  if (
    parts.length >= 6 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'otbr' &&
    parts[3] === 'snode' &&
    parts[4] === 'location_register'
  ) {
    return {
      otbr_id: parts[2],
      eui64: normalizeEui64(parts[5]),
    };
  }

  return {
    otbr_id: null,
    eui64: null,
  };
}

async function resolveNodeClassification({ payload = {}, topicOtbrId, eui64 }) {
  const normalizedEui64 = normalizeEui64(eui64);
  const explicitClass = resolveNodeClassFromPayload(payload);

  if (!normalizedEui64) {
    return {
      node_class: NODE_CLASSES.UNKNOWN,
      reason: 'missing_eui64',
      otbr: null,
      device: null,
    };
  }

  const otbr = await Otbr.findOne({
    where: { eui64: normalizedEui64 },
  });

  const device = await Device.findOne({
    where: { eui64: normalizedEui64 },
  });

  if (explicitClass) {
    return {
      node_class: explicitClass,
      reason: `payload_${explicitClass.name}`,
      otbr,
      device,
    };
  }

  if (otbr) {
    return {
      node_class: NODE_CLASSES.NODE_OTBR,
      reason:
        otbr.otbr_id === topicOtbrId
          ? 'fallback_matched_otbr_eui64_and_topic_otbr_id'
          : 'fallback_matched_otbr_eui64',
      otbr,
      device,
    };
  }

  if (device) {
    return {
      node_class: NODE_CLASSES.NODE_FTD,
      reason: 'fallback_matched_device_eui64',
      otbr,
      device,
    };
  }

  return {
    node_class: NODE_CLASSES.UNKNOWN,
    reason: 'eui64_not_found_in_otbr_or_device_table',
    otbr: null,
    device: null,
  };
}

export async function handleSnodeLocationRegister(topic, msgStr, io) {
  const topicParts = extractSnodeLocationRegisterTopicParts(topic);
  const parsed = safeJsonParse(msgStr);

  if (!parsed.ok) {
    console.error('[MQTT][LOCATION] Invalid location_register JSON:', parsed.error.message);
    return;
  }

  const payload = parsed.data;
  const topicOtbrId = topicParts.otbr_id;

  const otbrId = normalizeString(payload.otbr_id) || topicOtbrId;
  const eui64 = normalizeEui64(payload.eui64) || topicParts.eui64;
  const nodeId = normalizeEui64(payload.node_id) || eui64;

  const lat = Number(payload.lat ?? payload.latitude);
  const lon = Number(payload.lon ?? payload.longitude);

  if (!otbrId || !eui64 || !isValidEui64(eui64)) {
    console.warn('[MQTT][LOCATION] Ignored: invalid otbr_id/eui64', {
      otbrId,
      eui64,
      topic,
    });
    return;
  }

  const ackTopic = `otbr/${otbrId}/location_register_ack`;
  const classification = await resolveNodeClassification({
    payload,
    topicOtbrId,
    eui64,
  });

  const nodeClass = classification.node_class;

  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat === 0 || lon === 0) {
    await publish(
      ackTopic,
      JSON.stringify({
        event: 'location_register_ack',
        result: 'error',
        reason: 'invalid_lat_lon',
        otbr_id: otbrId,
        eui64,
        node_class: nodeClass.name,
        node_class_code: nodeClass.code,
        node_class_id: nodeClass.id,
      }),
      { qos: 1 },
    );

    return;
  }

  try {
    if (nodeClass.name === NODE_CLASSES.NODE_OTBR.name) {
      const [otbr] = await Otbr.findOrCreate({
        where: { otbr_id: otbrId },
        defaults: {
          otbr_id: otbrId,
          otbr_type: 'NODE_OTBR',
          eui64,
          online: true,
          last_seen_at: new Date(),
          ...buildNodeClassCreateFields(Otbr, nodeClass),
          dataset: buildDataset(
            {},
            'last_location_register',
            {
              ...payload,
              node_class: nodeClass.name,
              node_class_code: nodeClass.code,
              node_class_id: nodeClass.id,
              classification_reason: classification.reason,
            },
            topic,
          ),
        },
      });

      const updatePayload = {
        eui64: eui64 || otbr.eui64,
        online: true,
        last_seen_at: new Date(),
        dataset: buildDataset(
          otbr.dataset,
          'last_location_register',
          {
            ...payload,
            node_class: nodeClass.name,
            node_class_code: nodeClass.code,
            node_class_id: nodeClass.id,
            classification_reason: classification.reason,
            lat,
            lon,
          },
          topic,
        ),
      };

      applyNodeClassUpdateFields(otbr, updatePayload, nodeClass);

      if (modelHasAttribute(otbr, 'lat')) updatePayload.lat = lat;
      if (modelHasAttribute(otbr, 'lon')) updatePayload.lon = lon;
      if (modelHasAttribute(otbr, 'latitude')) updatePayload.latitude = lat;
      if (modelHasAttribute(otbr, 'longitude')) updatePayload.longitude = lon;

      await otbr.update(updatePayload);

      io.emit('location_registry', {
        otbr_id: otbrId,
        eui64,
        node_id: nodeId,
        node_class: nodeClass.name,
        node_class_code: nodeClass.code,
        node_class_id: nodeClass.id,
        classification_reason: classification.reason,
        lat,
        lon,
        payload,
      });
    } else if (
      nodeClass.name === NODE_CLASSES.NODE_FTD.name ||
      nodeClass.name === NODE_CLASSES.NODE_LTE.name
    ) {
      if (!classification.device) {
        await publish(
          ackTopic,
          JSON.stringify({
            event: 'location_register_ack',
            result: 'error',
            reason: 'device_not_found',
            otbr_id: otbrId,
            eui64,
            node_class: nodeClass.name,
            node_class_code: nodeClass.code,
            node_class_id: nodeClass.id,
          }),
          { qos: 1 },
        );

        console.warn(
          `[MQTT][LOCATION] Device not found eui64=${eui64} node_class=${nodeClass.name}`,
        );
        return;
      }

      const device = classification.device;
      const updatePayload = {
        lat,
        lon,
      };

      applyNodeClassUpdateFields(device, updatePayload, nodeClass);

      if (modelHasAttribute(device, 'otbr_id') && nodeClass.name === NODE_CLASSES.NODE_FTD.name) {
        updatePayload.otbr_id = otbrId;
      }

      if (modelHasAttribute(device, 'node_id') && !device.node_id) {
        updatePayload.node_id = nodeId;
      }

      if (modelHasAttribute(device, 'online')) {
        updatePayload.online = true;
      }

      if (modelHasAttribute(device, 'registered_at') && !device.registered_at) {
        updatePayload.registered_at = new Date();
      }

      if (modelHasAttribute(device, 'transport')) {
        updatePayload.transport =
          nodeClass.name === NODE_CLASSES.NODE_LTE.name ? 'lte' : 'openthread';
      }

      if (modelHasAttribute(device, 'dataset')) {
        updatePayload.dataset = buildDataset(
          device.dataset,
          'last_location_register',
          {
            ...payload,
            node_class: nodeClass.name,
            node_class_code: nodeClass.code,
            node_class_id: nodeClass.id,
            classification_reason: classification.reason,
            lat,
            lon,
          },
          topic,
        );
      }

      await device.update(updatePayload);

      io.emit('location_registry', {
        otbr_id: otbrId,
        eui64,
        node_id: nodeId,
        node_class: nodeClass.name,
        node_class_code: nodeClass.code,
        node_class_id: nodeClass.id,
        classification_reason: classification.reason,
        lat,
        lon,
        payload,
      });
    } else {
      await publish(
        ackTopic,
        JSON.stringify({
          event: 'location_register_ack',
          result: 'error',
          reason: 'unknown_node_class',
          otbr_id: otbrId,
          eui64,
          node_class: nodeClass.name,
          node_class_code: nodeClass.code,
          node_class_id: nodeClass.id,
        }),
        { qos: 1 },
      );

      console.warn(
        `[MQTT][LOCATION] Unknown node_class for eui64=${eui64} reason=${classification.reason}`,
      );
      return;
    }

    await publish(
      ackTopic,
      JSON.stringify({
        event: 'location_register_ack',
        result: 'ok',
        otbr_id: otbrId,
        eui64,
        node_id: nodeId,
        node_class: nodeClass.name,
        node_class_code: nodeClass.code,
        node_class_id: nodeClass.id,
        classification_reason: classification.reason,
        lat,
        lon,
        timestamp: new Date().toISOString(),
      }),
      { qos: 1 },
    );

    console.log(
      `[MQTT][LOCATION] Registered node_class=${nodeClass.name} code=${nodeClass.code} reason=${classification.reason} otbr_id=${otbrId} eui64=${eui64} lat=${lat} lon=${lon}`,
    );
  } catch (err) {
    console.error('[MQTT][LOCATION] Failed:', err.message);

    await publish(
      ackTopic,
      JSON.stringify({
        event: 'location_register_ack',
        result: 'error',
        reason: err.message,
        otbr_id: otbrId,
        eui64,
        node_class: nodeClass.name,
        node_class_code: nodeClass.code,
        node_class_id: nodeClass.id,
      }),
      { qos: 1 },
    );
  }
}
