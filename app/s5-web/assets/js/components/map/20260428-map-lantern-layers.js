// File: s5-web/assets/js/components/map-lantern-layers.js

import {
  getMap,
  nodesGeoJSON,
  otbrGeoJSON,
  findmeGeoJSON,
  formatTimeAgo,
  formatExactLocal, 
  refreshLegendCounts
} from './20260428-map-core.js';

import { buildLanternPopupHTML } from '../../utils/popup-lantern.js';
import { bindSetLanternIdButton} from '../../utils/modal-set-lantern.js';
import { normalizeNodeKey } from '../../utils/utils.js';

let currentPopupLantern = null;
let nodeToGroupsMap = {};


export function getCurrentLanternPopup() { return currentPopupLantern; }
export function setCurrentLanternPopup(p) { currentPopupLantern = p; }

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

// ---------- Lantern layers ----------
export function installLanternSourcesAndLayers() {
  const map = getMap();
  if (!map) return;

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
        0
      ],
      'circle-stroke-color': [
        'case',
        ['boolean', ['feature-state', 'selected'], false], '#f59e0b',   // clicked node
        ['boolean', ['feature-state', 'blink'], false], '#facc15',      // blinking
        ['boolean', ['feature-state', 'highlight'], false], '#2563eb',  // group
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
    ['lantern-halo', 'lantern-circle', 'lantern-inner', 'lantern-findme-circle', 'lantern-otbr-circle']
      .forEach(id => {
        if (map.getLayer(id)) map.moveLayer(id, topId);
      });
  }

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
      ['any',
        ['==', ['get', 'lamp_state'], 'on'],
        ['all',
          ['boolean', ['get', 'isFaultyLantern'], false],
          ['>', ['coalesce', ['get', 'brightness'], 0], 0]
        ]
      ]
    ],
    ['all',
      ['in', 'LAMP_OFF', ['literal', allowed]],
      ['==', ['get', 'is_online'], true],
      ['==', ['get', 'lamp_state'], 'off']
    ],
    ['all',
      ['in', 'LAMP_FAULT', ['literal', allowed]],
      ['==', ['get', 'is_online'], true],
      ['boolean', ['get', 'isFaultyLantern'], true]
    ],
    ['all',
      ['in', 'LAMP_OFFLINE', ['literal', allowed]],
      ['==', ['get', 'is_online'], false]
    ]
  ];

  ['lantern-halo', 'lantern-circle', 'lantern-inner'].forEach(id => {
    if (map.getLayer(id)) {
      map.setFilter(id, nodeFilter);
    }
  });

  // OTBR filter
  const otbrFilter = [
    'any',
    ['all',
      ['in', 'OTBR_ON', ['literal', allowed]],
      ['==', ['get', 'alive'], true]
    ],
    ['all',
      ['in', 'OTBR_OFF', ['literal', allowed]],
      ['==', ['get', 'alive'], false]
    ]
  ];

  if (map.getLayer('lantern-otbr-circle')) {
    map.setFilter('lantern-otbr-circle', otbrFilter);
  }
}

// export function bindLanternNodeClickPopup() {
//   const map = getMap();
//   if (!map || !map.getLayer('lantern-circle')) return;

//   function onClick(e) {
//     e.originalEvent.stopPropagation();
//     const f = e.features && e.features[0];
//     if (!f) return;

//     const props = f.properties ? JSON.parse(JSON.stringify(f.properties)) : {};
//     props.pf = props.pf != null ? Number(props.pf) : null;
//     props.ts = props.ts != null ? Number(props.ts) : null;

//     // console.log('props for lantern popup:', {
//     //   lantern_id: props.lantern_id,
//     //   node_id: props.node_id,
//     //   eui64: props.eui64,
//     //   id: props.id
//     // });

//     const exactLocal = props.ts ? formatExactLocal(props.ts) : '-';

//     // --- Normalize EUI-64 ---
//     const rawEui = (props.eui64 || props.id || '').toString();
//     const normEui = rawEui.replace(/^0x/i, '').toUpperCase();
//     const eui64   = normEui || '-';

//     // --- Normalize node_id and ignore if same as eui64 ---
//     let rawNode = props.node_id ? props.node_id.toString() : '';
//     let normNode = rawNode.replace(/^0x/i, '').toUpperCase();
//     if (normNode === normEui) {
//       // node_id is actually just eui64, treat as "no node id"
//       rawNode = '';
//       normNode = '';
//     }

//     // ✅ Lantern ID = lantern_id → (node_id only if != eui64) → '-'
//     const lanternId =
//       (props.lantern_id && props.lantern_id.toString()) ||
//       (normNode ? rawNode : '') ||
//       '-';

//     const popupData = {
//       lanternId,
//       eui64,
//       poleId: props.pole_id || '-',
//       groupId: props.group ?? '-',
//       lastStatus: exactLocal,

//       voltage: props.vrms ?? '-',
//       current: props.irms ?? '-',
//       dimming: props.brightness ?? '-',
//       power: props.pwr ?? '-',
//       pf: props.pf ?? '-',

//       profileIndex: props.active_profile ?? '-',

//       t_on:  props.t_on  || '-',
//       t1:    props.t1    || '-',
//       t2:    props.t2    || '-',
//       t3:    props.t3    || '-',
//       t4:    props.t4    || '-',
//       t5:    props.t5    || '-',
//       t_off: props.t_off || '-',

//       d_on:  props.d_on  ?? '-',
//       d1:    props.d1    ?? '-',
//       d2:    props.d2    ?? '-',
//       d3:    props.d3    ?? '-',
//       d4:    props.d4    ?? '-',
//       d5:    props.d5    ?? '-',
//       d_off: props.d_off ?? '-'
//     };

