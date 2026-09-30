// File: s5-web/assets/js/components/map.js

import {
  setMap,
  formatTimeAgo,
  formatExactLocal,
  currentFilters,
  nodesGeoJSON,
  otbrGeoJSON,
  findmeGeoJSON,
  refreshLegendCounts,
  setCurrentMapMode,
  currentView,
  getCurrentMapStyleUrl,
  getCurrentMapCameraPreset
} from './map-core.js';

import {
  hidePOIs,
  installDataSourcesAndLayers,
  addParlimenLayersIfNeededSafe,
  loadParlimenGeoJSONAndSidebar,
  applyStatusLayerFilter,
  installLanternLayers,
  installNetworkHeatmapLayers
} from './map-layers.js';

import {
  loadInitialNodes,
  hydrateLocalHeartbeatCache,
  loadHeartbeatCache,
  loadOtbr,
  startLastSeenTicker,
  startGlobalHaloPulse,
  stopGlobalHaloPulse
} from './map-heartbeat.js';

import { toolbarHTML, bindToolbar } from './map-toolbar.js';
import { initGroupModule } from './map-groups.js';


import { getApiBase } from '../../config.js';
const API_BASE = getApiBase();


// -----------------------------------------------------------------------------
// Network-view parliament filtering
// -----------------------------------------------------------------------------
const NETWORK_NO_SELECTION_ID = '__NETWORK_NO_PARLIMEN_SELECTED__';
let networkParlimenNodesMap = {};
let networkParlimenOtbrMap = {};
let networkParlimenTotals = {};
let currentNetworkParliament = null;
let networkParliamentSelectionBound = false;
let networkActiveMap = null;
let lastNetworkSelectionKey = '';
let lastNetworkSelectionAt = 0;

function normalizeNetworkId(value) {
  if (value == null) return '';
  return String(value).trim().replace(/^0x/i, '').toUpperCase();
}

function normalizeParliamentName(value) {
  return String(value || 'Unknown').trim();
}

function setActiveNetworkView() {
  window.__S5_ACTIVE_VIEW__ = 'network';
}

function isActiveNetworkView() {
  return window.__S5_ACTIVE_VIEW__ === 'network';
}

function clearNetworkParliamentSelectionState() {
  currentNetworkParliament = null;
  window.currentParliamentName = null;
  window.currentParliamentNodes = new Set([NETWORK_NO_SELECTION_ID]);
  window.currentParliamentOtbrIds = new Set([NETWORK_NO_SELECTION_ID]);

  // Keep global GeoJSON caches empty until a Parliament is selected.
  // installDataSourcesAndLayers() uses these objects during style reloads.
  nodesGeoJSON.features = [];
  otbrGeoJSON.features = [];
  findmeGeoJSON.features = [];
}

function clearNetworkMapSources(map) {
  // Keep global GeoJSON caches and Mapbox sources aligned.
  // Without this, old nodes can reappear after style changes or SPA view switches.
  nodesGeoJSON.features = [];
  otbrGeoJSON.features = [];
  findmeGeoJSON.features = [];

  if (!map) return;

  if (map.getSource('nodes')) {
    map.getSource('nodes').setData(nodesGeoJSON);
  }

  if (map.getSource('otbrs')) {
    map.getSource('otbrs').setData(otbrGeoJSON);
  }

  if (map.getSource('findme')) {
    map.getSource('findme').setData(findmeGeoJSON);
  }

  refreshLegendCounts();
}

function getMatchingNetworkParliamentKey(parliamentName) {
  const target = String(parliamentName || '').trim().toUpperCase();
  if (!target) return null;

  return Object.keys(networkParlimenNodesMap).find((key) => key.toUpperCase() === target) || null;
}

function getNetworkParliamentCount(parliamentName) {
  const key = getMatchingNetworkParliamentKey(parliamentName);
  if (!key) return 0;
  return networkParlimenTotals[key] ?? networkParlimenNodesMap[key]?.size ?? 0;
}

function setNetworkSidebarListVisible(visible) {
  const list = document.getElementById('treeParlimen');
  const toggleIcon = document.querySelector('#sidebarParlimen .toggle-icon');
  if (!list) return;

  list.style.display = visible ? 'block' : 'none';
  toggleIcon?.classList.toggle('rotated', visible);
  if (toggleIcon) toggleIcon.textContent = visible ? '▲' : '▼';
}

function refreshNetworkSidebarCount() {
  const countEl = document.getElementById('parliamentCount');
  if (!countEl) return;
  countEl.textContent = String(document.querySelectorAll('#treeParlimen .parlimen-item').length);
}

