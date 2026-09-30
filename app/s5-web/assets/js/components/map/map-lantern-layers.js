// File: s5-web/assets/js/components/map-lantern-layers.js

import {
  getMap,
  nodesGeoJSON,
  otbrGeoJSON,
  findmeGeoJSON,
  formatTimeAgo,
  formatExactLocal,
  refreshLegendCounts,
  normalizeId
} from './map-core.js';

import { buildLanternPopupHTML } from '../../utils/popup-lantern.js';
import { bindSetLanternIdButton} from '../../utils/modal-set-lantern.js';
import { normalizeNodeKey } from '../../utils/utils.js';
import { getApiBase } from '../../config.js';
import {
  fetchResolvedActiveProfile,
  getHeartbeatActiveProfile,
  normalizePopupEui64,
  renderProfileUnavailable,
  renderTimeProfilePopupSection,
} from '../../utils/time-profile-popup.js';
import {
  enrichNodeFeaturesWithInventory,
  hydrateInventoryBindings,
  installPoleArmOverlayLayers,
  refreshPoleVizSource,
  setPoleArmOverlayFilter,
} from './map-pole-viz.js';

let currentPopupLantern = null;
let nodeToGroupsMap = {};
let currentLanternPopupIdentity = null;
const API_BASE = getApiBase();

function popupProfileLabel(backendProfileId) {
  const n = Number(backendProfileId);
  return Number.isInteger(n) ? `P${n}` : '-';
}

