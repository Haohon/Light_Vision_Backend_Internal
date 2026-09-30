
// assets/js/api.js
import { getApiBase } from './config.js';

export const API_BASE = getApiBase();

// ---- utils ---------------------------------------------------------------

function setBackendOfflineFlag() {
  // Let the UI know we’re offline; other modules can read this
  window.__S5_BACKEND_OFFLINE__ = true;
}

function clearBackendOfflineFlag() {
  window.__S5_BACKEND_OFFLINE__ = false;
}

async function withTimeout(promise, ms = 8000) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms),
    ),
  ]);
}

async function parseJsonSafely(res) {
  const txt = await res.text(); // some endpoints might return empty
  if (!txt) return null;

  const ctype = res.headers.get('content-type') || '';
  if (!ctype.includes('application/json')) {
    // Non-JSON endpoint – just return raw text
    return txt;
  }

  try {
    return JSON.parse(txt);
  } catch {
    throw new Error('bad-json');
  }
}


async function safeGet(
  path,
  { timeoutMs = 8000, def = null, credentials = 'include' } = {}
) {
  const url = `${API_BASE}${path}`;
  try {
    const res = await withTimeout(
      fetch(url, { credentials }),
      timeoutMs
    );

    if (res.status === 204) {
      clearBackendOfflineFlag();
      return def;
    }

    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await parseJsonSafely(res);
    clearBackendOfflineFlag();
    return data ?? def;
  } catch (err) {
    console.warn(`[api] GET ${url} failed:`, err?.message || err);
    setBackendOfflineFlag();
    return def;
  }
}

async function safePost(
  path,
  body,
  { timeoutMs = 10000, def = null, credentials = 'include' } = {}
) {
  const url = `${API_BASE}${path}`;
  try {
    const res = await withTimeout(
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials,
        body: JSON.stringify(body ?? {}),
      }),
      timeoutMs
    );

    if (res.status === 204) {
      clearBackendOfflineFlag();
      return def;
    }

    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await parseJsonSafely(res);
    clearBackendOfflineFlag();
    return data ?? def;
  } catch (err) {
    console.warn(`[api] POST ${url} failed:`, err?.message || err);
    setBackendOfflineFlag();
    return def;
  }
}

async function safePatch(
  path,
  body,
  { timeoutMs = 10000, def = null, credentials = 'include' } = {}
) {
  const url = `${API_BASE}${path}`;
  try {
    const res = await withTimeout(
      fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials,
        body: JSON.stringify(body ?? {}),
      }),
      timeoutMs
    );

    if (res.status === 204) {
      clearBackendOfflineFlag();
      return def;
    }

    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await parseJsonSafely(res);
    clearBackendOfflineFlag();
    return data ?? def;
  } catch (err) {
    console.warn(`[api] PATCH ${url} failed:`, err?.message || err);
    setBackendOfflineFlag();
    return def;
  }
}

function unwrapArrayResponse(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.items)) return value.items;
  if (Array.isArray(value?.data)) return value.data;
  if (Array.isArray(value?.rows)) return value.rows;
  return [];
}