function renderNetworkParliamentListFromMapping(reason = 'mapping') {
  const list = document.getElementById('treeParlimen');
  if (!list) {
    console.warn('[NetworkMap] Cannot render Parliament list: #treeParlimen not found');
    return 0;
  }

  const existingCount = list.querySelectorAll('.parlimen-item[data-parlimen]').length;
  const keys = Object.keys(networkParlimenNodesMap || {})
    .map((name) => String(name || '').trim())
    .filter((name) => name && name.toUpperCase() !== 'UNKNOWN')
    .sort((a, b) => a.localeCompare(b));

  if (!keys.length) {
    if (existingCount > 0) {
      refreshNetworkSidebarCount();
      setNetworkSidebarListVisible(true);
      console.warn('[NetworkMap] API mapping has no named Parliament, keeping existing GeoJSON sidebar list');
      return existingCount;
    }

    list.innerHTML = `
      <li class="parlimen-item" style="cursor:default;opacity:.75;">
        No Parliament found from /api/otbr or /api/devices
      </li>
    `;
    refreshNetworkSidebarCount();
    setNetworkSidebarListVisible(true);
    console.warn('[NetworkMap] No Parliament names found in API mapping');
    return 0;
  }

  list.innerHTML = '';

  keys.forEach((name) => {
    const li = document.createElement('li');
    li.textContent = name;
    li.dataset.parlimen = name;
    li.className = 'parlimen-item';
    li.setAttribute('role', 'button');
    li.setAttribute('tabindex', '0');

    const select = (event) => {
      event.preventDefault();
      event.stopPropagation();
      requestNetworkParliamentLoad(name, networkActiveMap || window.mapboxglMap);
    };

    li.addEventListener('click', select);
    li.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') select(event);
    });

    list.appendChild(li);
  });

  refreshNetworkSidebarCount();
  setNetworkSidebarListVisible(true);

  const sidebar = document.getElementById('sidebarParlimen');
  const handle = document.getElementById('sidebarHandleParlimen');
  if (sidebar) sidebar.style.width = '320px';
  if (handle) {
    handle.style.left = '320px';
    handle.textContent = '✕';
  }

  console.log('[NetworkMap] ✅ Parliament sidebar rendered from API mapping:', keys);
  return keys.length;
}

function updateNetworkSidebarSelection(parliamentName) {
  const selected = String(parliamentName || '').trim();
  const selectedUpper = selected.toUpperCase();

  document.querySelectorAll('#treeParlimen .parlimen-item').forEach((item) => {
    const itemName = String(item.dataset.parlimen || item.textContent || '').trim();
    const isSelected = itemName.toUpperCase() === selectedUpper;
    item.classList.toggle('active', isSelected);
    item.classList.toggle('selected', isSelected);
  });

  const displayEl = document.getElementById('currentParliamentDisplay');
  const countEl = document.getElementById('currentNodeCount');
  const clearBtn = document.getElementById('clearSelectionBtn');

  if (displayEl) displayEl.textContent = selected || 'None selected';
  if (countEl) countEl.textContent = selected ? `${getNetworkParliamentCount(selected)} devices` : '0 devices';
  if (clearBtn) clearBtn.style.display = selected ? 'block' : 'none';
}

function clearNetworkSelectionFromUi(map) {
  console.log('[NetworkMap] Clearing parliament selection');
  clearNetworkParliamentSelectionState();
  clearNetworkMapSources(map);
  updateNetworkSidebarSelection(null);

  if (map) {
    map.flyTo({ center: [101.6869, 3.1390], zoom: 11, duration: 800 });
  }
}

