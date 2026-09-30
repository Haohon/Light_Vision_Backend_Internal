// File: s5-web/assets/js/components/map-heartbeat.js
// Shared heartbeat/location loader for Network View and Lantern View.
// Important: when window.currentParliamentNodes is a non-empty Set, only those node IDs are rendered.

import {
  API_BASE,
  getMap,
  normalizeTimestamp,
  formatTimeAgo,
  formatExactLocal,
  OFFLINE_THRESHOLD_MS,
  nodesById,
  nodesGeoJSON,
  otbrGeoJSON,
  findmeGeoJSON,
  lastSeenMap,
  HEARTBEAT_STORAGE_KEY,
  refreshLegendCounts,
  normalizeId,
  resolveCanonicalId,
  learnIdMapping,
} from './map-core.js';

import {
  buildNodeFeature,
  buildOtbrFeature,
  refreshNetworkHeatmapSource,
} from './map-layers.js';
import {
  enrichNodeFeaturesWithInventory,
  refreshPoleVizSource,
} from './map-pole-viz.js';

import { socket } from '../../socket.js';

function toNumberOrNull(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function scaledNumberOrNull(value, scale) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n / scale;
}

function firstNumberOrNull(...values) {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function normalizeNodeOtbrElectricalMetrics(hb = {}) {
  /*
   * NODE_OTBR self-heartbeat payload currently publishes:
   *   raw[9]  = VRMS x100
   *   raw[10] = IRMS x1000   // legacy key may still be named irms_x100
   *   raw[11] = Power x100   // legacy key may still be named pwr_x10
   *   raw[12] = PF x1000     // legacy key may still be named pf_x100
   *
   * Example:
   *   ...|22191|189|1778|424|20
   *   => 221.91 V, 0.189 A, 17.78 W, 0.424 PF, 20%
   */
  const vrms = scaledNumberOrNull(hb.vrms_x100, 100) ??
    scaledNumberOrNull(hb.voltage_x100, 100) ??
    firstNumberOrNull(hb.vrms, hb.voltage, hb.voltage_v);

  const irms = scaledNumberOrNull(hb.irms_x1000, 1000) ??
    scaledNumberOrNull(hb.irms_raw, 1000) ??
    scaledNumberOrNull(hb.irms_x100, 1000) ??
    firstNumberOrNull(hb.irms, hb.current, hb.current_a);

  const pwr = scaledNumberOrNull(hb.pwr_x100, 100) ??
    scaledNumberOrNull(hb.power_x100, 100) ??
    scaledNumberOrNull(hb.pwr_raw, 100) ??
    scaledNumberOrNull(hb.pwr_x10, 100) ??
    firstNumberOrNull(hb.pwr, hb.powerW, hb.power_w);

  const pf = scaledNumberOrNull(hb.pf_x1000, 1000) ??
    scaledNumberOrNull(hb.power_factor_x1000, 1000) ??
    scaledNumberOrNull(hb.pf_raw, 1000) ??
    scaledNumberOrNull(hb.pf_x100, 1000) ??
    firstNumberOrNull(hb.pf, hb.power_factor);

  return {
    vrms,
    irms,
    pwr,
    powerW: pwr,
    pf,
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
  if (value == null || value === '') return null;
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
  if (start == null || end == null || now == null || start === end) return null;
  return start < end ? now >= start && now < end : now >= start || now < end;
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
      isFaultyLantern: false,
      lantern_status: 'UNKNOWN',
    };
  }

  const status = normalizeAckStatus(values.status || values.ackCode || '', null);
  const explicitFault =
    status === 'E3' ||
    String(values.lampState || '').trim().toLowerCase() === 'fault' ||
    Number(values.lantern_fault) === 1 ||
    String(values.lantern_status || '').trim().toUpperCase() === 'FAULTY';

  const pwr = values.pwr != null ? Number(values.pwr) : Number(values.powerW);
  const irms = values.irms != null ? Number(values.irms) : null;
  const hasPowerReading = Number.isFinite(pwr);
  const isLampOn = hasPowerReading && pwr > 10;
  const expectedLampOn = values.expected_lamp_on ??
    expectedLampOnFromProfile({ t_on: values.t_on, t_off: values.t_off });
  const mainsAvailable = explicitMainsAvailable(values);
  const measurementValidForFault =
    expectedLampOn === true &&
    mainsAvailable === true &&
    Number.isFinite(pwr) &&
    Number.isFinite(irms);

  let isFaulty = explicitFault;
  let faultReason = explicitFault ? 'explicit_fault' : null;

  if (!isFaulty && expectedLampOn === true && !isLampOn) {
    if (mainsAvailable === false) {
      faultReason = 'power_unavailable';
    } else if (!measurementValidForFault) {
      faultReason = 'measurement_unknown';
    } else if (irms < 0.02) {
      isFaulty = true;
      faultReason = 'lamp_fault_no_power';
    }
  }

  return {
    lamp_state: isFaulty ? 'fault' : (hasPowerReading ? (isLampOn ? 'on' : 'off') : 'unknown'),
    is_lamp_on: isLampOn,
    expected_lamp_on: expectedLampOn,
    mains_available: mainsAvailable,
    measurement_valid_for_fault: measurementValidForFault,
    is_daylight_burner: expectedLampOn === false && isLampOn,
    lantern_fault_reason: faultReason,
    isFaultyLantern: isFaulty,
    lantern_status: isFaulty ? 'FAULTY' : 'HEALTHY',
  };
}