function popupStageTime(stage) {
  if (!stage) return '-';
  if (stage.time) return String(stage.time);
  const h = Number(stage.h);
  const m = Number(stage.m);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return '-';
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function cleanPopupIdentityValue(value) {
  const text = String(value || '').trim();
  return text && text !== '-' ? text : '';
}

export function getCurrentLanternPopup() { return currentPopupLantern; }
export function setCurrentLanternPopup(p) { currentPopupLantern = p; }

async function hydrateOpenLanternProfile(identity = {}) {
  const eui64 = normalizePopupEui64(identity.eui64);
  if (!eui64 && !identity.lanternId && !identity.nodeId) return;
  const activeProfile = Number.isInteger(identity.activeProfile) ? identity.activeProfile : null;
  const root = document.getElementById('lantern-modal-root');
  const tableTarget = root?.querySelector('[data-popup-profile-table]');
  const metaTarget = root?.querySelector('[data-popup-profile-meta]');
  const title = root?.querySelector('[data-popup-profile-index]');

  currentLanternPopupIdentity = {
    eui64,
    lanternId: cleanPopupIdentityValue(identity.lanternId),
    nodeId: cleanPopupIdentityValue(identity.nodeId),
    groupId: cleanPopupIdentityValue(identity.groupId),
    activeProfile,
    heartbeatAutoProfile: identity.heartbeatAutoProfile ?? null,
  };

  if (title) title.textContent = popupProfileLabel(activeProfile);

  if (activeProfile === null) {
    if (metaTarget) metaTarget.innerHTML = '';
    if (tableTarget) {
      tableTarget.innerHTML = renderProfileUnavailable('Active profile unavailable from latest heartbeat.');
    }
    return;
  }

  if (metaTarget) metaTarget.innerHTML = '';
  if (tableTarget) tableTarget.innerHTML = renderProfileUnavailable('Loading active profile...');

  try {
    console.debug(`LANTERN_PROFILE|event=resolve_start|eui64=${eui64 || '-'}|active_profile=${activeProfile}`);
    console.debug(
      `TIME_PROFILE_POPUP_LOOKUP|eui64=${eui64 || '-'}|group_id=${currentLanternPopupIdentity.groupId || '-'}|heartbeat_auto_profile=${currentLanternPopupIdentity.heartbeatAutoProfile ?? '-'}|backend_p_id=${activeProfile}`
    );
    const summary = await fetchResolvedActiveProfile(API_BASE, {
      eui64,
      lanternId: currentLanternPopupIdentity.lanternId,
      nodeId: currentLanternPopupIdentity.nodeId,
      groupId: currentLanternPopupIdentity.groupId,
      active_profile: activeProfile,
      preferredScope: currentLanternPopupIdentity.groupId ? 'group_id' : 'eui64',
    });

    if (
      currentLanternPopupIdentity?.eui64 !== eui64 ||
      currentLanternPopupIdentity?.activeProfile !== activeProfile
    ) {
      return;
    }

    if (summary.profile_source === 'none') {
      console.debug(`LANTERN_PROFILE|event=resolve_missing|eui64=${eui64 || '-'}|active_profile=${activeProfile}`);
    } else {
      console.debug(`LANTERN_PROFILE|event=resolve_ok|eui64=${eui64 || '-'}|active_profile=${activeProfile}|source=${summary.profile_source || '-'}`);
    }

    const selectedScopeType = summary.selected_scope_type || summary.profile_source || 'none';
    const selectedScopeId = summary.selected_scope_id || summary.profile_source_id || '-';
    const fallbackUsed = summary.fallback_used === true || summary.profile_source === 'global';
    console.debug(
      `TIME_PROFILE_POPUP_SCOPE|selected_scope_type=${selectedScopeType}|selected_scope_id=${selectedScopeId || '-'}|fallback_used=${fallbackUsed}`
    );
    console.debug(
      `TIME_PROFILE_POPUP_RESULT|matched_p_id=${summary.matched_p_id ?? '-'}|t_on=${popupStageTime(summary.profile?.t_on)}|t_off=${popupStageTime(summary.profile?.t_off)}`
    );

    const currentRoot = document.getElementById('lantern-modal-root');
    const currentTableTarget = currentRoot?.querySelector('[data-popup-profile-table]');
    if (currentTableTarget) {
      currentTableTarget.innerHTML = renderTimeProfilePopupSection(summary);
    }
    const currentMetaTarget = currentRoot?.querySelector('[data-popup-profile-meta]');
    if (currentMetaTarget) currentMetaTarget.innerHTML = '';
  } catch (err) {
    console.debug(`LANTERN_PROFILE|event=resolve_error|eui64=${eui64 || '-'}|error=${err.message}`);
    console.warn('[Lantern Popup] profile hydration failed:', err.message);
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
  if (currentLanternPopupIdentity && profileUpdateMatches(currentLanternPopupIdentity, event.detail || {})) {
    hydrateOpenLanternProfile(currentLanternPopupIdentity);
  }
});

// In map-lantern-layers.js

function openLanternCenterPopup(html) {
  let root = document.getElementById('lantern-modal-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'lantern-modal-root';
    document.body.appendChild(root);
  }

  root.innerHTML = `
    <div class="lantern-modal-backdrop">
      <div class="lantern-modal">
        <button class="lantern-modal-close" aria-label="Close">&times;</button>
        <div class="lantern-popup-wrapper">
          ${html}
        </div>
      </div>
    </div>
  `;

  const backdrop = root.querySelector('.lantern-modal-backdrop');
  const closeBtn = root.querySelector('.lantern-modal-close');

  const close = () => {
    // Remove the entire root so nothing invisible blocks the map
    currentLanternPopupIdentity = null;
    currentPopupLantern = null;
    root.remove();
  };

  // X button
  closeBtn.addEventListener('click', close);

  // Click outside the card
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) {
      close();
    }
  });
}

