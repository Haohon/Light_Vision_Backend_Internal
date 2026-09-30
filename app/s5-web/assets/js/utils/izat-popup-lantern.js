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
//       <div>Group: <strong>${esc(groupId)}</strong></div>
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
//     <div class="lantern-popup-footer">
//       <span>
//         <!--button
//           class="lantern-popup-ctrl-btn lantern-btn-change-profile"
//           data-eui64="${esc(data.eui64 || '')}"
//           data-lantern-id="${esc(data.lanternId || '')}"
//           type="button"
//         >
//           Change Profile/Set<br/>Profile
//         </button-->
//         &nbsp; Time: <strong>${esc(reportedTime)}</strong>
//       </span>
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
      return '#7c3aed'; // purple-ish
    default:
      return '#6b7280'; // gray
  }
}

function lanternHealthColor(health) {
  const h = String(health || '').toUpperCase();
  if (h === 'HEALTHY') return '#16a34a';
  if (h === 'FAULTY') return '#dc2626';
  return '#6b7280';
}

function lanternWarningLabel(warning) {
  const w = String(warning || '').toUpperCase();
  if (w === 'LOW_VOLTAGE') return 'Low Voltage';
  if (w === 'HIGH_VOLTAGE') return 'High Voltage';
  return '-';
}

function lanternWarningColor(warning) {
  const w = String(warning || '').toUpperCase();
  if (w === 'LOW_VOLTAGE') return '#f59e0b';  // amber
  if (w === 'HIGH_VOLTAGE') return '#ea580c'; // orange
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

export function buildLanternPopupHTML(data) {
  const primaryId =
    (data.lanternId && data.lanternId !== '-') ? data.lanternId :
    (data.eui64 && data.eui64 !== '-') ? data.eui64 :
    '-';

  const nodeIdDisplay  = data.nodeIdDisplay || data.nodeId || '-';
  const eui64Display   = data.eui64 || '-';
  const groupId        = data.groupId || '-';
  const otbrId         = data.otbrId || '-';
  const poleId         = data.poleId || '-';
  const lanternHealth  = data.lanternHealth || '-';
  const lanternWarningRaw = data.lanternWarning || data.lantern_warning || null;
  const lanternWarning = lanternWarningLabel(lanternWarningRaw);
  const warningColor   = lanternWarningColor(lanternWarningRaw);

  const lastStatus     = data.lastStatus || '-';
  const lastSeenHuman  = data.lastSeenHuman || lastStatus || '-';

  const statusCode     = data.statusCode || data.ack_code || 'H1';
  const healthColor    = lanternHealthColor(lanternHealth);

  const gpsFix         = data.gps_timefix ?? 0;
  const gpsLabel       = gpsStatusLabel(gpsFix);
  const gpsColor       = gpsStatusColor(gpsFix);

  const v  = safeNum(data.voltage, 2);
  const i  = safeNum(data.current, 3);
  const p  = safeNum(data.power, 2);
  const pf = safeNum(data.pf, 2);

  const reportedTime = data.reportedTime || lastStatus || '-';

  const profileIndex = data.profileIndex ?? '-';

  const t_on  = data.t_on  || '-';
  const t1    = data.t1    || '-';
  const t2    = data.t2    || '-';
  const t3    = data.t3    || '-';
  const t4    = data.t4    || '-';
  const t5    = data.t5    || '-';
  const t_off = data.t_off || '-';

  const d_on  = data.d_on  ?? '-';
  const d1    = data.d1    ?? '-';
  const d2    = data.d2    ?? '-';
  const d3    = data.d3    ?? '-';
  const d4    = data.d4    ?? '-';
  const d5    = data.d5    ?? '-';
  const d_off = data.d_off ?? '-';

  return `
  <div class="lantern-popup-card">
    <div class="lantern-popup-header">
      <div class="lantern-popup-title">${esc(primaryId)}</div>
    </div>

    <div class="lantern-popup-meta">
      <div>Node ID: <strong>${esc(nodeIdDisplay)}</strong></div>
      <div>EUI-64: <strong>${esc(eui64Display)}</strong></div>
      <div>Group: <strong>${esc(groupId)}</strong></div>
      <div>OTBR: <strong>${esc(otbrId)}</strong></div>
      <div>Pole ID: <strong>${esc(poleId)}</strong></div>
      <div>Lantern: <span class="lantern-popup-health" style="color:${healthColor}">${esc(lanternHealth)}</span></div>
      ${
        lanternWarningRaw
          ? `<div>Warning: <strong style="color:${warningColor}">${esc(lanternWarning)}</strong></div>`
          : ''
      }
      <div>Last Status: <strong>${esc(lastSeenHuman)}</strong></div>
      <div>Status Code: <strong>${esc(statusCode)}</strong></div>
      <div>GPS State: <strong style="color:${gpsColor}">${esc(gpsLabel)}</strong></div>
    </div>

    <div class="lantern-section-title">Real Time Data:</div>
    <table class="lantern-popup-table lantern-realtime">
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
          <td>${esc(v)}</td>
          <td>${esc(i)}</td>
          <td>${esc(p)}</td>
          <td>${esc(pf)}</td>
        </tr>
      </tbody>
    </table>

    <div class="lantern-section-title">Time Profile:</div>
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

    <div class="lantern-popup-footer">
      <span>&nbsp; Time: <strong>${esc(reportedTime)}</strong></span>
    </div>
  </div>
  `;
}