// // s5-web/assets/js/components/utils/popup-lantern.js
// export function buildLanternPopupHTML(data) {
//   return `
//   <div class="lantern-popup">
//     <div class="lantern-popup-header">
//       <div>Lantern ID : <span>${data.lanternId || '-'}</span></div>
//       <div>EUI-64     : <span>${data.eui64 || '-'}</span></div>
//       <div>Pole ID    : <span>${data.poleId || '-'}</span></div>
//       <div>Group      : <span>${data.groupId || '-'}</span></div>
//       <div>Last Status: <span>${data.lastStatus || '-'}</span></div>
//     </div>

//     <div class="lantern-section-title">Real Time Data:</div>

//     <table class="lantern-table lantern-realtime">
//       <thead>
//         <tr>
//           <th>Voltage (V)</th>
//           <th>Current (A)</th>
//           <th>Dimming(%)</th>
//           <th>Power (W)</th>
//           <th>Power Factor</th>
//         </tr>
//       </thead>
//       <tbody>
//         <tr>
//           <td>${data.voltage ?? '-'}</td>
//           <td>${data.current ?? '-'}</td>
//           <td>${data.dimming ?? '-'}</td>
//           <td>${data.power ?? '-'}</td>
//           <td>${data.pf ?? '-'}</td>
//         </tr>
//       </tbody>
//     </table>

//     <div class="lantern-section-title">Time Profile:</div>

//     <table class="lantern-table lantern-profile">
//       <thead>
//         <tr>
//           <th>Profile</th>
//           <th>T ON</th>
//           <th>T1</th>
//           <th>T2</th>
//           <th>T3</th>
//           <th>T4</th>
//           <th>T5</th>
//           <th>T OFF</th>
//         </tr>
//       </thead>
//       <tbody>
//         <tr>
//           <td>${data.profileIndex ?? '-'}</td>
//           <td>${data.t_on || '-'}</td>
//           <td>${data.t1 || '-'}</td>
//           <td>${data.t2 || '-'}</td>
//           <td>${data.t3 || '-'}</td>
//           <td>${data.t4 || '-'}</td>
//           <td>${data.t5 || '-'}</td>
//           <td>${data.t_off || '-'}</td>
//         </tr>
//         <tr>
//           <td><strong>Dimming</strong></td>
//           <td>${data.d_on ?? '-'}</td>
//           <td>${data.d1 ?? '-'}</td>
//           <td>${data.d2 ?? '-'}</td>
//           <td>${data.d3 ?? '-'}</td>
//           <td>${data.d4 ?? '-'}</td>
//           <td>${data.d5 ?? '-'}</td>
//           <td>${data.d_off ?? '-'}</td>
//         </tr>
//       </tbody>
//     </table>

//     <div class="lantern-popup-footer">
//       <button
//         class="lantern-btn-change-profile"
//         data-eui64="${data.eui64 || ''}"
//         data-lantern-id="${data.lanternId || ''}"
//       >
//         Change Profile/Set<br/>Profile
//       </button>
//     </div>
//   </div>
//   `;
// }


// File: s5-web/assets/js/components/utils/popup-lantern.js

// function safeNum(value, digits = 2) {
//   const n = Number(value);
//   return Number.isFinite(n) ? n.toFixed(digits) : '-';
// }

// function statusColor(code) {
//   const c = String(code || '').toUpperCase();
//   switch (c) {
//     case 'H1':
//       return '#2563eb'; // blue (healthy heartbeat)
//     case 'H2':
//       return '#dc2626'; // red
//     case 'E1':
//     case 'E2':
//     case 'E3':
//     case 'E4':
//       return '#f97316'; // orange
//     case 'H3':
//     case 'H4':
//       return '#7c3aed'; // purple-ish
//     default:
//       return '#6b7280'; // gray
//   }
// }

// function lanternHealthColor(health) {
//   const h = String(health || '').toUpperCase();
//   if (h === 'HEALTHY') return '#16a34a';
//   if (h === 'FAULTY') return '#dc2626';
//   return '#6b7280';
// }