async function buildNetworkParliamentNodeMapping() {
  try {
    const [otbrRes, deviceRes] = await Promise.all([
      fetch(`${API_BASE}/api/otbr`, { cache: 'no-store' }),
      fetch(`${API_BASE}/api/devices`, { cache: 'no-store' }),
    ]);

    const otbrData = otbrRes.ok ? await otbrRes.json() : [];
    const devicesData = deviceRes.ok ? await deviceRes.json() : [];

    const otbrToParliament = {};

    const ensureParliament = (parliament) => {
      const key = normalizeParliamentName(parliament);
      if (!networkParlimenNodesMap[key]) networkParlimenNodesMap[key] = new Set();
      if (!networkParlimenOtbrMap[key]) networkParlimenOtbrMap[key] = new Set();
      if (!networkParlimenTotals[key]) networkParlimenTotals[key] = 0;
      return key;
    };

    networkParlimenNodesMap = {};
    networkParlimenOtbrMap = {};
    networkParlimenTotals = {};

    if (Array.isArray(otbrData)) {
      otbrData.forEach((otbr) => {
        const otbrId = String(otbr?.otbr_id || '').trim();
        if (!otbrId) return;

        const parliament = ensureParliament(otbr.parlimen || 'Unknown');
        otbrToParliament[otbrId] = parliament;
        networkParlimenOtbrMap[parliament].add(otbrId);

        if (otbr.otbr_type === 'NODE_OTBR') {
          const eui64 = normalizeNetworkId(otbr.eui64);
          if (eui64 && !networkParlimenNodesMap[parliament].has(eui64)) {
            networkParlimenNodesMap[parliament].add(eui64);
            networkParlimenTotals[parliament] += 1;
          }
        }
      });
    }

    if (Array.isArray(devicesData)) {
      devicesData.forEach((device) => {
        const eui64 = normalizeNetworkId(device?.eui64 || device?.node_id || device?.id);
        if (!eui64) return;

        const otbrId = String(device?.otbr_id || '').trim();
        const parliament = ensureParliament(device?.parlimen || otbrToParliament[otbrId] || 'Unknown');

        if (!networkParlimenNodesMap[parliament].has(eui64)) {
          networkParlimenNodesMap[parliament].add(eui64);
          networkParlimenTotals[parliament] += 1;
        }
      });
    }

    console.log('[NetworkMap] ✅ Parliament node mapping ready:', Object.fromEntries(
      Object.entries(networkParlimenNodesMap).map(([k, v]) => [k, v.size])
    ));
  } catch (err) {
    console.warn('[NetworkMap] Failed to build parliament node mapping:', err);
  }
}

function applyCurrentNetworkParliamentFilter(map) {
  if (!map || !currentNetworkParliament) return;

  const key = getMatchingNetworkParliamentKey(currentNetworkParliament);
  if (!key) return;

  const allowedNodes = networkParlimenNodesMap[key] || new Set();
  const allowedOtbrs = networkParlimenOtbrMap[key] || new Set();

  const nodeSource = map.getSource('nodes');
  if (nodeSource?._data?.features) {
    const filteredNodeFeatures = nodeSource._data.features.filter((feature) => {
      const props = feature.properties || {};
      const candidates = [props.id, props.eui64, props.node_id].map(normalizeNetworkId);
      return candidates.some((id) => allowedNodes.has(id));
    });

    nodesGeoJSON.features = filteredNodeFeatures;
    nodeSource.setData({ type: 'FeatureCollection', features: filteredNodeFeatures });
  }

  const otbrSource = map.getSource('otbrs');
  if (otbrSource?._data?.features) {
    const filteredOtbrFeatures = otbrSource._data.features.filter((feature) => {
      const props = feature.properties || {};
      const otbrId = String(props.otbr_id || '').trim();
      const parlimen = normalizeParliamentName(props.parlimen);
      return allowedOtbrs.has(otbrId) || parlimen.toUpperCase() === key.toUpperCase();
    });

    otbrGeoJSON.features = filteredOtbrFeatures;
    otbrSource.setData({ type: 'FeatureCollection', features: filteredOtbrFeatures });
  }

  console.log('[NetworkMap] Visible after filter:', {
    parliament: key,
    nodeTarget: allowedNodes.size,
    otbrTarget: allowedOtbrs.size,
    nodesVisible: map.getSource('nodes')?._data?.features?.length ?? 0,
    otbrVisible: map.getSource('otbrs')?._data?.features?.length ?? 0,
  });

  refreshLegendCounts();
  applyStatusLayerFilter();
}

async function loadNetworkNodesForParliament(parliamentName, map) {
  const key = getMatchingNetworkParliamentKey(parliamentName);

  if (!key) {
    console.warn('[NetworkMap] No parliament mapping found for:', parliamentName, Object.keys(networkParlimenNodesMap));
    return;
  }

  const nodeIds = Array.from(networkParlimenNodesMap[key] || []);
  const otbrIds = Array.from(networkParlimenOtbrMap[key] || []);

  if (!nodeIds.length && !otbrIds.length) {
    console.warn('[NetworkMap] No nodes/OTBRs found for:', key);
    clearNetworkMapSources(map);
    return;
  }

  currentNetworkParliament = key;
  window.currentParliamentName = key;
  window.currentParliamentNodes = new Set(nodeIds);
  window.currentParliamentOtbrIds = new Set(otbrIds);

  console.log('[NetworkMap] Loading parliament:', { parliament: key, nodes: nodeIds.length, otbrs: otbrIds.length });

  clearNetworkMapSources(map);

  try {
    await loadInitialNodes();
    hydrateLocalHeartbeatCache();
    await loadHeartbeatCache();
    await loadOtbr();

    applyCurrentNetworkParliamentFilter(map);
    installNetworkHeatmapLayers();
    applyStatusLayerFilter();
    refreshLegendCounts();
  } catch (err) {
    console.error('[NetworkMap] Failed to load selected parliament:', err);
  }
}

