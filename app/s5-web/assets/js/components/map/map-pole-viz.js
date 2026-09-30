import {
  API_BASE,
  getMap,
  nodesGeoJSON,
  normalizeId,
} from './map-core.js';

export const POLE_VIZ_SOURCE_ID = 'pole-viz';
export const POLE_ARM_ICON_LAYER_ID = 'pole-arm-icon';
export const POLE_ARM_LABEL_LAYER_ID = 'pole-arm-slot-label';

let inventoryCache = {
  ts: 0,
  promise: null,
  rows: [],
  byEui64: new Map(),
  byLanternId: new Map(),
  byPoleArm: new Map(),
};

function normalizeText(value) {
  return String(value ?? '').trim().toUpperCase();
}

function normalizeArmSlot(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const n = Number(text);
  return Number.isFinite(n) ? String(n) : text.toUpperCase();
}

function poleArmKey(poleId, armSlot) {
  const pole = normalizeText(poleId);
  const arm = normalizeArmSlot(armSlot);
  return pole && arm ? `${pole}::${arm}` : '';
}

function remember(map, key, row) {
  if (!key || map.has(key)) return;
  map.set(key, row);
}

function isMissing(value) {
  return value == null || value === '';
}

function fillMissing(target, key, value) {
  if (!isMissing(target[key])) return;
  target[key] = value ?? null;
}

function rebuildInventoryIndexes(rows = []) {
  const byEui64 = new Map();
  const byLanternId = new Map();
  const byPoleArm = new Map();

  rows.forEach((row) => {
    const eui64 = normalizeId(row.eui64);
    const lanternId = normalizeText(row.lantern_id || row.lanternId);
    const key = poleArmKey(row.pole_id || row.poleId, row.arm_slot || row.armSlot);

    remember(byEui64, eui64, row);
    remember(byLanternId, lanternId, row);
    remember(byPoleArm, key, row);
  });

  inventoryCache = {
    ...inventoryCache,
    rows,
    byEui64,
    byLanternId,
    byPoleArm,
    ts: Date.now(),
    promise: null,
  };
}

export async function hydrateInventoryBindings(force = false) {
  const now = Date.now();
  if (!force && inventoryCache.rows.length && (now - inventoryCache.ts) < 60000) {
    return inventoryCache.rows;
  }

  if (inventoryCache.promise) return inventoryCache.promise;

  inventoryCache.promise = fetch(`${API_BASE}/api/inventory/dashboard`, { cache: 'no-store' })
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const rows = Array.isArray(data?.rows) ? data.rows : [];
      rebuildInventoryIndexes(rows);
      return rows;
    })
    .catch((err) => {
      console.warn('[pole-viz] Failed to load inventory bindings:', err);
      inventoryCache.promise = null;
      return inventoryCache.rows;
    });

  return inventoryCache.promise;
}

function matchInventoryRow(props = {}) {
  const eui64 = normalizeId(props.eui64 || props.id);
  if (eui64 && inventoryCache.byEui64.has(eui64)) return inventoryCache.byEui64.get(eui64);

  const lanternId = normalizeText(props.lantern_id || props.lanternId);
  if (lanternId && inventoryCache.byLanternId.has(lanternId)) return inventoryCache.byLanternId.get(lanternId);

  const key = poleArmKey(props.pole_id || props.poleId, props.arm_slot || props.armSlot);
  if (key && inventoryCache.byPoleArm.has(key)) return inventoryCache.byPoleArm.get(key);

  return null;
}

export function enrichNodeFeaturesWithInventory(features = nodesGeoJSON.features) {
  if (!Array.isArray(features) || !inventoryCache.rows.length) return features;

  features.forEach((feature) => {
    const props = feature?.properties;
    if (!props) return;

    const row = matchInventoryRow(props);
    if (!row) return;

    fillMissing(props, 'pole_id', row.pole_id);
    fillMissing(props, 'poleId', row.pole_id);
    fillMissing(props, 'parlimen', row.parlimen);
    fillMissing(props, 'arm_count', row.arm_count);
    fillMissing(props, 'arm_slot', row.arm_slot);
    fillMissing(props, 'armSlot', row.arm_slot);
    fillMissing(props, 'lantern_id', row.lantern_id);
    fillMissing(props, 'lanternId', row.lantern_id);
    fillMissing(props, 'node_class', row.node_class);
    fillMissing(props, 'node_class_label', row.node_class);

    if (Array.isArray(row.arm_slots)) {
      try {
        props.arm_slots = JSON.stringify(row.arm_slots);
      } catch {
        props.arm_slots = null;
      }
    }
  });

  return features;
}

