// s5-api/src/services/mqtt/heartbeatPayload.js
// Reading heartbeat payloads (the pipe format), logging what they say, and
// saving the latest heartbeat.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import { normalizeEui64, normalizeString, toFiniteNumber } from './common.js';

export function normalizeHeartbeatAckStatus(raw, fallback = 'H1') {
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
    '0X20': 'H1',
    20: 'H1',
    '0X21': 'H2',
    21: 'H2',
    '0X40': 'H3',
    40: 'H3',
    '0X41': 'H4',
    41: 'H4',

    '0X30': 'E1',
    30: 'E1',
    48: 'E1',
    '0X31': 'E2',
    31: 'E2',
    49: 'E2',
    '0X32': 'E3',
    32: 'E3',
    '0X33': 'E4',
    33: 'E4',

    '0X50': 'NO1',
    50: 'NO1',
    80: 'NO1',
    '0X51': 'NO2',
    51: 'NO2',
    81: 'NO2',
    '0X52': 'NO3',
    52: 'NO3',
    82: 'NO3',
  };

  return map[text] || fallback;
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

function heartbeatTranslationLogMode() {
  const mode = String(process.env.HEARTBEAT_TRANSLATION_LOG || 'compact')
    .trim()
    .toLowerCase();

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
  const entries = Object.entries(metadata || {}).filter(
    ([, value]) => value !== null && value !== undefined && value !== '',
  );

  if (entries.length === 0) return null;

  const aliases = {
    fw_version: 'fw',
    fw_slot: 'slot',
    fw_state: 'state',
    fw_sha256: 'sha',
  };

  return entries
    .map(
      ([key, value]) =>
        `${aliases[key] || key}=${shortenHeartbeatText(value, key === 'fw_sha256' ? 12 : 28)}`,
    )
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

export function logHeartbeatTranslation(context, topic, rawPayload, heartbeat = {}) {
  const mode = heartbeatTranslationLogMode();

  if (mode === 'off') {
    return;
  }

  const rawFields = String(rawPayload || '')
    .trim()
    .split('|')
    .map((part) => part.trim());
  const nodeId = heartbeat.node_id || heartbeat.eui64 || rawFields[1] || '-';
  const parseStatus =
    heartbeat.parse_ok === true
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
        rawFields
          .map((field, index) => `${String(index).padStart(2, '0')}=${field || '-'}`)
          .join(' '),
    );
  }
}

export function parsePipeHeartbeat(payloadText) {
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

    lantern: lampCtrl === 1 ? 'On' : lampCtrl === 2 ? 'Dim' : 'Off',
  };
}

export function normalizeHeartbeatMeasurements(heartbeat = {}) {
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
    vrms: vrmsCanonical !== null ? vrmsCanonical : vrmsRaw !== null ? vrmsRaw / 100 : null,
    irms: irmsCanonical !== null ? irmsCanonical : irmsRaw !== null ? irmsRaw / 1000 : null,
    pwr: pwrCanonical !== null ? pwrCanonical : pwrRaw !== null ? pwrRaw / 100 : null,
    pf: pfCanonical !== null ? pfCanonical : pfRaw !== null ? pfRaw / 1000 : null,
    brightness,
  };
}
