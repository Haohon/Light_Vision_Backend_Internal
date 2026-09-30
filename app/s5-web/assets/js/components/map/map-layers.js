// map-layers.js - Mapbox sources, layers, popups, Parlimen

import {
  getMap,
  nodesGeoJSON,
  otbrGeoJSON,
  findmeGeoJSON,
  statusColor,
  currentFilters,
  refreshLegendCounts,
  formatTimeAgo,
  formatExactLocal,
  normalizeId
} from './map-core.js';
import { getApiBase } from '../../config.js';
import {
  fetchResolvedActiveProfile,
  fetchPopupProfileSummary,
  getHeartbeatActiveProfile,
  hydratePopupProfile,
  normalizePopupEui64,
  renderProfileUnavailable,
  renderPopupProfileTable,
} from '../../utils/time-profile-popup.js';
import {
  enrichNodeFeaturesWithInventory,
  hydrateInventoryBindings,
  installPoleArmOverlayLayers,
  refreshPoleVizSource,
  setPoleArmOverlayFilter,
} from './map-pole-viz.js';

const API_BASE = getApiBase();
let currentNodePopupIdentity = null;

function normalizePopupBool(value) {
  return value === true || value === 'true' || value === 1 || value === '1';
}

async function hydrateOpenNodeProfile(identity = {}) {
  const eui64 = normalizePopupEui64(identity.eui64);
  if (!eui64 && !identity.lanternId && !identity.nodeId) return;
  const activeProfile = Number.isInteger(identity.activeProfile) ? identity.activeProfile : null;

  const popupIdentity = {
    eui64,
    lanternId: identity.lanternId || '',
    nodeId: identity.nodeId || '',
    groupId: identity.groupId || '',
    activeProfile,
  };
  currentNodePopupIdentity = popupIdentity;

  try {
    const summary = activeProfile !== null
      ? await fetchResolvedActiveProfile(API_BASE, {
        ...popupIdentity,
        active_profile: activeProfile,
        preferredScope: popupIdentity.groupId ? 'group_id' : 'eui64',
      })
      : await fetchPopupProfileSummary(API_BASE, popupIdentity);
    if (currentNodePopupIdentity !== popupIdentity) return;
    hydratePopupProfile(currentPopup?.getElement?.() || document, summary, 'node-popup-table node-popup-profile-table');
  } catch (err) {
    if (currentNodePopupIdentity !== popupIdentity) return;
    console.warn('[Network Popup] profile hydration failed:', err.message);
    const tableTarget = currentPopup?.getElement?.()?.querySelector('[data-popup-profile-table]');
    if (tableTarget) tableTarget.innerHTML = renderProfileUnavailable(err.message);
  }
}

function profileUpdateMatches(identity = {}, detail = {}) {
  const eui64 = normalizePopupEui64(identity.eui64);
  const eventEui = normalizePopupEui64(detail.eui64);
  if (eui64 && eventEui && eui64 === eventEui) return true;
  if (identity.lanternId && detail.lantern_id && String(identity.lanternId).toUpperCase() === String(detail.lantern_id).toUpperCase()) return true;
  if (identity.groupId && detail.group_id && String(identity.groupId).toUpperCase() === String(detail.group_id).toUpperCase()) return true;
  return false;
}

window.addEventListener('s5:time-profile-updated', (event) => {
  if (currentNodePopupIdentity && profileUpdateMatches(currentNodePopupIdentity, event.detail || {})) {
    hydrateOpenNodeProfile(currentNodePopupIdentity);
  }
});

function currentNodePopupIdentityIds() {
  if (!currentNodePopupIdentity) return [];
  return [
    currentNodePopupIdentity.eui64,
    currentNodePopupIdentity.nodeId,
    currentNodePopupIdentity.lanternId,
  ].map((id) => normalizeId(id)).filter(Boolean);
}

function heartbeatMatchesOpenNodePopup(detail = {}) {
  const popupIds = currentNodePopupIdentityIds();
  if (!popupIds.length) return false;

  const eventIds = [
    detail.canonical,
    detail.eui64,
    detail.node_id,
    detail.heartbeat?.id,
    detail.heartbeat?.eui64,
    detail.heartbeat?.node_id,
    ...(Array.isArray(detail.aliases) ? detail.aliases : []),
  ].map((id) => normalizeId(id)).filter(Boolean);

  return popupIds.some((id) => eventIds.includes(id));
}

function normalizePopupTimestamp(raw) {
  if (raw == null || raw === '') return NaN;

  if (typeof raw === 'number') {
    return raw > 1e12 ? raw : Math.round(raw * 1000);
  }

  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return NaN;

    if (/^\d+$/.test(text)) {
      const n = Number(text);
      return n > 1e12 ? n : Math.round(n * 1000);
    }

    const parsed = Date.parse(text);
    return Number.isNaN(parsed) ? NaN : parsed;
  }

  return NaN;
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

function formatPopupNumber(value, decimals = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  return n.toFixed(decimals);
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


function normalizeStatusCounts24h(raw) {
  if (raw == null || raw === '') return null;

  let counts = raw;
  if (typeof counts === 'string') {
    const text = counts.trim();
    if (!text || text === '[object Object]') return null;
    try {
      counts = JSON.parse(text);
    } catch (e) {
      console.warn('[map-layers] failed to parse status_counts_24h JSON:', e, raw);
      return null;
    }
  }

  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) {
    return null;
  }

  const normalized = {
    H1: 0,
    H2: 0,
    H3: 0,
    H4: 0,
    E1: 0,
    E2: 0,
    E3: 0,
    E4: 0,
    NO1: 0,
    NO2: 0,
    NO3: 0,
  };

  for (const [key, value] of Object.entries(counts)) {
    if (key === 'window_label' || key === 'label') {
      normalized.window_label = value;
      continue;
    }

    const status = normalizeAckStatus(key, null);
    if (!status || status === 'Offline' || !(status in normalized)) {
      continue;
    }

    const n = Number(value);
    normalized[status] += Number.isFinite(n) ? n : 0;
  }

  if (!normalized.window_label && counts.window_label) {
    normalized.window_label = counts.window_label;
  }

  return normalized;
}

function resolveStatusCounts24h(...candidates) {
  for (const candidate of candidates) {
    const normalized = normalizeStatusCounts24h(candidate);
    if (normalized) return normalized;
  }
  return null;
}


// ---------------------------------------------------------------------------
// Popup-only latest heartbeat lookup
// ---------------------------------------------------------------------------
// NODE_OTBR markers are rendered from the `otbrs` source, while 24h ACK counts
// normally come from the latest-heartbeats node cache. This lazy lookup lets the
// NODE_OTBR popup pull the same status_counts_24h object used by NODE_FTD.
const LATEST_HEARTBEATS_POPUP_ENDPOINTS = [
  '/api/devices/latest-heartbeats',
  '/api/devices/latest-heartbeat',
  '/api/latest-heartbeats',
];

let latestHeartbeatPopupCache = {
  ts: 0,
  data: null,
  promise: null,
  workingEndpoint: null,
};

function normalizeIdentityForLookup(raw) {
  if (raw == null || raw === '') return null;
  return String(raw).trim().replace(/^0x/i, '').toUpperCase();
}

function addIdentityCandidate(set, raw) {
  const normalized = normalizeIdentityForLookup(raw);
  if (!normalized) return;
  set.add(normalized);

  // Also keep a separator-free form so OTBR-876164, otbr_876164 and otbr876164
  // can match the same payload when different APIs format IDs differently.
  const compact = normalized.replace(/[^0-9A-Z]/g, '');
  if (compact) set.add(compact);
}

function buildPopupIdentityCandidates(props = {}) {
  const ids = new Set();
  addIdentityCandidate(ids, props.id);
  addIdentityCandidate(ids, props.eui64);
  addIdentityCandidate(ids, props.node_id);
  addIdentityCandidate(ids, props.otbr_id);

  const eui = normalizeIdentityForLookup(props.eui64 || props.node_id || props.id);
  if (eui && eui.length >= 6) {
    const suffix = eui.slice(-6);
    addIdentityCandidate(ids, `otbr-${suffix}`);
    addIdentityCandidate(ids, `OTBR-${suffix}`);
  }

  return ids;
}

function heartbeatPayloadMatchesIdentity(payload, candidates) {
  if (!payload || typeof payload !== 'object' || !candidates || !candidates.size) {
    return false;
  }

  const values = [
    payload.id,
    payload.eui64,
    payload.node_id,
    payload.otbr_id,
    payload.gateway_id,
    payload.source_id,
  ];

  if (Array.isArray(payload.aliases)) {
    values.push(...payload.aliases);
  }

  return values.some((value) => {
    const normalized = normalizeIdentityForLookup(value);
    if (!normalized) return false;
    const compact = normalized.replace(/[^0-9A-Z]/g, '');
    return candidates.has(normalized) || candidates.has(compact);
  });
}

async function fetchLatestHeartbeatSnapshotForPopup(force = false) {
  const now = Date.now();
  if (!force && latestHeartbeatPopupCache.data && (now - latestHeartbeatPopupCache.ts) < 10000) {
    return latestHeartbeatPopupCache.data;
  }

  if (latestHeartbeatPopupCache.promise) {
    return latestHeartbeatPopupCache.promise;
  }

  const endpoints = latestHeartbeatPopupCache.workingEndpoint
    ? [
        latestHeartbeatPopupCache.workingEndpoint,
        ...LATEST_HEARTBEATS_POPUP_ENDPOINTS.filter((url) => url !== latestHeartbeatPopupCache.workingEndpoint),
      ]
    : LATEST_HEARTBEATS_POPUP_ENDPOINTS;

  latestHeartbeatPopupCache.promise = (async () => {
    for (const endpoint of endpoints) {
      try {
        const res = await fetch(endpoint, { cache: 'no-store' });
        if (!res.ok) continue;

        const data = await res.json();
        if (!data || typeof data !== 'object') continue;

        latestHeartbeatPopupCache = {
          ts: Date.now(),
          data,
          promise: null,
          workingEndpoint: endpoint,
        };
        return data;
      } catch (err) {
        console.warn('[map-layers] latest heartbeat popup lookup failed:', endpoint, err);
      }
    }

    latestHeartbeatPopupCache.promise = null;
    return null;
  })();

  return latestHeartbeatPopupCache.promise;
}

function findLatestHeartbeatPayloadForPopup(snapshot, props = {}) {
  if (!snapshot || typeof snapshot !== 'object') return null;

  const candidates = buildPopupIdentityCandidates(props);
  if (!candidates.size) return null;

  // Direct key lookup first.
  for (const [key, payload] of Object.entries(snapshot)) {
    const normalizedKey = normalizeIdentityForLookup(key);
    const compactKey = normalizedKey ? normalizedKey.replace(/[^0-9A-Z]/g, '') : null;
    if ((normalizedKey && candidates.has(normalizedKey)) || (compactKey && candidates.has(compactKey))) {
      return payload;
    }
  }

  // Payload identity lookup second.
  for (const payload of Object.values(snapshot)) {
    if (heartbeatPayloadMatchesIdentity(payload, candidates)) {
      return payload;
    }
  }

  return null;
}

async function enrichNodeOtbrPopupPropsWithHeartbeatCounts(nodePopupProps) {
  if (!nodePopupProps || typeof nodePopupProps !== 'object') return nodePopupProps;

  const existingCounts = resolveStatusCounts24h(nodePopupProps.status_counts_24h);
  if (existingCounts) {
    nodePopupProps.status_counts_24h = existingCounts;
    return nodePopupProps;
  }

  const snapshot = await fetchLatestHeartbeatSnapshotForPopup(false);
  const hbPayload = findLatestHeartbeatPayloadForPopup(snapshot, nodePopupProps);
  const counts = resolveStatusCounts24h(
    hbPayload && hbPayload.status_counts_24h,
    hbPayload && hbPayload.statusCounts24h,
    hbPayload && hbPayload.ack_counts_24h,
    hbPayload && hbPayload.ackCounts24h,
    hbPayload && hbPayload.heartbeat_counts_24h,
    hbPayload && hbPayload.event_counts_24h,
    hbPayload && hbPayload.counts_24h
  );

  if (counts) {
    nodePopupProps.status_counts_24h = counts;
    nodePopupProps._status_counts_source = 'latest-heartbeats';
  }

  return nodePopupProps;
}


const HEATMAP_STATUS_CODES = new Set(['H1', 'H2', 'E1', 'E2', 'E3', 'E4', 'H3', 'H4']);
const NORMAL_OPERATION_STATUS_CODES = new Set(['NO1', 'NO2', 'NO3']);

function isNormalOperationStatus(status) {
  return NORMAL_OPERATION_STATUS_CODES.has(String(status || '').trim().toUpperCase());
}

function normalizeHeatmapStatus(raw, previousHeatmapStatus = null, fallback = 'H1') {
  const status = normalizeAckStatus(raw, fallback);

  // NO1/NO2/NO3 are operational lamp-state events. They should be shown in
  // marker/popup/legend, but must not create or recolor the network heatmap.
  // Preserve the previous heatmap class when available; otherwise use healthy H1.
  if (isNormalOperationStatus(status)) {
    const previous = normalizeAckStatus(previousHeatmapStatus, fallback);
    return HEATMAP_STATUS_CODES.has(previous) ? previous : fallback;
  }

  if (status === 'Offline') return 'Offline';
  return HEATMAP_STATUS_CODES.has(status) ? status : fallback;
}

