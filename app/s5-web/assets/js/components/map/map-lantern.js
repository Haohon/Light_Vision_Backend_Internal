// File: s5-web/assets/js/components/map-lantern.js
// Lantern view: loads all nodes for the selected Parlimen, including Node-OTBR as a lantern node.

import {
  setMap,
  formatTimeAgo,
  formatExactLocal,
  refreshLegendCounts,
  nodesGeoJSON,
  normalizeId,
  setCurrentMapMode,
  getCurrentMapStyleUrl,
  getCurrentMapCameraPreset,
} from './map-core.js';

import {
  installLanternSourcesAndLayers,
  applyLanternStatusFilter,
  bindLanternNodeClickPopup,
} from './map-lantern-layers.js';

import {
  loadInitialNodes,
  hydrateLocalHeartbeatCache,
  loadHeartbeatCache,
  loadOtbr,
  startLastSeenTicker,
  startGlobalHaloPulse,
  stopGlobalHaloPulse,
} from './map-heartbeat.js';

import { toolbarHTML, bindToolbar } from './map-toolbar.js';

import {
  hidePOIs,
  addParlimenLayersIfNeededSafe,
  loadParlimenGeoJSONAndSidebar,
} from './map-layers.js';

import { getApiBase } from '../../config.js';

const API_BASE = getApiBase();
const PARLIMEN_GEOJSON_URL = '/assets/data/geojson/kuala-lumpur-parlimen.geojson';

// Expose time helpers for popup/last-seen ticker.
window._formatTimeAgoForPopup = formatTimeAgo;
window._formatExactLocalForPopup = formatExactLocal;

let parlimenNodesMap = {};        // Parlimen -> flat array of node records
let parlimenDeviceTotals = {};    // Parlimen -> total device count
let parlimenGeoJSON = null;
let currentParliament = null;
let lanternLegendBound = false;
let parliamentClicksBound = false;

const lanternFilters = new Set([
  'LAMP_ON',
  'LAMP_OFF',
  'LAMP_FAULT',
  'LAMP_OFFLINE',
]);
window.__S5_LANTERN_FILTERS__ = lanternFilters;

function normId(value) {
  return normalizeId(value);
}

function normParlimen(value) {
  return String(value || 'Unknown').trim() || 'Unknown';
}

function sameParlimen(a, b) {
  return normParlimen(a).toUpperCase() === normParlimen(b).toUpperCase();
}

function toNodeIdentityList(record = {}) {
  const ids = [
    record.id,
    record.eui64,
    record.node_id,
    record.nodeId,
    record.nodeIdDisplay,
    record.target_value,
  ];

  return ids
    .map(normId)
    .filter(Boolean);
}

function uniquePushNode(list, node) {
  const newIds = new Set(toNodeIdentityList(node));

  const exists = list.some((existing) => {
    const existingIds = toNodeIdentityList(existing);
    return existingIds.some((id) => newIds.has(id));
  });

  if (!exists) {
    list.push(node);
  }
}

function getFeatureParlimenName(feature) {
  return String(
    feature?.properties?.Parliament ||
    feature?.properties?.parliament ||
    feature?.properties?.name ||
    feature?.properties?.Name ||
    ''
  ).trim();
}

