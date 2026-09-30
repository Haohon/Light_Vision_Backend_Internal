// map-layers.js - Mapbox sources, layers, popups, Parlimen

import {
  getMap,
  nodesGeoJSON,
  otbrGeoJSON,
  findmeGeoJSON,
  statusColor,
  currentFilters,
  refreshLegendCounts,
  formatTimeAgo,
  formatExactLocal,
  normalizeId
} from './20260428-map-core.js';

function sanitizePopupAria() {
  // Remove aria-hidden from popup close buttons 
  const buttons = document.querySelectorAll(
    '.mapboxgl-popup-close-button[aria-hidden="true"]'
  );
  buttons.forEach((btn) => {
    btn.removeAttribute('aria-hidden');
  });
}

// ---------- Popup builders ----------
export function buildNodePopupHTML(props) {
  const rawEui = props.eui64 || '';
  const eui64 = rawEui ? String(rawEui).trim().replace(/^0x/i, '').toUpperCase() : '-';

  const rawNode = props.node_id || '';
  const nodeId = rawNode
    ? String(rawNode).trim().replace(/^0x/i, '').toUpperCase().padStart(4, '0')
    : '-';

  const primaryId =
    (eui64 !== '-' ? eui64 : null) ||
    (nodeId !== '-' ? nodeId : null) ||
    (props.id || '-');

  const otbrId = props.otbr_id || props.otbr || '-';
  const groupId = props.group ?? '-';

  const status = props.derived_status || props.status || 'H1';
  const timeAgoText = props.ts ? props.timeAgoText || '' : '-';
  const exactLocal = props.ts ? props.exactLocal || '' : '';
  const brightness = (props.brightness == null) ? '-' : `${props.brightness}%`;
  const safePF = Number(props.pf ?? 0);

  const lanternStatusRaw = props.lantern_status || 'UNKNOWN';
  const isFaulty =
    props.isFaultyLantern === true ||
    props.lantern_fault === 1 ||
    props.lantern_fault === '1';

  const lanternLabel = isFaulty ? 'FAULTY' : lanternStatusRaw;
  const lanternColor = isFaulty
    ? '#b91c1c'
    : (lanternStatusRaw === 'HEALTHY' ? '#16a34a' : '#6b7280');

  let counts = props.status_counts_24h || {};
  if (typeof counts === 'string') {
    try { counts = JSON.parse(counts); } catch (e) { counts = {}; }
  }

  const h1 = counts.H1 ?? 0;
  const h2 = counts.H2 ?? 0;
  const h3 = counts.H3 ?? 0;
  const h4 = counts.H4 ?? 0;
  const e1 = counts.E1 ?? 0;
  const e2 = counts.E2 ?? 0;
  const e3 = counts.E3 ?? 0;
  const e4 = counts.E4 ?? 0;
  const windowLabel = counts.window_label || 'Last 24h (19:00–19:00)';

  return `
  <div class="node-popup">
    
    <!-- HEADER -->
    <div class="node-popup-header">
      <div>
        <div class="primary-id">${primaryId}</div>
        <div class="subtext">
          Node ID: <strong>${nodeId}</strong><br>
          EUI-64: <strong>${eui64}</strong>
        </div>
      </div>

      <span class="status-dot" style="background:${statusColor(status)}"></span>
      <span class="status-text">${status}</span>
    </div>

    <!-- GROUP / OTBR / LANTERN -->
    <div class="node-popup-info">
      <div><span class="label">Group:</span> <strong>${groupId}</strong></div>
      <div><span class="label">OTBR:</span> <strong>${otbrId}</strong></div>
      <div>
        <span class="label">Lantern:</span>
        <strong style="color:${lanternColor}">${lanternLabel}</strong>
      </div>
    </div>

    <!-- METRICS TABLE -->
    <table class="node-popup-table">
      <thead>
        <tr>
          <th>Voltage (V)</th>
          <th>Current (A)</th>
          <th>Power (W)</th>
          <th>Power Factor</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>${props.vrms ?? '-'}</td>
          <td>${props.irms ?? '-'}</td>
          <td>${props.pwr ?? '-'}</td>
          <td>${safePF.toFixed(2)}</td>
        </tr>
      </tbody>
    </table>

    <!-- 24h STATUS SUMMARY TABLE -->
    <div class="node-popup-status-label">${windowLabel}</div>
    <table class="node-popup-status-table">
      <thead>
        <tr>
          <th>H1</th><th>H2</th><th>H3</th><th>H4</th>
          <th>E1</th><th>E2</th><th>E3</th><th>E4</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>${h1}</td><td>${h2}</td><td>${h3}</td><td>${h4}</td>
          <td>${e1}</td><td>${e2}</td><td>${e3}</td><td>${e4}</td>
        </tr>
      </tbody>
    </table>

    <!-- LAST SEEN -->
    <div class="node-popup-lastseen">
      <span class="label">Last Seen:</span>
      <strong class="time-ago" data-node="${primaryId}" data-ts="${props.ts ?? ''}" title="${exactLocal}">
        ${timeAgoText}
      </strong>
    </div>

    <!-- CONTROL -->
    <div class="node-popup-control">
      <button class="btn" onclick="window.controlNodeNested('${primaryId}', '${otbrId}')">
        <i data-lucide="lightbulb"></i> Control
      </button>
      <div class="stat"><span class="label">Time:</span> <strong>${props.reported_time ?? '-'}</strong></div>
    </div>

  </div>`;
}