function deriveLampStateFromNodeLogic({
  isOnline,
  status,
  ackCode,
  lampState,
  brightness,
  pwr,
  powerW,
  vrms,
  irms,
  zcd,
  ac_present,
  mains_present,
  t_on,
  t_off,
}) {
  return deriveLanternOperationalState({
    isOnline,
    status,
    ackCode,
    lampState,
    brightness,
    pwr,
    powerW,
    vrms,
    irms,
    zcd,
    ac_present,
    mains_present,
    t_on,
    t_off,
  }).lamp_state;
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
  const text = String(value).trim();
  const match = text.match(/^(\d{1,2})(?::?(\d{2}))?$/);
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
  return start < end
    ? now >= start && now < end
    : now >= start || now < end;
}

function explicitMainsAvailable(values = {}) {
  const explicit = [
    values.ac_present,
    values.acPresent,
    values.mains_present,
    values.mainsAvailable,
    values.zcd,
    values.zcd_present,
    values.ZCD,
  ];

  for (const value of explicit) {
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

  const normalizedStatus = normalizeAckStatus(values.status || values.ackCode || '', null);
  const normalizedLampState = String(values.lampState || '').trim().toLowerCase();
  const explicitFault =
    normalizedStatus === 'E3' ||
    normalizedLampState === 'fault' ||
    Number(values.lantern_fault) === 1 ||
    String(values.lantern_status || '').trim().toUpperCase() === 'FAULTY';

  const pwrVal = values.pwr != null ? Number(values.pwr) : (values.powerW != null ? Number(values.powerW) : null);
  const irmsVal = values.irms != null ? Number(values.irms) : null;
  const hasPowerReading = Number.isFinite(pwrVal);
  const hasCurrentReading = Number.isFinite(irmsVal);
  const isLampOn = hasPowerReading && pwrVal > 10;
  const expectedLampOn = values.expected_lamp_on ??
    expectedLampOnFromProfile({ t_on: values.t_on, t_off: values.t_off });
  const mainsAvailable = explicitMainsAvailable(values);
  const measurementValidForFault =
    expectedLampOn === true &&
    mainsAvailable === true &&
    hasPowerReading &&
    hasCurrentReading;

  let faultReason = explicitFault ? 'explicit_fault' : null;
  let isFaulty = explicitFault;

  if (!isFaulty && expectedLampOn === true && !isLampOn) {
    if (mainsAvailable === false) {
      faultReason = 'power_unavailable';
    } else if (!measurementValidForFault) {
      faultReason = 'measurement_unknown';
    } else if (irmsVal < 0.02) {
      isFaulty = true;
      faultReason = 'lamp_fault_no_power';
    }
  }

  const isDaylightBurner = expectedLampOn === false && isLampOn;
  const lampState = isFaulty ? 'fault' : (hasPowerReading ? (isLampOn ? 'on' : 'off') : 'unknown');

  return {
    lamp_state: lampState,
    is_lamp_on: isLampOn,
    expected_lamp_on: expectedLampOn,
    mains_available: mainsAvailable,
    measurement_valid_for_fault: measurementValidForFault,
    is_daylight_burner: isDaylightBurner,
    lantern_fault_reason: faultReason,
    isFaultyLantern: isFaulty,
    lantern_status: isFaulty ? 'FAULTY' : 'HEALTHY',
  };
}
function heatmapColorExpression(statusExpression) {
  return [
    'match', statusExpression,
    'H1', '#3b82f6',
    'H2', '#f51212',
    'E1', '#f59e0b',
    'E2', '#475569',
    'E3', '#9333ea',
    'E4', '#f97316',
    'H3', '#14b8a6',
    'H4', '#db2777',
    '#6b7280'
  ];
}


function normalizeFeatureStatusForHeatmap(feature) {
  if (!feature || !feature.properties) return feature;
  const props = feature.properties;
  const online = normalizePopupBool(props.is_online) || normalizePopupBool(props.alive) || normalizePopupBool(props.online);
  const fallback = online ? 'H1' : 'Offline';
  const status = normalizeAckStatus(props.derived_status || props.ack_code || props.hb_code || props.status || props.status_code, fallback);
  const previousHeatmapStatus = props.heatmap_status || props.previous_heatmap_status || null;
  const heatmapStatus = normalizeHeatmapStatus(status, previousHeatmapStatus, online ? 'H1' : 'Offline');

  props.status = status;
  props.ack_code = status;
  props.hb_code = status;
  props.derived_status = online ? status : 'Offline';
  props.heatmap_status = online ? heatmapStatus : 'Offline';
  props.is_online = online;
  return feature;
}


function parseNodeOtbrSelfHeartbeatFromProps(props = {}) {
  const dataset = safeJsonObject(props.dataset) || props.dataset || {};
  const hb =
    safeJsonObject(props.last_self_heartbeat) ||
    safeJsonObject(dataset.last_self_heartbeat) ||
    props.last_self_heartbeat ||
    dataset.last_self_heartbeat ||
    null;

  if (!hb || typeof hb !== 'object') return {};

  const metrics = normalizeNodeOtbrElectricalMetrics(hb);
  const vrms = metrics.vrms;
  const irms = metrics.irms;
  const pwr  = metrics.pwr;
  const pf   = metrics.pf;
  const ts = normalizePopupTimestamp(
    hb.ts_ms ||
    hb.timestamp_ms ||
    props.last_self_heartbeat_at ||
    dataset.last_self_heartbeat_at ||
    props.last_seen_at ||
    props.updatedAt ||
    props.updated_at
  );

  const brightness = hb.brightness != null ? Number(hb.brightness) : null;
  const ackStatus = normalizeAckStatus(hb.ack_code ?? hb.status, null);
  const isOnline =
    normalizePopupBool(props.is_online) ||
    normalizePopupBool(props.alive) ||
    normalizePopupBool(props.online) ||
    String(props.status || '').toLowerCase() === 'online';

  const operationalState = deriveLanternOperationalState({
    isOnline,
    status: ackStatus,
    ackCode: ackStatus,
    brightness,
    pwr,
    powerW: pwr,
    vrms,
    irms,
    zcd: hb.zcd,
    ac_present: hb.ac_present,
    mains_present: hb.mains_present,
    t_on: props.t_on,
    t_off: props.t_off,
    lampState: hb.lamp_state,
    lantern_fault: hb.lantern_fault,
    lantern_status: hb.lantern_status,
  });

  return {
    raw: hb.raw ?? null,
    ack_code: ackStatus,
    status: ackStatus,
    hb_code: ackStatus,
    derived_status: ackStatus,
    heatmap_status: normalizeHeatmapStatus(ackStatus, hb.heatmap_status, 'H1'),
    ts: Number.isFinite(ts) ? ts : null,
    reported_time: hb.timestamp ?? props.reported_time ?? props.time_stamp ?? null,
    time_stamp: hb.timestamp ?? props.time_stamp ?? null,
    gps_status: hb.gps_status ?? null,
    node_status: hb.node_status ?? null,
    control_profile: hb.control_profile ?? null,
    v5dc_mv: hb.v5dc_mv != null ? Number(hb.v5dc_mv) : null,
    vrms: Number.isFinite(vrms) ? vrms : null,
    irms: Number.isFinite(irms) ? irms : null,
    pwr: Number.isFinite(pwr) ? pwr : null,
    powerW: Number.isFinite(pwr) ? pwr : null,
    pf: Number.isFinite(pf) ? pf : null,
    brightness: Number.isFinite(brightness) ? brightness : null,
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
    lantern_fault_code: hb.lantern_fault_code ?? props.lantern_fault_code ?? null,
    lantern_fault_label: hb.lantern_fault_label ?? props.lantern_fault_label ?? null,
    lantern_fault_status: hb.lantern_fault_status ?? props.lantern_fault_status ?? null,
    lantern_expected_pwm: hb.lantern_expected_pwm ?? props.lantern_expected_pwm ?? null,
    lantern_expected_state: hb.lantern_expected_state ?? props.lantern_expected_state ?? null,
    lantern_actual_state: hb.lantern_actual_state ?? props.lantern_actual_state ?? null,
    availability_status: hb.availability_status ?? props.availability_status ?? null,
    mains_status: hb.mains_status ?? props.mains_status ?? null,
    power_loss_status: hb.power_loss_status ?? props.power_loss_status ?? null,
    power_loss_reason: hb.power_loss_reason ?? props.power_loss_reason ?? null,
    blackout_status: hb.blackout_status ?? props.blackout_status ?? null,
    blackout_group_id: hb.blackout_group_id ?? props.blackout_group_id ?? null,
    blackout_incident_id: hb.blackout_incident_id ?? props.blackout_incident_id ?? null,
    status_counts_24h: resolveStatusCounts24h(
      hb.status_counts_24h,
      hb.statusCounts24h,
      hb.ack_counts_24h,
      props.status_counts_24h,
      dataset.status_counts_24h
    ),
  };
}

function findNodeFeaturePropsByIdentity(...ids) {
  const wanted = new Set(
    ids
      .map((id) => normalizeId(id))
      .filter(Boolean)
  );

  if (!wanted.size) return null;

  const match = (nodesGeoJSON.features || []).find((feature) => {
    const props = feature?.properties || {};
    return [props.id, props.eui64, props.node_id, props.otbr_id]
      .map((id) => normalizeId(id))
      .filter(Boolean)
      .some((id) => wanted.has(id));
  });

  return match?.properties ? JSON.parse(JSON.stringify(match.properties)) : null;
}

function buildNodeOtbrNodePopupProps(otbrProps = {}) {
  const eui64 = normalizeId(otbrProps.eui64 || otbrProps.id || '');
  const nodeProps = findNodeFeaturePropsByIdentity(eui64, otbrProps.eui64, otbrProps.id, otbrProps.otbr_id) || {};
  const selfHb = parseNodeOtbrSelfHeartbeatFromProps(otbrProps);
  const otbrDataset = safeJsonObject(otbrProps.dataset) || otbrProps.dataset || {};
  const rawSelfHb =
    safeJsonObject(otbrProps.last_self_heartbeat) ||
    safeJsonObject(otbrDataset.last_self_heartbeat) ||
    otbrProps.last_self_heartbeat ||
    otbrDataset.last_self_heartbeat ||
    null;
  const nodeHeartbeatTs = normalizePopupTimestamp(
    nodeProps.ts ||
    nodeProps.ts_ms ||
    nodeProps.timestamp ||
    nodeProps.updated_at ||
    nodeProps.created_at ||
    nodeProps.time_stamp ||
    nodeProps.last_seen ||
    nodeProps.last_seen_at
  );
  const selfHeartbeatTs = normalizePopupTimestamp(
    selfHb.ts ||
    selfHb.ts_ms ||
    selfHb.timestamp ||
    selfHb.updated_at ||
    selfHb.created_at ||
    selfHb.time_stamp ||
    selfHb.last_seen ||
    selfHb.last_seen_at ||
    otbrProps.last_self_heartbeat_at ||
    otbrDataset.last_self_heartbeat_at
  );
  const freshestHeartbeatProps =
    Number.isFinite(nodeHeartbeatTs) &&
    (!Number.isFinite(selfHeartbeatTs) || nodeHeartbeatTs >= selfHeartbeatTs)
      ? { ...selfHb, ...nodeProps }
      : { ...nodeProps, ...selfHb };

  const statusCounts24h = resolveStatusCounts24h(
    selfHb.status_counts_24h,
    nodeProps.status_counts_24h,
    nodeProps.statusCounts24h,
    otbrProps.status_counts_24h,
    otbrProps.statusCounts24h,
    otbrProps.ack_counts_24h,
    otbrDataset.status_counts_24h,
    otbrDataset.statusCounts24h,
    rawSelfHb && rawSelfHb.status_counts_24h,
    rawSelfHb && rawSelfHb.statusCounts24h,
    rawSelfHb && rawSelfHb.ack_counts_24h
  );

  const merged = {
    ...otbrProps,
    ...freshestHeartbeatProps,

    id: nodeProps.id || eui64 || otbrProps.id || otbrProps.otbr_id || '-',
    eui64: nodeProps.eui64 || eui64 || otbrProps.eui64 || null,
    node_id: nodeProps.node_id || eui64 || otbrProps.eui64 || null,
    node_class: 'NODE_OTBR',
    is_node_otbr: true,

    otbr_id: otbrProps.otbr_id || nodeProps.otbr_id || '-',
    group: nodeProps.group ?? otbrProps.group ?? '-',

    status:
      freshestHeartbeatProps.status ||
      freshestHeartbeatProps.ack_code ||
      otbrProps.ack_code ||
      otbrProps.status ||
      (normalizePopupBool(otbrProps.alive) ? 'H1' : 'Offline'),
    ack_code:
      freshestHeartbeatProps.ack_code ||
      freshestHeartbeatProps.status ||
      otbrProps.ack_code ||
      (normalizePopupBool(otbrProps.alive) ? 'H1' : 'Offline'),
    derived_status:
      freshestHeartbeatProps.derived_status ||
      freshestHeartbeatProps.status ||
      freshestHeartbeatProps.ack_code ||
      otbrProps.ack_code ||
      (normalizePopupBool(otbrProps.alive) ? 'H1' : 'Offline'),
    hb_code:
      freshestHeartbeatProps.hb_code ||
      freshestHeartbeatProps.ack_code ||
      freshestHeartbeatProps.status ||
      otbrProps.ack_code ||
      (normalizePopupBool(otbrProps.alive) ? 'H1' : 'Offline'),

    heatmap_status: normalizeHeatmapStatus(
      freshestHeartbeatProps.heatmap_status ||
      freshestHeartbeatProps.derived_status ||
      freshestHeartbeatProps.ack_code ||
      otbrProps.ack_code ||
      otbrProps.status,
      freshestHeartbeatProps.heatmap_status || otbrProps.heatmap_status,
      normalizePopupBool(otbrProps.alive) ? 'H1' : 'Offline'
    ),

    is_online:
      nodeProps.is_online ??
      normalizePopupBool(otbrProps.alive) ??
      normalizePopupBool(otbrProps.online),

    lantern_status:
      freshestHeartbeatProps.lantern_status ||
      (normalizePopupBool(otbrProps.alive) ? 'HEALTHY' : 'UNKNOWN'),
    lantern_fault: freshestHeartbeatProps.lantern_fault ?? 0,
    isFaultyLantern:
      freshestHeartbeatProps.isFaultyLantern === true ||
      freshestHeartbeatProps.lantern_fault === 1,

    // Required by the ACK-code summary table in the node-style popup.
    // Network View NODE_OTBR clicks come from the `otbrs` source, so this
    // must be copied explicitly from node cache / OTBR dataset / self heartbeat.
    status_counts_24h: statusCounts24h,
  };

  const nodeOtbrPopupStatus = normalizeAckStatus(
    merged.derived_status || merged.status || merged.ack_code || merged.hb_code,
    normalizePopupBool(merged.is_online) ? 'H1' : 'Offline'
  );
  merged.status = nodeOtbrPopupStatus;
  merged.ack_code = nodeOtbrPopupStatus;
  merged.hb_code = nodeOtbrPopupStatus;
  merged.derived_status = normalizePopupBool(merged.is_online) ? nodeOtbrPopupStatus : 'Offline';

  const ts = normalizePopupTimestamp(
    Math.max(
      Number.isFinite(nodeHeartbeatTs) ? nodeHeartbeatTs : 0,
      Number.isFinite(selfHeartbeatTs) ? selfHeartbeatTs : 0
    ) ||
    merged.ts ||
    merged.ts_ms ||
    merged.timestamp ||
    merged.updated_at ||
    merged.created_at ||
    merged.time_stamp ||
    merged.last_seen ||
    merged.last_seen_at ||
    otbrProps.updatedAt
  );

  merged.ts = Number.isFinite(ts) ? ts : null;
  merged.pf = merged.pf != null ? Number(merged.pf) : null;

  const now = Date.now();
  merged.timeAgoText = merged.ts ? formatTimeAgo(merged.ts, now) : '-';
  merged.exactLocal = merged.ts ? formatExactLocal(merged.ts) : '';

  return merged;
}

// ---------- Popup builders ----------
export function buildNodePopupHTML(props) {
  const rawEui = props.eui64 || '';
  const eui64 = rawEui ? String(rawEui).trim().replace(/^0x/i, '').toUpperCase() : '-';

  const rawNode = props.node_id || '';
  const nodeId = rawNode
    ? String(rawNode).trim().replace(/^0x/i, '').toUpperCase().padStart(4, '0')
    : '-';

  const primaryId =
    (eui64 !== '-' ? eui64 : null) ||
    (nodeId !== '-' ? nodeId : null) ||
    (props.id || '-');

  const otbrId = props.otbr_id || props.otbr || '-';
  const groupId = props.group ?? '-';
  const lanternId = props.lantern_id || props.lanternId || '';
  const parlimen = props.parlimen || props.parliament || '-';
  const poleId = props.pole_id || props.poleId || '-';
  const armSlot = props.arm_slot || props.armSlot || '-';
  const nodeClass = props.node_class || props.nodeClass || (props.is_node_otbr ? 'NODE_OTBR' : 'NODE_FTD');

  const status = props.derived_status || props.status || 'H1';
  const timeAgoText = props.ts ? props.timeAgoText || '' : '-';
  const exactLocal = props.ts ? props.exactLocal || '' : '';
  const brightness = (props.brightness == null) ? '-' : `${props.brightness}%`;
  const voltageText = formatPopupNumber(props.vrms, 2);
  const currentText = formatPopupNumber(props.irms, 3);
  const powerText = formatPopupNumber(props.pwr ?? props.powerW, 2);
  const pfText = formatPopupNumber(props.pf, 3);
  const heartbeatProfile = getHeartbeatActiveProfile(props);
  const activeProfile = heartbeatProfile.activeProfile ?? props.active_profile ?? '-';

  const lanternStatusRaw = props.lantern_status || 'UNKNOWN';
  const isFaulty =
    props.isFaultyLantern === true ||
    props.lantern_fault === 1 ||
    props.lantern_fault === '1';

  const lanternLabel = isFaulty ? 'FAULTY' : lanternStatusRaw;
  const lanternColor = isFaulty
    ? '#b91c1c'
    : (lanternStatusRaw === 'HEALTHY' ? '#16a34a' : '#6b7280');

  const counts = normalizeStatusCounts24h(props.status_counts_24h);
  const statusHistoryAvailable = Boolean(counts);

  const h1 = counts?.H1 ?? 0;
  const h2 = counts?.H2 ?? 0;
  const h3 = counts?.H3 ?? 0;
  const h4 = counts?.H4 ?? 0;
  const e1 = counts?.E1 ?? 0;
  const e2 = counts?.E2 ?? 0;
  const e3 = counts?.E3 ?? 0;
  const e4 = counts?.E4 ?? 0;
  const no1 = counts?.NO1 ?? 0;
  const no2 = counts?.NO2 ?? 0;
  const no3 = counts?.NO3 ?? 0;
  const windowLabel = statusHistoryAvailable
    ? (counts.window_label || 'Current 19:00–19:00 window')
    : 'Status history unavailable';
  const statusCountsRow = statusHistoryAvailable
    ? `
        <tr>
          <td>${h1}</td><td>${h2}</td><td>${h3}</td><td>${h4}</td>
          <td>${e1}</td><td>${e2}</td><td>${e3}</td><td>${e4}</td>
          <td>${no1}</td><td>${no2}</td><td>${no3}</td>
        </tr>`
    : `
        <tr>
          <td colspan="11">Status history unavailable</td>
        </tr>`;

  return `
  <div class="node-popup">
    
    <!-- HEADER -->
    <div class="node-popup-header">
      <div>
        <div class="primary-id">${primaryId}</div>
        <div class="subtext">
          Node ID: <strong>${nodeId}</strong><br>
          EUI-64: <strong>${eui64}</strong>
        </div>
      </div>

      <div class="node-popup-current-status" aria-label="Current status ${status}">
        <span class="status-dot" style="background:${statusColor(status)}"></span>
        <span class="status-text">${status}</span>
      </div>
    </div>

    <!-- GROUP / OTBR / LANTERN -->
    <div class="node-popup-section node-popup-section--identity">
    <div class="node-popup-section-title">Device Identity</div>
    <div class="node-popup-info">
      <div><span class="label">Group:</span> <strong>${groupId}</strong></div>
      <div><span class="label">Parlimen:</span> <strong>${parlimen}</strong></div>
      <div><span class="label">OTBR:</span> <strong>${otbrId}</strong></div>
      <div><span class="label">Pole ID:</span> <strong>${poleId}</strong></div>
      <div><span class="label">Arm:</span> <strong>${armSlot}</strong></div>
      <div><span class="label">Lantern ID:</span> <strong>${lanternId || '-'}</strong></div>
      <div><span class="label">Node Class:</span> <strong>${nodeClass}</strong></div>
      <div>
        <span class="label">Lantern:</span>
        <strong style="color:${lanternColor}">${lanternLabel}</strong>
      </div>
    </div>
    </div>

    <!-- METRICS TABLE -->
    <div class="node-popup-section node-popup-section--realtime">
    <div class="node-popup-section-title">Realtime Data</div>
    <div class="node-popup-table-wrap">
    <table class="node-popup-table">
      <thead>
        <tr>
          <th>Voltage (V)</th>
          <th>Current (A)</th>
          <th>Power (W)</th>
          <th>Power Factor</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>${voltageText}</td>
          <td>${currentText}</td>
          <td>${powerText}</td>
          <td>${pfText}</td>
        </tr>
      </tbody>
    </table>
    </div>
    </div>

    <!-- TIME PROFILE -->
    <div class="node-popup-section node-popup-section--profile">
      <div class="node-popup-section-title">Time Profile: <span data-popup-profile-index>${activeProfile}</span></div>
      <div data-popup-profile-meta></div>
      <div class="node-popup-table-wrap" data-popup-profile-table>
        ${renderPopupProfileTable({
          active_profile: activeProfile,
          profile: {
            t_on: props.t_on ? { time: props.t_on, d: props.d_on } : null,
            t1: props.t1 ? { time: props.t1, d: props.d1 } : null,
            t2: props.t2 ? { time: props.t2, d: props.d2 } : null,
            t3: props.t3 ? { time: props.t3, d: props.d3 } : null,
            t4: props.t4 ? { time: props.t4, d: props.d4 } : null,
            t5: props.t5 ? { time: props.t5, d: props.d5 } : null,
            t_off: props.t_off ? { time: props.t_off, d: props.d_off } : null,
          },
        }, 'node-popup-table node-popup-profile-table')}
      </div>
    </div>

    <!-- 24h STATUS SUMMARY TABLE -->
    <div class="node-popup-section node-popup-section--status">
    <div class="node-popup-status-label">${windowLabel}</div>
    <div class="node-popup-table-wrap">
    <table class="node-popup-status-table">
      <thead>
        <tr>
          <th>H1</th><th>H2</th><th>H3</th><th>H4</th>
          <th>E1</th><th>E2</th><th>E3</th><th>E4</th>
          <th>NO1</th><th>NO2</th><th>NO3</th>
        </tr>
      </thead>
      <tbody>
        ${statusCountsRow}
      </tbody>
    </table>
    </div>
    </div>

    <!-- LAST SEEN -->
    <div class="node-popup-section node-popup-section--lastseen">
    <div class="node-popup-lastseen">
      <span class="label">Last Seen:</span>
      <strong class="time-ago" data-node="${primaryId}" data-ts="${props.ts ?? ''}" title="${exactLocal}">
        ${timeAgoText}
      </strong>
    </div>
    </div>

    <!-- CONTROL -->
    <div class="node-popup-control">
      <button class="btn" onclick="window.controlNodeNested('${primaryId}', '${otbrId}')">
        <i data-lucide="lightbulb"></i> Control
      </button>
      <a class="btn node-popup-edit-profile" href="#/time-profile?${lanternId ? `lantern_id=${encodeURIComponent(lanternId)}` : `eui64=${encodeURIComponent(eui64 !== '-' ? eui64 : '')}`}">
        Edit Profile
      </a>
      <div class="stat"><span class="label">Time:</span> <strong>${props.reported_time ?? '-'}</strong></div>
    </div>

  </div>`;
}

export function buildOtbrPopupHTML(props) {
  const typeLabel =
    props.otbr_type === 'NODE_OTBR'
      ? 'Node-OTBR'
      : props.otbr_type === 'R5_OTBR'
        ? 'R5-OTBR'
        : props.otbr_type || '-';

  const statusLabel = props.alive ? 'Online' : 'Offline';
  const statusColor = props.alive ? '#10b981' : '#6b7280';

  return `
    <div class="network-otbr-popup">
      <div class="network-otbr-popup-header">
        <div>
          <span class="network-popup-eyebrow">Gateway</span>
          <strong>${typeLabel}</strong>
        </div>
        <span class="network-otbr-status" style="--otbr-status-color:${statusColor}">
          <span></span>${statusLabel}
        </span>
      </div>

      <div class="network-otbr-popup-grid">
        <div><span>OTBR ID</span><strong>${props.otbr_id ?? '-'}</strong></div>
        <div><span>EUI64</span><strong>${props.eui64 ?? '-'}</strong></div>
        <div><span>Pole ID</span><strong>${props.pole_id ?? props.poleId ?? '-'}</strong></div>
        <div><span>IP Address</span><strong>${props.ip ?? '-'}</strong></div>
        <div><span>Parlimen</span><strong>${props.parlimen ?? '-'}</strong></div>
        <div><span>Jalan</span><strong>${props.jalan ?? '-'}</strong></div>
      </div>
    </div>
  `;
}

// export function buildOtbrPopupHTML(props) {
//   return `
//     <div style="min-width:200px; font-family:system-ui,sans-serif;">
//       <strong>OTBR ID:</strong> ${props.otbr_id ?? '-'}<br>
//       <strong>Parlimen:</strong> ${props.parlimen ?? '-'}<br>
//       <strong>Jalan:</strong> ${props.jalan ?? 'Jalan Radin Bagus 3'}<br>
//       <span class="otbr-status" style="color:${props.alive ? 'green' : 'gray'}; font-weight:bold;">
//         ${props.alive ? '🟡 Online' : '🔘 Offline'}
//       </span>
//     </div>
//   `;
// }

// ---------- Features ----------
function normalizeNodeClassForFeature(value) {
  const raw = String(value || '').trim().replace(/_/g, '-').toLowerCase();
  if (['node-otbr', 'otbr', 'gateway', 'otbr-gateway'].includes(raw)) return 'NODE_OTBR';
  if (['node-ftd', 'ftd', 'snode', 'device'].includes(raw)) return 'NODE_FTD';
  if (['node-lte', 'lte', 'cat1', 'cat-1'].includes(raw)) return 'NODE_LTE';
  return null;
}

function isNodeFtdFeaturePayload(raw = {}, base = {}) {
  const cls = normalizeNodeClassForFeature(raw.node_class || raw.node_type || raw.marker_target || base.node_class);
  return cls === 'NODE_FTD' || raw.marker_target === 'node-ftd' || raw.update_scope === 'device';
}

export function buildNodeFeature(base, hb, isOnline, derivedStatus, ts) {
  const mergedRaw = {
    ...base,
    ...(hb || {}),
  };

  const isNodeFtd = isNodeFtdFeaturePayload(mergedRaw, base);
  const safeLanternId = isNodeFtd
    ? (base.lantern_id ?? base.lanternId ?? hb?.lantern_id ?? hb?.lanternId ?? null)
    : (mergedRaw.lantern_id ?? mergedRaw.lanternId ?? null);
  const safeNodeClass = isNodeFtd
    ? 'NODE_FTD'
    : (normalizeNodeClassForFeature(mergedRaw.node_class || mergedRaw.node_type) || mergedRaw.node_class || null);

  if (isNodeFtd) {
    mergedRaw.node_class = 'NODE_FTD';
    mergedRaw.node_type = 'NODE_FTD';
    mergedRaw.is_node_otbr = false;
    mergedRaw.otbr_type = 'NODE_FTD';
    mergedRaw.lantern_id = safeLanternId;
    mergedRaw.lanternId = safeLanternId;
  }

  const normalizedEui  = mergedRaw.eui64   ? normalizeId(mergedRaw.eui64)   : null;
  const normalizedNode = mergedRaw.node_id ? normalizeId(mergedRaw.node_id) : null;

  const primaryId = String(
    base.id || normalizedEui || normalizedNode || ''
  ).trim().toUpperCase();

  const hbCode = normalizeAckStatus(
    mergedRaw.status ||
    mergedRaw.ack_code ||
    mergedRaw.hb_code,
    'H1'
  );
  const normalizedDerivedStatus = isOnline
    ? normalizeAckStatus(derivedStatus || hbCode, hbCode)
    : 'Offline';
  const normalizedHeatmapStatus = isOnline
    ? normalizeHeatmapStatus(normalizedDerivedStatus, mergedRaw.heatmap_status, 'H1')
    : 'Offline';

  const brightnessVal = mergedRaw.brightness ?? null;
  const pwrVal        = mergedRaw.pwr ?? mergedRaw.powerW ?? null;
  const heartbeatProfile = getHeartbeatActiveProfile({
    ...mergedRaw,
    heartbeat_active_profile: mergedRaw.heartbeat_active_profile ?? mergedRaw.active_profile,
  });

  const lanternStatus = mergedRaw.lantern_status ?? null;
  const rawLanternFault =
    (typeof mergedRaw.lantern_fault === 'number')
      ? mergedRaw.lantern_fault
      : null;

  const backendFaultyLantern =
    rawLanternFault === 1 ||
    lanternStatus === 'FAULTY';

  const operationalState = deriveLanternOperationalState({
    isOnline,
    status: normalizedDerivedStatus || hbCode,
    ackCode: hbCode,
    lampState: mergedRaw.lamp_state,
    brightness: brightnessVal,
    pwr: pwrVal,
    powerW: mergedRaw.powerW,
    vrms: mergedRaw.vrms,
    irms: mergedRaw.irms,
    zcd: mergedRaw.zcd,
    ac_present: mergedRaw.ac_present,
    mains_present: mergedRaw.mains_present,
    t_on: mergedRaw.t_on,
    t_off: mergedRaw.t_off,
    lantern_fault: rawLanternFault,
    lantern_status: lanternStatus,
  });
  const lampState = operationalState.lamp_state;
  const isFaultyLantern = backendFaultyLantern || operationalState.isFaultyLantern;

  const timeAgoText = Number.isFinite(ts) ? formatTimeAgo(ts) : '-';
  const exactLocal  = Number.isFinite(ts) ? formatExactLocal(ts) : '';

  const statusCounts24h = resolveStatusCounts24h(
    hb && hb.status_counts_24h,
    hb && hb.statusCounts24h,
    hb && hb.ack_counts_24h,
    base && base.status_counts_24h,
    base && base.statusCounts24h,
    base && base.ack_counts_24h,
    mergedRaw.status_counts_24h,
    mergedRaw.statusCounts24h,
    mergedRaw.ack_counts_24h
  );


  return {
    type: 'Feature',
    id: primaryId,   
    properties: {
      ...mergedRaw,

      id: primaryId,
      eui64:   normalizedEui,
      node_id: normalizedNode,
      node_class: safeNodeClass || (isNodeFtd ? 'NODE_FTD' : mergedRaw.node_class || null),
      node_type: isNodeFtd ? 'NODE_FTD' : (mergedRaw.node_type || safeNodeClass || null),
      marker_target: isNodeFtd ? 'node-ftd' : mergedRaw.marker_target,
      is_node_otbr: isNodeFtd ? false : (mergedRaw.is_node_otbr === true || mergedRaw.is_node_otbr === 'true'),
      otbr_type: isNodeFtd ? 'NODE_FTD' : (mergedRaw.otbr_type || null),
      lantern_id: safeLanternId,
      lanternId: safeLanternId,

      status: hbCode,
      ack_code: hbCode,
      derived_status: normalizedDerivedStatus,
      hb_code: hbCode,
      heatmap_status: normalizedHeatmapStatus,

      is_online: isOnline,
      lamp_state: lampState,
      is_lamp_on: operationalState.is_lamp_on,
      expected_lamp_on: operationalState.expected_lamp_on,
      mains_available: operationalState.mains_available,
      measurement_valid_for_fault: operationalState.measurement_valid_for_fault,
      is_daylight_burner: operationalState.is_daylight_burner,
      lantern_fault_reason: operationalState.lantern_fault_reason,

      vrms: mergedRaw.vrms ?? null,
      irms: mergedRaw.irms ?? null,
      pwr:  pwrVal ?? null,
      brightness: brightnessVal ?? null,
      pf: mergedRaw.pf ?? null,
      active_profile: heartbeatProfile.activeProfile ?? mergedRaw.active_profile ?? null,
      heartbeat_active_profile: heartbeatProfile.activeProfile,
      auto_profile: mergedRaw.auto_profile ?? null,
      control_profile: mergedRaw.control_profile ?? mergedRaw.ctrl_profile ?? null,

      group:   mergedRaw.group   ?? null,
      otbr_id: mergedRaw.otbr_id ?? null,

      ts: Number.isFinite(ts) ? ts : null,
      reported_time: mergedRaw.time_stamp ?? mergedRaw.reported_time ?? null,
      timeAgoText,
      exactLocal,

      lantern_status: isFaultyLantern ? 'FAULTY' : (lanternStatus || operationalState.lantern_status),
      lantern_fault: isFaultyLantern ? 1 : (rawLanternFault ?? 0),
      isFaultyLantern,

      status_counts_24h: statusCounts24h,
    },

    geometry: {
      type: 'Point',
      coordinates: [Number(base.lng), Number(base.lat)]
    }
  };
}

export function buildOtbrFeature(otbr) {
  const id = (otbr.otbr_id || `${otbr.lat},${otbr.lon}`).toString();

  const otbrType = otbr.otbr_type || 'NODE_OTBR';
  const isOnline =
    normalizePopupBool(otbr.isOnline) ||
    normalizePopupBool(otbr.is_online) ||
    normalizePopupBool(otbr.alive) ||
    normalizePopupBool(otbr.online) ||
    String(otbr.status || '').trim().toLowerCase() === 'online';

  const selfHb = parseNodeOtbrSelfHeartbeatFromProps(otbr);
  const otbrDataset = safeJsonObject(otbr.dataset) || otbr.dataset || {};
  const statusCounts24h = resolveStatusCounts24h(
    selfHb.status_counts_24h,
    otbr.status_counts_24h,
    otbr.statusCounts24h,
    otbr.ack_counts_24h,
    otbrDataset.status_counts_24h,
    otbrDataset.statusCounts24h
  );

  const nodeStatus = normalizeAckStatus(
    selfHb.ack_code ||
    otbr.ack_code ||
    otbr.status_code ||
    otbr.status,
    isOnline ? 'H1' : 'Offline'
  );
  const nodeOtbrOperationalState = deriveLanternOperationalState({
    isOnline,
    status: nodeStatus,
    ackCode: nodeStatus,
    lampState: selfHb.lamp_state || otbr.lamp_state,
    brightness: selfHb.brightness ?? otbr.brightness,
    pwr: selfHb.pwr ?? otbr.pwr,
    powerW: selfHb.powerW ?? otbr.powerW,
    vrms: selfHb.vrms ?? otbr.vrms,
    irms: selfHb.irms ?? otbr.irms,
    zcd: selfHb.zcd ?? otbr.zcd,
    ac_present: selfHb.ac_present ?? otbr.ac_present,
    mains_present: selfHb.mains_present ?? otbr.mains_present,
    t_on: selfHb.t_on ?? otbr.t_on,
    t_off: selfHb.t_off ?? otbr.t_off,
    lantern_fault: selfHb.lantern_fault ?? otbr.lantern_fault,
    lantern_status: selfHb.lantern_status ?? otbr.lantern_status,
  });
  const heatmapStatus = otbrType === 'NODE_OTBR'
    ? normalizeHeatmapStatus(
        nodeStatus,
        selfHb.heatmap_status || otbr.heatmap_status || otbr.previous_heatmap_status,
        isOnline ? 'H1' : 'Offline'
      )
    : (isOnline ? 'online' : 'offline');
  const nodeOtbrMarkerState = !isOnline
    ? 'offline'
    : String(selfHb.blackout_status || otbr.blackout_status || '').toUpperCase() === 'ACTIVE'
      ? 'blackout'
      : String(selfHb.power_loss_status || otbr.power_loss_status || '').toUpperCase() === 'ACTIVE'
        ? 'power_loss'
        : (
          String(selfHb.lantern_fault_status || otbr.lantern_fault_status || '').toUpperCase() === 'ACTIVE' ||
          nodeOtbrOperationalState.isFaultyLantern
        )
          ? 'faulty'
          : 'normal';

  return {
    type: 'Feature',
    id,
    properties: {
      ...otbr,

      id,
      otbr_id: otbr.otbr_id,
      otbr_type: otbrType,
      eui64: otbr.eui64 ?? null,
      ip: otbr.ip ?? otbr.ipaddr ?? null,

      parlimen: otbr.parlimen ?? '-',
      jalan: otbr.jalan ?? null,

      // Gateway status is kept for R5/Raspberry Pi OTBR markers.
      // For NODE_OTBR, heartbeat status/ack_code is also preserved so
      // the same node-style popup can be used when the OTBR marker is clicked.
      ...selfHb,

      status: otbrType === 'NODE_OTBR'
        ? normalizeAckStatus(selfHb.status || nodeStatus, nodeStatus)
        : (isOnline ? 'online' : 'offline'),
      ack_code: normalizeAckStatus(selfHb.ack_code || nodeStatus, nodeStatus),
      hb_code: normalizeAckStatus(selfHb.hb_code || nodeStatus, nodeStatus),
      derived_status: otbrType === 'NODE_OTBR'
        ? normalizeAckStatus(selfHb.derived_status || nodeStatus, nodeStatus)
        : (isOnline ? 'online' : 'offline'),
      heatmap_status: heatmapStatus,
      marker_state: nodeOtbrMarkerState,
      alive: isOnline,
      online: isOnline,
      is_online: isOnline,
      status_counts_24h: statusCounts24h,

      lamp_state: otbrType === 'NODE_OTBR'
        ? nodeOtbrOperationalState.lamp_state
        : (isOnline ? 'online' : 'offline'),
      is_lamp_on: nodeOtbrOperationalState.is_lamp_on,
      expected_lamp_on: nodeOtbrOperationalState.expected_lamp_on,
      mains_available: nodeOtbrOperationalState.mains_available,
      measurement_valid_for_fault: nodeOtbrOperationalState.measurement_valid_for_fault,
      is_daylight_burner: nodeOtbrOperationalState.is_daylight_burner,
      lantern_fault_reason: nodeOtbrOperationalState.lantern_fault_reason,
      isFaultyLantern: nodeOtbrOperationalState.isFaultyLantern,
      lantern_status: nodeOtbrOperationalState.lantern_status,
      lantern_fault: nodeOtbrOperationalState.isFaultyLantern ? 1 : 0,

      node_class: otbrType === 'NODE_OTBR' ? 'NODE_OTBR' : otbrType,
      is_node_otbr: otbrType === 'NODE_OTBR',

      last_self_heartbeat: otbr.last_self_heartbeat ?? otbr.dataset?.last_self_heartbeat ?? null,
      last_self_heartbeat_at: otbr.last_self_heartbeat_at ?? otbr.dataset?.last_self_heartbeat_at ?? null,
      dataset: otbr.dataset ?? null,

      last_seen_at: otbr.last_seen_at ?? null,
      updatedAt: otbr.updatedAt ?? null,
    },
    geometry: {
      type: 'Point',
      coordinates: [Number(otbr.lon), Number(otbr.lat)],
    },
  };
}

// export function buildOtbrFeature(otbr) {
//   const id = (otbr.otbr_id || `${otbr.lat},${otbr.lon}`).toString();
//   return {
//     type: 'Feature',
//     id,
//     properties: {
//       otbr_id: otbr.otbr_id,
//       ip: otbr.ip ?? otbr.ipaddr ?? null,
//       parlimen: otbr.parlimen ?? '-',
//       jalan: otbr.jalan ?? null,
//       alive: !!otbr.isOnline
//     },
//     geometry: {
//       type: 'Point',
//       coordinates: [Number(otbr.lon), Number(otbr.lat)]
//     }
//   };
// }

// ---------- Sources + layers ----------
let currentPopup = null;
export function getCurrentPopup() { return currentPopup; }
export function setCurrentPopup(p) { currentPopup = p; }

let networkPopupRequestId = 0;
const networkPopupDismissalMaps = new WeakSet();

function getNetworkMarkerSheetElements() {
  const workspace = document.getElementById('network-workspace');
  const sheet = document.getElementById('network-marker-sheet');
  const content = sheet?.querySelector('.network-marker-sheet-content');
  const closeButton = sheet?.querySelector('.network-marker-sheet-close');

  if (!workspace || !sheet || !content || !closeButton) return null;
  return { workspace, sheet, content, closeButton };
}

function createNetworkMarkerPopup(html) {
  const elements = getNetworkMarkerSheetElements();
  if (!elements) return null;

  const { workspace, sheet, content, closeButton } = elements;
  let removed = false;

  const controller = {
    isNetworkMarkerPopup: true,
    getElement() {
      return sheet;
    },
    setHTML(nextHtml) {
      if (removed) return controller;
      content.innerHTML = nextHtml;
      content.scrollTop = 0;
      return controller;
    },
    remove() {
      if (removed) return;
      removed = true;
      closeButton.removeEventListener('click', handleClose);
      window.removeEventListener('keydown', handleKeydown);
      sheet.hidden = true;
      content.innerHTML = '';
      workspace.classList.remove('has-network-marker-sheet');
      currentNodePopupIdentity = null;
      if (currentPopup === controller) currentPopup = null;
    },
  };

  const handleClose = () => controller.remove();
  const handleKeydown = (event) => {
    if (event.key === 'Escape') controller.remove();
  };

  controller.setHTML(html);
  sheet.hidden = false;
  workspace.classList.add('has-network-marker-sheet');
  closeButton.addEventListener('click', handleClose);
  window.addEventListener('keydown', handleKeydown);
  closeButton.focus({ preventScroll: true });
  return controller;
}

function showNetworkMarkerPopup(html) {
  currentPopup?.remove?.();
  currentPopup = createNetworkMarkerPopup(html);
  return currentPopup;
}

export function closeNetworkMarkerPopup() {
  networkPopupRequestId += 1;
  if (currentPopup?.isNetworkMarkerPopup) {
    currentPopup.remove();
    return;
  }

  const elements = getNetworkMarkerSheetElements();
  if (!elements) return;
  elements.sheet.hidden = true;
  elements.content.innerHTML = '';
  elements.workspace.classList.remove('has-network-marker-sheet');
  currentNodePopupIdentity = null;
}

function centerNetworkMarker(map, feature, fallbackLngLat) {
  const coordinates = feature?.geometry?.coordinates;
  const fallbackCenter = fallbackLngLat?.toArray?.() ||
    (fallbackLngLat ? [fallbackLngLat.lng, fallbackLngLat.lat] : null);
  const center = Array.isArray(coordinates) && coordinates.length >= 2
    ? [Number(coordinates[0]), Number(coordinates[1])]
    : fallbackCenter;

  if (!center || !Number.isFinite(Number(center[0])) || !Number.isFinite(Number(center[1]))) return;
  map.easeTo({
    center,
    duration: 500,
    essential: true,
  });
}

function bindNetworkPopupDismissal(map) {
  if (!map || networkPopupDismissalMaps.has(map)) return;
  networkPopupDismissalMaps.add(map);

  map.on('click', (event) => {
    if (!currentPopup?.isNetworkMarkerPopup) return;

    const markerLayers = ['nodes-circle', 'otbr-circle'].filter((layerId) => map.getLayer(layerId));
    const clickedMarker = markerLayers.length > 0 && map.queryRenderedFeatures(event.point, {
      layers: markerLayers,
    }).length > 0;

    if (!clickedMarker) closeNetworkMarkerPopup();
  });
}

function featureIdentityIds(featureOrProps = {}) {
  const props = featureOrProps.properties || featureOrProps || {};
  return [
    props.id,
    props.eui64,
    props.node_id,
    props.lantern_id,
    props.lanternId,
    props.otbr_id,
  ].map((id) => normalizeId(id)).filter(Boolean);
}

function findFeatureForCurrentNodePopup() {
  const popupIds = currentNodePopupIdentityIds();
  if (!popupIds.length) return null;

  const featureMatches = (feature) => {
    const ids = featureIdentityIds(feature);
    return popupIds.some((id) => ids.includes(id));
  };

  return (nodesGeoJSON.features || []).find(featureMatches) ||
    (otbrGeoJSON.features || []).find(featureMatches) ||
    null;
}

function hydrateNodeProfileFromProps(props = {}) {
  const heartbeatProfile = getHeartbeatActiveProfile(props);
  hydrateOpenNodeProfile({
    eui64: props.eui64,
    lanternId: props.lantern_id || props.lanternId || '',
    nodeId: props.node_id || '',
    groupId: props.group_id || props.group || '',
    activeProfile: heartbeatProfile.activeProfile,
  });
}


// ---------- Network heatmap source ----------
// Network View renders normal FTD nodes from `nodes` and OTBR markers from `otbrs`.
// Heatmap must include NODE_OTBR with the same behaviour as NODE_FTD, so this
// combined source uses all node features and appends only missing NODE_OTBR features.
const NETWORK_HEATMAP_SOURCE_ID = 'network-heatmap';
let networkHeatmapReplayMode = false;


// NODE_OTBR is rendered as a square marker through the OTBR source.
// Keep it in the nodes source for halo, heatmap, heartbeat, and popup data,
// but do not draw it through the normal circular FTD marker layers.
const NOT_NODE_OTBR_FILTER = [
  '!',
  [
    'any',
    ['==', ['get', 'node_class'], 'NODE_OTBR'],
    ['==', ['get', 'otbr_type'], 'NODE_OTBR'],
    ['==', ['get', 'is_node_otbr'], true],
    ['==', ['get', 'is_node_otbr'], 'true']
  ]
];

function clonePlainObject(value) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

function getFeatureIdentityCandidates(feature) {
  const props = feature?.properties || {};
  return [props.id, props.eui64, props.node_id, props.otbr_id, feature?.id]
    .map((id) => normalizeId(id))
    .filter(Boolean);
}

function rememberFeatureIdentity(feature, idSet) {
  getFeatureIdentityCandidates(feature).forEach((id) => idSet.add(id));
}

function isNodeOtbrFeature(feature) {
  const props = feature?.properties || {};
  return props.otbr_type === 'NODE_OTBR' ||
         props.node_class === 'NODE_OTBR' ||
         props.is_node_otbr === true ||
         props.is_node_otbr === 'true';
}

function normalizeNodeOtbrFeatureForHeatmap(feature) {
  if (!feature || !feature.geometry || !isNodeOtbrFeature(feature)) return null;

  const props = clonePlainObject(feature.properties || {}) || {};
  const selfHb = parseNodeOtbrSelfHeartbeatFromProps(props);

  const online =
    normalizePopupBool(props.is_online) ||
    normalizePopupBool(props.alive) ||
    normalizePopupBool(props.online) ||
    props.status === 'online';

  const status = normalizeAckStatus(
    selfHb.derived_status ||
    props.derived_status ||
    props.ack_code ||
    props.hb_code ||
    props.status_code ||
    props.status,
    online ? 'H1' : 'Offline'
  );

  const eui64 = normalizeId(props.eui64 || props.node_id || props.id || '');
  const id = eui64 || String(props.id || props.otbr_id || feature.id || '').trim();

  const heatmapStatus = normalizeHeatmapStatus(
    status,
    selfHb.heatmap_status || props.heatmap_status,
    online ? 'H1' : 'Offline'
  );

  const operationalState = deriveLanternOperationalState({
    isOnline: online,
    status,
    ackCode: status,
    lampState: selfHb.lamp_state || props.lamp_state,
    brightness: selfHb.brightness ?? props.brightness,
    pwr: selfHb.pwr ?? props.pwr,
    powerW: selfHb.powerW ?? props.powerW,
    vrms: selfHb.vrms ?? props.vrms,
    irms: selfHb.irms ?? props.irms,
    zcd: selfHb.zcd ?? props.zcd,
    ac_present: selfHb.ac_present ?? props.ac_present,
    mains_present: selfHb.mains_present ?? props.mains_present,
    t_on: selfHb.t_on ?? props.t_on,
    t_off: selfHb.t_off ?? props.t_off,
    lantern_fault: selfHb.lantern_fault ?? props.lantern_fault,
    lantern_status: selfHb.lantern_status ?? props.lantern_status,
  });

  return {
    type: 'Feature',
    id,
    properties: {
      ...props,
      ...selfHb,
      id,
      eui64: eui64 || props.eui64 || null,
      node_id: eui64 || props.node_id || null,
      node_class: 'NODE_OTBR',
      is_node_otbr: true,
      otbr_type: 'NODE_OTBR',
      status,
      ack_code: status,
      hb_code: status,
      derived_status: online ? status : 'Offline',
      heatmap_status: online ? heatmapStatus : 'Offline',
      is_online: online,
      status_counts_24h: resolveStatusCounts24h(selfHb.status_counts_24h, props.status_counts_24h, props.statusCounts24h),
      lamp_state: operationalState.lamp_state,
      is_lamp_on: operationalState.is_lamp_on,
      expected_lamp_on: operationalState.expected_lamp_on,
      mains_available: operationalState.mains_available,
      measurement_valid_for_fault: operationalState.measurement_valid_for_fault,
      is_daylight_burner: operationalState.is_daylight_burner,
      lantern_fault_reason: operationalState.lantern_fault_reason,
      isFaultyLantern: operationalState.isFaultyLantern,
      lantern_status: operationalState.lantern_status,
      lantern_fault: operationalState.isFaultyLantern ? 1 : 0,
    },
    geometry: clonePlainObject(feature.geometry),
  };
}

function buildNetworkHeatmapGeoJSON() {
  const features = [];
  const seenIds = new Set();

  (nodesGeoJSON.features || []).forEach((feature) => {
    if (!feature || !feature.geometry) return;
    const cloned = normalizeFeatureStatusForHeatmap(clonePlainObject(feature));
    features.push(cloned);
    rememberFeatureIdentity(cloned, seenIds);
  });

  (otbrGeoJSON.features || []).forEach((feature) => {
    if (!isNodeOtbrFeature(feature)) return;

    const ids = getFeatureIdentityCandidates(feature);
    if (ids.some((id) => seenIds.has(id))) return;

    const heatmapFeature = normalizeNodeOtbrFeatureForHeatmap(feature);
    if (!heatmapFeature) return;

    features.push(heatmapFeature);
    rememberFeatureIdentity(heatmapFeature, seenIds);
  });

  return {
    type: 'FeatureCollection',
    features,
  };
}

export function refreshNetworkHeatmapSource() {
  const map = getMap();
  if (!map) return;
  if (networkHeatmapReplayMode) return;

  const data = buildNetworkHeatmapGeoJSON();
  const existing = map.getSource(NETWORK_HEATMAP_SOURCE_ID);

  if (existing) {
    existing.setData(data);
    return;
  }

  if (!map.isStyleLoaded || map.isStyleLoaded()) {
    map.addSource(NETWORK_HEATMAP_SOURCE_ID, {
      type: 'geojson',
      data,
    });
  }
}

export function setNetworkHeatmapReplayData(data) {
  const map = getMap();
  if (!map) return;
  networkHeatmapReplayMode = true;

  const replayData = data && data.type === 'FeatureCollection'
    ? data
    : { type: 'FeatureCollection', features: [] };

  const existing = map.getSource(NETWORK_HEATMAP_SOURCE_ID);
  if (existing) {
    existing.setData(replayData);
    return;
  }

  if (!map.isStyleLoaded || map.isStyleLoaded()) {
    map.addSource(NETWORK_HEATMAP_SOURCE_ID, {
      type: 'geojson',
      data: replayData,
    });
  }
}

export function restoreNetworkHeatmapLiveData() {
  networkHeatmapReplayMode = false;
  refreshNetworkHeatmapSource();
}

export function installDataSourcesAndLayers() {
  const map = getMap();
  if (!map) return;

  enrichNodeFeaturesWithInventory();

  // nodes source
  if (map.getSource('nodes')) {
    map.getSource('nodes').setData(nodesGeoJSON);
  } else {
    map.addSource('nodes', { type: 'geojson', data: nodesGeoJSON });
  }

  // -------------------------------------------------------------------
  // NODE HALO / GLOW – soft status aura behind every visible node
  // -------------------------------------------------------------------
  if (!map.getLayer('nodes-halo')) {
    map.addLayer({
      id: 'nodes-halo',
      type: 'circle',
      source: 'nodes',
      filter: [
        'all',
        ['==', ['get', 'is_online'], true],
        ['in', ['get', 'heatmap_status'], ['literal', Array.from(currentFilters)]]
      ],
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          8, 8,
          10, 16,
          14, 34,
          18, 58,
          20, 72
        ],
        'circle-color': [
          'match', ['get', 'heatmap_status'],
          'H1', 'rgba(59, 130, 246, 1.0)',
          'H2', 'rgba(245, 18, 18, 1.0)',
          'E1', 'rgba(245, 158, 11, 1.0)',
          'E2', 'rgba(71, 85, 105, 1.0)',
          'E3', 'rgba(147, 51, 234, 1.0)',
          'E4', 'rgba(249, 115, 22, 1.0)',
          'NO1', 'rgba(34, 197, 94, 1.0)',
          'NO2', 'rgba(17, 24, 39, 1.0)',
          'NO3', 'rgba(250, 204, 21, 1.0)',
          'H3', 'rgba(20, 184, 166, 1.0)',
          'H4', 'rgba(219, 39, 119, 1.0)',
          'rgba(107, 114, 128, 1.0)'
        ],
        'circle-opacity': [
          'interpolate', ['linear'], ['zoom'],
          8, 0.14,
          10, 0.22,
          14, 0.30,
          18, 0.24,
          20, 0.18
        ],
        'circle-blur': 0.85,
        'circle-stroke-width': 0
      }
    });
  }

  // -------------------------------------------------------------------
  // OUTER RING – solid ring around node, colour by derived_status
  // -------------------------------------------------------------------
  if (!map.getLayer('nodes-circle')) {
    map.addLayer({
      id: 'nodes-circle',
      type: 'circle',
      source: 'nodes',
      // FTD nodes are circular. NODE_OTBR is drawn as a square by otbr-circle.
      filter: NOT_NODE_OTBR_FILTER,
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 4.5,
          14, 4.5,
          18, 4.5
        ],
        'circle-color': [
          'case',

          ['==', ['get', 'is_online'], false], '#6b7280',

          ['==', ['get', 'derived_status'], 'H1'], '#3b82f6',   
          ['==', ['get', 'derived_status'], 'H2'], '#f51212',   
          ['==', ['get', 'derived_status'], 'E1'], '#f59e0b',   
          ['==', ['get', 'derived_status'], 'E2'], '#475569',   
          ['==', ['get', 'derived_status'], 'E3'], '#9333ea',  
          ['==', ['get', 'derived_status'], 'E4'], '#f97316',   
          ['==', ['get', 'derived_status'], 'NO1'], '#22c55e',
          ['==', ['get', 'derived_status'], 'NO2'], '#111827',
          ['==', ['get', 'derived_status'], 'NO3'], '#facc15',
          ['==', ['get', 'derived_status'], 'H3'], '#14b8a6',   
          ['==', ['get', 'derived_status'], 'H4'], '#db2777',  

          // Fallback
          '#6b7280'
        ],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1.25
      }
    });
  }

  // -------------------------------------------------------------------
  // INNER DOT – lamp state / status highlight
  // -------------------------------------------------------------------
  if (!map.getLayer('nodes-inner')) {
    map.addLayer({
      id: 'nodes-inner',
      type: 'circle',
      source: 'nodes',
      // FTD nodes are circular. NODE_OTBR is drawn as a square by otbr-circle.
      filter: NOT_NODE_OTBR_FILTER,
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 4.2,
          14, 4.2,
          18, 4.2
        ],
        'circle-color': [
          'case',

          ['==', ['get', 'is_online'], false], '#d1d5db',

          [
            'match', ['get', 'derived_status'],

            'H1', '#1d4ed8',  

            'H2', '#f51212',
            'E1', '#f59e0b',
            'E2', '#475569',
            'E3', '#9333ea',
            'E4', '#f97316',
            'NO1', '#22c55e',
            'NO2', '#111827',
            'NO3', '#facc15',
            'H3', '#14b8a6',
            'H4', '#db2777',

            // Fallback
            '#6b7280'
          ]
        ],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 0.7
      }
    });
  }

  if (!map.getLayer('nodes-selected')) {
    map.addLayer({
      id: 'nodes-selected',
      type: 'circle',
      source: 'nodes',
      filter: ['in', ['id'], ['literal', []]],
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 6,
          14, 8,
          18, 12
        ],
        'circle-color': '#ffffff',
        'circle-stroke-color': '#111827',
        'circle-stroke-width': 2
      }
    });
  }

  // OTBRs
  if (map.getSource('otbrs')) {
    map.getSource('otbrs').setData(otbrGeoJSON);
  } else {
    map.addSource('otbrs', { type: 'geojson', data: otbrGeoJSON });
  }

  if (!map.getLayer('otbr-halo')) {
    map.addLayer({
      id: 'otbr-halo',
      type: 'circle',
      source: 'otbrs',
      // Halo is only for node-class devices. NODE_FTD uses nodes-halo;
      // NODE_OTBR uses this fallback halo when it is present in otbrs.
      // R5_OTBR/gateway markers must not glow.
      filter: [
        'all',
        ['==', ['get', 'alive'], true],
        ['==', ['get', 'otbr_type'], 'NODE_OTBR'],
        ['in', ['get', 'heatmap_status'], ['literal', Array.from(currentFilters)]]
      ],
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          8, 8,
          10, 16,
          14, 34,
          18, 58,
          20, 72
        ],
        'circle-color': [
          'match', ['get', 'heatmap_status'],
          'H1', 'rgba(59, 130, 246, 1.0)',
          'H2', 'rgba(245, 18, 18, 1.0)',
          'E1', 'rgba(245, 158, 11, 1.0)',
          'E2', 'rgba(71, 85, 105, 1.0)',
          'E3', 'rgba(147, 51, 234, 1.0)',
          'E4', 'rgba(249, 115, 22, 1.0)',
          'H3', 'rgba(20, 184, 166, 1.0)',
          'H4', 'rgba(219, 39, 119, 1.0)',
          'rgba(107, 114, 128, 1.0)'
        ],
        'circle-opacity': [
          'interpolate', ['linear'], ['zoom'],
          8, 0.12,
          10, 0.20,
          14, 0.28,
          18, 0.22,
          20, 0.16
        ],
        'circle-blur': 0.85,
        'circle-stroke-width': 0
      }
    });
  }

  if (!map.getLayer('otbr-circle')) {
    map.addLayer({
      id: 'otbr-circle',
      type: 'symbol',
      source: 'otbrs',
      layout: {
        // Keep the existing layer id so popup/cursor binding does not need to change.
        // Render OTBR as a square marker instead of a circle.
        'text-field': '■',
        'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
        // Keep NODE_OTBR and R5_OTBR visually close to normal node markers.
        // Normal node radius is ~4.5px, so this square is kept around
        // the same visual footprint instead of growing into a large badge.
        'text-size': [
          'interpolate', ['linear'], ['zoom'],
          8, 8.5,
          10, 10,
          14, 11,
          18, 12,
          20, 12
        ],
        'text-anchor': 'center',
        'text-allow-overlap': true,
        'text-ignore-placement': true,
      },
      paint: {
        'text-color': [
          'case',
          [
            'all',
            ['==', ['get', 'otbr_type'], 'NODE_OTBR'],
            ['==', ['get', 'alive'], true]
          ],
          [
            'match', ['get', 'marker_state'],
            'blackout', '#000000',
            'power_loss', '#f97316',
            'faulty', '#ef4444',
            heatmapColorExpression([
              'coalesce',
              ['get', 'heatmap_status'],
              ['get', 'derived_status'],
              ['get', 'ack_code'],
              ['get', 'status']
            ])
          ],

          [
            'all',
            ['==', ['get', 'otbr_type'], 'R5_OTBR'],
            ['==', ['get', 'alive'], true]
          ],
          '#10b981',

          '#6b7280'
        ],
        'text-halo-color': [
          'case',
          ['==', ['get', 'otbr_type'], 'NODE_OTBR'], '#075985',
          '#374151'
        ],
        'text-halo-width': [
          'interpolate', ['linear'], ['zoom'],
          8, 0.7,
          10, 0.8,
          14, 0.9,
          18, 1.0
        ],
        'text-halo-blur': 0.2,
      },
    });
  }

  if (!map.getLayer('otbr-label')) {
    map.addLayer({
      id: 'otbr-label',
      type: 'symbol',
      source: 'otbrs',
      layout: {
        'text-field': ['get', 'otbr_id'],
        'text-font': ['Open Sans Semibold', 'Arial Unicode MS Regular'],
        'text-size': [
          'interpolate', ['linear'], ['zoom'],
          9, 8,
          11, 9.5,
          14, 11.5,
          17, 13.5,
          19, 15
        ],
        // Label stays responsive, but offset is reduced because the OTBR
        // square is now node-sized rather than badge-sized.
        'text-offset': [
          'interpolate', ['linear'], ['zoom'],
          8, ['literal', [0, 0.85]],
          10, ['literal', [0, 0.95]],
          14, ['literal', [0, 1.05]],
          18, ['literal', [0, 1.18]],
          20, ['literal', [0, 1.25]]
        ],
        'text-anchor': 'top',
        'text-allow-overlap': false,
        'text-ignore-placement': false,
      },
      paint: {
        'text-color': '#111827',
        'text-halo-color': '#ffffff',
        'text-halo-width': [
          'interpolate', ['linear'], ['zoom'],
          9, 1.0,
          14, 1.5,
          18, 2.0
        ],
        'text-opacity': [
          'interpolate', ['linear'], ['zoom'],
          8.5, 0.0,
          9.5, 0.75,
          12, 1.0
        ],
      },
    });
  }

  // if (!map.getLayer('otbr-circle')) {
  //   map.addLayer({
  //     id: 'otbr-circle',
  //     type: 'circle',
  //     source: 'otbrs',
  //     paint: {
  //       'circle-radius': [
  //         'interpolate', ['linear'], ['zoom'],
  //         10, 4.5,
  //         14, 4.5,
  //         18, 4.5
  //       ],
  //       'circle-color': [
  //         'case',
  //         ['get', 'alive'], '#10b981',   
  //         '#6b7280'                      
  //       ],
  //       'circle-stroke-color': [
  //         'case',
  //         ['get', 'alive'], '#065f46',   
  //         '#374151'                      
  //       ],
  //       'circle-stroke-width': 1.5
  //     }
  //   });
  // }

  // findme
  if (map.getSource('findme')) {
    map.getSource('findme').setData(findmeGeoJSON);
  } else {
    map.addSource('findme', { type: 'geojson', data: findmeGeoJSON });
  }

  if (!map.getLayer('findme-circle')) {
    map.addLayer({
      id: 'findme-circle',
      type: 'circle',
      source: 'findme',
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 6,
          16, 9
        ],
        'circle-color': ['case', ['get', 'fallback'], '#2563eb', '#ef4444'],
        'circle-stroke-color': '#000',
        'circle-stroke-width': 1
      }
    });
  }

  // keep nodes above parlimen
  const layers = map.getStyle().layers;
  if (layers && layers.length) {
    const topId = layers[layers.length - 1].id;
    if (map.getLayer('nodes-halo')) map.moveLayer('nodes-halo', topId);
    if (map.getLayer('otbr-halo')) map.moveLayer('otbr-halo', topId);
    installPoleArmOverlayLayers({
      iconBeforeLayerId: map.getLayer('nodes-circle') ? 'nodes-circle' : null,
      labelBeforeLayerId: map.getLayer('nodes-selected') ? 'nodes-selected' : null,
    });
    if (map.getLayer('nodes-circle')) map.moveLayer('nodes-circle', topId);
    if (map.getLayer('nodes-inner')) map.moveLayer('nodes-inner', topId);
    if (map.getLayer('otbr-circle')) map.moveLayer('otbr-circle', topId);
    if (map.getLayer('otbr-label')) map.moveLayer('otbr-label', topId);
    if (map.getLayer('pole-arm-slot-label')) map.moveLayer('pole-arm-slot-label', topId);
    if (map.getLayer('nodes-selected')) map.moveLayer('nodes-selected', topId);
  }

  hydrateInventoryBindings().then(() => {
    enrichNodeFeaturesWithInventory();
    map.getSource('nodes')?.setData(nodesGeoJSON);
    refreshPoleVizSource();
    applyStatusLayerFilter();
  });

  applyStatusLayerFilter();
  bindNodeClickPopup();
  bindOtbrClickPopup();
  refreshLegendCounts();
}

