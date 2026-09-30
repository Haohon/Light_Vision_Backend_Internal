import {
  clamp,
  isDisplayIncident,
  isNoHeartbeatStatus,
  normalizeEui64,
  normalizeLanternId,
  normalizePointStatus,
  pointHeartbeatAgeSeconds,
  safeClass,
} from './metrics.js';

const PARLIMEN_GEOJSON_URL = '/assets/data/geojson/kuala-lumpur-parlimen.geojson';
const LANTERN_MARKER_MIN_ZOOM = 16.2;
const OPERATIONAL_ZONE_MAX_ZOOM = 16.2;
const LANTERN_POWER_ON_WATTS = 10;

const OVERLAY_LAYERS = {
  glow: [
    'lantern-light-off-halo',
    'lantern-light-off-core',
    'lantern-light-halo-wide',
    'lantern-light-halo-mid',
    'lantern-light-glow-core',
    'lantern-light-dim-glow',
  ],
  markers: [
    'lantern-point-marker-ring',
    'lantern-point-marker-core',
    'lantern-status-marker-halo',
    'lantern-status-marker-ring',
    'lantern-status-marker-core',
    'lantern-status-marker-icon',
  ],
  zoneAlerts: [
    'zone-alert-aura',
    'zone-alert-marker-ring',
    'zone-alert-marker-core',
    'zone-alert-marker-icon',
    'zone-alert-marker-label',
  ],
  boundaries: ['overview-boundary-fill', 'overview-boundary-line', 'overview-boundary-selected-fill', 'overview-boundary-selected-line'],
};

const VIEW_MODE_PRESETS = {
  all: { glow: true, markers: true, zoneAlerts: true, boundaries: true },
  glow: { glow: true, markers: false, zoneAlerts: false, boundaries: false },
  zones: { glow: true, markers: true, zoneAlerts: true, boundaries: true },
};

let overviewMap = null;
let currentViewMode = 'all';
let overlayVisibility = { ...VIEW_MODE_PRESETS.all };
let selectedLanternHandler = null;
let parlimenBoundaryData = null;
let selectedParlimenName = '';
let selectedJalanName = '';
let selectedLanternId = '';
let selectedLanternMarker = null;

const POINT_LAYER_BASE_FILTERS = {
  'lantern-light-off-halo': ['==', ['get', 'is_off'], true],
  'lantern-light-off-core': ['==', ['get', 'is_off'], true],
  'lantern-light-halo-wide': ['==', ['get', 'is_lit'], true],
  'lantern-light-halo-mid': ['==', ['get', 'is_lit'], true],
  'lantern-light-dim-glow': ['all', ['==', ['get', 'is_lit'], true], ['==', ['get', 'light_state'], 'watch']],
  'lantern-light-glow-core': ['==', ['get', 'is_lit'], true],
  'lantern-point-marker-ring': ['==', ['get', 'is_marker_visible'], true],
  'lantern-point-marker-core': ['==', ['get', 'is_marker_visible'], true],
  'lantern-status-marker-halo': ['in', ['get', 'marker_state'], ['literal', ['blackout', 'power_loss', 'faulty']]],
  'lantern-status-marker-ring': ['in', ['get', 'marker_state'], ['literal', ['blackout', 'power_loss', 'faulty']]],
  'lantern-status-marker-core': ['in', ['get', 'marker_state'], ['literal', ['blackout', 'power_loss', 'faulty']]],
  'lantern-status-marker-icon': ['in', ['get', 'marker_state'], ['literal', ['blackout', 'power_loss']]],
};

function resolveLng(point = {}) {
  return Number(point.lng ?? point.lon ?? point.location_lng ?? point.location_lon ?? point.longitude);
}

function resolveLat(point = {}) {
  return Number(point.lat ?? point.location_lat ?? point.latitude);
}

function isDimStatus(status) {
  return String(status || '').toLowerCase() === 'dim';
}