export function buildOtbrPopupHTML(props) {
  const typeLabel =
    props.otbr_type === 'NODE_OTBR'
      ? 'Node-OTBR'
      : props.otbr_type === 'R5_OTBR'
        ? 'R5-OTBR'
        : props.otbr_type || '-';

  const statusLabel = props.alive ? 'Online' : 'Offline';
  const statusColor = props.alive ? '#10b981' : '#6b7280';

  return `
    <div style="min-width:220px; font-family:system-ui,sans-serif;">
      <div style="font-weight:700; font-size:14px; margin-bottom:6px;">
        ${typeLabel}
      </div>

      <div><strong>OTBR ID:</strong> ${props.otbr_id ?? '-'}</div>
      <div><strong>EUI64:</strong> ${props.eui64 ?? '-'}</div>
      <div><strong>IP:</strong> ${props.ip ?? '-'}</div>
      <div><strong>Parlimen:</strong> ${props.parlimen ?? '-'}</div>
      <div><strong>Jalan:</strong> ${props.jalan ?? '-'}</div>

      <div style="margin-top:8px; color:${statusColor}; font-weight:700;">
        ${props.alive ? '🟢' : '⚪'} ${statusLabel}
      </div>
    </div>
  `;
}

// export function buildOtbrPopupHTML(props) {
//   return `
//     <div style="min-width:200px; font-family:system-ui,sans-serif;">
//       <strong>OTBR ID:</strong> ${props.otbr_id ?? '-'}<br>
//       <strong>Parlimen:</strong> ${props.parlimen ?? '-'}<br>
//       <strong>Jalan:</strong> ${props.jalan ?? 'Jalan Radin Bagus 3'}<br>
//       <span class="otbr-status" style="color:${props.alive ? 'green' : 'gray'}; font-weight:bold;">
//         ${props.alive ? '🟡 Online' : '🔘 Offline'}
//       </span>
//     </div>
//   `;
// }

// ---------- Features ----------
export function buildNodeFeature(base, hb, isOnline, derivedStatus, ts) {
  const mergedRaw = {
    ...base,
    ...(hb || {}),
  };

  const normalizedEui  = mergedRaw.eui64   ? normalizeId(mergedRaw.eui64)   : null;
  const normalizedNode = mergedRaw.node_id ? normalizeId(mergedRaw.node_id) : null;

  const primaryId = String(
    base.id || normalizedEui || normalizedNode || ''
  ).trim().toUpperCase();

  const hbCode =
    mergedRaw.status ||
    mergedRaw.ack_code ||
    'H1';

  const brightnessVal = mergedRaw.brightness ?? null;
  const pwrVal        = mergedRaw.pwr ?? mergedRaw.powerW ?? null;

  const lanternStatus = mergedRaw.lantern_status ?? null;
  const rawLanternFault =
    (typeof mergedRaw.lantern_fault === 'number')
      ? mergedRaw.lantern_fault
      : null;

  const isFaultyLantern =
    rawLanternFault === 1 ||
    lanternStatus === 'FAULTY';

  let lampState;
  if (!isOnline) {
    lampState = 'offline';
  } else if (mergedRaw.lamp_state) {
    lampState = mergedRaw.lamp_state;
  } else {
    const hasBrightness = brightnessVal != null && Number(brightnessVal) > 0;
    const hasPower      = pwrVal != null && Number(pwrVal) > 10;
    lampState = (hasBrightness || hasPower) ? 'on' : 'off';
  }

  const timeAgoText = Number.isFinite(ts) ? formatTimeAgo(ts) : '-';
  const exactLocal  = Number.isFinite(ts) ? formatExactLocal(ts) : '';

  let hbCounts = hb && hb.status_counts_24h;
  let baseCounts = base && base.status_counts_24h;

  if (typeof hbCounts === 'string') {
    try {
      hbCounts = JSON.parse(hbCounts);
    } catch (e) {
      console.warn('[buildNodeFeature] failed to parse hb.status_counts_24h JSON:', e, hbCounts);
      hbCounts = null;
    }
  }

  if (typeof baseCounts === 'string') {
    try {
      baseCounts = JSON.parse(baseCounts);
    } catch (e) {
      console.warn('[buildNodeFeature] failed to parse base.status_counts_24h JSON:', e, baseCounts);
      baseCounts = null;
    }
  }

  const statusCounts24h = hbCounts || baseCounts || null;


  return {
    type: 'Feature',
    id: primaryId,   
    properties: {
      ...mergedRaw,

      id: primaryId,
      eui64:   normalizedEui,
      node_id: normalizedNode,

      status: hbCode,            
      derived_status: derivedStatus,
      hb_code: hbCode,

      is_online: isOnline,
      lamp_state: lampState,

      vrms: mergedRaw.vrms ?? null,
      irms: mergedRaw.irms ?? null,
      pwr:  pwrVal ?? null,
      brightness: brightnessVal ?? null,
      pf: mergedRaw.pf ?? null,

      group:   mergedRaw.group   ?? null,
      otbr_id: mergedRaw.otbr_id ?? null,

      ts: Number.isFinite(ts) ? ts : null,
      reported_time: mergedRaw.time_stamp ?? mergedRaw.reported_time ?? null,
      timeAgoText,
      exactLocal,

      lantern_status: lanternStatus,
      lantern_fault: rawLanternFault,
      isFaultyLantern,

      status_counts_24h: statusCounts24h,
    },

    geometry: {
      type: 'Point',
      coordinates: [Number(base.lng), Number(base.lat)]
    }
  };
}