// ---------- Network Heatmaps (all ACK codes) ----------
export function installNetworkHeatmapLayers() {
  const map = getMap();
  if (!map) return;

  refreshNetworkHeatmapSource();
  if (!map.getSource(NETWORK_HEATMAP_SOURCE_ID)) return;

  const ACK_HEATMAPS = [
    { code: 'H1', colorRamp: [
        0.0, 'rgba(59, 130, 246, 0.0)',
        0.5, 'rgba(59, 130, 246, 0.5)',
        1.0, 'rgba(59, 130, 246, 1.0)'
    ]},
    { code: 'H2', colorRamp: [
        0.0, 'rgba(245, 18, 18, 0.0)',
        0.5, 'rgba(245, 18, 18, 0.5)',
        1.0, 'rgba(245, 18, 18, 1.0)'
    ]},
    { code: 'E1', colorRamp: [
        0.0, 'rgba(245, 158, 11, 0.0)',
        0.5, 'rgba(245, 158, 11, 0.5)',
        1.0, 'rgba(245, 158, 11, 1.0)'
    ]},
    { code: 'E2', colorRamp: [
        0.0, 'rgba(71, 85, 105, 0.0)',
        0.5, 'rgba(71, 85, 105, 0.5)',
        1.0, 'rgba(71, 85, 105, 1.0)'
    ]},
    { code: 'E3', colorRamp: [
        0.0, 'rgba(147, 51, 234, 0.0)',
        0.5, 'rgba(147, 51, 234, 0.5)',
        1.0, 'rgba(147, 51, 234, 1.0)'
    ]},
    { code: 'E4', colorRamp: [
        0.0, 'rgba(249, 115, 22, 0.0)',
        0.5, 'rgba(249, 115, 22, 0.5)',
        1.0, 'rgba(249, 115, 22, 1.0)'
    ]},
    { code: 'H3', colorRamp: [
        0.0, 'rgba(20, 184, 166, 0.0)',
        0.5, 'rgba(20, 184, 166, 0.5)',
        1.0, 'rgba(20, 184, 166, 1.0)'
    ]},
    { code: 'H4', colorRamp: [
        0.0, 'rgba(219, 39, 119, 0.0)',
        0.5, 'rgba(219, 39, 119, 0.5)',
        1.0, 'rgba(219, 39, 119, 1.0)'
    ]},
  ];

  for (const { code, colorRamp } of ACK_HEATMAPS) {
    const layerId = `nodes-heatmap-${code}`;
    if (map.getLayer(layerId)) continue;

    map.addLayer({
      id: layerId,
      type: 'heatmap',
      source: NETWORK_HEATMAP_SOURCE_ID,
      maxzoom: 18,
      filter: [
        'all',
        ['==', ['get', 'is_online'], true],
        ['==', ['get', 'heatmap_status'], code]
      ],
      paint: {
        'heatmap-weight': 1,

        'heatmap-intensity': [
          'interpolate', ['linear'], ['zoom'],
          10, 1.0,
          14, 2.0,
          18, 3.0
        ],

        'heatmap-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 25,
          14, 45,
          18, 70
        ],

        'heatmap-opacity': [
          'interpolate', ['linear'], ['zoom'],
          10, 0.7,
          14, 0.9,
          18, 0.25
        ],

        'heatmap-color': [
          'interpolate',
          ['linear'],
          ['heatmap-density'],
          ...colorRamp
        ]
      }
    }, map.getLayer('nodes-circle') ? 'nodes-circle' : undefined);
  }
}