function requestNetworkParliamentLoad(parliamentName, map) {
  const key = String(parliamentName || '').trim().toUpperCase();
  if (!key) return;

  updateNetworkSidebarSelection(parliamentName);

  const now = Date.now();
  if (key === lastNetworkSelectionKey && (now - lastNetworkSelectionAt) < 300) return;

  lastNetworkSelectionKey = key;
  lastNetworkSelectionAt = now;

  setTimeout(() => loadNetworkNodesForParliament(parliamentName, map), 0);
}

function bindNetworkParliamentSelection(map) {
  networkActiveMap = map;

  // Always expose the latest Network View map instance. In SPA navigation,
  // old listeners survive, so every listener below must use this latest map
  // and must ignore events while Lantern View is active.
  window.__S5_NETWORK_LOAD_PARLIMEN__ = (parliamentName) => {
    if (!isActiveNetworkView()) return;
    requestNetworkParliamentLoad(parliamentName, networkActiveMap || map);
  };

  if (networkParliamentSelectionBound) return;
  networkParliamentSelectionBound = true;

  document.addEventListener('click', (event) => {
    if (!isActiveNetworkView()) return;

    const item = event.target?.closest?.('#treeParlimen .parlimen-item');
    if (!item) return;

    const parliamentName = (item.dataset?.parlimen || item.textContent || '').trim();
    if (!parliamentName) return;

    console.log('[NetworkMap] Parliament sidebar clicked:', parliamentName);
    requestNetworkParliamentLoad(parliamentName, networkActiveMap || map);
  }, true);

  window.addEventListener('s5:parlimen-selected', (event) => {
    if (!isActiveNetworkView()) return;

    const name = event?.detail?.name;
    if (!name) return;

    requestNetworkParliamentLoad(name, networkActiveMap || map);
  });
}



(function patchAriaForMapboxCloseButton() {
  const origSetAttribute = Element.prototype.setAttribute;

  Element.prototype.setAttribute = function(name, value) {
    if (name === 'aria-hidden') {
      // Block aria-hidden being applied directly to the Mapbox popup close button
      if (this.classList && this.classList.contains('mapboxgl-popup-close-button')) {
        // console.debug('[a11y-guard] Blocked aria-hidden on Mapbox close button');
        return;
      }

      // Or to any ancestor of it
      if (this.closest && this.closest('.mapboxgl-popup-close-button')) {
        // console.debug('[a11y-guard] Blocked aria-hidden on ancestor of Mapbox close button');
        return;
      }
    }

    return origSetAttribute.call(this, name, value);
  };
})();