function numericValue(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function hasMeasuredLanternPower(point = {}) {
  const pwr = numericValue(point.pwr ?? point.power);
  return pwr !== null && pwr > LANTERN_POWER_ON_WATTS;
}

function visualStatusForPoint(rawStatus, measuredPowerOn, brightness) {
  if (isNoHeartbeatStatus(rawStatus)) return rawStatus;
  if (['blackout', 'power_loss', 'faulty'].includes(rawStatus)) return rawStatus;
  if (measuredPowerOn && brightness > 0 && brightness < 100) return 'dim';
  if (measuredPowerOn) return 'on';
  return 'off';
}

function markerColorExpression({ core = false } = {}) {
  return [
    'match', ['get', 'current_state'],
    'blackout', core ? '#111827' : '#000000',
    'power_loss', core ? '#fdba74' : '#f97316',
    'faulty', core ? '#fecaca' : '#ef4444',
    'dim', core ? '#fde68a' : '#fbbf24',
    'off', core ? '#475569' : '#64748b',
    'on', core ? '#fff4b8' : '#facc15',
    'offline', core ? '#cbd5e1' : '#64748b',
    core ? '#cbd5e1' : '#94a3b8',
  ];
}

function brightnessScaledZoomExpression(stops, fallback = 0.65) {
  const brightness = ['coalesce', ['get', 'brightness_factor'], fallback];
  const expression = ['interpolate', ['linear'], ['zoom']];

  stops.forEach(([zoom, value]) => {
    expression.push(zoom, ['*', value, brightness]);
  });

  return expression;
}

function lightPointGeoJSON(points = []) {
  return {
    type: 'FeatureCollection',
    features: points
      .map((point) => {
        const lanternId = normalizeLanternId(point.lantern_id ?? point.lanternId ?? point.lanternID);
        const lat = resolveLat(point);
        const lng = resolveLng(point);

        // Lantern Overview is an asset view, not a raw device diagnostics view.
        // If the asset has no lantern_id or GPS, do not put it on the light map.
        if (!lanternId || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;

        const rawStatus = normalizePointStatus(point);
        const noHeartbeat = rawStatus === 'offline' || isNoHeartbeatStatus(rawStatus);
        const rawBrightness = clamp(point.brightness ?? point.dimming ?? point.dim ?? 0, 0, 100);
        const measuredPowerOn = hasMeasuredLanternPower(point);
        const status = visualStatusForPoint(rawStatus, measuredPowerOn, rawBrightness);

        // No heartbeat/offline is data confidence, not trusted light output.
        // Never render stale last-known brightness as active yellow/orange glow.
        const isOperationalIssue = ['blackout', 'power_loss', 'faulty'].includes(status);
        const isLit = measuredPowerOn && !noHeartbeat && !isOperationalIssue;
        const brightness = isLit ? rawBrightness : 0;
        const glowIntensity = isLit ? clamp(point.glow_intensity ?? (brightness / 100), 0.15, 1) : 0;
        const brightnessFactor = isLit ? clamp(brightness > 0 ? brightness / 100 : glowIntensity, 0.12, 1) : 0;
        const heartbeatAgeValue = pointHeartbeatAgeSeconds(point);
        const heartbeatAge = Number(heartbeatAgeValue);

        const isOff = !isLit && status === 'off';
        const lightState = isLit && isDimStatus(status) ? 'watch' : 'normal';
        const markerState = status;
        const isMarkerVisible = true;

        return {
          type: 'Feature',
          id: lanternId,
          geometry: { type: 'Point', coordinates: [lng, lat] },
          properties: {
            lantern_id: lanternId,
            eui64: normalizeEui64(point.eui64 ?? point.EUI64),
            node_id: point.node_id || '',
            otbr_id: point.otbr_id || point.gateway_id || '',
            group_id: point.group_id || '',
            status,
            current_state: status,
            brightness,
            brightness_factor: brightnessFactor,
            is_lit: isLit,
            is_off: isOff,
            is_marker_visible: isMarkerVisible,
            data_state: noHeartbeat ? 'no_heartbeat' : 'trusted',
            light_state: lightState,
            marker_state: markerState,
            expected_on: point.expected_on === true,
            last_seen: point.last_seen || null,
            heartbeat_age_seconds: Number.isFinite(heartbeatAge) ? heartbeatAge : null,
            glow_intensity: glowIntensity,
            parlimen: point.parlimen || 'Unknown',
            active_profile: point.active_profile ?? point.auto_profile ?? '',
            auto_profile: point.auto_profile ?? point.active_profile ?? '',
            control_profile: point.control_profile ?? point.ctrl_profile ?? '',
            lamp_mode: point.lamp_mode || point.ctrl_mode || '',
            vrms: point.vrms ?? '',
            irms: point.irms ?? '',
            power: point.power ?? point.pwr ?? '',
            pwr: point.pwr ?? point.power ?? '',
            pf: point.pf ?? '',
            firmware_version: point.firmware_version || point.fw_version || '',
            jalan: point.jalan || point.road || point.street || '',
          },
        };
      })
      .filter(Boolean),
  };
}

function zoneGeoJSON(zones = []) {
  return {
    type: 'FeatureCollection',
    features: zones
      .filter((zone) => Number.isFinite(Number(zone.center?.lat)) && Number.isFinite(Number(zone.center?.lng ?? zone.center?.lon)))
      .map((zone) => {
        const blackout = Number(zone.blackout || 0);
        const powerLoss = Number(zone.power_loss || 0);
        const faulty = Number(zone.faulty || 0);
        const zoneState = blackout > 0 ? 'blackout' : powerLoss > 0 ? 'power_loss' : faulty > 0 ? 'faulty' : 'normal';
        const affected = blackout + powerLoss + faulty;
        const statusLabel = [
          blackout ? `${blackout} blackout` : '',
          powerLoss ? `${powerLoss} power loss` : '',
          faulty ? `${faulty} fault` : '',
        ].filter(Boolean).join(' | ');
        return {
          type: 'Feature',
          id: zone.zone_id || zone.zone_name || zone.parlimen,
          geometry: { type: 'Point', coordinates: [Number(zone.center.lng ?? zone.center.lon), Number(zone.center.lat)] },
          properties: {
            zone_id: zone.zone_id || '',
            zone_name: zone.zone_name || zone.parlimen || 'Unknown',
            jalan: zone.jalan || zone.zone_name || '',
            parlimen: zone.parlimen || 'Unknown',
            total: Number(zone.total || 0),
            expected_on: Number(zone.expected_on || 0),
            active: Number(zone.active || 0),
            on: Number(zone.on || 0),
            off: Number(zone.off || 0),
            blackout,
            power_loss: powerLoss,
            faulty,
            affected,
            zone_state: zoneState,
            status_label: statusLabel || `${affected} affected`,
            offline: Number(zone.offline || 0),
            under_observation: Number(zone.under_observation || 0),
            availability_percent: Number(zone.availability_percent || 0),
            severity: safeClass(zone.severity || 'normal'),
          },
        };
      }),
  };
}

function incidentGeoJSON(incidents = []) {
  return {
    type: 'FeatureCollection',
    features: incidents
      .filter(isDisplayIncident)
      .filter((item) => Number.isFinite(Number(item.lat)) && Number.isFinite(Number(item.lng ?? item.lon)))
      .map((item) => ({
        type: 'Feature',
        id: item.id || item.lantern_id || `${item.type || 'incident'}-${item.lat}-${item.lng ?? item.lon}`,
        geometry: { type: 'Point', coordinates: [Number(item.lng ?? item.lon), Number(item.lat)] },
        properties: {
          id: item.id || '',
          lantern_id: normalizeLanternId(item.lantern_id ?? item.lanternId ?? item.lanternID),
          title: item.title || item.lantern_id || item.zone || 'Incident',
          type: safeClass(item.type || 'incident'),
          severity: safeClass(item.severity || item.type || 'warning'),
          count: Number(item.count || 0),
          zone: item.zone || item.parlimen || 'Unknown',
          jalan: item.jalan || item.zone || '',
          parlimen: item.parlimen || item.zone || 'Unknown',
          duration_minutes: Number(item.duration_minutes || 0),
          last_seen: item.last_seen || null,
        },
      })),
  };
}

function setSourceData(id, data) {
  const source = overviewMap?.getSource(id);
  if (source) source.setData(data);
}

function setLayerVisibility(layerId, visible) {
  if (overviewMap?.getLayer(layerId)) {
    overviewMap.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
  }
}

function parlimenPointExpression() {
  return ['upcase', ['coalesce', ['get', 'parlimen'], '']];
}

function withSelectedParlimenFilter(baseFilter) {
  const normalized = String(selectedParlimenName || '').trim().toUpperCase();
  if (!normalized) return baseFilter;
  return ['all', baseFilter, ['==', parlimenPointExpression(), normalized]];
}

function applySelectedParlimenPointFilters() {
  if (!overviewMap) return;
  Object.entries(POINT_LAYER_BASE_FILTERS).forEach(([layerId, baseFilter]) => {
    if (overviewMap.getLayer(layerId)) {
      overviewMap.setFilter(layerId, withSelectedParlimenFilter(baseFilter));
    }
  });
}

function applyOverlayVisibility() {
  applySelectedParlimenPointFilters();
  OVERLAY_LAYERS.glow.forEach((id) => setLayerVisibility(id, overlayVisibility.glow));
  OVERLAY_LAYERS.markers.forEach((id) => setLayerVisibility(id, overlayVisibility.markers));
  OVERLAY_LAYERS.zoneAlerts.forEach((id) => setLayerVisibility(id, overlayVisibility.zoneAlerts));
  OVERLAY_LAYERS.boundaries.forEach((id) => setLayerVisibility(id, overlayVisibility.boundaries));
}

export function setLanternOverviewViewMode(mode) {
  currentViewMode = VIEW_MODE_PRESETS[mode] ? mode : 'all';
  overlayVisibility = { ...VIEW_MODE_PRESETS[currentViewMode] };
  applyOverlayVisibility();

  document.querySelectorAll('[data-view-mode]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.viewMode === currentViewMode);
  });
}

async function loadBoundaries() {
  try {
    const res = await fetch(PARLIMEN_GEOJSON_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    parlimenBoundaryData = data;

    if (!overviewMap.getSource('overview-boundaries')) {
      overviewMap.addSource('overview-boundaries', { type: 'geojson', data });
      overviewMap.addLayer({
        id: 'overview-boundary-fill',
        type: 'fill',
        source: 'overview-boundaries',
        paint: {
          'fill-color': '#d97706',
          'fill-opacity': 0,
        },
      });
      overviewMap.addLayer({
        id: 'overview-boundary-line',
        type: 'line',
        source: 'overview-boundaries',
        paint: {
          'line-color': 'rgba(251, 191, 36, 0.32)',
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.7, 14, 1.4],
        },
      });
      overviewMap.addLayer({
        id: 'overview-boundary-selected-fill',
        type: 'fill',
        source: 'overview-boundaries',
        filter: ['==', ['upcase', ['coalesce', ['get', 'Parliament'], ['get', 'parlimen'], ['get', 'name'], '']], ''],
        paint: {
          'fill-color': '#facc15',
          'fill-opacity': 0,
        },
      });
      overviewMap.addLayer({
        id: 'overview-boundary-selected-line',
        type: 'line',
        source: 'overview-boundaries',
        filter: ['==', ['upcase', ['coalesce', ['get', 'Parliament'], ['get', 'parlimen'], ['get', 'name'], '']], ''],
        paint: {
          'line-color': '#fde68a',
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.6, 14, 3.4],
          'line-opacity': 0.95,
        },
      });
      applyOverlayVisibility();
    }
  } catch (err) {
    console.warn('[LanternOverview] boundary load failed:', err.message);
  }
}