function lanternFeatureIds(featureOrProps = {}) {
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

function currentPopupIdentityIds() {
  if (!currentLanternPopupIdentity) return [];
  return [
    currentLanternPopupIdentity.eui64,
    currentLanternPopupIdentity.nodeId,
    currentLanternPopupIdentity.lanternId,
  ].map((id) => normalizeId(id)).filter(Boolean);
}

function heartbeatMatchesOpenLanternPopup(detail = {}) {
  const popupIds = currentPopupIdentityIds();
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

function featureMatchesPopupIdentity(feature, identity = currentLanternPopupIdentity) {
  if (!feature || !identity) return false;
  const featureIds = lanternFeatureIds(feature);
  const identityIds = currentPopupIdentityIds();
  return identityIds.some((id) => featureIds.includes(id));
}

function findOpenLanternFeature() {
  if (!currentLanternPopupIdentity) return null;
  return (nodesGeoJSON.features || []).find((feature) => featureMatchesPopupIdentity(feature)) || null;
}

function buildLanternPopupStateFromFeature(feature) {
  const props = feature?.properties ? JSON.parse(JSON.stringify(feature.properties)) : {};
  props.pf = props.pf != null ? Number(props.pf) : null;
  props.ts = props.ts != null ? Number(props.ts) : null;

  const coords = Array.isArray(feature?.geometry?.coordinates)
    ? feature.geometry.coordinates
    : [];

  const featureLon =
    props.lon ??
    props.longitude ??
    coords[0] ??
    '';

  const featureLat =
    props.lat ??
    props.latitude ??
    coords[1] ??
    '';

  const exactLocal = props.ts ? formatExactLocal(props.ts) : '-';
  const timeAgoText = props.ts ? formatTimeAgo(props.ts) : '-';

  const rawEui = (props.eui64 || props.id || '').toString();
  const normEui = rawEui.replace(/^0x/i, '').toUpperCase();
  const eui64 = normEui || '-';

  let rawNode = props.node_id ? props.node_id.toString() : '';
  let normNode = rawNode.replace(/^0x/i, '').toUpperCase();
  if (normNode === normEui) {
    rawNode = '';
    normNode = '';
  }

  const isNodeOtbr = props.is_node_otbr === true || props.is_node_otbr === 'true' || props.node_class === 'NODE_OTBR';
  const nodeClassLabel = props.node_class_label || (isNodeOtbr ? 'Node-OTBR' : 'Node-FTD');
  const nodeIdDisplay = normNode || (isNodeOtbr ? eui64 : '-');

  const lanternId =
    (props.lantern_id && props.lantern_id.toString()) ||
    (normNode ? rawNode : '') ||
    (isNodeOtbr ? eui64 : '-') ||
    '-';

  const otbrId = props.otbr_id || props.otbr || '-';
  const lookupKey = normalizeNodeKey(eui64);
  const groupsForNode = nodeToGroupsMap[lookupKey] || [];
  const groupId = groupsForNode.length
    ? groupsForNode.join(', ')
    : (props.group_id || props.group || '-');
  const profileGroupId = groupsForNode[0] || cleanPopupIdentityValue(props.group_id) || cleanPopupIdentityValue(props.group);

  const statusCode =
    props.derived_status ||
    props.status ||
    props.hb_code ||
    props.ack_code ||
    'H1';

  let lanternHealth = props.lantern_status || '';
  if (!lanternHealth) {
    lanternHealth = props.isFaultyLantern ? 'FAULTY' : 'HEALTHY';
  }

  const heartbeatProfile = getHeartbeatActiveProfile({
    ...props,
    active_profile: props.heartbeat_active_profile,
  });

  return {
    html: buildLanternPopupHTML({
      lanternId,
      eui64,
      nodeIdDisplay,
      nodeClass: props.node_class || (isNodeOtbr ? 'NODE_OTBR' : 'NODE_FTD'),
      nodeClassLabel,
      parlimen: props.parlimen || props.parliament || '-',
      poleId: props.pole_id || '-',
      armSlot: props.arm_slot || props.armSlot || '-',
      groupId,
      otbrId,
      lat: featureLat,
      lon: featureLon,
      lanternHealth,
      statusCode,
      lastSeenHuman: timeAgoText,
      lastSeenExact: exactLocal,
      gps_timefix: props.gps_timefix ?? null,
      voltage: props.vrms ?? '-',
      current: props.irms ?? '-',
      dimming: props.brightness ?? '-',
      power: props.pwr ?? '-',
      pf: props.pf ?? '-',
      lampState: props.lamp_state ?? '-',
      expectedLampOn: props.expected_lamp_on ?? null,
      mainsAvailable: props.mains_available ?? null,
      daylightBurner: props.is_daylight_burner ?? false,
      faultReason: props.lantern_fault_reason ?? null,
      reportedTime: props.reported_time || props.time_stamp || '-',
      profileIndex: popupProfileLabel(heartbeatProfile.activeProfile),
      t_on: props.t_on || '-',
      t1: props.t1 || '-',
      t2: props.t2 || '-',
      t3: props.t3 || '-',
      t4: props.t4 || '-',
      t5: props.t5 || '-',
      t_off: props.t_off || '-',
      d_on: props.d_on ?? '-',
      d1: props.d1 ?? '-',
      d2: props.d2 ?? '-',
      d3: props.d3 ?? '-',
      d4: props.d4 ?? '-',
      d5: props.d5 ?? '-',
      d_off: props.d_off ?? '-'
    }),
    profileIdentity: {
      eui64,
      lanternId,
      nodeId: nodeIdDisplay,
      groupId: profileGroupId,
      activeProfile: heartbeatProfile.activeProfile,
      heartbeatAutoProfile: props.auto_profile ?? null,
    },
  };
}

function renderLanternPopupFromFeature(feature, { replaceExisting = false } = {}) {
  const popupState = buildLanternPopupStateFromFeature(feature);
  const root = document.getElementById('lantern-modal-root');
  const wrapper = root?.querySelector('.lantern-popup-wrapper');

  if (replaceExisting && wrapper) {
    wrapper.innerHTML = popupState.html;
  } else {
    if (currentPopupLantern) {
      try { currentPopupLantern.remove(); } catch {}
      currentPopupLantern = null;
    }
    openLanternCenterPopup(popupState.html);
  }

  bindSetLanternIdButton();
  hydrateOpenLanternProfile(popupState.profileIdentity);
}

function refreshOpenLanternPopupFromHeartbeat(detail = {}) {
  if (!currentLanternPopupIdentity || !heartbeatMatchesOpenLanternPopup(detail)) return;

  const feature = findOpenLanternFeature();
  if (!feature) return;
  renderLanternPopupFromFeature(feature, { replaceExisting: true });
}

window.addEventListener('s5:lantern-heartbeat-updated', (event) => {
  applyLanternStatusFilter(window.__S5_LANTERN_FILTERS__ || new Set(['LAMP_ON', 'LAMP_OFF', 'LAMP_FAULT', 'LAMP_OFFLINE']));
  refreshOpenLanternPopupFromHeartbeat(event.detail || {});
});

// ---------- Lantern layers ----------
export function installLanternSourcesAndLayers() {
  const map = getMap();
  if (!map) return;

  enrichNodeFeaturesWithInventory();

  // Nodes
  if (map.getSource('nodes')) {
    map.getSource('nodes').setData(nodesGeoJSON);
  } else {
    //map.addSource('nodes', { type: 'geojson', data: nodesGeoJSON });
    map.addSource('nodes', { type: 'geojson', data: nodesGeoJSON, promoteId: 'id' });

  }
/*
  // --- OUTER RING: ONLINE vs OFFLINE (green outer layer) ---
  if (!map.getLayer('lantern-circle')) {
    map.addLayer({
      id: 'lantern-circle',
      type: 'circle',
      source: 'nodes',
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 5.5,
          14, 6,
          18, 6.5
        ],
        // online/offline only
        'circle-color': [
          'case',
          ['==', ['get', 'is_online'], true], '#22c55e', // ✅ online = green
          '#6b7280'                                      // offline = grey
        ],
        
      }
    });
  }
*/

if (!map.getLayer('lantern-circle')) {
  map.addLayer({
    id: 'lantern-circle',
    type: 'circle',
    source: 'nodes',
    paint: {
      'circle-radius': [
        'interpolate', ['linear'], ['zoom'],
        10, 5.5,
        14, 6,
        18, 6.5
      ],

      // existing color
      'circle-color': [
        'case',
        ['==', ['get', 'is_online'], true], '#22c55e',
        '#6b7280'
      ],

      // ✅ ADD THESE TWO
      'circle-stroke-width': [
        'case',
        ['boolean', ['feature-state', 'selected'], false], 4,   // clicked node
        ['boolean', ['feature-state', 'blink'], false], 5,      // blinking node
        ['boolean', ['feature-state', 'highlight'], false], 3,  // group
        ['boolean', ['get', 'is_daylight_burner'], false], 3,
        0
      ],
      'circle-stroke-color': [
        'case',
        ['boolean', ['feature-state', 'selected'], false], '#f59e0b',   // clicked node
        ['boolean', ['feature-state', 'blink'], false], '#facc15',      // blinking
        ['boolean', ['feature-state', 'highlight'], false], '#2563eb',  // group
        ['boolean', ['get', 'is_daylight_burner'], false], '#f97316',
        'transparent'
      ]

    }
  });
}

  // --- INNER DOT: LANTERN STATE (ON/OFF/FAULTY) ---
  if (!map.getLayer('lantern-inner')) {
    map.addLayer({
      id: 'lantern-inner',
      type: 'circle',
      source: 'nodes',
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 3.5,
          14, 4,
          18, 4.5
        ],
        'circle-color': [
          'case',
          // FAULTY
          ['boolean', ['get', 'isFaultyLantern'], false], '#b91c1c', // deeper red
          // explicit fault from E3 or backend/derived fault flag
          ['==', ['get', 'lamp_state'], 'fault'], '#b91c1c',
          // ON
          ['==', ['get', 'lamp_state'], 'on'], '#facc15',            // yellow-orange
          // OFF
          ['==', ['get', 'lamp_state'], 'off'], '#111827',           // black-ish
          // fallback
          '#9ca3af'
        ],
        
      }
    });
  }

  // OTBR
  if (map.getSource('otbrs')) {
    map.getSource('otbrs').setData(otbrGeoJSON);
  } else {
    map.addSource('otbrs', { type: 'geojson', data: otbrGeoJSON });
  }

  if (!map.getLayer('lantern-otbr-circle')) {
    map.addLayer({
      id: 'lantern-otbr-circle',
      type: 'circle',
      source: 'otbrs',
      // In lantern view, Node-OTBR is rendered through the normal nodes layer.
      // This OTBR layer is kept for R5/Raspberry Pi gateway markers only.
      filter: ['!=', ['get', 'otbr_type'], 'NODE_OTBR'],
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 4.5,
          14, 4.5,
          18, 4.5
        ],
        'circle-color': [
          'case',
          ['get', 'alive'], '#10b981',
          '#6b7280'
        ],
        'circle-stroke-color': [
          'case',
          ['get', 'alive'], '#065f46',
          '#374151'
        ],
        'circle-stroke-width': 1.5
      }
    });
  }

  // FindMe overlay can be shared
  if (map.getSource('findme')) {
    map.getSource('findme').setData(findmeGeoJSON);
  } else {
    map.addSource('findme', { type: 'geojson', data: findmeGeoJSON });
  }

  if (!map.getLayer('lantern-findme-circle')) {
    map.addLayer({
      id: 'lantern-findme-circle',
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

  // Ensure lantern layers stay on top
  const layers = map.getStyle().layers || [];
  if (layers.length) {
    const topId = layers[layers.length - 1].id;
    installPoleArmOverlayLayers({
      iconBeforeLayerId: map.getLayer('lantern-circle') ? 'lantern-circle' : null,
      labelBeforeLayerId: map.getLayer('lantern-findme-circle') ? 'lantern-findme-circle' : null,
    });
    ['lantern-halo', 'lantern-circle', 'lantern-inner', 'lantern-findme-circle', 'lantern-otbr-circle']
      .forEach(id => {
        if (map.getLayer(id)) map.moveLayer(id, topId);
      });
    if (map.getLayer('pole-arm-slot-label')) map.moveLayer('pole-arm-slot-label', topId);
  }

  hydrateInventoryBindings().then(() => {
    enrichNodeFeaturesWithInventory();
    map.getSource('nodes')?.setData(nodesGeoJSON);
    refreshPoleVizSource();
    applyLanternStatusFilter(window.__S5_LANTERN_FILTERS__ || new Set(['LAMP_ON', 'LAMP_OFF', 'LAMP_FAULT', 'LAMP_OFFLINE', 'OTBR_ON', 'OTBR_OFF']));
  });

  refreshLegendCounts();
}


// ---------- Filters ----------
export function applyLanternStatusFilter(allowedSet) {
  const map = getMap();
  if (!map) return;
  const allowed = Array.from(allowedSet);

  // allowed values: 'LAMP_ON', 'LAMP_OFF', 'LAMP_FAULT', 'LAMP_OFFLINE', 'OTBR_ON', 'OTBR_OFF'

  const nodeFilter = [
    'any',
    ['all',
      ['in', 'LAMP_ON', ['literal', allowed]],
      ['==', ['get', 'is_online'], true],
      ['==', ['get', 'lamp_state'], 'on']
    ],
    ['all',
      ['in', 'LAMP_OFF', ['literal', allowed]],
      ['==', ['get', 'is_online'], true],
      ['==', ['get', 'lamp_state'], 'off']
    ],
    ['all',
      ['in', 'LAMP_FAULT', ['literal', allowed]],
      ['==', ['get', 'is_online'], true],
      ['any',
        ['boolean', ['get', 'isFaultyLantern'], false],
        ['==', ['get', 'lamp_state'], 'fault']
      ]
    ],
    ['all',
      ['in', 'LAMP_OFFLINE', ['literal', allowed]],
      ['any',
        ['==', ['get', 'is_online'], false],
        ['==', ['get', 'lamp_state'], 'unknown']
      ]
    ]
  ];

  ['lantern-halo', 'lantern-circle', 'lantern-inner'].forEach(id => {
    if (map.getLayer(id)) {
      map.setFilter(id, nodeFilter);
    }
  });

  setPoleArmOverlayFilter([
    'all',
    ['has', 'pole_id'],
    ['has', 'arm_slot'],
    nodeFilter
  ]);

  // OTBR filter
  const otbrFilter = [
    'all',
    ['!=', ['get', 'otbr_type'], 'NODE_OTBR'],
    ['any',
      ['all',
        ['in', 'OTBR_ON', ['literal', allowed]],
        ['==', ['get', 'alive'], true]
      ],
      ['all',
        ['in', 'OTBR_OFF', ['literal', allowed]],
        ['==', ['get', 'alive'], false]
      ]
    ]
  ];

  if (map.getLayer('lantern-otbr-circle')) {
    map.setFilter('lantern-otbr-circle', otbrFilter);
  }
}

export function bindLanternNodeClickPopup() {
  const map = getMap();
  if (!map || !map.getLayer('lantern-circle')) return;

  function onClick(e) {
    e.originalEvent.stopPropagation();
    const f = e.features && e.features[0];
    if (!f) return;

    renderLanternPopupFromFeature(f);
  }

  function onDoubleClick(e) {
    e.preventDefault();
    e.originalEvent.stopPropagation();

    const f = e.features && e.features[0];
    if (!f) return;

    const props = f.properties || {};
    const nodeId =
      props.id ||
      props.node_id ||
      props.eui64;

    if (!nodeId) return;

    if (typeof window.onLanternNodeDoubleClick === 'function') {
      window.onLanternNodeDoubleClick(nodeId, props, e);
    }
  }

  map.off('click', 'lantern-circle', onClick);
  map.on('click', 'lantern-circle', onClick);

  map.off('dblclick', 'lantern-circle', onDoubleClick);
  map.on('dblclick', 'lantern-circle', onDoubleClick);

  map.on('mouseenter', 'lantern-circle', () => (map.getCanvas().style.cursor = 'pointer'));
  map.on('mouseleave', 'lantern-circle', () => (map.getCanvas().style.cursor = ''));
}
