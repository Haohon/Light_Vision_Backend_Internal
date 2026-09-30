// File: s5-web/assets/js/components/map-lantern.js - Fixed Version

import {
  setMap,
  formatTimeAgo,
  formatExactLocal,
  refreshLegendCounts   
} from './20260428-map-core.js';

import {
  installLanternSourcesAndLayers,
  applyLanternStatusFilter,
  bindLanternNodeClickPopup
} from './20260428-map-lantern-layers.js';

import {
  loadInitialNodes,
  hydrateLocalHeartbeatCache,
  loadHeartbeatCache,
  loadOtbr,
  startLastSeenTicker,
  startGlobalHaloPulse
} from './20260428-map-heartbeat.js';

import { toolbarHTML, bindToolbar } from './map-toolbar.js';
import {
  hidePOIs,
  addParlimenLayersIfNeededSafe,
  loadParlimenGeoJSONAndSidebar
} from './20260428-map-layers.js';

import { getApiBase } from '../../config.js';
const API_BASE = getApiBase();

// expose time helpers for last-seen ticker (CRITICAL for real-time updates)
window._formatTimeAgoForPopup = formatTimeAgo;
window._formatExactLocalForPopup = formatExactLocal;

// Global state for parliament-node mapping
let parlimenGroupsMap = {};
let parlimenDeviceTotals = {};   // Test total devices per parliament
let parlimenGeoJSON = null;
let currentParliament = null;

// -------- Lantern legend --------
function lanternLegendHTML() {
  return `
    <div id="legendBar" class="legendBar" aria-live="polite">

      <!-- Top summary -->
      <div class="line">
        Total Online: <span id="count-online">0</span> / <span id="count-total">0</span>
      </div>

      <!-- Lamp state -->
      <div class="line legend-row">
        ${legendCheckboxLantern("LAMP_ON", "lamp-on")}
        ${legendCheckboxLantern("LAMP_OFF", "lamp-off")}
        ${legendCheckboxLantern("LAMP_FAULT", "lamp-fault")}
      </div>
    </div>`;
}

function legendCheckboxLantern(key, cssClass = key) {
  return `
    <label>
      <input type="checkbox" class="lantern-filter" value="${key}" checked>
      <span class="dot ${cssClass}"></span> ${key.replace(/_/g,' ')} 
      <span id="count-${key}">0</span>
    </label>
  `;
}

// Local filters for lantern view only
const lanternFilters = new Set([
  'LAMP_ON',
  'LAMP_OFF',
  'LAMP_FAULT',
  'LAMP_OFFLINE'
]);

let lanternLegendBound = false;
function bindLanternLegendFilters() {
  if (lanternLegendBound) return;
  lanternLegendBound = true;

  document.addEventListener('change', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (!target.classList.contains('lantern-filter')) return;

    const key = target.value;
    if (target.checked) lanternFilters.add(key);
    else lanternFilters.delete(key);

    applyLanternStatusFilter(lanternFilters);
    refreshLegendCounts(); // Update counts when filters change
  });
}

// ------------------------------
// 🆕 Build Parliament-Node Mapping
// ------------------------------
async function buildParliamentNodeMapping() {
  try {
    const [otbrRes, deviceRes, groupRes] = await Promise.all([
      fetch(`${API_BASE}/api/otbr`),
      fetch(`${API_BASE}/api/devices`),
      fetch(`${API_BASE}/api/groups`)
    ]);

    const otbrData = otbrRes.ok ? await otbrRes.json() : [];
    const devicesData = deviceRes.ok ? await deviceRes.json() : [];
    const groupsData = groupRes.ok ? await groupRes.json() : [];

    const otbrToParliament = {};
    otbrData.forEach(o => {
      otbrToParliament[o.otbr_id] = (o.parlimen || 'Unknown').trim();
    });

    const deviceToOtbr = {};
    const deviceToNodeName = {};
    devicesData.forEach(d => {
      deviceToOtbr[d.eui64] = d.otbr_id;
      deviceToNodeName[d.eui64] = d.node_id || d.eui64;
    });

    // 🆕 Count TOTAL DEVICES per parliament
    parlimenDeviceTotals = {};
    devicesData.forEach(d => {
      const otbr = deviceToOtbr[d.eui64];
      const parliament = otbrToParliament[otbr] || 'Unknown';

      if (!parlimenDeviceTotals[parliament]) {
        parlimenDeviceTotals[parliament] = 0;
      }
      parlimenDeviceTotals[parliament]++;
    });

    // Build grouped nodes structure
    parlimenGroupsMap = {};

    groupsData.forEach(g => {
      if (!g.nodes?.length) return;

      const nodesWithInfo = g.nodes.map(eui64 => ({
        id: eui64,
        name: deviceToNodeName[eui64] || eui64
      }));

      const firstNodeOtbr = deviceToOtbr[g.nodes[0]];
      const parliament = otbrToParliament[firstNodeOtbr] || 'Unknown';

      if (!parlimenGroupsMap[parliament]) {
        parlimenGroupsMap[parliament] = [];
      }

      parlimenGroupsMap[parliament].push({
        id: g.id || g.group_id,
        group_id: g.group_id,
        name: g.group_id,
        nodes: nodesWithInfo
      });
    });

    console.log('[InitMap] ✅ Mapping ready');
    console.log('Totals:', parlimenDeviceTotals);
    console.log('Grouped:', parlimenGroupsMap);

  } catch (err) {
    console.warn('[InitMap] Failed to build parliament mapping:', err);
  }
}