function registerStatusIcons() {
  const drawIcon = (name, draw) => {
    if (overviewMap.hasImage(name)) return;
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    draw(ctx);
    overviewMap.addImage(name, ctx.getImageData(0, 0, 64, 64), { pixelRatio: 2 });
  };

  drawIcon('lantern-power-loss-icon', (ctx) => {
    ctx.beginPath();
    ctx.moveTo(36, 7);
    ctx.lineTo(15, 35);
    ctx.lineTo(30, 35);
    ctx.lineTo(25, 57);
    ctx.lineTo(50, 27);
    ctx.lineTo(35, 27);
    ctx.closePath();
    ctx.fill();
  });

  drawIcon('lantern-blackout-icon', (ctx) => {
    ctx.beginPath();
    ctx.moveTo(32, 8);
    ctx.lineTo(32, 30);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(32, 33, 20, -0.78, 3.92);
    ctx.stroke();
  });
}

function installMapLayers() {
  registerStatusIcons();
  if (!overviewMap.getSource('lantern-light-points')) {
    overviewMap.addSource('lantern-light-points', { type: 'geojson', data: lightPointGeoJSON([]) });
  }
  if (!overviewMap.getSource('overview-zones')) {
    overviewMap.addSource('overview-zones', { type: 'geojson', data: zoneGeoJSON([]) });
  }
  if (!overviewMap.getSource('overview-incidents')) {
    overviewMap.addSource('overview-incidents', { type: 'geojson', data: incidentGeoJSON([]) });
  }

  if (!overviewMap.getLayer('lantern-light-off-halo')) {
    overviewMap.addLayer({
      id: 'lantern-light-off-halo',
      type: 'circle',
      source: 'lantern-light-points',
      filter: POINT_LAYER_BASE_FILTERS['lantern-light-off-halo'],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 7, 12, 13, 16, 26],
        'circle-color': '#0f172a',
        'circle-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.34, 13, 0.28, 16, 0.20],
        'circle-blur': 0.78,
        'circle-stroke-color': 'rgba(148, 163, 184, 0.24)',
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 0.4, 14, 0.9],
        'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.22, 14, 0.34],
      },
    });
  }

  if (!overviewMap.getLayer('lantern-light-off-core')) {
    overviewMap.addLayer({
      id: 'lantern-light-off-core',
      type: 'circle',
      source: 'lantern-light-points',
      minzoom: LANTERN_MARKER_MIN_ZOOM,
      filter: POINT_LAYER_BASE_FILTERS['lantern-light-off-core'],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 1.4, 13, 2.8, 16, 5.2],
        'circle-color': '#334155',
        'circle-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.20, 13, 0.38, 16, 0.54],
        'circle-blur': ['interpolate', ['linear'], ['zoom'], 9, 0.56, 15, 0.28],
      },
    });
  }

  if (!overviewMap.getLayer('lantern-light-halo-wide')) {
    overviewMap.addLayer({
      id: 'lantern-light-halo-wide',
      type: 'circle',
      source: 'lantern-light-points',
      filter: POINT_LAYER_BASE_FILTERS['lantern-light-halo-wide'],
      paint: {
        'circle-radius': brightnessScaledZoomExpression([[9, 18], [12, 30], [16, 58]]),
        'circle-color': ['match', ['get', 'light_state'], 'watch', '#fbbf24', '#f6c25b'],
        'circle-opacity': brightnessScaledZoomExpression([[9, 0.34], [13, 0.22], [16, 0.12]]),
        'circle-blur': 0.98,
      },
    });
  }

  if (!overviewMap.getLayer('lantern-light-halo-mid')) {
    overviewMap.addLayer({
      id: 'lantern-light-halo-mid',
      type: 'circle',
      source: 'lantern-light-points',
      filter: POINT_LAYER_BASE_FILTERS['lantern-light-halo-mid'],
      paint: {
        'circle-radius': brightnessScaledZoomExpression([[9, 8], [12, 16], [16, 34]]),
        'circle-color': ['match', ['get', 'light_state'], 'watch', '#fde68a', '#facc15'],
        'circle-opacity': brightnessScaledZoomExpression([[9, 0.38], [13, 0.30], [16, 0.20]]),
        'circle-blur': 0.86,
      },
    });
  }

  if (!overviewMap.getLayer('lantern-light-dim-glow')) {
    overviewMap.addLayer({
      id: 'lantern-light-dim-glow',
      type: 'circle',
      source: 'lantern-light-points',
      filter: POINT_LAYER_BASE_FILTERS['lantern-light-dim-glow'],
      paint: {
        'circle-radius': brightnessScaledZoomExpression([[9, 6], [12, 12], [16, 24]], 0.45),
        'circle-color': '#fde68a',
        'circle-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.24, 14, 0.30, 17, 0.36],
        'circle-blur': 0.82,
      },
    });
  }

  if (!overviewMap.getLayer('lantern-light-glow-core')) {
    overviewMap.addLayer({
      id: 'lantern-light-glow-core',
      type: 'circle',
      source: 'lantern-light-points',
      filter: POINT_LAYER_BASE_FILTERS['lantern-light-glow-core'],
      paint: {
        'circle-radius': brightnessScaledZoomExpression([[9, 1.4], [13, 3.2], [16, 6.6]]),
        'circle-color': ['match', ['get', 'light_state'], 'watch', '#fde68a', '#fff4b8'],
        'circle-opacity': brightnessScaledZoomExpression([[9, 0.18], [13, 0.44], [16, 0.70]]),
        'circle-blur': ['interpolate', ['linear'], ['zoom'], 9, 0.62, 15, 0.34],
      },
    });
  }

  if (!overviewMap.getLayer('lantern-point-marker-ring')) {
    overviewMap.addLayer({
      id: 'lantern-point-marker-ring',
      type: 'circle',
      source: 'lantern-light-points',
      minzoom: LANTERN_MARKER_MIN_ZOOM,
      filter: POINT_LAYER_BASE_FILTERS['lantern-point-marker-ring'],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 12.8, 3.4, 14, 5.2, 17, 8.8],
        'circle-color': 'rgba(2, 6, 23, 0.78)',
        'circle-opacity': 0.92,
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 12.8, 1.1, 15, 1.8],
        'circle-stroke-color': [
          ...markerColorExpression(),
        ],
        'circle-stroke-opacity': 0.9,
      },
    });
  }

  if (!overviewMap.getLayer('lantern-point-marker-core')) {
    overviewMap.addLayer({
      id: 'lantern-point-marker-core',
      type: 'circle',
      source: 'lantern-light-points',
      minzoom: LANTERN_MARKER_MIN_ZOOM,
      filter: POINT_LAYER_BASE_FILTERS['lantern-point-marker-core'],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 12.8, 1.4, 14, 2.4, 17, 4.6],
        'circle-color': [
          ...markerColorExpression({ core: true }),
        ],
        'circle-opacity': ['case', ['==', ['get', 'current_state'], 'off'], 0.72, ['==', ['get', 'current_state'], 'offline'], 0.70, 0.94],
      },
    });
  }

  if (!overviewMap.getLayer('lantern-status-marker-halo')) {
    overviewMap.addLayer({
      id: 'lantern-status-marker-halo',
      type: 'circle',
      source: 'lantern-light-points',
      minzoom: LANTERN_MARKER_MIN_ZOOM,
      filter: POINT_LAYER_BASE_FILTERS['lantern-status-marker-halo'],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 9, 13, 14, 16, 24],
        'circle-color': [
          'match', ['get', 'marker_state'],
          'blackout', '#000000',
          'power_loss', '#f97316',
          'faulty', '#ef4444',
          '#64748b',
        ],
        'circle-opacity': [
          'match', ['get', 'marker_state'],
          'blackout', 0.30,
          'power_loss', 0.28,
          'faulty', 0.26,
          0,
        ],
        'circle-blur': 0.72,
      },
    });
  }

  if (!overviewMap.getLayer('lantern-status-marker-ring')) {
    overviewMap.addLayer({
      id: 'lantern-status-marker-ring',
      type: 'circle',
      source: 'lantern-light-points',
      minzoom: LANTERN_MARKER_MIN_ZOOM,
      filter: POINT_LAYER_BASE_FILTERS['lantern-status-marker-ring'],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 3.6, 13, 5.4, 16, 8.4],
        'circle-color': 'rgba(2, 6, 23, 0.72)',
        'circle-opacity': 0.88,
        'circle-stroke-width': 2.1,
        'circle-stroke-color': [
          'match', ['get', 'marker_state'],
          'blackout', '#000000',
          'power_loss', '#fb923c',
          'faulty', '#ef4444',
          '#94a3b8',
        ],
        'circle-stroke-opacity': 0.92,
      },
    });
  }

  if (!overviewMap.getLayer('lantern-status-marker-core')) {
    overviewMap.addLayer({
      id: 'lantern-status-marker-core',
      type: 'circle',
      source: 'lantern-light-points',
      minzoom: LANTERN_MARKER_MIN_ZOOM,
      filter: POINT_LAYER_BASE_FILTERS['lantern-status-marker-core'],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 1.2, 13, 2.1, 16, 3.6],
        'circle-color': [
          'match', ['get', 'marker_state'],
          'blackout', '#111827',
          'power_loss', '#fdba74',
          'faulty', '#fecaca',
          '#cbd5e1',
        ],
        'circle-opacity': 0.88,
      },
    });
  }

  if (!overviewMap.getLayer('lantern-status-marker-icon')) {
    overviewMap.addLayer({
      id: 'lantern-status-marker-icon',
      type: 'symbol',
      source: 'lantern-light-points',
      minzoom: LANTERN_MARKER_MIN_ZOOM,
      filter: POINT_LAYER_BASE_FILTERS['lantern-status-marker-icon'],
      layout: {
        'icon-image': ['match', ['get', 'marker_state'], 'blackout', 'lantern-blackout-icon', 'lantern-power-loss-icon'],
        'icon-size': ['interpolate', ['linear'], ['zoom'], 16.2, 0.25, 18, 0.42],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    });
  }

  if (!overviewMap.getLayer('zone-alert-aura')) {
    overviewMap.addLayer({
      id: 'zone-alert-aura',
      type: 'circle',
      source: 'overview-zones',
      maxzoom: OPERATIONAL_ZONE_MAX_ZOOM,
      filter: ['>', ['get', 'affected'], 0],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['get', 'affected'], 0, 0, 1, 36, 4, 62, 10, 96],
        'circle-color': [
          'match', ['get', 'zone_state'],
          'blackout', '#000000',
          'power_loss', '#f97316',
          'faulty', '#ef4444',
          '#64748b',
        ],
        'circle-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.30, 13, 0.22, 16, 0.12],
        'circle-blur': 0.92,
      },
    });
  }

  if (!overviewMap.getLayer('zone-alert-marker-ring')) {
    overviewMap.addLayer({
      id: 'zone-alert-marker-ring',
      type: 'circle',
      source: 'overview-zones',
      maxzoom: OPERATIONAL_ZONE_MAX_ZOOM,
      filter: ['>', ['get', 'affected'], 0],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 10, 13, 14, 16, 19],
        'circle-color': 'rgba(2, 6, 23, 0.92)',
        'circle-stroke-width': 3,
        'circle-stroke-color': [
          'match', ['get', 'zone_state'],
          'blackout', '#000000',
          'power_loss', '#f97316',
          'faulty', '#ef4444',
          '#64748b',
        ],
      },
    });
  }

  if (!overviewMap.getLayer('zone-alert-marker-core')) {
    overviewMap.addLayer({
      id: 'zone-alert-marker-core',
      type: 'circle',
      source: 'overview-zones',
      maxzoom: OPERATIONAL_ZONE_MAX_ZOOM,
      filter: ['>', ['get', 'affected'], 0],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 7, 13, 10, 16, 14],
        'circle-color': [
          'match', ['get', 'zone_state'],
          'blackout', '#000000',
          'power_loss', '#f97316',
          'faulty', '#ef4444',
          '#64748b',
        ],
        'circle-opacity': 0.96,
      },
    });
  }

  if (!overviewMap.getLayer('zone-alert-marker-icon')) {
    overviewMap.addLayer({
      id: 'zone-alert-marker-icon',
      type: 'symbol',
      source: 'overview-zones',
      maxzoom: OPERATIONAL_ZONE_MAX_ZOOM,
      filter: ['in', ['get', 'zone_state'], ['literal', ['blackout', 'power_loss']]],
      layout: {
        'icon-image': ['match', ['get', 'zone_state'], 'blackout', 'lantern-blackout-icon', 'lantern-power-loss-icon'],
        'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.28, 13, 0.36, 16, 0.46],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    });
  }

  if (!overviewMap.getLayer('zone-alert-marker-label')) {
    overviewMap.addLayer({
      id: 'zone-alert-marker-label',
      type: 'symbol',
      source: 'overview-zones',
      minzoom: 11,
      maxzoom: OPERATIONAL_ZONE_MAX_ZOOM,
      filter: ['>', ['get', 'affected'], 0],
      layout: {
        'text-field': ['concat', ['get', 'zone_name'], '\n', ['get', 'status_label']],
        'text-size': ['interpolate', ['linear'], ['zoom'], 11, 10, 16, 13],
        'text-offset': [0, 2.1],
        'text-anchor': 'top',
        'text-allow-overlap': false,
      },
      paint: {
        'text-color': '#f8fafc',
        'text-halo-color': 'rgba(2, 6, 23, 0.96)',
        'text-halo-width': 1.5,
      },
    });
  }

  applyOverlayVisibility();
}

export function updateLanternOverviewMap(payload) {
  if (!overviewMap) return;
  const pointData = lightPointGeoJSON(payload.points || payload.lantern_light_points || payload.heatmap_points);
  setSourceData('lantern-light-points', pointData);
  setSourceData('overview-zones', zoneGeoJSON(payload.zones));
  setSourceData('overview-incidents', incidentGeoJSON(payload.incidents));
  applySelectedParlimenPointFilters();
  applyOverlayVisibility();
}

function registerMapInteractions() {
  const lanternLayers = [
    'lantern-point-marker-core',
    'lantern-point-marker-ring',
    'lantern-status-marker-core',
    'lantern-status-marker-ring',
    'lantern-light-glow-core',
    'lantern-light-off-core',
    'lantern-light-halo-mid',
    'lantern-light-dim-glow',
  ];

  lanternLayers.forEach((layerId) => {
    overviewMap.on('click', layerId, (event) => {
      if (overviewMap.getZoom() < 13.5 && layerId === 'lantern-light-glow-core') return;
      const feature = event.features?.[0];
      if (!feature) return;
      selectedLanternHandler?.({
        coordinates: feature.geometry.coordinates,
        properties: feature.properties || {},
      });
    });
    overviewMap.on('mouseenter', layerId, () => { overviewMap.getCanvas().style.cursor = 'pointer'; });
    overviewMap.on('mouseleave', layerId, () => { overviewMap.getCanvas().style.cursor = ''; });
  });
}

function boundaryNameExpression() {
  return ['upcase', ['coalesce', ['get', 'Parliament'], ['get', 'parlimen'], ['get', 'name'], '']];
}

function createJalanHighlightLayers() {
  if (!overviewMap) return;

  // Add highlight layer for glow effect on selected jalan lanterns
  if (!overviewMap.getLayer('lantern-jalan-highlight-glow')) {
    overviewMap.addLayer({
      id: 'lantern-jalan-highlight-glow',
      type: 'circle',
      source: 'lantern-light-points',
      filter: ['==', ['get', 'jalan'], selectedJalanName],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 8, 12, 14, 16, 26],
        'circle-color': '#facc15',
        'circle-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0.12, 16, 0.22],
        'circle-blur': 0.8,
      },
    });
  }

  // Add highlight layer for marker ring on selected jalan lanterns
  if (!overviewMap.getLayer('lantern-jalan-highlight-ring')) {
    overviewMap.addLayer({
      id: 'lantern-jalan-highlight-ring',
      type: 'circle',
      source: 'lantern-light-points',
      minzoom: LANTERN_MARKER_MIN_ZOOM,
      filter: ['==', ['get', 'jalan'], selectedJalanName],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 12.8, 4.2, 14, 6.2, 17, 10],
        'circle-color': 'rgba(250, 204, 21, 0.2)',
        'circle-opacity': 0.6,
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 12.8, 2, 15, 2.6],
        'circle-stroke-color': '#facc15',
        'circle-stroke-opacity': 0.9,
      },
    });
  }
}