export function buildOtbrFeature(otbr) {
  const id = (otbr.otbr_id || `${otbr.lat},${otbr.lon}`).toString();

  const otbrType = otbr.otbr_type || 'NODE_OTBR';
  const isOnline =
    otbr.isOnline === true ||
    otbr.online === true ||
    otbr.status === 'online';

  return {
    type: 'Feature',
    id,
    properties: {
      id,
      otbr_id: otbr.otbr_id,
      otbr_type: otbrType,
      eui64: otbr.eui64 ?? null,
      ip: otbr.ip ?? otbr.ipaddr ?? null,

      parlimen: otbr.parlimen ?? '-',
      jalan: otbr.jalan ?? null,

      status: isOnline ? 'online' : 'offline',
      alive: isOnline,
      online: isOnline,

      last_seen_at: otbr.last_seen_at ?? null,
      updatedAt: otbr.updatedAt ?? null,
    },
    geometry: {
      type: 'Point',
      coordinates: [Number(otbr.lon), Number(otbr.lat)],
    },
  };
}

// export function buildOtbrFeature(otbr) {
//   const id = (otbr.otbr_id || `${otbr.lat},${otbr.lon}`).toString();
//   return {
//     type: 'Feature',
//     id,
//     properties: {
//       otbr_id: otbr.otbr_id,
//       ip: otbr.ip ?? otbr.ipaddr ?? null,
//       parlimen: otbr.parlimen ?? '-',
//       jalan: otbr.jalan ?? null,
//       alive: !!otbr.isOnline
//     },
//     geometry: {
//       type: 'Point',
//       coordinates: [Number(otbr.lon), Number(otbr.lat)]
//     }
//   };
// }

// ---------- Sources + layers ----------
let currentPopup = null;
export function getCurrentPopup() { return currentPopup; }
export function setCurrentPopup(p) { currentPopup = p; }

