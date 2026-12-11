// s5-api/src/services/mqtt/common.js
// Small helpers every MQTT message file uses: text and EUI-64 clean-up,
// node classes, safe JSON, device lookup, and the publish switches.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import { col, fn, where } from 'sequelize';
import Device from '../../models/Device.js';

export const isMqttPublishDisabled = () => process.env.DEV_DISABLE_MQTT_PUBLISH === 'true';

/* =========================================================
   Utility Helpers
   ========================================================= */

export function normalizeString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeEui64(value) {
  const normalized = normalizeString(value);
  if (!normalized) return null;

  const cleaned = normalized.replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  return cleaned.length > 0 ? cleaned : null;
}

export function isValidEui64(value) {
  return /^[A-F0-9]{16}$/.test(value);
}

export const NODE_CLASSES = {
  NODE_OTBR: { name: 'node-otbr', code: '0x01', id: 1 },
  NODE_FTD: { name: 'node-ftd', code: '0x02', id: 2 },
  NODE_LTE: { name: 'node-lte', code: '0x03', id: 3 },
  UNKNOWN: { name: 'unknown', code: '0x00', id: 0 },
};

export function normalizeNodeClassName(value) {
  if (value === null || value === undefined) return null;

  const raw = String(value).trim().toLowerCase();
  if (!raw) return null;

  const cleaned = raw.replace(/_/g, '-');

  if (
    [
      'node-otbr',
      'nodeotbr',
      'otbr',
      'gateway',
      'otbr-gateway',
      'hybrid-node',
      'hybrid-node-mqtt',
      'node-otbr-mqtt',
      'node-otbr-gateway',
    ].includes(cleaned)
  ) {
    return NODE_CLASSES.NODE_OTBR;
  }

  if (
    [
      'node-ftd',
      'nodeftd',
      'ftd',
      'snode',
      'thread-ftd',
      'openthread-ftd',
      'node-ftd-thread',
    ].includes(cleaned)
  ) {
    return NODE_CLASSES.NODE_FTD;
  }

  if (
    ['node-lte', 'nodelte', 'lte', 'cat1', 'cat-1', 'direct-lte', 'node-lte-mqtt'].includes(cleaned)
  ) {
    return NODE_CLASSES.NODE_LTE;
  }

  return null;
}

export function normalizeNodeClassCode(value) {
  if (value === null || value === undefined) return null;

  const raw = String(value).trim().toLowerCase();
  if (!raw) return null;

  const cleaned = raw.replace(/^0x/, '').padStart(2, '0');

  if (cleaned === '01') return NODE_CLASSES.NODE_OTBR;
  if (cleaned === '02') return NODE_CLASSES.NODE_FTD;
  if (cleaned === '03') return NODE_CLASSES.NODE_LTE;

  return null;
}

export function resolveNodeClassFromPayload(payload = {}) {
  return (
    normalizeNodeClassName(payload.node_class) ||
    normalizeNodeClassCode(payload.node_class_code) ||
    normalizeNodeClassCode(payload.node_class_id) ||
    normalizeNodeClassName(payload.node_type) ||
    normalizeNodeClassName(payload.mode) ||
    normalizeNodeClassName(payload.gateway_class) ||
    normalizeNodeClassName(payload.source) ||
    null
  );
}

function modelClassHasAttribute(modelClass, attrName) {
  return Boolean(modelClass?.rawAttributes?.[attrName]);
}

export function buildNodeClassCreateFields(modelClass, nodeClass) {
  const fields = {};

  if (modelClassHasAttribute(modelClass, 'node_class')) {
    fields.node_class = nodeClass.name;
  }

  if (modelClassHasAttribute(modelClass, 'node_class_code')) {
    fields.node_class_code = nodeClass.code;
  }

  if (modelClassHasAttribute(modelClass, 'node_class_id')) {
    fields.node_class_id = nodeClass.id;
  }

  return fields;
}

export function applyNodeClassUpdateFields(modelInstance, updatePayload, nodeClass) {
  if (modelHasAttribute(modelInstance, 'node_class')) {
    updatePayload.node_class = nodeClass.name;
  }

  if (modelHasAttribute(modelInstance, 'node_class_code')) {
    updatePayload.node_class_code = nodeClass.code;
  }

  if (modelHasAttribute(modelInstance, 'node_class_id')) {
    updatePayload.node_class_id = nodeClass.id;
  }
}

export function normalizeOtbrTypeFromPayload(payload = {}, fallback = 'NODE_OTBR') {
  const rawType = normalizeString(payload.otbr_type)?.toUpperCase();
  const rawMode = normalizeString(payload.mode)?.toLowerCase();

  if (rawType === 'NODE_OTBR' || rawType === 'NODE-OTBR') {
    return 'NODE_OTBR';
  }

  if (rawType === 'R5_OTBR' || rawType === 'R5-OTBR') {
    return 'R5_OTBR';
  }

  if (rawMode === 'node_otbr' || rawMode === 'node-otbr') {
    return 'NODE_OTBR';
  }

  if (rawMode === 'r5_otbr' || rawMode === 'r5-otbr') {
    return 'R5_OTBR';
  }

  return fallback;
}

export function safeJsonParse(msgStr) {
  try {
    return {
      ok: true,
      data: JSON.parse(msgStr),
    };
  } catch (err) {
    return {
      ok: false,
      error: err,
      data: null,
    };
  }
}

export function buildDataset(existingDataset, key, payload, topic) {
  return {
    ...(existingDataset || {}),
    [key]: payload,
    [`${key}_topic`]: topic,
    [`${key}_at`]: new Date().toISOString(),
  };
}

export function modelHasAttribute(modelInstance, attrName) {
  return Boolean(modelInstance?.constructor?.rawAttributes?.[attrName]);
}

export function toFiniteNumber(value) {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : null;
}

export function parseBooleanLike(value) {
  if (value === true || value === false) return value;
  if (value === 1 || value === '1') return true;
  if (value === 0 || value === '0') return false;
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  if (['true', 'yes', 'on', 'present', 'ok'].includes(text)) return true;
  if (['false', 'no', 'off', 'absent', 'none'].includes(text)) return false;
  return null;
}

export async function findDeviceByEui64(eui64) {
  const normalized = normalizeEui64(eui64);

  if (!normalized) return null;

  let device = await Device.findOne({
    where: where(fn('upper', col('eui64')), normalized),
  });

  if (!device) {
    device = await Device.findOne({
      where: { eui64: normalized.toLowerCase() },
    });
  }

  return device;
}