// ---------- NEW: Lantern layers (lamp-centric styling) ----------
export function installLanternLayers() {
  const map = getMap();
  if (!map) return;

  if (!map.getLayer('lantern-halo')) {
    map.addLayer({
      id: 'lantern-halo',
      type: 'circle',
      source: 'nodes',
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 3,
          14, 7,
          18, 14
        ],
        'circle-color': [
          'case',
         
          ['==', ['get', 'is_online'], false], '#6b7280',

          ['boolean', ['get', 'isFaultyLantern'], false], '#ef4444',

          ['==', ['get', 'lamp_state'], 'on'], '#fbbf24',

          ['==', ['get', 'lamp_state'], 'off'], '#111827',

          '#6b7280'
        ],
        'circle-opacity': 0.18
      }
    });
  }

  // outer ring
  if (!map.getLayer('lantern-circle')) {
    map.addLayer({
      id: 'lantern-circle',
      type: 'circle',
      source: 'nodes',
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 4.5,
          14, 4.5,
          18, 4.5
        ],
        'circle-color': [
          'case',
          ['==', ['get', 'is_online'], false], '#9ca3af',              // offline
          ['boolean', ['get', 'isFaultyLantern'], false], '#b91c1c',    // faulty
          ['==', ['get', 'lamp_state'], 'on'], '#facc15',               // on
          ['==', ['get', 'lamp_state'], 'off'], '#111827',              // off
          ['==', ['get', 'lamp_state'], 'fault'], '#ef4444',            // explicit fault
          '#6b7280'
        ],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1.2
      }
    });
  }

  // inner dot
  if (!map.getLayer('lantern-inner')) {
    map.addLayer({
      id: 'lantern-inner',
      type: 'circle',
      source: 'nodes',
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 3.5,
          14, 3.5,
          18, 3.5
        ],
        'circle-color': [
          'case',
          ['==', ['get', 'is_online'], false], '#d1d5db',               // offline
          ['boolean', ['get', 'isFaultyLantern'], false], '#ef4444',    // faulty
          ['==', ['get', 'lamp_state'], 'on'], '#f59e0b',               // on
          ['==', ['get', 'lamp_state'], 'off'], '#020617',              // off
          ['==', ['get', 'lamp_state'], 'fault'], '#ef4444',            // explicit fault
          '#6b7280'
        ],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 0.8
      }
    });
  }
}

