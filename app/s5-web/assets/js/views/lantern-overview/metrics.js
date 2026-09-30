export const REFRESH_MS = Number(window.__S5_LANTERN_OVERVIEW_REFRESH_MS__ || 30000);
export const NIGHT_START_HOUR = 19;
export const NIGHT_END_HOUR = 7;
export const STALE_HEARTBEAT_SECONDS = Number(window.__S5_STALE_HEARTBEAT_SECONDS__ || 10 * 60);

// Visual trust threshold for Lantern Overview.
// If a lantern heartbeat is older than this, do not trust the last ON/brightness state.
export const NO_HEARTBEAT_SECONDS = Number(window.__S5_NO_HEARTBEAT_SECONDS__ || 180);

// Longer operational threshold used for critical/offline reporting.
export const OFFLINE_HEARTBEAT_SECONDS = Number(window.__S5_OFFLINE_HEARTBEAT_SECONDS__ || 60 * 60);
const LANTERN_POWER_ON_WATTS = 10;

export function fmtNumber(value) {
  return Number(value || 0).toLocaleString('en-US');
}

export function fmtPercent(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `${n.toFixed(1)}%` : '0.0%';
}

export function fmtDateTime(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '--';
  return date.toLocaleString('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function fmtTimeOnly(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '--';
  return date.toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function fmtDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value)) return '--';
  if (value < 60) return `${Math.max(0, Math.floor(value))}s ago`;
  if (value < 3600) return `${Math.floor(value / 60)}m ago`;
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  return minutes ? `${hours}h ${minutes}m ago` : `${hours}h ago`;
}

export function secondsAgo(dateValue) {
  if (!dateValue) return null;
  const t = new Date(dateValue).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((Date.now() - t) / 1000));
}

export function pointHeartbeatAgeSeconds(point = {}) {
  const rawAge = point.heartbeat_age_seconds ?? point.heartbeatAgeSeconds;

  // Important: Number(null) is 0, so do not convert null/undefined/empty string directly.
  // A missing age must remain unknown so the overview does not falsely trust stale ON data.
  if (rawAge !== null && rawAge !== undefined && rawAge !== '') {
    const parsedAge = Number(rawAge);
    if (Number.isFinite(parsedAge)) return parsedAge;
  }

  return secondsAgo(point.last_seen ?? point.lastSeen ?? point.updated_at ?? point.updatedAt);
}

export function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeClass(value, fallback = 'normal') {
  const text = String(value || fallback).toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  return text || fallback;
}

export function normalizeEui64(value = '') {
  return String(value ?? '')
    .trim()
    .replace(/[^a-fA-F0-9]/g, '')
    .toUpperCase();
}

export function normalizeLanternId(value = '') {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, '')
    .toUpperCase();
}

function normalizeStatusText(value, fallback = 'off') {
  return String(value || fallback).trim().toLowerCase().replace(/\s+/g, '_');
}