function removeJalanHighlightLayers() {
  if (!overviewMap) return;

  const highlightLayers = ['lantern-jalan-highlight-glow', 'lantern-jalan-highlight-ring'];
  highlightLayers.forEach((layerId) => {
    if (overviewMap.getLayer(layerId)) {
      try {
        overviewMap.removeLayer(layerId);
      } catch (e) {
        console.warn('[LanternOverview] failed to remove highlight layer:', e.message);
      }
    }
  });
}

export function highlightJalan(jalanName) {
  selectedJalanName = jalanName || '';
  removeJalanHighlightLayers();
  
  if (selectedJalanName) {
    createJalanHighlightLayers();
  }
}

function createTriangleMarker() {
  const el = document.createElement('div');
  el.className = 'lo-lantern-selection-marker';
  el.style.cssText = `
    width: 0;
    height: 0;
    border-left: 8px solid transparent;
    border-right: 8px solid transparent;
    border-bottom: 14px solid #fbbf24;
    filter: drop-shadow(0 2px 4px rgba(0, 0, 0, 0.6)) drop-shadow(0 0 2px #fde68a);
    cursor: pointer;
  `;
  return el;
}

function addLanternMarker(lng, lat) {
  if (!overviewMap) return;
  
  // Remove existing marker if any
  removeLanternMarker();
  
  const el = createTriangleMarker();
  selectedLanternMarker = new mapboxgl.Marker(el)
    .setLngLat([lng, lat])
    .addTo(overviewMap);
}