// ---------- Status filter ----------
export function applyStatusLayerFilter() {
  const map = getMap();
  if (!map) return;
  const allowed = Array.from(currentFilters);

  // Outer ring (status)
  if (map.getLayer('nodes-circle')) {
    map.setFilter('nodes-circle', [
      'all',
      NOT_NODE_OTBR_FILTER,
      ['in', ['get', 'derived_status'], ['literal', allowed]]
    ]);
  }

  if (map.getLayer('nodes-halo')) {
    map.setFilter('nodes-halo', [
      'all',
      ['==', ['get', 'is_online'], true],
      ['in', ['get', 'heatmap_status'], ['literal', allowed]]
    ]);
  }

  if (map.getLayer('otbr-halo')) {
    map.setFilter('otbr-halo', [
      'all',
      ['==', ['get', 'alive'], true],
      ['==', ['get', 'otbr_type'], 'NODE_OTBR'],
      ['in', ['get', 'heatmap_status'], ['literal', allowed]]
    ]);
  }

  if (map.getLayer('nodes-inner')) {
    map.setFilter('nodes-inner', [
      'all',
      NOT_NODE_OTBR_FILTER,
      ['in', ['get', 'derived_status'], ['literal', allowed]]
    ]);
  }

  setPoleArmOverlayFilter([
    'all',
    ['has', 'pole_id'],
    ['has', 'arm_slot'],
    ['in', ['get', 'derived_status'], ['literal', allowed]]
  ]);

  ['H1', 'H2', 'E1', 'E2', 'E3', 'E4', 'H3', 'H4'].forEach((code) => {
    const layerId = `nodes-heatmap-${code}`;
    if (!map.getLayer(layerId)) return;

    if (!allowed.includes(code)) {
      map.setFilter(layerId, ['==', ['get', 'heatmap_status'], '__disabled__']);
      return;
    }

    map.setFilter(layerId, [
      'all',
      ['==', ['get', 'is_online'], true],
      ['==', ['get', 'heatmap_status'], code]
    ]);
  });
}