export function installDataSourcesAndLayers() {
  const map = getMap();
  if (!map) return;

  // nodes source
  if (map.getSource('nodes')) {
    map.getSource('nodes').setData(nodesGeoJSON);
  } else {
    map.addSource('nodes', { type: 'geojson', data: nodesGeoJSON });
  }

  // -------------------------------------------------------------------
  // OUTER RING – solid ring around node, colour by derived_status
  // -------------------------------------------------------------------
  if (!map.getLayer('nodes-circle')) {
    map.addLayer({
      id: 'nodes-circle',
      type: 'circle',
      source: 'nodes',
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 4.5,
          14, 4.5,
          18, 4.5
        ],
        'circle-color': [
          'case',

          ['==', ['get', 'is_online'], false], '#6b7280',

          ['==', ['get', 'derived_status'], 'H1'], '#3b82f6',   
          ['==', ['get', 'derived_status'], 'H2'], '#f51212',   
          ['==', ['get', 'derived_status'], 'E1'], '#f59e0b',   
          ['==', ['get', 'derived_status'], 'E2'], '#475569',   
          ['==', ['get', 'derived_status'], 'E3'], '#9333ea',  
          ['==', ['get', 'derived_status'], 'E4'], '#f97316',   
          ['==', ['get', 'derived_status'], 'H3'], '#14b8a6',   
          ['==', ['get', 'derived_status'], 'H4'], '#db2777',  

          // Fallback
          '#6b7280'
        ],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1.25
      }
    });
  }

  // -------------------------------------------------------------------
  // INNER DOT – lamp state / status highlight
  // -------------------------------------------------------------------
  if (!map.getLayer('nodes-inner')) {
    map.addLayer({
      id: 'nodes-inner',
      type: 'circle',
      source: 'nodes',
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 4.2,
          14, 4.2,
          18, 4.2
        ],
        'circle-color': [
          'case',

          ['==', ['get', 'is_online'], false], '#d1d5db',

          [
            'match', ['get', 'derived_status'],

            'H1', '#1d4ed8',  

            'H2', '#f51212',  

            // Fallback
            '#6b7280'
          ]
        ],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 0.7
      }
    });
  }

  if (!map.getLayer('nodes-selected')) {
    map.addLayer({
      id: 'nodes-selected',
      type: 'circle',
      source: 'nodes',
      filter: ['in', ['id'], ['literal', []]],
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 6,
          14, 8,
          18, 12
        ],
        'circle-color': '#ffffff',
        'circle-stroke-color': '#111827',
        'circle-stroke-width': 2
      }
    });
  }

  // OTBRs
  if (map.getSource('otbrs')) {
    map.getSource('otbrs').setData(otbrGeoJSON);
  } else {
    map.addSource('otbrs', { type: 'geojson', data: otbrGeoJSON });
  }

  if (!map.getLayer('otbr-circle')) {
    map.addLayer({
      id: 'otbr-circle',
      type: 'circle',
      source: 'otbrs',
      paint: {
        'circle-radius': [
          'case',
          ['==', ['get', 'otbr_type'], 'NODE_OTBR'], 11,
          7
        ],

        'circle-color': [
          'case',

          [
            'all',
            ['==', ['get', 'otbr_type'], 'NODE_OTBR'],
            ['==', ['get', 'alive'], true]
          ],
          '#0ea5e9',

          [
            'all',
            ['==', ['get', 'otbr_type'], 'R5_OTBR'],
            ['==', ['get', 'alive'], true]
          ],
          '#10b981',

          '#6b7280'
        ],

        'circle-stroke-color': [
          'case',
          ['==', ['get', 'otbr_type'], 'NODE_OTBR'], '#075985',
          '#374151'
        ],

        'circle-stroke-width': [
          'case',
          ['==', ['get', 'otbr_type'], 'NODE_OTBR'], 4,
          2
        ],
  
        'circle-stroke-width': 2.5,
      },
    });
  }

  if (!map.getLayer('otbr-label')) {
    map.addLayer({
      id: 'otbr-label',
      type: 'symbol',
      source: 'otbrs',
      layout: {
        'text-field': ['get', 'otbr_id'],
        'text-size': 11,
        'text-offset': [0, 1.4],
        'text-anchor': 'top',
        'text-allow-overlap': true,
        'text-ignore-placement': true,
      },
      paint: {
        'text-color': '#111827',
        'text-halo-color': '#ffffff',
        'text-halo-width': 1.5,
      },
    });
  }

  // if (!map.getLayer('otbr-circle')) {
  //   map.addLayer({
  //     id: 'otbr-circle',
  //     type: 'circle',
  //     source: 'otbrs',
  //     paint: {
  //       'circle-radius': [
  //         'interpolate', ['linear'], ['zoom'],
  //         10, 4.5,
  //         14, 4.5,
  //         18, 4.5
  //       ],
  //       'circle-color': [
  //         'case',
  //         ['get', 'alive'], '#10b981',   
  //         '#6b7280'                      
  //       ],
  //       'circle-stroke-color': [
  //         'case',
  //         ['get', 'alive'], '#065f46',   
  //         '#374151'                      
  //       ],
  //       'circle-stroke-width': 1.5
  //     }
  //   });
  // }

  // findme
  if (map.getSource('findme')) {
    map.getSource('findme').setData(findmeGeoJSON);
  } else {
    map.addSource('findme', { type: 'geojson', data: findmeGeoJSON });
  }

  if (!map.getLayer('findme-circle')) {
    map.addLayer({
      id: 'findme-circle',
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

  // keep nodes above parlimen
  const layers = map.getStyle().layers;
  if (layers && layers.length) {
    const topId = layers[layers.length - 1].id;
    if (map.getLayer('nodes-halo')) map.moveLayer('nodes-halo', topId);
    if (map.getLayer('nodes-circle')) map.moveLayer('nodes-circle', topId);
    if (map.getLayer('nodes-inner')) map.moveLayer('nodes-inner', topId);
    if (map.getLayer('nodes-selected')) map.moveLayer('nodes-selected', topId);
  }

  applyStatusLayerFilter();
  bindNodeClickPopup();
  bindOtbrClickPopup();
  refreshLegendCounts();
}

// ---------- Network Heatmaps (all ACK codes) ----------
export function installNetworkHeatmapLayers() {
  const map = getMap();
  if (!map || !map.getSource('nodes')) return;

  const ACK_HEATMAPS = [
    { code: 'H1', colorRamp: [
        0.0, 'rgba(37, 99, 235, 0.0)',   
        0.5, 'rgba(37, 99, 235, 0.5)',
        1.0, 'rgba(37, 99, 235, 1.0)'
    ]},
    { code: 'H2', colorRamp: [
        0.0, 'rgba(245, 18, 18, 0.0)',   
        0.5, 'rgba(245, 18, 18, 0.5)',
        1.0, 'rgba(245, 18, 18, 1.0)'
    ]},
    { code: 'E1', colorRamp: [
        0.0, 'rgba(250, 204, 21, 0.0)',  
        0.5, 'rgba(250, 204, 21, 0.5)',
        1.0, 'rgba(250, 204, 21, 1.0)'
    ]},
    { code: 'E2', colorRamp: [
        0.0, 'rgba(251, 146, 60, 0.0)', 
        0.5, 'rgba(251, 146, 60, 0.5)',
        1.0, 'rgba(251, 146, 60, 1.0)'
    ]},
    { code: 'E3', colorRamp: [
        0.0, 'rgba(139, 92, 246, 0.0)',  
        0.5, 'rgba(139, 92, 246, 0.5)',
        1.0, 'rgba(139, 92, 246, 1.0)'
    ]},
    { code: 'E4', colorRamp: [
        0.0, 'rgba(236, 72, 153, 0.0)',  
        0.5, 'rgba(236, 72, 153, 0.5)',
        1.0, 'rgba(236, 72, 153, 1.0)'
    ]},
    { code: 'H3', colorRamp: [
        0.0, 'rgba(20, 184, 166, 0.0)', 
        0.5, 'rgba(20, 184, 166, 0.5)',
        1.0, 'rgba(20, 184, 166, 1.0)'
    ]},
    { code: 'H4', colorRamp: [
        0.0, 'rgba(34, 197, 94, 0.0)',   
        0.5, 'rgba(34, 197, 94, 0.5)',
        1.0, 'rgba(34, 197, 94, 1.0)'
    ]},
  ];

  for (const { code, colorRamp } of ACK_HEATMAPS) {
    const layerId = `nodes-heatmap-${code}`;
    if (map.getLayer(layerId)) continue;

    map.addLayer({
      id: layerId,
      type: 'heatmap',
      source: 'nodes',
      maxzoom: 18,
      filter: [
        'all',
        ['==', ['get', 'is_online'], true],
        ['==', ['get', 'derived_status'], code]
      ],
      paint: {
        'heatmap-weight': 1,

        'heatmap-intensity': [
          'interpolate', ['linear'], ['zoom'],
          10, 1.0,
          14, 2.0,
          18, 3.0
        ],

        'heatmap-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 25,
          14, 45,
          18, 70
        ],

        'heatmap-opacity': [
          'interpolate', ['linear'], ['zoom'],
          10, 0.7,
          14, 0.9,
          18, 0.25
        ],

        'heatmap-color': [
          'interpolate',
          ['linear'],
          ['heatmap-density'],
          ...colorRamp
        ]
      }
    }, 'nodes-circle'); 
  }
}

// ---------- NEW: Lantern layers (lamp-centric styling) ----------
export function installLanternLayers() {
  const map = getMap();
  if (!map) return;

  if (!map.getLayer('lantern-halo')) {
    map.addLayer({
      id: 'lantern-halo',
      type: 'circle',
      source: 'nodes',
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 3,
          14, 7,
          18, 14
        ],
        'circle-color': [
          'case',
         
          ['==', ['get', 'is_online'], false], '#6b7280',

          ['boolean', ['get', 'isFaultyLantern'], false], '#ef4444',

          ['==', ['get', 'lamp_state'], 'on'], '#fbbf24',

          ['==', ['get', 'lamp_state'], 'off'], '#111827',

          '#6b7280'
        ],
        'circle-opacity': 0.18
      }
    });
  }

  // outer ring
  if (!map.getLayer('lantern-circle')) {
    map.addLayer({
      id: 'lantern-circle',
      type: 'circle',
      source: 'nodes',
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 4.5,
          14, 4.5,
          18, 4.5
        ],
        'circle-color': [
          'case',
          ['==', ['get', 'is_online'], false], '#9ca3af',              // offline
          ['boolean', ['get', 'isFaultyLantern'], false], '#b91c1c',    // faulty
          ['==', ['get', 'lamp_state'], 'on'], '#facc15',               // on
          ['==', ['get', 'lamp_state'], 'off'], '#111827',              // off
          ['==', ['get', 'lamp_state'], 'fault'], '#ef4444',            // explicit fault
          '#6b7280'
        ],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1.2
      }
    });
  }

  // inner dot
  if (!map.getLayer('lantern-inner')) {
    map.addLayer({
      id: 'lantern-inner',
      type: 'circle',
      source: 'nodes',
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          10, 3.5,
          14, 3.5,
          18, 3.5
        ],
        'circle-color': [
          'case',
          ['==', ['get', 'is_online'], false], '#d1d5db',               // offline
          ['boolean', ['get', 'isFaultyLantern'], false], '#ef4444',    // faulty
          ['==', ['get', 'lamp_state'], 'on'], '#f59e0b',               // on
          ['==', ['get', 'lamp_state'], 'off'], '#020617',              // off
          ['==', ['get', 'lamp_state'], 'fault'], '#ef4444',            // explicit fault
          '#6b7280'
        ],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 0.8
      }
    });
  }
}

