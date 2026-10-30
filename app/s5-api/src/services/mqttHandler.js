// s5-api/src/services/mqttHandler.js
import { randomInt } from 'crypto';
import { col, fn, where } from 'sequelize';
import mqtt from '../config/mqtt.js';
import Otbr from '../models/OTBR.js';
import Device from '../models/Device.js';
import LatestHeartbeat from '../models/LatestHeartbeat.js';
import { saveCommissionLog } from './commissionLogService.js';
import { queryStatusSummaryForAliases } from './heartbeatStatusSummaryService.js';
import { handleOtaStatusMessage } from './otaRolloutService.js';
import { saveKwhReport } from './kwhReportService.js';
import { saveDeviceEventFromTilt } from './deviceEventService.js';
import { buildTiltAlertKey, evaluateTiltAlertPolicy, upsertOrResolveTiltAlert } from './deviceAlertService.js';
import {
  buildCleanTimeProfilePayload,
  normalizeTimeProfileForFirmware,
} from './timeProfilePayload.js';
import { evaluateAndPersistStreetlightHeartbeat } from './streetlightLiveEvaluationService.js';
import { evaluateAndPersistPowerLoss } from './blackoutService.js';
import { appendHeartbeatHistory } from './heartbeatHistoryService.js';
import { isLitByPower } from './engineLampBand.js';

let mqttInitialized = false;
const pendingDeleteAcks = new Map();

const PSKD_ALLOWED_CHARS = 'ABCDEFGHJKLMNPRSTUVWXY0123456789';
const DEFAULT_GENERATED_PSKD_LENGTH = 12;
const DEFAULT_COMMISSION_TIMEOUT_S = 180;
const FTD_JOIN_RESPONSE_CACHE_MS = 5 * 60 * 1000;
const ftdJoinResponseCache = new Map();
const FTD_TIME_PROFILE_PUSH_ENABLED = String(
  process.env.FTD_TIME_PROFILE_PUSH_ENABLED || 'false'
).trim().toLowerCase() === 'true';
const FTD_TIME_PROFILE_BLOCK_REASON =
  'Node-FTD firmware 1.0.1 crashes on /snode/time_profile. Profile saved in server DB only. Use set_active_profile for existing device profiles.';
const isMqttPublishDisabled = () => process.env.DEV_DISABLE_MQTT_PUBLISH === 'true';

/* =========================================================
   Utility Helpers
   ========================================================= */

function normalizeString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeEui64(value) {
  const normalized = normalizeString(value);
  if (!normalized) return null;

  const cleaned = normalized.replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  return cleaned.length > 0 ? cleaned : null;
}

function isValidEui64(value) {
  return /^[A-F0-9]{16}$/.test(value);
}

function normalizeHeartbeatAckStatus(raw, fallback = 'H1') {
  if (raw === null || raw === undefined || raw === '') {
    return fallback;
  }

  const text = String(raw).trim().toUpperCase();
  if (!text) return fallback;

  if (['H1', 'H2', 'H3', 'H4', 'E1', 'E2', 'E3', 'E4', 'NO1', 'NO2', 'NO3'].includes(text)) {
    return text;
  }

  if (text === 'ONLINE') return 'H1';
  if (text === 'OFFLINE') return fallback;

  const map = {
    '0X20': 'H1', '20': 'H1',
    '0X21': 'H2', '21': 'H2',
    '0X40': 'H3', '40': 'H3',
    '0X41': 'H4', '41': 'H4',

    '0X30': 'E1', '30': 'E1', '48': 'E1',
    '0X31': 'E2', '31': 'E2', '49': 'E2',
    '0X32': 'E3', '32': 'E3',
    '0X33': 'E4', '33': 'E4',

    '0X50': 'NO1', '50': 'NO1', '80': 'NO1',
    '0X51': 'NO2', '51': 'NO2', '81': 'NO2',
    '0X52': 'NO3', '52': 'NO3', '82': 'NO3',
  };

  return map[text] || fallback;
}

const NODE_CLASSES = {
  NODE_OTBR: { name: 'node-otbr', code: '0x01', id: 1 },
  NODE_FTD: { name: 'node-ftd', code: '0x02', id: 2 },
  NODE_LTE: { name: 'node-lte', code: '0x03', id: 3 },
  UNKNOWN: { name: 'unknown', code: '0x00', id: 0 },
};

function normalizeNodeClassName(value) {
  if (value === null || value === undefined) return null;

  const raw = String(value).trim().toLowerCase();
  if (!raw) return null;

  const cleaned = raw.replace(/_/g, '-');

  if ([
    'node-otbr',
    'nodeotbr',
    'otbr',
    'gateway',
    'otbr-gateway',
    'hybrid-node',
    'hybrid-node-mqtt',
    'node-otbr-mqtt',
    'node-otbr-gateway',
  ].includes(cleaned)) {
    return NODE_CLASSES.NODE_OTBR;
  }

  if ([
    'node-ftd',
    'nodeftd',
    'ftd',
    'snode',
    'thread-ftd',
    'openthread-ftd',
    'node-ftd-thread',
  ].includes(cleaned)) {
    return NODE_CLASSES.NODE_FTD;
  }

  if ([
    'node-lte',
    'nodelte',
    'lte',
    'cat1',
    'cat-1',
    'direct-lte',
    'node-lte-mqtt',
  ].includes(cleaned)) {
    return NODE_CLASSES.NODE_LTE;
  }

  return null;
}

function normalizeNodeClassCode(value) {
  if (value === null || value === undefined) return null;

  const raw = String(value).trim().toLowerCase();
  if (!raw) return null;

  const cleaned = raw.replace(/^0x/, '').padStart(2, '0');

  if (cleaned === '01') return NODE_CLASSES.NODE_OTBR;
  if (cleaned === '02') return NODE_CLASSES.NODE_FTD;
  if (cleaned === '03') return NODE_CLASSES.NODE_LTE;

  return null;
}