export function updateSelectedLayer(selectedSet) {
  const map = getMap();
  if (!map || !map.getLayer('nodes-selected')) return;
  const ids = Array.from(selectedSet);
  map.setFilter('nodes-selected', ['in', ['id'], ['literal', ids]]);
}

// ---------- Node & OTBR popups ----------
function onNodeClick(e) {
  const map = getMap();
  e.originalEvent.stopPropagation();
  const f = e.features && e.features[0];
  if (!f) return;
  networkPopupRequestId += 1;
  centerNetworkMarker(map, f, e.lngLat);
  const props = f.properties ? JSON.parse(JSON.stringify(f.properties)) : {};
  props.pf = props.pf != null ? Number(props.pf) : null;
  props.ts = props.ts != null ? Number(props.ts) : null;

  const now = Date.now();
  const timeAgoFn = window._formatTimeAgoForPopup || formatTimeAgo;
  const exactLocalFn = window._formatExactLocalForPopup || formatExactLocal;

  props.timeAgoText = props.ts && timeAgoFn ? timeAgoFn(props.ts, now) : '-';
  props.exactLocal = props.ts && exactLocalFn ? exactLocalFn(props.ts) : '';

  // Optional debug:
  console.log('popup props for', props.id || props.eui64 || props.node_id, {
    status_counts_24h: props.status_counts_24h
  });

  const html = buildNodePopupHTML(props);
  showNetworkMarkerPopup(html);

  if (window.lucide) {
    lucide.createIcons({
      width: 20,
      height: 20
    });
  }

  hydrateNodeProfileFromProps(props);
}

