// s5-web/assets/js/components/map-heartbeat.js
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
} from './20260428-map-core.js';

import {
  buildNodeFeature,
  buildOtbrFeature
} from './20260428-map-layers.js';

import { socket } from '../../socket.js';

// =====================================================
//  STALENESS + REPAINT (keep signature for lantern map)
// =====================================================
export function refreshStalenessAndRepaintNodes() {
  const nextFeatures = [];
  const now = Date.now();

  for (const [id, base] of nodesById.entries()) {
    // id in nodesById is already canonical, but this keeps it safe
    const canonicalId = resolveCanonicalId(id);
    const hb = lastSeenMap.get(canonicalId) || null;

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

    // Online → show heartbeat code (H1..H4 / E1..E4), offline → "Offline"
    const derived = isOnline ? rawStatus : 'Offline';

    nextFeatures.push(buildNodeFeature(base, hb, isOnline, derived, ts));
  }

  nodesGeoJSON.features = nextFeatures;
  const map = getMap();
  if (map?.getSource('nodes')) {
    map.getSource('nodes').setData(nodesGeoJSON);
  }
  refreshLegendCounts();
}

// =====================================================
//  LOCAL HEARTBEAT CACHE
// =====================================================
export function persistLocalHeartbeatCache() {
  try {
    const obj = Object.fromEntries(Array.from(lastSeenMap.entries()));
    localStorage.setItem(HEARTBEAT_STORAGE_KEY, JSON.stringify(obj));
  } catch (e) {
    console.warn('persistLocalHeartbeatCache failed:', e);
  }
}

export function hydrateLocalHeartbeatCache() {
  try {
    const raw = localStorage.getItem(HEARTBEAT_STORAGE_KEY);
    if (!raw) return;
    const obj = JSON.parse(raw);

    Object.entries(obj).forEach(([cacheKey, hb]) => {
      // Learn mapping first
      learnIdMapping(hb.eui64, hb.node_id);

      const canonical = resolveCanonicalId(
        hb.eui64 || hb.id || hb.node_id || cacheKey || ''
      );

      const tsCandidate =
        hb.ts_ms ??
        hb.updated_at ??
        hb.created_at ??
        hb.timestamp ??
        hb.time_stamp ??
        hb.last_seen;

      const ts = normalizeTimestamp(tsCandidate);

      const lanternStatus = hb.lantern_status || null;
      const lanternFault  = typeof hb.lantern_fault === 'number'
        ? hb.lantern_fault
        : null;
        const lanternWarning = hb.lantern_warning || null;  

      const isFaultyLantern =
        lanternFault === 1 ||
        lanternStatus === 'FAULTY';

      // 🔹 Recompute GPS state (or reuse hb.gps_timefix)
      let gpsFix = null;
      if (hb.gps_timefix != null) {
        const n = Number(hb.gps_timefix);
        gpsFix = Number.isFinite(n) ? n : null;
      }

      let gpsState = hb.gps_state || 'Unknown';
      if (!hb.gps_state && gpsFix != null) {
        gpsState = gpsFix >= 1 ? 'Good' : 'No GPS';
      }

      const normalized = {
        ...hb,
        id: canonical,
        eui64: hb.eui64 ? normalizeId(hb.eui64) : canonical,
        node_id: hb.node_id ? normalizeId(hb.node_id) : null,
        status: hb.status || hb.ack_code || 'H1',
        timestamp: Number.isFinite(ts) ? ts : NaN,
        lantern_status: lanternStatus,
        lantern_fault: lanternFault,
        isFaultyLantern,
        lantern_warning: lanternWarning,  

        gps_timefix: gpsFix,
        gps_state: gpsState,
      };

      lastSeenMap.set(canonical, normalized);
    });
  } catch (e) {
    console.warn('hydrateLocalHeartbeatCache failed:', e);
  }
}


window.addEventListener('beforeunload', persistLocalHeartbeatCache);