async function fetchJson(path, fallback = []) {
  try {
    const res = await fetch(`${API_BASE}${path}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn(`[LanternMap] Failed to fetch ${path}:`, err);
    return fallback;
  }
}

async function loadLocalParlimenGeoJSON() {
  if (parlimenGeoJSON) return parlimenGeoJSON;

  try {
    const res = await fetch(PARLIMEN_GEOJSON_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    if (!data || !Array.isArray(data.features)) {
      throw new Error('Invalid Parlimen GeoJSON');
    }

    data.features = data.features.map((f, i) => ({
      ...f,
      id: f.id ?? i,
    }));

    parlimenGeoJSON = data;
    return parlimenGeoJSON;
  } catch (err) {
    console.warn('[LanternMap] Failed to load local Parlimen GeoJSON:', err);
    return null;
  }
}

function waitForParliamentList(timeoutMs = 2500) {
  const started = Date.now();

  return new Promise((resolve) => {
    const tick = () => {
      const count = document.querySelectorAll('.parlimen-item').length;
      if (count > 0 || Date.now() - started >= timeoutMs) {
        resolve(count);
        return;
      }
      setTimeout(tick, 80);
    };

    tick();
  });
}

function removeExistingParliamentItemHandlers() {
  const items = Array.from(document.querySelectorAll('.parlimen-item'));

  items.forEach((item) => {
    const clone = item.cloneNode(true);
    item.replaceWith(clone);
  });
}

function lanternLegendHTML() {
  return `
    <div id="legendBar" class="legendBar" aria-live="polite">
      <div class="line">
        Total Online: <span id="count-online">0</span> / <span id="count-total">0</span>
      </div>

      <div class="line legend-row">
        ${legendCheckboxLantern('LAMP_ON', 'lamp-on')}
        ${legendCheckboxLantern('LAMP_OFF', 'lamp-off')}
        ${legendCheckboxLantern('LAMP_FAULT', 'lamp-fault')}
      </div>
    </div>`;
}

function legendCheckboxLantern(key, cssClass = key) {
  return `
    <label>
      <input type="checkbox" class="lantern-filter" value="${key}" checked>
      <span class="dot ${cssClass}"></span> ${key.replace(/_/g, ' ')}
      <span id="count-${key}">0</span>
    </label>
  `;
}

function bindLanternLegendFilters() {
  if (lanternLegendBound) return;
  lanternLegendBound = true;

  document.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (!target.classList.contains('lantern-filter')) return;

    const key = target.value;
    if (target.checked) {
      lanternFilters.add(key);
    } else {
      lanternFilters.delete(key);
    }

    applyLanternStatusFilter(lanternFilters);
    refreshLegendCounts();
  });
}

async function buildParliamentNodeMapping() {
  try {
    const [otbrDataRaw, devicesDataRaw, groupsDataRaw] = await Promise.all([
      fetchJson('/api/otbr', []),
      fetchJson('/api/devices', []),
      fetchJson('/api/groups', []),
    ]);

    const otbrData = Array.isArray(otbrDataRaw) ? otbrDataRaw : [];
    const devicesData = Array.isArray(devicesDataRaw) ? devicesDataRaw : [];
    const groupsData = Array.isArray(groupsDataRaw) ? groupsDataRaw : [];

    const otbrToParlimen = new Map();
    const otbrById = new Map();

    otbrData.forEach((otbr) => {
      const otbrId = String(otbr?.otbr_id || '').trim();
      if (!otbrId) return;

      otbrById.set(otbrId, otbr);
      otbrToParlimen.set(otbrId, normParlimen(otbr.parlimen));
    });

    const nodeToGroup = new Map();
    groupsData.forEach((group) => {
      const groupId = group?.group_id || group?.id || group?.name || '-';
      const nodes = Array.isArray(group?.nodes) ? group.nodes : [];

      nodes.forEach((rawNode) => {
        const nodeId = typeof rawNode === 'object'
          ? normId(rawNode.eui64 || rawNode.node_id || rawNode.id)
          : normId(rawNode);

        if (nodeId) nodeToGroup.set(nodeId, groupId);
      });
    });

    parlimenNodesMap = {};
    parlimenDeviceTotals = {};

    devicesData.forEach((device) => {
      const eui64 = normId(device.eui64 || device.EUI64);
      const nodeId = normId(device.node_id || device.nodeId || device.id);
      const primaryId = eui64 || nodeId;
      if (!primaryId) return;

      const otbrId = String(device.otbr_id || device.otbr || '').trim();

      const parlimen = normParlimen(
        device.parlimen ||
        otbrToParlimen.get(otbrId) ||
        'Unknown'
      );

      if (!parlimenNodesMap[parlimen]) parlimenNodesMap[parlimen] = [];
      if (!parlimenDeviceTotals[parlimen]) parlimenDeviceTotals[parlimen] = 0;

      parlimenDeviceTotals[parlimen] += 1;

      uniquePushNode(parlimenNodesMap[parlimen], {
        id: primaryId,
        eui64,
        node_id: nodeId,

        // Normal FTD lantern binding
        lantern_id: device.lantern_id || '',
        lanternId: device.lantern_id || '',

        name: device.lantern_id || device.node_id || device.name || primaryId,
        otbr_id: otbrId || null,
        group_id: nodeToGroup.get(eui64) || nodeToGroup.get(nodeId) || device.group || '-',
        lat: device.lat ?? null,
        lon: device.lon ?? null,
        node_class: 'NODE_FTD',
      });
    });

    // Node-OTBR must also appear as a lantern node.
    otbrData.forEach((otbr) => {
      if (otbr?.otbr_type !== 'NODE_OTBR') return;

      const eui64 = normId(otbr.eui64);
      if (!eui64) return;

      const parlimen = normParlimen(otbr.parlimen);
      if (!parlimenNodesMap[parlimen]) parlimenNodesMap[parlimen] = [];
      if (!parlimenDeviceTotals[parlimen]) parlimenDeviceTotals[parlimen] = 0;

      const beforeCount = parlimenNodesMap[parlimen].length;

      uniquePushNode(parlimenNodesMap[parlimen], {
        id: eui64,
        eui64,
        node_id: eui64,

        // Node-OTBR lantern binding
        lantern_id: otbr.lantern_id || '',
        lanternId: otbr.lantern_id || '',

        name: otbr.lantern_id || otbr.otbr_id || eui64,
        otbr_id: otbr.otbr_id,
        group_id: '-',
        lat: otbr.lat ?? otbr.dataset?.last_location_register?.lat ?? null,
        lon: otbr.lon ?? otbr.dataset?.last_location_register?.lon ?? null,
        node_class: 'NODE_OTBR',
      });

      if (parlimenNodesMap[parlimen].length > beforeCount) {
        parlimenDeviceTotals[parlimen] += 1;
      }
    });

    console.log('[InitMap] ✅ Mapping ready');
    console.log('Totals:', parlimenDeviceTotals);
    console.log('Grouped:', parlimenNodesMap);
  } catch (err) {
    console.warn('[InitMap] Failed to build parliament mapping:', err);
  }
}

function getParliamentNodeCount(parliamentName) {
  const key = Object.keys(parlimenNodesMap)
    .find((candidate) => sameParlimen(candidate, parliamentName));

  return key ? parlimenNodesMap[key].length : 0;
}

function getNodesForParliament(parliamentName) {
  const key = Object.keys(parlimenNodesMap)
    .find((candidate) => sameParlimen(candidate, parliamentName));

  return key ? parlimenNodesMap[key] : [];
}

function buildAllowedNodeSet(nodes) {
  const allowed = new Set();

  nodes.forEach((node) => {
    toNodeIdentityList(node).forEach((id) => allowed.add(id));
  });

  return allowed;
}

function filterVisibleNodesToAllowed(map, allowedSet, reason = 'manual') {
  const source = map.getSource('nodes');
  if (!source) return;

  const filteredFeatures = nodesGeoJSON.features.filter((feature) => {
    const props = feature.properties || {};

    const ids = [
      props.id,
      props.eui64,
      props.node_id,
    ].map(normId).filter(Boolean);

    return ids.some((id) => allowedSet.has(id));
  });

  nodesGeoJSON.features = filteredFeatures;

  const fc = {
    type: 'FeatureCollection',
    features: filteredFeatures,
  };

  source.setData(fc);

  console.log(`[Map] ✅ Showing ${filteredFeatures.length} / ${allowedSet.size} nodes (${reason})`);
  console.log('[Map] Visible node coordinates:', filteredFeatures.map((feature) => ({
    id: feature.properties?.id,
    eui64: feature.properties?.eui64,
    node_id: feature.properties?.node_id,
    node_class: feature.properties?.node_class,
    coord: feature.geometry?.coordinates,
  })));
}

function fitParliament(map, parliamentName) {
  const feature = parlimenGeoJSON?.features?.find((f) => (
    sameParlimen(getFeatureParlimenName(f), parliamentName)
  ));

  if (!feature) {
    console.warn('[Map] Parliament feature not found:', parliamentName);
    return;
  }

  const geometry = feature.geometry;
  if (!geometry?.coordinates) return;

  let ring = null;
  if (geometry.type === 'Polygon') {
    ring = geometry.coordinates[0];
  } else if (geometry.type === 'MultiPolygon') {
    ring = geometry.coordinates[0]?.[0];
  }

  if (!Array.isArray(ring) || ring.length === 0) return;

  try {
    const bounds = ring.reduce(
      (b, coord) => b.extend([coord[0], coord[1]]),
      new mapboxgl.LngLatBounds([ring[0][0], ring[0][1]], [ring[0][0], ring[0][1]])
    );

    map.fitBounds(bounds, {
      padding: 60,
      duration: 900,
      essential: true,
    });

    console.log('[Map] ✅ Fit to parliament:', parliamentName);
  } catch (err) {
    console.warn('[Map] Could not fit parliament bounds:', err);
  }
}

async function loadNodesForParliament(parliamentName, map) {
  console.log('[Map] Loading nodes for parliament:', parliamentName);

  const parliamentNodes = getNodesForParliament(parliamentName);
  if (!parliamentNodes.length) {
    console.warn('[Map] No nodes found for:', parliamentName);
    console.warn('[Map] Available parliaments:', Object.keys(parlimenNodesMap));
    return;
  }

  const allowedSet = buildAllowedNodeSet(parliamentNodes);

  console.log('[Map] Nodes to load:', allowedSet.size);
  console.log('[Map] Node IDs:', Array.from(allowedSet));

  currentParliament = parliamentName;
  window.currentParliamentNodes = allowedSet;
  window.currentParliamentName = parliamentName;

  try {
    const nodeSource = map.getSource('nodes');
    if (nodeSource) {
      nodeSource.setData({
        type: 'FeatureCollection',
        features: [],
      });
      console.log('[Map] ✅ Previous nodes cleared');
    }
  } catch (err) {
    console.warn('[Map] Could not clear previous nodes:', err);
  }

  try {
    await loadInitialNodes();
    hydrateLocalHeartbeatCache();
    await loadHeartbeatCache();
    await loadOtbr();

    filterVisibleNodesToAllowed(map, allowedSet, parliamentName);

    console.log('[Map] ✅ Data loaded for', parliamentName);
  } catch (err) {
    console.error('[Map] ❌ Failed to load node data:', err);
    return;
  }

  fitParliament(map, parliamentName);

  setTimeout(() => {
    filterVisibleNodesToAllowed(map, allowedSet, `${parliamentName}:post-refresh`);
    refreshLegendCounts();
    applyLanternStatusFilter(lanternFilters);
  }, 150);

  console.log('[Map] ✅ Nodes loaded for:', parliamentName);
}

function updateSidebarFooter(parliamentName) {
  const displayEl = document.getElementById('currentParliamentDisplay');
  const countEl = document.getElementById('currentNodeCount');
  const clearBtn = document.getElementById('clearSelectionBtn');

  if (displayEl) {
    displayEl.textContent = parliamentName || 'None selected';
  }

  if (clearBtn) {
    clearBtn.style.display = parliamentName ? 'block' : 'none';
  }

  if (!parliamentName) {
    if (countEl) countEl.textContent = '0 devices';
    return;
  }

  const total = getParliamentNodeCount(parliamentName);
  if (countEl) {
    countEl.textContent = `${total} devices`;
  }

  console.log('[Sidebar]', parliamentName, total, 'devices');
}

function clearParliamentSelection(map) {
  console.log('[Map] 🧹 Clearing parliament selection');

  document.querySelectorAll('.parlimen-item').forEach((item) => {
    item.classList.remove('active', 'selected');
  });

  currentParliament = null;
  window.currentParliamentNodes = new Set();
  window.currentParliamentOtbrIds = new Set();
  window.currentParliamentName = null;
  nodesGeoJSON.features = [];

  const nodeSource = map.getSource('nodes');
  if (nodeSource) {
    nodeSource.setData({
      type: 'FeatureCollection',
      features: [],
    });
  }

  updateSidebarFooter(null);

  map.flyTo({
    center: [101.6869, 3.1390],
    zoom: 11,
    duration: 900,
    essential: true,
  });

  setTimeout(() => {
    refreshLegendCounts();
    applyLanternStatusFilter(lanternFilters);
  }, 100);

  console.log('[Map] ✅ Selection cleared');
}

function bindParliamentClicks(map) {
  // SPA-safe: the sidebar DOM is recreated on each route/view switch.
  // Rebind the fresh .parlimen-item elements every time this view mounts.
  parliamentClicksBound = true;

  removeExistingParliamentItemHandlers();

  document.querySelectorAll('.parlimen-item').forEach((item) => {
    item.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();

      const parliamentName = item.textContent.trim();
      console.log('[Parliament] 🔵 Clicked:', parliamentName);

      document.querySelectorAll('.parlimen-item').forEach((li) => {
        li.classList.remove('active', 'selected');
      });

      item.classList.add('active', 'selected');
      updateSidebarFooter(parliamentName);

      await loadNodesForParliament(parliamentName, map);
    });
  });
}


export async function mountLanternMap(container) {
  window.__S5_ACTIVE_VIEW__ = 'lantern';
  setCurrentMapMode?.('lantern');

  const disposers = [];
  let map = null;
  let destroyed = false;

  const on = (target, event, handler, options) => {
    if (!target?.addEventListener) return;
    target.addEventListener(event, handler, options);
    disposers.push(() => target.removeEventListener(event, handler, options));
  };

  const onMap = (mapInstance, event, layerOrHandler, maybeHandler) => {
    if (!mapInstance?.on || !mapInstance?.off) return;
    if (typeof layerOrHandler === 'string') {
      mapInstance.on(event, layerOrHandler, maybeHandler);
      disposers.push(() => mapInstance.off(event, layerOrHandler, maybeHandler));
    } else {
      mapInstance.on(event, layerOrHandler);
      disposers.push(() => mapInstance.off(event, layerOrHandler));
    }
  };

  const cleanup = () => {
    destroyed = true;
    currentParliament = null;
    parliamentClicksBound = false;
    window.currentParliamentName = null;
    window.currentParliamentNodes = new Set();
    window.currentParliamentOtbrIds = new Set();
    nodesGeoJSON.features = [];

    stopGlobalHaloPulse();

    while (disposers.length) {
      try { disposers.pop()(); } catch (err) { console.warn('[LanternMap] cleanup failed:', err); }
    }

    try { map?.remove?.(); } catch (err) { console.warn('[LanternMap] map.remove failed:', err); }

    if (window.mapboxglLanternMap === map) window.mapboxglLanternMap = null;
    if (window.__S5_LANTERN_MAP__ === map) window.__S5_LANTERN_MAP__ = null;
    if (window.__S5_MAP__ === map) setMap(null);
    if (window.__S5_ACTIVE_VIEW__ === 'lantern') window.__S5_ACTIVE_VIEW__ = null;
  };

  currentParliament = null;
  parliamentClicksBound = false;
  window.currentParliamentName = null;
  window.currentParliamentNodes = new Set();
  window.currentParliamentOtbrIds = new Set();
  nodesGeoJSON.features = [];

  container.innerHTML = `
    <section class="card dashboard-map-shell" id="mapWrap">
      <div id="mapLantern" class="dashboard-map-canvas"></div>
      ${toolbarHTML()}
      ${lanternLegendHTML()}
    </section>

    <div id="sidebarParlimen" class="dashboard-map-sidebar">
      <div id="sidebarContentParlimen">
        <div class="sidebar-header">
          <h3 class="parliament">PARLIAMENT</h3>
          <span id="parliamentCount">0</span>
        </div>

        <div class="search-wrapper">
          <i data-lucide="search" class="search-icon"></i>
          <input type="text" id="searchParlimen" placeholder="Search Parliament..." />
        </div>

        <div class="tree-item parent-item">
          <div class="tree-header">
            <strong>KUALA LUMPUR</strong>
            <i data-lucide="chevron-down" class="toggle-icon"></i>
          </div>
          <ul id="treeParlimen" class="parlimen-list"></ul>
        </div>

        <div id="sidebarFooter" class="current-selection-card">
          <div class="selection-label">CURRENT SELECTION</div>
          <div id="currentParliamentDisplay" class="selection-name">None selected</div>
          <div id="currentNodeCount" class="selection-count">0 devices</div>
          <button id="clearSelectionBtn" type="button" class="clear-selection-btn">Clear Selection</button>
        </div>
      </div>
    </div>

    <button id="sidebarHandleParlimen" class="sidebar-handle-parlimen" type="button"
            aria-label="Toggle Parliament sidebar">
      <i data-lucide="menu"></i>
    </button>
  `;

  const parentItem = container.querySelector('.parent-item');
  const parlimenList = container.querySelector('#treeParlimen');
  const toggleIcon = parentItem?.querySelector('.toggle-icon');

  if (parlimenList) parlimenList.innerHTML = '';

  on(parentItem, 'click', () => {
    if (!parlimenList) return;
    const isVisible = parlimenList.style.display === 'block';
    parlimenList.style.display = isVisible ? 'none' : 'block';
    toggleIcon?.classList.toggle('rotated', !isVisible);
  });

  const handle = container.querySelector('#sidebarHandleParlimen');
  const sidebar = container.querySelector('#sidebarParlimen');
  let sidebarOpen = false;

  const setHandleOpen = (open) => {
    if (!handle) return;
    handle.classList.toggle('is-open', open);
    handle.innerHTML = open ? '<i data-lucide="x"></i>' : '<i data-lucide="menu"></i>';
    window.lucide?.createIcons?.({ width: 18, height: 18 });
  };

  on(handle, 'click', () => {
    if (!sidebar || !handle) return;
    sidebarOpen = !sidebarOpen;
    sidebar.style.width = sidebarOpen ? '320px' : '0';
    handle.style.left = sidebarOpen ? '320px' : '0';
    setHandleOpen(sidebarOpen);
    setTimeout(() => map?.resize?.(), 310);
  });

  on(container.querySelector('#searchParlimen'), 'input', (event) => {
    const query = String(event.target.value || '').toLowerCase();
    container.querySelectorAll('.parlimen-item').forEach((li) => {
      li.style.display = li.textContent.toLowerCase().includes(query) ? 'flex' : 'none';
    });
  });

  on(window, 's5:parlimen-list-ready', () => {
    if (window.__S5_ACTIVE_VIEW__ !== 'lantern' || destroyed) return;
    const countEl = container.querySelector('#parliamentCount');
    if (countEl) countEl.textContent = String(container.querySelectorAll('.parlimen-item').length);
    if (parlimenList) parlimenList.style.display = 'block';
  });

  bindLanternLegendFilters();
  window.lucide?.createIcons?.({ width: 18, height: 18 });

  await new Promise((resolve) => requestAnimationFrame(resolve));
  if (destroyed) return cleanup;

  const initialCamera = getCurrentMapCameraPreset();

  map = new mapboxgl.Map({
    container: container.querySelector('#mapLantern'),
    style: getCurrentMapStyleUrl(),
    center: [101.6869, 3.1390],
    zoom: 11,
    pitch: initialCamera.pitch,
    bearing: initialCamera.bearing,
  });

  window.mapboxglLanternMap = map;
  window.__S5_LANTERN_MAP__ = map;
  setMap(map);

  on(container.querySelector('#clearSelectionBtn'), 'click', () => {
    clearParliamentSelection(map);
  });

  onMap(map, 'load', async () => {
    if (destroyed || window.__S5_ACTIVE_VIEW__ !== 'lantern') return;
    console.log('[LanternMap] Map loaded — no nodes loaded until Parliament selection');

    await loadLocalParlimenGeoJSON();
    await loadParlimenGeoJSONAndSidebar();
    await waitForParliamentList();

    addParlimenLayersIfNeededSafe();
    hidePOIs();
    await buildParliamentNodeMapping();

    removeExistingParliamentItemHandlers();
    bindParliamentClicks(map);

    installLanternSourcesAndLayers();
    bindLanternNodeClickPopup();
    applyLanternStatusFilter(lanternFilters);

    startLastSeenTicker();
    startGlobalHaloPulse();
    refreshLegendCounts();

    const countEl = container.querySelector('#parliamentCount');
    if (countEl) countEl.textContent = String(container.querySelectorAll('.parlimen-item').length);

    if (parlimenList) {
      parlimenList.style.display = 'block';
      toggleIcon?.classList.add('rotated');
    }

    console.log('[LanternMap] ✅ Map ready');
  });

  onMap(map, 'style.load', () => {
    if (destroyed || window.__S5_ACTIVE_VIEW__ !== 'lantern') return;
    addParlimenLayersIfNeededSafe();
    hidePOIs();
    installLanternSourcesAndLayers();
    bindLanternNodeClickPopup();
    applyLanternStatusFilter(lanternFilters);

    if (currentParliament && window.currentParliamentNodes instanceof Set) {
      filterVisibleNodesToAllowed(map, window.currentParliamentNodes, `${currentParliament}:style-reload`);
    }

    refreshLegendCounts();
  });

  on(window, 'resize', () => map?.resize?.());

  const toolbarCleanup = bindToolbar(map, container);
  if (typeof toolbarCleanup === 'function') disposers.push(toolbarCleanup);

  map.resize();
  return cleanup;
}