function removeLanternMarker() {
  if (selectedLanternMarker) {
    try {
      selectedLanternMarker.remove();
    } catch (e) {
      console.warn('[LanternOverview] failed to remove marker:', e.message);
    }
    selectedLanternMarker = null;
  }
}

export function highlightLantern(lanternId, point) {
  selectedLanternId = lanternId || '';
  removeLanternMarker();
  
  if (selectedLanternId && point) {
    const lng = resolveLng(point);
    const lat = resolveLat(point);
    if (Number.isFinite(lng) && Number.isFinite(lat)) {
      addLanternMarker(lng, lat);
    }
  }
}

export function focusLanternOverviewLngLat(lng, lat, zoom = 14) {
  const lon = Number(lng);
  const la = Number(lat);
  if (!overviewMap || !Number.isFinite(lon) || !Number.isFinite(la)) return;
  overviewMap.flyTo({
    center: [lon, la],
    zoom: Math.max(overviewMap.getZoom(), Number(zoom) || 14),
    duration: 850,
    essential: true,
  });
}

export function focusLanternOverviewParlimen(name) {
  if (!overviewMap) return;
  const normalized = String(name || '').trim().toUpperCase();
  selectedParlimenName = normalized;
  applySelectedParlimenPointFilters();

  const emptyFilter = ['==', boundaryNameExpression(), ''];
  const activeFilter = normalized ? ['==', boundaryNameExpression(), normalized] : emptyFilter;

  ['overview-boundary-selected-fill', 'overview-boundary-selected-line'].forEach((layerId) => {
    if (overviewMap.getLayer(layerId)) overviewMap.setFilter(layerId, activeFilter);
  });

  if (!normalized) return;

  const feature = parlimenBoundaryData?.features?.find((item) => {
    const props = item.properties || {};
    return String(props.Parliament || props.parlimen || props.name || '').trim().toUpperCase() === normalized;
  });
  const coords = [];
  const collect = (value) => {
    if (!Array.isArray(value)) return;
    if (typeof value[0] === 'number' && typeof value[1] === 'number') {
      coords.push(value);
      return;
    }
    value.forEach(collect);
  };
  collect(feature?.geometry?.coordinates);
  if (!coords.length) return;

  const bounds = coords.reduce((acc, coord) => acc.extend(coord), new mapboxgl.LngLatBounds(coords[0], coords[0]));
  overviewMap.fitBounds(bounds, {
    padding: { top: 90, right: 430, bottom: 120, left: 96 },
    maxZoom: 14.5,
    duration: 850,
    essential: true,
  });
}