// function esc(str) {
//   if (str == null) return '';
//   return String(str)
//     .replace(/&/g, '&amp;')
//     .replace(/</g, '&lt;')
//     .replace(/>/g, '&gt;')
//     .replace(/"/g, '&quot;')
//     .replace(/'/g, '&#39;');
// }

// function gpsStatusLabel(fix) {
//   const n = Number(fix);
//   return n >= 1 ? "Good" : "No GPS";
// }

// function gpsStatusColor(fix) {
//   const n = Number(fix);
//   return n >= 1 ? "#16a34a" : "#dc2626"; // green / red
// }


// export function buildLanternPopupHTML(data) {
//   // Primary ID: prefer lanternId → eui64
//   const primaryId =
//     (data.lanternId && data.lanternId !== '-') ? data.lanternId :
//     (data.eui64 && data.eui64 !== '-') ? data.eui64 :
//     '-';

//   const nodeIdDisplay = data.nodeIdDisplay || data.nodeId || '-';
//   const eui64Display  = data.eui64 || '-';
//   const groupId       = data.groupId || '-';
//   const otbrId        = data.otbrId || '-';
//   const poleId        = data.poleId || '-';
//   const lanternHealth = data.lanternHealth || '-';
//   const lastStatus    = data.lastStatus || '-';

//   const lastSeenHuman = data.lastSeenHuman || lastStatus || '-';
//   const lastSeenExact = data.lastSeenExact || '';

//   const statusCode    = data.statusCode || data.ack_code || 'H1';
//   const statusDot     = statusColor(statusCode);
//   const healthColor   = lanternHealthColor(lanternHealth);

//   const gpsFix        = data.gps_timefix ?? 0;     
//   const gpsLabel      = gpsStatusLabel(gpsFix);    
//   const gpsColor      = gpsStatusColor(gpsFix);    

//   // Real-time numbers
//   const v  = safeNum(data.voltage, 2);
//   const i  = safeNum(data.current, 3);
//   const p  = safeNum(data.power, 2);
//   const pf = safeNum(data.pf, 2);
//   const dim =
//     data.dimming == null || data.dimming === '-' || data.dimming === ''
//       ? '-'
//       : `${data.dimming}%`;

//   const reportedTime = data.reportedTime || lastStatus || '-';

//   // Time profile fields (keep your original structure)
//   const profileIndex = data.profileIndex ?? '-';

//   const t_on  = data.t_on  || '-';
//   const t1    = data.t1    || '-';
//   const t2    = data.t2    || '-';
//   const t3    = data.t3    || '-';
//   const t4    = data.t4    || '-';
//   const t5    = data.t5    || '-';
//   const t_off = data.t_off || '-';

//   const d_on  = data.d_on  ?? '-';
//   const d1    = data.d1    ?? '-';
//   const d2    = data.d2    ?? '-';
//   const d3    = data.d3    ?? '-';
//   const d4    = data.d4    ?? '-';
//   const d5    = data.d5    ?? '-';
//   const d_off = data.d_off ?? '-';

//   return `
//   <div class="lantern-popup-card">
//     <!-- HEADER -->
//     <div class="lantern-popup-header">
//       <div class="lantern-popup-title">${esc(primaryId)}</div>
//       <!--div class="lantern-popup-status">
//         <span class="lantern-popup-status-dot" style="background:${statusDot}"></span>
//         <span>${esc(statusCode)}</span>
//       </div-->
//     </div>

//     <!-- META (keeps your IDs and status info) -->
//     <div class="lantern-popup-meta">
//       <div>Node ID: <strong>${esc(nodeIdDisplay)}</strong></div>
//       <div>EUI-64: <strong>${esc(eui64Display)}</strong></div>
//       <div>Group: <strong class="popup-group">${esc(groupId)}</strong></div>
//       <span data-eui64="${esc(data.eui64 || '')}" style="display:none;"></span>
//       <div>OTBR: <strong>${esc(otbrId)}</strong></div>
//       <div>Pole ID: <strong>${esc(poleId)}</strong></div>
//       <div>Lantern: <span class="lantern-popup-health" style="color:${healthColor}">${esc(lanternHealth)}</span></div>
//       <div>Last Status: <strong>${esc(lastSeenHuman)}</strong></div>
//       <div>GPS State:<strong style="color:${gpsColor}">${esc(gpsLabel)}</strong></div>
//     </div>