// ---------- Status filter ----------
export function applyStatusLayerFilter() {
  const map = getMap();
  if (!map) return;
  const allowed = Array.from(currentFilters);

  // Outer ring (status)
  if (map.getLayer('nodes-circle')) {
    map.setFilter('nodes-circle', [
      'in',
      ['get', 'derived_status'],
      ['literal', allowed]
    ]);
  }

  if (map.getLayer('nodes-halo')) {
    map.setFilter('nodes-halo', [
      'all',
      ['==', ['get', 'is_online'], true],
      ['in', ['get', 'derived_status'], ['literal', allowed]]
    ]);
  }

  if (map.getLayer('nodes-inner')) {
    map.setFilter('nodes-inner', [
      'in',
      ['get', 'derived_status'],
      ['literal', allowed]
    ]);
  }
}

export function updateSelectedLayer(selectedSet) {
  const map = getMap();
  if (!map || !map.getLayer('nodes-selected')) return;
  const ids = Array.from(selectedSet);
  map.setFilter('nodes-selected', ['in', ['id'], ['literal', ids]]);
}

// ---------- Node & OTBR popups ----------
function onNodeClick(e) {
  const map = getMap();
  e.originalEvent.stopPropagation();
  const f = e.features && e.features[0];
  if (!f) return;
  const props = f.properties ? JSON.parse(JSON.stringify(f.properties)) : {};
  props.pf = props.pf != null ? Number(props.pf) : null;
  props.ts = props.ts != null ? Number(props.ts) : null;

  const now = Date.now();
  const timeAgoFn = window._formatTimeAgoForPopup || formatTimeAgo;
  const exactLocalFn = window._formatExactLocalForPopup || formatExactLocal;

  props.timeAgoText = props.ts && timeAgoFn ? timeAgoFn(props.ts, now) : '-';
  props.exactLocal = props.ts && exactLocalFn ? exactLocalFn(props.ts) : '';

  // Optional debug:
  console.log('popup props for', props.id || props.eui64 || props.node_id, {
    status_counts_24h: props.status_counts_24h
  });

  const html = buildNodePopupHTML(props);
  if (currentPopup) currentPopup.remove();
  currentPopup = new mapboxgl.Popup({ offset: 12 })
    .setLngLat(e.lngLat)
    .setHTML(html)
    .addTo(map);

  // 🔧 Fix ARIA on popup close button
  sanitizePopupAria();

  if (window.lucide) {
    lucide.createIcons({
      width: 20,
      height: 20
    });
  }
}