function numericValue(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function hasMeasuredLanternPower(point = {}) {
  const pwr = numericValue(point.pwr ?? point.power);
  return pwr !== null && pwr > LANTERN_POWER_ON_WATTS;
}

export function isNoHeartbeatStatus(value) {
  return ['offline', 'no_heartbeat', 'no-heartbeat', 'stale', 'unknown'].includes(
    String(value || '').trim().toLowerCase().replace(/\s+/g, '_'),
  );
}

export function normalizePointStatus(point = {}) {
  const explicitStatus = normalizeStatusText(
    point.current_state || point.status || point.lantern_status || point.lamp_status || point.lamp_state || '',
    '',
  );
  const heartbeatAge = pointHeartbeatAgeSeconds(point);

  if (isNoHeartbeatStatus(explicitStatus)) {
    return explicitStatus === 'offline' ? 'offline' : 'no_heartbeat';
  }

  if (Number.isFinite(heartbeatAge) && heartbeatAge >= OFFLINE_HEARTBEAT_SECONDS) {
    return 'offline';
  }

  if (['faulty', 'blackout', 'power_loss'].includes(explicitStatus)) return explicitStatus;
  if (['on', 'off', 'dim'].includes(explicitStatus)) {
    const measuredPowerOn = hasMeasuredLanternPower(point);
    const brightness = clamp(point.brightness ?? point.dimming ?? point.dim ?? 0, 0, 100);
    if (measuredPowerOn && brightness > 0 && brightness < 100) return 'dim';
    if (measuredPowerOn) return 'on';
    return 'off';
  }

  if (heartbeatAge == null || (Number.isFinite(heartbeatAge) && heartbeatAge >= NO_HEARTBEAT_SECONDS)) {
    return 'no_heartbeat';
  }

  // Never default to ON. If the backend does not tell us a valid state, treat it as OFF.
  return explicitStatus || 'off';
}

export function classifyFreshness(seconds) {
  if (seconds == null) return 'unknown';
  if (seconds <= 60) return 'excellent';
  if (seconds <= 180) return 'good';
  if (seconds <= STALE_HEARTBEAT_SECONDS) return 'warning';
  return 'critical';
}

export function freshnessLabel(value) {
  const labels = {
    excellent: 'Excellent',
    good: 'Good',
    warning: 'Delayed',
    critical: 'Stale',
    unknown: 'Unknown',
  };
  return labels[value] || 'Unknown';
}

function freshnessScore(value) {
  const scores = {
    excellent: 99.8,
    good: 96.0,
    warning: 78.0,
    critical: 42.0,
    unknown: 0,
  };
  return scores[value] ?? 0;
}

export function isNightOperationActive(date = new Date()) {
  const hourText = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
  const [hour, minute] = hourText.split(':').map(Number);
  const value = hour + minute / 60;
  return value >= NIGHT_START_HOUR || value < NIGHT_END_HOUR;
}

export function operationWindowText() {
  return isNightOperationActive() ? 'Night Operation Active' : 'Outside Operation Window';
}

function resolveLng(point = {}) {
  return point.lng ?? point.lon ?? point.location_lng ?? point.location_lon ?? point.longitude;
}

function resolveLat(point = {}) {
  return point.lat ?? point.location_lat ?? point.latitude;
}

function normalizeLanternPoint(point = {}) {
  const lanternId = normalizeLanternId(point.lantern_id ?? point.lanternId ?? point.lanternID ?? point.asset_id ?? point.assetId);
  if (!lanternId) return null;

  const lat = Number(resolveLat(point));
  const lng = Number(resolveLng(point));
  const status = normalizePointStatus(point);
  const noHeartbeat = isNoHeartbeatStatus(status);
  const rawBrightness = clamp(point.brightness ?? point.dimming ?? point.dim ?? 0, 0, 100);

  // Do not carry old ON brightness into the overview when heartbeat is stale/missing.
  const brightness = noHeartbeat ? 0 : rawBrightness;

  return {
    ...point,
    lantern_id: lanternId,
    eui64: normalizeEui64(point.eui64 ?? point.EUI64),
    node_id: point.node_id || point.nodeId || '',
    otbr_id: point.otbr_id || point.otbrId || point.gateway_id || '',
    group_id: point.group_id || point.groupId || '',
    lat: Number.isFinite(lat) ? lat : null,
    lng: Number.isFinite(lng) ? lng : null,
    lon: Number.isFinite(lng) ? lng : null,
    jalan: point.jalan || point.road || point.street || null,
    parlimen: point.parlimen || 'Unknown',
    status,
    current_state: status,
    brightness,
    expected_on: point.expected_on === true || point.expectedOn === true,
    active_profile: point.active_profile ?? point.auto_profile ?? point.activeProfile ?? '',
    auto_profile: point.auto_profile ?? point.active_profile ?? point.activeProfile ?? '',
    control_profile: point.control_profile ?? point.ctrl_profile ?? point.controlProfile ?? '',
    lamp_mode: point.lamp_mode || point.ctrl_mode || point.lampMode || '',
    last_seen: point.last_seen || point.lastSeen || point.updated_at || point.updatedAt || null,
  };
}

function pointFreshnessTime(point = {}) {
  const candidates = [point.last_seen, point.updated_at, point.created_at];
  for (const value of candidates) {
    const time = value ? new Date(value).getTime() : NaN;
    if (Number.isFinite(time)) return time;
  }
  return 0;
}

function dedupeByLanternId(points = []) {
  const byLantern = new Map();
  points.forEach((point) => {
    const normalized = normalizeLanternPoint(point);
    if (!normalized) return;

    const previous = byLantern.get(normalized.lantern_id);
    if (!previous || pointFreshnessTime(normalized) >= pointFreshnessTime(previous)) {
      byLantern.set(normalized.lantern_id, normalized);
    }
  });
  return [...byLantern.values()];
}

function normalizeKey(value = '') {
  return String(value ?? '').trim().toUpperCase();
}

function normalizeZone(zone = {}, points = []) {
  // Ensure zone has parlimen field. If missing or 'Unknown', derive from points in this zone.
  const zoneName = String(zone.zone_name || zone.jalan || 'Unknown').trim();
  let parlimen = String(zone.parlimen || '').trim();

  if (!parlimen || parlimen === 'Unknown') {
    // Try to find parlimen from points that belong to this zone
    const jalanName = String(zone.jalan || '').trim();
    const matchingPoints = points.filter((point) => {
      const pointJalan = String(point.jalan || point.road || point.street || '').trim();
      const pointZoneName = pointJalan || String(point.parlimen || 'Unknown').trim();
      return normalizeKey(pointZoneName) === normalizeKey(zoneName);
    });

    if (matchingPoints.length > 0) {
      // Use parlimen from the first matching point
      const firstPoint = matchingPoints[0];
      parlimen = String(firstPoint.parlimen || 'Unknown').trim() || 'Unknown';
    } else {
      // Fallback to 'Unknown' if no matching points
      parlimen = 'Unknown';
    }
  }

  return {
    ...zone,
    parlimen,
    zone_name: zone.zone_name || zoneName,
    jalan: zone.jalan || null,
    center: zone.center || null,
  };
}

export function normalizeOverviewPayload(payload = {}) {
  const rawPoints = Array.isArray(payload.lantern_light_points)
    ? payload.lantern_light_points
    : Array.isArray(payload.lantern_points)
      ? payload.lantern_points
      : Array.isArray(payload.heatmap_points)
        ? payload.heatmap_points
        : Array.isArray(payload.points)
          ? payload.points
          : [];

  const points = dedupeByLanternId(rawPoints);
  const rawZones = Array.isArray(payload.zones) ? payload.zones : [];
  const zones = rawZones.map((zone) => normalizeZone(zone, points));

  return {
    summary: payload.summary || {},
    zones,
    incidents: Array.isArray(payload.incidents) ? payload.incidents : [],
    lantern_light_points: points,
    heatmap_points: points,
    points,
  };
}

function scoreIncident(item = {}) {
  const type = normalizeStatusText(item.type || item.status || '');
  const typeWeight = type === 'blackout' ? 6 : type === 'power_loss' ? 4 : ['faulty', 'fault', 'lamp_fault'].includes(type) ? 3 : 1;
  return typeWeight * Number(item.count || 1) + Number(item.duration_minutes || 0) / 10;
}

export function isDisplayIncident(item = {}) {
  const type = normalizeStatusText(item.type || item.status || '');
  return !['late_on', 'late-on', 'late', 'offline', 'no_heartbeat', 'no-heartbeat'].includes(type);
}

export function getPriorityIncident(payload, metrics) {
  const incidents = (Array.isArray(payload.incidents) ? payload.incidents : []).filter(isDisplayIncident);

  if (incidents.length) {
    const incident = [...incidents].sort((a, b) => scoreIncident(b) - scoreIncident(a))[0];
    const lanternId = normalizeLanternId(incident.lantern_id ?? incident.lanternId ?? incident.lanternID);
    return {
      type: safeClass(incident.type || incident.severity || 'warning'),
      title: incident.title || lanternId || incident.zone || 'Priority incident',
      subtitle: `${fmtNumber(incident.count || 1)} affected | ${fmtNumber(incident.duration_minutes || 0)} min`,
      message: incident.parlimen || incident.zone || 'Tap to inspect this incident on the map.',
      lat: incident.lat,
      lng: incident.lng ?? incident.lon,
      action: 'Inspect on map',
    };
  }

  if (!metrics?.isNight) {
    return {
      type: 'day',
      title: 'Outside Operation Window',
      subtitle: 'No active blackouts',
      message: `Lantern ON/OFF performance is evaluated from ${String(NIGHT_START_HOUR).padStart(2, '0')}:00 to ${String(NIGHT_END_HOUR).padStart(2, '0')}:00.`,
      action: 'Show map',
    };
  }

  return {
    type: 'normal',
    title: 'All systems operational',
    subtitle: 'No priority incident',
    message: 'No active blackout or critical incident is reported.',
    action: 'Show overview',
  };
}

function isPointLit(point = {}) {
  const status = normalizePointStatus(point);
  if (isNoHeartbeatStatus(status) || ['blackout', 'power_loss', 'faulty', 'off'].includes(status)) return false;
  return hasMeasuredLanternPower(point);
}

export function deriveLanternOverviewMetrics(payload) {
  const summary = payload.summary || {};
  const points = payload.points || payload.lantern_light_points || [];
  const total = Number(summary.total_lanterns || summary.total || points.length || 0);
  const expected = Number(summary.expected_on || points.filter((p) => p.expected_on === true).length || 0);
  const active = Number(summary.active_tonight || summary.active || points.filter(isPointLit).length || 0);
  const offlineByHeartbeat = points.filter((p) => isNoHeartbeatStatus(normalizePointStatus(p))).length;
  const offline = Math.max(Number(summary.offline || 0), offlineByHeartbeat);
  const blackout = Number(summary.blackout || points.filter((p) => normalizePointStatus(p) === 'blackout').length || 0);
  const powerLoss = Number(summary.power_loss || points.filter((p) => normalizePointStatus(p) === 'power_loss').length || 0);
  const on = points.filter((p) => normalizePointStatus(p) === 'on').length;
  const off = points.filter((p) => normalizePointStatus(p) === 'off').length;
  const dim = points.filter((p) => normalizePointStatus(p) === 'dim').length;
  const faulty = points.filter((p) => ['faulty', 'fault', 'lamp_fault'].includes(normalizePointStatus(p))).length;
  const lastUpdatedAge = secondsAgo(summary.last_updated || summary.updated_at || summary.updatedAt);
  const dataFreshness = classifyFreshness(lastUpdatedAge);
  const heartbeatAges = points
    .map(pointHeartbeatAgeSeconds)
    .map(Number)
    .filter((value) => Number.isFinite(value));
  const staleCount = heartbeatAges.filter((age) => age > STALE_HEARTBEAT_SECONDS).length;
  const criticalStaleCount = heartbeatAges.filter((age) => age >= NO_HEARTBEAT_SECONDS).length;
  const oldestHeartbeatAge = heartbeatAges.length ? Math.max(...heartbeatAges) : null;
  const visibleIncidentCount = (Array.isArray(payload.incidents) ? payload.incidents : []).filter(isDisplayIncident).length;
  const activeAlerts = blackout + visibleIncidentCount;
  const availabilityPercent = Number.isFinite(Number(summary.availability_percent))
    ? Number(summary.availability_percent)
    : total > 0
      ? ((total - offline) / total) * 100
      : 0;
  const heartbeatSuccessPercent = Number.isFinite(Number(summary.heartbeat_success_percent))
    ? Number(summary.heartbeat_success_percent)
    : total > 0
      ? ((total - criticalStaleCount) / total) * 100
      : freshnessScore(dataFreshness);
  const dataHealthPercent = Number.isFinite(Number(summary.data_health_percent))
    ? Number(summary.data_health_percent)
    : Math.min(freshnessScore(dataFreshness), heartbeatSuccessPercent || 100);

  const metrics = {
    isNight: isNightOperationActive(),
    operationText: operationWindowText(),
    total,
    expected,
    active,
    on,
    off,
    dim,
    faulty,
    offline,
    blackout,
    powerLoss,
    lastUpdatedAge,
    dataFreshness,
    staleCount,
    criticalStaleCount,
    oldestHeartbeatAge,
    activeAlerts,
    availabilityPercent,
    heartbeatSuccessPercent,
    dataHealthPercent,
    activeRatioPercent: expected > 0 ? (active / expected) * 100 : 0,
    offlinePercent: total > 0 ? (offline / total) * 100 : 0,
  };

  metrics.priorityIncident = getPriorityIncident(payload, metrics);
  return metrics;
}
