// s5-web/assets/js/components/map-core.js
import { getApiBase } from '../../config.js';

export const API_BASE = typeof getApiBase === 'function' ? getApiBase() : '';

// ---------- Map instance ----------
let mapInstance = null;

export function setMap(map) {
  mapInstance = map;

  // Debug access from browser console.
  // Usage: window.__S5_MAP__.getSource('nodes')._data
  window.__S5_MAP__ = map;
}

export function getMap() { return mapInstance; }

//-----------------------------------------------------------------------
// 🔗 ID CANONICALIZATION
//-----------------------------------------------------------------------
export const idMap = new Map();  // Maps any ID → canonical EUI64
export const nodesById = new Map();  // canonical ID → device info
export const lastSeenMap = new Map(); // canonical ID → last heartbeat

// Normalize any raw id (eui64 or node_id) to uppercase, no "0x"
export function normalizeId(raw) {
  if (!raw) return '';
  return String(raw).trim().replace(/^0x/i, '').toUpperCase();
}

// Learn mapping between eui64 and node_id safely
export function learnIdMapping(eui64, nodeId) {
  const eui = normalizeId(eui64);
  const nid = normalizeId(nodeId);

  if (eui) {
    // Canonical ID is always the EUI64
    idMap.set(eui, eui);

    if (nid && nid !== eui) {
      if (idMap.has(nid) && idMap.get(nid) !== eui) {
        console.warn(`[ID CONFLICT] NodeId ${nid} already mapped to ${idMap.get(nid)}, now to ${eui}`);
      }
      idMap.set(nid, eui); // node_id → eui64
    }
  } else if (nid) {
    // Only nodeId is known → treat it as its own canonical if not set
    if (!idMap.has(nid)) idMap.set(nid, nid);
  }
}

// Resolve any ID → canonical (EUI64 if known)
export function resolveCanonicalId(raw) {
  const norm = normalizeId(raw);
  if (!norm) return '';
  return idMap.get(norm) || norm;
}

// Helper to always store canonical ID in caches
export function setNodeData(rawId, data) {
  const cid = resolveCanonicalId(rawId);
  nodesById.set(cid, data);
  return cid;
}

export function setLastSeen(rawId, heartbeat) {
  const cid = resolveCanonicalId(rawId);
  lastSeenMap.set(cid, heartbeat);
  return cid;
}

//--------------------------------------
export let isNight = false;
export let currentView = '2d';

export function setNight(value) {
  isNight = !!value;
}

export function setCurrentView(view) {
  currentView = ['2d', 'satellite', '3d'].includes(view) ? view : '2d';
}

export function getCurrentMapStyleUrl() {
  if (currentView === 'satellite') {
    return isNight
      ? 'mapbox://styles/mapbox/satellite-streets-v12'
      : 'mapbox://styles/mapbox/satellite-v9';
  }

  return isNight
    ? 'mapbox://styles/mapbox/dark-v11'
    : 'mapbox://styles/mapbox/light-v11';
}

export function getCurrentMapCameraPreset() {
  return currentView === '3d'
    ? { pitch: 60, bearing: -17.6 }
    : { pitch: 0, bearing: 0 };
}

// Map semantic mode
export let currentMapMode = 'network';
export function setCurrentMapMode(mode) {
  currentMapMode = (mode === 'lantern') ? 'lantern' : 'network';
}

// ---------- Time helpers ----------
export function normalizeTimestamp(raw) {
  if (raw == null) return NaN;
  if (typeof raw === 'number') return raw > 1e12 ? raw : Math.round(raw * 1000);
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (/^\d+$/.test(s)) {
      const n = Number(s);
      return n > 1e12 ? n : Math.round(n * 1000);
    }
    const p = Date.parse(s);
    return Number.isNaN(p) ? NaN : p;
  }
  return NaN;
}