function onOtbrClick(e) {
  const map = getMap();
  e.originalEvent.stopPropagation();
  const f = e.features && e.features[0];
  if (!f) return;
  const props = f.properties ? JSON.parse(JSON.stringify(f.properties)) : {};
  props.alive = !!(
    props.alive === true ||
    props.alive === 'true' ||
    props.alive === 1 ||
    props.alive === '1'
  );
  const html = buildOtbrPopupHTML(props);
  if (currentPopup) currentPopup.remove();
  currentPopup = new mapboxgl.Popup({ offset: 10 })
    .setLngLat(e.lngLat)
    .setHTML(html)
    .addTo(map);

  // 🔧 Fix ARIA on popup close button
  sanitizePopupAria();
}

export function bindNodeClickPopup() {
  const map = getMap();
  if (!map || !map.getLayer('nodes-circle')) return;
  map.off('click', 'nodes-circle', onNodeClick);
  map.on('click', 'nodes-circle', onNodeClick);
  map.on('mouseenter', 'nodes-circle', () => (map.getCanvas().style.cursor = 'pointer'));
  map.on('mouseleave', 'nodes-circle', () => (map.getCanvas().style.cursor = ''));
}

export function bindOtbrClickPopup() {
  const map = getMap();

  if (!map || !map.getLayer('otbr-circle')) {
    return;
  }

  map.off('click', 'otbr-circle', onOtbrClick);
  map.on('click', 'otbr-circle', onOtbrClick);

  map.on('mouseenter', 'otbr-circle', () => {
    map.getCanvas().style.cursor = 'pointer';
  });

  map.on('mouseleave', 'otbr-circle', () => {
    map.getCanvas().style.cursor = '';
  });
}