//     <!-- REAL-TIME SECTION (same content as before) -->
//     <div class="lantern-section-title">Real Time Data:</div>
//     <table class="lantern-popup-table lantern-realtime">
//       <thead>
//         <tr>
//           <th>Voltage (V)</th>
//           <th>Current (A)</th>
//           <!--th>Dimming (%)</th-->
//           <th>Power (W)</th>
//           <th>Power Factor</th>
//         </tr>
//       </thead>
//       <tbody>
//         <tr>
//           <td>${esc(v)}</td>
//           <td>${esc(i)}</td>
//           <td>${esc(p)}</td>
//           <td>${esc(pf)}</td>
//         </tr>
//       </tbody>
//     </table>

//     <!-- TIME PROFILE SECTION (your original table) -->
//     <div class="lantern-section-title">Time Profile:</div>
//     <table class="lantern-popup-table lantern-profile">
//       <thead>
//         <tr>
//           <th>Profile</th>
//           <th>T ON</th>
//           <th>T1</th>
//           <th>T2</th>
//           <th>T3</th>
//           <th>T4</th>
//           <th>T5</th>
//           <th>T OFF</th>
//         </tr>
//       </thead>
//       <tbody>
//         <tr>
//           <td>${esc(profileIndex)}</td>
//           <td>${esc(t_on)}</td>
//           <td>${esc(t1)}</td>
//           <td>${esc(t2)}</td>
//           <td>${esc(t3)}</td>
//           <td>${esc(t4)}</td>
//           <td>${esc(t5)}</td>
//           <td>${esc(t_off)}</td>
//         </tr>
//         <tr>
//           <td><strong>Dimming</strong></td>
//           <td>${esc(d_on)}</td>
//           <td>${esc(d1)}</td>
//           <td>${esc(d2)}</td>
//           <td>${esc(d3)}</td>
//           <td>${esc(d4)}</td>
//           <td>${esc(d5)}</td>
//           <td>${esc(d_off)}</td>
//         </tr>
//       </tbody>
//     </table>

//     <!-- FOOTER: last seen + button + time -->
//     <div class="lantern-popup-footer" style="display: flex; justify-content: space-between; align-items: center;">
//       <span>
//         Time: <strong>${esc(reportedTime)}</strong>
//       </span>
//       <button
//         class="lantern-popup-ctrl-btn lantern-btn-change-profile"
//         data-eui64="${esc(data.eui64 || '')}"
//         data-lantern-id="${esc(data.lanternId || '')}"
//         type="button"
//       >
//         Set Lantern ID
//       </button>
//     </div>

//   </div>
//   `;
// }

// File: s5-web/assets/js/components/utils/popup-lantern.js

function safeNum(value, digits = 2) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(digits) : '-';
}

function statusColor(code) {
  const c = String(code || '').toUpperCase();

  switch (c) {
    case 'H1':
      return '#2563eb'; // blue
    case 'H2':
      return '#dc2626'; // red
    case 'E1':
    case 'E2':
    case 'E3':
    case 'E4':
      return '#f97316'; // orange
    case 'H3':
    case 'H4':
      return '#7c3aed'; // purple
    case 'OFFLINE':
    case 'Offline':
      return '#6b7280';
    default:
      return '#6b7280';
  }
}

function lanternHealthColor(health) {
  const h = String(health || '').toUpperCase();

  if (h === 'HEALTHY') return '#16a34a';
  if (h === 'FAULTY') return '#dc2626';
  if (h === 'WARNING') return '#f59e0b';

  return '#6b7280';
}