//     const html = buildLanternPopupHTML(popupData);

//     if (currentPopupLantern) {
//       try { currentPopupLantern.remove(); } catch {}
//       currentPopupLantern = null;
//     }
//     openLanternCenterPopup(html);
//   }

//   map.off('click', 'lantern-circle', onClick);
//   map.on('click', 'lantern-circle', onClick);
//   map.on('mouseenter', 'lantern-circle', () => (map.getCanvas().style.cursor = 'pointer'));
//   map.on('mouseleave', 'lantern-circle', () => (map.getCanvas().style.cursor = ''));
// }


export function bindLanternNodeClickPopup() {
  const map = getMap();
  if (!map || !map.getLayer('lantern-circle')) return;

  function onClick(e) {
    e.originalEvent.stopPropagation();
    const f = e.features && e.features[0];
    if (!f) return;

    const props = f.properties ? JSON.parse(JSON.stringify(f.properties)) : {};
    props.pf = props.pf != null ? Number(props.pf) : null;
    props.ts = props.ts != null ? Number(props.ts) : null;

    const exactLocal = props.ts ? formatExactLocal(props.ts) : '-';
    const timeAgoText = props.ts ? formatTimeAgo(props.ts) : '-';

    // --- Normalize EUI-64 ---
    const rawEui = (props.eui64 || props.id || '').toString();
    const normEui = rawEui.replace(/^0x/i, '').toUpperCase();
    const eui64   = normEui || '-';

    // --- Normalize node_id and ignore if same as eui64 ---
    let rawNode  = props.node_id ? props.node_id.toString() : '';
    let normNode = rawNode.replace(/^0x/i, '').toUpperCase();
    if (normNode === normEui) {
      rawNode = '';
      normNode = '';
    }

    const nodeIdDisplay = normNode || '-';

    // Lantern ID: prefer lantern_id; else node_id (if != eui64); else '-'
    const lanternId =
      (props.lantern_id && props.lantern_id.toString()) ||
      (normNode ? rawNode : '') ||
      '-';

    /*
    const otbrId = props.otbr_id || props.otbr || '-';
    const groupId = props.group ?? '-';
    //const normNodeIdForLookup = normNode || eui64; // fallback to EUI64 if node_id missing
    //const groupsForNode = nodeToGroupsMap[normNodeIdForLookup] || [];
    //const groupId = groupsForNode.length ? groupsForNode.join(', ') : '-';

    // 🔍 Debug: Group ID resolution
      console.log('[Lantern Popup] Group ID lookup', {
        lanternId,
        lookupKey,
        nodeId: normNode || '-',
        eui64,
        groupsFound: groupsForNode,
        groupIdDisplayed: groupId
      })
    */

// 🔹 Group resolution for popup
const otbrId = props.otbr_id || props.otbr || '-';

// Determine lookup key: always normalize EUI64
const lookupKey = normalizeNodeKey(eui64); // <-- USE normalizeNodeKey

// Lookup current groups from dynamic map
const groupsForNode = nodeToGroupsMap[lookupKey] || [];

// Display group(s) in popup
// If the node belongs to one or more groups, join them with commas
// Otherwise, fallback to static props.group or "-"
const groupId = groupsForNode.length
  ? groupsForNode.join(', ')
  : (props.group ?? '-');

// 🔍 Debug: verify group resolution
console.log('[Lantern Popup] Group ID lookup', {
  lanternId,
  lookupKey,
  nodeId: normNode || '-',
  eui64,
  groupsFound: groupsForNode,
  groupIdDisplayed: groupId
});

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

        const popupData = {
      lanternId,
      eui64,
      nodeIdDisplay,
      poleId: props.pole_id || '-',
      groupId,
      otbrId,
      lanternHealth,
      statusCode,

      lastSeenHuman: timeAgoText,
      lastSeenExact: exactLocal,

      // 🔹 GPS from feature props
      gps_timefix: props.gps_timefix ?? null,

      voltage: props.vrms ?? '-',
      current: props.irms ?? '-',
      dimming: props.brightness ?? '-',
      power: props.pwr ?? '-',
      pf: props.pf ?? '-',

      reportedTime: props.reported_time || props.time_stamp || '-',

      profileIndex: props.active_profile ?? '-',

      t_on:  props.t_on  || '-',
      t1:    props.t1    || '-',
      t2:    props.t2    || '-',
      t3:    props.t3    || '-',
      t4:    props.t4    || '-',
      t5:    props.t5    || '-',
      t_off: props.t_off || '-',

      d_on:  props.d_on  ?? '-',
      d1:    props.d1    ?? '-',
      d2:    props.d2    ?? '-',
      d3:    props.d3    ?? '-',
      d4:    props.d4    ?? '-',
      d5:    props.d5    ?? '-',
      d_off: props.d_off ?? '-'
    };


    const html = buildLanternPopupHTML(popupData);

    if (currentPopupLantern) {
      try { currentPopupLantern.remove(); } catch {}
      currentPopupLantern = null;
    }
    openLanternCenterPopup(html);

    //Test to see the button is functioning
    bindSetLanternIdButton();
  }

  // DOUBLE CLICK → delegated (NEW)
  // ------------------------------------
  function onDoubleClick(e) {
    e.preventDefault();                 // ⛔ stop map zoom
    e.originalEvent.stopPropagation();  // ⛔ stop click chain

    const f = e.features && e.features[0];
    if (!f) return;

    const props = f.properties || {};
    const nodeId =
      props.id ||
      props.node_id ||
      props.eui64;

    if (!nodeId) return;

    // 🔌 Forward ONLY if create-group registered handler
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