async function onOtbrClick(e) {
  const map = getMap();
  e.originalEvent.stopPropagation();
  const f = e.features && e.features[0];
  if (!f) return;

  const requestId = ++networkPopupRequestId;
  centerNetworkMarker(map, f, e.lngLat);

  const props = f.properties ? JSON.parse(JSON.stringify(f.properties)) : {};
  props.alive = normalizePopupBool(props.alive);

  let html;

  if (props.otbr_type === 'NODE_OTBR' || props.is_node_otbr === true || props.is_node_otbr === 'true') {
    const loadingPopup = showNetworkMarkerPopup(`
      <div class="network-marker-sheet-loading" role="status">
        Loading Node-OTBR information...
      </div>
    `);
    const nodePopupProps = await enrichNodeOtbrPopupPropsWithHeartbeatCounts(
      buildNodeOtbrNodePopupProps(props)
    );

    if (requestId !== networkPopupRequestId || currentPopup !== loadingPopup) return;

    console.log('[Network Popup] NODE_OTBR uses node popup:', {
      otbr_id: nodePopupProps.otbr_id,
      eui64: nodePopupProps.eui64,
      node_id: nodePopupProps.node_id,
      ack_code: nodePopupProps.ack_code,
      status: nodePopupProps.status,
      derived_status: nodePopupProps.derived_status,
      status_counts_24h: nodePopupProps.status_counts_24h,
      status_counts_source: nodePopupProps._status_counts_source || 'otbr-source',
    });

    html = buildNodePopupHTML(nodePopupProps);
    currentNodePopupIdentity = {
      eui64: normalizePopupEui64(nodePopupProps.eui64),
      lanternId: nodePopupProps.lantern_id || nodePopupProps.lanternId || '',
      nodeId: nodePopupProps.node_id || '',
      groupId: nodePopupProps.group_id || nodePopupProps.group || '',
      activeProfile: getHeartbeatActiveProfile(nodePopupProps).activeProfile,
    };
    currentPopup.setHTML(html);
  } else {
    html = buildOtbrPopupHTML(props);
    currentNodePopupIdentity = null;
    showNetworkMarkerPopup(html);
  }

  if (window.lucide) {
    lucide.createIcons({
      width: 20,
      height: 20
    });
  }

  if (currentNodePopupIdentity) {
    hydrateOpenNodeProfile(currentNodePopupIdentity);
  }
}

async function refreshOpenNetworkPopupFromHeartbeat(detail = {}) {
  if (!currentPopup || !currentNodePopupIdentity || !heartbeatMatchesOpenNodePopup(detail)) return;

  const popupAtStart = currentPopup;
  const requestIdAtStart = networkPopupRequestId;

  const feature = findFeatureForCurrentNodePopup();
  if (!feature?.properties) return;

  const props = JSON.parse(JSON.stringify(feature.properties));
  props.pf = props.pf != null ? Number(props.pf) : null;
  props.ts = props.ts != null ? Number(props.ts) : null;

  let html;
  let nextPopupIdentity;
  if (props.otbr_type === 'NODE_OTBR' || props.is_node_otbr === true || props.is_node_otbr === 'true') {
    const nodePopupProps = await enrichNodeOtbrPopupPropsWithHeartbeatCounts(
      buildNodeOtbrNodePopupProps(props)
    );
    html = buildNodePopupHTML(nodePopupProps);
    nextPopupIdentity = {
      eui64: normalizePopupEui64(nodePopupProps.eui64),
      lanternId: nodePopupProps.lantern_id || nodePopupProps.lanternId || '',
      nodeId: nodePopupProps.node_id || '',
      groupId: nodePopupProps.group_id || nodePopupProps.group || '',
      activeProfile: getHeartbeatActiveProfile(nodePopupProps).activeProfile,
    };
  } else {
    html = buildNodePopupHTML(props);
    nextPopupIdentity = {
      eui64: normalizePopupEui64(props.eui64),
      lanternId: props.lantern_id || props.lanternId || '',
      nodeId: props.node_id || '',
      groupId: props.group_id || props.group || '',
      activeProfile: getHeartbeatActiveProfile(props).activeProfile,
    };
  }

  if (requestIdAtStart !== networkPopupRequestId || currentPopup !== popupAtStart) return;
  currentNodePopupIdentity = nextPopupIdentity;
  currentPopup.setHTML(html);
  window.lucide?.createIcons?.({ width: 20, height: 20 });
  hydrateOpenNodeProfile(currentNodePopupIdentity);
}