export function formatExactLocal(ts) {
  try {
    if (!Number.isFinite(ts)) return '';
    return new Date(ts).toLocaleString('en-GB', {
      timeZone: 'Asia/Kuala_Lumpur',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  } catch {
    return '';
  }
}

export function formatTimeAgo(ts, now = Date.now()) {
  if (!Number.isFinite(ts)) return '-';
  const ms = Math.max(0, now - ts);
  const s = Math.floor(ms / 1000);

  if (s < 3) return 'just now';
  if (s < 60) return `${s} sec${s === 1 ? '' : 's'} ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min${m === 1 ? '' : 's'} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;

  return new Date(ts).toLocaleString('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

// ---------- Storage keys ----------
export const HEARTBEAT_STORAGE_KEY = 's5_lastSeenHeartbeats_v2';

// ---------- Status helpers ----------
export function statusColor(code) {
  switch (code) {
    case 'H1': return '#3b82f6';   // blue
    case 'H2': return '#f51212';   // red
    case 'E1': return '#f59e0b';   // amber
    case 'E2': return '#475569';   // dark
    case 'E3': return '#9333ea';   // purple
    case 'E4': return '#f97316';   // orange
    case 'NO1': return '#22c55e';  // green - normal lamp on
    case 'NO2': return '#111827';  // dark - normal lamp off
    case 'NO3': return '#facc15';  // yellow - normal lamp dim
    case 'H3': return '#14b8a6';   // teal
    case 'H4': return '#db2777';   // pink
    case 'Offline':
    default: return '#6b7280';     // grey
  }
}

// 1 hour threshold → node considered Offline
export const OFFLINE_THRESHOLD_MS = 60 * 60 * 1000;

// ---------- GeoJSON + caches ----------
export const nodesGeoJSON = { type: 'FeatureCollection', features: [] };
export const otbrGeoJSON = { type: 'FeatureCollection', features: [] };
export const findmeGeoJSON = { type: 'FeatureCollection', features: [] };

// ---------- Legend / Status Counts ----------
export const statusCount = {
  H1: 0, H2: 0, E1: 0, E2: 0, E3: 0, E4: 0, NO1: 0, NO2: 0, NO3: 0, H3: 0, H4: 0, Offline: 0,
  LAMP_ON: 0, LAMP_OFF: 0, LAMP_FAULT: 0,
  OTBR_ON: 0, OTBR_OFF: 0
};

export function computeStatusCounts() {
  // Reset counts
  Object.keys(statusCount).forEach(k => statusCount[k] = 0);

  let total = 0;
  let onlineCount = 0;
  const now = Date.now();

  for (const f of nodesGeoJSON.features) {
    total++;
    const props = f.properties || {};
    const lamp = props.lamp_state;
    const derived = props.derived_status;

    // Determine online using lastSeenMap and OFFLINE_THRESHOLD_MS.
    // map-heartbeat.js stores heartbeat objects here, not only raw timestamps.
    const lastRaw = lastSeenMap.get(resolveCanonicalId(props.eui64 || props.node_id || props.id));
    const lastTs = typeof lastRaw === 'number'
      ? lastRaw
      : normalizeTimestamp(lastRaw?.ts_ms ?? lastRaw?.timestamp ?? lastRaw?.time_stamp ?? lastRaw?.updated_at ?? lastRaw?.created_at ?? lastRaw?.last_seen);
    const propTs = normalizeTimestamp(props.ts ?? props.timestamp ?? props.time_stamp ?? props.updated_at ?? props.created_at ?? props.last_seen);
    const effectiveTs = Number.isFinite(lastTs) ? lastTs : propTs;
    const isOnline = Number.isFinite(effectiveTs) && (now - effectiveTs) < OFFLINE_THRESHOLD_MS;

    if (isOnline) {
      onlineCount++;
      if (derived && statusCount[derived] != null) statusCount[derived]++;
    } else {
      statusCount.Offline++;
    }

    // Lamp states
    const isFaulty = props.isFaultyLantern === true;
    if (isFaulty || lamp === 'fault') statusCount.LAMP_FAULT++;
    else if (lamp === 'on') statusCount.LAMP_ON++;
    else statusCount.LAMP_OFF++;
  }

  // OTBR counts
  for (const f of otbrGeoJSON.features) {
    const props = f.properties || {};
    if (props.alive) statusCount.OTBR_ON++;
    else statusCount.OTBR_OFF++;
  }

  return { ...statusCount, total, online: onlineCount };
}

export function refreshLegendCounts(root = document) {
  const counts = computeStatusCounts();

  const setText = (id, value) => {
    const el = root?.getElementById ? root.getElementById(id) : root?.querySelector?.(`#${id}`);
    if (el) el.textContent = String(value ?? 0);
  };

  setText('count-total', counts.total);
  setText('count-online', counts.online);

  [
    'H1', 'H2', 'E1', 'E2', 'E3', 'E4', 'NO1', 'NO2', 'NO3', 'H3', 'H4', 'Offline',
    'LAMP_ON', 'LAMP_OFF', 'LAMP_FAULT', 'OTBR_ON', 'OTBR_OFF'
  ].forEach((key) => {
    setText(`count-${key}`, counts[key]);
  });

  return counts;
}

// Incremental updates possible if needed
export function incrementStatusCount(key, delta = 1) {
  if (statusCount[key] != null) statusCount[key] += delta;
}

// ---------- Filters ----------
export let currentFilters = new Set([
  'H1','H2','E1','E2','E3','E4','NO1','NO2','NO3','H3','H4','Offline',
  'LAMP_ON','LAMP_OFF','LAMP_FAULT',
  'OTBR_ON','OTBR_OFF'
]);

export function setCurrentFilters(set) {
  currentFilters.clear();
  set.forEach(v => currentFilters.add(v));
}

// ---------- Camera persistence ----------
export let lastCameraState = { center: null, zoom: null, pitch: null, bearing: null };

export function setLastCameraState(map) {
  if (!map) return;
  const c = map.getCenter?.();
  lastCameraState = {
    center: c ? c.toArray() : null, // safer
    zoom: map.getZoom?.(),
    pitch: map.getPitch?.(),
    bearing: map.getBearing?.()
  };
}

export function applyLastCameraState(map) {
  if (!map || !lastCameraState.center) return;
  map.easeTo({
    center: lastCameraState.center,
    zoom: lastCameraState.zoom,
    pitch: lastCameraState.pitch,
    bearing: lastCameraState.bearing,
    duration: 0
  });
}