export function mountLanternOverviewMap(mapRoot, onReady, options = {}) {
  if (!mapRoot) return null;
  selectedLanternHandler = options.onLanternSelect || null;

  overviewMap = new mapboxgl.Map({
    container: mapRoot,
    style: 'mapbox://styles/mapbox/dark-v11',
    center: [101.6869, 3.1390],
    zoom: 10.8,
    pitch: 38,
    bearing: -8,
    attributionControl: true,
  });

  try {
    overviewMap.addControl(new mapboxgl.NavigationControl({ visualizePitch: true }), 'bottom-left');
  } catch (err) {
    console.warn('[LanternOverview] navigation control unavailable:', err.message);
  }

  overviewMap.on('load', async () => {
    installMapLayers();
    registerMapInteractions();
    await loadBoundaries();
    await onReady?.();
    setLanternOverviewViewMode(currentViewMode);
  });

  return overviewMap;
}

export function cleanupLanternOverviewMap() {
  removeJalanHighlightLayers();
  removeLanternMarker();
  try {
    overviewMap?.remove?.();
  } catch (err) {
    console.warn('[LanternOverview] map cleanup failed:', err);
  }
  overviewMap = null;
  selectedLanternHandler = null;
  parlimenBoundaryData = null;
  selectedParlimenName = '';
  selectedJalanName = '';
  selectedLanternId = '';
}