function esc(str) {
  if (str == null) return '';

  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function gpsStatusLabel(fix) {
  const n = Number(fix);
  return n >= 1 ? 'Good' : 'No GPS';
}

function gpsStatusColor(fix) {
  const n = Number(fix);
  return n >= 1 ? '#16a34a' : '#dc2626';
}

function normalizeNodeClass(data) {
  const raw =
    data.nodeClass ||
    data.node_class ||
    data.nodeType ||
    data.node_type ||
    data.type ||
    '';

  const normalized = String(raw || '').trim().toUpperCase();

  if (
    normalized === 'NODE_OTBR' ||
    normalized === 'NODE-OTBR' ||
    normalized === 'NODE OTBR'
  ) {
    return 'NODE_OTBR';
  }

  if (
    normalized === 'R5_OTBR' ||
    normalized === 'R5-OTBR' ||
    normalized === 'R5 OTBR'
  ) {
    return 'R5_OTBR';
  }

  if (
    data.isNodeOtbr === true ||
    data.is_node_otbr === true ||
    data.otbr_type === 'NODE_OTBR'
  ) {
    return 'NODE_OTBR';
  }

  return 'NODE_FTD';
}

function nodeClassLabel(nodeClass) {
  switch (nodeClass) {
    case 'NODE_OTBR':
      return 'Node-OTBR';
    case 'R5_OTBR':
      return 'R5-OTBR';
    case 'NODE_FTD':
    default:
      return 'Node-FTD';
  }
}

function nodeClassColor(nodeClass) {
  switch (nodeClass) {
    case 'NODE_OTBR':
      return '#0ea5e9';
    case 'R5_OTBR':
      return '#10b981';
    case 'NODE_FTD':
    default:
      return '#334155';
  }
}

export function buildLanternPopupHTML(data = {}) {
  /*
   * Node-OTBR is intentionally treated like a lantern node in this popup.
   * It should display the same operational data as Node-FTD:
   * lantern status, energy, Vrms, Irms, PF, power, dimming, GPS, and profile info.
   */
  const nodeClass = normalizeNodeClass(data);
  const typeLabel = nodeClassLabel(nodeClass);
  const typeColor = nodeClassColor(nodeClass);

  // Primary ID: prefer lanternId -> eui64 -> nodeId
  const primaryId =
    data.lanternId && data.lanternId !== '-'
      ? data.lanternId
      : data.eui64 && data.eui64 !== '-'
        ? data.eui64
        : data.nodeIdDisplay || data.nodeId || '-';

  const nodeIdDisplay = data.nodeIdDisplay || data.nodeId || '-';
  const eui64Display = data.eui64 || '-';
  const groupId = data.groupId || '-';
  const parlimen = data.parlimen || '-';
  const otbrId = data.otbrId || '-';
  const poleId = data.poleId || '-';
  const armSlot = data.armSlot || data.arm_slot || '-';

  const lanternHealth = data.lanternHealth || data.lantern_status || '-';
  const lastStatus = data.lastStatus || data.status || data.ack_code || '-';

  const lastSeenHuman = data.lastSeenHuman || lastStatus || '-';
  const lastSeenExact = data.lastSeenExact || '';

  const statusCode = data.statusCode || data.ack_code || data.status || 'H1';
  const statusDot = statusColor(statusCode);
  const healthColor = lanternHealthColor(lanternHealth);

  const gpsFix = data.gps_timefix ?? data.gpsFix ?? 0;
  const gpsLabel = data.gpsState || data.gps_state || gpsStatusLabel(gpsFix);
  const gpsColor = gpsStatusColor(gpsFix);

  // Real-time electrical values
  const v = safeNum(data.voltage ?? data.vrms, 2);
  const i = safeNum(data.current ?? data.irms, 3);
  const p = safeNum(data.power ?? data.pwr ?? data.powerW, 2);
  const pf = safeNum(data.pf, 2);
  const lampState = data.lampState || data.lamp_state || '-';
  const faultReason = data.faultReason || data.lantern_fault_reason || null;
  const daylightBurner = data.daylightBurner === true || data.is_daylight_burner === true || data.daylightBurner === 'true';
  const expectedLampOn = data.expectedLampOn ?? data.expected_lamp_on;
  const mainsAvailable = data.mainsAvailable ?? data.mains_available;
  const expectedLabel = expectedLampOn === true ? 'ON' : (expectedLampOn === false ? 'OFF' : '-');
  const mainsLabel = mainsAvailable === true ? 'Available' : (mainsAvailable === false ? 'Unavailable' : '-');
  const operationalDetail = daylightBurner
    ? 'daylight_burner'
    : (faultReason || '-');
  const faultCode = data.lantern_fault_code || '-';
  const faultLabel = data.lantern_fault_label || '-';
  const faultStatus = data.lantern_fault_status || 'NORMAL';
  const availabilityStatus = data.availability_status || '-';
  const expectedPwm = data.lantern_expected_pwm ?? '-';
  const actualState = data.lantern_actual_state || lampState;
  const mainsStatus = data.mains_status || '-';
  const powerLossStatus = data.power_loss_status || 'NORMAL';
  const powerLossReason = data.power_loss_reason || '-';
  const blackoutStatus = data.blackout_status || 'NORMAL';
  const blackoutIncidentId = data.blackout_incident_id || '-';

  const dimRaw =
    data.dimming ??
    data.brightness ??
    data.dim ??
    null;

  const dim =
    dimRaw == null || dimRaw === '-' || dimRaw === ''
      ? '-'
      : `${dimRaw}%`;

  const reportedTime =
    data.reportedTime ||
    data.reported_time ||
    data.time_stamp ||
    data.timestamp ||
    lastStatus ||
    '-';

  // Time profile fields
  const profileIndex =
    data.profileIndex ??
    data.active_profile ??
    data.profile_id ??
    '-';

  const t_on = data.t_on || '-';
  const t1 = data.t1 || '-';
  const t2 = data.t2 || '-';
  const t3 = data.t3 || '-';
  const t4 = data.t4 || '-';
  const t5 = data.t5 || '-';
  const t_off = data.t_off || '-';

  const d_on = data.d_on ?? '-';
  const d1 = data.d1 ?? '-';
  const d2 = data.d2 ?? '-';
  const d3 = data.d3 ?? '-';
  const d4 = data.d4 ?? '-';
  const d5 = data.d5 ?? '-';
  const d_off = data.d_off ?? '-';

  return `
  <div class="lantern-popup-card">
    <!-- HEADER -->
    <div class="lantern-popup-header">
      <div>
        <div class="lantern-popup-title">${esc(primaryId)}</div>
        <div class="lantern-popup-type-row">
          <span class="lantern-popup-type-chip" style="color:${typeColor}">
            ${esc(typeLabel)}
          </span>
        </div>
      </div>

      <div class="lantern-popup-status">
        <span class="lantern-popup-status-dot" style="background:${statusDot}"></span>
        <span>${esc(statusCode)}</span>
      </div>
    </div>

    <!-- META -->
    <div class="lantern-popup-section">
    <div class="lantern-popup-meta">
      <div>Type: <strong style="color:${typeColor}">${esc(typeLabel)}</strong></div>
      <div>Node ID: <strong>${esc(nodeIdDisplay)}</strong></div>
      <div>EUI-64: <strong>${esc(eui64Display)}</strong></div>
      <div>Parlimen: <strong>${esc(parlimen)}</strong></div>
      <div>Group: <strong class="popup-group">${esc(groupId)}</strong></div>

      <span data-eui64="${esc(data.eui64 || '')}" style="display:none;"></span>

      <div>OTBR: <strong>${esc(otbrId)}</strong></div>
      <div>Pole ID: <strong>${esc(poleId)}</strong></div>
      <div>Arm: <strong>${esc(armSlot)}</strong></div>
      <div>Lantern ID: <strong>${esc(data.lanternId || '-')}</strong></div>
      <div>Node Class: <strong>${esc(typeLabel)}</strong></div>
      <div>
        Lantern:
        <span class="lantern-popup-health" style="color:${healthColor}">
          ${esc(lanternHealth)}
        </span>
      </div>
      <div>
        Last Status:
        <strong title="${esc(lastSeenExact)}">${esc(lastSeenHuman)}</strong>
      </div>
      <div>
        GPS State:
        <strong style="color:${gpsColor}">${esc(gpsLabel)}</strong>
      </div>
      <div>Measured Lamp: <strong>${esc(String(lampState).toUpperCase())}</strong></div>
      <div>Expected: <strong>${esc(expectedLabel)}</strong></div>
      <div>Expected PWM: <strong>${esc(expectedPwm)}${expectedPwm === '-' ? '' : '%'}</strong></div>
      <div>Actual State: <strong>${esc(actualState)}</strong></div>
      <div>Availability: <strong>${esc(availabilityStatus)}</strong></div>
      <div>Mains Status: <strong>${esc(mainsStatus)}</strong></div>
      <div>Power Loss: <strong>${esc(powerLossStatus)}</strong></div>
      <div>Power Loss Reason: <strong>${esc(powerLossReason)}</strong></div>
      <div>Blackout: <strong>${esc(blackoutStatus)}</strong></div>
      <div>Blackout Incident: <strong>${esc(blackoutIncidentId)}</strong></div>
      <div>Fault: <strong>${esc(faultCode)} ${esc(faultLabel)}</strong></div>
      <div>Fault Status: <strong>${esc(faultStatus)}</strong></div>
      <div>Mains: <strong>${esc(mainsLabel)}</strong></div>
      <div>Reason: <strong>${esc(operationalDetail)}</strong></div>
    </div>
    </div>

    <!-- REAL-TIME SECTION -->
    <div class="lantern-popup-section">
    <div class="lantern-section-title">Real Time Data:</div>
    <div class="lantern-popup-table-wrap">
    <table class="lantern-popup-table lantern-realtime">
      <thead>
        <tr>
          <th>Voltage (V)</th>
          <th>Current (A)</th>
          <th>Power (W)</th>
          <th>Power Factor</th>
          <th>Dimming</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>${esc(v)}</td>
          <td>${esc(i)}</td>
          <td>${esc(p)}</td>
          <td>${esc(pf)}</td>
          <td>${esc(dim)}</td>
        </tr>
      </tbody>
    </table>
    </div>
    </div>

    <!-- TIME PROFILE SECTION -->
    <div class="lantern-popup-section">
    <div class="lantern-section-title">Time Profile: <span data-popup-profile-index>${esc(profileIndex)}</span></div>
    <div data-popup-profile-meta></div>
    <div class="lantern-popup-table-wrap" data-popup-profile-table>
    <table class="lantern-popup-table lantern-profile">
      <thead>
        <tr>
          <th>Profile</th>
          <th>T ON</th>
          <th>T1</th>
          <th>T2</th>
          <th>T3</th>
          <th>T4</th>
          <th>T5</th>
          <th>T OFF</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>${esc(profileIndex)}</td>
          <td>${esc(t_on)}</td>
          <td>${esc(t1)}</td>
          <td>${esc(t2)}</td>
          <td>${esc(t3)}</td>
          <td>${esc(t4)}</td>
          <td>${esc(t5)}</td>
          <td>${esc(t_off)}</td>
        </tr>
        <tr>
          <td><strong>Dimming</strong></td>
          <td>${esc(d_on)}</td>
          <td>${esc(d1)}</td>
          <td>${esc(d2)}</td>
          <td>${esc(d3)}</td>
          <td>${esc(d4)}</td>
          <td>${esc(d5)}</td>
          <td>${esc(d_off)}</td>
        </tr>
      </tbody>
    </table>
    </div>
    </div>

    <!-- FOOTER -->
    <div class="lantern-popup-footer">
      <span>
        Time: <strong>${esc(reportedTime)}</strong>
      </span>

      <button
        class="lantern-popup-ctrl-btn lantern-btn-change-profile"
        data-eui64="${esc(data.eui64 || '')}"
        data-lantern-id="${esc(data.lanternId || '')}"
        data-node-class="${esc(nodeClass)}"
        data-otbr-id="${esc(data.otbrId || '')}"
        data-lat="${esc(data.lat ?? '')}"
        data-lon="${esc(data.lon ?? '')}"
        type="button"
      >
        Set Lantern ID
      </button>
      <a
        class="lantern-popup-ctrl-btn lantern-popup-edit-profile"
        href="#/time-profile?${data.lanternId && data.lanternId !== '-' ? `lantern_id=${encodeURIComponent(data.lanternId)}` : `eui64=${encodeURIComponent(data.eui64 || '')}`}"
      >
        Edit Profile
      </a>
    </div>
  </div>
  `;
}