function queryString(params = {}) {
  const qs = new URLSearchParams();
  Object.entries(params || {}).forEach(([key, value]) => {
    if (value === null || value === undefined || value === '') return;
    qs.set(key, value);
  });
  const text = qs.toString();
  return text ? `?${text}` : '';
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function formatLocalDateTime(date) {
  return [
    date.getFullYear(),
    pad2(date.getMonth() + 1),
    pad2(date.getDate()),
  ].join('-') + 'T' + [
    pad2(date.getHours()),
    pad2(date.getMinutes()),
    pad2(date.getSeconds()),
  ].join(':');    
}

function getLastNightRange() {
  const now = new Date();

  const start = new Date(now);
  const end = new Date(now);

  start.setDate(now.getDate() - 1);
  start.setHours(19, 0, 0, 0); // 7 PM yesterday

  end.setHours(7, 0, 0, 0); // 7 AM today

  return {
    from: formatLocalDateTime(start),
    to: formatLocalDateTime(end),
  };
}

// ---- public API (safe defaults) -----------------------------------------
export async function getNodes() {
  return safeGet('/api/devices', { def: [] });
}

export async function getNodesLocations() {
  return safeGet('/api/devices/nodes_locations', { def: [] });
}

export async function getLatestHeartbeats() {
  return safeGet('/api/devices/latest-heartbeats', { def: {} });
}

export async function getHeartbeatHistory(params = {}) {
  return unwrapArrayResponse(
    await safeGet(`/api/devices/heartbeats${queryString(params)}`, {
      timeoutMs: 20000,
      def: [],
    })
  );
}

export async function getNodeHeartbeatHistory(nodeId, params = {}) {
  if (!nodeId) return [];

  return unwrapArrayResponse(
    await safeGet(
      `/api/devices/${encodeURIComponent(nodeId)}/heartbeats${queryString(params)}`,
      {
        timeoutMs: 20000,
        def: [],
      }
    )
  );
}

export async function getNodeHeartbeatLast30Days(nodeId) {
  return getNodeHeartbeatHistory(nodeId, { days: 30 });
}

export async function getNodeHeartbeatLastNight(nodeId) {
  const range = getLastNightRange();

  return getNodeHeartbeatHistory(nodeId, {
    from: range.from,
    to: range.to,
  });
}

export async function getNetworkHeatmapReplay(params = {}) {
  return safeGet(`/api/devices/heatmap-replay${queryString(params)}`, {
    timeoutMs: 15000,
    def: { frames: [], frame_count: 0, total_features: 0 },
  });
}

export async function getLanternVisualization(params = {}) {
  return safeGet(`/api/analytics/lantern-visualization${queryString(params)}`, {
    timeoutMs: 15000,
    def: {
      kpis: {},
      worst_area: null,
      affected_zones: [],
      incidents: [],
      parlimen_breakdown: [],
      geojson: { type: 'FeatureCollection', features: [] },
    },
  });
}

export async function getLanternVisualizationReplay(params = {}) {
  return safeGet(`/api/analytics/lantern-visualization/replay${queryString(params)}`, {
    timeoutMs: 20000,
    def: { frames: [], frame_count: 0, total_features: 0, total_blackouts: 0, total_late_on: 0 },
  });
}

export async function getAnalyticsLanternOverview(params = {}) {
  return safeGet(`/api/analytics/lantern-overview${queryString(params)}`, {
    timeoutMs: 15000,
    def: {
      summary: {
        total_lanterns: 0,
        expected_on: 0,
        active_tonight: 0,
        offline: 0,
        blackout_areas: 0,
        late_on_alerts: 0,
        availability_percent: 0,
        last_updated: null,
      },
      zones: [],
      incidents: [],
      lantern_light_points: [],
      heatmap_points: [],
    },
  });
}

export async function getLanternOverview(params = {}) {
  return safeGet(`/api/lantern-light-overview${queryString(params)}`, {
    timeoutMs: 15000,
    def: {
      summary: {
        total_lanterns: 0,
        expected_on: 0,
        active_tonight: 0,
        offline: 0,
        blackout_areas: 0,
        late_on_alerts: 0,
        availability_percent: 0,
        last_updated: null,
      },
      zones: [],
      incidents: [],
      lantern_light_points: [],
      heatmap_points: [],
    },
  });
}

export async function getTimeProfilePopupSummary(params = {}) {
  return safeGet(`/api/time_profile/popup-summary${queryString(params)}`, {
    timeoutMs: 10000,
    def: { ok: false, profile: null },
  });
}

export async function getAlerts(params = {}) {
  return unwrapArrayResponse(await safeGet(`/api/alerts${queryString(params)}`, { def: [] }));
}

export async function getEvents(params = {}) {
  return unwrapArrayResponse(await safeGet(`/api/events${queryString(params)}`, { def: [] }));
}

export async function getTickets(params = {}) {
  return unwrapArrayResponse(await safeGet(`/api/tickets${queryString(params)}`, { def: [] }));
}

export async function getOtaJobs(params = {}) {
  return unwrapArrayResponse(await safeGet(`/api/ota/jobs${queryString(params)}`, { def: [] }));
}

export async function acknowledgeAlert(id) {
  return safePatch(`/api/alerts/${encodeURIComponent(id)}/ack`, {}, { def: null });
}

export async function resolveAlert(id) {
  return safePatch(`/api/alerts/${encodeURIComponent(id)}/resolve`, {}, { def: null });
}

export async function createIssueFromAlert(id) {
  return safePost(`/api/alerts/${encodeURIComponent(id)}/create-issue`, {}, { def: null });
}

export async function updateMaintenanceActionNote(id, payload) {
  return safePatch(`/api/maintenance/reports/${encodeURIComponent(id)}/action-note`, payload, { def: null });
}

export async function getOtbrList() {
  return safeGet('/api/otbr', { def: [] });
}

export async function getInventoryDashboard(params = {}) {
  return safeGet(`/api/inventory/dashboard${queryString(params)}`, {
    def: { kpis: {}, rows: [], filters: {}, total_rows: 0, filtered_rows: 0 },
  });
}

export async function getLanternModels(params = {}) {
  return safeGet(`/api/inventory/lantern-models${queryString(params)}`, { def: [] });
}

export async function createLanternModel(payload) {
  return safePost('/api/inventory/lantern-models', payload, { def: null });
}

export async function createInventoryPole(payload) {
  return safePost('/api/inventory/poles', payload, { def: null });
}

export async function createInventoryAsset(payload) {
  return safePost('/api/inventory/assets', payload, { def: null });
}

export async function bindInventoryLanternToPole(poleId, payload) {
  return safePost(`/api/inventory/poles/${encodeURIComponent(poleId)}/lanterns`, payload, { def: null });
}

export async function bindInventoryNodeToLantern(lanternId, payload) {
  return safePost(`/api/inventory/lanterns/${encodeURIComponent(lanternId)}/node`, payload, { def: null });
}

export async function getOtbrCount() {
  const rows = await getOtbrList();
  return Array.isArray(rows) ? rows.length : 0;
}

export async function pollAllHeartbeats(reason = 'maintenance_dashboard') {
  return safePost('/api/devices/poll-all-heartbeats', { otbr_id: 'all', reason }, { def: null });
}

export async function pollOtbrHeartbeat(id) {
  return safePost(`/api/otbr/${encodeURIComponent(id)}/poll-heartbeat`, { reason: 'maintenance_dashboard' }, { def: null });
}

// export async function sendCommand(targets, cmd) {
//   return safePost('/api/command', { targets, cmd }, { def: {} });
// }

export async function sendCommand(targets, cmd) {
  return safePost('/api/lamp_control/send', { targets, command: cmd }, { def: {} });
}

export async function apiHealth() {
  const res = await safeGet('/api/health', { def: { ok: false } });
  if (res && typeof res === 'object' && 'ok' in res) {
    return !!res.ok;
  }
  return !!res;
}

export async function getKwhReports(params = {}) {
  return unwrapArrayResponse(
    await safeGet(`/api/kwh${queryString(params)}`, {
      timeoutMs: 20000,
      def: [],
    })
  );
}

export async function getNodeKwhReports(nodeId, params = {}) {
  if (!nodeId) return [];

  return unwrapArrayResponse(
    await safeGet(
      `/api/kwh/${encodeURIComponent(nodeId)}${queryString(params)}`,
      {
        timeoutMs: 20000,
        def: [],
      }
    )
  );
}

export async function getNodeKwhReportsLast30Days(nodeId) {
  return getNodeKwhReports(nodeId, { days: 30, limit: 100 });
}

export async function getNodeKwhReportsLastNight(nodeId) {
  return getNodeKwhReports(nodeId, {
    ...getLastNightRange(),
    limit: 100,
  });
}