window.addEventListener('s5:network-heartbeat-updated', (event) => {
  refreshOpenNetworkPopupFromHeartbeat(event.detail || {}).catch((err) => {
    console.warn('[Network Popup] realtime popup refresh failed:', err.message);
  });
});

export function bindNodeClickPopup() {
  const map = getMap();
  if (!map || !map.getLayer('nodes-circle')) return;
  bindNetworkPopupDismissal(map);
  map.off('click', 'nodes-circle', onNodeClick);
  map.on('click', 'nodes-circle', onNodeClick);
  map.on('mouseenter', 'nodes-circle', () => (map.getCanvas().style.cursor = 'pointer'));
  map.on('mouseleave', 'nodes-circle', () => (map.getCanvas().style.cursor = ''));
}

export function bindOtbrClickPopup() {
  const map = getMap();

  if (!map || !map.getLayer('otbr-circle')) {
    return;
  }

  bindNetworkPopupDismissal(map);

  map.off('click', 'otbr-circle', onOtbrClick);
  map.on('click', 'otbr-circle', onOtbrClick);

  map.on('mouseenter', 'otbr-circle', () => {
    map.getCanvas().style.cursor = 'pointer';
  });

  map.on('mouseleave', 'otbr-circle', () => {
    map.getCanvas().style.cursor = '';
  });
}

// export function bindOtbrClickPopup() {
//   const map = getMap();
//   if (!map || !map.getLayer('otbr-circle')) return;
//   map.off('click', 'otbr-circle', onOtbrClick);
//   map.on('click', 'otbr-circle', onOtbrClick);
//   map.on('mouseenter', 'otbr-circle', () => (map.getCanvas().style.cursor = 'pointer'));
//   map.on('mouseleave', 'otbr-circle', () => (map.getCanvas().style.cursor = ''));
// }

// ---------- Parlimen overlay ----------
let parlimenData = null;
let currentHighlightedId = null;
const parlimenHandlersByMap = new WeakSet();
let PARLIMEN_FETCHED = false;

export function getParlimenData() { return parlimenData; }

export function hidePOIs() {
  const map = getMap();
  if (!map) return;
  const layers = map.getStyle()?.layers || [];
  layers.forEach(layer => {
    if (layer.id && layer.id.includes('poi')) {
      const idLower = layer.id.toLowerCase();
      const allowed = /(hospital|clinic|medical|health|school|university|college|government|municipal|police|embassy)/;
      if (!allowed.test(idLower)) {
        try {
          map.setLayoutProperty(layer.id, 'visibility', 'none');
        } catch {}
      }
    }
  });
}

export function addParlimenLayersIfNeededSafe() {
  const map = getMap();
  if (!map || !parlimenData) return;
  if (!map.isStyleLoaded()) {
    map.once('idle', () => addParlimenLayersIfNeededSafe());
    return;
  }
  addParlimenLayers(parlimenData);
  if (map.getSource('parlimen') && currentHighlightedId != null) {
    try {
      highlightFeatureById(currentHighlightedId);
    } catch {}
  }
}

export async function loadParlimenGeoJSONAndSidebar() {
  const map = getMap();
  if (!map) return null;

  if (PARLIMEN_FETCHED && parlimenData) {
    if (map.isStyleLoaded()) {
      addParlimenLayers(parlimenData);
      populateParlimenList(parlimenData);
      addParlimenLayersIfNeededSafe();
    } else {
      map.once('idle', () => {
        addParlimenLayers(parlimenData);
        populateParlimenList(parlimenData);
        addParlimenLayersIfNeededSafe();
      });
    }
    return parlimenData;
  }

  try {
    const res = await fetch('/assets/data/geojson/kuala-lumpur-parlimen.geojson', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await res.json();
    if (!data || !Array.isArray(data.features)) throw new Error('Invalid GeoJSON');

    data.features = data.features.map((f, i) => ({ ...f, id: f.id ?? i }));
    parlimenData = data;
    PARLIMEN_FETCHED = true;

    if (map.isStyleLoaded()) addParlimenLayers(parlimenData);
    else map.once('idle', () => addParlimenLayers(parlimenData));

    populateParlimenList(parlimenData);
    addParlimenLayersIfNeededSafe();
    return parlimenData;
  } catch (err) {
    console.error('Error loading parlimen GeoJSON:', err);
    const ul = document.getElementById('treeParlimen');
    if (ul) {
      ul.style.display = 'block';
      ul.innerHTML = '<li class="parlimen-item" style="cursor:default;opacity:.75;">Failed to load Parlimen GeoJSON</li>';
    }
    window.dispatchEvent(new CustomEvent('s5:parlimen-list-ready', {
      detail: { count: 0, error: true }
    }));
    return null;
  }
}

export function highlightFeatureById(id) {
  const map = getMap();
  if (!map || !map.getSource('parlimen')) return;
  if (currentHighlightedId !== null && currentHighlightedId !== id) {
    try {
      map.setFeatureState(
        { source: 'parlimen', id: currentHighlightedId },
        { highlighted: false }
      );
    } catch {}
  }
  try {
    map.setFeatureState({ source: 'parlimen', id }, { highlighted: true });
    currentHighlightedId = id;
  } catch {}
}

export function addParlimenLayers(data) {
  const map = getMap();
  if (!map || !map.isStyleLoaded()) return;

  if (map.getSource('parlimen')) {
    try {
      map.getSource('parlimen').setData(data);
    } catch (e) {
      console.warn('setData failed', e);
    }
  } else {
    map.addSource('parlimen', { type: 'geojson', data });
  }

  if (!map.getLayer('parlimen-fill')) {
    map.addLayer({
      id: 'parlimen-fill',
      type: 'fill',
      source: 'parlimen',
      paint: {
        'fill-color': [
          'case',
          ['boolean', ['feature-state', 'highlighted'], false], '#FFD700',
          ['match', ['get', 'Parliament'],
            'SEPUTEH',           '#e6194B', // strong red
            'SEGAMBUT',          '#3cb44b', // green
            'BUKIT BINTANG',     '#4363d8', // blue
            'CHERAS',            '#f58231', // orange
            'KEPONG',            '#911eb4', // purple
            'LEMBAH PANTAI',     '#46f0f0', // cyan
            'TITIWANGSA',        '#f032e6', // magenta
            'BATU',              '#bcf60c', // lime
            'SETIAWANGSA',       '#fabebe', // light pink
            'WANGSA MAJU',       '#008080', // teal
            'BANDAR TUN RAZAK',  '#9A6324', // brown
            /* default */        '#ffe119'  // yellow
          ]
        ],
        // Keep Parlimen polygon clickable but visually minimal.
        // Normal area fill is hidden; selected/highlighted Parlimen keeps a very soft tint.
        'fill-opacity': [
          'case',
          ['boolean', ['feature-state', 'highlighted'], false], 0.08, 0.0
        ]
      }
    });
  }

  if (!map.getLayer('parlimen-outline')) {
    map.addLayer({
      id: 'parlimen-outline',
      type: 'line',
      source: 'parlimen',
      paint: {
        'line-color': [
          'match', ['get', 'Parliament'],
          'SEPUTEH', '#BF3000',
          'SEGAMBUT', '#1F4ACC',
          'BUKIT BINTANG', '#940D4C',
          'CHERAS', '#009640',
          'KEPONG', '#CCAB00',
          'LEMBAH PANTAI', '#0090A1',
          'TITIWANGSA', '#A100C7',
          'BATU', '#CC5700',
          'SETIAWANGSA', '#4DAA12',
          'WANGSA MAJU', '#8800CC',
          'BANDAR TUN RAZAK', '#8C1033',
          'orange'
        ],
        'line-width': 2.5
      }
    });
  }

  if (!parlimenHandlersByMap.has(map)) {
    map.on('click', 'parlimen-fill', (e) => {
      // If a node / OTBR is under cursor, ignore parlimen click
      const clickableLayers = [
        'nodes-circle',       // network view nodes
        'lantern-circle',     // lantern view nodes
        'otbr-circle',        // network view OTBR
        'lantern-otbr-circle' // lantern view OTBR (if you use it)
      ].filter(id => map.getLayer(id));

      let nodeOrOtbr = [];
      if (clickableLayers.length) {
        nodeOrOtbr = map.queryRenderedFeatures(e.point, {
          layers: clickableLayers
        });
      }
      if (nodeOrOtbr.length > 0) return;

      const feature = e.features && e.features[0];
      if (!feature) return;
      const name = getParlimenNameFromFeature(feature);

      window.dispatchEvent(new CustomEvent('s5:parlimen-selected', {
        detail: { name, source: 'polygon' }
      }));
      if (currentPopup) currentPopup.remove();

      const id = feature.id;
      highlightFeatureById(id);

      let coords = feature.geometry?.coordinates;
      if (!coords) return;
      if (feature.geometry.type === 'MultiPolygon') coords = coords[0][0];
      else if (feature.geometry.type === 'Polygon') coords = coords[0];
      else return;

      const bounds = coords.reduce(
        (b, c) => b.extend([c[0], c[1]]),
        new mapboxgl.LngLatBounds(
          [coords[0][0], coords[0][1]],
          [coords[0][0], coords[0][1]]
        )
      );
      map.fitBounds(bounds, { padding: 40 });

      currentPopup = new mapboxgl.Popup()
        .setLngLat(e.lngLat)
        .setHTML(`<b>Parliament:</b> ${name}`)
        .addTo(map);

      document.querySelectorAll('.parlimen-item').forEach(el => {
        el.classList.remove('selected');
        el.classList.remove('active');
      });
      const li = [...document.querySelectorAll('.parlimen-item')]
        .find(x => String(x.dataset.parlimen || x.textContent).trim().toUpperCase() === String(name).trim().toUpperCase());
      if (li) {
        li.classList.add('selected');
        li.classList.add('active');
      }
    });

    map.on('mouseenter', 'parlimen-fill', () => {
      map.getCanvas().style.cursor = 'pointer';
    });
    map.on('mouseleave', 'parlimen-fill', () => {
      map.getCanvas().style.cursor = '';
    });
    parlimenHandlersByMap.add(map);
  }
}

function getParlimenNameFromFeature(feature) {
  return String(
    feature?.properties?.Parliament ||
    feature?.properties?.parliament ||
    feature?.properties?.PARLIAMENT ||
    feature?.properties?.name ||
    feature?.properties?.Name ||
    'Unknown'
  ).trim() || 'Unknown';
}

export function populateParlimenList(data) {
  const ul = document.getElementById('treeParlimen');
  if (!ul) return;

  // Keep the sidebar usable after async GeoJSON population in both views.
  ul.style.display = 'block';
  ul.innerHTML = '';

  const seen = new Set();
  const features = Array.isArray(data?.features) ? data.features : [];
  const names = features
    .map(getParlimenNameFromFeature)
    .filter((name) => {
      const key = name.toUpperCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.localeCompare(b));

  names.forEach(name => {
    const li = document.createElement('li');

    li.textContent = name;
    li.dataset.parlimen = name;
    li.className = 'parlimen-item';
    li.setAttribute('role', 'button');
    li.setAttribute('tabindex', '0');

    const select = (e) => {
      e.preventDefault();
      e.stopPropagation();

      if (!name) return;

      flyToParlimen(name);

      window.dispatchEvent(new CustomEvent('s5:parlimen-selected', {
        detail: { name, source: 'sidebar' }
      }));
    };

    li.addEventListener('click', select);
    li.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') select(e);
    });

    ul.appendChild(li);
  });

  if (!names.length) {
    const li = document.createElement('li');
    li.textContent = 'No Parlimen data found';
    li.className = 'parlimen-item';
    li.style.cursor = 'default';
    li.style.opacity = '0.75';
    ul.appendChild(li);
  }

  ul.style.display = 'block';
  window.dispatchEvent(new CustomEvent('s5:parlimen-list-ready', {
    detail: { count: names.length }
  }));
}

export function flyToParlimen(name) {
  const map = getMap();
  if (!map || !parlimenData?.features || !map.getSource('parlimen')) return;
  const feature = parlimenData.features.find(f => getParlimenNameFromFeature(f).toUpperCase() === String(name).trim().toUpperCase());
  if (!feature) return;
  highlightFeatureById(feature.id);

  const geom = feature.geometry;
  if (!geom?.coordinates) return;
  let coords;
  if (geom.type === 'MultiPolygon') coords = geom.coordinates[0][0];
  else if (geom.type === 'Polygon') coords = geom.coordinates[0];
  else return;

  const bounds = coords.reduce(
    (b, c) => b.extend([c[0], c[1]]),
    new mapboxgl.LngLatBounds(
      [coords[0][0], coords[0][1]],
      [coords[0][0], coords[0][1]]
    )
  );
  map.fitBounds(bounds, { padding: 40 });

  if (currentPopup) currentPopup.remove();
  currentPopup = new mapboxgl.Popup()
    .setLngLat(bounds.getCenter())
    .setHTML(`<b>Parliament:</b> ${name}`)
    .addTo(map);

  document.querySelectorAll('.parlimen-item').forEach(el => {
    el.classList.remove('selected');
    el.classList.remove('active');
  });
  const li = [...document.querySelectorAll('.parlimen-item')]
    .find(x => String(x.dataset.parlimen || x.textContent).trim().toUpperCase() === String(name).trim().toUpperCase());
  if (li) {
    li.classList.add('selected');
    li.classList.add('active');
  }
}