// ------------------------------
// 🔥 ISSUE 2 FIX: Get Total Node Count for Parliament
// ------------------------------
function getParliamentNodeCount(parliamentName) {
  if (!parliamentName) return 0;
  
  // Find matching parliament key (case-insensitive)
  let matchingKey = null;
  for (let key in parlimenGroupsMap) {
    if (key.toUpperCase() === parliamentName.toUpperCase()) {
      matchingKey = key;
      break;
    }
  }

  const groups = matchingKey ? (parlimenGroupsMap[matchingKey] || []) : [];
  const totalNodes = groups.flatMap(g => g.nodes).length;
  
  return totalNodes;
}

// ------------------------------
// 🔥 ISSUE 1 FIX: True Load-On-Demand (EXACT PATTERN from create-group.js)
// ------------------------------
async function loadNodesForParliament(parliamentName, map) {
  console.log('[Map] Loading nodes for parliament:', parliamentName);

  // ✅ STEP 1: Clear all existing nodes from map
  try {
    // Clear the node source data
    const nodeSource = map.getSource('nodes');
    if (nodeSource) {
      nodeSource.setData({
        type: 'FeatureCollection',
        features: []
      });
      console.log('[Map] ✅ Previous nodes cleared');
    }
  } catch (err) {
    console.warn('[Map] Could not clear previous nodes:', err);
  }

  // ✅ STEP 2: Find matching parliament key (case-insensitive)
  let matchingKey = null;
  for (let key in parlimenGroupsMap) {
    if (key.toUpperCase() === parliamentName.toUpperCase()) {
      matchingKey = key;
      break;
    }
  }

  // Get groups for this parliament using the matched key
  const groups = matchingKey ? (parlimenGroupsMap[matchingKey] || []) : [];
  
  if (!groups.length) {
    console.warn('[Map] No groups found for:', parliamentName);
    console.warn('[Map] Available parliaments:', Object.keys(parlimenGroupsMap));
    return;
  }

  // Extract all node EUI64s
  const nodeIds = groups.flatMap(g => g.nodes.map(n => n.id));
  console.log('[Map] Nodes to load:', nodeIds.length);
  console.log('[Map] Node IDs:', nodeIds);

  // ✅ STEP 3: Load node data ONLY for this parliament (EXACT PATTERN from create-group.js)
  try {
    // 🔥 CRITICAL: Store the node IDs we want to display
    // The loadInitialNodes() function in map-heartbeat.js checks window.currentParliamentNodes
    // and will only load/display nodes that are in this Set
    window.currentParliamentNodes = new Set(nodeIds);
    
    // 🔥 This is the key - loadInitialNodes() will now only load these nodes
    await loadInitialNodes();
    hydrateLocalHeartbeatCache();
    await loadHeartbeatCache();
    await loadOtbr();
    
    console.log('[Map] ✅ Data loaded for', parliamentName);
    
  } catch (err) {
    console.error('[Map] ❌ Failed to load node data:', err);
    return;
  }

  // ✅ STEP 4: Fly to parliament center
  const feature = parlimenGeoJSON?.features?.find(f => 
    f.properties?.name?.toUpperCase() === parliamentName.toUpperCase()
  );
  
  if (feature && typeof turf !== 'undefined') {
    try {
      const center = turf.center(feature).geometry.coordinates;
      map.flyTo({ 
        center, 
        zoom: 13, 
        duration: 1000,
        essential: true 
      });
      console.log('[Map] ✅ Flying to parliament center:', center);
    } catch (err) {
      console.warn('[Map] Could not fly to parliament center:', err);
    }
  } else {
    console.warn('[Map] Parliament feature not found:', parliamentName);
  }

  // ✅ STEP 5: Refresh counts and filters
  setTimeout(() => {
    refreshLegendCounts();
    applyLanternStatusFilter(lanternFilters);
  }, 100);

  console.log('[Map] ✅ Nodes loaded for:', parliamentName);
}