function safeJsonObject(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeAckStatus(raw, fallback = 'H1') {
  if (raw == null || raw === '') return fallback;

  const text = String(raw).trim().toUpperCase();
  if (!text) return fallback;

  // Semantic values already normalized by backend/cache.
  if (['H1','H2','H3','H4','E1','E2','E3','E4','NO1','NO2','NO3','OFFLINE'].includes(text)) {
    return text === 'OFFLINE' ? 'Offline' : text;
  }

  if (text === 'ONLINE') return 'H1';

  /*
   * Firmware heartbeat/event codes are normally published as two-character
   * hexadecimal strings:
   *   10..13 = H1..H4
   *   30..33 = E1..E4
   *   50..52 = NO1..NO3
   *
   * Important: do not map "50"/"51" as decimal aliases for E3/E4 because
   * they are valid NO1/NO2 hex-code strings. For true decimal encoding,
   * 80/81/82 are supported for NO1/NO2/NO3.
   */
  const map = {
    // Heartbeat classes used by current S5 firmware
    // 0x20 = H1 poll heartbeat, 0x21 = H2 periodic/push heartbeat.
    '0X20':'H1', '20':'H1',
    '0X21':'H2', '21':'H2',
    '0X40':'H3', '40':'H3',
    '0X41':'H4', '41':'H4',

    // Backward-compatible legacy aliases, kept for older cached data only.
    '0X10':'H1', '10':'H1',
    '0X11':'H2', '11':'H2',
    '0X12':'H3', '12':'H3',
    '0X13':'H4', '13':'H4',

    // Event classes
    '0X30':'E1', '30':'E1', '48':'E1',
    '0X31':'E2', '31':'E2', '49':'E2',
    '0X32':'E3', '32':'E3',
    '0X33':'E4', '33':'E4',

    // Normal operation classes
    // HEARTBEAT_EVENT_NO1_NORMAL_LAMP_ON   0x50
    // HEARTBEAT_EVENT_NO2_NORMAL_LAMP_OFF  0x51
    // HEARTBEAT_EVENT_NO3_NORMAL_LAMP_DIM  0x52
    '0X50':'NO1', '50':'NO1', '80':'NO1',
    '0X51':'NO2', '51':'NO2', '81':'NO2',
    '0X52':'NO3', '52':'NO3', '82':'NO3',
  };

  return map[text] || fallback;
}


const HEATMAP_STATUS_CODES = new Set(['H1', 'H2', 'E1', 'E2', 'E3', 'E4', 'H3', 'H4']);
const NORMAL_OPERATION_STATUS_CODES = new Set(['NO1', 'NO2', 'NO3']);

function isNormalOperationStatus(status) {
  return NORMAL_OPERATION_STATUS_CODES.has(String(status || '').trim().toUpperCase());
}

function isNodeOtbrLike(row = {}) {
  const type = String(row.otbr_type || row.node_class || row.mode || row.gateway_class || '')
    .trim()
    .toUpperCase()
    .replace(/-/g, '_');

  return (
    type === 'NODE_OTBR' ||
    type === 'NODE_OTBR_GATEWAY' ||
    type === 'NODE_OTBR_MQTT' ||
    type === 'OTBR_GATEWAY' ||
    type === 'GATEWAY' ||
    row.is_node_otbr === true
  );
}

function normalizeHeatmapStatus(raw, previousHeatmapStatus = null, fallback = 'H1') {
  const status = normalizeAckStatus(raw, fallback);

  // NO1/NO2/NO3 are normal lamp operation events. They remain visible in
  // popup/marker/legend, but must not recolor the network heatmap.
  // Preserve the previous heatmap class when available; otherwise use H1.
  if (isNormalOperationStatus(status)) {
    const previous = normalizeAckStatus(previousHeatmapStatus, fallback);
    return HEATMAP_STATUS_CODES.has(previous) ? previous : fallback;
  }

  if (status === 'Offline') return 'Offline';
  return HEATMAP_STATUS_CODES.has(status) ? status : fallback;
}



function isNetworkNoSelectionSentinel(value) {
  return String(value || '').startsWith('__NETWORK_NO_PARLIMEN_SELECTED__');
}

function cleanAllowedSet(rawSet) {
  if (!(rawSet instanceof Set) || rawSet.size === 0) return null;

  const cleaned = new Set(
    Array.from(rawSet)
      .map((value) => String(value || '').trim())
      .filter((value) => value && !isNetworkNoSelectionSentinel(value))
  );

  return cleaned.size > 0 ? cleaned : null;
}

function getAllowedParliamentSet() {
  return cleanAllowedSet(window.currentParliamentNodes);
}

function getAllowedOtbrSet() {
  return cleanAllowedSet(window.currentParliamentOtbrIds);
}

function normalizeCompareId(value) {
  return String(value ?? '').trim().replace(/^0x/i, '').toUpperCase();
}

function isAllowedOtbrByCurrentParliament(otbr = {}) {
  const allowedOtbrs = getAllowedOtbrSet();

  if (allowedOtbrs) {
    const candidates = [otbr.otbr_id, otbr.id]
      .map(normalizeCompareId)
      .filter(Boolean);

    const allowed = Array.from(allowedOtbrs)
      .map(normalizeCompareId)
      .filter(Boolean);

    return candidates.some((id) => allowed.includes(id));
  }

  // Lantern View normally sets currentParliamentName but not currentParliamentOtbrIds.
  // Keep OTBR markers scoped to the selected Parliament there too.
  const currentName = String(window.currentParliamentName || '').trim();
  if (currentName) {
    return String(otbr.parlimen || '').trim().toUpperCase() === currentName.toUpperCase();
  }

  return true;
}

function isAllowedByCurrentParliament(...ids) {
  const allowed = getAllowedParliamentSet();
  if (!allowed) return true;

  return ids
    .map((id) => normalizeId(id))
    .filter(Boolean)
    .some((id) => allowed.has(id));
}

function setSourceData(sourceId, data) {
  const map = getMap();
  if (map?.getSource(sourceId)) {
    map.getSource(sourceId).setData(data);
  }
}

function emitLanternHeartbeatUpdated(canonical, heartbeat = {}, aliases = []) {
  if (typeof window === 'undefined' || window.__S5_ACTIVE_VIEW__ !== 'lantern') return;

  const normalizedAliases = [
    canonical,
    heartbeat.id,
    heartbeat.eui64,
    heartbeat.node_id,
    heartbeat.marker_eui64,
    heartbeat.target_eui64,
    heartbeat.heartbeat?.eui64,
    heartbeat.heartbeat?.node_id,
    ...aliases,
  ].map((id) => normalizeId(id)).filter(Boolean);

  window.dispatchEvent(new CustomEvent('s5:lantern-heartbeat-updated', {
    detail: {
      canonical: normalizeId(canonical),
      eui64: normalizeId(heartbeat.eui64 || heartbeat.heartbeat?.eui64 || ''),
      node_id: normalizeId(heartbeat.node_id || heartbeat.heartbeat?.node_id || ''),
      aliases: Array.from(new Set(normalizedAliases)),
      heartbeat,
    },
  }));
}

function emitNetworkHeartbeatUpdated(canonical, heartbeat = {}, aliases = []) {
  if (typeof window === 'undefined' || window.__S5_ACTIVE_VIEW__ !== 'network') return;

  const normalizedAliases = [
    canonical,
    heartbeat.id,
    heartbeat.eui64,
    heartbeat.node_id,
    heartbeat.marker_eui64,
    heartbeat.target_eui64,
    heartbeat.heartbeat?.eui64,
    heartbeat.heartbeat?.node_id,
    ...aliases,
  ].map((id) => normalizeId(id)).filter(Boolean);

  window.dispatchEvent(new CustomEvent('s5:network-heartbeat-updated', {
    detail: {
      canonical: normalizeId(canonical),
      eui64: normalizeId(heartbeat.eui64 || heartbeat.heartbeat?.eui64 || ''),
      node_id: normalizeId(heartbeat.node_id || heartbeat.heartbeat?.node_id || ''),
      aliases: Array.from(new Set(normalizedAliases)),
      heartbeat,
    },
  }));
}

function completeLiveHeartbeatUpdate(canonical, heartbeat = {}, aliases = []) {
  refreshStalenessAndRepaintNodes();
  persistLocalHeartbeatCache();
  emitLanternHeartbeatUpdated(canonical, heartbeat, aliases);
  emitNetworkHeartbeatUpdated(canonical, heartbeat, aliases);
}

function normalizeLanternStatus(hb = {}, base = {}) {
  const status = hb.lantern_status ?? base.lantern_status ?? null;
  const fault = typeof hb.lantern_fault === 'number'
    ? hb.lantern_fault
    : typeof base.lantern_fault === 'number'
      ? base.lantern_fault
      : null;

  const isFaultyLantern = fault === 1 || status === 'FAULTY';

  return {
    lantern_status: status,
    lantern_fault: fault,
    isFaultyLantern,
    lantern_warning: hb.lantern_warning ?? base.lantern_warning ?? null,
  };
}

function normalizeGpsState(raw = {}) {
  let gpsFix = null;

  if (raw.gps_timefix != null) {
    const n = Number(raw.gps_timefix);
    gpsFix = Number.isFinite(n) ? n : null;
  }

  let gpsState = raw.gps_state || 'Unknown';
  if (!raw.gps_state && gpsFix != null) {
    gpsState = gpsFix >= 1 ? 'Good' : 'No GPS';
  }

  return {
    gps_timefix: gpsFix,
    gps_state: gpsState,
  };
}

function isAckCodeLike(value) {
  if (value === null || value === undefined || value === '') return false;
  const text = String(value).trim().toUpperCase();
  if (!text) return false;

  if (['H1', 'H2', 'H3', 'H4', 'E1', 'E2', 'E3', 'E4', 'NO1', 'NO2', 'NO3'].includes(text)) {
    return true;
  }

  // Firmware may send compact hexadecimal / decimal event bytes.
  return /^(0X)?[0-9A-F]{1,2}$/.test(text);
}

function pickNodeOtbrHeartbeatFields(raw = {}) {
  if (!raw || typeof raw !== 'object') return {};

  const keys = [
    'raw',
    'ack_code',
    'status_code',
    'time_stamp',
    'timestamp',
    'reported_time',
    'ts_ms',
    'last_seen_at',
    'updatedAt',
    'updated_at',
    'eui64',
    'node_id',
    'msg_id',
    'gps_status',
    'node_status',
    'control_profile',
    'ctrl_profile',
    'auto_profile',
    'queue_msg',
    'dc_status',
    'v5dc',
    'v5dc_v',
    'v5dc_mv',
    'vrms',
    'voltage',
    'voltage_v',
    'voltage_x100',
    'vrms_x100',
    'irms',
    'current',
    'current_a',
    'irms_x1000',
    'irms_x100',
    'irms_raw',
    'pwr',
    'powerW',
    'power_w',
    'power_x100',
    'pwr_x100',
    'pwr_x10',
    'pwr_raw',
    'pf',
    'power_factor',
    'power_factor_x1000',
    'pf_x1000',
    'pf_x100',
    'pf_raw',
    'brightness',
    'lamp_state',
    'lantern_status',
    'lantern_fault',
    'lantern_warning',
    'isFaultyLantern',
    'is_lamp_on',
    'expected_lamp_on',
    'mains_available',
    'measurement_valid_for_fault',
    'is_daylight_burner',
    'lantern_fault_reason',
    'lantern_fault_code',
    'lantern_fault_label',
    'lantern_fault_status',
    'lantern_expected_pwm',
    'lantern_expected_state',
    'lantern_actual_state',
    'availability_status',
    'mains_status',
    'power_loss_status',
    'power_loss_reason',
    'blackout_status',
    'blackout_group_id',
    'blackout_incident_id',
    'zcd',
    'zcd_present',
    'ac_present',
    'mains_present',
    'status_counts_24h',
    'metadata',
    'extra_fields',
  ];

  const out = {};
  keys.forEach((key) => {
    if (raw[key] !== undefined) out[key] = raw[key];
  });

  // Only preserve `status` when it is a heartbeat ACK/event code. Generic
  // gateway statuses like "online"/"offline" must not overwrite NO1/NO2/E4.
  if (isAckCodeLike(raw.status)) {
    out.status = raw.status;
  }

  return out;
}

function mergeNodeOtbrHeartbeatCandidates(...candidates) {
  const merged = {};

  candidates.forEach((candidate) => {
    const obj = safeJsonObject(candidate) || candidate;
    if (!obj || typeof obj !== 'object') return;
    Object.assign(merged, pickNodeOtbrHeartbeatFields(obj));
  });

  return Object.keys(merged).length ? merged : null;
}

function extractNodeOtbrSelfHeartbeat(data = {}) {
  const dataset = safeJsonObject(data?.dataset) || data?.dataset || {};

  return mergeNodeOtbrHeartbeatCandidates(
    // Old API / DB naming. Lowest priority, but useful on initial load.
    dataset.last_otbr_heartbeat,
    data.last_otbr_heartbeat,

    // Current self-heartbeat naming from Node-OTBR MQTT handler.
    dataset.last_self_heartbeat,
    data.last_self_heartbeat,
    data.self_heartbeat,
    data.heartbeat,

    // Socket `otbr_heartbeat_update` sends the compact parsed heartbeat under
    // payload; spread callers may also put those fields at top level.
    data.payload,
    data
  );
}

function buildNodeOtbrLiveHeartbeat(mergedOtbr = {}) {
  const hb = extractNodeOtbrSelfHeartbeat(mergedOtbr) || {};
  const eui64 = normalizeId(mergedOtbr.eui64 || hb.eui64 || mergedOtbr.id || '');

  return {
    ...mergedOtbr,
    ...hb,
    id: eui64 || normalizeId(mergedOtbr.otbr_id || ''),
    eui64,
    node_id: eui64,
    marker_eui64: eui64,
    target_eui64: eui64,
    otbr_id: mergedOtbr.otbr_id || hb.otbr_id || null,
    node_class: 'NODE_OTBR',
    node_type: 'NODE_OTBR',
    marker_target: 'node-otbr',
    is_node_otbr: true,
    lantern_id: mergedOtbr.lantern_id ?? mergedOtbr.lanternId ?? hb.lantern_id ?? null,
    lanternId: mergedOtbr.lanternId ?? mergedOtbr.lantern_id ?? hb.lanternId ?? null,
  };
}

function completeNodeOtbrLiveUpdate(mergedOtbr = {}, ...extraAliases) {
  if (!mergedOtbr) return;

  const liveHeartbeat = buildNodeOtbrLiveHeartbeat(mergedOtbr);
  const canonical = normalizeId(liveHeartbeat.eui64 || liveHeartbeat.id || mergedOtbr.otbr_id || '');
  if (!canonical) return;

  completeLiveHeartbeatUpdate(
    canonical,
    liveHeartbeat,
    [
      mergedOtbr.otbr_id,
      mergedOtbr.eui64,
      liveHeartbeat.eui64,
      liveHeartbeat.node_id,
      ...extraAliases,
    ]
  );
}

function normalizeNodeClassValue(value) {
  return String(value || '').trim().replace(/_/g, '-').toLowerCase();
}

function isNodeFtdRealtimePayload(data = {}) {
  const cls = normalizeNodeClassValue(
    data.node_class ||
    data.nodeClass ||
    data.node_type ||
    data.marker_target ||
    data.update_scope ||
    data.heartbeat?.node_class ||
    data.heartbeat?.marker_target
  );

  return (
    cls === 'node-ftd' ||
    cls === 'ftd' ||
    cls === 'snode' ||
    cls === 'device' ||
    data.marker_target === 'node-ftd' ||
    data.update_scope === 'device'
  );
}

function stripOtbrOnlyFields(raw = {}) {
  const cleaned = { ...(raw || {}) };

  // These fields belong to OTBR/gateway markers. Keeping them inside the
  // generic heartbeat cache can make an FTD marker inherit OTBR popup/type data
  // after a realtime update.
  delete cleaned.otbr_type;
  delete cleaned.is_node_otbr;
  delete cleaned.isNodeOtbr;
  delete cleaned.self_heartbeat;
  delete cleaned.last_self_heartbeat;
  delete cleaned.last_self_heartbeat_at;
  delete cleaned.gateway_class;

  return cleaned;
}

function sanitizeNodeFtdRealtimeHeartbeat({ data = {}, previous = {}, base = {}, canonical = '', normEui = '', normNode = '' }) {
  const cleanedPrev = stripOtbrOnlyFields(previous);
  const cleanedData = stripOtbrOnlyFields(data);

  const baseLanternId = base.lantern_id ?? base.lanternId ?? null;
  const incomingLanternId = cleanedData.lantern_id ?? cleanedData.lanternId ?? null;

  const finalLanternId = incomingLanternId || baseLanternId || null;
  const parentOtbrId =
    cleanedData.parent_otbr_id ||
    cleanedData.registered_otbr_id ||
    cleanedData.incoming_otbr_id ||
    cleanedData.otbr_id ||
    base.otbr_id ||
    null;

  return {
    ...cleanedPrev,
    ...cleanedData,

    // Hard identity boundary: this object belongs to the Node-FTD marker/cache,
    // not the parent Node-OTBR marker.
    id: canonical,
    eui64: normEui || canonical,
    node_id: normNode || base.node_id || null,
    node_class: 'NODE_FTD',
    node_type: 'NODE_FTD',
    marker_target: 'node-ftd',
    update_scope: 'device',
    is_node_otbr: false,
    otbr_type: 'NODE_FTD',

    // Keep the parent gateway ID as relationship metadata only.
    otbr_id: parentOtbrId,
    parent_otbr_id: parentOtbrId,
    registered_otbr_id: cleanedData.registered_otbr_id || parentOtbrId,
    incoming_otbr_id: cleanedData.incoming_otbr_id || parentOtbrId,

    // Keep the FTD's own lantern binding. Never allow the parent OTBR lantern_id
    // to be inherited from a polluted previous heartbeat object.
    lantern_id: finalLanternId,
    lanternId: finalLanternId,
  };
}

// =====================================================
// STALENESS + REPAINT
// =====================================================
export function refreshStalenessAndRepaintNodes() {
  const nextFeatures = [];
  const now = Date.now();

  for (const [id, base] of nodesById.entries()) {
    const canonicalId = resolveCanonicalId(id);
    const hb = lastSeenMap.get(canonicalId) || null;

    const candidates = [
      canonicalId,
      base?.id,
      base?.eui64,
      base?.node_id,
      hb?.id,
      hb?.eui64,
      hb?.node_id,
    ];

    if (!isAllowedByCurrentParliament(...candidates)) {
      continue;
    }

    const tsCandidate =
      hb?.ts_ms ?? hb?.updated_at ?? hb?.created_at ?? hb?.timestamp ??
      hb?.time_stamp ?? hb?.last_seen ??
      base?.ts_ms ?? base?.updated_at ?? base?.created_at ??
      base?.timestamp ?? base?.time_stamp ?? base?.last_seen;

    const ts = normalizeTimestamp(tsCandidate);
    const isOnline = Number.isFinite(ts) && (now - ts) < OFFLINE_THRESHOLD_MS;

    const rawStatus =
      hb?.status ||
      hb?.ack_code ||
      base?.status ||
      base?.ack_code ||
      'H1';

    const normalizedStatus = normalizeAckStatus(rawStatus, isOnline ? 'H1' : 'Offline');
    const heatmapStatus = normalizeHeatmapStatus(
      normalizedStatus,
      hb?.heatmap_status || base?.heatmap_status,
      isOnline ? 'H1' : 'Offline'
    );
    const derived = isOnline ? normalizedStatus : 'Offline';

    const baseForFeature = { ...base, heatmap_status: heatmapStatus };
    const hbForFeature = hb ? { ...hb, heatmap_status: heatmapStatus } : { heatmap_status: heatmapStatus };
    nextFeatures.push(buildNodeFeature(baseForFeature, hbForFeature, isOnline, derived, ts));
  }

  nodesGeoJSON.features = nextFeatures;
  enrichNodeFeaturesWithInventory();
  setSourceData('nodes', nodesGeoJSON);
  refreshPoleVizSource();
  refreshNetworkHeatmapSource();
  refreshLegendCounts();
}

// =====================================================
// LOCAL HEARTBEAT CACHE
// =====================================================
export function persistLocalHeartbeatCache() {
  try {
    const obj = Object.fromEntries(Array.from(lastSeenMap.entries()));
    localStorage.setItem(HEARTBEAT_STORAGE_KEY, JSON.stringify(obj));
  } catch (err) {
    console.warn('persistLocalHeartbeatCache failed:', err);
  }
}

export function hydrateLocalHeartbeatCache() {
  try {
    const raw = localStorage.getItem(HEARTBEAT_STORAGE_KEY);
    if (!raw) return;

    const obj = JSON.parse(raw);

    Object.entries(obj).forEach(([cacheKey, hb]) => {
      learnIdMapping(hb.eui64, hb.node_id);

      const canonical = resolveCanonicalId(
        hb.eui64 || hb.id || hb.node_id || cacheKey || ''
      );

      if (!canonical) return;
      if (!isAllowedByCurrentParliament(canonical, hb.eui64, hb.node_id, cacheKey)) return;

      const tsCandidate =
        hb.ts_ms ??
        hb.updated_at ??
        hb.created_at ??
        hb.timestamp ??
        hb.time_stamp ??
        hb.last_seen;

      const ts = normalizeTimestamp(tsCandidate);
      const lantern = normalizeLanternStatus(hb);
      const gps = normalizeGpsState(hb);

      lastSeenMap.set(canonical, {
        ...hb,
        id: canonical,
        eui64: hb.eui64 ? normalizeId(hb.eui64) : canonical,
        node_id: hb.node_id ? normalizeId(hb.node_id) : null,
        heartbeat_active_profile: hb.active_profile ?? null,
        status: normalizeAckStatus(hb.status || hb.ack_code, 'H1'),
        ack_code: normalizeAckStatus(hb.ack_code || hb.status, 'H1'),
        heatmap_status: normalizeHeatmapStatus(hb.ack_code || hb.status, hb.heatmap_status, 'H1'),
        timestamp: Number.isFinite(ts) ? ts : NaN,
        ...lantern,
        ...gps,
      });
    });
  } catch (err) {
    console.warn('hydrateLocalHeartbeatCache failed:', err);
  }
}

window.addEventListener('beforeunload', persistLocalHeartbeatCache);

// =====================================================
// INITIAL LOAD OF FTD/NODE LOCATIONS
// =====================================================
export async function loadInitialNodes() {
  try {
    const res = await fetch(`${API_BASE}/api/devices/nodes_locations`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await res.json();
    if (!Array.isArray(data)) return;

    nodesById.clear();

    for (const device of data) {
      if (device.lat == null || device.lon == null) continue;

      const eui64 = normalizeId(device.eui64);
      const nodeId = normalizeId(device.node_id);
      learnIdMapping(eui64, nodeId);

      const rawId = eui64 || nodeId || device.id || '';
      const id = resolveCanonicalId(rawId);
      if (!id) continue;

      if (!isAllowedByCurrentParliament(id, eui64, nodeId, device.id)) {
        continue;
      }

      const lat = Number(device.lat);
      const lon = Number(device.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

      const base = {
        id,
        eui64,
        node_id: nodeId,
        node_class: device.node_class || device.nodeClass || 'NODE_FTD',
        is_node_otbr: false,

        lat,
        lng: lon,

        status: device.status,
        eui64_raw: device.eui64,
        time_stamp: device.registered_at,
        vrms: device.vrms,
        irms: device.irms,
        powerW: device.powerW,
        pwr: device.pwr ?? device.powerW,
        brightness: device.brightness,
        pf: device.pf,
        group: device.group,
        ack_code: device.ack_code,
        otbr_id: device.otbr_id ?? null,

        lantern_id: device.lantern_id ?? null,
        pole_id: device.pole_id ?? null,
        arm_slot: device.arm_slot ?? null,
        active_profile: device.active_profile ?? null,

        t_on:  device.t_on  ?? null,
        t1:    device.t1    ?? null,
        t2:    device.t2    ?? null,
        t3:    device.t3    ?? null,
        t4:    device.t4    ?? null,
        t5:    device.t5    ?? null,
        t_off: device.t_off ?? null,

        d_on:  device.d_on  ?? null,
        d1:    device.d1    ?? null,
        d2:    device.d2    ?? null,
        d3:    device.d3    ?? null,
        d4:    device.d4    ?? null,
        d5:    device.d5    ?? null,
        d_off: device.d_off ?? null,
      };

      nodesById.set(id, base);
    }

    refreshStalenessAndRepaintNodes();
  } catch (err) {
    console.error('Failed to load initial nodes:', err);
  }
}

// =====================================================
// NODE-OTBR AS LANTERN NODE
// =====================================================
function parseOtbrSelfHeartbeat(otbr) {
  const dataset = safeJsonObject(otbr?.dataset) || otbr?.dataset || {};
  const hb = extractNodeOtbrSelfHeartbeat({
    ...(otbr || {}),
    dataset,
  });

  if (!hb || typeof hb !== 'object') {
    return null;
  }

  const ackStatus = normalizeAckStatus(hb.ack_code ?? hb.status, 'H1');
  const metrics = normalizeNodeOtbrElectricalMetrics(hb);

  const vrms = metrics.vrms;
  const irms = metrics.irms;
  const pwr  = metrics.pwr;
  const pf   = metrics.pf;

  let ts = normalizeTimestamp(
    hb.ts_ms ||
    hb.timestamp_ms ||
    dataset.last_self_heartbeat_at ||
    otbr.last_self_heartbeat_at ||
    otbr.last_seen_at ||
    otbr.updatedAt ||
    otbr.updated_at
  );

  if (!Number.isFinite(ts)) ts = null;

  const operationalState = deriveLanternOperationalState({
    isOnline: otbr.online === true || otbr.is_online === true || otbr.alive === true,
    status: ackStatus,
    ackCode: ackStatus,
    lampState: hb.lamp_state,
    pwr,
    powerW: pwr,
    vrms,
    irms,
    zcd: hb.zcd,
    ac_present: hb.ac_present,
    mains_present: hb.mains_present,
    t_on: otbr.t_on,
    t_off: otbr.t_off,
    lantern_fault: hb.lantern_fault,
    lantern_status: hb.lantern_status,
  });

  return {
    raw: hb.raw ?? null,
    ack_code: ackStatus,
    status: ackStatus,
    heatmap_status: normalizeHeatmapStatus(ackStatus, hb.heatmap_status, 'H1'),
    timestamp: ts,
    ts_ms: ts,

    gps_status: hb.gps_status ?? null,
    node_status: hb.node_status ?? null,
    control_profile: hb.control_profile ?? null,
    auto_profile: hb.auto_profile ?? null,

    v5dc_mv: toNumberOrNull(hb.v5dc_mv),
    vrms,
    irms,
    pwr,
    powerW: pwr,
    pf,
    brightness: toNumberOrNull(hb.brightness),

    lamp_state: operationalState.lamp_state,
    lantern_status: operationalState.lantern_status,
    lantern_fault: operationalState.isFaultyLantern ? 1 : 0,
    isFaultyLantern: operationalState.isFaultyLantern,
    is_lamp_on: operationalState.is_lamp_on,
    expected_lamp_on: operationalState.expected_lamp_on,
    mains_available: operationalState.mains_available,
    measurement_valid_for_fault: operationalState.measurement_valid_for_fault,
    is_daylight_burner: operationalState.is_daylight_burner,
    lantern_fault_reason: operationalState.lantern_fault_reason,
    lantern_fault_code: hb.lantern_fault_code ?? null,
    lantern_fault_label: hb.lantern_fault_label ?? null,
    lantern_fault_status: hb.lantern_fault_status ?? null,
    lantern_expected_pwm: hb.lantern_expected_pwm ?? null,
    lantern_expected_state: hb.lantern_expected_state ?? null,
    lantern_actual_state: hb.lantern_actual_state ?? null,
    availability_status: hb.availability_status ?? null,
    mains_status: hb.mains_status ?? null,
    power_loss_status: hb.power_loss_status ?? null,
    power_loss_reason: hb.power_loss_reason ?? null,
    blackout_status: hb.blackout_status ?? null,
    blackout_group_id: hb.blackout_group_id ?? null,
    blackout_incident_id: hb.blackout_incident_id ?? null,

    reported_time: hb.reported_time ?? hb.timestamp ?? null,
    time_stamp: hb.timestamp ?? null,
  };
}

function upsertNodeOtbrAsLanternNode(otbr) {
  if (!otbr || !isNodeOtbrLike(otbr)) return;

  const eui64 = normalizeId(otbr.eui64);
  if (!eui64) return;

  // In Create Group / Lantern view, NODE_OTBR is rendered in the `nodes`
  // source. It may be allowed either by currentParliamentNodes (EUI64/OTBR ID)
  // or by currentParliamentOtbrIds (gateway ID). Do not require only FTD node IDs.
  if (!isAllowedByCurrentParliament(eui64, otbr.otbr_id) && !isAllowedOtbrByCurrentParliament(otbr)) return;

  const lat = Number(
    otbr.lat ??
    otbr.dataset?.last_location_register?.lat ??
    otbr.dataset?.lat
  );

  const lon = Number(
    otbr.lon ??
    otbr.dataset?.last_location_register?.lon ??
    otbr.dataset?.lon
  );

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

  learnIdMapping(eui64, eui64);

  const parsedHeartbeat = parseOtbrSelfHeartbeat(otbr);
  const previousHeartbeat = lastSeenMap.get(eui64) || {};
  const previousBase = nodesById.get(eui64) || {};
  const parsedTs = normalizeTimestamp(
    parsedHeartbeat?.ts_ms ??
    parsedHeartbeat?.timestamp ??
    parsedHeartbeat?.time_stamp
  );
  const previousTs = normalizeTimestamp(
    previousHeartbeat?.ts_ms ??
    previousHeartbeat?.timestamp ??
    previousHeartbeat?.updated_at ??
    previousHeartbeat?.created_at ??
    previousHeartbeat?.time_stamp ??
    previousHeartbeat?.last_seen ??
    previousHeartbeat?.last_seen_at
  );
  const hb = Number.isFinite(previousTs) && (!Number.isFinite(parsedTs) || previousTs > parsedTs)
    ? { ...(parsedHeartbeat || {}), ...previousHeartbeat, ts_ms: previousTs }
    : { ...previousHeartbeat, ...(parsedHeartbeat || {}), ts_ms: Number.isFinite(parsedTs) ? parsedTs : previousTs };
  const nodeStatus = normalizeAckStatus(hb?.status ?? hb?.ack_code ?? (otbr.online ? 'H1' : 'Offline'), otbr.online ? 'H1' : 'Offline');
  const heatmapStatus = normalizeHeatmapStatus(
    nodeStatus,
    hb?.heatmap_status || previousHeartbeat.heatmap_status || previousBase.heatmap_status,
    otbr.online ? 'H1' : 'Offline'
  );

  const lanternId =
    otbr.lantern_id ??
    otbr.lanternId ??
    otbr.dataset?.lantern_id ??
    null;

  const base = {
    id: eui64,
    eui64,
    node_id: eui64,
    node_class: 'NODE_OTBR',
    is_node_otbr: true,

    // Important: this becomes props.lantern_id in popup
    lantern_id: lanternId,
    lanternId,
    pole_id: otbr.pole_id ?? null,
    arm_slot: otbr.arm_slot ?? null,

    lat,
    lng: lon,

    otbr_id: otbr.otbr_id,
    group: otbr.group_id ?? otbr.group ?? '-',
    group_id: otbr.group_id ?? otbr.group ?? null,
    parlimen: otbr.parlimen ?? '-',

    status: nodeStatus,
    ack_code: nodeStatus,
    heatmap_status: heatmapStatus,
    time_stamp: hb?.time_stamp ?? otbr.last_seen_at ?? otbr.updatedAt ?? null,

    vrms: hb?.vrms ?? null,
    irms: hb?.irms ?? null,
    powerW: hb?.powerW ?? null,
    pwr: hb?.pwr ?? null,
    pf: hb?.pf ?? null,
    brightness: hb?.brightness ?? null,

    lamp_state: hb?.lamp_state ?? (otbr.online ? 'off' : 'offline'),
    lantern_status: hb?.lantern_status ?? (otbr.online ? 'HEALTHY' : 'UNKNOWN'),
    lantern_fault: hb?.lantern_fault ?? 0,
    isFaultyLantern: hb?.isFaultyLantern ?? false,
    is_lamp_on: hb?.is_lamp_on ?? false,
    expected_lamp_on: hb?.expected_lamp_on ?? null,
    mains_available: hb?.mains_available ?? null,
    measurement_valid_for_fault: hb?.measurement_valid_for_fault ?? false,
    is_daylight_burner: hb?.is_daylight_burner ?? false,
    lantern_fault_reason: hb?.lantern_fault_reason ?? null,
    lantern_fault_code: hb?.lantern_fault_code ?? null,
    lantern_fault_label: hb?.lantern_fault_label ?? null,
    lantern_fault_status: hb?.lantern_fault_status ?? null,
    lantern_expected_pwm: hb?.lantern_expected_pwm ?? null,
    lantern_expected_state: hb?.lantern_expected_state ?? null,
    lantern_actual_state: hb?.lantern_actual_state ?? null,
    availability_status: hb?.availability_status ?? null,
    mains_status: hb?.mains_status ?? null,
    power_loss_status: hb?.power_loss_status ?? null,
    power_loss_reason: hb?.power_loss_reason ?? null,
    blackout_status: hb?.blackout_status ?? null,
    blackout_group_id: hb?.blackout_group_id ?? null,
    blackout_incident_id: hb?.blackout_incident_id ?? null,
  };

  nodesById.set(eui64, base);

  lastSeenMap.set(eui64, {
    ...(hb || {}),
    id: eui64,
    eui64,
    node_id: eui64,
    heartbeat_active_profile: hb?.active_profile ?? null,
    otbr_id: otbr.otbr_id,

    // Important: prevent heartbeat data from overwriting/removing lantern_id
    lantern_id: lanternId,
    lanternId,

    node_class: 'NODE_OTBR',
    is_node_otbr: true,
    status: nodeStatus,
    ack_code: nodeStatus,
    heatmap_status: heatmapStatus,
    ts_ms: hb?.ts_ms ?? normalizeTimestamp(otbr.last_seen_at || otbr.updatedAt),
  });
}

// =====================================================
// OTBR HELPERS
// =====================================================
let otbrObjects = [];
let otbrUpdateIntervals = [];

function normalizeOtbrTypeValue(value) {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/-/g, '_');
}

function isNodeOtbrType(value) {
  return normalizeOtbrTypeValue(value) === 'NODE_OTBR';
}

function resolveOtbrTypeFromStatusPayload(data = {}) {
  return normalizeOtbrTypeValue(
    data.otbr_type ||
    data.otbrType ||
    data.payload?.otbr_type ||
    data.payload?.otbrType ||
    ''
  );
}

function getOtbrIP(otbrObj) {
  if (!otbrObj || !otbrObj.otbr) return null;
  const { ip, ipaddr } = otbrObj.otbr;
  return ip || ipaddr || null;
}

function patchOtbrFeatureAlive(otbr_id, alive) {
  const idx = otbrGeoJSON.features.findIndex((f) => f.properties.otbr_id === otbr_id);
  if (idx >= 0) {
    const props = otbrGeoJSON.features[idx].properties || {};
    const isNodeOtbr =
      isNodeOtbrType(props.otbr_type) ||
      String(props.node_class || '').trim().toLowerCase() === 'node-otbr';

    otbrGeoJSON.features[idx].properties.alive = !!alive;
    otbrGeoJSON.features[idx].properties.online = !!alive;
    otbrGeoJSON.features[idx].properties.is_online = !!alive;

    // R5/Raspberry Pi OTBR uses gateway online/offline status. NODE_OTBR uses
    // heartbeat ACK/lamp state as the marker color source, so do not overwrite
    // its H1/E4/NOx status with generic "online" during the ping ticker.
    if (!isNodeOtbr) {
      otbrGeoJSON.features[idx].properties.status = alive ? 'online' : 'offline';
    }

    setSourceData('otbrs', otbrGeoJSON);
    refreshNetworkHeatmapSource();
  }
}

function normalizeOtbrRealtimeIdentity(data = {}) {
  const hb = extractNodeOtbrSelfHeartbeat(data) || {};
  const eui64 = normalizeId(data.eui64 || hb.eui64 || data.payload?.eui64 || '');
  const otbrId = data.otbr_id || data.payload?.otbr_id || data.gateway_id || null;

  return { eui64, otbrId, heartbeat: hb };
}

function findExistingOtbrFeature({ eui64, otbrId } = {}) {
  const normEui = normalizeId(eui64 || '');
  const normOtbr = normalizeCompareId(otbrId || '');

  return (otbrGeoJSON.features || []).find((feature) => {
    const props = feature?.properties || {};
    return (
      (normEui && normalizeId(props.eui64 || props.id || '') === normEui) ||
      (normOtbr && normalizeCompareId(props.otbr_id || feature?.id || '') === normOtbr)
    );
  }) || null;
}

function numberFromCandidates(...values) {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return NaN;
}

function upsertOtbrRealtimeFeature(data = {}) {
  const { eui64, otbrId, heartbeat } = normalizeOtbrRealtimeIdentity(data);
  if (!eui64 && !otbrId) return null;

  const existingFeature = findExistingOtbrFeature({ eui64, otbrId });
  const existingProps = existingFeature?.properties || {};
  const existingDataset = safeJsonObject(existingProps.dataset) || existingProps.dataset || {};
  const incomingDataset = safeJsonObject(data.dataset) || data.dataset || {};
  const existingCoords = existingFeature?.geometry?.coordinates || [];
  const baseNode = eui64 ? (nodesById.get(eui64) || {}) : {};

  const lat = numberFromCandidates(
    data.lat,
    data.latitude,
    incomingDataset.last_location_register?.lat,
    incomingDataset.lat,
    existingProps.lat,
    existingProps.latitude,
    existingDataset.last_location_register?.lat,
    existingDataset.lat,
    baseNode.lat,
    existingCoords[1]
  );

  const lon = numberFromCandidates(
    data.lon,
    data.lng,
    data.longitude,
    incomingDataset.last_location_register?.lon,
    incomingDataset.last_location_register?.lng,
    incomingDataset.lon,
    incomingDataset.lng,
    existingProps.lon,
    existingProps.lng,
    existingProps.longitude,
    existingDataset.last_location_register?.lon,
    existingDataset.last_location_register?.lng,
    existingDataset.lon,
    existingDataset.lng,
    baseNode.lng,
    baseNode.lon,
    existingCoords[0]
  );

  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    console.warn('[otbr realtime] cannot update marker without lat/lon:', data);
    return null;
  }

  const resolvedOtbrId = otbrId || existingProps.otbr_id || baseNode.otbr_id || null;
  const resolvedEui64 = eui64 || normalizeId(existingProps.eui64 || baseNode.eui64 || '');

  if (!isAllowedOtbrByCurrentParliament({
    otbr_id: resolvedOtbrId,
    id: existingProps.id,
    parlimen: data.parlimen || existingProps.parlimen || baseNode.parlimen,
  })) {
    return null;
  }

  const lastSelfHeartbeatAt =
    data.last_self_heartbeat_at ||
    incomingDataset.last_self_heartbeat_at ||
    data.last_seen_at ||
    data.updatedAt ||
    data.updated_at ||
    new Date().toISOString();

  const hasExplicitStatusCounts = [data, heartbeat, incomingDataset].some((source) => (
    source && (
      Object.prototype.hasOwnProperty.call(source, 'status_counts_24h') ||
      Object.prototype.hasOwnProperty.call(source, 'statusCounts24h')
    )
  ));
  const statusCounts24h = hasExplicitStatusCounts
    ? (
      data.status_counts_24h ??
      data.statusCounts24h ??
      heartbeat.status_counts_24h ??
      heartbeat.statusCounts24h ??
      incomingDataset.status_counts_24h ??
      incomingDataset.statusCounts24h ??
      null
    )
    : (
      existingProps.status_counts_24h ||
      existingDataset.status_counts_24h ||
      null
    );

  const previousHeartbeat = {
    ...(safeJsonObject(existingDataset.last_self_heartbeat) || existingDataset.last_self_heartbeat || {}),
    ...(safeJsonObject(existingProps.last_self_heartbeat) || existingProps.last_self_heartbeat || {}),
  };

  const incomingAckSource =
    data.ack_code ||
    heartbeat?.ack_code ||
    heartbeat?.status ||
    data.status_code ||
    null;

  const previousAckSource =
    previousHeartbeat.ack_code ||
    previousHeartbeat.status ||
    existingProps.ack_code ||
    existingProps.derived_status ||
    existingProps.status ||
    'H1';

  const normalizedRealtimeStatus = normalizeAckStatus(incomingAckSource || previousAckSource, 'H1');

  const mergedHeartbeat = {
    ...previousHeartbeat,
    ...(heartbeat || {}),
    eui64: resolvedEui64 || heartbeat?.eui64 || previousHeartbeat.eui64 || null,
    ack_code: normalizedRealtimeStatus,
    status: normalizedRealtimeStatus,
    ts_ms: heartbeat?.ts_ms || normalizeTimestamp(lastSelfHeartbeatAt) || Date.now(),
    status_counts_24h: statusCounts24h,
  };

  const statusText = String(data.status || '').trim().toLowerCase();
  const realtimeOnline = data.online != null
    ? data.online === true
    : !['offline', 'down', 'disconnected'].includes(statusText);

  const dataset = {
    ...existingDataset,
    ...incomingDataset,
    last_self_heartbeat: mergedHeartbeat,
    last_self_heartbeat_at: lastSelfHeartbeatAt,
    status_counts_24h: statusCounts24h,
  };

  const mergedLanternId =
    data.lantern_id ??
    data.lanternId ??
    incomingDataset.lantern_id ??
    existingProps.lantern_id ??
    baseNode.lantern_id ??
    null;

  const mergedOtbr = {
    ...existingProps,
    ...data,
    otbr_id: resolvedOtbrId,
    otbr_type: data.otbr_type || existingProps.otbr_type || 'NODE_OTBR',
    node_class: 'NODE_OTBR',
    is_node_otbr: true,

    // Important
    lantern_id: mergedLanternId,
    lanternId: mergedLanternId,
    eui64: resolvedEui64 || null,
    lat,
    lon,
    lng: lon,
    parlimen: data.parlimen || existingProps.parlimen || baseNode.parlimen || '-',
    group_id: data.group_id ?? existingProps.group_id ?? baseNode.group_id ?? null,
    group: data.group_id ?? data.group ?? existingProps.group_id ?? existingProps.group ?? baseNode.group_id ?? baseNode.group ?? null,
    jalan: data.jalan || existingProps.jalan || baseNode.jalan || null,
    online: realtimeOnline,
    isOnline: realtimeOnline,
    alive: realtimeOnline,
    status: mergedHeartbeat.status,
    ack_code: mergedHeartbeat.ack_code,
    last_seen_at: data.last_seen_at || lastSelfHeartbeatAt,
    last_self_heartbeat: mergedHeartbeat,
    last_self_heartbeat_at: lastSelfHeartbeatAt,
    status_counts_24h: statusCounts24h,
    dataset,
  };

  const nextFeature = buildOtbrFeature(mergedOtbr);
  const idx = otbrGeoJSON.features.findIndex((feature) => {
    const props = feature?.properties || {};
    return (
      (resolvedOtbrId && normalizeCompareId(props.otbr_id || feature?.id || '') === normalizeCompareId(resolvedOtbrId)) ||
      (resolvedEui64 && normalizeId(props.eui64 || props.id || '') === resolvedEui64)
    );
  });

  if (idx >= 0) {
    otbrGeoJSON.features[idx] = nextFeature;
  } else {
    otbrGeoJSON.features.push(nextFeature);
  }

  const obj = otbrObjects.find((entry) => {
    const o = entry?.otbr || {};
    return (
      (resolvedOtbrId && normalizeCompareId(o.otbr_id || '') === normalizeCompareId(resolvedOtbrId)) ||
      (resolvedEui64 && normalizeId(o.eui64 || '') === resolvedEui64)
    );
  });
  if (obj) {
    obj.otbr = { ...(obj.otbr || {}), ...mergedOtbr };
    obj.isOnline = mergedOtbr.online === true;
  }

  upsertNodeOtbrAsLanternNode(mergedOtbr);
  setSourceData('otbrs', otbrGeoJSON);

  // The visible Node-OTBR lantern marker is rebuilt from nodesById/lastSeenMap
  // by refreshStalenessAndRepaintNodes(). Socket handlers call
  // completeNodeOtbrLiveUpdate() immediately after this function; loadOtbr()
  // refreshes once after the full list is loaded.
  refreshNetworkHeatmapSource();
  refreshLegendCounts();

  return mergedOtbr;
}

async function updateOtbrStatus(otbrObj) {
  try {
    const ip = getOtbrIP(otbrObj);

    // Node-OTBR normally has no IP here. Keep DB online state instead of forcing offline.
    if (!ip) {
      const isOnline = otbrObj?.otbr?.online === true || otbrObj?.otbr?.status === 'online';
      otbrObj.isOnline = isOnline;
      patchOtbrFeatureAlive(otbrObj.otbr.otbr_id, isOnline);
      return;
    }

    const otbrId = otbrObj?.otbr?.otbr_id;
    const query = otbrId ? `?otbr_id=${encodeURIComponent(otbrId)}` : '';
    const res = await fetch(`${API_BASE}/api/otbr/ping/${encodeURIComponent(ip)}${query}`);
    const data = res.ok ? await res.json().catch(() => ({ alive: false })) : { alive: false };

    const isOnline = !!data.alive;
    otbrObj.isOnline = isOnline;
    patchOtbrFeatureAlive(otbrObj.otbr.otbr_id, isOnline);
  } catch (err) {
    console.error('Failed to update OTBR status:', err);
    otbrObj.isOnline = false;
    patchOtbrFeatureAlive(otbrObj.otbr.otbr_id, false);
  }
}

export async function loadOtbr() {
  try {
    const res = await fetch(`${API_BASE}/api/otbr/locations`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const list = await res.json();

    otbrUpdateIntervals.forEach(clearInterval);
    otbrUpdateIntervals = [];
    otbrObjects = [];
    otbrGeoJSON.features = [];

    if (!Array.isArray(list)) {
      console.warn('[loadOtbr] Expected array, got:', list);
      return;
    }

    list.forEach((o) => {
      const d = o && typeof o.dataset === 'object' && o.dataset ? o.dataset : {};

      const lat = Number.isFinite(Number(o.lat))
        ? Number(o.lat)
        : Number.isFinite(Number(d.lat))
          ? Number(d.lat)
          : NaN;

      const lon = Number.isFinite(Number(o.lon))
        ? Number(o.lon)
        : Number.isFinite(Number(d.lon))
          ? Number(d.lon)
          : NaN;

      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

      const norm = {
        ...o,
        otbr_id: o.otbr_id,
        otbr_type: o.otbr_type ?? d.otbr_type ?? 'NODE_OTBR',
        eui64: o.eui64 ?? d.eui64 ?? null,

        // Important: keep lantern binding from backend
        lantern_id: o.lantern_id ?? d.lantern_id ?? null,
        lanternId: o.lantern_id ?? d.lantern_id ?? null,

        ip: o.ip ?? o.ipaddr ?? d.ip ?? null,
        lat,
        lon,
        parlimen: o.parlimen ?? d.parlimen ?? '-',
        group_id: o.group_id ?? d.group_id ?? null,
        group: o.group_id ?? o.group ?? d.group_id ?? d.group ?? null,
        jalan: o.jalan ?? d.jalan ?? null,
        online: o.online === true,
        status: o.status ?? (o.online ? 'online' : 'offline'),
        last_seen_at: o.last_seen_at ?? o.lastSeenAt ?? null,
        updatedAt: o.updatedAt ?? o.updated_at ?? null,
        isOnline: o.online === true || o.status === 'online',
      };

      const obj = {
        otbr: norm,
        isOnline: norm.isOnline,
      };

      // Node-OTBR behaves like a lantern node too. R5 OTBR is gateway-only.
      if (isNodeOtbrType(norm.otbr_type)) {
        upsertNodeOtbrAsLanternNode(norm);
      }

      // Gateway/OTBR marker filtering is separate from node filtering.
      // Network View sets currentParliamentOtbrIds; Lantern View falls back
      // to currentParliamentName.
      if (!isAllowedOtbrByCurrentParliament(norm)) {
        return;
      }

      otbrObjects.push(obj);
      otbrGeoJSON.features.push(buildOtbrFeature(norm));
    });

    setSourceData('otbrs', otbrGeoJSON);
    refreshNetworkHeatmapSource();
    refreshStalenessAndRepaintNodes();

    otbrObjects.forEach((ot) => {
      if (getOtbrIP(ot)) {
        updateOtbrStatus(ot);
        const tid = setInterval(() => updateOtbrStatus(ot), 10000);
        otbrUpdateIntervals.push(tid);
      }
    });

    refreshLegendCounts();
  } catch (err) {
    console.error('Failed to load OTBR:', err);
  }
}

// =====================================================
// HEARTBEAT CACHE FROM BACKEND
// =====================================================
export async function loadHeartbeatCache() {
  try {
    const res = await fetch(`${API_BASE}/api/devices/latest-heartbeats`, { cache: 'no-store' });
    if (res.status === 204) return;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const heartbeats = (await res.json()) || {};

    Object.values(heartbeats).forEach((hb) => {
      const nodeClass = normalizeNodeClassValue(hb.node_class || hb.node_type || hb.otbr_type);
      if (hb.is_node_otbr === true || nodeClass === 'node-otbr') {
        const availability = String(hb.availability_status || '').toUpperCase();
        const mergedOtbr = upsertOtbrRealtimeFeature({
          ...hb,
          otbr_type: 'NODE_OTBR',
          online: availability ? availability === 'ONLINE' : hb.online !== false,
          heartbeat: hb,
          last_self_heartbeat: hb,
          last_seen_at: hb.ts_ms || hb.updated_at || hb.last_seen_at || hb.reported_time,
        });
        if (mergedOtbr) {
          completeNodeOtbrLiveUpdate(mergedOtbr, hb.otbr_id, hb.eui64, hb.node_id);
        }
      }

      learnIdMapping(hb.eui64, hb.node_id);

      const canonical = resolveCanonicalId(hb.eui64 || hb.node_id || hb.id || '');
      if (!canonical) return;
      if (!isAllowedByCurrentParliament(canonical, hb.eui64, hb.node_id, hb.id)) return;

      const tsCandidate =
        hb.ts_ms ??
        hb.updated_at ??
        hb.created_at ??
        hb.timestamp ??
        hb.time_stamp ??
        hb.last_seen;

      const ts = normalizeTimestamp(tsCandidate);
      const lantern = normalizeLanternStatus(hb);
      const gps = normalizeGpsState(hb);

      const rawGroup = typeof hb.group === 'string' ? hb.group.trim() : hb.group;
      const rawOtbr = typeof hb.otbr_id === 'string' ? hb.otbr_id.trim() : hb.otbr_id;

      lastSeenMap.set(canonical, {
        ...hb,
        id: canonical,
        eui64: hb.eui64 ? normalizeId(hb.eui64) : canonical,
        node_id: hb.node_id ? normalizeId(hb.node_id) : null,
        status: normalizeAckStatus(hb.status || hb.ack_code, 'H1'),
        ack_code: normalizeAckStatus(hb.ack_code || hb.status, 'H1'),
        heatmap_status: normalizeHeatmapStatus(hb.ack_code || hb.status, hb.heatmap_status, 'H1'),
        timestamp: Number.isFinite(ts) ? ts : NaN,
        ...lantern,
        ...gps,
        group: rawGroup && rawGroup !== '' ? rawGroup : null,
        otbr_id: rawOtbr && rawOtbr !== '' ? rawOtbr : null,
      });
    });

    refreshStalenessAndRepaintNodes();
    persistLocalHeartbeatCache();
  } catch (err) {
    console.error('❌ Failed to load heartbeat cache:', err);
  }
}

// =====================================================
// SOCKET LIVE UPDATES
// =====================================================
// TODO(alert-overlay): Render tilt alert badges through a separate alert overlay/state path.
// Do not mix DeviceAlert state into heartbeat marker payloads; heartbeat color/state and
// tilt alarm lifecycle must remain independent to avoid corrupting marker health state.
if (typeof socket !== 'undefined' && socket) {
  socket.off?.('connect');
  socket.off?.('disconnect');
  socket.off?.('heartbeat');
  socket.off?.('findme');
  socket.off?.('otbr_status_update');
  socket.off?.('otbr_heartbeat_update');
  socket.off?.('snode_heartbeat_update');
  socket.off?.('otbr_self_heartbeat_update');

  socket.on('connect', () => {});

  socket.on('disconnect', () => {
    console.warn('⚠️ Disconnected from socket heartbeat stream');
  });

  socket.on('heartbeat', (data) => {
    try {
      const normEui = data.eui64 ? normalizeId(data.eui64) : null;
      const normNode = data.node_id ? normalizeId(data.node_id) : null;

      learnIdMapping(normEui, normNode);

      // Critical: for Node-FTD heartbeat, never use parent_otbr_id/otbr_id as
      // the marker identity. That ID is only the gateway relationship.
      const isFtdHeartbeat = isNodeFtdRealtimePayload(data);
      const rawId = normEui || normNode || (data.id ? normalizeId(data.id) : '');
      const canonical = resolveCanonicalId(rawId);

      if (!canonical) {
        console.warn('[heartbeat] Missing identity:', data);
        return;
      }

      if (!isAllowedByCurrentParliament(canonical, normEui, normNode, data.id)) {
        return;
      }

      const prev = lastSeenMap.get(canonical) || {};
      const base = nodesById.get(canonical) || {};
      const mergedRaw = isFtdHeartbeat
        ? sanitizeNodeFtdRealtimeHeartbeat({ data, previous: prev, base, canonical, normEui, normNode })
        : { ...prev, ...data };

      const tsCandidate =
        mergedRaw.ts_ms ??
        mergedRaw.updated_at ??
        mergedRaw.created_at ??
        mergedRaw.timestamp ??
        mergedRaw.time_stamp ??
        mergedRaw.last_seen;

      const ts = normalizeTimestamp(tsCandidate);
      const lantern = normalizeLanternStatus(mergedRaw);
      const gps = normalizeGpsState(mergedRaw);

      const rawGroup = typeof mergedRaw.group === 'string' ? mergedRaw.group.trim() : mergedRaw.group;
      const rawOtbr = typeof mergedRaw.otbr_id === 'string' ? mergedRaw.otbr_id.trim() : mergedRaw.otbr_id;
      const normalizedStatus = normalizeAckStatus(mergedRaw.ack_code ?? mergedRaw.status, 'H1');
      const heatmapStatus = normalizeHeatmapStatus(normalizedStatus, prev.heatmap_status, 'H1');

      lastSeenMap.set(canonical, {
        ...mergedRaw,
        id: canonical,
        eui64: normEui || canonical,
        node_id: normNode || (isFtdHeartbeat ? (base.node_id || null) : null),
        heartbeat_active_profile: mergedRaw.active_profile ?? null,
        ack_code: normalizedStatus,
        status: normalizedStatus,
        heatmap_status: heatmapStatus,
        timestamp: Number.isFinite(ts) ? ts : NaN,
        ...lantern,
        ...gps,
        group: rawGroup && rawGroup !== '' ? rawGroup : (isFtdHeartbeat ? (base.group || null) : null),
        otbr_id: rawOtbr && rawOtbr !== '' ? rawOtbr : (isFtdHeartbeat ? (base.otbr_id || null) : null),
      });

      completeLiveHeartbeatUpdate(canonical, lastSeenMap.get(canonical), [normEui, normNode, data.id]);
    } catch (err) {
      console.error('[heartbeat] error processing data:', err, data);
    }
  });

  socket.on('otbr_status_update', (data) => {
    try {
      if (!data) return;

      const otbrType = resolveOtbrTypeFromStatusPayload(data);
      const nodeClass = String(data.node_class || data.payload?.node_class || '').trim().toLowerCase();
      const isNodeOtbrStatus = isNodeOtbrType(otbrType) || (!otbrType && nodeClass === 'node-otbr');

      if (isNodeOtbrStatus) {
        const mergedOtbr = upsertOtbrRealtimeFeature({
          ...data.payload,
          ...data,
          otbr_type: 'NODE_OTBR',
          online: data.online === true,
          last_seen_at: data.last_seen_at || new Date().toISOString(),
        });

        if (mergedOtbr) {
          completeNodeOtbrLiveUpdate(mergedOtbr, data.otbr_id, data.payload?.otbr_id);
        }
        return;
      }

      if (data.otbr_id) {
        patchOtbrFeatureAlive(data.otbr_id, data.online === true || data.status === 'online');
      }
    } catch (err) {
      console.error('[otbr_status_update] failed:', err, data);
    }
  });

  socket.on('otbr_heartbeat_update', (data) => {
    try {
      if (!data) return;
      if ((data.node_class === 'node-otbr') || (data.otbr_type === 'NODE_OTBR') || data.eui64) {
        const mergedOtbr = upsertOtbrRealtimeFeature({
          ...data.payload,
          ...data,
          otbr_type: data.otbr_type || 'NODE_OTBR',
          online: data.online !== false,
          last_seen_at: data.last_seen_at || new Date().toISOString(),
        });

        if (mergedOtbr) {
          completeNodeOtbrLiveUpdate(mergedOtbr, data.otbr_id, data.payload?.otbr_id);
        }
      }
    } catch (err) {
      console.error('[otbr_heartbeat_update] failed:', err, data);
    }
  });

  socket.on('snode_heartbeat_update', (data) => {
    try {
      if (!data) return;
      if (data.marker_target !== 'node-ftd' && normalizeNodeClassValue(data.node_class) !== 'node-ftd') {
        return;
      }

      const heartbeat = data.heartbeat || data.last_snode_heartbeat || data;
      const eui64 = normalizeId(data.marker_eui64 || data.target_eui64 || data.eui64 || heartbeat.eui64 || '');
      const nodeId = normalizeId(heartbeat.node_id || data.node_id || '');
      if (!eui64 && !nodeId) return;

      // Convert detailed S-NODE event into the generic FTD heartbeat path.
      // Do not call upsertOtbrRealtimeFeature() here; that function is only for
      // Node-OTBR/R5 OTBR markers.
      const syntheticHeartbeat = {
        ...heartbeat,
        eui64: eui64 || heartbeat.eui64,
        node_id: nodeId || heartbeat.node_id || null,
        parent_otbr_id: data.parent_otbr_id || heartbeat.parent_otbr_id || null,
        otbr_id: data.parent_otbr_id || heartbeat.parent_otbr_id || data.registered_otbr_id || heartbeat.otbr_id || null,
        node_class: 'node-ftd',
        marker_target: 'node-ftd',
        update_scope: 'device',
        online: true,
        last_seen_at: data.last_seen_at || heartbeat.last_seen_at || new Date().toISOString(),
        ack_code: data.ack_code || heartbeat.ack_code || data.status || heartbeat.status,
        status: data.status || heartbeat.status || data.ack_code || heartbeat.ack_code,
        status_counts_24h: data.status_counts_24h || heartbeat.status_counts_24h || null,
      };

      const canonical = resolveCanonicalId(eui64 || nodeId);
      const prev = lastSeenMap.get(canonical) || {};
      const base = nodesById.get(canonical) || {};
      const merged = sanitizeNodeFtdRealtimeHeartbeat({
        data: syntheticHeartbeat,
        previous: prev,
        base,
        canonical,
        normEui: eui64,
        normNode: nodeId,
      });

      const ts = normalizeTimestamp(merged.ts_ms ?? merged.timestamp ?? merged.last_seen_at);
      const status = normalizeAckStatus(merged.ack_code || merged.status, 'H1');
      lastSeenMap.set(canonical, {
        ...merged,
        status,
        ack_code: status,
        heatmap_status: normalizeHeatmapStatus(status, prev.heatmap_status, 'H1'),
        timestamp: Number.isFinite(ts) ? ts : Date.now(),
      });

      completeLiveHeartbeatUpdate(canonical, lastSeenMap.get(canonical), [eui64, nodeId]);
    } catch (err) {
      console.error('[snode_heartbeat_update] failed:', err, data);
    }
  });

  socket.on('otbr_self_heartbeat_update', (data) => {
    try {
      if (!data) return;

      const mergedOtbr = upsertOtbrRealtimeFeature({
        ...data,
        otbr_type: data.otbr_type || 'NODE_OTBR',
        online: data.online !== false,
        heartbeat:
          data.heartbeat ||
          data.last_self_heartbeat ||
          data.dataset?.last_self_heartbeat ||
          data.self_heartbeat ||
          {},
        last_self_heartbeat:
          data.heartbeat ||
          data.last_self_heartbeat ||
          data.dataset?.last_self_heartbeat ||
          data.self_heartbeat ||
          {},
        last_seen_at: data.last_seen_at || new Date().toISOString(),
      });

      if (mergedOtbr) {
        completeNodeOtbrLiveUpdate(mergedOtbr, mergedOtbr.otbr_id, mergedOtbr.eui64);
      }
    } catch (err) {
      console.error('[otbr_self_heartbeat_update] failed:', err, data);
    }
  });

  const streetViewOpened = {};

  socket.on('findme', (data) => {
    const rawId = (data.eui64 || data.node_id || 'UNKNOWN').toString();
    const idNorm = normalizeId(rawId);

    const lat = parseFloat(data.lat);
    const lon = parseFloat(data.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

    findmeGeoJSON.features = [{
      type: 'Feature',
      id: `findme-${idNorm}`,
      properties: { id: idNorm, fallback: !!data._fallback },
      geometry: { type: 'Point', coordinates: [lon, lat] },
    }];

    setSourceData('findme', findmeGeoJSON);

    const map = getMap();
    map?.flyTo({ center: [lon, lat], zoom: 17 });

    if (!streetViewOpened[idNorm]) {
      window.open(
        `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`,
        '_blank'
      );
      streetViewOpened[idNorm] = true;
    }
  });
}

// =====================================================
// LAST-SEEN TICKER + HALO PULSE
// =====================================================
let lastSeenTickerStarted = false;

export function startLastSeenTicker() {
  if (lastSeenTickerStarted) return;
  lastSeenTickerStarted = true;

  setInterval(() => {
    const els = document.querySelectorAll('.time-ago[data-ts]');
    if (!els.length) return;

    const now = Date.now();
    const formatTimeAgoFn = window._formatTimeAgoForPopup || formatTimeAgo;
    const formatExactLocalFn = window._formatExactLocalForPopup || formatExactLocal;

    els.forEach((el) => {
      const tsStr = el.getAttribute('data-ts');
      if (!tsStr) return;

      const ts = Number(tsStr);
      if (!Number.isFinite(ts) || ts <= 0) return;

      const text = formatTimeAgoFn ? formatTimeAgoFn(ts, now) : '';
      if (text) el.textContent = text;

      if (formatExactLocalFn) {
        el.title = formatExactLocalFn(ts);
      }
    });
  }, 10000);
}

let pulseDir = 1;
let pulseScale = 1.0;
let haloPulseInterval = null;

function safeHasLayer(map, layerId) {
  if (!map || map._removed || typeof map.getLayer !== 'function') return false;

  try {
    return !!map.getLayer(layerId);
  } catch {
    return false;
  }
}

export function stopGlobalHaloPulse() {
  if (!haloPulseInterval) return;

  clearInterval(haloPulseInterval);
  haloPulseInterval = null;
}

export function startGlobalHaloPulse() {
  if (haloPulseInterval) return;

  haloPulseInterval = setInterval(() => {
    const map = getMap();
    if (!map || map._removed || typeof map.setPaintProperty !== 'function') return;

    const hasLayer =
      safeHasLayer(map, 'nodes-halo') ||
      safeHasLayer(map, 'otbr-halo') ||
      safeHasLayer(map, 'lantern-halo');

    if (!hasLayer) return;

    const step = 0.10;
    const minScale = 0.65;
    const maxScale = 1.0;

    pulseScale += step * pulseDir;
    if (pulseScale >= maxScale) pulseDir = -1;
    if (pulseScale <= minScale) pulseDir = 1;

    // Pulse opacity only. Radius remains zoom-responsive from the layer paint expression.
    const opacity = 0.16 + (pulseScale * 0.16);

    try {
      if (safeHasLayer(map, 'nodes-halo')) {
        map.setPaintProperty('nodes-halo', 'circle-opacity', opacity);
      }
      if (safeHasLayer(map, 'otbr-halo')) {
        map.setPaintProperty('otbr-halo', 'circle-opacity', Math.max(0.10, opacity - 0.04));
      }
      if (safeHasLayer(map, 'lantern-halo')) {
        map.setPaintProperty('lantern-halo', 'circle-opacity', opacity);
      }
    } catch {
      // Style reload race; safe to ignore.
    }
  }, 350);
}