// export function bindOtbrClickPopup() {
//   const map = getMap();
//   if (!map || !map.getLayer('otbr-circle')) return;
//   map.off('click', 'otbr-circle', onOtbrClick);
//   map.on('click', 'otbr-circle', onOtbrClick);
//   map.on('mouseenter', 'otbr-circle', () => (map.getCanvas().style.cursor = 'pointer'));
//   map.on('mouseleave', 'otbr-circle', () => (map.getCanvas().style.cursor = ''));
// }

// ---------- Parlimen overlay ----------
let parlimenData = null;
let currentHighlightedId = null;
let parlimenHandlersAdded = false;
let PARLIMEN_FETCHED = false;

export function getParlimenData() { return parlimenData; }

export function hidePOIs() {
  const map = getMap();
  if (!map) return;
  const layers = map.getStyle()?.layers || [];
  layers.forEach(layer => {
    if (layer.id && layer.id.includes('poi')) {
      const idLower = layer.id.toLowerCase();
      const allowed = /(hospital|clinic|medical|health|school|university|college|government|municipal|police|embassy)/;
      if (!allowed.test(idLower)) {
        try {
          map.setLayoutProperty(layer.id, 'visibility', 'none');
        } catch {}
      }
    }
  });
}

export function addParlimenLayersIfNeededSafe() {
  const map = getMap();
  if (!map || !parlimenData) return;
  if (!map.isStyleLoaded()) {
    map.once('idle', () => addParlimenLayersIfNeededSafe());
    return;
  }
  addParlimenLayers(parlimenData);
  if (map.getSource('parlimen') && currentHighlightedId != null) {
    try {
      highlightFeatureById(currentHighlightedId);
    } catch {}
  }
}

export function loadParlimenGeoJSONAndSidebar() {
  const map = getMap();
  if (!map) return;

  if (PARLIMEN_FETCHED && parlimenData) {
    if (map.isStyleLoaded()) {
      addParlimenLayers(parlimenData);
      populateParlimenList(parlimenData);
      addParlimenLayersIfNeededSafe();
    } else {
      map.once('idle', () => {
        addParlimenLayers(parlimenData);
        populateParlimenList(parlimenData);
        addParlimenLayersIfNeededSafe();
      });
    }
    return;
  }

  fetch('/assets/data/geojson/kuala-lumpur-parlimen.geojson')
    .then(res => res.json())
    .then(data => {
      if (!data || !data.features) throw new Error('Invalid GeoJSON');
      data.features = data.features.map((f, i) => ({ ...f, id: i }));
      parlimenData = data;
      PARLIMEN_FETCHED = true;
      if (map.isStyleLoaded()) addParlimenLayers(parlimenData);
      else map.once('idle', () => addParlimenLayers(parlimenData));
      populateParlimenList(parlimenData);
      addParlimenLayersIfNeededSafe();
    })
    .catch(err => console.error('Error loading parlimen GeoJSON:', err));
}

export function highlightFeatureById(id) {
  const map = getMap();
  if (!map || !map.getSource('parlimen')) return;
  if (currentHighlightedId !== null && currentHighlightedId !== id) {
    try {
      map.setFeatureState(
        { source: 'parlimen', id: currentHighlightedId },
        { highlighted: false }
      );
    } catch {}
  }
  try {
    map.setFeatureState({ source: 'parlimen', id }, { highlighted: true });
    currentHighlightedId = id;
  } catch {}
}