// ------------------------------
// 🔥 ISSUE 2 FIX: Update Sidebar Footer with Proper Counts
// ------------------------------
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
    if (countEl) countEl.textContent = '0 devices / 0 grouped';
    return;
  }

  // case-insensitive match
  const key = Object.keys(parlimenGroupsMap)
    .find(k => k.toUpperCase() === parliamentName.toUpperCase());

  const grouped = key
    ? parlimenGroupsMap[key].reduce((n, g) => n + g.nodes.length, 0)
    : 0;

  const total = key
    ? (parlimenDeviceTotals[key] || 0)
    : 0;

  if (countEl) {
    countEl.textContent = `${total} devices / ${grouped} grouped`;
  }

  console.log('[Sidebar]', parliamentName, total, '/', grouped);
}
// ------------------------------
// 🆕 Clear Selection
// ------------------------------
function clearParliamentSelection(map) {
  console.log('[Map] 🧹 Clearing parliament selection');
  
  // Clear highlights
  document.querySelectorAll('.parlimen-item').forEach(item => {
    item.classList.remove('active');
  });
  
  // Clear current selection
  currentParliament = null;
  
  // Hide all nodes
  const nodeSource = map.getSource('nodes');
  if (nodeSource) {
    nodeSource.setData({
      type: 'FeatureCollection',
      features: []
    });
  }
  
  // Update footer
  updateSidebarFooter(null);
  
  // Reset zoom
  map.flyTo({ 
    center: [101.6869, 3.1390], 
    zoom: 11, 
    duration: 1000 
  });
  
  // Refresh legend (shows 0/0)
  setTimeout(() => refreshLegendCounts(), 100);
  
  console.log('[Map] ✅ Selection cleared');
}

// ------------------------------
// 🆕 Bind Parliament Click Events
// ------------------------------
function bindParliamentClicks(map) {
  document.querySelectorAll('.parlimen-item').forEach(li => {
    li.addEventListener('click', async (e) => {
      e.stopPropagation();

      const parliamentName = li.textContent.trim();
      console.log('[Parliament] 🔵 Clicked:', parliamentName);

      // Clear previous highlights
      document.querySelectorAll('.parlimen-item').forEach(item => {
        item.classList.remove('active');
      });

      // Highlight clicked parliament
      li.classList.add('active');
      currentParliament = parliamentName;

      // Update footer display FIRST (shows immediately)
      updateSidebarFooter(parliamentName);

      // Then load nodes (may take a moment)
      await loadNodesForParliament(parliamentName, map);
    });
  });
}