function resolveNodeClassFromPayload(payload = {}) {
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

function buildNodeClassCreateFields(modelClass, nodeClass) {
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

function applyNodeClassUpdateFields(modelInstance, updatePayload, nodeClass) {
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

function normalizeOtbrTypeFromPayload(payload = {}, fallback = 'NODE_OTBR') {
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

function resolveOnlineFromPayload(payload = {}) {
  const status = normalizeString(payload.status)?.toLowerCase();

  if (!status) return true;

  return [
    'online',
    'running',
    'ready',
    'up',
    'connected',
  ].includes(status);
}

function safeJsonParse(msgStr) {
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

function extractOtbrIdFromStatusTopic(topic) {
  // mainserver/otbr_status/{otbr_id}
  const parts = topic.split('/');

  if (
    parts.length >= 3 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'otbr_status'
  ) {
    return parts[2];
  }

  return null;
}

function extractOtbrIdFromOtbrHeartbeatTopic(topic) {
  // mainserver/otbr_heartbeat/{otbr_id}
  const parts = topic.split('/');

  if (
    parts.length >= 3 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'otbr_heartbeat'
  ) {
    return parts[2];
  }

  return null;
}

function extractSnodeHeartbeatTopicParts(topic) {
  // Legacy compatibility only:
  // mainserver/otbr/{otbr_id}/snode/heartbeat/{eui64}
  const parts = topic.split('/');

  if (
    parts.length >= 6 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'otbr' &&
    parts[3] === 'snode' &&
    parts[4] === 'heartbeat'
  ) {
    return {
      otbr_id: parts[2],
      eui64: normalizeEui64(parts[5]),
      topic_family: 'legacy_otbr_snode_heartbeat',
    };
  }

  return {
    otbr_id: null,
    eui64: null,
    topic_family: null,
  };
}

function extractNodeOtbrSelfHeartbeatTopicParts(topic) {
  // Preferred Node-OTBR self heartbeat topic:
  // mainserver/node_otbr/{otbr_id}/heartbeat/{otbr_eui64}
  const parts = topic.split('/');

  if (
    parts.length >= 5 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'node_otbr' &&
    parts[3] === 'heartbeat'
  ) {
    return {
      otbr_id: normalizeString(parts[2]),
      eui64: normalizeEui64(parts[4]),
      topic_family: 'node_otbr_self_heartbeat',
    };
  }

  return {
    otbr_id: null,
    eui64: null,
    topic_family: null,
  };
}

function extractNodeFtdHeartbeatTopicParts(topic) {
  // Preferred Node-FTD heartbeat topic, relayed by parent Node-OTBR:
  // mainserver/node_ftd/{parent_otbr_id}/snode/heartbeat/{ftd_eui64}
  const parts = topic.split('/');

  if (
    parts.length >= 6 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'node_ftd' &&
    parts[3] === 'snode' &&
    parts[4] === 'heartbeat'
  ) {
    return {
      otbr_id: normalizeString(parts[2]),
      parent_otbr_id: normalizeString(parts[2]),
      eui64: normalizeEui64(parts[5]),
      topic_family: 'node_ftd_relayed_heartbeat',
    };
  }

  return {
    otbr_id: null,
    parent_otbr_id: null,
    eui64: null,
    topic_family: null,
  };
}

function extractOtbrSelfHeartbeatTopicParts(topic) {
  const modern = extractNodeOtbrSelfHeartbeatTopicParts(topic);
  if (modern.otbr_id) return modern;

  return extractSnodeHeartbeatTopicParts(topic);
}

function extractDeviceHeartbeatTopicParts(topic) {
  const modern = extractNodeFtdHeartbeatTopicParts(topic);
  if (modern.otbr_id) return modern;

  return extractSnodeHeartbeatTopicParts(topic);
}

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



function extractSnodeTiltAlarmTopicParts(topic) {
  // Node-OTBR relayed Node-FTD tilt alarm:
  // mainserver/otbr/{otbr_id}/snode/tilt_alarm/{ftd_eui64}
  // Direct compatibility alias:
  // mainserver/tilt_alarm/{otbr_id}/{ftd_eui64}
  // Optional class-separated compatibility:
  // mainserver/node_ftd/{parent_otbr_id}/snode/tilt_alarm/{ftd_eui64}
  const parts = topic.split('/');

  if (
    parts.length >= 4 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'tilt_alarm'
  ) {
    return {
      otbr_id: normalizeString(parts[2]),
      parent_otbr_id: normalizeString(parts[2]),
      eui64: normalizeEui64(parts[3]),
      topic_family: 'direct_tilt_alarm',
    };
  }

  if (
    parts.length >= 6 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'otbr' &&
    parts[3] === 'snode' &&
    parts[4] === 'tilt_alarm'
  ) {
    return {
      otbr_id: normalizeString(parts[2]),
      parent_otbr_id: normalizeString(parts[2]),
      eui64: normalizeEui64(parts[5]),
      topic_family: 'legacy_otbr_snode_tilt_alarm',
    };
  }

  if (
    parts.length >= 6 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'node_ftd' &&
    parts[3] === 'snode' &&
    parts[4] === 'tilt_alarm'
  ) {
    return {
      otbr_id: normalizeString(parts[2]),
      parent_otbr_id: normalizeString(parts[2]),
      eui64: normalizeEui64(parts[5]),
      topic_family: 'node_ftd_relayed_tilt_alarm',
    };
  }

  return {
    otbr_id: null,
    parent_otbr_id: null,
    eui64: null,
    topic_family: null,
  };
}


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

function extractNodeOtbrFtdJoinRequestTopicParts(topic) {
  // mainserver/node_otbr/{otbr_id}/ftd_join_request
  const parts = topic.split('/');

  if (
    parts.length >= 4 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'node_otbr' &&
    parts[3] === 'ftd_join_request'
  ) {
    return {
      otbr_id: normalizeString(parts[2]),
    };
  }

  return {
    otbr_id: null,
  };
}

function parseHeartbeatNumber(value) {
  if (value === null || value === undefined || value === '') return null;

  const numberValue = Number(String(value).trim());
  return Number.isFinite(numberValue) ? numberValue : null;
}

function parseHeartbeatHexByte(value) {
  if (value === null || value === undefined || value === '') return null;

  const cleaned = String(value).trim().replace(/^0x/i, '');

  if (!/^[0-9a-fA-F]{1,2}$/.test(cleaned)) {
    return null;
  }

  return parseInt(cleaned, 16) & 0xff;
}

function byteBitsLsbFirst(byteValue) {
  if (!Number.isInteger(byteValue)) {
    return Array(8).fill(null);
  }

  return Array.from({ length: 8 }, (_, bitIndex) => (byteValue >> bitIndex) & 1);
}

function bitsToNumber(...bits) {
  if (bits.some((bit) => bit === null || bit === undefined)) {
    return null;
  }

  return bits.reduce((acc, bit) => (acc << 1) | (bit & 1), 0);
}

function numberToDisplayString(value) {
  return value === null || value === undefined ? null : String(value);
}

function formatFtdTimestampForMqtt(value) {
  const raw = normalizeString(value);

  if (!raw) return null;

  /*
   * Keep the original firmware timestamp here.
   * If exact parity with Python format_ftd_timestamp() is needed later,
   * port that helper into JS and replace this passthrough.
   */
  return raw;
}

function formatHeartbeatConsoleValue(value, unit = '', decimals = null) {
  if (value === null || value === undefined || value === '') return '-';

  const numberValue = Number(value);

  if (Number.isFinite(numberValue)) {
    const displayValue = Number.isInteger(decimals)
      ? numberValue.toFixed(decimals)
      : String(numberValue);

    return unit ? `${displayValue}${unit}` : displayValue;
  }

  return unit ? `${value}${unit}` : String(value);
}

function formatHeartbeatFlagCompact(value) {
  if (value === null || value === undefined || value === '') return '-';
  return Number(value) === 1 ? 'Y' : 'N';
}

function heartbeatTranslationLogMode() {
  const mode = String(process.env.HEARTBEAT_TRANSLATION_LOG || 'compact').trim().toLowerCase();

  if (['false', '0', 'off', 'none', 'disabled', 'disable'].includes(mode)) {
    return 'off';
  }

  if (['verbose', 'full', 'debug'].includes(mode)) {
    return 'verbose';
  }

  return 'compact';
}

function shortenHeartbeatText(value, maxLength = 24) {
  const text = value === null || value === undefined ? '' : String(value);

  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}...`;
}

function formatHeartbeatMetadata(metadata = {}) {
  const entries = Object.entries(metadata || {})
    .filter(([, value]) => value !== null && value !== undefined && value !== '');

  if (entries.length === 0) return null;

  const aliases = {
    fw_version: 'fw',
    fw_slot: 'slot',
    fw_state: 'state',
    fw_sha256: 'sha',
  };

  return entries
    .map(([key, value]) => `${aliases[key] || key}=${shortenHeartbeatText(value, key === 'fw_sha256' ? 12 : 28)}`)
    .join(' ');
}

function parseHeartbeatTailFields(parts = []) {
  const metadata = {};
  const extra_fields = [];
  const numericTail = [];

  for (const part of parts.slice(14)) {
    const text = String(part || '').trim();
    if (!text) continue;

    const eqIndex = text.indexOf('=');

    if (eqIndex > 0) {
      const key = text.slice(0, eqIndex).trim();
      const value = text.slice(eqIndex + 1).trim();

      if (key) {
        metadata[key] = value;
      }
      continue;
    }

    const numericValue = parseHeartbeatNumber(text);

    if (numericValue !== null) {
      numericTail.push(numericValue);
    } else {
      extra_fields.push(text);
    }
  }

  return {
    metadata,
    extra_fields,
    numeric_tail: numericTail,
    zcd_reported: numericTail.length >= 1 ? numericTail[0] : null,
    ac_present_reported: numericTail.length >= 2 ? numericTail[1] : null,
  };
}

function buildHeartbeatTranslationLogObject(heartbeat = {}) {
  return {
    ack_code: heartbeat.ack_code ?? null,
    node_id: heartbeat.node_id ?? heartbeat.eui64 ?? null,
    time_stamp: heartbeat.time_stamp ?? heartbeat.timestamp ?? null,
    vrms: heartbeat.vrms ?? null,
    irms: heartbeat.irms ?? null,
    pwr: heartbeat.pwr ?? heartbeat.powerW ?? null,
    on_ctrl: heartbeat.on_ctrl ?? null,
    off_ctrl: heartbeat.off_ctrl ?? null,
    dim_ctrl: heartbeat.dim_ctrl ?? null,
    ctrl_mode: heartbeat.ctrl_mode ?? null,
    lamp_ctrl: heartbeat.lamp_ctrl ?? null,
    ac_status: heartbeat.ac_status ?? null,
    dc_status: heartbeat.dc_status ?? null,
    msg_id: heartbeat.msg_id ?? null,
    siv: heartbeat.siv ?? null,
    hdop: heartbeat.hdop ?? null,
    gps_timefix: heartbeat.gps_timefix ?? null,
    zcd: heartbeat.zcd ?? null,
    vsensor: heartbeat.vsensor ?? null,
    auto_profile: heartbeat.auto_profile ?? null,
    queue_msg: heartbeat.queue_msg ?? null,
    pf: heartbeat.pf ?? null,
  };
}

function logHeartbeatTranslation(context, topic, rawPayload, heartbeat = {}) {
  const mode = heartbeatTranslationLogMode();

  if (mode === 'off') {
    return;
  }

  const rawFields = String(rawPayload || '').trim().split('|').map((part) => part.trim());
  const nodeId = heartbeat.node_id || heartbeat.eui64 || rawFields[1] || '-';
  const parseStatus = heartbeat.parse_ok === true
    ? 'OK'
    : `ERROR${heartbeat.parse_error ? `:${heartbeat.parse_error}` : ''}`;

  const prefix = `[HB_TRANSLATED][${context}]`;

  if (heartbeat.parse_ok !== true) {
    console.warn(`${prefix} parse=${parseStatus} node_id=${nodeId} topic=${topic || '-'}`);
    if (mode === 'verbose') {
      console.warn(`${prefix}[RAW] ${rawPayload || '-'}`);
    }
    return;
  }

  const translated = buildHeartbeatTranslationLogObject(heartbeat);

  console.log(`${prefix} parse=OK topic=${topic || '-'}`);
  console.log(JSON.stringify(translated, null, 2));

  if (mode === 'verbose') {
    const metadataLine = formatHeartbeatMetadata(heartbeat.metadata);

    if (metadataLine) {
      console.log(`${prefix}[META] ${nodeId} ${metadataLine}`);
    }

    console.log(`${prefix}[RAW] ${nodeId} ${rawPayload || '-'}`);
    console.log(
      `${prefix}[FIELDS] ${nodeId} ` +
      rawFields.map((field, index) => `${String(index).padStart(2, '0')}=${field || '-'}`).join(' ')
    );
  }
}

function parsePipeHeartbeat(payloadText) {
  const rawPayload = String(payloadText || '').trim();
  const parts = rawPayload.split('|').map((part) => part.trim());

  if (parts.length < 13) {
    return {
      raw: payloadText,
      parse_ok: false,
      parse_error: `invalid_field_count:${parts.length}`,
      ack_code: null,
      status: null,
      node_id: null,
      eui64: null,
    };
  }

  const rawAckCode = parts[0] || null;
  const nodeId = parts[1] || null;
  const msgId = parts[2] || null;
  const timestamp = formatFtdTimestampForMqtt(parts[3]);

  const gpsStatusRaw = parts[4] || null;
  const nodeStatusRaw = parts[5] || null;
  const controlProfileRaw = parts[6] || null;

  const queueMsg = parseHeartbeatNumber(parts[7]);

  const dcRaw = parseHeartbeatNumber(parts[8]);
  const vrmsRaw = parseHeartbeatNumber(parts[9]);
  const irmsRaw = parseHeartbeatNumber(parts[10]);
  const pwrRaw = parseHeartbeatNumber(parts[11]);
  const pfRaw = parseHeartbeatNumber(parts[12]);
  const brightness = parseHeartbeatNumber(parts[13]);
  const tailFields = parseHeartbeatTailFields(parts);

  const gpsByte = parseHeartbeatHexByte(gpsStatusRaw);
  const gpsBits = byteBitsLsbFirst(gpsByte);

  const sivNumber = bitsToNumber(gpsBits[7], gpsBits[6], gpsBits[5], gpsBits[4]);
  const hdopNumber = bitsToNumber(gpsBits[3], gpsBits[2], gpsBits[1], gpsBits[0]);

  const nodeByte = parseHeartbeatHexByte(nodeStatusRaw);
  const nodeBits = byteBitsLsbFirst(nodeByte);

  const gpsTimefix = bitsToNumber(nodeBits[7], nodeBits[6]);
  const acStatus = nodeBits[5];
  const zcd = nodeBits[4];
  const vsensor = nodeBits[3];
  const offCtrl = nodeBits[2];
  const onCtrl = nodeBits[1];
  const dimCtrl = nodeBits[0];

  const ctrlByte = parseHeartbeatHexByte(controlProfileRaw);
  const ctrlBits = byteBitsLsbFirst(ctrlByte);

  const autoProfile = bitsToNumber(ctrlBits[7], ctrlBits[6], ctrlBits[5], ctrlBits[4]);
  const ctrlMode = bitsToNumber(ctrlBits[3], ctrlBits[2]);
  const lampCtrl = bitsToNumber(ctrlBits[1], ctrlBits[0]);

  const ackCode = normalizeHeartbeatAckStatus(rawAckCode, rawAckCode);

  const dcStatus = dcRaw !== null ? dcRaw / 1000 : null;
  const vrms = vrmsRaw !== null ? vrmsRaw / 100 : null;
  const irms = irmsRaw !== null ? irmsRaw / 1000 : null;
  const pwr = pwrRaw !== null ? pwrRaw / 100 : null;
  const pf = pfRaw !== null ? pfRaw / 1000 : null;

  const normalizedEui64 = normalizeEui64(nodeId);

  return {
    raw: payloadText,
    parse_ok: true,

    // Identity / ACK
    ack_code: ackCode,
    status: ackCode,
    node_id: nodeId,
    eui64: normalizedEui64,
    msg_id: msgId,

    // Timestamp aliases
    timestamp,
    time_stamp: timestamp,

    // Raw packed status bytes
    gps_status: gpsStatusRaw,
    node_status: nodeStatusRaw,
    control_profile: controlProfileRaw,
    ctrl_profile: controlProfileRaw,

    // Scaled values, matching app/services/heartbeat_processor.py
    queue_msg: queueMsg,
    dc_status: dcStatus,
    v5dc: dcStatus,
    v5dc_v: dcStatus,
    vrms,
    irms,
    pwr,
    powerW: pwr,
    pf,
    brightness,

    // Explicit raw-scale aliases
    v5dc_mv: dcRaw,
    vrms_x100: vrmsRaw,
    irms_x1000: irmsRaw,
    pwr_x100: pwrRaw,
    pf_x1000: pfRaw,

    /*
     * Legacy aliases kept so existing code does not break.
     * The alias names are historical; the numeric values still come from the
     * firmware payload fields and are normalized above using Python parity.
     */
    irms_x100: irmsRaw,
    pwr_x10: pwrRaw,
    pf_x100: pfRaw,

    // GPS decoded fields
    siv: numberToDisplayString(sivNumber),
    hdop: numberToDisplayString(hdopNumber),

    // Node-status decoded fields
    gps_timefix: gpsTimefix,
    ac_status: acStatus,
    ac_present: acStatus,
    zcd,
    vsensor,
    off_ctrl: offCtrl,
    on_ctrl: onCtrl,
    dim_ctrl: dimCtrl,

    // Control-profile decoded fields
    auto_profile: autoProfile,
    ctrl_mode: ctrlMode,
    lamp_ctrl: lampCtrl,

    // Optional numeric tail fields and key=value metadata after brightness.
    metadata: tailFields.metadata,
    extra_fields: tailFields.extra_fields,
    numeric_tail: tailFields.numeric_tail,
    zcd_reported: tailFields.zcd_reported,
    ac_present_reported: tailFields.ac_present_reported,

    firmware_version: tailFields.metadata.fw_version || null,
    firmware_slot: tailFields.metadata.fw_slot || null,
    firmware_state: tailFields.metadata.fw_state || null,
    firmware_sha256: tailFields.metadata.fw_sha256 || null,

    lantern:
      lampCtrl === 1 ? 'On' :
      lampCtrl === 2 ? 'Dim' :
      'Off',
  };
}

function buildDataset(existingDataset, key, payload, topic) {
  return {
    ...(existingDataset || {}),
    [key]: payload,
    [`${key}_topic`]: topic,
    [`${key}_at`]: new Date().toISOString(),
  };
}

function modelHasAttribute(modelInstance, attrName) {
  return Boolean(modelInstance?.constructor?.rawAttributes?.[attrName]);
}

function toFiniteNumber(value) {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : null;
}

function normalizeHeartbeatMeasurements(heartbeat = {}) {
  const vrmsCanonical = toFiniteNumber(heartbeat.vrms);
  const irmsCanonical = toFiniteNumber(heartbeat.irms);
  const pwrCanonical = toFiniteNumber(heartbeat.pwr ?? heartbeat.powerW);
  const pfCanonical = toFiniteNumber(heartbeat.pf);

  const vrmsRaw = toFiniteNumber(heartbeat.vrms_x100);
  const irmsRaw = toFiniteNumber(heartbeat.irms_x1000 ?? heartbeat.irms_x100);
  const pwrRaw = toFiniteNumber(heartbeat.pwr_x100 ?? heartbeat.pwr_x10);
  const pfRaw = toFiniteNumber(heartbeat.pf_x1000 ?? heartbeat.pf_x100);
  const brightness = toFiniteNumber(heartbeat.brightness);

  return {
    vrms: vrmsCanonical !== null ? vrmsCanonical : (vrmsRaw !== null ? vrmsRaw / 100 : null),
    irms: irmsCanonical !== null ? irmsCanonical : (irmsRaw !== null ? irmsRaw / 1000 : null),
    pwr: pwrCanonical !== null ? pwrCanonical : (pwrRaw !== null ? pwrRaw / 100 : null),
    pf: pfCanonical !== null ? pfCanonical : (pfRaw !== null ? pfRaw / 1000 : null),
    brightness,
  };
}

function parseBooleanLike(value) {
  if (value === true || value === false) return value;
  if (value === 1 || value === '1') return true;
  if (value === 0 || value === '0') return false;
  const text = String(value ?? '').trim().toLowerCase();
  if (['true', 'yes', 'on', 'present', 'ok'].includes(text)) return true;
  if (['false', 'no', 'off', 'absent', 'none'].includes(text)) return false;
  return null;
}

function parseProfileTimeToMinutes(value) {
  if (value === null || value === undefined || value === '') return null;
  const match = String(value).trim().match(/^(\d{1,2})(?::?(\d{2}))?$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2] || 0);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour > 23 || minute > 59) return null;
  return hour * 60 + minute;
}

function malaysiaMinutesNow() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const hour = Number(parts.find((part) => part.type === 'hour')?.value);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value);
  return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : null;
}

function expectedLampOnFromProfile({ t_on, t_off } = {}) {
  const start = parseProfileTimeToMinutes(t_on);
  const end = parseProfileTimeToMinutes(t_off);
  const now = malaysiaMinutesNow();
  if (start === null || end === null || now === null || start === end) return null;
  return start < end ? now >= start && now < end : now >= start || now < end;
}

function expectedLampOnFromCommand({ ackCode, lamp_ctrl, t_on, t_off } = {}) {
  const profileExpected = expectedLampOnFromProfile({ t_on, t_off });
  if (profileExpected !== null) return profileExpected;

  const ctrl = Number(lamp_ctrl);
  if (Number.isFinite(ctrl) && (ctrl === 0 || ctrl === 1)) return ctrl === 1;

  const ack = normalizeHeartbeatAckStatus(ackCode, null);
  if (ack === 'NO1') return true;
  if (ack === 'NO2') return false;
  return null;
}

function explicitMainsAvailable(values = {}) {
  for (const value of [
    values.ac_present,
    values.acPresent,
    values.mains_present,
    values.mainsAvailable,
    values.zcd,
    values.zcd_present,
    values.ZCD,
  ]) {
    const parsed = parseBooleanLike(value);
    if (parsed !== null) return parsed;
  }

  const vrms = Number(values.vrms);
  if (Number.isFinite(vrms)) return vrms >= 180;
  return null;
}

function deriveLanternOperationalState(values = {}) {
  if (!values.isOnline) {
    return {
      lamp_state: 'offline',
      is_lamp_on: false,
      expected_lamp_on: null,
      mains_available: null,
      measurement_valid_for_fault: false,
      is_daylight_burner: false,
      lantern_fault_reason: null,
      lantern_status: 'UNKNOWN',
      lantern_fault: null,
      lantern_warning: null,
      isFaultyLantern: false,
    };
  }

  const ack = normalizeHeartbeatAckStatus(values.ackCode || values.status, null);
  const explicitFault =
    ack === 'E3' ||
    Number(values.lantern_fault) === 1 ||
    String(values.lantern_status || '').trim().toUpperCase() === 'FAULTY';
  const pwr = values.pwr !== null && values.pwr !== undefined ? Number(values.pwr) : Number(values.powerW);
  const irms = values.irms !== null && values.irms !== undefined ? Number(values.irms) : null;
  const hasPowerReading = Number.isFinite(pwr);
  // The engine's lamp band (engineLampBand.js), not a line of its own.
  const isLampOn = hasPowerReading && isLitByPower(pwr);
  const expectedLampOn = expectedLampOnFromCommand(values);
  const mainsAvailable = explicitMainsAvailable(values);
  const measurementValidForFault =
    expectedLampOn === true &&
    mainsAvailable === true &&
    Number.isFinite(pwr) &&
    Number.isFinite(irms);

  let isFaulty = explicitFault;
  let reason = explicitFault ? 'explicit_fault' : null;

  if (!isFaulty && expectedLampOn === true && !isLampOn) {
    if (mainsAvailable === false) {
      reason = 'power_unavailable';
    } else if (!measurementValidForFault) {
      reason = 'measurement_unknown';
    } else if (irms < 0.02) {
      isFaulty = true;
      reason = 'lamp_fault_no_power';
    }
  }

  const isDaylightBurner = expectedLampOn === false && isLampOn;

  return {
    lamp_state: isFaulty ? 'fault' : (hasPowerReading ? (isLampOn ? 'on' : 'off') : 'unknown'),
    is_lamp_on: isLampOn,
    expected_lamp_on: expectedLampOn,
    mains_available: mainsAvailable,
    measurement_valid_for_fault: measurementValidForFault,
    is_daylight_burner: isDaylightBurner,
    lantern_fault_reason: reason,
    lantern_status: isFaulty ? 'FAULTY' : 'HEALTHY',
    lantern_fault: isFaulty ? 1 : 0,
    lantern_warning: isDaylightBurner ? 'daylight_burner' : (isFaulty ? null : reason),
    isFaultyLantern: isFaulty,
  };
}

function resolvePendingDeleteAckFromPayload(data = {}, sourceTopic = null, io = null) {
  const otbrId = normalizeString(data.otbr_id);

  // Important:
  // For Node-OTBR result:
  //   eui64     = OTBR EUI64
  //   ftd_eui64 = target FTD EUI64
  const ftdEui = normalizeEui64(
    data.ftd_eui64 ||
    data.target_eui64 ||
    data.node_id ||
    data.eui64
  );

  if (!otbrId || !ftdEui) {
    console.warn('[MQTT][DELETE_ACK] Missing otbr_id or target FTD EUI64', {
      sourceTopic,
      otbr_id: data.otbr_id,
      eui64: data.eui64,
      ftd_eui64: data.ftd_eui64,
      node_id: data.node_id,
    });
    return false;
  }

  const key = `${otbrId}:${ftdEui}`;
  const pending = pendingDeleteAcks.get(key);

  const ok =
    data.ok === 1 ||
    data.ok === true ||
    String(data.result || '').toLowerCase() === 'ok' ||
    String(data.result || '').toLowerCase() === 'success';

  const reason =
    data.reason ||
    data.detail ||
    data.leave_status ||
    data.registry_status ||
    null;

  if (pending) {
    clearTimeout(pending.timer);
    pendingDeleteAcks.delete(key);

    pending.resolve({
      ok,
      reason,
      raw: data,
      sourceTopic,
    });

    console.log('[MQTT][DELETE_ACK] Resolved pending delete ack', {
      key,
      ok,
      reason,
      sourceTopic,
    });
  } else {
    console.warn('[MQTT][DELETE_ACK] No pending delete ack found', {
      key,
      ok,
      reason,
      sourceTopic,
    });
  }

  if (io) {
    io.emit('ftd_delete_response', {
      ...data,
      ok: ok ? 1 : 0,
      eui64: ftdEui,
      otbr_id: otbrId,
      source_topic: sourceTopic,
    });
  }

  return Boolean(pending);
}

async function upsertLatestHeartbeatFromMqtt({ device, eui64, heartbeat, ackCode, tsMs, io }) {
  if (!device) return;

  let fkNodeId = normalizeString(device.node_id);

  /*
   * latest_heartbeats.node_id is an FK to devices.node_id. Some registered
   * Node-FTD rows are created with only eui64 populated, so make the FK target
   * explicit before writing the latest heartbeat snapshot.
   */
  if (!fkNodeId) {
    const fallbackNodeId = normalizeEui64(eui64);

    if (fallbackNodeId && modelHasAttribute(device, 'node_id')) {
      try {
        await device.update({ node_id: fallbackNodeId });
        fkNodeId = fallbackNodeId;
      } catch (err) {
        console.warn(
          `[MQTT][S-NODE] skipped latest heartbeat upsert: failed to set Device.node_id ` +
          `eui64=${fallbackNodeId} error=${err.message}`
        );
        return;
      }
    }
  }

  if (!fkNodeId) {
    console.warn(`[MQTT][S-NODE] skipped latest heartbeat upsert: missing node_id/eui64 eui64=${eui64 || '-'}`);
    return;
  }

  const measurements = normalizeHeartbeatMeasurements(heartbeat);
  const gpsTimefix = toFiniteNumber(heartbeat.gps_timefix);
  const operationalState = await evaluateAndPersistStreetlightHeartbeat({
    ...heartbeat,
    ...measurements,
    ack_code: ackCode,
    isOnline: true,
    ts_ms: tsMs,
    lantern_id: device.lantern_id || null,
    eui64,
    node_id: fkNodeId,
    group_id: device.group_id || null,
  }, { io, now: new Date(tsMs) });
  const powerState = await evaluateAndPersistPowerLoss({
    ...heartbeat,
    ...measurements,
    raw_status: heartbeat.ack_code ?? heartbeat.status,
    ack_code: ackCode,
    availability_status: operationalState.availability_status,
    ts_ms: tsMs,
    lantern_id: device.lantern_id || null,
    eui64,
    node_id: fkNodeId,
    group_id: device.group_id || null,
  }, { io, now: new Date(tsMs) });

  await LatestHeartbeat.upsert({
    node_id: fkNodeId,
    status: ackCode,
    ack_code: ackCode,
    brightness: measurements.brightness,
    vrms: measurements.vrms,
    irms: measurements.irms,
    pwr: measurements.pwr,
    pf: measurements.pf,
    lat: device.lat ?? null,
    lon: device.lon ?? null,
    reported_time: normalizeString(heartbeat.timestamp) || new Date(tsMs).toISOString(),
    ts_ms: tsMs,
    gps_timefix: gpsTimefix,
    auto_profile: heartbeat.auto_profile ?? null,
    control_profile: heartbeat.control_profile ?? heartbeat.ctrl_profile ?? null,
    lantern_status: operationalState.lantern_status,
    lantern_fault: operationalState.lantern_fault,
    lantern_warning: operationalState.lantern_warning,
    lantern_fault_code: operationalState.lantern_fault_code,
    lantern_fault_label: operationalState.lantern_fault_label,
    lantern_fault_status: operationalState.lantern_fault_status,
    lantern_expected_pwm: operationalState.lantern_expected_pwm,
    lantern_expected_state: operationalState.lantern_expected_state,
    lantern_actual_state: operationalState.lantern_actual_state,
    availability_status: operationalState.availability_status,
    lantern_fault_reason: operationalState.lantern_fault_reason,
    ...powerState,
  });

  console.log(
    `[MQTT][LATEST_HEARTBEAT] upserted node_id=${fkNodeId} eui64=${eui64 || '-'} ack=${ackCode}`
  );

  try {
    await appendHeartbeatHistory({
      ...heartbeat,
      ...measurements,
      ...operationalState,
      ...powerState,
      identity_key: device.lantern_id || eui64 || fkNodeId,
      lantern_id: device.lantern_id || null,
      eui64,
      node_id: fkNodeId,
      otbr_id: device.otbr_id || null,
      group_id: device.group_id || null,
      node_class: NODE_CLASSES.NODE_FTD.name,
      ack_code: ackCode,
      ts_ms: tsMs,
      created_at: new Date(tsMs),
    });
  } catch (err) {
    console.error(
      '[MQTT][HEARTBEAT_HISTORY] failed to save FTD heartbeat history:',
      err.message
    );
  }

  return { ...operationalState, ...powerState };
}


function generateRandomPskd(length = DEFAULT_GENERATED_PSKD_LENGTH) {
  let pskd = '';

  for (let i = 0; i < length; i += 1) {
    pskd += PSKD_ALLOWED_CHARS[randomInt(0, PSKD_ALLOWED_CHARS.length)];
  }

  return pskd;
}

function buildPskdHint(pskd) {
  const normalized = normalizeString(pskd);

  if (!normalized) return '';
  if (normalized.length <= 2) return '**';

  return `${normalized[0]}***${normalized[normalized.length - 1]}`;
}

function buildFtdJoinCacheKey(otbrId, ftdEui64, flag) {
  return `${otbrId}:${ftdEui64}:${flag || 'unknown'}`;
}

function getCachedFtdJoinResponse(cacheKey) {
  const cached = ftdJoinResponseCache.get(cacheKey);

  if (!cached) return null;

  const ageMs = Date.now() - cached.created_at_ms;

  if (ageMs > FTD_JOIN_RESPONSE_CACHE_MS) {
    ftdJoinResponseCache.delete(cacheKey);
    return null;
  }

  return cached;
}

function pruneExpiredFtdJoinResponses() {
  const nowMs = Date.now();

  for (const [cacheKey, cached] of ftdJoinResponseCache.entries()) {
    if (!cached || nowMs - cached.created_at_ms > FTD_JOIN_RESPONSE_CACHE_MS) {
      ftdJoinResponseCache.delete(cacheKey);
    }
  }
}

function setCachedFtdJoinResponse(cacheKey, responsePayload) {
  pruneExpiredFtdJoinResponses();

  ftdJoinResponseCache.set(cacheKey, {
    created_at_ms: Date.now(),
    response: responsePayload,
  });
}

async function findDeviceByEui64(eui64) {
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

async function publishFtdJoinResponse(otbrId, responsePayload) {
  const topic = `otbr/${otbrId}/ftd_join_response`;
  const message = JSON.stringify(responsePayload);

  const safeLogPayload = {
    ...responsePayload,
    pskd: responsePayload.pskd ? buildPskdHint(responsePayload.pskd) : undefined,
  };

  if (isMqttPublishDisabled()) {
    console.log('[DEV] MQTT publish skipped by DEV_DISABLE_MQTT_PUBLISH=true');
    return false;
  }

  return new Promise((resolve, reject) => {
    mqtt.publish(topic, message, { qos: 1 }, (err) => {
      if (err) {
        console.error(`[MQTT][FTD_JOIN] Failed to publish response topic=${topic}:`, err.message);
        reject(err);
        return;
      }

      console.log(`[MQTT][FTD_JOIN] Published response topic=${topic}: ${JSON.stringify(safeLogPayload)}`);
      resolve();
    });
  });
}

async function updateDeviceFtdJoinDataset(device, topic, sourcePayload, responsePayload, reason) {
  if (!device || !modelHasAttribute(device, 'dataset')) {
    return;
  }

  const safeResponse = {
    ...responsePayload,
    pskd: undefined,
    pskd_hint: responsePayload.pskd ? buildPskdHint(responsePayload.pskd) : undefined,
  };

  const updatePayload = {
    dataset: {
      ...(device.dataset || {}),
      last_ftd_join_request: sourcePayload,
      last_ftd_join_request_topic: topic,
      last_ftd_join_response: safeResponse,
      last_ftd_join_result: responsePayload.authorized ? 'authorized' : 'rejected',
      last_ftd_join_reason: reason || responsePayload.reason || null,
      last_ftd_join_at: new Date().toISOString(),
    },
  };

  await device.update(updatePayload);
}

async function handleNodeOtbrFtdJoinRequest(topic, msgStr, io) {
  const parsed = safeJsonParse(msgStr);
  const topicParts = extractNodeOtbrFtdJoinRequestTopicParts(topic);
  const topicOtbrId = normalizeString(topicParts.otbr_id);

  if (!parsed.ok) {
    console.error('[MQTT][FTD_JOIN] Invalid JSON:', parsed.error.message);
    return;
  }

  const payload = parsed.data;
  const payloadOtbrId = normalizeString(payload.otbr_id);
  const otbrId = payloadOtbrId || topicOtbrId;
  const requestId = normalizeString(payload.request_id) || `${otbrId || 'unknown'}-${Date.now()}`;
  const ftdEui64 = normalizeEui64(payload.ftd_eui64 || payload.eui64);
  const ftdIpv6 = normalizeString(payload.ftd_ipv6 || payload.ipv6 || payload.peer_ipv6);
  const peerIpv6 = normalizeString(payload.peer_ipv6);
  const flag = normalizeString(payload.flag) || 'unknown';
  const nowIso = new Date().toISOString();

  async function reject(reason, detail = null, device = null) {
    if (!otbrId) {
      console.warn(`[MQTT][FTD_JOIN] Drop without response: ${reason}`);
      return;
    }

    const responsePayload = {
      event: 'ftd_join_response',
      request_id: requestId,
      otbr_id: otbrId,
      ftd_eui64: ftdEui64,
      ftd_ipv6: ftdIpv6,
      peer_ipv6: peerIpv6,
      authorized: false,
      action: 'none',
      reason,
      detail,
      timestamp: new Date().toISOString(),
    };

    await publishFtdJoinResponse(otbrId, responsePayload);

    if (device) {
      await updateDeviceFtdJoinDataset(device, topic, payload, responsePayload, reason);
    }

    io.emit('ftd_join_request_update', {
      ...responsePayload,
      source_payload: payload,
    });
  }

  if (!topicOtbrId || !otbrId) {
    await reject('missing_otbr_id');
    return;
  }

  if (payloadOtbrId && topicOtbrId && payloadOtbrId !== topicOtbrId) {
    await reject('topic_payload_otbr_id_mismatch', `topic=${topicOtbrId} payload=${payloadOtbrId}`);
    return;
  }

  if (!ftdEui64 || !isValidEui64(ftdEui64)) {
    await reject('invalid_ftd_eui64');
    return;
  }

  if (!ftdIpv6) {
    await reject('missing_ftd_ipv6');
    return;
  }

  const otbr = await Otbr.findOne({
    where: { otbr_id: otbrId },
  });

  if (!otbr) {
    await reject('otbr_not_registered');
    return;
  }

  const device = await findDeviceByEui64(ftdEui64);

  if (!device) {
    await reject('ftd_not_registered');
    return;
  }

  const deviceNodeClass =
    normalizeNodeClassName(device.node_class) ||
    normalizeNodeClassCode(device.node_class_code) ||
    normalizeNodeClassCode(device.node_class_id) ||
    NODE_CLASSES.NODE_FTD;

  if (deviceNodeClass.name !== NODE_CLASSES.NODE_FTD.name) {
    await reject('device_is_not_node_ftd', `node_class=${deviceNodeClass.name}`, device);
    return;
  }

  const registeredOtbrId = normalizeString(device.otbr_id);

  if (!registeredOtbrId) {
    await reject('ftd_not_bound_to_otbr', null, device);
    return;
  }

  if (registeredOtbrId !== otbrId) {
    await reject('ftd_registered_to_different_otbr', `registered=${registeredOtbrId} incoming=${otbrId}`, device);
    return;
  }

  if (flag !== 'factory_pskd') {
    const responsePayload = {
      event: 'ftd_join_response',
      request_id: requestId,
      otbr_id: otbrId,
      ftd_eui64: ftdEui64,
      ftd_ipv6: ftdIpv6,
      authorized: false,
      action: 'none',
      reason: 'no_pskd_required',
      detail: `flag=${flag}`,
      timestamp: nowIso,
    };

    await publishFtdJoinResponse(otbrId, responsePayload);
    await updateDeviceFtdJoinDataset(device, topic, payload, responsePayload, 'no_pskd_required');

    io.emit('ftd_join_request_update', {
      ...responsePayload,
      source_payload: payload,
    });

    console.log(`[MQTT][FTD_JOIN] No PSKd generated eui64=${ftdEui64} otbr_id=${otbrId} flag=${flag}`);
    return;
  }

  const cacheKey = buildFtdJoinCacheKey(otbrId, ftdEui64, flag);
  const cached = getCachedFtdJoinResponse(cacheKey);

  let responsePayload;

  if (cached) {
    responsePayload = {
      ...cached.response,
      request_id: requestId,
      reused: true,
      timestamp: nowIso,
    };
  } else {
    const pskd = generateRandomPskd();

    responsePayload = {
      event: 'ftd_join_response',
      request_id: requestId,
      otbr_id: otbrId,
      ftd_eui64: ftdEui64,
      ftd_ipv6: ftdIpv6,
      peer_ipv6: peerIpv6 || '',
      authorized: true,
      action: 'send_pskd_and_add_joiner',
      pskd,
      pskd_hint: buildPskdHint(pskd),
      commission_timeout_s: DEFAULT_COMMISSION_TIMEOUT_S,
      timestamp: nowIso,
    };

    setCachedFtdJoinResponse(cacheKey, responsePayload);
  }

  await publishFtdJoinResponse(otbrId, responsePayload);
  await updateDeviceFtdJoinDataset(device, topic, payload, responsePayload, responsePayload.reused ? 'reused_cached_pskd' : 'generated_pskd');

  await saveCommissionLog({
    otbr_id: otbrId,
    target_id: ftdEui64,
    status: 'INFO',
    step: responsePayload.reused ? 'server_reused_pskd' : 'server_generated_pskd',
    message: responsePayload.reused
      ? 'Reused cached PSKd for Node-OTBR relayed FTD join request'
      : 'Generated PSKd for Node-OTBR relayed FTD join request',
    payload: {
      ...payload,
      pskd_hint: responsePayload.pskd_hint,
      pskd: undefined,
      authorized: true,
      commission_timeout_s: responsePayload.commission_timeout_s,
    },
    created_at: new Date(),
  });

  io.emit('ftd_join_request_update', {
    ...responsePayload,
    pskd: undefined,
    source_payload: payload,
  });

  console.log(
    `[MQTT][FTD_JOIN] authorized otbr_id=${otbrId} eui64=${ftdEui64} ` +
    `pskd=${responsePayload.pskd_hint} reused=${responsePayload.reused ? 1 : 0}`
  );
}

/* =========================================================
   OTBR Gateway Status Handler
   Topic: mainserver/otbr_status/{otbr_id}
   ========================================================= */

async function handleOtbrGatewayStatus(topic, msgStr, io) {
  const parsed = safeJsonParse(msgStr);

  if (!parsed.ok) {
    console.error('[MQTT][OTBR] Invalid gateway_status JSON:', parsed.error.message);
    return;
  }

  const payload = parsed.data;
  const topicOtbrId = extractOtbrIdFromStatusTopic(topic);

  const otbrId = normalizeString(payload.otbr_id) || topicOtbrId;
  const eui64 = normalizeEui64(payload.eui64);
  const payloadOtbrType = normalizeOtbrTypeFromPayload(payload, null);
  const defaultOtbrType = payloadOtbrType || 'NODE_OTBR';
  const nodeClass = resolveNodeClassFromPayload(payload) || NODE_CLASSES.NODE_OTBR;
  const isOnline = resolveOnlineFromPayload(payload);
  const seenAt = new Date();

  if (!otbrId) {
    console.warn('[MQTT][OTBR] gateway_status ignored: missing otbr_id');
    return;
  }

  if (eui64 && !isValidEui64(eui64)) {
    console.warn(`[MQTT][OTBR] gateway_status ignored: invalid eui64=${eui64}`);
    return;
  }

  try {
    const [otbr, created] = await Otbr.findOrCreate({
      where: { otbr_id: otbrId },
      defaults: {
        otbr_id: otbrId,
        otbr_type: defaultOtbrType,
        eui64,
        online: isOnline,
        last_seen_at: seenAt,
        uptime_s: Number.isFinite(Number(payload.uptime_s)) ? Number(payload.uptime_s) : null,
        nat64_prefix: normalizeString(payload.nat64_prefix),
        ...buildNodeClassCreateFields(Otbr, nodeClass),
        dataset: buildDataset({}, 'last_gateway_status', {
          ...payload,
          node_class: nodeClass.name,
          node_class_code: nodeClass.code,
          node_class_id: nodeClass.id,
        }, topic),
      },
    });

    const otbrType = payloadOtbrType || otbr.otbr_type || defaultOtbrType;

    if (!created) {
      const updatePayload = {
        otbr_type: otbrType,
        eui64: eui64 || otbr.eui64,
        online: isOnline,
        last_seen_at: seenAt,
        uptime_s: Number.isFinite(Number(payload.uptime_s)) ? Number(payload.uptime_s) : otbr.uptime_s,
        nat64_prefix: normalizeString(payload.nat64_prefix) || otbr.nat64_prefix,
        dataset: buildDataset(otbr.dataset, 'last_gateway_status', {
          ...payload,
          node_class: nodeClass.name,
          node_class_code: nodeClass.code,
          node_class_id: nodeClass.id,
        }, topic),
      };

      applyNodeClassUpdateFields(otbr, updatePayload, nodeClass);
      await otbr.update(updatePayload);
    }

    io.emit('otbr_status_update', {
      otbr_id: otbrId,
      eui64,
      otbr_type: otbrType,
      node_class: nodeClass.name,
      node_class_code: nodeClass.code,
      node_class_id: nodeClass.id,
      online: isOnline,
      status: isOnline ? 'online' : 'offline',
      last_seen_at: seenAt.toISOString(),
      payload,
    });

    console.log(
      `[MQTT][OTBR] gateway_status updated otbr_id=${otbrId} eui64=${eui64 || '-'} type=${otbrType} online=${isOnline}`
    );
  } catch (err) {
    console.error('[MQTT][OTBR] Failed to update gateway_status:', err.message);
  }
}

/* =========================================================
   Optional OTBR JSON Heartbeat Handler
   Topic: mainserver/otbr_heartbeat/{otbr_id}
   ========================================================= */

async function handleOtbrHeartbeat(topic, msgStr, io) {
  const parsed = safeJsonParse(msgStr);

  if (!parsed.ok) {
    console.warn('[MQTT][OTBR] otbr_heartbeat ignored: invalid JSON');
    return;
  }

  const payload = parsed.data;
  const topicOtbrId = extractOtbrIdFromOtbrHeartbeatTopic(topic);

  const otbrId = normalizeString(payload.otbr_id) || topicOtbrId;
  const eui64 = normalizeEui64(payload.eui64);
  const payloadOtbrType = normalizeOtbrTypeFromPayload(payload, null);
  const defaultOtbrType = payloadOtbrType || 'NODE_OTBR';
  const nodeClass = resolveNodeClassFromPayload(payload) || NODE_CLASSES.NODE_OTBR;
  const seenAt = new Date();

  if (!otbrId) {
    console.warn('[MQTT][OTBR] otbr_heartbeat ignored: missing otbr_id');
    return;
  }

  try {
    const [otbr, created] = await Otbr.findOrCreate({
      where: { otbr_id: otbrId },
      defaults: {
        otbr_id: otbrId,
        otbr_type: defaultOtbrType,
        eui64: eui64 && isValidEui64(eui64) ? eui64 : null,
        online: true,
        last_seen_at: seenAt,
        uptime_s: Number.isFinite(Number(payload.uptime_s)) ? Number(payload.uptime_s) : null,
        nat64_prefix: normalizeString(payload.nat64_prefix),
        ...buildNodeClassCreateFields(Otbr, nodeClass),
        dataset: buildDataset({}, 'last_otbr_heartbeat', {
          ...payload,
          node_class: nodeClass.name,
          node_class_code: nodeClass.code,
          node_class_id: nodeClass.id,
        }, topic),
      },
    });

    const otbrType = payloadOtbrType || otbr.otbr_type || defaultOtbrType;

    if (!created) {
      const updatePayload = {
        otbr_type: otbrType,
        eui64: eui64 && isValidEui64(eui64) ? eui64 : otbr.eui64,
        online: true,
        last_seen_at: seenAt,
        uptime_s: Number.isFinite(Number(payload.uptime_s)) ? Number(payload.uptime_s) : otbr.uptime_s,
        nat64_prefix: normalizeString(payload.nat64_prefix) || otbr.nat64_prefix,
        dataset: buildDataset(otbr.dataset, 'last_otbr_heartbeat', {
          ...payload,
          node_class: nodeClass.name,
          node_class_code: nodeClass.code,
          node_class_id: nodeClass.id,
        }, topic),
      };

      applyNodeClassUpdateFields(otbr, updatePayload, nodeClass);
      await otbr.update(updatePayload);
    }

    io.emit('otbr_heartbeat_update', {
      otbr_id: otbrId,
      eui64,
      otbr_type: otbrType,
      node_class: nodeClass.name,
      node_class_code: nodeClass.code,
      node_class_id: nodeClass.id,
      online: true,
      last_seen_at: seenAt.toISOString(),
      payload,
    });

    console.log(`[MQTT][OTBR] heartbeat updated otbr_id=${otbrId} eui64=${eui64 || '-'} online=true`);
  } catch (err) {
    console.error('[MQTT][OTBR] Failed to update otbr heartbeat:', err.message);
  }
}

/* =========================================================
   S-NODE Heartbeat Identity Resolver
   Topic: mainserver/otbr/{otbr_id}/snode/heartbeat/{eui64}
   ========================================================= */

async function resolveHeartbeatIdentity({ topicOtbrId, eui64 }) {
  const normalizedEui64 = normalizeEui64(eui64);

  if (!normalizedEui64) {
    return {
      type: 'unknown',
      reason: 'missing_eui64',
    };
  }

  const otbr = await Otbr.findOne({
    where: { eui64: normalizedEui64 },
  });

  if (otbr) {
    return {
      type: 'otbr',
      otbr,
      reason: otbr.otbr_id === topicOtbrId
        ? 'matched_otbr_eui64_and_topic_otbr_id'
        : 'matched_otbr_eui64_only',
    };
  }

  const device = await Device.findOne({
    where: { eui64: normalizedEui64 },
  });

  if (device) {
    return {
      type: 'device',
      device,
      reason: 'matched_device_eui64',
    };
  }

  return {
    type: 'unknown',
    reason: 'eui64_not_found_in_otbr_or_device_table',
  };
}

async function handleOtbrSelfHeartbeat({ topic, msgStr, io }) {
  const topicParts = extractOtbrSelfHeartbeatTopicParts(topic);
  const heartbeat = parsePipeHeartbeat(msgStr);
  logHeartbeatTranslation('NODE_OTBR_SELF', topic, msgStr, heartbeat);
  const topicOtbrId = normalizeString(topicParts.otbr_id);
  const topicEui64 = normalizeEui64(topicParts.eui64);
  const payloadEui64 = normalizeEui64(heartbeat.eui64);
  const eui64 = topicEui64 || payloadEui64;

  if (topicEui64 && payloadEui64 && topicEui64 !== payloadEui64) {
    console.warn(
      `[MQTT][OTBR][SECURITY] rejected self heartbeat: topic/payload eui64 mismatch ` +
      `topic_eui64=${topicEui64} payload_eui64=${payloadEui64} otbr_id=${topicOtbrId}`
    );
    return true;
  }

  if (!topicOtbrId || !eui64) {
    console.warn('[MQTT][OTBR] self heartbeat ignored: invalid topic/payload');
    return;
  }

  let identity = await resolveHeartbeatIdentity({
    topicOtbrId,
    eui64,
  });

  if (identity.type !== 'otbr' && topicParts.topic_family === 'node_otbr_self_heartbeat') {
    let otbr = await Otbr.findOne({
      where: { otbr_id: topicOtbrId },
    });

    if (!otbr && eui64 && isValidEui64(eui64)) {
      const createdAt = new Date();
      [otbr] = await Otbr.findOrCreate({
        where: { otbr_id: topicOtbrId },
        defaults: {
          otbr_id: topicOtbrId,
          otbr_type: 'NODE_OTBR',
          eui64,
          online: true,
          last_seen_at: createdAt,
          ...buildNodeClassCreateFields(Otbr, NODE_CLASSES.NODE_OTBR),
          dataset: buildDataset({}, 'first_node_otbr_self_heartbeat', {
            eui64,
            topic_family: topicParts.topic_family,
            node_class: NODE_CLASSES.NODE_OTBR.name,
            node_class_code: NODE_CLASSES.NODE_OTBR.code,
            node_class_id: NODE_CLASSES.NODE_OTBR.id,
          }, topic),
        },
      });
    }

    if (otbr) {
      identity = {
        type: 'otbr',
        otbr,
        reason: 'topic_node_otbr_self_heartbeat',
      };
    }
  }

  if (identity.type === 'otbr') {
    const seenAt = new Date();
    const tsMs = seenAt.getTime();
    const otbrId = identity.otbr.otbr_id || topicOtbrId;
    const ackCode = normalizeHeartbeatAckStatus(heartbeat.ack_code || heartbeat.status, 'H1');

    let statusCounts24h = null;

    const { vrms, irms, pwr, pf, brightness } = normalizeHeartbeatMeasurements(heartbeat);

    const operationalState = await evaluateAndPersistStreetlightHeartbeat({
      ...heartbeat,
      ack_code: ackCode,
      isOnline: true,
      vrms,
      irms,
      pwr,
      powerW: pwr,
      brightness,
      ts_ms: tsMs,
      lantern_id: identity.otbr.lantern_id || null,
      eui64,
      node_id: identity.otbr.eui64 || null,
      otbr_id: otbrId,
      group_id: identity.otbr.group_id || null,
    }, { io, now: seenAt });
    const powerState = await evaluateAndPersistPowerLoss({
      ...heartbeat,
      vrms,
      irms,
      pwr,
      raw_status: heartbeat.ack_code ?? heartbeat.status,
      ack_code: ackCode,
      availability_status: operationalState.availability_status,
      ts_ms: tsMs,
      lantern_id: identity.otbr.lantern_id || null,
      eui64,
      node_id: identity.otbr.eui64 || null,
      group_id: identity.otbr.group_id || null,
    }, { io, now: seenAt });
    Object.assign(operationalState, powerState);

    const normalizedHeartbeat = {
      ...heartbeat,
      ack_code: ackCode,
      status: ackCode,
      ts_ms: tsMs,
      status_counts_24h: statusCounts24h,

      // Canonical scale aliases for NODE_OTBR frontend consumers.
      vrms,
      irms,
      pwr,
      powerW: pwr,
      pf,
      brightness,
      lamp_state: operationalState.lamp_state,
      lantern_status: operationalState.lantern_status,
      lantern_fault: operationalState.lantern_fault,
      lantern_warning: operationalState.lantern_warning,
      isFaultyLantern: operationalState.isFaultyLantern,
      is_lamp_on: operationalState.is_lamp_on,
      expected_lamp_on: operationalState.expected_lamp_on,
      mains_available: operationalState.mains_available,
      measurement_valid_for_fault: operationalState.measurement_valid_for_fault,
      is_daylight_burner: operationalState.is_daylight_burner,
      lantern_fault_reason: operationalState.lantern_fault_reason,
      lantern_fault_code: operationalState.lantern_fault_code,
      lantern_fault_label: operationalState.lantern_fault_label,
      lantern_fault_status: operationalState.lantern_fault_status,
      lantern_expected_pwm: operationalState.lantern_expected_pwm,
      lantern_expected_state: operationalState.lantern_expected_state,
      lantern_actual_state: operationalState.lantern_actual_state,
      availability_status: operationalState.availability_status,
      mains_status: operationalState.mains_status,
      power_loss_status: operationalState.power_loss_status,
      power_loss_reason: operationalState.power_loss_reason,
      blackout_status: operationalState.blackout_status,
      blackout_group_id: operationalState.blackout_group_id,
      blackout_incident_id: operationalState.blackout_incident_id,

      // Keep raw values with explicit scale names while preserving old keys above.
      irms_x1000: heartbeat.irms_x1000 ?? heartbeat.irms_x100,
      pwr_x100: heartbeat.pwr_x100 ?? heartbeat.pwr_x10,
      pf_x1000: heartbeat.pf_x1000 ?? heartbeat.pf_x100,
    };

    try {
      await appendHeartbeatHistory({
        ...normalizedHeartbeat,
        identity_key: identity.otbr.lantern_id || eui64 || otbrId,
        lantern_id: identity.otbr.lantern_id || null,
        eui64,
        node_id: eui64 || otbrId,
        otbr_id: otbrId,
        group_id: identity.otbr.group_id || null,
        parlimen: identity.otbr.parlimen || null,
        node_class: NODE_CLASSES.NODE_OTBR.name,
        created_at: seenAt,
      });
    } catch (err) {
      console.error(
        '[MQTT][HEARTBEAT_HISTORY] failed to save OTBR heartbeat history:',
        err.message
      );
    }

    try {
      statusCounts24h = await queryStatusSummaryForAliases([
        eui64,
        otbrId,
        topicOtbrId,
      ]);
    } catch (summaryError) {
      console.error(
        `[MQTT][OTBR] status summary query failed for ${eui64 || otbrId}:`,
        summaryError.message
      );
    }

    normalizedHeartbeat.status_counts_24h = statusCounts24h;

    await identity.otbr.update({
      online: true,
      last_seen_at: seenAt,
      dataset: {
        ...(identity.otbr.dataset || {}),
        last_self_heartbeat: {
          ...normalizedHeartbeat,
          node_class: NODE_CLASSES.NODE_OTBR.name,
          node_class_code: NODE_CLASSES.NODE_OTBR.code,
          node_class_id: NODE_CLASSES.NODE_OTBR.id,
          topic_family: topicParts.topic_family,
        },
        last_self_heartbeat_raw: msgStr,
        last_self_heartbeat_topic: topic,
        last_self_heartbeat_at: seenAt.toISOString(),
        self_heartbeat_reason: identity.reason,
        node_class: NODE_CLASSES.NODE_OTBR.name,
        node_class_code: NODE_CLASSES.NODE_OTBR.code,
        node_class_id: NODE_CLASSES.NODE_OTBR.id,
        status_counts_24h: statusCounts24h,
      },
    });

    io.emit('otbr_self_heartbeat_update', {
      otbr_id: otbrId,
      eui64,
      online: true,
      last_seen_at: seenAt.toISOString(),
      ack_code: ackCode,
      status: ackCode,
      status_counts_24h: statusCounts24h,
      heartbeat: normalizedHeartbeat,
    });

    console.log(
      `[MQTT][OTBR] self heartbeat updated otbr_id=${otbrId} eui64=${eui64} ack=${ackCode} counts=${JSON.stringify(statusCounts24h)} reason=${identity.reason}`
    );

    return true;
  }

  if (identity.type === 'device') {
    return false;
  }

  console.warn(
    `[MQTT][HEARTBEAT] Unknown heartbeat source otbr_id=${topicOtbrId} eui64=${eui64} reason=${identity.reason}`
  );

  return true;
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
      reason: otbr.otbr_id === topicOtbrId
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

async function handleSnodeLocationRegister(topic, msgStr, io) {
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
      { qos: 1 }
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
          dataset: buildDataset({}, 'last_location_register', {
            ...payload,
            node_class: nodeClass.name,
            node_class_code: nodeClass.code,
            node_class_id: nodeClass.id,
            classification_reason: classification.reason,
          }, topic),
        },
      });

      const updatePayload = {
        eui64: eui64 || otbr.eui64,
        online: true,
        last_seen_at: new Date(),
        dataset: buildDataset(otbr.dataset, 'last_location_register', {
          ...payload,
          node_class: nodeClass.name,
          node_class_code: nodeClass.code,
          node_class_id: nodeClass.id,
          classification_reason: classification.reason,
          lat,
          lon,
        }, topic),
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
          { qos: 1 }
        );

        console.warn(`[MQTT][LOCATION] Device not found eui64=${eui64} node_class=${nodeClass.name}`);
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
        updatePayload.transport = nodeClass.name === NODE_CLASSES.NODE_LTE.name ? 'lte' : 'openthread';
      }

      if (modelHasAttribute(device, 'dataset')) {
        updatePayload.dataset = buildDataset(device.dataset, 'last_location_register', {
          ...payload,
          node_class: nodeClass.name,
          node_class_code: nodeClass.code,
          node_class_id: nodeClass.id,
          classification_reason: classification.reason,
          lat,
          lon,
        }, topic);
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
        { qos: 1 }
      );

      console.warn(`[MQTT][LOCATION] Unknown node_class for eui64=${eui64} reason=${classification.reason}`);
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
      { qos: 1 }
    );

    console.log(
      `[MQTT][LOCATION] Registered node_class=${nodeClass.name} code=${nodeClass.code} reason=${classification.reason} otbr_id=${otbrId} eui64=${eui64} lat=${lat} lon=${lon}`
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
      { qos: 1 }
    );
  }
}



function resolveTiltAlarmActive(payload = {}) {
  for (const value of [
    payload.alarm,
    payload.tilt_alarm,
    payload.tilted,
    payload.alert_required,
    payload.notification_required,
  ]) {
    const parsed = parseBooleanLike(value);
    if (parsed !== null) return parsed;
  }

  const state = normalizeString(payload.state || payload.status || payload.alarm_state)?.toLowerCase();

  if (state) {
    if (['active', 'alarm', 'tilted', 'triggered', 'warning', 'fault'].includes(state)) return true;
    if (['clear', 'cleared', 'normal', 'ok', 'idle', 'inactive', 'false'].includes(state)) return false;
  }

  return false;
}

function normalizeTiltSeverity(payload = {}, alarmActive = false) {
  const severity = normalizeString(payload.severity)?.toLowerCase();

  if (['critical', 'error', 'warning', 'info', 'cleared'].includes(severity)) {
    return severity;
  }

  return alarmActive ? 'warning' : 'cleared';
}

function isSnodeTiltAlarmTopic(topic = '') {
  return (
    topic.startsWith('mainserver/tilt_alarm/') ||
    (
      (topic.startsWith('mainserver/otbr/') || topic.startsWith('mainserver/node_ftd/')) &&
      topic.includes('/snode/tilt_alarm/')
    )
  );
}

function formatBool01(value) {
  const parsed = parseBooleanLike(value);
  if (parsed === null) return '-';
  return parsed ? '1' : '0';
}

function formatNumberUnit(value, unit = '', decimals = null) {
  if (value === null || value === undefined || value === '') return '-';
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return String(value);
  const rendered = Number.isInteger(decimals) ? numeric.toFixed(decimals) : String(numeric);
  return unit ? `${rendered}${unit}` : rendered;
}

function cdegToDeg(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric / 100 : null;
}

function resolveTiltAngleDeg(payload = {}) {
  const direct = toFiniteNumber(payload.tilt_angle_deg ?? payload.angle_deg ?? payload.angle);
  if (direct !== null) return direct;
  return cdegToDeg(payload.tilt_angle_cdeg);
}

function resolveRollDeg(payload = {}) {
  const direct = toFiniteNumber(payload.roll_deg);
  if (direct !== null) return direct;
  return cdegToDeg(payload.roll_cdeg);
}

function resolvePitchDeg(payload = {}) {
  const direct = toFiniteNumber(payload.pitch_deg);
  if (direct !== null) return direct;
  return cdegToDeg(payload.pitch_cdeg);
}

function logIncomingMqttMessage(topic, msgStr) {
  if (isSnodeTiltAlarmTopic(topic)) {
    const parsed = safeJsonParse(msgStr);

    if (!parsed.ok) {
      console.warn(`[MQTT][RX][TILT] status=json_invalid topic=${topic} error=${parsed.error.message}`);
      return;
    }

    const payload = parsed.data || {};
    const topicParts = extractSnodeTiltAlarmTopicParts(topic);
    const alarmActive = resolveTiltAlarmActive(payload);
    const severity = normalizeTiltSeverity(payload, alarmActive).toUpperCase();
    const state = alarmActive ? 'ACTIVE' : 'CLEARED';
    const eui64 = normalizeEui64(payload.ftd_eui64 || payload.eui64 || payload.node_id) || topicParts.eui64 || '-';
    const otbrId = normalizeString(payload.otbr_id) || topicParts.otbr_id || '-';
    const eventCode = normalizeString(payload.event_code) || '-';
    const eventName = normalizeString(payload.event_name) || normalizeString(payload.event) || '-';
    const faultName = normalizeString(payload.fault_name) || '-';

    console.log(
      `[MQTT][RX][TILT] otbr=${otbrId} eui64=${eui64} msg=${payload.msg_id ?? '-'} seq=${payload.seq ?? '-'} ` +
      `event=${eventCode}/${eventName} state=${state} alarm=${alarmActive ? 1 : 0} severity=${severity}`
    );

    console.log(
      `[MQTT][RX][TILT][SENSOR] angle=${formatNumberUnit(resolveTiltAngleDeg(payload), 'deg', 2)} ` +
      `roll=${formatNumberUnit(resolveRollDeg(payload), 'deg', 2)} pitch=${formatNumberUnit(resolvePitchDeg(payload), 'deg', 2)} ` +
      `mag=${formatNumberUnit(payload.mag_mg, 'mg')} shock=${formatNumberUnit(payload.impact_shock_mg, 'mg')} ` +
      `delta=${formatNumberUnit(payload.impact_delta_mg, 'mg')} vib_rms=${formatNumberUnit(payload.vibration_rms_mg, 'mg')}`
    );

    console.log(
      `[MQTT][RX][TILT][STATE] active_events=${payload.active_events ?? '-'} latched_events=${payload.latched_events ?? '-'} ` +
      `impact_count=${payload.impact_count ?? '-'} freefall_count=${payload.freefall_count ?? '-'} ` +
      `vibration_count=${payload.vibration_count ?? '-'} reject_count=${payload.reject_count ?? '-'} ` +
      `sensor_ok=${formatBool01(payload.sensor_ok)} calibrated=${formatBool01(payload.calibrated)} fault=${payload.fault ?? '-'}:${faultName}`
    );

    return;
  }

  const maxPayloadLogLen = Number(process.env.MQTT_LOG_PAYLOAD_MAX_LEN || 500);
  const shouldLogRawPayload = !['false', '0', 'off', 'none'].includes(
    String(process.env.MQTT_LOG_RAW_PAYLOAD || 'compact').trim().toLowerCase()
  );

  if (!shouldLogRawPayload) {
    console.log(`[MQTT] Message on ${topic}`);
    return;
  }

  if (msgStr.length > maxPayloadLogLen) {
    console.log(`[MQTT] Message on ${topic}: ${msgStr.slice(0, maxPayloadLogLen)}... <truncated len=${msgStr.length}>`);
    return;
  }

  console.log(`[MQTT] Message on ${topic}: ${msgStr}`);
}

function logTiltAccepted(eventForUi = {}, topicFamily = null) {
  const state = normalizeString(eventForUi.state)?.toUpperCase() || (eventForUi.alarm ? 'ACTIVE' : 'CLEARED');
  const severity = normalizeString(eventForUi.severity)?.toUpperCase() || '-';
  const eventCode = normalizeString(eventForUi.event_code) || '-';
  const eventName = normalizeString(eventForUi.event_name) || '-';

  console.log(
    `[MQTT][TILT][ACCEPTED] otbr=${eventForUi.otbr_id || '-'} eui64=${eventForUi.eui64 || '-'} ` +
    `node_id=${eventForUi.node_id || '-'} group=${eventForUi.group_id || '-'} state=${state} ` +
    `severity=${severity} event=${eventCode}/${eventName} msg=${eventForUi.msg_id ?? '-'} seq=${eventForUi.seq ?? '-'} ` +
    `topic_family=${topicFamily || '-'}`
  );

  console.log(
    `[MQTT][TILT][ACCEPTED][SENSOR] angle=${formatNumberUnit(eventForUi.tilt_angle_deg, 'deg', 2)} ` +
    `roll=${formatNumberUnit(eventForUi.roll_deg, 'deg', 2)} pitch=${formatNumberUnit(eventForUi.pitch_deg, 'deg', 2)} ` +
    `mag=${formatNumberUnit(eventForUi.mag_mg, 'mg')} active_events=${eventForUi.active_events ?? '-'} ` +
    `latched_events=${eventForUi.latched_events ?? '-'} alert=${eventForUi.alert_required ? 1 : 0} ` +
    `notification=${eventForUi.notification_required ? 1 : 0}`
  );
}

function tiltPolicyLogMetrics(event = {}, policy = {}) {
  if (policy.normalizedEventCode === 'T2') {
    return `|impact_delta_mg=${event.impact_delta_mg ?? '-'}|impact_shock_mg=${event.impact_shock_mg ?? '-'}`;
  }
  if (policy.normalizedEventCode === 'T3') {
    return `|mag_mg=${event.mag_mg ?? '-'}|reason=${event.payload?.reason || event.reason || '-'}`;
  }
  if (policy.normalizedEventCode === 'T4') {
    return `|vibration_rms_mg=${event.vibration_rms_mg ?? '-'}`;
  }
  return '';
}

/* =========================================================
   Device / S-NODE Tilt Alarm Handler
   Topic: mainserver/otbr/{otbr_id}/snode/tilt_alarm/{eui64}
   ========================================================= */

async function handleSnodeTiltAlarm(topic, msgStr, io) {
  const topicParts = extractSnodeTiltAlarmTopicParts(topic);
  const parsed = safeJsonParse(msgStr);

  if (!parsed.ok) {
    console.error('[MQTT][TILT] Invalid tilt_alarm JSON:', parsed.error.message);
    return;
  }

  const payload = parsed.data || {};
  const topicOtbrId = normalizeString(topicParts.otbr_id);
  const payloadOtbrId = normalizeString(payload.otbr_id);
  const otbrId = payloadOtbrId || topicOtbrId;

  const topicEui64 = normalizeEui64(topicParts.eui64);
  const payloadEui64 = normalizeEui64(payload.ftd_eui64 || payload.eui64 || payload.node_id);
  const eui64 = payloadEui64 || topicEui64;

  if (!topicOtbrId || !otbrId) {
    console.warn(`[MQTT][TILT] rejected tilt_alarm: missing otbr_id topic=${topic}`);
    return;
  }

  if (payloadOtbrId && topicOtbrId && payloadOtbrId !== topicOtbrId) {
    console.warn(
      `[MQTT][TILT][SECURITY] rejected tilt_alarm: topic/payload otbr_id mismatch ` +
      `topic_otbr_id=${topicOtbrId} payload_otbr_id=${payloadOtbrId} topic=${topic}`
    );
    return;
  }

  if (!eui64 || !isValidEui64(eui64)) {
    console.warn(`[MQTT][TILT] rejected tilt_alarm: invalid eui64 topic=${topic}`);
    return;
  }

  if (topicEui64 && payloadEui64 && topicEui64 !== payloadEui64) {
    console.warn(
      `[MQTT][TILT][SECURITY] rejected tilt_alarm: topic/payload eui64 mismatch ` +
      `topic_eui64=${topicEui64} payload_eui64=${payloadEui64} otbr_id=${otbrId}`
    );
    return;
  }

  const alarmActive = resolveTiltAlarmActive(payload);
  const severity = normalizeTiltSeverity(payload, alarmActive);
  const seenAt = new Date();
  const seenAtIso = seenAt.toISOString();

  const normalizedEvent = {
    event: 'tilt_alarm',
    type: 'tilt_alarm',
    category: 'snode_event',
    source: normalizeString(payload.source) || 'node_ftd',
    relay_source: normalizeString(payload.relay_source) || 'node_otbr',

    otbr_id: otbrId,
    parent_otbr_id: otbrId,
    incoming_otbr_id: topicOtbrId,
    eui64,
    ftd_eui64: eui64,

    node_class: NODE_CLASSES.NODE_FTD.name,
    node_class_code: NODE_CLASSES.NODE_FTD.code,
    node_class_id: NODE_CLASSES.NODE_FTD.id,

    alarm: alarmActive,
    tilt_alarm: alarmActive,
    state: alarmActive ? 'active' : 'cleared',
    severity,
    alert_required: alarmActive,
    notification_required: true,
    msg_id: toFiniteNumber(payload.msg_id),
    seq: toFiniteNumber(payload.seq),

    x_raw: payload.x_raw ?? payload.x ?? null,
    y_raw: payload.y_raw ?? payload.y ?? null,
    z_raw: payload.z_raw ?? payload.z ?? null,
    angle_deg: payload.angle_deg ?? payload.angle ?? null,
    threshold_deg: payload.threshold_deg ?? payload.threshold ?? null,

    tilt_angle_deg: resolveTiltAngleDeg(payload),
    roll_deg: resolveRollDeg(payload),
    pitch_deg: resolvePitchDeg(payload),
    tilt_angle_cdeg: toFiniteNumber(payload.tilt_angle_cdeg),
    roll_cdeg: toFiniteNumber(payload.roll_cdeg),
    pitch_cdeg: toFiniteNumber(payload.pitch_cdeg),
    mag_mg: toFiniteNumber(payload.mag_mg),
    impact_shock_mg: toFiniteNumber(payload.impact_shock_mg),
    impact_delta_mg: toFiniteNumber(payload.impact_delta_mg),
    vibration_rms_mg: toFiniteNumber(payload.vibration_rms_mg),
    active_events: toFiniteNumber(payload.active_events),
    latched_events: toFiniteNumber(payload.latched_events),
    impact_count: toFiniteNumber(payload.impact_count),
    freefall_count: toFiniteNumber(payload.freefall_count),
    vibration_count: toFiniteNumber(payload.vibration_count),
    reject_count: toFiniteNumber(payload.reject_count),
    event_code: normalizeString(payload.event_code),
    event_name: normalizeString(payload.event_name),
    sensor_ok: parseBooleanLike(payload.sensor_ok),
    calibrated: parseBooleanLike(payload.calibrated),
    fault: toFiniteNumber(payload.fault),
    fault_name: normalizeString(payload.fault_name),

    peer_ipv6: normalizeString(payload.peer_ipv6),
    stable_ipv6: normalizeString(payload.stable_ipv6 || payload.ftd_ipv6 || payload.ipv6),
    source_uri: normalizeString(payload.source_uri) || 'snode/tilt_alarm',
    topic_family: topicParts.topic_family,
    source_topic: topic,

    gateway_received_at: normalizeString(payload.gateway_received_at),
    server_received_at: seenAtIso,
    received_at: seenAtIso,

    raw_payload: payload,
  };

  try {
    const device = await findDeviceByEui64(eui64);

    if (!device) {
      console.warn(`[MQTT][TILT][UNKNOWN] tilt_alarm received but device not registered eui64=${eui64} otbr_id=${otbrId}`);

      io.emit('unknown_snode_tilt_alarm', {
        ...normalizedEvent,
        reason: 'device_not_registered',
      });

      io.emit('snode_tilt_alarm_update', {
        ...normalizedEvent,
        device_known: false,
      });

      return;
    }

    const deviceNodeClass =
      normalizeNodeClassName(device.node_class) ||
      normalizeNodeClassCode(device.node_class_code) ||
      normalizeNodeClassCode(device.node_class_id) ||
      NODE_CLASSES.NODE_FTD;

    if (deviceNodeClass.name !== NODE_CLASSES.NODE_FTD.name) {
      console.warn(
        `[MQTT][TILT] rejected tilt_alarm: device is not node-ftd ` +
        `eui64=${eui64} node_class=${deviceNodeClass.name} incoming_otbr_id=${otbrId}`
      );
      return;
    }

    const registeredOtbrId = normalizeString(device.otbr_id);

    if (registeredOtbrId && registeredOtbrId !== otbrId) {
      console.warn(
        `[MQTT][TILT][SECURITY] rejected tilt_alarm: FTD registered to different OTBR ` +
        `eui64=${eui64} registered=${registeredOtbrId} incoming=${otbrId}`
      );

      io.emit('unknown_snode_tilt_alarm', {
        ...normalizedEvent,
        reason: 'ftd_registered_to_different_otbr',
        registered_otbr_id: registeredOtbrId,
      });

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

    applyNodeClassUpdateFields(device, updatePayload, NODE_CLASSES.NODE_FTD);

    if (modelHasAttribute(device, 'dataset')) {
      updatePayload.dataset = {
        ...(device.dataset || {}),
        last_tilt_alarm: {
          ...normalizedEvent,
          node_id: device.node_id || null,
          lantern_id: device.lantern_id || null,
          group_id: device.group_id || payload.group_id || null,
          registered_otbr_id: registeredOtbrId || otbrId,
          device_known: true,
        },
        last_tilt_alarm_raw: msgStr,
        last_tilt_alarm_topic: topic,
        last_tilt_alarm_at: seenAtIso,
      };
    }

    if (Object.keys(updatePayload).length > 0) {
      await device.update(updatePayload);
    }

    const eventForUi = {
      ...normalizedEvent,
      node_id: device.node_id || null,
      lantern_id: device.lantern_id || null,
      group_id: device.group_id || payload.group_id || null,
      registered_otbr_id: registeredOtbrId || otbrId,
      device_known: true,
      marker_target: 'node-ftd',
      update_scope: 'device',
    };

    const persistedEvent = await saveDeviceEventFromTilt(eventForUi, topic, topicParts);
    const alertPolicy = evaluateTiltAlertPolicy(persistedEvent);
    const lifecycleKey = buildTiltAlertKey(persistedEvent.eui64 || persistedEvent.ftd_eui64, persistedEvent.event_code);
    console.log(
      `DEVICE_EVENT|action=create|id=${persistedEvent.id || '-'}|key=${lifecycleKey || '-'}|` +
      `eui64=${persistedEvent.eui64 || '-'}|event_code=${alertPolicy.normalizedEventCode || persistedEvent.event_code || 'general'}|` +
      `state=${alertPolicy.normalizedState || persistedEvent.state || '-'}`
    );

    io.emit('device_event_update', persistedEvent);
    io.emit('snode_tilt_alarm_update', persistedEvent);

    if (alertPolicy.normalizedState === 'cleared') {
      const alertResult = await upsertOrResolveTiltAlert({
        event: persistedEvent,
        payload: normalizedEvent.raw_payload,
      });

      if (alertResult?.alert && alertResult.resolved) {
        console.log(
          `DEVICE_ALERT|action=resolve|id=${alertResult.alert.id || '-'}|key=${alertResult.alert.alert_key || '-'}|` +
          `eui64=${alertResult.alert.eui64 || '-'}|event_code=${alertResult.alert.event_code || 'general'}|status=${alertResult.alert.status || '-'}`
        );
        io.emit('device_alert_resolved', alertResult.alert);
      } else {
        console.log(
          `DEVICE_ALERT|action=clear_noop|key=${lifecycleKey || '-'}|eui64=${persistedEvent.eui64 || '-'}|` +
          `event_code=${alertPolicy.normalizedEventCode || persistedEvent.event_code || 'general'}|reason=no_active_alert`
        );
      }
    } else if (alertPolicy.alertEligible) {
      const alertResult = await upsertOrResolveTiltAlert({
        event: persistedEvent,
        payload: normalizedEvent.raw_payload,
      });

      if (alertResult?.alert && ['active', 'acknowledged'].includes(alertResult.alert.status)) {
        const alertAction = {
          created: 'create',
          updated: 'update',
          reopened: 'reopen',
        }[alertResult.action] || alertResult.action || 'update';
        const ackReset = alertAction === 'reopen' ? '|ack_reset=1' : '';
        console.log(
          `DEVICE_ALERT|action=${alertAction}|id=${alertResult.alert.id || '-'}|key=${alertResult.alert.alert_key || '-'}|` +
          `eui64=${alertResult.alert.eui64 || '-'}|event_code=${alertResult.alert.event_code || 'general'}|status=${alertResult.alert.status || '-'}` +
          ackReset
        );
        io.emit('device_alert_update', alertResult.alert);
      }
    } else {
      console.log(
        `DEVICE_ALERT|action=suppress|key=${lifecycleKey || '-'}|eui64=${persistedEvent.eui64 || '-'}|` +
        `event_code=${alertPolicy.normalizedEventCode || persistedEvent.event_code || 'general'}|reason=${alertPolicy.reason || 'not_actionable'}` +
        tiltPolicyLogMetrics(persistedEvent, alertPolicy)
      );
    }

    logTiltAccepted(persistedEvent, topicParts.topic_family);
  } catch (err) {
    console.error('[MQTT][TILT] Failed to handle tilt_alarm:', err.message);
  }
}


/* =========================================================
   Device / S-NODE kWh Report Handler
   Topic: mainserver/otbr/{otbr_id}/snode/kwh_report/{eui64}
   ========================================================= */

async function handleSnodeKwhReport(topic, msgStr, io) {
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
      `topic_otbr_id=${topicOtbrId} payload_otbr_id=${payloadOtbrId} topic=${topic}`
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
      `topic_eui64=${topicEui64} payload_eui64=${payloadEui64} otbr_id=${otbrId}`
    );
    return;
  }

  const totalKwh = Number(payload.total_kwh);
  const totalWh = Number(payload.total_wh);

  if (!Number.isFinite(totalKwh) && !Number.isFinite(totalWh)) {
    console.warn(`[MQTT][KWH] rejected kwh_report: missing total_kwh/total_wh eui64=${eui64} otbr_id=${otbrId}`);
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
      console.warn(`[MQTT][KWH] kwh_report received but device not found eui64=${eui64} otbr_id=${otbrId}`);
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
          `eui64=${eui64} registered=${registeredOtbrId} incoming=${otbrId}`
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
        updatePayload.dataset = buildDataset(device.dataset, 'last_kwh_report', {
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
        }, topic);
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
      node_running_hours: Number.isFinite(Number(payload.node_running_hours)) ? Number(payload.node_running_hours) : null,
      lantern_running_hours: Number.isFinite(Number(payload.lantern_running_hours)) ? Number(payload.lantern_running_hours) : null,
      measurement_valid: Boolean(payload.measurement_valid),
      measurement_fresh: Boolean(payload.measurement_fresh),
      received_at: seenAtIso,
      payload,
    });

    console.log(
      `[MQTT][KWH] accepted otbr_id=${otbrId} eui64=${eui64} ` +
      `msg_id=${msgId ?? '-'} report_type=${reportType} total_kwh=${Number.isFinite(totalKwh) ? totalKwh : '-'} ` +
      `total_wh=${Number.isFinite(totalWh) ? totalWh : '-'}`
    );
  } catch (err) {
    console.error('[MQTT][KWH] Failed to handle kwh_report:', err.message);
  }
}


/* =========================================================
   Node-OTBR Own kWh Report Handler
   Topic: mainserver/node_otbr/{otbr_id}/kwh_report/{otbr_eui64}
   ========================================================= */

async function handleNodeOtbrKwhReport(topic, msgStr, io) {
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
      `topic_otbr_id=${topicOtbrId} payload_otbr_id=${payloadOtbrId} topic=${topic}`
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
      `topic_eui64=${topicEui64} payload_eui64=${payloadEui64} otbr_id=${otbrId}`
    );
    return;
  }

  const totalKwh = Number(payload.total_kwh);
  const totalWh = Number(payload.total_wh);

  if (!Number.isFinite(totalKwh) && !Number.isFinite(totalWh)) {
    console.warn(`[MQTT][OTBR_KWH] rejected kwh_report: missing total_kwh/total_wh eui64=${eui64} otbr_id=${otbrId}`);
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
        dataset: buildDataset({}, 'last_kwh_report', {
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
        }, topic),
      },
    });

    const updatePayload = {
      eui64: eui64 || otbr.eui64,
      online: true,
      last_seen_at: seenAt,
      dataset: buildDataset(otbr.dataset, 'last_kwh_report', {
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
      }, topic),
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
      node_running_hours: Number.isFinite(Number(payload.node_running_hours)) ? Number(payload.node_running_hours) : null,
      lantern_running_hours: Number.isFinite(Number(payload.lantern_running_hours)) ? Number(payload.lantern_running_hours) : null,
      measurement_valid: Boolean(payload.measurement_valid),
      measurement_fresh: Boolean(payload.measurement_fresh),
      received_at: seenAtIso,
      payload,
    });

    console.log(
      `[MQTT][OTBR_KWH] accepted otbr_id=${otbrId} eui64=${eui64} ` +
      `msg_id=${msgId ?? '-'} report_type=${reportType} total_kwh=${Number.isFinite(totalKwh) ? totalKwh : '-'} ` +
      `total_wh=${Number.isFinite(totalWh) ? totalWh : '-'}`
    );
  } catch (err) {
    console.error('[MQTT][OTBR_KWH] Failed to handle kwh_report:', err.message);
  }
}

/* =========================================================
   Device / S-NODE Heartbeat Handler
   ========================================================= */

  async function handleDeviceHeartbeat(topic, msgStr, io) {
    const topicParts = extractDeviceHeartbeatTopicParts(topic);
    const heartbeat = parsePipeHeartbeat(msgStr);
    logHeartbeatTranslation('NODE_FTD_RELAYED', topic, msgStr, heartbeat);

    const topicOtbrId = normalizeString(topicParts.otbr_id);
    const topicEui64 = normalizeEui64(topicParts.eui64);
    const payloadEui64 = normalizeEui64(heartbeat.eui64);
    const eui64 = topicEui64 || payloadEui64;

    if (!topicOtbrId) {
      console.warn(`[MQTT][S-NODE] rejected heartbeat: missing topic otbr_id topic=${topic}`);
      return;
    }

    if (!eui64 || !isValidEui64(eui64)) {
      console.warn(`[MQTT][S-NODE] rejected heartbeat: invalid eui64 topic=${topic} payload=${msgStr}`);
      return;
    }

    if (!payloadEui64 || !isValidEui64(payloadEui64)) {
      console.warn(`[MQTT][S-NODE] rejected heartbeat: invalid payload eui64 topic=${topic} payload=${msgStr}`);
      return;
    }

    if (topicEui64 && topicEui64 !== payloadEui64) {
      console.warn(
        `[MQTT][S-NODE][SECURITY] rejected heartbeat: topic/payload eui64 mismatch ` +
        `topic_eui64=${topicEui64} payload_eui64=${payloadEui64} otbr_id=${topicOtbrId}`
      );

      io.emit('unknown_snode_heartbeat', {
        reason: 'topic_payload_eui64_mismatch',
        otbr_id: topicOtbrId,
        topic_eui64: topicEui64,
        payload_eui64: payloadEui64,
        topic,
        payload: msgStr,
        received_at: new Date().toISOString(),
      });

      return;
    }

    const device = await findDeviceByEui64(eui64);

    if (!device) {
      console.warn(
        `[MQTT][S-NODE][UNKNOWN] rejected heartbeat: device not registered ` +
        `eui64=${eui64} incoming_otbr_id=${topicOtbrId}`
      );

      io.emit('unknown_snode_heartbeat', {
        reason: 'device_not_registered',
        otbr_id: topicOtbrId,
        eui64,
        topic,
        payload: msgStr,
        heartbeat,
        received_at: new Date().toISOString(),
      });

      return;
    }

    const deviceNodeClass =
      normalizeNodeClassName(device.node_class) ||
      normalizeNodeClassCode(device.node_class_code) ||
      normalizeNodeClassCode(device.node_class_id);

    if (deviceNodeClass && deviceNodeClass.name !== NODE_CLASSES.NODE_FTD.name) {
      console.warn(
        `[MQTT][S-NODE] rejected heartbeat: device is not node-ftd ` +
        `eui64=${eui64} node_class=${deviceNodeClass.name} incoming_otbr_id=${topicOtbrId}`
      );

      return;
    }

    const registeredOtbrId = normalizeString(device.otbr_id);

    if (!registeredOtbrId) {
      console.warn(
        `[MQTT][S-NODE][UNBOUND] rejected heartbeat: FTD has no registered OTBR ` +
        `eui64=${eui64} incoming_otbr_id=${topicOtbrId}`
      );

      io.emit('unknown_snode_heartbeat', {
        reason: 'ftd_not_bound_to_otbr',
        incoming_otbr_id: topicOtbrId,
        eui64,
        topic,
        payload: msgStr,
        heartbeat,
        received_at: new Date().toISOString(),
      });

      return;
    }

    if (registeredOtbrId !== topicOtbrId) {
      console.warn(
        `[MQTT][S-NODE][SECURITY] rejected heartbeat: FTD registered to different OTBR ` +
        `eui64=${eui64} registered_otbr_id=${registeredOtbrId} incoming_otbr_id=${topicOtbrId}`
      );

      io.emit('unknown_snode_heartbeat', {
        reason: 'ftd_registered_to_different_otbr',
        registered_otbr_id: registeredOtbrId,
        incoming_otbr_id: topicOtbrId,
        eui64,
        topic,
        payload: msgStr,
        heartbeat,
        received_at: new Date().toISOString(),
      });

      return;
    }

    const nodeClass = NODE_CLASSES.NODE_FTD;
    const seenAt = new Date();
    const ackCode = normalizeHeartbeatAckStatus(heartbeat.ack_code || heartbeat.status, 'H1');
    const tsMs = seenAt.getTime();

    let statusCounts24h = null;

    const updatePayload = {};

    /*
    * Do NOT overwrite otbr_id here.
    * Binding was already validated above.
    */

    if (modelHasAttribute(device, 'online')) {
      updatePayload.online = true;
    }

    if (modelHasAttribute(device, 'last_seen_at')) {
      updatePayload.last_seen_at = seenAt;
    }

    if (modelHasAttribute(device, 'last_heartbeat_at')) {
      updatePayload.last_heartbeat_at = seenAt;
    }

    /*
    * Do NOT set:
    *   updatePayload.status = 'online'
    *
    * Your DB crashed because devices.status enum does not accept "online".
    * Keep "status" for lifecycle state such as commissioned/registered/etc.
    * Use "online" boolean for runtime availability.
    */

    applyNodeClassUpdateFields(device, updatePayload, nodeClass);

    if (Object.keys(updatePayload).length > 0) {
      await device.update(updatePayload);
    }

    const persistedOperationalState = await upsertLatestHeartbeatFromMqtt({
      device,
      eui64,
      heartbeat,
      ackCode,
      tsMs,
      io,
    });

    try {
      statusCounts24h = await queryStatusSummaryForAliases([
        eui64,
        device.node_id,
      ]);
    } catch (summaryError) {
      console.error(
        `[MQTT][S-NODE] status summary query failed for ${eui64}:`,
        summaryError.message
      );
    }

    if (modelHasAttribute(device, 'dataset')) {
      await device.update({
        dataset: {
          ...(device.dataset || {}),
          last_snode_heartbeat: {
            ...heartbeat,
            ack_code: ackCode,
            status: ackCode,
            ts_ms: tsMs,
            status_counts_24h: statusCounts24h,
          },
          last_snode_heartbeat_raw: msgStr,
          last_snode_heartbeat_topic: topic,
          last_snode_heartbeat_at: seenAt.toISOString(),
          registered_otbr_id: registeredOtbrId,
          incoming_otbr_id: topicOtbrId,
          parent_otbr_id: topicOtbrId,
          topic_family: topicParts.topic_family,
          node_class: nodeClass.name,
          node_class_code: nodeClass.code,
          node_class_id: nodeClass.id,
          status_counts_24h: statusCounts24h,
        },
      });
    }

    const { vrms, irms, pwr, pf, brightness } = normalizeHeartbeatMeasurements(heartbeat);
    const operationalState = persistedOperationalState || await evaluateAndPersistStreetlightHeartbeat({
      ...heartbeat,
      ack_code: ackCode,
      isOnline: true,
      vrms,
      irms,
      pwr,
      powerW: pwr,
      brightness,
      ts_ms: tsMs,
      lantern_id: device.lantern_id || null,
      eui64,
      node_id: normalizeString(device.node_id) || null,
      otbr_id: topicOtbrId,
      group_id: device.group_id || null,
    }, { io, now: seenAt });

    const normalizedFtdHeartbeat = {
      ...heartbeat,
      id: eui64,
      eui64,
      node_id: normalizeString(device.node_id) || null,
      otbr_id: topicOtbrId,
      parent_otbr_id: topicOtbrId,
      incoming_otbr_id: topicOtbrId,
      registered_otbr_id: registeredOtbrId,
      topic_family: topicParts.topic_family,
      source_topic: topic,
      node_class: nodeClass.name,
      node_class_code: nodeClass.code,
      node_class_id: nodeClass.id,
      ack_code: ackCode,
      status: ackCode,
      ts_ms: tsMs,
      timestamp: seenAt.toISOString(),
      last_seen_at: seenAt.toISOString(),
      online: true,
      status_counts_24h: statusCounts24h,
      vrms,
      irms,
      pwr,
      powerW: pwr,
      pf,
      brightness,
      lamp_state: operationalState.lamp_state,
      lantern_status: operationalState.lantern_status,
      lantern_fault: operationalState.lantern_fault,
      lantern_warning: operationalState.lantern_warning,
      isFaultyLantern: operationalState.isFaultyLantern,
      is_lamp_on: operationalState.is_lamp_on,
      expected_lamp_on: operationalState.expected_lamp_on,
      mains_available: operationalState.mains_available,
      measurement_valid_for_fault: operationalState.measurement_valid_for_fault,
      is_daylight_burner: operationalState.is_daylight_burner,
      lantern_fault_reason: operationalState.lantern_fault_reason,
      lantern_fault_code: operationalState.lantern_fault_code,
      lantern_fault_label: operationalState.lantern_fault_label,
      lantern_fault_status: operationalState.lantern_fault_status,
      lantern_expected_pwm: operationalState.lantern_expected_pwm,
      lantern_expected_state: operationalState.lantern_expected_state,
      lantern_actual_state: operationalState.lantern_actual_state,
      availability_status: operationalState.availability_status,
      mains_status: operationalState.mains_status,
      power_loss_status: operationalState.power_loss_status,
      power_loss_reason: operationalState.power_loss_reason,
      blackout_status: operationalState.blackout_status,
      blackout_group_id: operationalState.blackout_group_id,
      blackout_incident_id: operationalState.blackout_incident_id,
      marker_target: 'node-ftd',
      update_scope: 'device',
    };

    /*
     * Realtime UI contract:
     * - Generic `heartbeat` updates the Node-FTD marker/lantern cache.
     * - `snode_heartbeat_update` is a detailed event, but intentionally does
     *   NOT expose top-level `otbr_id`. Older frontend code used top-level
     *   otbr_id as a marker key and accidentally patched the parent Node-OTBR
     *   marker with FTD heartbeat values. Use parent_otbr_id instead.
     */
    io.emit('heartbeat', normalizedFtdHeartbeat);

    io.emit('snode_heartbeat_update', {
      parent_otbr_id: topicOtbrId,
      incoming_otbr_id: topicOtbrId,
      registered_otbr_id: registeredOtbrId,
      target_eui64: eui64,
      marker_eui64: eui64,
      eui64,
      topic_family: topicParts.topic_family,
      source_topic: topic,
      node_class: nodeClass.name,
      node_class_code: nodeClass.code,
      node_class_id: nodeClass.id,
      online: true,
      last_seen_at: seenAt.toISOString(),
      ack_code: ackCode,
      status: ackCode,
      status_counts_24h: statusCounts24h,
      heartbeat: normalizedFtdHeartbeat,
      marker_target: 'node-ftd',
      update_scope: 'device',
    });

    console.log(
      `[MQTT][S-NODE] heartbeat accepted node_class=${nodeClass.name} parent_otbr_id=${topicOtbrId} eui64=${eui64} ` +
      `ack=${ackCode} topic_family=${topicParts.topic_family} reason=registered_ftd_bound_to_otbr`
    );
  }

// async function handleDeviceHeartbeat(topic, msgStr, io) {
//   const topicParts = extractSnodeHeartbeatTopicParts(topic);
//   const heartbeat = parsePipeHeartbeat(msgStr);
//   const topicOtbrId = topicParts.otbr_id;
//   const eui64 = topicParts.eui64 || heartbeat.eui64;

//   if (!eui64) {
//     console.warn('[MQTT Handler] S-NODE heartbeat missing EUI64');
//     return;
//   }

//   const device = await Device.findOne({
//     where: { eui64 },
//   });

//   const nodeClass = NODE_CLASSES.NODE_FTD;

//   if (!device) {
//     console.warn(`[MQTT Handler] Device ${eui64} not found in DB`);
//     return;
//   }

//   const updatePayload = {};

//   if (modelHasAttribute(device, 'otbr_id')) {
//     updatePayload.otbr_id = topicOtbrId;
//   }

//   if (modelHasAttribute(device, 'online')) {
//     updatePayload.online = true;
//   }

//   if (modelHasAttribute(device, 'last_seen_at')) {
//     updatePayload.last_seen_at = new Date();
//   }

//   if (modelHasAttribute(device, 'last_heartbeat_at')) {
//     updatePayload.last_heartbeat_at = new Date();
//   }

//   if (modelHasAttribute(device, 'status')) {
//     updatePayload.status = 'online';
//   }

//   applyNodeClassUpdateFields(device, updatePayload, nodeClass);

//   if (modelHasAttribute(device, 'dataset')) {
//     updatePayload.dataset = {
//       ...(device.dataset || {}),
//       last_snode_heartbeat: heartbeat,
//       last_snode_heartbeat_raw: msgStr,
//       last_snode_heartbeat_topic: topic,
//       last_snode_heartbeat_at: new Date().toISOString(),
//       node_class: nodeClass.name,
//       node_class_code: nodeClass.code,
//       node_class_id: nodeClass.id,
//     };
//   }

//   if (Object.keys(updatePayload).length > 0) {
//     await device.update(updatePayload);
//   }

//   io.emit('snode_heartbeat_update', {
//     otbr_id: topicOtbrId,
//     eui64,
//     heartbeat,
//   });

//   console.log(`[MQTT][S-NODE] heartbeat accepted otbr_id=${topicOtbrId} eui64=${eui64}`);
// }

/* =========================================================
   Main MQTT Setup
   ========================================================= */

export function setupMQTT(io) {
  if (mqttInitialized) {
    console.log('[MQTT Handler] Already initialized');
    return;
  }

  mqttInitialized = true;

  console.log('[MQTT Handler] Setting up MQTT...');

  /*
   * Old subscriptions - DO NOT REMOVE.
   */
  mqtt.subscribe('mainserver/ftd_response/+');
  mqtt.subscribe('mainserver/ftd_delete_response/+');
  mqtt.subscribe('streetlight/+/heartbeat');
  mqtt.subscribe('mainserver/commission_status/#');

  /*
   * New OTBR subscriptions.
   */
  mqtt.subscribe('mainserver/otbr_status/+');
  mqtt.subscribe('mainserver/otbr_heartbeat/+');

  // Class-separated heartbeat topics. These are the preferred topics.
  mqtt.subscribe('mainserver/node_otbr/+/heartbeat/+');
  mqtt.subscribe('mainserver/node_ftd/+/snode/heartbeat/+');

  // Legacy compatibility topic only. New firmware should not publish here.
  mqtt.subscribe('mainserver/otbr/+/snode/heartbeat/+');

  mqtt.subscribe('mainserver/otbr/+/snode/location_register/+');
  mqtt.subscribe('mainserver/otbr/+/snode/tilt_alarm/+');
  mqtt.subscribe('mainserver/node_ftd/+/snode/tilt_alarm/+');
  mqtt.subscribe('mainserver/tilt_alarm/+/+');
  mqtt.subscribe('mainserver/otbr/+/snode/kwh_report/+');
  mqtt.subscribe('mainserver/node_ftd/+/snode/kwh_report/+');
  mqtt.subscribe('mainserver/node_otbr/+/kwh_report/+');
  mqtt.subscribe('mainserver/node_otbr/+/ftd_join_request');

  mqtt.removeAllListeners('message');

  mqtt.on('message', async (topic, message) => {
    const msgStr = message.toString();
    logIncomingMqttMessage(topic, msgStr);

    try {
    /*
     * New OTBR gateway status handler.
     * This fixes Pending -> Online.
     */
    if (topic.startsWith('mainserver/otbr_status/')) {
      try {
        const data = JSON.parse(msgStr);

        /*
         * Node-OTBR delete/decommission ACK.
         *
         * Node-OTBR returns delete results through the generic OTBR status
         * topic, while R5/Raspberry Pi OTBR continues using the legacy
         * mainserver/ftd_delete_response/{eui64} topic.
         *
         * Keep this branch event-specific so normal OTBR status and the
         * existing R5 arrangement are not disturbed.
         */
        if (data?.event === 'delete_ftd_result') {
          resolvePendingDeleteAckFromPayload(data, topic, io);
          return;
        }

        if (await handleOtaStatusMessage(topic, data, io)) {
          return;
        }
        if (data?.event === 'ota_update_status') {
          return;
        }
      } catch (err) {
        console.error('[MQTT][OTBR_STATUS] Failed to parse/handle OTBR status:', err.message);
      }

      await handleOtbrGatewayStatus(topic, msgStr, io);
      return;
    }

    /*
     * Optional OTBR heartbeat handler.
     */
    if (topic.startsWith('mainserver/otbr_heartbeat/')) {
      await handleOtbrHeartbeat(topic, msgStr, io);
      return;
    }

    /*
     * Preferred Node-OTBR self compact heartbeat.
     * This updates only the OTBR table/popup dataset.
     */
    if (topic.startsWith('mainserver/node_otbr/') && topic.includes('/heartbeat/')) {
      await handleOtbrSelfHeartbeat({ topic, msgStr, io });
      return;
    }

    /*
     * Preferred Node-FTD heartbeat relayed by a parent Node-OTBR.
     * This updates only the Device/FTD table/popup dataset after binding validation.
     */
    if (topic.startsWith('mainserver/node_ftd/') && topic.includes('/snode/heartbeat/')) {
      await handleDeviceHeartbeat(topic, msgStr, io);
      return;
    }


    /*
     * Node-OTBR relayed FTD join request.
     * Server validates FTD ownership, generates/reuses PSKd, then publishes:
     *   otbr/{otbr_id}/ftd_join_response
     */
    if (topic.startsWith('mainserver/node_otbr/') && topic.endsWith('/ftd_join_request')) {
      await handleNodeOtbrFtdJoinRequest(topic, msgStr, io);
      return;
    }

    /*
     * Node-OTBR own cumulative kWh report.
     */
    if (topic.startsWith('mainserver/node_otbr/') && topic.includes('/kwh_report/')) {
      await handleNodeOtbrKwhReport(topic, msgStr, io);
      return;
    }

    /*
     * Node-OTBR relayed Node-FTD cumulative kWh report.
     */
    if (
      (topic.startsWith('mainserver/otbr/') || topic.startsWith('mainserver/node_ftd/')) &&
      topic.includes('/snode/kwh_report/')
    ) {
      await handleSnodeKwhReport(topic, msgStr, io);
      return;
    }

    /*
     * Node-OTBR relayed Node-FTD tilt alarm.
     * This is separate from heartbeat so notification/event/alert UI can consume it cleanly.
     */
    if (
      topic.startsWith('mainserver/tilt_alarm/') ||
      (
        (topic.startsWith('mainserver/otbr/') || topic.startsWith('mainserver/node_ftd/')) &&
        topic.includes('/snode/tilt_alarm/')
      )
    ) {
      await handleSnodeTiltAlarm(topic, msgStr, io);
      return;
    }

    /*
     * S-NODE / Node-OTBR / Node-LTE location registration.
     * Must be before heartbeat routing because it shares the mainserver/otbr prefix.
     */
    if (topic.startsWith('mainserver/otbr/') && topic.includes('/snode/location_register/')) {
      await handleSnodeLocationRegister(topic, msgStr, io);
      return;
    }

    /*
     * Legacy S-NODE heartbeat compatibility route.
     * Preferred firmware no longer uses this ambiguous topic.
     * Resolver is kept only to support older deployed devices safely.
     */
    if (topic.startsWith('mainserver/otbr/') && topic.includes('/snode/heartbeat/')) {
      const handledAsOtbr = await handleOtbrSelfHeartbeat({ topic, msgStr, io });

      if (!handledAsOtbr) {
        await handleDeviceHeartbeat(topic, msgStr, io);
      }

      return;
    }

    /*
     * Old FTD registration response handler - DO NOT REMOVE.
     */
    if (topic.startsWith('mainserver/ftd_response/')) {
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

      return;
    }

    /*
     * Old FTD delete response handler - DO NOT REMOVE.
     *
     * R5/Raspberry Pi OTBR keeps using:
     *   mainserver/ftd_delete_response/{eui64}
     *
     * This helper only normalizes ACK handling and does not change
     * the R5 topic or payload arrangement.
     */
    if (topic.startsWith('mainserver/ftd_delete_response/')) {
      try {
        const data = JSON.parse(msgStr);
        resolvePendingDeleteAckFromPayload(data, topic, io);
      } catch (err) {
        console.error('[MQTT Handler] Failed to parse MQTT (ftd_delete_response):', err.message);
      }

      return;
    }

    /*
     * Old streetlight heartbeat placeholder - DO NOT REMOVE.
     */
    if (topic.startsWith('streetlight/') && topic.endsWith('/heartbeat')) {
      return;
    }

    /*
     * Old commission status handler - DO NOT REMOVE.
     */
    if (topic.startsWith('mainserver/commission_status/')) {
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

        const messageText =
          payload.message ||
          (payload.details && payload.details.raw_cli) ||
          null;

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
                'eui64=', eui64,
                'node_id=', node_id
              );
            } else {
              if (device.status !== 'commissioned') {
                await device.update({ status: 'commissioned' });

                console.log(
                  `[MQTT Handler] Device ${device.eui64} marked as COMMISSIONED (node_id=${device.node_id})`
                );
              } else {
                console.log(
                  `[MQTT Handler] Device ${device.eui64} already commissioned — no change`
                );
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
          console.log(
            `[MQTT] Commission log saved: ${otbr_id} / ${target_id} / ${status} / ${step}`
          );
        } else {
          console.log(
            `[MQTT] Commission log skipped (already commissioned): ${otbr_id} / ${target_id} / ${status} / ${step}`
          );
        }
      } catch (err) {
        console.error('[MQTT Handler] Failed to handle commission_status:', err.message);
      }

      return;
    }
    } catch (err) {
      console.error('[MQTT Handler] Unhandled message error:', {
        topic,
        error: err.message,
        payload: msgStr.slice(0, 500),
      });
    }
  });
}

/* =========================================================
   Old Publish Helpers - DO NOT REMOVE
   ========================================================= */

export function publish(topic, message, options = { qos: 1 }) {
  if (isMqttPublishDisabled()) {
    console.log('[DEV] MQTT publish skipped by DEV_DISABLE_MQTT_PUBLISH=true');
    return Promise.resolve(false);
  }

  return new Promise((resolve, reject) => {
    mqtt.publish(topic, message, options, (err) => {
      if (err) {
        console.error(`[MQTT] Failed to publish to ${topic}:`, err);
        reject(err);
      } else {
        console.log(`[MQTT] Published to ${topic}: ${message}`);
        resolve();
      }
    });
  });
}

export async function publishFTDRegistration({ eui64, node_id, group_id, otbr_id }) {
  const otbr = await Otbr.findOne({
    where: { otbr_id },
  });

  if (!otbr) {
    throw new Error(`OTBR ${otbr_id} not found`);
  }

  const topic = `otbr/${otbr_id}/register_ftd`;
  const payload = JSON.stringify({
    eui64,
    node_id,
    group_id,
  });

  console.log(`[MQTT] Publishing FTD registration to ${topic}: ${payload}`);
  return publish(topic, payload);
}

export async function requestFTDDeletion({
  eui64,
  node_id,
  otbr_id,
  timeoutMs = 6000,
  forceDeleteDbOnly = false,
}) {
  const otbr = await Otbr.findOne({
    where: { otbr_id },
  });

  if (!otbr) {
    throw new Error(`OTBR ${otbr_id} not found`);
  }

  const euiUp = String(eui64 || '')
    .replace(/[^a-fA-F0-9]/g, '')
    .toUpperCase();

  const euiLower = euiUp.toLowerCase();

  if (!euiUp || euiUp.length !== 16) {
    throw new Error(`Invalid EUI64: ${eui64}`);
  }

  const otbrType = String(otbr.otbr_type || '')
    .trim()
    .toUpperCase()
    .replace(/-/g, '_');

  const isNodeOtbr = otbrType === 'NODE_OTBR';

  const topic = `otbr/${otbr_id}/delete_ftd`;

  /*
   * R5_OTBR / Raspberry Pi OTBR:
   * Keep old payload format to avoid breaking current implementation.
   *
   * NODE_OTBR:
   * Send compact action-based payload.
   * Node-OTBR must relay leave/reset command to Node-FTD.
   */
  const requestId = `del-${otbr_id}-${Date.now()}-${euiLower}`;

  const payloadObj = isNodeOtbr
    ? {
        action: 'ftd_leave_network',
        otbr_id,
        eui64: euiLower,
        node_id: euiLower,
        request_id: requestId,
      }
    : {
        eui64: euiUp,
        node_id,
      };

  const payload = JSON.stringify(payloadObj);

  console.log('[MQTT] Publishing FTD delete request', {
    topic,
    otbr_id,
    otbr_type: otbrType || 'R5_OTBR',
    eui64: isNodeOtbr ? euiLower : euiUp,
    payload_len: payload.length,
    request_id: requestId,
  });

  if (forceDeleteDbOnly) {
    return {
      ok: true,
      reason: 'force_delete_db_only',
      topic,
      otbr_type: otbrType || 'R5_OTBR',
      request_id: requestId,
    };
  }

  await publish(topic, payload, { qos: 1 });

  /*
   * Existing R5 delete ack uses uppercase key.
   * Keep the pending key uppercase for compatibility:
   *   `${otbr_id}:${EUI64_UPPER}`
   *
   * If Node-OTBR returns lowercase eui64, the ack handler should uppercase it.
   */
  const key = `${otbr_id}:${euiUp}`;

  return new Promise((resolve) => {
    const prev = pendingDeleteAcks.get(key);

    if (prev) {
      clearTimeout(prev.timer);
      pendingDeleteAcks.delete(key);
    }

    const timer = setTimeout(() => {
      pendingDeleteAcks.delete(key);

      resolve({
        ok: false,
        reason: 'timeout',
        topic,
        otbr_type: otbrType || 'R5_OTBR',
        request_id: requestId,
      });
    }, timeoutMs);

    pendingDeleteAcks.set(key, {
      resolve,
      timer,
    });
  });
}

// export async function requestFTDDeletion({ eui64, node_id, otbr_id, timeoutMs = 6000 }) {
//   const otbr = await Otbr.findOne({
//     where: { otbr_id },
//   });

//   if (!otbr) {
//     throw new Error(`OTBR ${otbr_id} not found`);
//   }

//   const euiUp = eui64.toUpperCase();
//   const topic = `otbr/${otbr_id}/delete_ftd`;
//   const payload = JSON.stringify({
//     eui64: euiUp,
//     node_id,
//   });

//   await publish(topic, payload);

//   const key = `${otbr_id}:${euiUp}`;

//   return new Promise((resolve) => {
//     const prev = pendingDeleteAcks.get(key);

//     if (prev) {
//       clearTimeout(prev.timer);
//       pendingDeleteAcks.delete(key);
//     }

//     const timer = setTimeout(() => {
//       pendingDeleteAcks.delete(key);
//       resolve({
//         ok: false,
//         reason: 'timeout',
//       });
//     }, timeoutMs);

//     pendingDeleteAcks.set(key, {
//       resolve,
//       timer,
//     });
//   });
// }


export async function publishFtdHeartbeatPoll({
  otbrId,
  targetEui64,
  targetNodeId = null,
  targetIpv6 = null,
  requestId = null,
  reason = 'manual_poll',
}) {
  const normalizedOtbrId = normalizeString(otbrId);
  const normalizedEui64 = normalizeEui64(targetEui64);

  if (!normalizedOtbrId) {
    throw new Error('otbr_id is required');
  }

  if (!normalizedEui64 || !isValidEui64(normalizedEui64)) {
    throw new Error('valid target_eui64 is required');
  }

  const pollRequestId = normalizeString(requestId) ||
    `poll-${normalizedOtbrId}-${normalizedEui64}-${Date.now()}`;

  const payload = {
    event: 'poll_ftd_heartbeat',
    cmd: 'poll',
    command: 'poll_heartbeat',
    request_id: pollRequestId,
    otbr_id: normalizedOtbrId,
    target_type: 'eui64',
    target_value: normalizedEui64,
    target_eui64: normalizedEui64,
    node_id: normalizeString(targetNodeId),
    target_ipv6: normalizeString(targetIpv6),
    node_class: NODE_CLASSES.NODE_FTD.name,
    node_class_code: NODE_CLASSES.NODE_FTD.code,
    node_class_id: NODE_CLASSES.NODE_FTD.id,
    requested_ack: 'H1',
    reason: normalizeString(reason) || 'manual_poll',
    requested_at: new Date().toISOString(),
  };

  const topic = `otbr/${normalizedOtbrId}/poll_ftd`;
  const message = JSON.stringify(payload);

  await publish(topic, message, { qos: 1 });

  return {
    topic,
    payload,
  };
}


export async function publishOtbrHeartbeatPoll({
  otbrId,
  requestId = null,
  reason = 'manual_poll',
}) {
  const normalizedOtbrId = normalizeString(otbrId);

  if (!normalizedOtbrId) {
    throw new Error('otbr_id is required');
  }

  const pollRequestId = normalizeString(requestId) ||
    `poll-otbr-${normalizedOtbrId}-${Date.now()}`;

  const payload = {
    event: 'poll_otbr_heartbeat',
    cmd: 'poll_heartbeat',
    command: 'poll_heartbeat',
    request_id: pollRequestId,
    otbr_id: normalizedOtbrId,
    target: 'node_otbr_self',
    node_class: NODE_CLASSES.NODE_OTBR.name,
    node_class_code: NODE_CLASSES.NODE_OTBR.code,
    node_class_id: NODE_CLASSES.NODE_OTBR.id,
    requested_ack: 'H1',
    reason: normalizeString(reason) || 'manual_poll',
    requested_at: new Date().toISOString(),
  };

  const topic = `otbr/${normalizedOtbrId}/poll_heartbeat`;
  const message = JSON.stringify(payload);

  await publish(topic, message, { qos: 1 });

  return {
    topic,
    payload,
  };
}


export async function publishFtdHeartbeatPollAll({
  otbrId,
  requestId = null,
  reason = 'scheduled_15min_poll',
  intervalMs = 1000,
  timeoutMs = 3000,
}) {
  const normalizedOtbrId = normalizeString(otbrId);

  if (!normalizedOtbrId) {
    throw new Error('otbr_id is required');
  }

  const safeIntervalMs = Number.isFinite(Number(intervalMs))
    ? Math.max(250, Math.min(10000, Number(intervalMs)))
    : 1000;

  const safeTimeoutMs = Number.isFinite(Number(timeoutMs))
    ? Math.max(1000, Math.min(15000, Number(timeoutMs)))
    : 3000;

  const pollRequestId = normalizeString(requestId) ||
    `pollall-${normalizedOtbrId}-${Date.now()}`;

  const payload = {
    event: 'poll_ftd_all',
    cmd: 'poll_all',
    command: 'poll_all_heartbeats',
    request_id: pollRequestId,
    otbr_id: normalizedOtbrId,
    target: 'all_commissioned_ftds',
    node_class: NODE_CLASSES.NODE_OTBR.name,
    node_class_code: NODE_CLASSES.NODE_OTBR.code,
    node_class_id: NODE_CLASSES.NODE_OTBR.id,
    requested_ack: 'H1',
    reason: normalizeString(reason) || 'scheduled_15min_poll',
    interval_ms: safeIntervalMs,
    timeout_ms: safeTimeoutMs,
    requested_at: new Date().toISOString(),
  };

  const topic = `otbr/${normalizedOtbrId}/poll_ftd_all`;
  const message = JSON.stringify(payload);

  await publish(topic, message, { qos: 1 });

  return {
    topic,
    payload,
  };
}

export function publishToOtbr(otbrId, subtopic, payloadObj = {}) {
  if (!otbrId) {
    console.warn('[MQTT] publishToOtbr called without otbrId');
    return Promise.resolve(false);
  }

  const topic = `otbr/${otbrId}/${subtopic}`;
  const msg = JSON.stringify(payloadObj);

  console.log('[MQTT] Publishing to', topic, msg);

  return publish(topic, msg, { qos: 0 });
}

export function publishSetActiveProfile(otbrId, targetType, targetValue, activeProfile) {
  const payload = {
    target_type: targetType,
    target_value: targetValue,
    active_profile: Number(activeProfile),
  };
  if (targetType === 'eui64') payload.eui64 = targetValue;

  return publishToOtbr(otbrId, 'set_active_profile', payload);
}

export async function publishTimeProfile(otbrId, payload) {
  if (!FTD_TIME_PROFILE_PUSH_ENABLED) {
    const error = new Error(FTD_TIME_PROFILE_BLOCK_REASON);
    error.code = 'FTD_TIME_PROFILE_PUSH_DISABLED';
    console.warn('TIME_PROFILE_JOB|event=blocked reason=ftd_time_profile_push_disabled target_type=time_profile target_value=-');
    throw error;
  }

  const topic = `otbr/${otbrId}/set_time_profile`;
  // OTBR receives a routeable envelope whose firmware portion is flat.
  const cleanPayload = buildCleanTimeProfilePayload(otbrId, payload);
  const msg = JSON.stringify(cleanPayload);
  const target = cleanPayload.target_value || cleanPayload.eui64 || '-';

  console.log(`TIME_PROFILE_SERVER|event=build_payload target=${target} index=${cleanPayload.index}`);
  console.log(`TIME_PROFILE_SERVER|event=publish otbr_id=${otbrId} topic=${topic} payload=${msg}`);
  return publish(topic, msg);
}

export {
  buildCleanTimeProfilePayload,
  normalizeTimeProfileForFirmware,
};

export async function publishOtbrCommission(otbr_id, devices) {
  if (!otbr_id || !Array.isArray(devices) || devices.length === 0) {
    console.warn('[MQTT] publishOtbrCommission called with invalid args', {
      otbr_id,
      devices,
    });

    return [];
  }

  const topic = `otbr/${otbr_id}/commission`;

  const action = String(
    process.env.NODE_OTBR_COMMISSION_ACTION || 'commissioner_start_joiner_add'
  ).trim();

  const pskd = String(
    process.env.NODE_OTBR_COMMISSION_PSKD || 'S5N0DE800'
  ).trim();

  const timeout = Number(
    process.env.NODE_OTBR_COMMISSION_TIMEOUT_S || 300
  );

  const results = [];

  for (const device of devices) {
    const eui64 = String(device.eui64 || device.node_id || '')
      .replace(/[^a-fA-F0-9]/g, '')
      .toLowerCase();

    if (!eui64) {
      console.warn('[MQTT] Skipped commission device with missing eui64:', device);
      continue;
    }

    const requestId =
      device.request_id ||
      device.requestId ||
      `comm-${otbr_id}-${Date.now()}-${eui64}`;

    /**
     * Keep payload small for Node-OTBR / EG912 MQTT receive buffer.
     *
     * Node-OTBR must execute:
     *   ot commissioner state
     *   ot commissioner start      // if not active
     *   ot commissioner joiner add <eui64> <pskd> <timeout>
     */
    const payloadObj = {
      action,
      otbr_id,
      eui64,
      pskd,
      timeout,
      request_id: requestId,
    };

    const msg = JSON.stringify(payloadObj);

    console.log('[MQTT] Publishing Node-OTBR commission command', {
      topic,
      payload_len: msg.length,
      action,
      otbr_id,
      eui64,
      timeout,
      request_id: requestId,
      pskd_hint: pskd.length >= 2 ? `${pskd[0]}***${pskd[pskd.length - 1]}` : '***',
    });

    await publish(topic, msg, { qos: 1 });

    results.push({
      topic,
      eui64,
      action,
      timeout,
      request_id: requestId,
      payload_len: msg.length,
      status: 'published',
    });
  }

  return results;
}

// export function publishOtbrCommission(otbr_id, devices) {
//   if (!otbr_id || !Array.isArray(devices) || devices.length === 0) {
//     console.warn('[MQTT] publishOtbrCommission called with invalid args', {
//       otbr_id,
//       devices,
//     });

//     return;
//   }

//   const topic = `otbr/${otbr_id}/commission`;
//   const payloadObj = {
//     otbr_id,
//     devices,
//   };

//   const msg = JSON.stringify(payloadObj);

//   console.log('[MQTT] Publishing commission command to', topic, msg);
//   return publish(topic, msg, { qos: 1 });
// }

/* =========================================================
   Optional compatibility aliases
   ========================================================= */

export const startMqttHandler = setupMQTT;
export const startMqtt = setupMQTT;
export const initMqtt = setupMQTT;
export const initMqttHandler = setupMQTT;
export const connectMqtt = setupMQTT;

export default {
  setupMQTT,
  startMqttHandler,
  startMqtt,
  initMqtt,
  initMqttHandler,
  connectMqtt,

  publish,
  publishFTDRegistration,
  requestFTDDeletion,
  publishToOtbr,
  publishSetActiveProfile,
  publishTimeProfile,
  publishOtbrCommission,
  publishFtdHeartbeatPoll,
  publishFtdHeartbeatPollAll,
  publishOtbrHeartbeatPoll,
};