// =====================================================
//  INITIAL LOAD OF NODES
// =====================================================
// ---------- Initial load of nodes ----------
export async function loadInitialNodes() {
  try {
    const res = await fetch(`${API_BASE}/api/devices/nodes_locations`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data)) return;

    nodesById.clear();

    for (const device of data) {
      if (device.lat != null && device.lon != null) {
        const eui64 = normalizeId(device.eui64);
        const nodeId = normalizeId(device.node_id);

        // Teach mapping (if both exist)
        learnIdMapping(eui64, nodeId);

        // Canonical id: prefer EUI, else nodeId, else device.id
        const rawId = eui64 || nodeId || device.id || '';
        const id = resolveCanonicalId(rawId);

        const base = {
          id,
          eui64,
          node_id: nodeId,

          lat: device.lat,
          lng: device.lon,
          status: device.status,
          eui64_raw: device.eui64,
          time_stamp: device.registered_at,
          vrms: device.vrms,
          irms: device.irms,
          powerW: device.powerW,
          brightness: device.brightness,
          pf: device.pf,
          group: device.group,
          ack_code: device.ack_code,
          otbr_id: device.otbr_id ?? null,

          lantern_id: device.lantern_id ?? null,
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
    }

    refreshStalenessAndRepaintNodes();
  } catch (err) {
    console.error('Failed to load initial nodes:', err);
  }
}


// =====================================================
//  OTBR HELPERS (unchanged logic, kept for completeness)
// =====================================================
let otbrObjects = [];
let otbrUpdateIntervals = [];

function getOtbrIP(otbrObj) {
  if (!otbrObj || !otbrObj.otbr) return null;
  const { ip, ipaddr } = otbrObj.otbr;
  return ip || ipaddr || null;
}

async function updateOtbrStatus(otbrObj) {
  try {
    const ip = getOtbrIP(otbrObj);
    if (!ip) {
      otbrObj.isOnline = false;
      patchOtbrFeatureAlive(otbrObj.otbr.otbr_id, false);
      return;
    }
    const res = await fetch(`${API_BASE}/api/otbr/ping/${encodeURIComponent(ip)}`);
    let data = { alive: false };
    if (res.ok) data = await res.json().catch(() => ({ alive: false }));
    else {
      try { data = await res.json(); } catch {}
    }

    const isOnline = !!data.alive;
    otbrObj.isOnline = isOnline;
    patchOtbrFeatureAlive(otbrObj.otbr.otbr_id, isOnline);
  } catch (err) {
    console.error('Failed to update OTBR status:', err);
    otbrObj.isOnline = false;
    patchOtbrFeatureAlive(otbrObj.otbr.otbr_id, false);
  }
}

function patchOtbrFeatureAlive(otbr_id, alive) {
  const idx = otbrGeoJSON.features.findIndex(f => f.properties.otbr_id === otbr_id);
  if (idx >= 0) {
    otbrGeoJSON.features[idx].properties.alive = !!alive;
    const map = getMap();
    if (map?.getSource('otbrs')) {
      map.getSource('otbrs').setData(otbrGeoJSON);
    }
  }
}

/* 
 * =================================================================
 * Function to loadotbr
 * ================================================================
*/
export async function loadOtbr() {
  try {
    const res = await fetch(`${API_BASE}/api/otbr/locations`, {
      cache: 'no-store',
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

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
      const d = o && typeof o.dataset === 'object' && o.dataset
        ? o.dataset
        : {};

      const lat = Number.isFinite(Number(d.lat))
        ? Number(d.lat)
        : Number.isFinite(Number(o.lat))
          ? Number(o.lat)
          : NaN;

      const lon = Number.isFinite(Number(d.lon))
        ? Number(d.lon)
        : Number.isFinite(Number(o.lon))
          ? Number(o.lon)
          : NaN;

      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return;
      }

      const norm = {
        otbr_id: o.otbr_id,
        otbr_type: d.otbr_type ?? o.otbr_type ?? 'NODE_OTBR',
        eui64: d.eui64 ?? o.eui64 ?? null,
        ip: o.ip ?? o.ipaddr ?? d.ip ?? null,

        lat,
        lon,

        parlimen: d.parlimen ?? o.parlimen ?? '-',
        jalan: d.jalan ?? o.jalan ?? null,

        online: o.online === true,
        status: o.status ?? (o.online ? 'online' : 'offline'),
        last_seen_at: o.last_seen_at ?? o.lastSeenAt ?? null,
        updatedAt: o.updatedAt ?? o.updated_at ?? null,

        isOnline: o.online === true,
      };

      const obj = {
        otbr: norm,
        isOnline: norm.isOnline,
      };

      otbrObjects.push(obj);
      otbrGeoJSON.features.push(buildOtbrFeature(norm));
    });

    const map = getMap();

    if (map?.getSource('otbrs')) {
      map.getSource('otbrs').setData(otbrGeoJSON);
    }

    otbrObjects.forEach((ot) => {
      /*
       * If IP exists, verify live state by ping.
       * If no IP exists, keep DB online/offline state.
       */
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
//  HEARTBEAT CACHE (initial from backend)
// =====================================================
// ---------- Heartbeat cache from API ----------
export async function loadHeartbeatCache() {
  try {
    const res = await fetch(`${API_BASE}/api/devices/latest-heartbeats`);
    if (res.status === 204) return;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const heartbeats = (await res.json()) || {};

    Object.values(heartbeats).forEach(hb => {
      // 🔗 Learn mapping
      learnIdMapping(hb.eui64, hb.node_id);

      // ✅ Resolve canonical ID
      const canonical = resolveCanonicalId(
        hb.eui64 || hb.node_id || hb.id || ''
      );

      const tsCandidate =
        hb.ts_ms ??
        hb.updated_at ??
        hb.created_at ??
        hb.timestamp ??
        hb.time_stamp ??
        hb.last_seen;

      const ts = normalizeTimestamp(tsCandidate);

      const lanternStatus = hb.lantern_status || null;
      const lanternFault  = typeof hb.lantern_fault === 'number'
        ? hb.lantern_fault
        : null;
        const lanternWarning = hb.lantern_warning || null;

      const isFaultyLantern =
        lanternFault === 1 ||
        lanternStatus === 'FAULTY';

      // 🔹 GPS: normalise + derive state
      let gpsFix = null;
      if (hb.gps_timefix != null) {
        const n = Number(hb.gps_timefix);
        gpsFix = Number.isFinite(n) ? n : null;
      }

      let gpsState = 'Unknown';
      if (gpsFix != null) {
        gpsState = gpsFix >= 1 ? 'Good' : 'No GPS';
      }

      // 🔹 Clean group + otbr_id so they don't wipe base
      const rawGroup   = typeof hb.group   === 'string' ? hb.group.trim()   : hb.group;
      const rawOtbr    = typeof hb.otbr_id === 'string' ? hb.otbr_id.trim() : hb.otbr_id;
      const finalGroup = rawGroup && rawGroup !== '' ? rawGroup : null;
      const finalOtbr  = rawOtbr  && rawOtbr  !== '' ? rawOtbr  : null;

      const normalized = {
        ...hb,
        id: canonical,
        eui64: hb.eui64 ? normalizeId(hb.eui64) : canonical,
        node_id: hb.node_id ? normalizeId(hb.node_id) : null,
        status: hb.status || hb.ack_code || 'H1',
        timestamp: Number.isFinite(ts) ? ts : NaN,
        lantern_status: lanternStatus,
        lantern_fault: lanternFault,
        isFaultyLantern,
        lantern_warning: lanternWarning,

        // 🧷 GPS
        gps_timefix: gpsFix,
        gps_state: gpsState,

        // 🧷 cleaned so base.otbr_id / base.group can safely be used as fallback
        group:   finalGroup,
        otbr_id: finalOtbr,
      };

      lastSeenMap.set(canonical, normalized);
    });

    refreshStalenessAndRepaintNodes();
    persistLocalHeartbeatCache();
  } catch (err) {
    console.error('❌ Failed to load heartbeat cache:', err);
  }
}


// =====================================================
//  SOCKET LIVE UPDATES
// =====================================================
if (typeof socket !== 'undefined' && socket) {
  socket.off?.('connect');
  socket.off?.('disconnect');
  socket.off?.('heartbeat');
  socket.off?.('findme');

  socket.on('connect', () => {
    // console.log('✅ Connected to backend via Socket.IO');
  });

  socket.on('disconnect', () => {
    console.warn('⚠️ Disconnected from socket heartbeat stream');
  });

  // ---------- Socket live updates ----------
  socket.on('heartbeat', (data) => {
    console.log('[map-heartbeat] live heartbeat:', data);

    try {
      // 1) Normalize IDs exactly like elsewhere
      const normEui  = data.eui64   ? normalizeId(data.eui64)   : null;
      const normNode = data.node_id ? normalizeId(data.node_id) : null;

      // Teach mapping between eui64 and node_id (if both present)
      learnIdMapping(normEui, normNode);

      // 2) Resolve canonical identity (prefer EUI64, then node_id, then id)
      const rawId = normEui || normNode || (data.id ? normalizeId(data.id) : '');
      const canonical = resolveCanonicalId(rawId);

      if (!canonical) {
        console.warn('[heartbeat] Missing identity (eui64/node_id/id) in payload:', data);
        return;
      }

      // DEBUG: check whether there is a base node for this canonical id
      const hasBase = nodesById.has(canonical);
      console.log(
        '[map-heartbeat] canonical =',
        canonical,
        '| base exists =',
        hasBase
      );

      // 3) Previous cached heartbeat (from initial load or earlier live updates)
      const prev = lastSeenMap.get(canonical) || {};

      // Merge: new data wins over previous fields
      const mergedRaw = { ...prev, ...data };

      // 4) Normalize timestamp
      const tsCandidate =
        mergedRaw.ts_ms ??
        mergedRaw.updated_at ??
        mergedRaw.created_at ??
        mergedRaw.timestamp ??
        mergedRaw.time_stamp ??
        mergedRaw.last_seen;

      const ts = normalizeTimestamp(tsCandidate);

      // 5) Lantern health fields
      const lanternStatus = mergedRaw.lantern_status || null;
      const lanternFault  = typeof mergedRaw.lantern_fault === 'number'
        ? mergedRaw.lantern_fault
        : null;
      const lanternWarning = mergedRaw.lantern_warning || null;

      const isFaultyLantern =
        lanternFault === 1 ||
        lanternStatus === 'FAULTY';

      let gpsFix = null;
      if (mergedRaw.gps_timefix != null) {
        const n = Number(mergedRaw.gps_timefix);
        gpsFix = Number.isFinite(n) ? n : null;
      }

      let gpsState = 'Unknown';
      if (gpsFix != null) {
        // was: gpsFix > 1 ? 'Good' : 'No GPS';
        gpsState = gpsFix >= 1 ? 'Good' : 'No GPS';
      }

      // 6) Clean group + otbr_id (don't let empty string wipe base)
      const rawGroup   = typeof mergedRaw.group   === 'string' ? mergedRaw.group.trim()   : mergedRaw.group;
      const rawOtbr    = typeof mergedRaw.otbr_id === 'string' ? mergedRaw.otbr_id.trim() : mergedRaw.otbr_id;
      const finalGroup = rawGroup && rawGroup !== '' ? rawGroup : null;
      const finalOtbr  = rawOtbr  && rawOtbr  !== '' ? rawOtbr  : null;

      const normalized = {
        ...mergedRaw,
        id: canonical,                       // what the map uses as feature id
        eui64: normEui || canonical,
        node_id: normNode || null,
        ack_code: mergedRaw.ack_code ?? mergedRaw.status ?? 'H1',
        status:   mergedRaw.ack_code ?? mergedRaw.status ?? 'H1',
        timestamp: Number.isFinite(ts) ? ts : NaN,
        lantern_status: lanternStatus,
        lantern_fault: lanternFault,
        isFaultyLantern,
        lantern_warning: lanternWarning,
        group:   finalGroup,
        otbr_id: finalOtbr,

        gps_timefix: gpsFix,
        gps_state: gpsState,
        
      };

      // 7) Cache latest heartbeat by canonical id
      lastSeenMap.set(canonical, normalized);

      // 8) Rebuild node features + repaint
      refreshStalenessAndRepaintNodes();
    } catch (err) {
      console.error('[heartbeat] error processing data:', err, data);
    }
  });


  // ---------------- FINDME -----------------
  const streetViewOpened = {};
  socket.on('findme', (data) => {
    const rawId = (
      data.eui64 ||
      data.node_id ||
      'UNKNOWN'
    ).toString();

    const idNorm = rawId.replace(/^0x/i, '').toUpperCase();

    const lat = parseFloat(data.lat);
    const lon = parseFloat(data.lon);
    if (isNaN(lat) || isNaN(lon)) return;

    findmeGeoJSON.features = [{
      type: 'Feature',
      id: `findme-${idNorm}`,
      properties: { id: idNorm, fallback: !!data._fallback },
      geometry: { type: 'Point', coordinates: [lon, lat] }
    }];

    const map = getMap();
    if (map?.getSource('findme')) map.getSource('findme').setData(findmeGeoJSON);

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
//  LAST-SEEN TICKER & HALO (unchanged)
// =====================================================
let lastSeenTickerStarted = false;

export function startLastSeenTicker() {
  if (lastSeenTickerStarted) return;
  lastSeenTickerStarted = true;

  const formatTimeAgoFn = window._formatTimeAgoForPopup;
  const formatExactLocalFn = window._formatExactLocalForPopup;

  setInterval(() => {
    const els = document.querySelectorAll('.time-ago[data-ts]');
    if (!els.length) return;

    const now = Date.now();

    els.forEach(el => {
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
  }, 10_000);
}

// ---------- Halo pulse ----------
let pulseDir = 1;
let pulseScale = 1.0;
let haloPulseInterval = null;

export function startGlobalHaloPulse() {
  if (haloPulseInterval) return;

  haloPulseInterval = setInterval(() => {
    const map = getMap();
    if (!map) return;

    const hasLayer = !!map.getLayer('nodes-halo');
    if (!hasLayer) return;

    const step = 0.18;
    const minScale = 0.2;
    const maxScale = 1.2;

    pulseScale += step * pulseDir;
    if (pulseScale >= maxScale) pulseDir = -1;
    if (pulseScale <= minScale) pulseDir = 1;

    const radiusExpr = [
      'interpolate', ['linear'], ['zoom'],
      10, 5 * pulseScale,
      16, 18 * pulseScale
    ];

    const opacityBase = 0.2;
    const opacityAmp  = 0.8;
    const opacity = Math.max(
      0.05,
      Math.min(0.35, opacityBase + opacityAmp * Math.sin(pulseScale * Math.PI))
    );

    try {
      map.setPaintProperty('nodes-halo', 'circle-radius', radiusExpr);
      map.setPaintProperty('nodes-halo', 'circle-opacity', opacity);
    } catch (err) {
      console.error('[HALO] Failed to update halo paint:', err);
    }
  }, 150);
}