// ---------- Main mount for Lantern View ----------
export async function mountLanternMap(container) {
  container.innerHTML = `
    <section class="card" id="mapWrap">
      <div id="mapLantern"></div>
      ${toolbarHTML()}
      ${lanternLegendHTML()}
    </section>

    <!-- Sidebar -->
    <div id="sidebarParlimen">
      <div id="sidebarContentParlimen">
        <!-- Header -->
        <div class="sidebar-header">
          <h3 class="parliament">PARLIAMENT</h3>
          <span id="parliamentCount">0</span>
        </div>

        <!-- Search Bar -->
        <div class="search-wrapper">
          <input type="text" id="searchParlimen" placeholder="Search PARLIAMENT..."/>
          <span class="search-icon">🔍</span>
        </div> 

        <!-- Parliament List -->
        <div class="tree-item parent-item">
            <div class="tree-header">
              <strong>KUALA LUMPUR</strong>
              <span class="toggle-icon">▼</span>
            </div>
            <ul id="treeParlimen" class="parlimen-list"></ul>
        </div>

        <!-- Footer Stats -->
        <div id="sidebarFooter">
          <div>CURRENT SELECTION</div>
          <div id="currentParliamentDisplay">None selected</div>
          <div id="currentNodeCount">0 nodes</div>
          <button id="clearSelectionBtn">Clear Selection</button>
        </div>
      </div>
    </div>

    <!-- Sidebar Handle -->
    <div id="sidebarHandleParlimen" aria-label="Toggle constituency sidebar">
      <span id="handleIcon">☰</span>
    </div>
  `;

  // ------------------------------
  // Parliament list toggle
  // ------------------------------
  const parentItem = document.querySelector('.parent-item');
  const parlimenList = document.getElementById('treeParlimen');
  const toggleIcon = parentItem?.querySelector('.toggle-icon');

  parlimenList.innerHTML = ''; // clear UL

  parentItem?.addEventListener('click', () => {
    if (!parlimenList) return;
    const isVisible = parlimenList.style.display === 'block';
    parlimenList.style.display = isVisible ? 'none' : 'block';
    toggleIcon?.classList.toggle('rotated', !isVisible);
  });

  // ------------------------------
  // Sidebar toggle behavior
  // ------------------------------
  const handle = document.getElementById('sidebarHandleParlimen');
  const sidebar = document.getElementById('sidebarParlimen');
  const handleIcon = document.getElementById('handleIcon');
  let sidebarOpen = false;

  handle?.addEventListener('click', () => {
    if (!sidebar || !handle) return;
    sidebarOpen = !sidebarOpen;
    sidebar.style.width = sidebarOpen ? '320px' : '0';
    handle.style.left = sidebarOpen ? '320px' : '0';
    handleIcon.textContent = sidebarOpen ? '✕' : '☰';
    setTimeout(() => window.mapboxglLanternMap?.resize(), 310);
  });

  // ------------------------------
  // Sidebar search
  // ------------------------------
  const searchInput = document.getElementById('searchParlimen');
  searchInput?.addEventListener('input', e => {
    const query = e.target.value.toLowerCase();
    document.querySelectorAll('.parlimen-item').forEach(li => {
      li.style.display = li.textContent.toLowerCase().includes(query) ? 'flex' : 'none';
    });
  });

  // Bind legend filters
  bindLanternLegendFilters();

  // ------------------------------
  // Initialize Map
  // ------------------------------
  const map = new mapboxgl.Map({
    container: 'mapLantern',
    style: 'mapbox://styles/mapbox/light-v11',
    center: [101.6869, 3.1390],
    zoom: 11
  });

  window.mapboxglLanternMap = map;
  setMap(map);

  // Bind clear selection button
  document.getElementById('clearSelectionBtn')?.addEventListener('click', () => {
    clearParliamentSelection(map);
  });

  // ------------------------------
  // Map load
  // ------------------------------
  map.on('load', async () => {
    console.log('[InitMap] 🗺️ Map loaded — NO nodes loaded initially');

    await loadParlimenGeoJSONAndSidebar();
    addParlimenLayersIfNeededSafe();
    hidePOIs();

    await buildParliamentNodeMapping();

    installLanternSourcesAndLayers();
    bindLanternNodeClickPopup();
    applyLanternStatusFilter(lanternFilters);

    startLastSeenTicker();
    startGlobalHaloPulse();

    refreshLegendCounts();
    bindParliamentClicks(map);

    const countEl = document.getElementById('parliamentCount');
    if (countEl) countEl.textContent = document.querySelectorAll('.parlimen-item').length;

    if (parlimenList) {
      parlimenList.style.display = 'block';
      toggleIcon?.classList.add('rotated');
    }

    console.log('[InitMap] ✅ Map ready');
  });

  map.on('style.load', () => {
    addParlimenLayersIfNeededSafe();
    hidePOIs();
    installLanternSourcesAndLayers();
    bindLanternNodeClickPopup();
    applyLanternStatusFilter(lanternFilters);
    refreshLegendCounts();
  });

  window.addEventListener('resize', () => map.resize());
  bindToolbar(map);
}
/*// File: s5-web/assets/js/components/map-lantern.js version 1

import {
  setMap,
  formatTimeAgo,
  formatExactLocal,
  refreshLegendCounts   
} from './map-core.js';

import {
  installLanternSourcesAndLayers,
  applyLanternStatusFilter,
  bindLanternNodeClickPopup
} from './map-lantern-layers.js';

import {
  loadInitialNodes,
  hydrateLocalHeartbeatCache,
  loadHeartbeatCache,
  loadOtbr,
  startLastSeenTicker,
  startGlobalHaloPulse
} from './map-heartbeat.js';

import { toolbarHTML, bindToolbar } from './map-toolbar.js';
import {
  hidePOIs,
  addParlimenLayersIfNeededSafe,
  loadParlimenGeoJSONAndSidebar
} from './map-layers.js';

import { getApiBase } from '../config.js';
const API_BASE = getApiBase();

// expose time helpers for last-seen ticker
window._formatTimeAgoForPopup = formatTimeAgo;
window._formatExactLocalForPopup = formatExactLocal;

// -------- Lantern legend --------
function lanternLegendHTML() {
  return `
    <div id="legendBar" class="legendBar" aria-live="polite">

      <!-- Top summary -->
      <div class="line">
        Total Online: <span id="count-online">0</span> / <span id="count-total">0</span>
      </div>

      <!-- Lamp state -->
      <div class="line legend-row">
        ${legendCheckboxLantern("LAMP_ON", "lamp-on")}
        ${legendCheckboxLantern("LAMP_OFF", "lamp-off")}
        ${legendCheckboxLantern("LAMP_FAULT", "lamp-fault")}
      </div>
    </div>`;
}

function legendCheckboxLantern(key, cssClass = key) {
  return `
    <label>
      <input type="checkbox" class="lantern-filter" value="${key}" checked>
      <span class="dot ${cssClass}"></span> ${key.replace(/_/g,' ')} 
      <span id="count-${key}">0</span>
    </label>
  `;
}

// Local filters for lantern view only
const lanternFilters = new Set([
  'LAMP_ON',
  'LAMP_OFF',
  'LAMP_FAULT',
  'LAMP_OFFLINE'
]);

let lanternLegendBound = false;
function bindLanternLegendFilters() {
  if (lanternLegendBound) return;
  lanternLegendBound = true;

  document.addEventListener('change', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (!target.classList.contains('lantern-filter')) return;

    const key = target.value;
    if (target.checked) lanternFilters.add(key);
    else lanternFilters.delete(key);

    applyLanternStatusFilter(lanternFilters);
  });
}

// ---------- Main mount for Lantern View ----------
export async function mountLanternMap(container) {
  container.innerHTML = `
    <section class="card" id="mapWrap" style="position:relative;">
      <div id="mapLantern" style="width:100%;height:600px"></div>
      ${toolbarHTML()}
      ${lanternLegendHTML()}
    </section>
  `;

  bindLanternLegendFilters();

  // Map init – same pattern as dashboard map
  const map = new mapboxgl.Map({
    container: 'mapLantern',
    style: 'mapbox://styles/mapbox/streets-v12',
    center: [101.6869, 3.1390],
    zoom: 11
  });

  window.mapboxglLanternMap = map;
  setMap(map);

  map.on('load', async () => {
    await loadParlimenGeoJSONAndSidebar();   // ensure GeoJSON loaded
    addParlimenLayersIfNeededSafe();         // ensure layers added

    hidePOIs();
    
    await loadInitialNodes();
    hydrateLocalHeartbeatCache();
    await loadHeartbeatCache();
    await loadOtbr();

    installLanternSourcesAndLayers();
    bindLanternNodeClickPopup();
    applyLanternStatusFilter(lanternFilters);

    startLastSeenTicker();
    startGlobalHaloPulse();
    refreshLegendCounts();
  });


  map.on('style.load', () => {
    addParlimenLayersIfNeededSafe();   
    hidePOIs();                        
    installLanternSourcesAndLayers();
    bindLanternNodeClickPopup();
    applyLanternStatusFilter(lanternFilters);
    refreshLegendCounts();
  });


  window.addEventListener('resize', () => map.resize());

  // 🔄 Use the SAME toolbar behaviour as network view
  bindToolbar(map);
}


// File: s5-web/assets/js/components/map-lantern.js Version 2

import {
  setMap,
  formatTimeAgo,
  formatExactLocal,
  refreshLegendCounts   
} from './map-core.js';

import {
  installLanternSourcesAndLayers,
  applyLanternStatusFilter,
  bindLanternNodeClickPopup
} from './map-lantern-layers.js';

import {
  loadInitialNodes,
  hydrateLocalHeartbeatCache,
  loadHeartbeatCache,
  loadOtbr,
  startLastSeenTicker,
  startGlobalHaloPulse
} from './map-heartbeat.js';

import { toolbarHTML, bindToolbar } from './map-toolbar.js';
import {
  hidePOIs,
  addParlimenLayersIfNeededSafe,
  loadParlimenGeoJSONAndSidebar
} from './map-layers.js';

import { getApiBase } from '../config.js';
const API_BASE = getApiBase();

// expose time helpers for last-seen ticker
window._formatTimeAgoForPopup = formatTimeAgo;
window._formatExactLocalForPopup = formatExactLocal;

// Global state for parliament-node mapping
let parlimenGroupsMap = {};
let parlimenGeoJSON = null;
let currentParliament = null;

// -------- Lantern legend --------
function lanternLegendHTML() {
  return `
    <div id="legendBar" class="legendBar" aria-live="polite">

      <!-- Top summary -->
      <div class="line">
        Total Online: <span id="count-online">0</span> / <span id="count-total">0</span>
      </div>

      <!-- Lamp state -->
      <div class="line legend-row">
        ${legendCheckboxLantern("LAMP_ON", "lamp-on")}
        ${legendCheckboxLantern("LAMP_OFF", "lamp-off")}
        ${legendCheckboxLantern("LAMP_FAULT", "lamp-fault")}
      </div>
    </div>`;
}

function legendCheckboxLantern(key, cssClass = key) {
  return `
    <label>
      <input type="checkbox" class="lantern-filter" value="${key}" checked>
      <span class="dot ${cssClass}"></span> ${key.replace(/_/g,' ')} 
      <span id="count-${key}">0</span>
    </label>
  `;
}

// Local filters for lantern view only
const lanternFilters = new Set([
  'LAMP_ON',
  'LAMP_OFF',
  'LAMP_FAULT',
  'LAMP_OFFLINE'
]);

let lanternLegendBound = false;
function bindLanternLegendFilters() {
  if (lanternLegendBound) return;
  lanternLegendBound = true;

  document.addEventListener('change', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLInputElement)) return;
    if (!target.classList.contains('lantern-filter')) return;

    const key = target.value;
    if (target.checked) lanternFilters.add(key);
    else lanternFilters.delete(key);

    applyLanternStatusFilter(lanternFilters);
  });
}

// ------------------------------
// 🆕 Load Nodes On-Demand for Parliament
// ------------------------------
async function loadNodesForParliament(parliamentName, map) {
  console.log('[Map] Loading nodes for parliament:', parliamentName);

  // Find matching parliament key (case-insensitive)
  let matchingKey = null;
  for (let key in parlimenGroupsMap) {
    if (key.toUpperCase() === parliamentName.toUpperCase()) {
      matchingKey = key;
      break;
    }
  }

  const groups = matchingKey ? (parlimenGroupsMap[matchingKey] || []) : [];
  
  if (!groups.length) {
    console.warn('[Map] No groups found for:', parliamentName);
    console.warn('[Map] Available parliaments:', Object.keys(parlimenGroupsMap));
    return;
  }

  const nodeIds = groups.flatMap(g => g.nodes.map(n => n.id));
  console.log('[Map] Nodes to load:', nodeIds.length);

  // Load ALL node data
  try {
    await loadInitialNodes();
    hydrateLocalHeartbeatCache();
    await loadHeartbeatCache();
    await loadOtbr();
    
    console.log('[Map] ✅ Data loaded');
  } catch (err) {
    console.error('[Map] ❌ Failed to load node data:', err);
    return;
  }

  // Filter and show only this parliament's nodes
  const nodeSource = map.getSource('nodes');
  if (nodeSource && nodeSource._data && nodeSource._data.features) {
    const filteredFeatures = nodeSource._data.features.filter(feature => {
      const featureId = feature.properties?.id;
      return nodeIds.some(nid => nid === featureId || nid.toUpperCase() === featureId?.toUpperCase());
    });

    nodeSource.setData({
      type: 'FeatureCollection',
      features: filteredFeatures
    });

    console.log('[Map] ✅ Showing', filteredFeatures.length, 'nodes for', parliamentName);
  }

  // Fly to parliament center
  const feature = parlimenGeoJSON?.features?.find(f => 
    f.properties?.name?.toUpperCase() === parliamentName.toUpperCase()
  );
  
  if (feature && typeof turf !== 'undefined') {
    try {
      const center = turf.center(feature).geometry.coordinates;
      map.flyTo({ 
        center, 
        zoom: 13, 
        duration: 1000,
        essential: true 
      });
      console.log('[Map] ✅ Flying to parliament center:', center);
    } catch (err) {
      console.warn('[Map] Could not fly to parliament center:', err);
    }
  }

  console.log('[Map] ✅ Nodes loaded for:', parliamentName);
}

// ------------------------------
// 🆕 Build Parliament-Node Mapping
// ------------------------------
async function buildParliamentNodeMapping() {
  try {
    const [otbrRes, deviceRes, groupRes] = await Promise.all([
      fetch(`${API_BASE}/api/otbrs`),
      fetch(`${API_BASE}/api/devices`),
      fetch(`${API_BASE}/api/groups`)
    ]);

    const otbrData = otbrRes.ok ? await otbrRes.json() : [];
    const devicesData = deviceRes.ok ? await deviceRes.json() : [];
    const groupsData = groupRes.ok ? await groupRes.json() : [];

    const otbrMap = {};
    otbrData.forEach(o => otbrMap[o.otbr_id] = (o.parlimen || 'Unknown').trim());

    const deviceMap = {};
    devicesData.forEach(d => deviceMap[d.eui64] = d.otbr_id);

    parlimenGroupsMap = {};
    groupsData.forEach(g => {
      const nodesWithInfo = g.nodes.map(eui64 => ({
        id: eui64,
        name: devicesData.find(d => d.eui64 === eui64)?.node_id || eui64
      }));

      const firstNodeOtbr = deviceMap[g.nodes[0]];
      const parliament = otbrMap[firstNodeOtbr] || 'Unknown';

      if (!parlimenGroupsMap[parliament]) parlimenGroupsMap[parliament] = [];
      parlimenGroupsMap[parliament].push({
        id: g.id || g.group_id,
        group_id: g.group_id,
        name: g.group_id,
        nodes: nodesWithInfo
      });
    });

    console.log('[InitMap] ✅ parlimenGroupsMap built:', parlimenGroupsMap);
  } catch (err) {
    console.warn('[InitMap] Failed to build parliament mapping:', err);
  }
}

// ------------------------------
// 🆕 Bind Parliament Click Events
// ------------------------------
function bindParliamentClicks(map) {
  document.querySelectorAll('.parlimen-item').forEach(li => {
    li.addEventListener('click', async (e) => {
      e.stopPropagation();

      const parliamentName = li.textContent.trim();
      console.log('[UI] Parliament clicked → loading nodes');
      console.log('[Parliament] 🔵 Clicked:', parliamentName);

      // Clear previous highlights
      document.querySelectorAll('.parlimen-item').forEach(item => {
        item.classList.remove('active');
      });

      // Highlight clicked parliament
      li.classList.add('active');
      currentParliament = parliamentName;

      // Update footer display
      updateSidebarFooter(parliamentName);

      // Load nodes for this parliament
      await loadNodesForParliament(parliamentName, map);
    });
  });
}

// ------------------------------
// 🆕 Update Sidebar Footer
// ------------------------------
function updateSidebarFooter(parliamentName) {
  const displayEl = document.getElementById('currentParliamentDisplay');
  const countEl = document.getElementById('currentNodeCount');

  if (displayEl) {
    displayEl.textContent = parliamentName;
  }

  // Find matching key
  let matchingKey = null;
  for (let key in parlimenGroupsMap) {
    if (key.toUpperCase() === parliamentName.toUpperCase()) {
      matchingKey = key;
      break;
    }
  }

  const groups = matchingKey ? (parlimenGroupsMap[matchingKey] || []) : [];
  const nodeCount = groups.flatMap(g => g.nodes).length;

  if (countEl) {
    countEl.textContent = `${nodeCount} node${nodeCount !== 1 ? 's' : ''}`;
  }
}

export async function mountLanternMap(container) {
  container.innerHTML = `
    <section class="card" id="mapWrap" style="position:relative; width:100%; height:calc(100vh - 64px);">
      <div id="mapLantern" style="width:100%; height:100%;"></div>
      ${toolbarHTML()}
      ${lanternLegendHTML()}
    </section>

    <!-- 🎨 Modernized Sidebar -->
    <div id="sidebarParlimen" style="
      height:calc(100vh - 64px);
      width:0;
      position:fixed; top:64px; left:0;
      background: linear-gradient(180deg, #1e293b 0%, #0f172a 100%);
      overflow-y:auto;
      transition:width 0.3s cubic-bezier(0.4, 0, 0.2, 1);
      z-index:1000;
      border-top-right-radius:16px; border-bottom-right-radius:16px;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      font-size:14px;
      box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.5);
    ">
      <div id="sidebarContentParlimen" style="padding:20px; display:block;">
        <!-- Header -->
        <div style="
          display: flex;
          align-items: center;
          justify-content: space-between;
          margin-bottom: 20px;
          padding-bottom: 16px;
          border-bottom: 2px solid #334155;
        ">
          <h3 style="
            margin: 0;
            color: #f1f5f9;
            font-size: 18px;
            font-weight: 700;
            letter-spacing: 0.5px;
          ">CONSTITUENCIES</h3>
          <span id="parliamentCount" style="
            background: #3b82f6;
            color: white;
            padding: 4px 12px;
            border-radius: 12px;
            font-size: 12px;
            font-weight: 600;
          ">0</span>
        </div>

        <!-- Search Bar -->
        <div style="position: relative; margin-bottom: 16px;">
          <input type="text" id="searchParlimen" placeholder="Search constituencies..." style="
            width: 100%;
            padding: 12px 16px 12px 40px;
            border: 2px solid #334155;
            border-radius: 12px;
            background: #1e293b;
            color: #f1f5f9;
            font-size: 14px;
            outline: none;
            transition: all 0.2s;
            box-sizing: border-box;
          " onfocus="this.style.borderColor='#3b82f6'; this.style.background='#0f172a';"
             onblur="this.style.borderColor='#334155'; this.style.background='#1e293b';">
          <span style="
            position: absolute;
            left: 12px;
            top: 50%;
            transform: translateY(-50%);
            color: #64748b;
            font-size: 16px;
          ">🔍</span>
        </div>

        <!-- Parliament List -->
        <div class="tree-item parent-item" style="
          list-style:none;
          padding: 14px 16px;
          cursor:pointer;
          border-radius: 12px;
          background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%);
          margin-bottom: 12px;
          transition: all 0.3s;
          box-shadow: 0 4px 6px rgba(59, 130, 246, 0.3);
        " onmouseenter="this.style.transform='translateY(-2px)'; this.style.boxShadow='0 8px 12px rgba(59, 130, 246, 0.4)';"
           onmouseleave="this.style.transform='translateY(0)'; this.style.boxShadow='0 4px 6px rgba(59, 130, 246, 0.3)';">
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <strong style="color: white; font-size: 15px; letter-spacing: 0.5px;">KUALA LUMPUR</strong>
            <span class="toggle-icon" style="
              color: white;
              font-size: 12px;
              transition: transform 0.3s;
            ">▼</span>
          </div>
          <ul id="treeParlimen" style="
            list-style:none;
            padding-left: 0;
            margin: 12px 0 0 0;
            display:none;
          "></ul>
        </div>

        <!-- Footer Stats -->
        <div id="sidebarFooter" style="
          margin-top: 24px;
          padding: 16px;
          background: #0f172a;
          border-radius: 12px;
          border: 1px solid #334155;
        ">
          <div style="color: #94a3b8; font-size: 12px; margin-bottom: 8px;">CURRENT SELECTION</div>
          <div id="currentParliamentDisplay" style="
            color: #f1f5f9;
            font-size: 14px;
            font-weight: 600;
          ">None selected</div>
          <div id="currentNodeCount" style="
            color: #64748b;
            font-size: 12px;
            margin-top: 4px;
          ">0 nodes</div>
        </div>
      </div>
    </div>

    <!-- 🎨 Modernized Sidebar Handle -->
    <div id="sidebarHandleParlimen" style="
      position:fixed; top:64px; left:0;
      width:32px; height:80px;
      background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%);
      color:#fff;
      display:flex; align-items:center; justify-content:center;
      border-radius:0 12px 12px 0;
      cursor:pointer; font-size:20px; font-weight:bold;
      z-index:1001;
      transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
      box-shadow: 0 10px 15px -3px rgba(0, 0, 0, 0.3);
    " aria-label="Toggle constituency sidebar"
       onmouseenter="this.style.transform='translateX(4px)'; this.style.boxShadow='0 20px 25px -5px rgba(0, 0, 0, 0.4)';"
       onmouseleave="this.style.transform='translateX(0)'; this.style.boxShadow='0 10px 15px -3px rgba(0, 0, 0, 0.3)';">
      <span style="transition: transform 0.3s;" id="handleIcon">☰</span>
    </div>

    <style>
      /* Custom scrollbar for sidebar 
      #sidebarParlimen::-webkit-scrollbar {
        width: 8px;
      }
      #sidebarParlimen::-webkit-scrollbar-track {
        background: #0f172a;
      }
      #sidebarParlimen::-webkit-scrollbar-thumb {
        background: #334155;
        border-radius: 4px;
      }
      #sidebarParlimen::-webkit-scrollbar-thumb:hover {
        background: #475569;
      }

      /* Parliament item styles 
      .parlimen-item {
        padding: 12px 16px;
        margin: 4px 0;
        border-radius: 8px;
        background: #1e293b;
        color: #cbd5e1;
        cursor: pointer;
        transition: all 0.2s;
        border: 1px solid transparent;
        display: flex;
        align-items: center;
        justify-content: space-between;
      }

      .parlimen-item:hover {
        background: #334155;
        border-color: #3b82f6;
        transform: translateX(4px);
      }

      .parlimen-item.active {
        background: linear-gradient(135deg, #3b82f6 0%, #2563eb 100%);
        color: white;
        font-weight: 600;
        border-color: #60a5fa;
        box-shadow: 0 4px 6px rgba(59, 130, 246, 0.3);
      }

      .parlimen-item-icon {
        font-size: 18px;
        margin-right: 8px;
      }

      .toggle-icon.rotated {
        transform: rotate(180deg);
      }
    </style>
  `;

  // ------------------------------
  // Parliament list toggle
  // ------------------------------
  const parentItem = document.querySelector('.parent-item');
  const parlimenList = document.getElementById('treeParlimen');
  const toggleIcon = parentItem?.querySelector('.toggle-icon');
  
  parentItem?.addEventListener('click', () => {
    if (!parlimenList) return;
    const isVisible = parlimenList.style.display === 'block';
    parlimenList.style.display = isVisible ? 'none' : 'block';
    toggleIcon?.classList.toggle('rotated', !isVisible);
  });

  // ------------------------------
  // Sidebar toggle behaviour
  // ------------------------------
  const handle = document.getElementById('sidebarHandleParlimen');
  const sidebar = document.getElementById('sidebarParlimen');
  const handleIcon = document.getElementById('handleIcon');
  let sidebarOpen = false;

  handle?.addEventListener('click', () => {
    if (!sidebar || !handle) return;
    sidebarOpen = !sidebarOpen;
    sidebar.style.width = sidebarOpen ? '320px' : '0';
    handle.style.left = sidebarOpen ? '320px' : '0';
    handleIcon.textContent = sidebarOpen ? '✕' : '☰';
    setTimeout(() => window.mapboxglLanternMap?.resize(), 310);
  });

  // Sidebar search
  document.getElementById('searchParlimen')?.addEventListener('input', e => {
    const query = e.target.value.toLowerCase();
    document.querySelectorAll('.parlimen-item').forEach(li => {
      li.style.display = li.textContent.toLowerCase().includes(query) ? 'flex' : 'none';
    });
  });

  // ------------------------------
  // Initialize Map
  // ------------------------------
  requestAnimationFrame(() => {
    const map = new mapboxgl.Map({
      container: 'mapLantern',
      style: 'mapbox://styles/mapbox/streets-v12',
      center: [101.6869, 3.1390],
      zoom: 11
    });

    window.mapboxglLanternMap = map;
    setMap(map);

    map.on('load', async () => {
      console.log('[InitMap] Map loaded — NO nodes yet');

      // Load parliament boundaries and build node mapping
      await loadParlimenGeoJSONAndSidebar();
      addParlimenLayersIfNeededSafe();
      hidePOIs();

      // Build parliament-node mapping
      await buildParliamentNodeMapping();

      // 🆕 CRITICAL: Initialize node data structures (but don't display nodes)
      try {
        await loadInitialNodes(); // This creates the 'nodes' source
        hydrateLocalHeartbeatCache();
        
        // Clear the source immediately so no nodes appear
        const nodeSource = map.getSource('nodes');
        if (nodeSource) {
          nodeSource.setData({
            type: 'FeatureCollection',
            features: []
          });
          console.log('[InitMap] ✅ Node source initialized (empty)');
        }
      } catch (err) {
        console.warn('[InitMap] Could not initialize node source:', err);
      }

      // Install layers
      installLanternSourcesAndLayers();
      bindLanternNodeClickPopup();
      applyLanternStatusFilter(lanternFilters);

      startLastSeenTicker();
      startGlobalHaloPulse();
      refreshLegendCounts();

      // 🆕 Bind parliament click events
      bindParliamentClicks(map);

      // Update parliament count
      const count = document.querySelectorAll('.parlimen-item').length;
      const countEl = document.getElementById('parliamentCount');
      if (countEl) countEl.textContent = count;

      // Auto-expand the list
      if (parlimenList) {
        parlimenList.style.display = 'block';
        toggleIcon?.classList.add('rotated');
      }
    });

    map.on('style.load', () => {
      addParlimenLayersIfNeededSafe();
      hidePOIs();
      installLanternSourcesAndLayers();
      bindLanternNodeClickPopup();
      applyLanternStatusFilter(lanternFilters);
      refreshLegendCounts();
    });

    // ------------------------------
    // Resize handling
    // ------------------------------
    const resizeMap = () => map.resize();
    window.addEventListener('resize', resizeMap);

    map.resize();

    bindToolbar(map);
    bindLanternLegendFilters();
  });
}
  */