export function addParlimenLayers(data) {
  const map = getMap();
  if (!map || !map.isStyleLoaded()) return;

  if (map.getSource('parlimen')) {
    try {
      map.getSource('parlimen').setData(data);
    } catch (e) {
      console.warn('setData failed', e);
    }
  } else {
    map.addSource('parlimen', { type: 'geojson', data });
  }

  if (!map.getLayer('parlimen-fill')) {
    map.addLayer({
      id: 'parlimen-fill',
      type: 'fill',
      source: 'parlimen',
      paint: {
        'fill-color': [
          'case',
          ['boolean', ['feature-state', 'highlighted'], false], '#FFD700',
          ['match', ['get', 'Parliament'],
            'SEPUTEH',           '#e6194B', // strong red
            'SEGAMBUT',          '#3cb44b', // green
            'BUKIT BINTANG',     '#4363d8', // blue
            'CHERAS',            '#f58231', // orange
            'KEPONG',            '#911eb4', // purple
            'LEMBAH PANTAI',     '#46f0f0', // cyan
            'TITIWANGSA',        '#f032e6', // magenta
            'BATU',              '#bcf60c', // lime
            'SETIAWANGSA',       '#fabebe', // light pink
            'WANGSA MAJU',       '#008080', // teal
            'BANDAR TUN RAZAK',  '#9A6324', // brown
            /* default */        '#ffe119'  // yellow
          ]
        ],
        'fill-opacity': [
          'case',
          ['boolean', ['feature-state', 'highlighted'], false], 0.2, 0.05
        ]
      }
    });
  }

  if (!map.getLayer('parlimen-outline')) {
    map.addLayer({
      id: 'parlimen-outline',
      type: 'line',
      source: 'parlimen',
      paint: {
        'line-color': [
          'match', ['get', 'Parliament'],
          'SEPUTEH', '#BF3000',
          'SEGAMBUT', '#1F4ACC',
          'BUKIT BINTANG', '#940D4C',
          'CHERAS', '#009640',
          'KEPONG', '#CCAB00',
          'LEMBAH PANTAI', '#0090A1',
          'TITIWANGSA', '#A100C7',
          'BATU', '#CC5700',
          'SETIAWANGSA', '#4DAA12',
          'WANGSA MAJU', '#8800CC',
          'BANDAR TUN RAZAK', '#8C1033',
          'orange'
        ],
        'line-width': 2.5
      }
    });
  }

  if (!parlimenHandlersAdded) {
    map.on('click', 'parlimen-fill', (e) => {
      // If a node / OTBR is under cursor, ignore parlimen click
      const clickableLayers = [
        'nodes-circle',       // network view nodes
        'lantern-circle',     // lantern view nodes
        'otbr-circle',        // network view OTBR
        'lantern-otbr-circle' // lantern view OTBR (if you use it)
      ].filter(id => map.getLayer(id));

      let nodeOrOtbr = [];
      if (clickableLayers.length) {
        nodeOrOtbr = map.queryRenderedFeatures(e.point, {
          layers: clickableLayers
        });
      }
      if (nodeOrOtbr.length > 0) return;

      const feature = e.features && e.features[0];
      if (!feature) return;
      const name = feature.properties?.Parliament || 'Unknown';
      if (currentPopup) currentPopup.remove();

      const id = feature.id;
      highlightFeatureById(id);

      let coords = feature.geometry?.coordinates;
      if (!coords) return;
      if (feature.geometry.type === 'MultiPolygon') coords = coords[0][0];
      else if (feature.geometry.type === 'Polygon') coords = coords[0];
      else return;

      const bounds = coords.reduce(
        (b, c) => b.extend([c[0], c[1]]),
        new mapboxgl.LngLatBounds(
          [coords[0][0], coords[0][1]],
          [coords[0][0], coords[0][1]]
        )
      );
      map.fitBounds(bounds, { padding: 40 });

      currentPopup = new mapboxgl.Popup()
        .setLngLat(e.lngLat)
        .setHTML(`<b>Parliament:</b> ${name}`)
        .addTo(map);

      document.querySelectorAll('.parlimen-item').forEach(el =>
        el.classList.remove('selected')
      );
      const li = [...document.querySelectorAll('.parlimen-item')]
        .find(x => x.textContent === name);
      if (li) li.classList.add('selected');
    });

    map.on('mouseenter', 'parlimen-fill', () => {
      map.getCanvas().style.cursor = 'pointer';
    });
    map.on('mouseleave', 'parlimen-fill', () => {
      map.getCanvas().style.cursor = '';
    });
    parlimenHandlersAdded = true;
  }
}

export function populateParlimenList(data) {
  const ul = document.getElementById('treeParlimen');
  if (!ul) return;
  ul.innerHTML = '';
  data.features.forEach(f => {
    const li = document.createElement('li');
    li.textContent = f.properties?.Parliament || 'Unknown';
    li.className = 'parlimen-item';
    li.addEventListener('click', e => {
      e.stopPropagation();
      const name = f.properties?.Parliament;
      if (!name) return;
      flyToParlimen(name);
    });
    ul.appendChild(li);
  });
}

export function flyToParlimen(name) {
  const map = getMap();
  if (!map || !parlimenData?.features || !map.getSource('parlimen')) return;
  const feature = parlimenData.features.find(f => f.properties?.Parliament === name);
  if (!feature) return;
  highlightFeatureById(feature.id);

  const geom = feature.geometry;
  if (!geom?.coordinates) return;
  let coords;
  if (geom.type === 'MultiPolygon') coords = geom.coordinates[0][0];
  else if (geom.type === 'Polygon') coords = geom.coordinates[0];
  else return;

  const bounds = coords.reduce(
    (b, c) => b.extend([c[0], c[1]]),
    new mapboxgl.LngLatBounds(
      [coords[0][0], coords[0][1]],
      [coords[0][0], coords[0][1]]
    )
  );
  map.fitBounds(bounds, { padding: 40 });

  if (currentPopup) currentPopup.remove();
  currentPopup = new mapboxgl.Popup()
    .setLngLat(bounds.getCenter())
    .setHTML(`<b>Parliament:</b> ${name}`)
    .addTo(map);

  document.querySelectorAll('.parlimen-item').forEach(el =>
    el.classList.remove('selected')
  );
  const li = [...document.querySelectorAll('.parlimen-item')]
    .find(x => x.textContent === name);
  if (li) li.classList.add('selected');
}