// Fallback: minimal sendLampCommand for dashboard/map view
// If lamp-control.js is loaded later, it will override this.
if (!window.sendLampCommand) {
  window.sendLampCommand = async function (target, action, extra = {}) {
    try {
      const target_value = String(target || '').trim().toUpperCase();
      if (!target_value) {
        console.warn('[map.js] sendLampCommand stub: missing target');
        return;
      }

      // Default to node, unless explicitly told it's a group
      const extraType = extra.target_type || 'node';
      const mappedTargetType =
        (extraType === 'group' || extraType === 'group_id')
          ? 'group_id'
          : 'node_id';

      const body = {
        target_type: mappedTargetType,    // 'node_id' or 'group_id'
        target_value,                     // e.g. FEFE
        command: action,                  // 'turn_on' / 'turn_off' / 'dim' / 'reset' / 'find_me'
      };

      // Allow explicit OTBR override (not required for node_id; backend will resolve)
      if (extra.otbr_id) {
        body.otbr_id = String(extra.otbr_id).trim();
      }

      // Optional dim/brightness for dim or find_me
      if (
        (action === 'dim' || action === 'find_me') &&
        extra.brightness !== undefined
      ) {
        body.dim = Number(extra.brightness);
      }

      const res = await fetch(`${API_BASE}/api/lamp_control/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        console.error(
          '[map.js] sendLampCommand stub failed:',
          err.error || `HTTP ${res.status}`
        );
      } else {
        console.log('[map.js] sendLampCommand stub OK:', body);
      }
    } catch (e) {
      console.error('[map.js] sendLampCommand stub error:', e);
    }
  };
}

// Expose time formatters for popup module
window._formatTimeAgoForPopup = formatTimeAgo;
window._formatExactLocalForPopup = formatExactLocal;

// ---------- Legend / toolbar HTML ----------
function legendHTML() {
  return `
  <div id="legendBar" class="legendBar network-legend" aria-live="polite">
    <div class="line legend-summary">
      <strong>Online</strong>
      <span><span id="count-online">0</span> / <span id="count-total">0</span></span>
    </div>

    <div class="line legend-row legend-primary-row">
      ${legendCheckbox("Offline")}
      ${legendCheckbox("OTBR_ON", "otbr-online")}
      ${legendCheckbox("OTBR_OFF", "otbr-offline")}
    </div>

    <details class="legend-details">
      <summary>Details</summary>

      <div class="line legend-row">
        ${legendCheckbox("H1")} ${legendCheckbox("H2")} ${legendCheckbox("E1")} ${legendCheckbox("E2")}
      </div>

      <div class="line legend-row">
        ${legendCheckbox("E3")} ${legendCheckbox("E4")} ${legendCheckbox("NO1")} ${legendCheckbox("NO2")}
      </div>

      <div class="line legend-row">
        ${legendCheckbox("NO3")} ${legendCheckbox("H3")} ${legendCheckbox("H4")}
      </div>

      <div class="heatmap-legend-row">
        <div class="heatmap-chip">Network Heatmap excludes NO1/NO2/NO3</div>
        <div class="heatmap-chip"><span class="heatmap-swatch heatmap-h1"></span> H1 Poll</div>
        <div class="heatmap-chip"><span class="heatmap-swatch heatmap-h2"></span> H2 Push</div>
        <div class="heatmap-chip"><span class="heatmap-swatch heatmap-e1"></span> E1 Power Up</div>
        <div class="heatmap-chip"><span class="heatmap-swatch heatmap-e2"></span> E2 Power Cut</div>
        <div class="heatmap-chip"><span class="heatmap-swatch heatmap-e3"></span> E3 Fault</div>
        <div class="heatmap-chip"><span class="heatmap-swatch heatmap-e4"></span> E4 Override</div>
        <div class="heatmap-chip"><span class="heatmap-swatch heatmap-h3"></span> H3 Profile Override</div>
        <div class="heatmap-chip"><span class="heatmap-swatch heatmap-h4"></span> H4 Timetable Override</div>
      </div>
    </details>
  </div>`;
}
// Helper to avoid repeating HTML
function legendCheckbox(key, cssClass = key) {
  return `
    <label>
      <input type="checkbox" class="status-filter" value="${key}" checked>
      <span class="dot ${cssClass}"></span> ${key.replace(/_/g,' ')} 
      <span id="count-${key}">0</span>
    </label>
  `;
}

// ---------- Legend Checkbox Listener ----------
document.addEventListener('change', (e) => {
  const target = e.target;
  if (!(target instanceof HTMLInputElement)) return;
  if (!target.classList.contains('status-filter')) return;

  const key = target.value;

  if (target.checked) {
    currentFilters.add(key);
  } else {
    currentFilters.delete(key);
  }

  applyStatusLayerFilter();
});

// Keep an exported helper for other modules, but delegate to the central layer logic.
export function applyFilters() {
  applyStatusLayerFilter();
}

function showNestedConfirm(nodeId, action) {
  const modal = document.getElementById('nestedConfirmModal');
  const confirmText = document.getElementById('nestedConfirmText');
  const pwInput = document.getElementById('nestedConfirmPassword');

  const dimContainer = document.getElementById('nestedDimSliderContainer');
  const dimSlider = document.getElementById('nestedDimSlider');
  const dimValue = document.getElementById('nestedDimValue');
  const sendDimBtn = document.getElementById('nestedSendDimBtn');

  const yesBtn = document.getElementById('nestedConfirmYes');
  const cancelBtn = document.getElementById('nestedConfirmCancel');

  if (!modal || !confirmText || !pwInput || !yesBtn || !cancelBtn) {
    console.warn('[map] nestedConfirmModal elements missing; sending without confirm');
    window.sendLampCommand?.(nodeId, action, { target_type: 'node' });
    return;
  }

  const PASSWORD_REQUIRED = true;
  const correctPassword = '1234'; // same as lamp-control.js

  // Reset state
  pwInput.value = '';
  if (dimSlider && dimValue) {
    dimSlider.value = 50;
    dimValue.textContent = '50';
  }

  confirmText.textContent = `Confirm ${action.toUpperCase()} for "${nodeId}"?`;

  // DIM mode, hide Yes button, show slider
  if (action === 'dim') {
    yesBtn.style.display = 'none';
    if (dimContainer) dimContainer.style.display = 'block';
  } else {
    yesBtn.style.display = 'inline-block';
    if (dimContainer) dimContainer.style.display = 'none';
  }

  // Show modal (CSS should handle .modal.show  display:flex/block)
  modal.classList.add('show');

  const close = () => {
    modal.classList.remove('show');
  };

  // Clean previous handlers so they don't stack
  yesBtn.onclick = null;
  cancelBtn.onclick = null;
  if (sendDimBtn) sendDimBtn.onclick = null;
  if (dimSlider) dimSlider.oninput = null;

  // Cancel
  cancelBtn.onclick = () => close();

  // Non-dim commands: ON / OFF / RESET
  yesBtn.onclick = () => {
    if (PASSWORD_REQUIRED) {
      const pw = pwInput.value.trim();
      if (!pw) {
        alert('Password required!');
        return;
      }
      if (pw !== correctPassword) {
        alert('Incorrect password!');
        return;
      }
    }
    close();
    window.sendLampCommand?.(nodeId, action, {
      target_type: 'node',
    });
  };

  // Dim slider live update
  if (dimSlider && dimValue) {
    dimSlider.oninput = () => {
      dimValue.textContent = dimSlider.value;
    };
  }

  // Dim send button
  if (sendDimBtn && dimSlider && dimValue) {
    sendDimBtn.onclick = () => {
      if (PASSWORD_REQUIRED) {
        const pw = pwInput.value.trim();
        if (!pw) {
          alert('Password required!');
          return;
        }
        if (pw !== correctPassword) {
          alert('Incorrect password!');
          return;
        }
      }

      const brightness = Number(dimSlider.value);
      close();

      window.sendLampCommand?.(nodeId, 'dim', {
        brightness,
        target_type: 'node',
      });
    };
  }

  modal.onclick = (e) => {
    if (e.target === modal) close();
  };
}

window.controlNodeNested = function (nodeId) {
  const id = nodeId?.toUpperCase?.() || nodeId;

  const modal = document.getElementById('nestedLampControlModal');
  const container = document.getElementById('nestedLampControlContainer');

  if (!modal || !container) {
    console.warn('[map] nestedLampControlModal or container missing');
    return;
  }

  container.innerHTML = `
    <h4>Lamp Control: ${id}</h4>
    <div class="nested-lamp-actions">
      <button class="lamp-btn lamp-btn-on" data-action="turn_on">ON</button>
      <button class="lamp-btn lamp-btn-off" data-action="turn_off">OFF</button>
      <button class="lamp-btn lamp-btn-dim" data-action="dim">Dim</button>
      <button class="lamp-btn lamp-btn-auto" data-action="reset">Auto Mode</button>
      <button class="lamp-btn lamp-btn-find" data-action="find_me">Find Me</button>
    </div>
  `;

  modal.classList.add('show');

  container.querySelectorAll('.lamp-btn').forEach((btn) => {
    btn.onclick = () => {
      const action = btn.dataset.action;
      showNestedConfirm(id, action);
    };
  });

  modal.onclick = (e) => {
    if (e.target === modal) modal.classList.remove('show');
  };
};


// ---------- Main mount ----------
export async function mountMap(container) {
  setActiveNetworkView();
  setCurrentMapMode('network');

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
    networkActiveMap = null;
    currentNetworkParliament = null;
    lastNetworkSelectionKey = '';
    window.currentParliamentName = null;
    window.currentParliamentNodes = new Set([NETWORK_NO_SELECTION_ID]);
    window.currentParliamentOtbrIds = new Set([NETWORK_NO_SELECTION_ID]);

    stopGlobalHaloPulse();

    while (disposers.length) {
      try { disposers.pop()(); } catch (err) { console.warn('[NetworkMap] cleanup failed:', err); }
    }

    try { map?.remove?.(); } catch (err) { console.warn('[NetworkMap] map.remove failed:', err); }

    if (window.mapboxglMap === map) window.mapboxglMap = null;
    if (window.__S5_MAP__ === map) setMap(null);
    if (window.__S5_ACTIVE_VIEW__ === 'network') window.__S5_ACTIVE_VIEW__ = null;

    clearNetworkParliamentSelectionState();
  };

  container.innerHTML = `
    <section class="card dashboard-map-shell" id="mapWrap">
      <div id="map" class="dashboard-map-canvas"></div>
      ${toolbarHTML()}
      ${legendHTML()}
    </section>

    <div id="sidebarParlimen" class="network-sidebar-parlimen dashboard-map-sidebar">
      <div id="sidebarContentParlimen" class="network-sidebar-content">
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
            <i data-lucide="chevron-up" class="toggle-icon"></i>
          </div>
          <ul id="treeParlimen" class="parlimen-list"></ul>
        </div>

        <div class="current-selection-card" id="sidebarFooter">
          <div class="selection-label">CURRENT SELECTION</div>
          <div id="currentParliamentDisplay" class="selection-name">None selected</div>
          <div id="currentNodeCount" class="selection-count">0 devices</div>
          <button id="clearSelectionBtn" type="button" class="clear-selection-btn">
            Clear Selection
          </button>
        </div>
      </div>
    </div>

    <button id="sidebarHandleParlimen" class="sidebar-handle-parlimen is-open"
            type="button" aria-label="Toggle Parliament sidebar">
      <i data-lucide="x"></i>
    </button>

    <div id="nestedLampControlModal" class="modal" aria-modal="true" role="dialog">
      <div class="modal-content nested-lamp-modal-content">
        <button id="closeNestedLampControl" class="close-btn" type="button" aria-label="Close">
          <i data-lucide="x"></i>
        </button>
        <div id="nestedLampControlContainer"></div>
      </div>
    </div>

    <div id="nestedConfirmModal" class="modal">
      <div class="modal-content nested-confirm-content">
        <p id="nestedConfirmText"></p>

        <div class="nested-confirm-field">
          <label>Password:</label>
          <input type="password" id="nestedConfirmPassword" placeholder="Password">
        </div>

        <div id="nestedDimSliderContainer" class="nested-dim-slider">
          <label>Brightness: <span id="nestedDimValue">50</span>%</label>
          <input type="range" id="nestedDimSlider" min="10" max="100" value="50" step="10">
          <button id="nestedSendDimBtn" type="button" class="lamp-btn lamp-btn-dim">Send Dim</button>
        </div>

        <div class="nested-confirm-actions">
          <button id="nestedConfirmYes" type="button" class="lamp-btn lamp-btn-primary">Yes</button>
          <button id="nestedConfirmCancel" type="button" class="lamp-btn lamp-btn-secondary">Cancel</button>
        </div>
      </div>
    </div>

    <div id="createGroupPanel" class="group-float" aria-modal="true" role="dialog">
      <div class="group-card">
        <div class="group-header">
          <span class="group-title">Create Group</span>
          <button id="closeCreateGroupPanel" class="group-close" type="button" aria-label="Close">
            <i data-lucide="x"></i>
          </button>
        </div>

        <label for="groupNameInput" class="group-label">Group name</label>
        <input id="groupNameInput" type="text" class="group-input" placeholder="e.g. ZONE_A" />

        <p id="selectingHint" class="group-hint">
          Double-click nodes on the map to toggle selection.
        </p>

        <div class="group-btn-row">
          <button id="btnSelectNodes" class="group-btn group-btn-ghost" type="button">
            Select Nodes from Map
          </button>
          <button id="btnSaveGroup" class="group-btn group-btn-primary" type="button">
            Save Group
          </button>
          <button id="btnCancelGroup" class="group-btn group-btn-danger" type="button">
            Cancel
          </button>
        </div>

        <div class="group-selected-wrap">
          <div class="group-selected-header">Selected nodes</div>
          <ul id="selectedNodesList" class="group-selected-list"></ul>
        </div>
      </div>
    </div>
  `;

  const setHandleOpen = (open) => {
    const handle = container.querySelector('#sidebarHandleParlimen');
    if (!handle) return;
    handle.classList.toggle('is-open', open);
    handle.innerHTML = open ? '<i data-lucide="x"></i>' : '<i data-lucide="menu"></i>';
    window.lucide?.createIcons?.({ width: 18, height: 18 });
  };

  const parentItem = container.querySelector('#sidebarParlimen .parent-item');
  const treeHeader = parentItem?.querySelector('.tree-header');
  const parlimenList = container.querySelector('#treeParlimen');

  setNetworkSidebarListVisible(true);

  on(treeHeader, 'click', (event) => {
    event.stopPropagation();
    if (!parlimenList) return;
    const isVisible = parlimenList.style.display === 'block';
    setNetworkSidebarListVisible(!isVisible);
  });

  const handle = container.querySelector('#sidebarHandleParlimen');
  const sidebar = container.querySelector('#sidebarParlimen');
  let sidebarOpen = true;

  if (sidebar) sidebar.style.width = '320px';
  if (handle) handle.style.left = '320px';
  setHandleOpen(true);

  on(window, 's5:parlimen-list-ready', (event) => {
    if (!isActiveNetworkView() || destroyed) return;

    const countEl = container.querySelector('#parliamentCount');
    if (countEl) {
      countEl.textContent = String(
        event?.detail?.count ?? container.querySelectorAll('#treeParlimen .parlimen-item').length
      );
    }

    if (sidebar) sidebar.style.width = '320px';
    if (handle) handle.style.left = '320px';
    setHandleOpen(true);
    setNetworkSidebarListVisible(true);

    const count = Number(
      event?.detail?.count ?? container.querySelectorAll('#treeParlimen .parlimen-item[data-parlimen]').length
    );
    if (!Number.isFinite(count) || count <= 0) {
      setTimeout(() => {
        if (!destroyed) renderNetworkParliamentListFromMapping('geojson-empty');
      }, 0);
    }

    setTimeout(() => map?.resize?.(), 100);
  });

  on(handle, 'click', () => {
    if (!sidebar || !handle) return;
    sidebarOpen = !sidebarOpen;
    sidebar.style.width = sidebarOpen ? '320px' : '0';
    handle.style.left = sidebarOpen ? '320px' : '0';
    setHandleOpen(sidebarOpen);

    if (sidebarOpen) {
      setNetworkSidebarListVisible(true);
      setTimeout(() => { if (!destroyed) refreshNetworkSidebarCount(); }, 100);
    }

    setTimeout(() => map?.resize?.(), 310);
  });

  on(container.querySelector('#clearSelectionBtn'), 'click', () => {
    clearNetworkSelectionFromUi(map);
  });

  on(container.querySelector('#searchParlimen'), 'input', (event) => {
    const query = String(event.target.value || '').toLowerCase();
    container.querySelectorAll('#treeParlimen .parlimen-item').forEach((li) => {
      li.style.display = li.textContent.toLowerCase().includes(query) ? 'flex' : 'none';
    });
  });

  const nestedLampModal = container.querySelector('#nestedLampControlModal');
  on(container.querySelector('#closeNestedLampControl'), 'click', () => {
    nestedLampModal?.classList.remove('show');
  });

  window.lucide?.createIcons?.({ width: 18, height: 18 });

  await new Promise((resolve) => requestAnimationFrame(resolve));
  if (destroyed) return cleanup;

  const initialCamera = getCurrentMapCameraPreset();

  map = new mapboxgl.Map({
    container: container.querySelector('#map'),
    style: getCurrentMapStyleUrl(),
    center: [101.6869, 3.1390],
    zoom: 11,
    pitch: initialCamera.pitch,
    bearing: initialCamera.bearing
  });

  networkActiveMap = map;
  window.mapboxglMap = map;
  setMap(map);

  onMap(map, 'load', async () => {
    if (destroyed || !isActiveNetworkView()) return;
    clearNetworkParliamentSelectionState();

    hidePOIs();
    installDataSourcesAndLayers();
    clearNetworkMapSources(map);
    installNetworkHeatmapLayers();

    await loadParlimenGeoJSONAndSidebar();

    setTimeout(() => {
      if (destroyed) return;
      refreshNetworkSidebarCount();
      setNetworkSidebarListVisible(true);
    }, 250);

    await buildNetworkParliamentNodeMapping();

    const geojsonParlimenCount = container.querySelectorAll(
      '#treeParlimen .parlimen-item[data-parlimen]'
    ).length;

    if (geojsonParlimenCount <= 0) {
      renderNetworkParliamentListFromMapping('api-fallback');
    } else {
      refreshNetworkSidebarCount();
      setNetworkSidebarListVisible(true);
      console.log('[NetworkMap] ✅ Parliament sidebar kept from GeoJSON:', geojsonParlimenCount);
    }

    bindNetworkParliamentSelection(map);
    updateNetworkSidebarSelection(null);

    startLastSeenTicker();
    startGlobalHaloPulse();

    const groupCleanup = initGroupModule(map, container);
    if (typeof groupCleanup === 'function') disposers.push(groupCleanup);

    refreshLegendCounts();
    console.log('[NetworkMap] ✅ Map ready — choose a Parliament to load nodes');
  });

  onMap(map, 'style.load', () => {
    if (destroyed || !isActiveNetworkView()) return;
    hidePOIs();
    installDataSourcesAndLayers();
    addParlimenLayersIfNeededSafe();
    installNetworkHeatmapLayers();
    applyCurrentNetworkParliamentFilter(map);
    setTimeout(() => { if (!destroyed) refreshNetworkSidebarCount(); }, 100);
  });

  on(window, 'resize', () => map?.resize?.());

  const toolbarCleanup = bindToolbar(map, container);
  if (typeof toolbarCleanup === 'function') disposers.push(toolbarCleanup);

  map.resize();
  return cleanup;
}