export function buildPoleVizGeoJSON(features = nodesGeoJSON.features) {
  const vizFeatures = (features || [])
    .map((feature) => {
      const props = feature?.properties || {};
      const poleId = props.pole_id || props.poleId;
      const armSlot = props.arm_slot || props.armSlot;
      const coords = feature?.geometry?.coordinates;

      if (!poleId || !armSlot || !Array.isArray(coords)) return null;

      const arm = normalizeArmSlot(armSlot);
      return {
        type: 'Feature',
        id: `${props.id || props.eui64 || poleId}:${arm}`,
        properties: {
          id: props.id || props.eui64 || props.node_id || '',
          eui64: props.eui64 || '',
          node_id: props.node_id || '',
          derived_status: props.derived_status || props.status || 'Offline',
          is_online: props.is_online === true || props.is_online === 'true',
          lamp_state: props.lamp_state || 'unknown',
          isFaultyLantern: props.isFaultyLantern === true || props.isFaultyLantern === 'true',
          pole_id: poleId,
          parlimen: props.parlimen || '',
          arm_slot: arm,
          arm_label: `A${arm}`,
          arm_count: props.arm_count || '',
          lantern_id: props.lantern_id || props.lanternId || '',
          node_class: props.node_class || '',
        },
        geometry: {
          type: 'Point',
          coordinates: coords,
        },
      };
    })
    .filter(Boolean);

  return {
    type: 'FeatureCollection',
    features: vizFeatures,
  };
}

export function refreshPoleVizSource() {
  const map = getMap();
  if (!map) return;

  const data = buildPoleVizGeoJSON();
  const source = map.getSource(POLE_VIZ_SOURCE_ID);

  if (source) {
    source.setData(data);
  } else if (!map.isStyleLoaded || map.isStyleLoaded()) {
    map.addSource(POLE_VIZ_SOURCE_ID, { type: 'geojson', data });
  }
}

export function installPoleArmOverlayLayers({
  iconBeforeLayerId = null,
  labelBeforeLayerId = null,
} = {}) {
  const map = getMap();
  if (!map) return;

  refreshPoleVizSource();
  if (!map.getSource(POLE_VIZ_SOURCE_ID)) return;

  if (!map.getLayer(POLE_ARM_ICON_LAYER_ID)) {
    map.addLayer({
      id: POLE_ARM_ICON_LAYER_ID,
      type: 'symbol',
      source: POLE_VIZ_SOURCE_ID,
      layout: {
        'text-field': 'T',
        'text-font': ['Open Sans Bold', 'Arial Unicode MS Bold'],
        'text-size': [
          'interpolate', ['linear'], ['zoom'],
          10, 8,
          14, 11,
          18, 15,
          20, 17
        ],
        'text-offset': [0, -0.18],
        'text-anchor': 'center',
        'text-allow-overlap': true,
        'text-ignore-placement': true,
      },
      paint: {
        'text-color': '#4b5563',
        'text-opacity': [
          'interpolate', ['linear'], ['zoom'],
          9, 0.0,
          10.5, 0.45,
          15, 0.62,
          19, 0.70
        ],
        'text-halo-color': '#ffffff',
        'text-halo-width': 0.9,
        'text-halo-blur': 0.2,
      },
    }, iconBeforeLayerId && map.getLayer(iconBeforeLayerId) ? iconBeforeLayerId : undefined);
  }

  if (!map.getLayer(POLE_ARM_LABEL_LAYER_ID)) {
    map.addLayer({
      id: POLE_ARM_LABEL_LAYER_ID,
      type: 'symbol',
      source: POLE_VIZ_SOURCE_ID,
      minzoom: 14,
      layout: {
        'text-field': ['get', 'arm_label'],
        'text-font': ['Open Sans Semibold', 'Arial Unicode MS Regular'],
        'text-size': [
          'interpolate', ['linear'], ['zoom'],
          14, 8,
          17, 9.5,
          20, 11
        ],
        'text-offset': [0.9, -0.82],
        'text-anchor': 'left',
        'text-allow-overlap': false,
        'text-ignore-placement': false,
      },
      paint: {
        'text-color': '#374151',
        'text-opacity': [
          'interpolate', ['linear'], ['zoom'],
          13.5, 0.0,
          14.5, 0.78,
          17, 0.95
        ],
        'text-halo-color': '#ffffff',
        'text-halo-width': 1.4,
      },
    }, labelBeforeLayerId && map.getLayer(labelBeforeLayerId) ? labelBeforeLayerId : undefined);
  }
}

export function setPoleArmOverlayFilter(filter) {
  const map = getMap();
  if (!map) return;

  [POLE_ARM_ICON_LAYER_ID, POLE_ARM_LABEL_LAYER_ID].forEach((layerId) => {
    if (map.getLayer(layerId)) map.setFilter(layerId, filter);
  });
}
