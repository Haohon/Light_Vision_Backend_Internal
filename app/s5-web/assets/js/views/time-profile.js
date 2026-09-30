// // s5-web/assets/js/views/time-profile.js
// import { getApiBase } from '../config.js';
// const API_BASE = getApiBase();

// import { initGroupTarget } from './group-lantern.js';

// const ENDPOINTS = {
//   DEVICES: `${API_BASE}/api/devices`,
//   OTBR_PRIMARY: `${API_BASE}/api/otbr`,
//   OTBR_LEGACY: `${API_BASE}/api/otbr/list`,
// };

// export function viewTimeProfile() {
//   return `
//   <style>
//     :root {
//       --tp-bg: #f3f4f6;
//       --tp-card-bg: #ffffff;
//       --tp-border: #e5e7eb;
//       --tp-accent: #265d73;
//       --tp-accent-soft: #e0f2fe;
//       --tp-danger: #c0392b;
//       --tp-success: #15803d;
//       --tp-text-main: #111827;
//       --tp-text-sub: #6b7280;
//       --tp-radius-lg: 16px;
//       --tp-radius-md: 10px;
//       --tp-shadow-soft: 0 8px 24px rgba(15, 23, 42, 0.08);
//     }

    
//     /* =================== Container =================== */
//     .timeprofile-container {
//       max-width: 1400px;
//       width: 100%;
//       margin: 24px auto;
//       padding: 24px 28px 32px;
//       background: var(--tp-bg);
//       border-radius: var(--tp-radius-lg);
//       border: 1px solid var(--tp-border);
//       box-shadow: var(--tp-shadow-soft);
//       font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
//       color: var(--tp-text-main);
//       position: relative;
//       transition: transform 0.35s ease;
//     }

//     /* Shift container when sidebar open */
//     .timeprofile-container.sidebar-open {
//       transform: translateX(-420px);
//     }

//     /* =================== Sidebar =================== */
//     .sidebar {
//     position: absolute;
//     top: 0;
//     right: 0;
//     height: 100%;
//     width: 380px; /* slightly smaller than container width */
//     background: #fff;

//     /* Rounded corners only on left side */
//     border-top-left-radius: 16px;
//     border-bottom-left-radius: 16px;

//     /* Remove sharp edge on attachment side */
//     border-left: 1px solid #ddd; 

//     padding: 20px;
//     box-sizing: border-box;

//     transform: translateX(320px); /* hidden by default, slides out */
//     opacity: 0;
//     transition: transform 0.35s ease, opacity 0.2s ease;
//     z-index: 2; /* below container header if needed */
//   }

//     .sidebar.show {
//       transform: translateX(0);
//       opacity: 1;
//     }

//     .sidebar-header {
//       display: flex;
//       align-items: center;
//       justify-content: space-between;
//       margin-bottom: 12px;
//     }

//     .sidebar-header h4 {
//       margin: 0;
//       font-size: 14px;
//       font-weight: 600;
//     }

//     .sidebar-close {
//       border: none;
//       background: transparent;
//       font-size: 18px;
//       cursor: pointer;
//       padding: 2px 6px;
//       color: #555;
//     }

//     .sidebar-close:hover {
//       color: #000;
//     }

//     .sidebar table {
//       width: 100%;
//       border-collapse: collapse;
//       font-size: 14px;
//     }

//     .sidebar table th,
//     .sidebar table td {
//       border-bottom: 1px solid #e5e7eb;
//       padding: 8px 10px;
//       text-align: left;
//     }

//     .sidebar table th {
//       background-color: #f3f4f6;
//       font-weight: 600;
//       color: #374151;
//       font-size: 13px;
//     }

//     .sidebar table tr:hover {
//       background-color: #eef2ff;
//       cursor: pointer;
//     }

//     .sidebar table tr.highlight {
//       background-color: #fef3c7; /* highlight selected lantern */
//     }

//     /* Scrollbar */
//     .sidebar::-webkit-scrollbar {
//       width: 8px;
//     }
//     .sidebar::-webkit-scrollbar-thumb {
//       background-color: rgba(79, 70, 229, 0.5);
//       border-radius: 4px;
//     }

//     .tp-header {
//       display: flex;
//       justify-content: space-between;
//       align-items: flex-start;
//       margin-bottom: 20px;
//       gap: 16px;
//     }

//     .tp-title {
//       font-size: 22px;
//       font-weight: 600;
//       margin: 0 0 4px;
//       color: var(--tp-text-main);
//       display: inline-flex;
//       align-items: center;
//       gap: 6px;
//     }

//     .tp-title span.tp-title-icon {
//       font-size: 20px;
//     }

//     .tp-subtitle {
//       margin: 0;
//       font-size: 12px;
//       color: var(--tp-text-sub);
//     }

//     .tp-badge {
//       font-size: 11px;
//       padding: 4px 10px;
//       border-radius: 999px;
//       background: var(--tp-accent-soft);
//       color: var(--tp-accent);
//       border: 1px solid rgba(38, 93, 115, 0.25);
//       white-space: nowrap;
//       display: inline-flex;
//       align-items: center;
//       gap: 6px;
//     }

//     .tp-badge-icon {
//       font-size: 13px;
//     }

//     .tp-section-title {
//       font-size: 15px;
//       font-weight: 600;
//       margin: 0 0 6px;
//       color: #111827;
//       display: inline-flex;
//       align-items: center;
//       gap: 6px;
//     }

//     .tp-section-title .tp-section-icon {
//       font-size: 14px;
//     }

//     .tp-section-subtitle {
//       font-size: 12px;
//       color: var(--tp-text-sub);
//       margin: 0 0 14px;
//     }

//     .timeprofile-container.sidebar-open {
//       transform: translateX(-120px); /* 👈 subtle shift */
//     }


//     label {
//       font-size: 12px;
//       font-weight: 500;
//       display: block;
//       margin-bottom: 4px;
//       color: #374151;
//     }

//     select,
//     input {
//       width: 100%;
//       padding: 7px 10px;
//       border-radius: 8px;
//       border: 1px solid #d1d5db;
//       box-sizing: border-box;
//       font-size: 13px;
//       background: #ffffff;
//       transition: border-color 0.15s ease, box-shadow 0.15s ease;
//     }

//     select:focus,
//     input:focus {
//       outline: none;
//       border-color: var(--tp-accent);
//       box-shadow: 0 0 0 1px rgba(38, 93, 115, 0.2);
//     }

//     button {
//       background: var(--tp-accent);
//       color: #fff;
//       padding: 7px 14px;
//       border: none;
//       border-radius: 999px;
//       cursor: pointer;
//       font-size: 13px;
//       font-weight: 500;
//       display: inline-flex;
//       align-items: center;
//       justify-content: center;
//       gap: 6px;
//       transition: background 0.15s ease, box-shadow 0.15s ease,
//         transform 0.05s ease;
//       white-space: nowrap;
//     }

//     button:hover {
//       background: #1f4a5e;
//       box-shadow: 0 4px 10px rgba(15, 23, 42, 0.15);
//     }

//     button:active {
//       transform: translateY(1px);
//       box-shadow: none;
//     }

//     .btn-ghost {
//       background: transparent;
//       color: #374151;
//       border-radius: 999px;
//       border: 1px solid #d1d5db;
//       padding: 6px 12px;
//       box-shadow: none;
//     }

//     .btn-ghost:hover {
//       background: #f3f4f6;
//       box-shadow: none;
//     }

//     .btn-secondary {
//       background: #4b5563;
//     }

//     .btn-secondary:hover {
//       background: #374151;
//     }

//     .button-row {
//       display: flex;
//       gap: 8px;
//       flex-wrap: wrap;
//       margin-top: 12px;
//     }

//     /* Card layout */
//     .card-section {
//       background: var(--tp-card-bg);
//       border-radius: var(--tp-radius-md);
//       border: 1px solid var(--tp-border);
//       padding: 16px 18px 18px;
//       margin-bottom: 18px;
//       box-shadow: 0 4px 14px rgba(15, 23, 42, 0.04);
//     }

//     .card-section + .card-section {
//       margin-top: 16px;
//     }

//     .tp-grid-2 {
//       display: grid;
//       grid-template-columns: repeat(2, minmax(0, 1fr));
//       gap: 18px;
//       margin-top: 4px;
//     }

//     .side-card {
//       min-width: 0;
//     }

//     .center-card {
//       margin-top: 12px;
//     }

//     /* Target row */
//     .target-row {
//       display: grid;
//       grid-template-columns: repeat(3, minmax(0, 1fr));
//       gap: 14px;
//       align-items: end;
//     }

//     .target-field {
//       min-width: 0;
//     }

//     .small-note {
//       font-size: 11px;
//       color: var(--tp-text-sub);
//       margin-top: 6px;
//     }

//     .small-note strong {
//       color: #4b5563;
//     }

//     /* Schedule mode chips */
//     .schedule-mode-inline {
//       display: inline-flex;
//       gap: 8px;
//       margin-top: 4px;
//       margin-bottom: 10px;
//     }

//     .schedule-chip {
//       display: inline-flex;
//       align-items: center;
//       cursor: pointer;
//     }

//     /* hide native radio but keep it accessible */
//     .schedule-chip input[type="radio"] {
//       position: absolute;
//       opacity: 0;
//       pointer-events: none;
//     }

//     .chip-label {
//       display: inline-flex;
//       align-items: center;
//       gap: 6px;
//       padding: 5px 10px;
//       border-radius: 999px;
//       border: 1px solid #d1d5db;
//       font-size: 12px;
//       color: #374151;
//       background: #ffffff;
//       transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
//     }

//     /* hover state */
//     .schedule-chip:hover .chip-label {
//       border-color: #9ca3af;
//     }

//     /* selected state */
//     .schedule-chip input[type="radio"]:checked + .chip-label {
//       background: var(--tp-accent);
//       border-color: var(--tp-accent);
//       color: #ffffff;
//     }


//     /* Tables */
//     table {
//       width: 100%;
//       border-collapse: collapse;
//       margin-top: 12px;
//       font-size: 12px;
//     }

//     thead {
//       background: #f3f4f6;
//     }

//     th,
//     td {
//       padding: 7px 8px;
//       border: 1px solid #e5e7eb;
//       text-align: center;
//     }

//     th {
//       font-weight: 600;
//       color: #374151;
//       white-space: nowrap;
//     }

//     tbody tr:nth-child(even) {
//       background: #fafafa;
//     }

//     /* Schedule status rows */
//     .schedule-sent {
//       background-color: #ecfdf3;
//     }

//     .schedule-failed {
//       background-color: #fef2f2;
//     }

//     .schedule-blink {
//       animation: blink-bg 0.5s alternate 6;
//     }

//     @keyframes blink-bg {
//       from {
//         background-color: #fef9c3;
//       }
//       to {
//         background-color: #ffffff;
//       }
//     }

//     /* Brightness form + actions */
//     .stage-actions-row {
//       display: flex;
//       justify-content: space-between;
//       align-items: center;
//       margin-top: 12px;
//       gap: 12px;
//       flex-wrap: wrap;
//     }

//     .pager-controls {
//       display: inline-flex;
//       align-items: center;
//       gap: 8px;
//       font-size: 12px;
//       color: var(--tp-text-sub);
//     }

//     .pager-controls button {
//       padding-inline: 10px;
//     }

//     .stage-action-buttons {
//       display: inline-flex;
//       gap: 8px;
//       flex-wrap: wrap;
//     }

//     .chart-container {
//       width: 100%;
//       height: 300px;
//       margin-top: 20px;
//       background: #f9fafb;
//       border-radius: 12px;
//       border: 1px solid #e5e7eb;
//       padding: 10px;
//       box-sizing: border-box;
//     }

//     /* Toast */
//     #toast {
//       position: fixed;
//       bottom: 18px;
//       right: 18px;
//       padding: 10px 14px;
//       border-radius: 999px;
//       color: #fff;
//       background: var(--tp-success);
//       display: none;
//       z-index: 9999;
//       font-size: 12px;
//       box-shadow: 0 8px 20px rgba(15, 23, 42, 0.25);
//     }

//     /* Lantern row */
//     .lantern-context-row {
//       width: 100%;
//     }

//     .row-pair {
//       display: flex;
//       align-items: flex-start;
//       gap: 32px;
//       margin-bottom: 12px;
//     }

//     .lantern-id-block,
//     .target-block {
//       flex: 1;
//       display: flex;
//       flex-direction: column;
//     }

//     .lantern-input {
//       width: 100%;
//       padding: 8px 12px;
//       border-radius: 8px;
//       border: 1px solid #d1d5db;
//     }

//     .button-row {
//       margin-top: 4px;
//     }

//     .lantern-set-btn {
//       padding: 8px 18px;
//       border-radius: 999px;
//       border: none;
//       background: #265d73;
//       color: #fff;
//       cursor: pointer;
//       font-weight: 500;
//     }

//     .lantern-flex-row {
//       display: flex;
//       gap: 32px;
//       align-items: flex-start;
//       margin-top: 12px;
//       flex-wrap: wrap;
//     }

//     /* only the inner cards of this row flex */
//     .lantern-flex-row > .card-section {
//       flex: 1;
//       min-width: 320px;
//       margin-top: 0;
//     }

//     /* For the right card spacing */
//     .target-field select {
//       width: 100%;
//       padding: 8px 12px;
//       border-radius: 8px;
//       border: 1px solid #d1d5db;
//     }

//     @media (max-width: 1024px) {
//       .tp-grid-2 {
//         grid-template-columns: 1fr;
//       }

//       .target-row {
//         grid-template-columns: 1fr;
//       }

//       .timeprofile-container {
//         padding: 20px 14px 24px;
//       }

//       .lantern-flex-row {
//         flex-direction: column;
//       }
//     }

//     @media (max-width: 600px) {
//       .tp-header {
//         flex-direction: column;
//         align-items: flex-start;
//       }

//       .tp-title {
//         font-size: 18px;
//       }
//     }

//     .schedule-modes {
//       display: inline-flex;
//       flex-wrap: wrap;
//       gap: 8px;
//       margin-top: 4px;
//       margin-bottom: 12px;
//       background: #f9fafb;
//       padding: 4px;
//       border-radius: 999px;
//       border: 1px solid #e5e7eb;
//     }
//     .schedule-modes label {
//       display: inline-flex;
//       align-items: center;
//       padding: 4px 10px;
//       border-radius: 999px;
//       cursor: pointer;
//     }

//     .scene-content {
//   position: relative;
//   z-index: 2;
// }


// </style>


// <div class="scene-wrapper">
//   <div class="scene-content">

//     <div class="timeprofile-container">
//       <!-- Header -->
//       <div class="tp-header">
//         <div>
//           <h2 id="tp-title" class="tp-title">
//             <span class="tp-title-icon" aria-hidden="true"></span>
//             <span>Scene Management</span>
//           </h2>
//           <p id="lanternMetaInfo" class="tp-subtitle">
//             Manage lantern brightness schedules, bind profiles to lanterns, and control active profiles.
//           </p>
//         </div>
//       </div>

//       <!-- Lantern Binding + Target Selection -->
//       <section class="card-section center-card">
//         <h3 class="tp-section-title">Lantern Binding</h3>

//         <div class="lantern-flex-row">

//           <!-- LEFT: Single Lantern -->
//           <section class="card-section side-card">
//             <h4 class="tp-section-subtitle">Single Lantern</h4>

//             <div class="lantern-context-row">
//               <div class="row-pair">
//                 <div class="lantern-id-block">
//                   <label for="lantern_context_id">Lantern ID</label>
//                   <input
//                     id="lantern_context_id"
//                     placeholder="e.g. JRB3-01-A"
//                     class="lantern-input"
//                   />
//                 </div>

//                 <div class="target-block">
//                   <label for="target_value">EUI64</label>
//                   <input
//                     id="target_value"
//                     placeholder="EUI64 will appear here"
//                     class="lantern-input"
//                     readonly
//                   />
//                 </div>
//               </div>

//               <div class="button-row">
//                 <button id="lanternContextBtn" class="lantern-set-btn">
//                   Set Lantern
//                 </button>
//               </div>
//             </div>
//           </section>

//           <!-- RIGHT: Group Lantern -->
//             <section class="card-section side-card">
//               <h4 class="tp-section-subtitle">Group Lantern</h4>

//               <div class="target-row">
//                 <label for="group_target_value">Target (Group ID)</label>
//                 <input id="group_target_value"placeholder="e.g. JRB3-A" class="lantern-input"/>
//                 <input type="hidden" id="cmd_target_type" value="" />
//                 <input type="hidden" id="cmd_target_value" value="" />

//               </div>

//               <div class="button-row">
//                 <button id="groupTargetBtn" class="lantern-set-btn">
//                   Set Target
//                 </button>
//               </div>

              
              
//             </section>

//         </div>
//       </section>



//     <!-- Schedulers row -->
//     <div class="tp-grid-2">
//       <!-- Time Profile Scheduler -->
//       <section class="card-section side-card">
//         <h3 class="tp-section-title"><span class="tp-section-icon" aria-hidden="true"></span><span>Schedule Time Profile Table</span></h3>
//         <p class="tp-section-subtitle">
//           Configure when to push profile tables to nodes/groups, including single or full-set distribution.
//         </p>

//         <label>Schedule Mode</label>
//         <div class="schedule-mode-inline" id="schedule_mode_group">
//           <label class="schedule-chip" title="Send only the selected profile index">
//             <input type="radio" name="schedule_scope" value="single" checked />
//             <span class="chip-label">
//               <span aria-hidden="true"></span>
//               <span>Single Profile</span>
//             </span>
//           </label>

//           <label class="schedule-chip" title="Send all profiles (p0 - p5) in sequence">
//             <input type="radio" name="schedule_scope" value="full_set" />
//             <span class="chip-label">
//               <span aria-hidden="true"></span>
//               <span>Full Set (p0 - p5)</span>
//             </span>
//           </label>
//         </div>

//         <label for="schedule_profile">Profile (for Single Mode)</label>
//         <select id="schedule_profile" title="Which profile index to schedule in Single mode">
//           <option value="0">Profile 0</option>
//           <option value="1">Profile 1</option>
//           <option value="2">Profile 2</option>
//           <option value="3">Profile 3</option>
//           <option value="4">Profile 4</option>
//           <option value="5">Profile 5</option>
//         </select>

//         <label for="schedule_time">Activation Time</label>
//         <input
//           type="datetime-local"
//           id="schedule_time"
//           title="Local date/time when the server should start pushing this profile"
//         />

//         <label for="schedule_gap">Send Gap (seconds)</label>
//         <select id="schedule_gap" title="Delay between sending to each node/group member">
//           <option value="5">5 seconds</option>
//           <option value="10">10 seconds</option>
//           <option value="15">15 seconds</option>
//           <option value="30">30 seconds</option>
//         </select>

//         <p class="small-note">
//           <strong>Tip:</strong> Use a bigger gap (10–30&nbsp;s) for large groups to avoid congestion.
//         </p>

//         <div class="button-row" style="justify-content: flex-end; margin-top: 14px;">
//           <button id="scheduleBtn" title="Create a schedule entry in the server">
//             <span aria-hidden="true"></span>
//             <span>Schedule</span>
//           </button>
//         </div>

//         <h3 class="tp-section-title" style="margin-top: 18px;">
//           <span class="tp-section-icon" aria-hidden="true"></span>
//           <span>Upcoming Time Profile Activations</span>
//         </h3>
//         <p class="small-note">
//           Rows will highlight in green when sent, red if failed, and briefly blink when just updated.
//         </p>
//         <table id="scheduleTable">
//           <thead>
//             <tr>
//               <th>Profile</th>
//               <th>Target</th>
//               <th>Time</th>
//               <th>Gap (s)</th>
//               <th>Status</th>
//               <th>Action</th>
//             </tr>
//           </thead>
//           <tbody id="scheduleTableBody"></tbody>
//         </table>
//       </section>

//       <!-- Active Profile Scheduler -->
//       <section class="card-section side-card">
//         <h3 class="tp-section-title">
//           <span>Active Profile Scheduler</span>
//         </h3>
//         <p class="tp-section-subtitle">
//           Decide which profile is active on the node/group now or at a scheduled time.
//         </p>

//         <label for="active_profile">Active Profile</label>
//         <select id="active_profile" title="Which profile index should become active on the device">
//           <option value="0">Profile 0</option>
//           <option value="1">Profile 1</option>
//           <option value="2">Profile 2</option>
//           <option value="3">Profile 3</option>
//           <option value="4">Profile 4</option>
//           <option value="5">Profile 5</option>
//         </select>

//         <label for="active_schedule_time">Activation Time (Schedule)</label>
//         <input
//           type="datetime-local"
//           id="active_schedule_time"
//           title="Optional schedule time to switch active profile"
//         />

//         <div class="button-row">
//           <button id="setActiveNowBtn" title="Immediately switch active profile on the target">
//             <span aria-hidden="true"></span>
//             <span>Set Active Now</span>
//           </button>
//           <button
//             id="activeScheduleBtn"
//             class="btn-secondary"
//             title="Create a scheduled active-profile change"
//           >
//             <span aria-hidden="true"></span>
//             <span>Schedule Active Profile</span>
//           </button>
//         </div>

//         <p class="small-note">
//           <strong>Note:</strong> Active profile controls which row the node actually uses at runtime.
//         </p>

//         <h3 class="tp-section-title" style="margin-top: 16px;">
//           <span class="tp-section-icon" aria-hidden="true"></span>
//           <span>Active Profile Schedules</span>
//         </h3>
//         <table id="activeScheduleTable">
//           <thead>
//             <tr>
//               <th>Profile</th>
//               <th>Target</th>
//               <th>Time</th>
//               <th>Status</th>
//               <th>Action</th>
//             </tr>
//           </thead>
//           <tbody id="activeScheduleTableBody"></tbody>
//         </table>
//       </section>
//     </div>

//     <!-- Profile Config + Chart -->
//     <section class="card-section center-card">
//       <h3 class="tp-section-title">
//         <span>Time Profile Configuration</span>
//       </h3>
//       <p class="tp-section-subtitle">
//         Edit brightness stages for the selected profile, save to DB, and visualize the night timeline.
//       </p>

//       <div
//         id="profileConfig"
//         style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 12px;"
//       >
//         <div>
//           <label for="profile_select" style="margin-bottom: 2px;">Profile Index</label>
//           <select id="profile_select" title="Select which profile row to edit"></select>
//         </div>
//         <div class="button-row" style="margin-top: 0;">
//           <button id="sendProfileBtn" title="Send current table as a one-off CoAP command">
//             <span aria-hidden="true"></span>
//             <span>Send to Target</span>
//           </button>
//           <button
//             id="exportProfileBtn"
//             class="btn-secondary"
//             title="Download this profile configuration as JSON"
//           >
//             <span aria-hidden="true">⬇</span>
//             <span>Export JSON</span>
//           </button>
//         </div>
//       </div>

//       <h3 class="tp-section-title" style="margin-top: 6px;">
//         <span class="tp-section-icon" aria-hidden="true">🔆</span>
//         <span>Brightness Stages</span>
//       </h3>
//       <p class="small-note">
//         <strong>Hint:</strong> Click <em>Edit</em>, adjust hours &amp; brightness, then <em>Save</em> to persist in DB.
//       </p>

//       <form id="stageForm">
//         <table>
//           <thead>
//             <tr>
//               <th>Stage</th>
//               <th>Enabled</th>
//               <th>Hour</th>
//               <th>Minute</th>
//               <th>Brightness (%)</th>
//             </tr>
//           </thead>
//           <tbody id="stageTableBody"></tbody>
//         </table>

//         <div class="stage-actions-row">
//           <div class="pager-controls">
//             <button
//               type="button"
//               id="prevStagePage"
//               class="btn-ghost"
//               title="Go to previous profile index"
//             >
//               ◀ Prev
//             </button>
//             <span id="stagePageInfo">Profile 0</span>
//             <button
//               type="button"
//               id="nextStagePage"
//               class="btn-ghost"
//               title="Go to next profile index"
//             >
//               Next ▶
//             </button>
//           </div>

//           <div class="stage-action-buttons">
//             <button
//               type="button"
//               id="editBtn"
//               class="btn-ghost"
//               title="Unlock fields so you can edit times and brightness"
//             >
//               ✏️ Edit
//             </button>
//             <button
//               type="button"
//               id="saveBtn"
//               title="Save changes to the backend (and lantern, if bound)"
//             >
//               💾 Save
//             </button>
//             <button
//               type="submit"
//               id="showChartBtn"
//               class="btn-ghost"
//               title="Update the chart below using the current stages"
//             >
//               📈 Show Chart
//             </button>
//           </div>
//         </div>
//       </form>

//       <h3 class="tp-section-title" style="margin-top: 22px;">
//         <span class="tp-section-icon" aria-hidden="true">📊</span>
//         <span>Brightness Profile Timeline (19:00 – 07:00)</span>
//       </h3>
//       <p class="small-note">
//         Visual step chart of how the brightness changes overnight. Useful for quick sanity checks with field teams.
//       </p>
//       <div class="chart-container">
//         <canvas id="brightnessChart"></canvas>
//       </div>
//     </section>
//   </div>


//   <div id="groupEuiSidebar" class="sidebar">
//               <div class="sidebar-header">
//                 <h4>Lanterns in Group</h4>
//                 <button id="closeGroupSidebar" class="sidebar-close" aria-label="Close">
//                   ✕
//                 </button>
//                 </div>

//                 <div id="groupEuiList">
//                   <!-- Table injected here -->
//                 </div>
//                 </div>

//   </div> <!-- /.scene-content -->
//   </div> <!-- /.scene-wrapper -->
//   <div id="toast"></div>
//   `;
// }

// viewTimeProfile.afterRender = async function () {
//   window.scrollTo(0, 0);

//   //const groupInputEl = document.getElementById("group_target_value");


//   const toast = document.getElementById("toast");
//   const showToast = (msg, isError = false) => {
//     toast.innerText = msg;
//     toast.style.backgroundColor = isError ? "#c0392b" : "#2f855a";
//     toast.style.display = "block";
//     setTimeout(() => (toast.style.display = "none"), 3000);
//   };

//   //----------------Group Lantern init TEST ----------------------
//   const groupLantern = initGroupTarget({
//   apiBase: API_BASE,
//   showToast
// });

// const groupInputEl = document.getElementById("group_target_value");
// const euiInputEl   = document.getElementById("target_value");

// const cmdTypeEl = document.getElementById("cmd_target_type");
// const cmdValEl  = document.getElementById("cmd_target_value");

// function setCmdTarget(target_type, target_value) {
//   if (cmdTypeEl) cmdTypeEl.value = target_type || "";
//   if (cmdValEl)  cmdValEl.value  = target_value || "";
// }

// function getCmdTarget() {
//   const ct = (cmdTypeEl?.value || "").trim();
//   const cv = (cmdValEl?.value || "").trim();
//   if (ct && cv) return { target_type: ct, target_value: cv };

//   const groupId = (groupInputEl?.value || "").trim();
//   if (groupId) return { target_type: "group_id", target_value: groupId.toUpperCase() };

//   const eui64 = (euiInputEl?.value || "").trim();
//   if (eui64) return { target_type: "eui64", target_value: eui64.replace(/^0x/i, "").toUpperCase() };

//   return { target_type: "", target_value: "" };
// }


// // Optional: listen for clicks and reload profiles if needed
// // const groupBtn = document.getElementById("groupTargetBtn");
// // if (groupBtn) {
// //   groupBtn.addEventListener("click", async () => {
// //     const groupId = (groupInputEl?.value || "").trim();
// //     if (!groupId) {
// //       showToast("Please enter a Group ID.", true);
// //       return;
// //     }

// //     const normalized = groupId.toUpperCase();
// //     setCmdTarget("group_id", normalized);
// //     window.currentGroupId = normalized;

// //     // call sidebar (use groupLantern if available)
// //     if (groupLantern?.showGroupSidebar) {
// //       await groupLantern.showGroupSidebar(normalized);
// //     } else if (typeof showGroupSidebar === "function") {
// //       await showGroupSidebar(normalized);
// //     } else {
// //       console.warn("[time-profile] showGroupSidebar not found");
// //     }
// //   });
// // }

// // const groupBtn = document.getElementById('groupTargetBtn');
// // if (groupBtn) {
// //   groupBtn.addEventListener('click', async () => {
// //     const groupId = groupInput.value.trim();
// //     if (!groupId) {
// //       showToast('Please enter a Group ID.', true);
// //       return;
// //     }

// //     // Set command target context for all “send/set active/schedule”
// //     const cmdType = document.getElementById('cmd_target_type');
// //     const cmdVal  = document.getElementById('cmd_target_value');
// //     if (cmdType) cmdType.value = 'group_id';
// //     if (cmdVal)  cmdVal.value  = groupId;

// //     // optional: keep this for debugging
// //     window.currentGroupId = groupId;

// //     await showGroupSidebar(groupId);
// //   });

// //   // groupBtn.addEventListener('click', async () => {
// //   //   // After sidebar is shown, you can reload profiles / bind device
// //   //   console.log('[time-profile] Group target set:', document.getElementById('group_target_value').value);
// //   //   await loadAllProfiles();
// //   //   await bindLanternToDeviceFromDB();
// //   // });
// // }


//     // ---------------- Lantern registration guard ----------------
//   // Support both mount paths just in case (use whichever exists)
//   const LANTERN_ENDPOINT_BASES = [
//     //`${API_BASE}/api/lantern`,   // if mounted as /api/lantern
//     `${API_BASE}/api/lanterns`,  // if mounted as /api/lanterns
//   ];

//   const normLanternId = (s) => String(s || '').trim().toUpperCase();

//   async function fetchLanternBinding(lanternIdRaw) {
//     const lantern_id = normLanternId(lanternIdRaw);
//     if (!lantern_id) return { ok: false, status: 400, lantern_id: null, error: 'missing_lantern_id' };

//     for (const base of LANTERN_ENDPOINT_BASES) {
//       try {
//         const url = `${base}/${encodeURIComponent(lantern_id)}`;
//         const res = await fetch(url, { cache: 'no-store' });

//         if (res.ok) {
//           const dev = await res.json().catch(() => null);
//           return { ok: true, lantern_id, device: dev, url };
//         }

//         // If not found, try next base (maybe different mount path)
//         if (res.status === 404) continue;

//         const txt = await res.text().catch(() => '');
//         return { ok: false, status: res.status, lantern_id, error: txt || `HTTP ${res.status}` };
//       } catch (e) {
//         // try next base
//         continue;
//       }
//     }

//     return { ok: false, status: 404, lantern_id, error: 'lantern_not_registered' };
//   }

//   async function setLanternContextGuarded(lanternIdRaw, { silent = false } = {}) {
//     const check = await fetchLanternBinding(lanternIdRaw);

//     if (!check.ok) {
//       if (!silent) {
//         const shown = check.lantern_id ? ` ${check.lantern_id}` : '';
//         showToast(`Lantern${shown} is not registered/bound yet. Please bind lantern_id to an FTD first.`, true);
//       }
//       return { ok: false, ...check };
//     }

//     // ✅ only here do we allow context to be set
//     currentLanternId = check.lantern_id;
//     window.currentLanternId = check.lantern_id;

//     // keep input normalized if present
//     const inp = document.getElementById('lantern_context_id');
//     if (inp) inp.value = check.lantern_id;

//     return check;
//   }


//     // ---------------- Lantern context detection ----------------
//   // Priority:
//   // 1) window.currentLanternId (if map sets it)
//   // 2) URL hash: #/time-profile?lantern=JRB3-01-A
//   // 3) URL search: ?lantern=JRB3-01-A
//   function detectCurrentLanternId() {
//     if (window.currentLanternId) {
//       return String(window.currentLanternId).trim();
//     }

//     try {
//       const hash = window.location.hash || '';
//       const hashMatch = hash.match(/lantern=([^&]+)/);
//       if (hashMatch) {
//         return decodeURIComponent(hashMatch[1]).trim();
//       }

//       const params = new URLSearchParams(window.location.search);
//       const q = params.get('lantern');
//       if (q) return q.trim();
//     } catch (e) {
//       console.warn('[time-profile] lantern detection failed:', e);
//     }
//     return null;
//   }

//     let currentLanternId = detectCurrentLanternId();
//     console.log('[time-profile] detected lantern =', currentLanternId);

//     // ✅ validate detected context first (map/hash/url)
//     if (currentLanternId) {
//       const check = await setLanternContextGuarded(currentLanternId, { silent: true });
//       if (!check.ok) {
//         // fallback to global mode
//         currentLanternId = null;
//         window.currentLanternId = null;
//         showToast(`Detected lantern is not registered. Switched to Global mode.`, true);
//       }
//     }

//     const titleEl = document.getElementById('tp-title');
//     if (titleEl) {
//       titleEl.textContent = currentLanternId
//         ? `Time Profile Management – Lantern ${currentLanternId}`
//         : `Scene Management`;
//     }


//   // ==================
//   /*let currentLanternId = detectCurrentLanternId();
//   console.log('[time-profile] currentLanternId =', currentLanternId);

//   // keep global in sync too
//   if (currentLanternId) {
//     window.currentLanternId = currentLanternId;
//   }


//   // const titleEl = document.getElementById('tp-title');
//   // if (titleEl && currentLanternId) {
//   //   titleEl.textContent = `Time Profile Management – Lantern ${currentLanternId}`;
//   // }

//   // // optional: expose for debugging
//   // window.__timeProfileContext = { currentLanternId };
//   const titleEl = document.getElementById('tp-title');
//   if (titleEl && currentLanternId) {
//     titleEl.textContent = `Time Profile Management – Lantern ${currentLanternId}`;
//   }*/
//  //============================================
//   // will hold what backend returns for this lantern
//   let lanternMeta = null;

//   // optional: expose for debugging
//   window.__timeProfileContext = { currentLanternId };


//   // ---------------- Stage table / defaults ----------------
//   const stageNames = ["t_on", "t1", "t2", "t3", "t4", "t5", "t_off"];
//   const defaultValues = {
//     t_on:  { hour: 19, minute: 0,  brightness: 0, enabled: true  },
//     t1:    { hour: 0,  minute: 0,  brightness: 0, enabled: false },
//     t2:    { hour: 0,  minute: 0,  brightness: 0, enabled: false },
//     t3:    { hour: 0,  minute: 0,  brightness: 0, enabled: false },
//     t4:    { hour: 0,  minute: 0,  brightness: 0, enabled: false },
//     t5:    { hour: 0,  minute: 0,  brightness: 0, enabled: false },
//     t_off: { hour: 7,  minute: 0,  brightness: 0, enabled: true  },
//   };
//   const tbody = document.getElementById("stageTableBody");

//   function populateStageTable(values = defaultValues) {
//     tbody.innerHTML = "";
//     stageNames.forEach((stage) => {
//       const t = values[stage] || defaultValues[stage];
//       const { hour = 0, minute = 0, brightness = 0, enabled = false } = t;
//       const row = document.createElement("tr");
//       row.innerHTML = `
//         <td>${stage}</td>
//         <td><input type="checkbox" class="enable" ${enabled ? "checked" : ""}></td>
//         <td><input type="number" class="hour" min="0" max="23" value="${hour}"></td>
//         <td><input type="number" class="minute" min="0" max="59" value="${minute}"></td>
//         <td><input type="number" class="brightness" min="0" max="100" value="${brightness}"></td>
//       `;
//       tbody.appendChild(row);
//     });
//   }

//   populateStageTable();

//   function toggleStageInputs(disabled) {
//     document.querySelectorAll("#stageTableBody input").forEach((i) => {
//       i.disabled = disabled;
//     });
//   }
//   toggleStageInputs(true);

//   // ---------------- Chart.js ----------------
//   const ctx = document.getElementById("brightnessChart").getContext("2d");
//   const chart = new Chart(ctx, {
//     type: "line",
//     data: {
//       labels: [],
//       datasets: [
//         {
//           label: "Brightness (%)",
//           data: [],
//           backgroundColor: "rgba(75,192,192,0.3)",
//           borderColor: "rgba(75,192,192,1)",
//           fill: true,
//           stepped: true,
//         },
//       ],
//     },
//     options: {
//       responsive: true,
//       scales: {
//         x: { title: { display: true, text: "Time (HH:MM)" } },
//         y: { min: 0, max: 100 },
//       },
//     },
//   });

//   function toMinutesFrom1900(h, m) {
//     let t = h * 60 + m;
//     if (t < 1140) t += 1440; // wrap after midnight
//     return t - 1140;
//   }

//   function formatTimeFromMinutes(mins) {
//     let t = (1140 + mins) % 1440;
//     const hh = String(Math.floor(t / 60)).padStart(2, "0");
//     const mm = String(t % 60).padStart(2, "0");
//     return `${hh}:${mm}`;
//   }

//   function updateChart() {
//     const rows = document.querySelectorAll("#stageTableBody tr");
//     const stages = [];

//     rows.forEach((r) => {
//       if (!r.querySelector(".enable").checked) return;
//       stages.push({
//         time: toMinutesFrom1900(
//           parseInt(r.querySelector(".hour").value, 10),
//           parseInt(r.querySelector(".minute").value, 10)
//         ),
//         brightness: parseInt(r.querySelector(".brightness").value, 10),
//       });
//     });

//     stages.sort((a, b) => a.time - b.time);

//     const labels = [];
//     const data = [];

//     for (let i = 0; i <= 720; i += 5) {
//       labels.push(formatTimeFromMinutes(i));
//       let current = 0;
//       stages.forEach((s) => {
//         if (i >= s.time) current = s.brightness;
//       });
//       data.push(current);
//     }

//     chart.data.labels = labels;
//     chart.data.datasets[0].data = data;
//     chart.update();
//   }

//   document.getElementById("stageForm").addEventListener("submit", (e) => {
//     e.preventDefault();
//     updateChart();
//     document.querySelector(".chart-container").scrollIntoView({ behavior: "smooth" });
//   });

//   // ---------------- Edit / Save ----------------
//   document.getElementById("editBtn").addEventListener("click", () => {
//     toggleStageInputs(false);
//     showToast("Stage table is now editable.");
//   });

//   document.getElementById("saveBtn").addEventListener("click", async () => {
//     const rows = document.querySelectorAll("#stageTableBody tr");
//     const stageObj = {};

//     rows.forEach((r) => {
//       const stage = r.cells[0].innerText.trim();
//       stageObj[stage] = {
//         h: parseInt(r.querySelector(".hour").value, 10),
//         m: parseInt(r.querySelector(".minute").value, 10),
//         d: parseInt(r.querySelector(".brightness").value, 10),
//         en: r.querySelector(".enable").checked,
//       };
//     });

//     const p_id = parseInt(document.getElementById("profile_select").value, 10);
//     if (Number.isNaN(p_id)) {
//       showToast("Missing profile ID", true);
//       return;
//     }

//     // Normalized profile object in config.json style (t_on..t_off)
//     const normalizedProfile = {
//       p_id,
//       t_on:  { ...stageObj.t_on,  en: stageObj.t_on.en  ?? true  },
//       t1:    stageObj.t1,
//       t2:    stageObj.t2,
//       t3:    stageObj.t3,
//       t4:    stageObj.t4,
//       t5:    stageObj.t5,
//       t_off: { ...stageObj.t_off, en: stageObj.t_off.en ?? true  },
//     };

//     // ---------------- Lantern mode: save into LanternProfile table ----------------
//     const lanternId = (window.currentLanternId || currentLanternId || '').trim();

//     // ---------------- Lantern mode: save into LanternProfile table ----------------
//     if (lanternId) {
//       try {
//         // update in-memory list for this lantern
//         const idx = allProfiles.findIndex((p) => p.p_id === p_id);
//         if (idx !== -1) {
//           allProfiles[idx] = normalizedProfile;
//         } else {
//           allProfiles.push(normalizedProfile);
//           allProfiles.sort((a, b) => a.p_id - b.p_id);
//         }

//         const activeProfileValue = Number(
//           document.getElementById('active_profile')?.value
//         );
//         const body = {
//           profiles: allProfiles,
//           active_profile: Number.isFinite(activeProfileValue)
//             ? activeProfileValue
//             : 0,
//           eui64: undefined,
//         };

//         console.log('[time-profile] Saving per-lantern profile bundle:', {
//           lantern: lanternId,
//           body,
//         });

//         const saveRes = await fetch(
//           `${API_BASE}/api/time_profile/lantern/${encodeURIComponent(lanternId)}`,
//           {
//             method: 'POST',
//             headers: { 'Content-Type': 'application/json' },
//             body: JSON.stringify(body),
//           }
//         );

//         if (!saveRes.ok) {
//           const txt = await saveRes.text();
//           console.error('[time-profile] lantern save failed:', txt);
//           showToast('Failed to save lantern profile: ' + txt, true);
//           return;
//         }

//         const resp = await saveRes.json();
//         console.log('[time-profile] lantern save response:', resp);

//         showToast(`Profile saved for lantern ${lanternId}.`);
//         toggleStageInputs(true);
//         updateChart();
//         return; // 🔚 don't fall through to global save
//       } catch (err) {
//         console.error('[time-profile] lantern save error:', err);
//         showToast('Error saving lantern profile.', true);
//         return;
//       }
//     }

//     // ---------------- Global mode: fallback to config.json /update_profile ----------------
//     const stagesArray = [
//       normalizedProfile.t_on,
//       normalizedProfile.t1,
//       normalizedProfile.t2,
//       normalizedProfile.t3,
//       normalizedProfile.t4,
//       normalizedProfile.t5,
//       normalizedProfile.t_off,
//     ];

//     const payload = {
//       profileIndex: p_id,
//       stages: stagesArray,
//     };

//     try {
//       const saveRes = await fetch(`${API_BASE}/api/time_profile/update_profile`, {
//         method: 'POST',
//         headers: { 'Content-Type': 'application/json' },
//         body: JSON.stringify(payload),
//       });

//       if (!saveRes.ok) {
//         const txt = await saveRes.text();
//         showToast('Failed to save profile: ' + txt, true);
//         return;
//       }

//       const resp = await saveRes.json();
//       console.log('[DEBUG] update_profile response:', resp);

//       showToast('Profile saved.');
//       toggleStageInputs(true);
//       updateChart();

//       // 🔄 Sync the in-memory cache so UI reflects saved data
//       if (resp.profile && resp.profile.json) {
//         const updated = resp.profile.json; // updated profile from backend

//         if (typeof updated.p_id !== 'undefined') {
//           const idx = allProfiles.findIndex((p) => p.p_id === updated.p_id);
//           if (idx !== -1) {
//             allProfiles[idx] = updated;
//           } else {
//             allProfiles.push(updated);
//           }

//           if (typeof profileIdOrder !== 'undefined') {
//             profileIdOrder = allProfiles
//               .map((p) => p.p_id)
//               .sort((a, b) => a - b);
//           }

//           if (typeof currentProfileIdx !== 'undefined') {
//             currentProfileIdx = profileIdOrder.indexOf(updated.p_id);
//           }

//           if (profileSelect) {
//             profileSelect.value = String(updated.p_id);
//           }
//           loadProfileToTable(updated);

//           if (typeof updateProfilePageLabel === 'function') {
//             updateProfilePageLabel();
//           }
//         }
//       }
//       // 🧷 NEW: If we are in lantern mode, also save profiles for THIS lantern
//       if (currentLanternId) {
//         try {
//           const activeProfileSelect = document.getElementById("active_profile");
//           const activeIdx = activeProfileSelect
//             ? Number(activeProfileSelect.value)
//             : 0;

//           const lanternBody = {
//             profiles: allProfiles,          // full p[0..5] array, config.json style
//             active_profile: Number.isFinite(activeIdx) ? activeIdx : 0,
//             // eui64: '000B57FFFE123456',   // optional: if you want to pass binding here
//           };

//           console.log(
//             "[time-profile] Saving lantern bundle for",
//             currentLanternId,
//             lanternBody
//           );

//           const lpRes = await fetch(
//             `${API_BASE}/api/time_profile/lantern/${encodeURIComponent(
//               currentLanternId
//             )}`,
//             {
//               method: "POST",
//               headers: { "Content-Type": "application/json" },
//               body: JSON.stringify(lanternBody),
//             }
//           );

//           if (!lpRes.ok) {
//             const txt = await lpRes.text();
//             console.error("[time-profile] Lantern save failed:", txt);
//             showToast(
//               "Profile saved globally but failed to bind to lantern.",
//               true
//             );
//           } else {
//             const lpData = await lpRes.json();
//             console.log("[time-profile] Lantern profile saved:", lpData);
//             showToast(
//               `Profiles assigned to lantern ${currentLanternId}.`
//             );
//           }
//         } catch (e) {
//           console.error("[time-profile] Lantern save error:", e);
//           showToast(
//             "Profile saved globally but lantern bind failed (JS error).",
//             true
//           );
//         }
//       }
//     } catch (err) {
//       console.error(err);
//       showToast('Error saving profile.', true);
//     }
//   });

//   // ---------------- Lantern → Device auto-binding (EUI-64 / group) -------------
//   async function bindLanternToDeviceFromDB() {
//     if (!currentLanternId) return;

//     const lanternKey = String(currentLanternId).trim().toUpperCase();

//     try {
//       // 1) Prefer lantern binding endpoint (authoritative)
//       const resLantern = await fetch(
//         `${API_BASE}/api/lanterns/${encodeURIComponent(lanternKey)}`,
//         { cache: "no-store" }
//       );

//       if (resLantern.ok) {
//         const dev = await resLantern.json();
//         applyDeviceBindingToUI(dev, lanternKey);
//         return;
//       }

//       // 2) Fallback to devices list (filtered locally)
//       const resAll = await fetch(ENDPOINTS.DEVICES, { cache: "no-store" });
//       if (!resAll.ok) return;

//       const dataAll = await resAll.json();
//       const list = Array.isArray(dataAll) ? dataAll : (dataAll ? [dataAll] : []);

//       const match = list.find(d =>
//         String(d.lantern_id || d.lanternId || "").trim().toUpperCase() === lanternKey
//       );

//       if (!match) {
//         console.warn("[time-profile] No device found for lantern", lanternKey);
//         return;
//       }

//       applyDeviceBindingToUI(match, lanternKey);
//     } catch (err) {
//       console.error("[time-profile] bindLanternToDeviceFromDB error:", err);
//     }
//   }

//   function applyDeviceBindingToUI(dev, lanternKey) {
//   const eui64 = String(dev.eui64 || dev.EUI64 || dev.eui || "").trim();

//   const targetValInput = document.getElementById("target_value");

//   if (eui64 && targetValInput) {
//     targetValInput.value = eui64.toUpperCase(); 
//     setCmdTarget("eui64", eui64.replace(/^0x/i, "").toUpperCase());
//   }

//   const metaEl = document.getElementById("lanternMetaInfo");
//   if (metaEl) {
//     metaEl.textContent =
//       `Lantern mode: ${lanternKey} — EUI-64: ${eui64.toUpperCase()}`;
//   }

//   console.log("[time-profile] Lantern binding applied:", { lanternKey, eui64 });
// }

// /*
//   function applyDeviceBindingToUI(dev, lanternKey) {
//     const nodeId  = dev.node_id  || dev.nodeId  || null;
//     const groupId = dev.group_id || dev.group   || null;
//     const otbrId  = dev.otbr_id  || dev.otbrId  || null;
//     const eui64   = String(dev.eui64 || dev.EUI64 || dev.eui || "").trim();

//     const targetTypeSel  = document.getElementById("target_type");
//     const targetValInput = document.getElementById("target_value");

//     if (eui64 && targetTypeSel && targetValInput) {
//       targetTypeSel.value = "eui64";
//       targetValInput.value = eui64.toUpperCase();
//     } else if (groupId && targetTypeSel && targetValInput) {
//       targetTypeSel.value = "group_id";
//       targetValInput.value = String(groupId).trim();
//     } else if (targetValInput) {
//       targetValInput.value = "";
//     }

//     const metaEl = document.getElementById("lanternMetaInfo");
//     if (metaEl) {
//       const parts = [];
//       if (eui64) parts.push(`EUI-64: ${eui64.toUpperCase()}`);
//       if (nodeId) parts.push(`node_id: ${nodeId}`);
//       if (groupId) parts.push(`group: ${groupId}`);
//       if (otbrId) parts.push(`OTBR: ${otbrId}`);
//       metaEl.textContent = `Lantern mode: ${lanternKey}` + (parts.length ? ` — ${parts.join(", ")}` : "");
//     }

//     console.log("[time-profile] Lantern binding applied:", { lanternKey, eui64, nodeId, groupId, otbrId });
//   }
// */
//   // async function bindLanternToDeviceFromDB() {
//   //   if (!currentLanternId) return;

//   //   try {
//   //     let devices = [];

//   //     // 1) Try filtered query by lantern_id
//   //     try {
//   //       const res = await fetch(
//   //         `${ENDPOINTS.DEVICES}?lantern_id=${encodeURIComponent(currentLanternId)}`,
//   //         { cache: 'no-store' }
//   //       );
//   //       if (res.ok) {
//   //         const data = await res.json();
//   //         if (Array.isArray(data)) {
//   //           devices = data;
//   //         } else if (data && typeof data === 'object') {
//   //           devices = [data];
//   //         }
//   //       }
//   //     } catch (e) {
//   //       console.warn('[time-profile] filtered device query failed, fallback to full list:', e);
//   //     }

//   //     // 2) Fallback: load all devices + filter in JS
//   //     if (!devices.length) {
//   //       try {
//   //         const resAll = await fetch(ENDPOINTS.DEVICES, { cache: 'no-store' });
//   //         if (resAll.ok) {
//   //           const dataAll = await resAll.json();
//   //           if (Array.isArray(dataAll)) {
//   //             devices = dataAll.filter((d) => {
//   //               const lid = (d.lantern_id || d.lanternId || '').trim();
//   //               return lid.toUpperCase() === currentLanternId.toUpperCase();
//   //             });
//   //           }
//   //         }
//   //       } catch (e) {
//   //         console.error('[time-profile] failed to load full device list:', e);
//   //       }
//   //     }

//   //     if (!devices.length) {
//   //       console.warn('[time-profile] No device found for lantern', currentLanternId);
//   //       const metaEl = document.getElementById('lanternMetaInfo');
//   //       if (metaEl) {
//   //         metaEl.textContent += ' — no Device row found for this lantern.';
//   //       }
//   //       return;
//   //     }

//   //     // Usually 1 device per lantern_id
//   //     const dev = devices[0];

//   //     const nodeId  = dev.node_id  || dev.nodeId  || null;
//   //     const groupId = dev.group_id || dev.group   || null;
//   //     const otbrId  = dev.otbr_id  || dev.otbrId  || null;
//   //     const eui64   = (dev.eui64 || dev.EUI64 || dev.eui || '').trim();

//   //     const targetTypeSel   = document.getElementById('target_type');
//   //     const targetValInput  = document.getElementById('target_value');

//   //     // 🔽 NEW: Prefer EUI-64 as target
//   //     if (eui64 && targetTypeSel && targetValInput) {
//   //       targetTypeSel.value = 'eui64';
//   //       targetValInput.value = eui64.toUpperCase();
//   //     } else if (groupId && targetTypeSel && targetValInput) {
//   //       targetTypeSel.value = 'group_id';
//   //       targetValInput.value = String(groupId).trim();
//   //     }

//   //     // Decorate info line
//   //     const metaEl = document.getElementById('lanternMetaInfo');
//   //     if (metaEl) {
//   //       let parts = [];
//   //       if (eui64) parts.push(`EUI-64: ${eui64.toUpperCase()}`);
//   //       if (nodeId) parts.push(`node_id: ${nodeId}`);
//   //       if (groupId) parts.push(`group: ${groupId}`);
//   //       if (otbrId) parts.push(`OTBR: ${otbrId}`);

//   //       if (parts.length) {
//   //         metaEl.textContent = `Lantern mode: ${currentLanternId} — ${parts.join(', ')}`;
//   //       } else {
//   //         metaEl.textContent = `Lantern mode: ${currentLanternId} — device found but missing IDs.`;
//   //       }
//   //     }

//   //     console.log('[time-profile] Lantern device binding:', {
//   //       currentLanternId,
//   //       eui64,
//   //       nodeId,
//   //       groupId,
//   //       otbrId,
//   //     });
//   //   } catch (err) {
//   //     console.error('[time-profile] bindLanternToDeviceFromDB error:', err);
//   //   }
//   // }


//   // ---------------- Profiles (from config.json via API or per-lantern via DB) ----------------
//   let allProfiles = [];
//   const profileSelect = document.getElementById("profile_select");

//   function loadProfileToTable(profile) {
//     const values = {};
//     stageNames.forEach((stage) => {
//       const t = profile[stage] || defaultValues[stage];
//       values[stage] = {
//         hour: t.h ?? t.hour,
//         minute: t.m ?? t.minute,
//         brightness: t.d ?? t.brightness,
//         enabled: t.en ?? defaultValues[stage].enabled,
//       };
//     });
//     populateStageTable(values);
//     toggleStageInputs(true);
//     updateChart();
//   }

//   async function loadAllProfiles() {
//     try {
//       if (currentLanternId) {
//         console.log('[time-profile] loading per-lantern profiles for', currentLanternId);
//         const resLantern = await fetch(
//           `${API_BASE}/api/time_profile/lantern/${encodeURIComponent(currentLanternId)}`,
//           { cache: 'no-store' }
//         );

//         if (!resLantern.ok) {
//           const txt = await resLantern.text();
//           console.error('[time-profile] lantern load failed:', txt);
//           showToast('Failed to load lantern profiles, fallback to global.', true);
//         } else {
//           const data = await resLantern.json();
//           lanternMeta = data;   // ⭐ keep full response

//           if (Array.isArray(data.profiles) && data.profiles.length > 0) {
//             allProfiles = data.profiles;
//           } else {
//             console.log('[time-profile] lantern has no profiles yet, fallback to global template');
//           }
//         }
//       }

//       // If not in lantern mode OR lantern has no profiles yet → use global template
//       if (!currentLanternId || allProfiles.length === 0) {
//         const resGlobal = await fetch(`${API_BASE}/api/time_profile/get_profiles`, {
//           cache: 'no-store',
//         });
//         if (!resGlobal.ok) {
//           const txt = await resGlobal.text();
//           console.error('[time-profile] global profile load failed:', txt);
//           showToast('Failed to load global profiles', true);
//           return;
//         }
//         const globalProfiles = await resGlobal.json();
//         // If we are in lantern mode and had no profiles, use global as initial template
//         if (allProfiles.length === 0) {
//           allProfiles = globalProfiles;
//         }
//       }

//       profileSelect.innerHTML = '';
//       allProfiles.forEach((p) => {
//         const opt = document.createElement('option');
//         opt.value = p.p_id;
//         opt.textContent = `Profile ${p.p_id}` + (p.active ? ' (Active)' : '');
//         profileSelect.appendChild(opt);
//       });

//       const metaEl = document.getElementById('lanternMetaInfo');
//       if (metaEl) {
//         if (currentLanternId) {
//           const active = lanternMeta?.active_profile;
//           const isNew = lanternMeta?.is_new;

//           if (isNew || !Array.isArray(lanternMeta?.profiles) || lanternMeta.profiles.length === 0) {
//             metaEl.textContent = `Lantern mode: ${currentLanternId} – no saved profiles in DB yet (using global template).`;
//           } else {
//             metaEl.textContent = `Lantern mode: ${currentLanternId} – DB active_profile: ${active ?? 0}, profiles: ${lanternMeta.profiles.length}.`;
//           }

//           if (lanternMeta?.eui64) {
//             metaEl.textContent += ` EUI-64: ${lanternMeta.eui64}`;
//           }
//         } else {
//           metaEl.textContent = 'Global template mode – no specific lantern bound.';
//         }
//       }

//       // 🔽 NEW: sync DB active_profile -> dropdown when in lantern mode
//       const activeSel = document.getElementById('active_profile');
//       if (activeSel && currentLanternId) {
//         const ap = Number(lanternMeta?.active_profile);
//         if (Number.isFinite(ap)) {
//           activeSel.value = String(ap);
//         } else {
//           // fallback if DB has no value yet
//           activeSel.value = '0';
//         }
//       }


//       if (allProfiles.length > 0) {
//         loadProfileToTable(allProfiles[0]);
//       }
//     } catch (err) {
//       console.error('[time-profile] loadAllProfiles error:', err);
//       showToast('Failed to load profiles', true);
//     }
//   }

//   await loadAllProfiles();

//   // After profiles + OTBR dropdown are loaded, if we’re in lantern mode,
//   // auto-bind node_id / group / otbr from Device table.
//   if (currentLanternId) {
//     await bindLanternToDeviceFromDB();
//   }

//   // ---------------- Lantern context helper UI (manual binding) ----------------
//   const lanternContextInput  = document.getElementById('lantern_context_id');
//   const lanternContextLabel  = document.getElementById('lantern_context_label');
//   const lanternContextBtn    = document.getElementById('lanternContextBtn');

//   function refreshLanternContextUI() {
//     if (!lanternContextLabel) return;
//     if (currentLanternId) {
//       lanternContextLabel.textContent = currentLanternId;
//       if (lanternContextInput) {
//         lanternContextInput.value = currentLanternId;
//       }
//     } else {
//       lanternContextLabel.textContent = '(none)';
//     }
//   }

//   refreshLanternContextUI();

//   if (lanternContextBtn) {
//       lanternContextBtn.addEventListener('click', async () => {
//       const vRaw = lanternContextInput ? lanternContextInput.value.trim() : '';
//       if (!vRaw) {
//         showToast('Please enter a lantern ID for DB binding.', true);
//         return;
//       }

//       // ✅ guard: only set context if lantern exists in DB
//       const check = await setLanternContextGuarded(vRaw, { silent: false });
//       if (!check.ok) {
//         // do NOT change context
//         return;
//       }

//       // Update title
//       const titleEl = document.getElementById('tp-title');
//       if (titleEl) {
//         titleEl.textContent = `Time Profile Management – Lantern ${currentLanternId}`;
//       }

//       // Reset and reload in lantern mode (no route change)
//       lanternMeta = null;
//       allProfiles = [];
//       await loadAllProfiles();
//       await bindLanternToDeviceFromDB();

//       showToast(`Lantern context set to ${currentLanternId}.`);
//     });

//     // lanternContextBtn.addEventListener('click', async () => {
//     //   const v = lanternContextInput ? lanternContextInput.value.trim() : '';
//     //   if (!v) {
//     //     showToast('Please enter a lantern ID for DB binding.', true);
//     //     return;
//     //   }

//     //   // ✅ update BOTH local and global context
//     //   currentLanternId = v;
//     //   window.currentLanternId = v;

//     //   // Update title + label
//     //   const titleEl = document.getElementById('tp-title');
//     //   if (titleEl) {
//     //     titleEl.textContent = `Time Profile Management – Lantern ${v}`;
//     //   }
//     //   if (lanternContextLabel) {
//     //     lanternContextLabel.textContent = v;
//     //   }

//     //   // // Reset and reload in lantern mode (no route change)
//     //   // lanternMeta = null;
//     //   // allProfiles = [];
//     //   // await loadAllProfiles();

//     //   // showToast(`Lantern context set to ${v}.`);
//     //   // Reset and reload in lantern mode (no route change)
//     //   lanternMeta = null;
//     //   allProfiles = [];
//     //   await loadAllProfiles();
//     //   await bindLanternToDeviceFromDB();   // 🔽 NEW: auto-fill target selection

//     //   showToast(`Lantern context set to ${v}.`);
//     // });
//   }

//   // -------- Profile-level pagination (Prev/Next = switch profile 0–5) ------
//   const stagePageInfo = document.getElementById("stagePageInfo");
//   const prevStageBtn = document.getElementById("prevStagePage");
//   const nextStageBtn = document.getElementById("nextStagePage");

//   let profileIdOrder = allProfiles.map(p => p.p_id).sort((a, b) => a - b);
//   let currentProfileIdx = profileIdOrder.indexOf(Number(profileSelect.value));
//   if (currentProfileIdx < 0) currentProfileIdx = 0;

//   function updateProfilePageLabel() {
//     if (!stagePageInfo) return;
//     const total = profileIdOrder.length || 1;
//     const currentId = profileIdOrder[currentProfileIdx] ?? profileSelect.value ?? 0;
//     stagePageInfo.textContent = `Profile ${currentId} of ${total}`;
//     if (prevStageBtn) prevStageBtn.disabled = currentProfileIdx <= 0;
//     if (nextStageBtn) nextStageBtn.disabled = currentProfileIdx >= total - 1;
//   }

//   function switchToProfileByIdx(idx) {
//     if (idx < 0 || idx >= profileIdOrder.length) return;
//     const profileId = profileIdOrder[idx];
//     const sel = allProfiles.find(p => p.p_id == profileId);
//     if (sel) {
//       profileSelect.value = String(profileId);
//       loadProfileToTable(sel);
//     }
//     currentProfileIdx = idx;
//     updateProfilePageLabel();
//   }

//   if (prevStageBtn) {
//     prevStageBtn.addEventListener("click", () => {
//       if (currentProfileIdx <= 0) return;
//       switchToProfileByIdx(currentProfileIdx - 1);
//     });
//   }

//   if (nextStageBtn) {
//     nextStageBtn.addEventListener("click", () => {
//       if (currentProfileIdx >= profileIdOrder.length - 1) return;
//       switchToProfileByIdx(currentProfileIdx + 1);
//     });
//   }

//   profileSelect.addEventListener("change", () => {
//     const selectedId = Number(profileSelect.value);
//     const idx = profileIdOrder.indexOf(selectedId);
//     if (idx !== -1) {
//       currentProfileIdx = idx;
//     }
//     const sel = allProfiles.find((p) => p.p_id == selectedId);
//     if (sel) loadProfileToTable(sel);
//     updateProfilePageLabel();
//   });

//   updateProfilePageLabel();

//   // ---------------- Send Time Profile (manual, single) ----------------
//   const sendProfileBtn = document.getElementById("sendProfileBtn");
//   if (sendProfileBtn) {
//     sendProfileBtn.addEventListener("click", async () => {
//       // const target_type = document.getElementById("target_type")?.value; // 'eui64' | 'group_id'
//       // const target_value = document.getElementById("target_value")?.value.trim();
//       const cmdTypeEl = document.getElementById("cmd_target_type");
//       const cmdValEl  = document.getElementById("cmd_target_value");

//       const target_type = (cmdTypeEl?.value || "").trim();
//       const target_value = (cmdValEl?.value || "").trim();

//       const index = parseInt(document.getElementById("profile_select").value, 10);
//       const rows = document.querySelectorAll("#stageTableBody tr");

//       const profileRaw = document.getElementById("profile_select")?.value;

//       console.log("[time-profile debug]", {
//         target_type,
//         target_value,
//         profileRaw,
//         parsedIndex: index,
//       });


//       if (!target_type || !target_value || Number.isNaN(index)) {
//         showToast("Missing Target or Profile Index", true);
//         return;
//       }

//       const profile = {};
//       rows.forEach((row) => {
//         const stage = row.cells[0].innerText.trim();
//         profile[stage] = {
//           en: row.querySelector(".enable").checked,
//           h: parseInt(row.querySelector(".hour").value, 10),
//           m: parseInt(row.querySelector(".minute").value, 10),
//           d: parseInt(row.querySelector(".brightness").value, 10),
//         };
//       });

//       const isGroup = target_type === "group_id";

//       const normalizedTargetValue = isGroup
//         ? target_value.toUpperCase()
//         : target_value.replace(/^0x/i, "").toUpperCase(); // for eui64

//       const body = {
//         index,
//         target_type,                 // 'eui64' or 'group_id'
//         target_value: normalizedTargetValue,
//         profile,
//         ...(isGroup ? {} : { lantern_id: currentLanternId || null }), // ✅ only include for single-device flows
//       };

//       console.log("[time-profile] Sending smart time_profile payload:", body);


//       // const body = {
//       //   index,
//       //   target_type,         // 'eui64' or 'group_id'
//       //   target_value,
//       //   profile,
//       //   lantern_id: currentLanternId || null,  // optional hint if coming from map
//       // };

//       // console.log("[time-profile] Sending smart time_profile payload:", body);

//       try {
//         const res = await fetch(`${API_BASE}/api/time_profile/send_time_profile_smart`, {
//           method: "POST",
//           headers: { "Content-Type": "application/json" },
//           body: JSON.stringify(body),
//         });

//         const data = await res.json().catch(() => ({}));
//         console.log("[DEBUG] /send_time_profile_smart response:", data);

//         if (res.ok) {
//           showToast(data.message || "Time Profile Sent!");
//         } else {
//           showToast(data.error || "Failed to send profile.", true);
//         }
//       } catch (err) {
//         console.error("[ERROR] send_time_profile_smart failed:", err);
//         showToast("Error sending profile. Check console.", true);
//       }
//     });
//   }

//   // ---------------- Time Profile Scheduling (table-based) ----------------
//   const scheduleProfileSelect = document.getElementById("schedule_profile");
//   const scopeRadios = document.querySelectorAll("input[name='schedule_scope']");

//   function applyScheduleModeUI() {
//     const checked = document.querySelector("input[name='schedule_scope']:checked");
//     const scope = checked ? checked.value : "single";

//     if (scope === "full_set") {
//       scheduleProfileSelect.disabled = true;
//       scheduleProfileSelect.style.opacity = "0.5";
//     } else {
//       scheduleProfileSelect.disabled = false;
//       scheduleProfileSelect.style.opacity = "1";
//     }
//   }

//   scopeRadios.forEach((radio) => {
//     radio.addEventListener("change", applyScheduleModeUI);
//   });
//   applyScheduleModeUI();

//   async function loadSchedules() {
//   try {
//     const res = await fetch(`${API_BASE}/api/time_profile/schedules`, {
//       cache: "no-store",
//     });
//     if (!res.ok) {
//       const text = await res.text();
//       console.error("[ERROR] Server returned:", text);
//       showToast("Failed to load schedules", true);
//       return;
//     }

//     const schedules = await res.json();

//     const tbody = document.getElementById("scheduleTableBody");
//     if (!tbody) {
//       console.warn("[SCHEDULE] scheduleTableBody not found");
//       return;
//     }

//     tbody.innerHTML = "";

//     const now = new Date();

//     schedules.forEach((s) => {
//       const localTime = new Date(s.scheduledTime).toLocaleString();
//       const row = document.createElement("tr");

//       row.classList.remove("schedule-sent", "schedule-failed", "schedule-blink");

//       if (s.status === "sent") row.classList.add("schedule-sent");
//       if (s.status === "failed") row.classList.add("schedule-failed");

//       if (s.status === "sent" && s.updatedAt) {
//         const updated = new Date(s.updatedAt);
//         if ((now - updated) / 1000 < 10) {
//           row.classList.add("schedule-blink");
//         }
//       }

//       const gapVal = s.gapSeconds != null ? s.gapSeconds : "";

//       row.innerHTML = `
//         <td>${s.profileId}</td>
//         <td>${s.targetType}:${s.targetId}</td>
//         <td>${localTime}</td>
//         <td>${gapVal}</td>
//         <td>${s.status}</td>
//         <td>
//           <button type="button"
//                   class="btn-ghost"
//                   onclick="cancelSchedule('${s.id}')">
//             Cancel
//           </button>
//         </td>
//       `;

//       tbody.appendChild(row);
//     });
//   } catch (err) {
//     console.error("[ERROR] Failed to load schedules:", err);
//     showToast("Failed to load schedules", true);
//   }
// }


//   window.cancelSchedule = async function (id) {
//     if (!id) return;
//     try {
//       const res = await fetch(`${API_BASE}/api/time_profile/schedules/${id}`, {
//         method: "DELETE",
//       });
//       if (res.ok) {
//         showToast("✅ Schedule cancelled.");
//         await loadSchedules();
//       } else {
//         const text = await res.text();
//         showToast("Failed to cancel schedule: " + text, true);
//         console.error("[ERROR] Cancel schedule failed:", text);
//       }
//     } catch (err) {
//       console.error("[ERROR] Cancel schedule error:", err);
//       showToast("Error cancelling schedule.", true);
//     }
//   };

//   const scheduleBtn = document.getElementById("scheduleBtn");
//   if (scheduleBtn) {
//     scheduleBtn.addEventListener("click", async () => {
//       const scopeInput = document.querySelector("input[name='schedule_scope']:checked");
//       const scope = scopeInput ? scopeInput.value : "single";

//       const profileId = document.getElementById("schedule_profile").value;
//       // const targetType = document.getElementById("target_type")?.value;
//       // const targetId = document.getElementById("target_value")?.value.trim();
//       const { target_type, target_value } = getCmdTarget();
//       const targetType = target_type;
//       const targetId = target_value;

//       const scheduleInput = document.getElementById("schedule_time")?.value;
//       const gapSeconds = Number(document.getElementById("schedule_gap")?.value || 5);

//       if (scope === "single" && (profileId === "" || profileId == null)) {
//         showToast("Please select a profile for Single mode.", true);
//         return;
//       }
//       if (!targetType || !targetId) {
//         showToast("Please select a target (node or group).", true);
//         return;
//       }
//       if (!scheduleInput) {
//         showToast("Please select a schedule time.", true);
//         return;
//       }

//       const scheduledTimeLocal = scheduleInput.replace("T", " ");
//       const parts = scheduledTimeLocal.split(/[- :]/).map(Number);
//       if (parts.length !== 5 || parts.some(isNaN)) {
//         showToast("Invalid date/time format.", true);
//         return;
//       }

//       const body = {
//         scope,
//         profileId: scope === "single" ? Number(profileId) : null,
//         targetType,
//         targetId,
//         scheduledTime: scheduledTimeLocal,
//         gapSeconds,
//       };

//       console.log("[DEBUG] Scheduling payload:", body);

//       try {
//         const res = await fetch(`${API_BASE}/api/time_profile/schedules`, {
//           method: "POST",
//           headers: { "Content-Type": "application/json" },
//           body: JSON.stringify(body),
//         });

//         if (!res.ok) {
//           const txt = await res.text();
//           console.error("[ERROR] Failed to schedule profile:", txt);
//           showToast("Failed to schedule profile: " + txt, true);
//           return;
//         }

//         const data = await res.json();
//         showToast("✅ Profile schedule created!");
//         console.log("[DEBUG] Scheduled profile response:", data);

//         await loadSchedules();
//       } catch (err) {
//         console.error("[ERROR] Scheduling request failed:", err);
//         showToast("Error scheduling profile. Check console for details.", true);
//       }
//     });
//   } else {
//     console.warn("scheduleBtn element not found!");
//   }

//   // ---------------- Active Profile Scheduling ----------------
//   async function loadActiveSchedules() {
//     try {
//       const res = await fetch(`${API_BASE}/api/time_profile/active_schedules`, {
//         cache: "no-store",
//       });

//       if (!res.ok) {
//         const txt = await res.text();
//         console.error("[ACTIVE-SCHEDULE] Server returned:", txt);
//         showToast("Failed to load active profile schedules", true);
//         return;
//       }

//       const schedules = await res.json();
//       const tbody = document.getElementById("activeScheduleTableBody");
//       if (!tbody) {
//         console.warn("[ACTIVE-SCHEDULE] activeScheduleTableBody not found");
//         return;
//       }

//       tbody.innerHTML = "";
//       const now = new Date();

//       schedules.forEach((s) => {
//         const row = document.createElement("tr");
//         row.classList.remove("schedule-sent", "schedule-failed", "schedule-blink");

//         if (s.status === "sent") row.classList.add("schedule-sent");
//         if (s.status === "failed") row.classList.add("schedule-failed");

//         if (s.status === "sent" && s.updatedAt) {
//           const updated = new Date(s.updatedAt);
//           if ((now - updated) / 1000 < 10) {
//             row.classList.add("schedule-blink");
//           }
//         }

//         const localTime = s.scheduledTime
//           ? new Date(s.scheduledTime).toLocaleString()
//           : "-";

//         row.innerHTML = `
//           <td>${s.activeProfile}</td>
//           <td>${s.targetType}:${s.targetValue}</td>
//           <td>${localTime}</td>
//           <td>${s.status}</td>
//           <td>
//             <button type="button"
//                     class="btn-ghost"
//                     onclick="cancelActiveSchedule('${s.id}')">
//               Cancel
//             </button>
//           </td>
//         `;

//         tbody.appendChild(row);
//       });
//     } catch (err) {
//       console.error("[ACTIVE-SCHEDULE] Failed to load active schedules:", err);
//       showToast("Failed to load active profile schedules", true);
//     }
//   }

//   window.cancelActiveSchedule = async function (id) {
//     if (!id) return;

//     try {
//       const res = await fetch(`${API_BASE}/api/time_profile/active_schedules/${id}`, {
//         method: "DELETE",
//       });

//       if (res.ok) {
//         showToast("✅ Active profile schedule cancelled.");
//         await loadActiveSchedules();
//       } else {
//         const txt = await res.text();
//         console.error("[ACTIVE-SCHEDULE] Cancel failed:", txt);
//         showToast("Failed to cancel active profile schedule: " + txt, true);
//       }
//     } catch (err) {
//       console.error("[ACTIVE-SCHEDULE] Cancel error:", err);
//       showToast("Error cancelling active profile schedule.", true);
//     }
//   };

//   // Immediate "Set Active Now"
//   const setActiveNowBtn = document.getElementById("setActiveNowBtn");
//   if (setActiveNowBtn) {
//     setActiveNowBtn.addEventListener("click", async () => {
//       const active_profile = Number(document.getElementById("active_profile")?.value);
//       if (Number.isNaN(active_profile)) {
//         showToast("Missing Active Profile.", true);
//         return;
//       }

//       // ✅ GROUP MODE: user input is ONLY group_target_value
//       const groupId = document.getElementById("group_target_value")?.value?.trim();

//       // ✅ SINGLE MODE: target_value is EUI64 (already auto-filled by lantern binding)
//       const eui64 = document.getElementById("target_value")?.value?.trim();

//       // Decide mode automatically
//       let target_type = "";
//       let target_value = "";

//       if (groupId) {
//         target_type = "group_id";
//         target_value = groupId;
//       } else if (eui64) {
//         target_type = "eui64";
//         target_value = eui64;
//       } else {
//         showToast("Missing Target. Set Lantern (single) or Set Target (group).", true);
//         return;
//       }

//       const payload = {
//         target_type,
//         target_value,
//         active_profile,
//         lantern_id: currentLanternId || null, // harmless for group mode
//       };

//       console.log("[time-profile] Sending set_active_smart payload:", payload);

//       try {
//         const res = await fetch(`${API_BASE}/api/time_profile/set_active_smart`, {
//           method: "POST",
//           headers: { "Content-Type": "application/json" },
//           body: JSON.stringify(payload),
//         });

//         const data = await res.json().catch(() => ({}));

//         if (res.ok) {
//           showToast(data.message || "Active profile queued!");

//           // Only sync DB active_profile when in lantern mode
//           if (currentLanternId && !groupId) {
//             try {
//               await fetch(
//                 `${API_BASE}/api/time_profile/lantern/${encodeURIComponent(currentLanternId)}/active`,
//                 {
//                   method: "POST",
//                   headers: { "Content-Type": "application/json" },
//                   body: JSON.stringify({ active_profile }),
//                 }
//               );
//             } catch (e) {
//               console.error("[time-profile] Lantern active_profile DB sync error:", e);
//             }
//           }
//         } else {
//           showToast(data.error || "Failed to set active profile.", true);
//           console.error("[ERROR] Backend response:", data);
//         }
//       } catch (err) {
//         console.error("[ERROR] set_active_smart failed:", err);
//         showToast("Error setting active profile.", true);
//       }
//     });
//   }


//   // Immediate "Set Active Now"
//   // const setActiveNowBtn = document.getElementById("setActiveNowBtn");
//   // if (setActiveNowBtn) {
//   //   setActiveNowBtn.addEventListener("click", async () => {
//   //     const target_type = document.getElementById("target_type")?.value;   // 'eui64' | 'group_id'
//   //     const target_value = document.getElementById("target_value")?.value.trim();
//   //     const active_profile = Number(
//   //       document.getElementById("active_profile")?.value
//   //     );

//   //     if (!target_type || !target_value || Number.isNaN(active_profile)) {
//   //       showToast("Missing Target or Active Profile.", true);
//   //       return;
//   //     }

//   //     const payload = {
//   //       target_type,
//   //       target_value,
//   //       active_profile,
//   //       lantern_id: currentLanternId || null,
//   //     };

//   //     console.log("[time-profile] Sending set_active_profile_smart payload:", payload);

//   //     try {
//   //       const res = await fetch(`${API_BASE}/api/time_profile/set_active_smart`, {
//   //         method: "POST",
//   //         headers: { "Content-Type": "application/json" },
//   //         body: JSON.stringify(payload),
//   //       });

//   //       const data = await res.json().catch(() => ({}));
//   //       if (res.ok) {
//   //         showToast(data.message || "Active profile set!");

//   //         // still update DB-side lantern active_profile if in lantern mode
//   //         if (currentLanternId) {
//   //           try {
//   //             await fetch(
//   //               `${API_BASE}/api/time_profile/lantern/${encodeURIComponent(
//   //                 currentLanternId
//   //               )}/active`,
//   //               {
//   //                 method: "POST",
//   //                 headers: { "Content-Type": "application/json" },
//   //                 body: JSON.stringify({ active_profile }),
//   //               }
//   //             );
//   //           } catch (e) {
//   //             console.error("[time-profile] Lantern active_profile DB sync error:", e);
//   //           }
//   //         }
//   //       } else {
//   //         showToast(data.error || "Failed to set active profile.", true);
//   //         console.error("[ERROR] Backend response:", data);
//   //       }
//   //     } catch (err) {
//   //       console.error("[ERROR] set_active_profile_smart failed:", err);
//   //       showToast("Error setting active profile.", true);
//   //     }
//   //   });
//   // }

//   const activeScheduleBtn = document.getElementById("activeScheduleBtn");
//   if (activeScheduleBtn) {
//     activeScheduleBtn.addEventListener("click", async () => {
//       // const target_type = document.getElementById("target_type")?.value;      // 'eui64' | 'group_id'
//       // const target_value = document.getElementById("target_value")?.value.trim();
//       const { target_type, target_value } = getCmdTarget();

//       const active_profile = Number(
//         document.getElementById("active_profile")?.value
//       );
//       const scheduleInput =
//         document.getElementById("active_schedule_time")?.value;

//       if (!target_type || !target_value) {
//         showToast("Please select target type and target value.", true);
//         return;
//       }

//       if (Number.isNaN(active_profile)) {
//         showToast("Invalid active profile index.", true);
//         return;
//       }

//       if (!scheduleInput) {
//         showToast("Please select schedule time for active profile.", true);
//         return;
//       }

//       const scheduledTimeLocal = scheduleInput.replace("T", " ");
//       const parts = scheduledTimeLocal.split(/[- :]/).map(Number);
//       if (parts.length !== 5 || parts.some(isNaN)) {
//         showToast("Invalid date/time format.", true);
//         return;
//       }

//       const body = {
//         target_type,
//         target_value,
//         active_profile,
//         scheduledTime: scheduledTimeLocal,
//         lantern_id: currentLanternId || null, // optional hint
//       };

//       console.log("[DEBUG] Active profile schedule payload (smart):", body);

//       try {
//         const res = await fetch(`${API_BASE}/api/time_profile/active_schedules`, {
//           method: "POST",
//           headers: { "Content-Type": "application/json" },
//           body: JSON.stringify(body),
//         });

//         if (!res.ok) {
//           const txt = await res.text();
//           console.error("[ERROR] Failed to schedule active profile:", txt);
//           showToast("Failed to schedule active profile: " + txt, true);
//           return;
//         }

//         const data = await res.json();
//         console.log("[DEBUG] Active profile schedule response:", data);
//         showToast("✅ Active profile schedule created!");

//         await loadActiveSchedules();
//       } catch (err) {
//         console.error("[ERROR] Active profile schedule request failed:", err);
//         showToast("Error scheduling active profile. Check console.", true);
//       }
//     });
//   } else {
//     console.warn("[ACTIVE-SCHEDULE] activeScheduleBtn not found in DOM");
//   }


//   // Initial loads & polling
//   await loadSchedules();
//   setInterval(loadSchedules, 5000);

//   await loadActiveSchedules();
//   setInterval(loadActiveSchedules, 7000);
// };


// s5-web/assets/js/views/time-profile.js
import { getApiBase } from '../config.js';
const API_BASE = getApiBase();

import { initGroupTarget } from './group-lantern.js';

function uiProfileNumber(backendProfileId) {
  const n = Number(backendProfileId);
  return Number.isInteger(n) ? `P${n}` : "-";
}

function logTimeProfileSavePayload(scopeType, scopeId, backendProfileId) {
  console.log(
    `TIME_PROFILE_SAVE_PAYLOAD|ui_profile=${uiProfileNumber(backendProfileId)}|backend_p_id=${backendProfileId}|scope_type=${scopeType}|scope_id=${scopeId || "-"}`
  );
}

function logTimeProfileSelect(selectedProfileId, matchedProfileId = selectedProfileId) {
  console.log(
    `TIME_PROFILE_SELECT|selected_label=${uiProfileNumber(selectedProfileId)}|selected_p_id=${selectedProfileId}|matched_profile_p_id=${matchedProfileId ?? "-"}`
  );
}

const ENDPOINTS = {
  DEVICES: `${API_BASE}/api/devices`,
  OTBR_PRIMARY: `${API_BASE}/api/otbr`,
  OTBR_LEGACY: `${API_BASE}/api/otbr/list`,
};

const TIME_PROFILE_PUSH_DISABLED_MESSAGE =
  "Profile saved in server only. Remote FTD time-profile push is disabled for this firmware.";

let timeProfileSchedulePollId = null;
let activeProfileSchedulePollId = null;
let sendTimeProfileInFlight = false;
let scheduleTimeProfileInFlight = false;
let activeProfileNowInFlight = false;
let activeProfileScheduleInFlight = false;
let groupSelectedHandler = null;

export function viewTimeProfile() {
  return `
  <div class="scene-wrapper">
    <div class="scene-content">
      <div class="timeprofile-container">
        <!-- Header -->
        <div class="tp-header">
          <div>
            <h2 id="tp-title" class="tp-title">
              <span class="tp-title-icon" aria-hidden="true">🎭</span>
              <span>Scene Management</span>
            </h2>
            <p id="lanternMetaInfo" class="tp-subtitle">
              Manage lantern brightness schedules, bind profiles to lanterns, and control active profiles.
            </p>
          </div>
        </div>

        <!-- Lantern Binding + Target Selection -->
        <section class="card-section center-card">
          <h3 class="tp-section-title">🔗 Lantern Binding</h3>
          <p class="tp-section-subtitle">Configure individual lanterns or group targets for profile management</p>

          <div class="lantern-flex-row">
            <!-- LEFT: Single Lantern -->
            <section class="card-section side-card">
              <h4 class="tp-section-subtitle" style="font-size:15px; font-weight:600; margin-bottom:16px;">Single Lantern</h4>

              <div class="lantern-context-row">
                <div class="row-pair">
                  <div class="lantern-id-block">
                    <label for="lantern_context_id">Lantern ID</label>
                    <input
                      id="lantern_context_id"
                      placeholder="e.g. JRB3-01-A"
                      class="lantern-input"
                    />
                  </div>

                  <div class="target-block">
                    <label for="target_value">EUI64</label>
                    <input
                      id="target_value"
                      placeholder="EUI64 will appear here"
                      class="lantern-input"
                      readonly
                    />
                  </div>
                </div>

                <div class="button-row" style="justify-content: flex-end;">
                  <button id="lanternContextBtn">
                    <span aria-hidden="true">✓</span>
                    <span>Set Lantern</span>
                  </button>
                </div>
              </div>
            </section>

            <!-- RIGHT: Group Lantern -->
            <section class="card-section side-card">
              <h4 class="tp-section-subtitle" style="font-size:15px; font-weight:600; margin-bottom:16px;">Group Lantern</h4>

              <div class="target-row" style="margin-bottom:16px;">
                <label for="group_target_value">Target (Group ID)</label>
                <input id="group_target_value" placeholder="e.g. JRB3-A" class="lantern-input"/>
                <input type="hidden" id="cmd_target_type" value="" />
                <input type="hidden" id="cmd_target_value" value="" />
              </div>

              <div class="button-row" style="justify-content: flex-end;">
                <button id="groupTargetBtn">
                  <span aria-hidden="true">✓</span>
                  <span>Set Target</span>
                </button>
              </div>
            </section>
          </div>
        </section>

        <!-- Schedulers row -->
        <div class="tp-grid-2">
          <!-- Time Profile Scheduler -->
          <section class="card-section side-card" style="height: 600px;">
            <h3 class="tp-section-title">
              <span class="tp-section-icon" aria-hidden="true">📅</span>
              <span>Schedule Time Profile Table</span>
            </h3>
            <p class="tp-section-subtitle">
              Configure when to push profile tables to nodes/groups, including single or full-set distribution.
            </p>

            <label>Schedule Mode</label>
            <div class="schedule-mode-inline" id="schedule_mode_group">
              <label class="schedule-chip" title="Send only the selected profile index">
                <input type="radio" name="schedule_scope" value="single" checked />
                <span class="chip-label">
                  <span aria-hidden="true">📄</span>
                  <span>Single Profile</span>
                </span>
              </label>

              <label class="schedule-chip" title="Send all profiles (p0 - p5) in sequence">
                <input type="radio" name="schedule_scope" value="full_set" />
                <span class="chip-label">
                  <span aria-hidden="true">📚</span>
                  <span>Full Set (p0 - p5)</span>
                </span>
              </label>
            </div>

            <label for="schedule_profile">Profile (for Single Mode)</label>
            <select id="schedule_profile" title="Which profile index to schedule in Single mode">
              <option value="0">P0</option>
              <option value="1">P1</option>
              <option value="2">P2</option>
              <option value="3">P3</option>
              <option value="4">P4</option>
              <option value="5">P5</option>
            </select>

            <label for="schedule_time">Activation Time</label>
            <input
              type="datetime-local"
              id="schedule_time"
              title="Local date/time when the server should start pushing this profile"
            />

            <label for="schedule_gap">Send Gap (seconds)</label>
            <select id="schedule_gap" title="Delay between sending to each node/group member">
              <option value="5">5 seconds</option>
              <option value="10">10 seconds</option>
              <option value="15">15 seconds</option>
              <option value="30">30 seconds</option>
            </select>

            <p class="small-note">
              <strong>Tip:</strong> Use a bigger gap (10–30&nbsp;s) for large groups to avoid congestion.
            </p>

            <div class="button-row" style="justify-content: flex-end; margin-top: 14px;">
              <button id="scheduleBtn" title="Create a schedule entry in the server">
                <span aria-hidden="true">➕</span>
                <span>Schedule</span>
              </button>
            </div>

            <h3 class="tp-section-title" style="margin-top: 24px;">
              <span class="tp-section-icon" aria-hidden="true">⏰</span>
              <span>Upcoming Activations</span>
            </h3>
            <p class="small-note">
              Rows will highlight in green when sent, red if failed, and briefly blink when just updated.
            </p>
            <table id="scheduleTable">
              <thead>
                <tr>
                  <th>Profile</th>
                  <th>Target</th>
                  <th>Time</th>
                  <th>Gap (s)</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody id="scheduleTableBody"></tbody>
            </table>
          </section>

          <!-- Active Profile Scheduler -->
          <section class="card-section side-card" style="height: 600px;">
            <h3 class="tp-section-title">
              <span class="tp-section-icon" aria-hidden="true">⚡</span>
              <span>Active Profile Scheduler</span>
            </h3>
            <p class="tp-section-subtitle">
              Decide which profile is active on the node/group now or at a scheduled time.
            </p>

            <label for="active_profile">Active Profile</label>
            <select id="active_profile" title="Which profile index should become active on the device">
              <option value="0">P0</option>
              <option value="1">P1</option>
              <option value="2">P2</option>
              <option value="3">P3</option>
              <option value="4">P4</option>
              <option value="5">P5</option>
            </select>

            <label for="active_schedule_time">Activation Time (Schedule)</label>
            <input
              type="datetime-local"
              id="active_schedule_time"
              title="Optional schedule time to switch active profile"
            />

            <div class="button-row">
              <button id="setActiveNowBtn" title="Immediately switch active profile on the target">
                <span aria-hidden="true">⚡</span>
                <span>Set Active Now</span>
              </button>
              <button
                id="activeScheduleBtn"
                class="btn-secondary"
                title="Create a scheduled active-profile change"
              >
                <span aria-hidden="true">🕐</span>
                <span>Schedule Active Profile</span>
              </button>
            </div>

            <p class="small-note">
              <strong>Note:</strong> Active profile controls which row the node actually uses at runtime.
            </p>

            <h3 class="tp-section-title" style="margin-top: 24px;">
              <span class="tp-section-icon" aria-hidden="true">📋</span>
              <span>Active Profile Schedules</span>
            </h3>
            <table id="activeScheduleTable">
              <thead>
                <tr>
                  <th>Profile</th>
                  <th>Target</th>
                  <th>Time</th>
                  <th>Status</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody id="activeScheduleTableBody"></tbody>
            </table>
          </section>
        </div>

        <!-- Profile Config + Chart -->
        <section class="card-section center-card">
          <h3 class="tp-section-title">
            <span class="tp-section-icon" aria-hidden="true">⚙️</span>
            <span>Time Profile Configuration</span>
          </h3>
          <p class="tp-section-subtitle">
            Edit brightness stages for the selected profile, save to DB, and visualize the night timeline.
          </p>

          <div
            id="profileConfig"
            style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 16px;"
          >
            <div>
              <label for="profile_select" style="margin-bottom: 4px;">Profile Index</label>
              <select id="profile_select" title="Select which profile row to edit"></select>
            </div>
            <div class="button-row" style="margin-top: 0;">
              <button id="sendProfileBtn" title="Send current table as a one-off CoAP command">
                <span aria-hidden="true">📤</span>
                <span>Send to Target</span>
              </button>
              <button
                id="exportProfileBtn"
                class="btn-secondary"
                title="Download this profile configuration as JSON"
              >
                <span aria-hidden="true">💾</span>
                <span>Export JSON</span>
              </button>
            </div>
          </div>

          <h3 class="tp-section-title" style="margin-top: 12px;">
            <span class="tp-section-icon" aria-hidden="true">🔆</span>
            <span>Brightness Stages</span>
          </h3>
          <p class="small-note">
            <strong>Hint:</strong> Click <em>Edit</em>, adjust hours &amp; brightness, then <em>Save</em> to persist in DB.
          </p>

          <form id="stageForm">
            <table>
              <thead>
                <tr>
                  <th>Stage</th>
                  <th>Enabled</th>
                  <th>Hour</th>
                  <th>Minute</th>
                  <th>Brightness (%)</th>
                </tr>
              </thead>
              <tbody id="stageTableBody"></tbody>
            </table>

            <div class="stage-actions-row">
              <div class="pager-controls">
                <button
                  type="button"
                  id="prevStagePage"
                  class="btn-ghost"
                  title="Go to previous profile index"
                >
                  ◀ Prev
                </button>
                <span id="stagePageInfo">P0</span>
                <button
                  type="button"
                  id="nextStagePage"
                  class="btn-ghost"
                  title="Go to next profile index"
                >
                  Next ▶
                </button>
              </div>

              <div class="stage-action-buttons">
                <button
                  type="button"
                  id="editBtn"
                  class="btn-ghost"
                  title="Unlock fields so you can edit times and brightness"
                >
                  ✏️ Edit
                </button>
                <button
                  type="button"
                  id="saveBtn"
                  title="Save changes to the backend (and lantern, if bound)"
                >
                  💾 Save
                </button>
                <button
                  type="submit"
                  id="showChartBtn"
                  class="btn-ghost"
                  title="Update the chart below using the current stages"
                >
                  📈 Show Chart
                </button>
              </div>
            </div>
          </form>

          <h3 class="tp-section-title" style="margin-top: 32px;">
            <span class="tp-section-icon" aria-hidden="true">📊</span>
            <span>Brightness Profile Timeline (19:00 – 07:00)</span>
          </h3>
          <p class="small-note">
            Visual step chart of how the brightness changes overnight. Useful for quick sanity checks with field teams.
          </p>
          <div class="chart-container">
            <canvas id="brightnessChart"></canvas>
          </div>
        </section>
      </div>

      <div id="groupEuiSidebar" class="sidebar">
        <div class="sidebar-header">
          <h4>Lanterns in Group</h4>
          <button id="closeGroupSidebar" class="sidebar-close" aria-label="Close">
            ✕
          </button>
        </div>

        <div id="groupEuiList">
          <!-- Table injected here -->
        </div>
      </div>

    </div>
  </div>
  <div id="toast"></div>
  `;
}

viewTimeProfile.afterRender = async function () {
  window.scrollTo(0, 0);

  if (timeProfileSchedulePollId) {
    clearInterval(timeProfileSchedulePollId);
    timeProfileSchedulePollId = null;
  }
  if (activeProfileSchedulePollId) {
    clearInterval(activeProfileSchedulePollId);
    activeProfileSchedulePollId = null;
  }
  if (groupSelectedHandler) {
    window.removeEventListener("tp:group-selected", groupSelectedHandler);
    groupSelectedHandler = null;
  }
  sendTimeProfileInFlight = false;
  scheduleTimeProfileInFlight = false;
  activeProfileNowInFlight = false;
  activeProfileScheduleInFlight = false;

  //const groupInputEl = document.getElementById("group_target_value");


  const toast = document.getElementById("toast");
  const showToast = (msg, isError = false) => {
    toast.innerText = msg;
    toast.style.backgroundColor = isError ? "#c0392b" : "#2f855a";
    toast.style.display = "block";
    setTimeout(() => (toast.style.display = "none"), 3000);
  };
  

  //----------------Group Lantern init TEST ----------------------
  const groupLantern = initGroupTarget({
  apiBase: API_BASE,
  showToast
});




const groupInputEl = document.getElementById("group_target_value");
const euiInputEl   = document.getElementById("target_value");

const cmdTypeEl = document.getElementById("cmd_target_type");
const cmdValEl  = document.getElementById("cmd_target_value");

function setCmdTarget(target_type, target_value) {
  if (cmdTypeEl) cmdTypeEl.value = target_type || "";
  if (cmdValEl)  cmdValEl.value  = target_value || "";
}

function getCmdTarget() {
  const ct = (cmdTypeEl?.value || "").trim();
  const cv = (cmdValEl?.value || "").trim();
  if (ct && cv) return { target_type: ct, target_value: cv };

  const groupId = (groupInputEl?.value || "").trim();
  if (groupId) return { target_type: "group_id", target_value: groupId.toUpperCase() };

  const eui64 = (euiInputEl?.value || "").trim();
  if (eui64) return { target_type: "eui64", target_value: eui64.replace(/^0x/i, "").toUpperCase() };

  return { target_type: "", target_value: "" };
}

function normalizeTarget(target_type, target_value) {
  const t = String(target_type || "").trim();
  const v = String(target_value || "").trim();
  if (!t || !v) return { targetType: "", targetValue: "" };

  const targetType = t;
  const targetValue =
    targetType === "group_id"
      ? v.toUpperCase()
      : v.replace(/^0x/i, "").toUpperCase(); // for eui64

  return { targetType, targetValue };
}

function readScheduleTarget(s) {
  const targetType = s.targetType ?? s.target_type ?? "";
  const targetValue =
    s.targetId ??
    s.targetValue ??
    s.target_value ??
    s.target_id ??
    "";
  return { targetType, targetValue };
}


//======================================
//helper function group-save branch
//======================================
async function fetchGroupLanternsEui64s(groupId) {
  const gid = String(groupId || "").trim().toUpperCase();
  if (!gid) return [];

  const res = await fetch(
    `${API_BASE}/api/time_profile/group/${encodeURIComponent(gid)}/eui64s`,
    { cache: "no-store" }
  );

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(txt || `Failed to fetch group members (${res.status})`);
  }

  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

async function fetchLanternBundle(lanternId) {
  const lid = String(lanternId || "").trim().toUpperCase();
  if (!lid) return null;

  const res = await fetch(
    `${API_BASE}/api/time_profile/lantern/${encodeURIComponent(lid)}`,
    { cache: "no-store" }
  );

  // If lantern has no bundle yet, backend may return 200 with is_new,
  // or might return 404 depending on your implementation.
  if (!res.ok) return null;

  return await res.json().catch(() => null);
}

function upsertProfileIntoArray(profiles, normalizedProfile) {
  const arr = Array.isArray(profiles) ? [...profiles] : [];
  const p_id = Number(normalizedProfile?.p_id);

  // remove any existing same p_id
  const filtered = arr.filter(p => Number(p?.p_id) !== p_id);

  filtered.push(normalizedProfile);
  filtered.sort((a, b) => Number(a.p_id) - Number(b.p_id));

  return filtered;
}

// Simple concurrency limiter (avoid hammering server)
async function mapLimit(items, limit, worker) {
  const results = [];
  const executing = new Set();

  for (const item of items) {
    const p = Promise.resolve().then(() => worker(item));
    results.push(p);
    executing.add(p);

    const cleanup = () => executing.delete(p);
    p.then(cleanup).catch(cleanup);

    if (executing.size >= limit) {
      await Promise.race(executing);
    }
  }
  return Promise.allSettled(results);
}

async function saveProfileToGroup({ groupId, normalizedProfile }) {
  const gid = String(groupId || "").trim().toUpperCase();
  if (!gid) throw new Error("Missing groupId");

  const profiles = upsertProfileIntoArray(allProfiles, normalizedProfile);
  const activeProfileValue = Number(document.getElementById("active_profile")?.value);
  const body = {
    profiles,
    active_profile: Number.isFinite(activeProfileValue) ? activeProfileValue : 0,
    profile_index: normalizedProfile.p_id,
    p_id: normalizedProfile.p_id,
    profile: normalizedProfile,
  };

  logTimeProfileSavePayload("group_id", gid, normalizedProfile.p_id);

  const res = await fetch(
    `${API_BASE}/api/time_profile/group/${encodeURIComponent(gid)}/profile`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }
  );

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(txt || `Failed to save group profile (${res.status})`);
  }

  allProfiles = profiles;
  showToast(`${uiProfileNumber(normalizedProfile.p_id)} saved for group ${gid}.`);
}


//======================================
// End helper functions end
//======================================

// Optional: listen for clicks and reload profiles if needed
// const groupBtn = document.getElementById("groupTargetBtn");
// if (groupBtn) {
//   groupBtn.addEventListener("click", async () => {
//     const groupId = (groupInputEl?.value || "").trim();
//     if (!groupId) {
//       showToast("Please enter a Group ID.", true);
//       return;
//     }

//     const normalized = groupId.toUpperCase();
//     setCmdTarget("group_id", normalized);
//     window.currentGroupId = normalized;

//     // call sidebar (use groupLantern if available)
//     if (groupLantern?.showGroupSidebar) {
//       await groupLantern.showGroupSidebar(normalized);
//     } else if (typeof showGroupSidebar === "function") {
//       await showGroupSidebar(normalized);
//     } else {
//       console.warn("[time-profile] showGroupSidebar not found");
//     }
//   });
// }

// const groupBtn = document.getElementById('groupTargetBtn');
// if (groupBtn) {
//   groupBtn.addEventListener('click', async () => {
//     const groupId = groupInput.value.trim();
//     if (!groupId) {
//       showToast('Please enter a Group ID.', true);
//       return;
//     }

//     // Set command target context for all “send/set active/schedule”
//     const cmdType = document.getElementById('cmd_target_type');
//     const cmdVal  = document.getElementById('cmd_target_value');
//     if (cmdType) cmdType.value = 'group_id';
//     if (cmdVal)  cmdVal.value  = groupId;

//     // optional: keep this for debugging
//     window.currentGroupId = groupId;

//     await showGroupSidebar(groupId);
//   });

//   // groupBtn.addEventListener('click', async () => {
//   //   // After sidebar is shown, you can reload profiles / bind device
//   //   console.log('[time-profile] Group target set:', document.getElementById('group_target_value').value);
//   //   await loadAllProfiles();
//   //   await bindLanternToDeviceFromDB();
//   // });
// }


    // ---------------- Lantern registration guard ----------------
  // Support both mount paths just in case (use whichever exists)
  const LANTERN_ENDPOINT_BASES = [
    //`${API_BASE}/api/lantern`,   // if mounted as /api/lantern
    `${API_BASE}/api/lanterns`,  // if mounted as /api/lanterns
  ];

  const normLanternId = (s) => String(s || '').trim().toUpperCase();

  async function fetchLanternBinding(lanternIdRaw) {
    const lantern_id = normLanternId(lanternIdRaw);
    if (!lantern_id) return { ok: false, status: 400, lantern_id: null, error: 'missing_lantern_id' };

    for (const base of LANTERN_ENDPOINT_BASES) {
      try {
        const url = `${base}/${encodeURIComponent(lantern_id)}`;
        const res = await fetch(url, { cache: 'no-store' });

        if (res.ok) {
          const dev = await res.json().catch(() => null);
          return { ok: true, lantern_id, device: dev, url };
        }

        // If not found, try next base (maybe different mount path)
        if (res.status === 404) continue;

        const txt = await res.text().catch(() => '');
        return { ok: false, status: res.status, lantern_id, error: txt || `HTTP ${res.status}` };
      } catch (e) {
        // try next base
        continue;
      }
    }

    return { ok: false, status: 404, lantern_id, error: 'lantern_not_registered' };
  }

  async function setLanternContextGuarded(lanternIdRaw, { silent = false } = {}) {
    const check = await fetchLanternBinding(lanternIdRaw);

    if (!check.ok) {
      if (!silent) {
        const shown = check.lantern_id ? ` ${check.lantern_id}` : '';
        showToast(`Lantern${shown} is not registered/bound yet. Please bind lantern_id to an FTD first.`, true);
      }
      return { ok: false, ...check };
    }

    // ✅ only here do we allow context to be set
    currentLanternId = check.lantern_id;
    window.currentLanternId = check.lantern_id;

    // keep input normalized if present
    const inp = document.getElementById('lantern_context_id');
    if (inp) inp.value = check.lantern_id;

    return check;
  }


    // ---------------- Lantern context detection ----------------
  // Priority:
  // 1) window.currentLanternId (if map sets it)
  // 2) URL hash: #/time-profile?lantern=JRB3-01-A
  // 3) URL search: ?lantern=JRB3-01-A
  function detectCurrentLanternId() {
    if (window.currentLanternId) {
      return String(window.currentLanternId).trim();
    }

    try {
      const hash = window.location.hash || '';
      const hashMatch = hash.match(/lantern=([^&]+)/);
      if (hashMatch) {
        return decodeURIComponent(hashMatch[1]).trim();
      }

      const params = new URLSearchParams(window.location.search);
      const q = params.get('lantern');
      if (q) return q.trim();
    } catch (e) {
      console.warn('[time-profile] lantern detection failed:', e);
    }
    return null;
  }

    let currentLanternId = detectCurrentLanternId();
    console.log('[time-profile] detected lantern =', currentLanternId);

    // ✅ validate detected context first (map/hash/url)
    if (currentLanternId) {
      const check = await setLanternContextGuarded(currentLanternId, { silent: true });
      if (!check.ok) {
        // fallback to global mode
        currentLanternId = null;
        window.currentLanternId = null;
        showToast(`Detected lantern is not registered. Switched to Global mode.`, true);
      }
    }

    // ---------------- Mode State ----------------
    // Initial mode is based on whether we have a valid lantern context.
    let uiMode = currentLanternId ? "lantern" : "global"; // "global" | "lantern" | "group"
    let currentGroupId = null;


    const titleEl = document.getElementById('tp-title');
    if (titleEl) {
      titleEl.textContent = currentLanternId
        ? `Time Profile Management – Lantern ${currentLanternId}`
        : `Scene Management`;
    }




  // ==================
  /*let currentLanternId = detectCurrentLanternId();
  console.log('[time-profile] currentLanternId =', currentLanternId);

  // keep global in sync too
  if (currentLanternId) {
    window.currentLanternId = currentLanternId;
  }


  // const titleEl = document.getElementById('tp-title');
  // if (titleEl && currentLanternId) {
  //   titleEl.textContent = `Time Profile Management – Lantern ${currentLanternId}`;
  // }

  // // optional: expose for debugging
  // window.__timeProfileContext = { currentLanternId };
  const titleEl = document.getElementById('tp-title');
  if (titleEl && currentLanternId) {
    titleEl.textContent = `Time Profile Management – Lantern ${currentLanternId}`;
  }*/
 //============================================
  // will hold what backend returns for this lantern
  let lanternMeta = null;

  // optional: expose for debugging
  window.__timeProfileContext = { currentLanternId };


  // ---------------- Stage table / defaults ----------------
  const stageNames = ["t_on", "t1", "t2", "t3", "t4", "t5", "t_off"];
  const defaultValues = {
    t_on:  { hour: 19, minute: 0,  brightness: 0, enabled: true  },
    t1:    { hour: 0,  minute: 0,  brightness: 0, enabled: false },
    t2:    { hour: 0,  minute: 0,  brightness: 0, enabled: false },
    t3:    { hour: 0,  minute: 0,  brightness: 0, enabled: false },
    t4:    { hour: 0,  minute: 0,  brightness: 0, enabled: false },
    t5:    { hour: 0,  minute: 0,  brightness: 0, enabled: false },
    t_off: { hour: 7,  minute: 0,  brightness: 0, enabled: true  },
  };
  const tbody = document.getElementById("stageTableBody");

  function populateStageTable(values = defaultValues) {
    tbody.innerHTML = "";
    stageNames.forEach((stage) => {
      const t = values[stage] || defaultValues[stage];
      const { hour = 0, minute = 0, brightness = 0, enabled = false } = t;
      const row = document.createElement("tr");
      row.innerHTML = `
        <td>${stage}</td>
        <td><input type="checkbox" class="enable" ${enabled ? "checked" : ""}></td>
        <td><input type="number" class="hour" min="0" max="23" value="${hour}"></td>
        <td><input type="number" class="minute" min="0" max="59" value="${minute}"></td>
        <td><input type="number" class="brightness" min="0" max="100" value="${brightness}"></td>
      `;
      tbody.appendChild(row);
    });
  }

  populateStageTable();

  function toggleStageInputs(disabled) {
    document.querySelectorAll("#stageTableBody input").forEach((i) => {
      i.disabled = disabled;
    });
  }
  toggleStageInputs(true);

  // ---------------- Chart.js ----------------
  const ctx = document.getElementById("brightnessChart").getContext("2d");
  const chart = new Chart(ctx, {
    type: "line",
    data: {
      labels: [],
      datasets: [
        {
          label: "Brightness (%)",
          data: [],
          backgroundColor: "rgba(75,192,192,0.3)",
          borderColor: "rgba(75,192,192,1)",
          fill: true,
          stepped: true,
        },
      ],
    },
    options: {
      responsive: true,
      scales: {
        x: { title: { display: true, text: "Time (HH:MM)" } },
        y: { min: 0, max: 100 },
      },
    },
  });

  function toMinutesFrom1900(h, m) {
    let t = h * 60 + m;
    if (t < 1140) t += 1440; // wrap after midnight
    return t - 1140;
  }

  function formatTimeFromMinutes(mins) {
    let t = (1140 + mins) % 1440;
    const hh = String(Math.floor(t / 60)).padStart(2, "0");
    const mm = String(t % 60).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  function updateChart() {
    const rows = document.querySelectorAll("#stageTableBody tr");
    const stages = [];

    rows.forEach((r) => {
      if (!r.querySelector(".enable").checked) return;
      stages.push({
        time: toMinutesFrom1900(
          parseInt(r.querySelector(".hour").value, 10),
          parseInt(r.querySelector(".minute").value, 10)
        ),
        brightness: parseInt(r.querySelector(".brightness").value, 10),
      });
    });

    stages.sort((a, b) => a.time - b.time);

    const labels = [];
    const data = [];

    for (let i = 0; i <= 720; i += 5) {
      labels.push(formatTimeFromMinutes(i));
      let current = 0;
      stages.forEach((s) => {
        if (i >= s.time) current = s.brightness;
      });
      data.push(current);
    }

    chart.data.labels = labels;
    chart.data.datasets[0].data = data;
    chart.update();
  }

  document.getElementById("stageForm").onsubmit = (e) => {
    e.preventDefault();
    updateChart();
    document.querySelector(".chart-container").scrollIntoView({ behavior: "smooth" });
  };

  // ---------------- Edit / Save ----------------
  document.getElementById("editBtn").onclick = () => {
    toggleStageInputs(false);
    showToast("Stage table is now editable.");
  };

  document.getElementById("saveBtn").onclick = async () => {
    const rows = document.querySelectorAll("#stageTableBody tr");
    const stageObj = {};

    rows.forEach((r) => {
      const stage = r.cells[0].innerText.trim();
      stageObj[stage] = {
        h: parseInt(r.querySelector(".hour").value, 10),
        m: parseInt(r.querySelector(".minute").value, 10),
        d: parseInt(r.querySelector(".brightness").value, 10),
        en: r.querySelector(".enable").checked,
      };
    });

    const p_id = Number(document.getElementById("profile_select")?.value);
  if (!Number.isFinite(p_id)) {
    showToast("Missing profile ID", true);
    return;
  }

  const normalizedProfile = {
    p_id,
    t_on:  { ...stageObj.t_on,  en: stageObj.t_on.en  ?? true  },
    t1:    stageObj.t1,
    t2:    stageObj.t2,
    t3:    stageObj.t3,
    t4:    stageObj.t4,
    t5:    stageObj.t5,
    t_off: { ...stageObj.t_off, en: stageObj.t_off.en ?? true  },
  };

  // ✅ 1) GROUP MODE FIRST (Group ID only workflow)
  const { target_type, target_value } = getCmdTarget();
  if (target_type === "group_id") {
    try {
      await saveProfileToGroup({
        groupId: target_value,
        normalizedProfile,
      });
      toggleStageInputs(true);
      updateChart();
    } catch (e) {
      console.error("[group-save] error:", e);
      showToast(`Group save failed: ${e.message || e}`, true);
    }
    return; // ✅ do NOT do lantern/global save
  }

  // ✅ 2) LANTERN MODE (single lantern context)
  const lanternId = (window.currentLanternId || currentLanternId || "").trim();
  if (lanternId) {
    try {
      const idx = allProfiles.findIndex(p => Number(p.p_id) === p_id);
      if (idx !== -1) allProfiles[idx] = normalizedProfile;
      else {
        allProfiles.push(normalizedProfile);
        allProfiles.sort((a, b) => Number(a.p_id) - Number(b.p_id));
      }

      const activeProfileValue = Number(document.getElementById("active_profile")?.value);
      const body = {
        profiles: allProfiles,
        active_profile: Number.isFinite(activeProfileValue) ? activeProfileValue : 0,
        profile_index: p_id,
        p_id,
        profile: normalizedProfile,
      };

      logTimeProfileSavePayload("lantern_id", lanternId, p_id);

      const saveRes = await fetch(
        `${API_BASE}/api/time_profile/lantern/${encodeURIComponent(lanternId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      );

      if (!saveRes.ok) {
        const txt = await saveRes.text().catch(() => "");
        showToast("Failed to save lantern profile: " + txt, true);
        return;
      }

      showToast(`Profile saved for lantern ${lanternId}.`);
      toggleStageInputs(true);
      updateChart();
    } catch (err) {
      console.error("[time-profile] lantern save error:", err);
      showToast("Error saving lantern profile.", true);
    }
    return;
  }

  // ✅ 3) GLOBAL TEMPLATE MODE
  try {
    const payload = {
      profileIndex: p_id,
      profile_index: p_id,
      p_id,
      profile: normalizedProfile,
      stages: [
        normalizedProfile.t_on,
        normalizedProfile.t1,
        normalizedProfile.t2,
        normalizedProfile.t3,
        normalizedProfile.t4,
        normalizedProfile.t5,
        normalizedProfile.t_off,
      ],
    };

    logTimeProfileSavePayload("global", "config", p_id);

    const saveRes = await fetch(`${API_BASE}/api/time_profile/update_profile`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!saveRes.ok) {
      const txt = await saveRes.text().catch(() => "");
      showToast("Failed to save profile: " + txt, true);
      return;
    }

    showToast("Profile saved.");
    toggleStageInputs(true);
    updateChart();
  } catch (err) {
    console.error(err);
    showToast("Error saving profile.", true);
  }
};
  // ---------------- Lantern → Device auto-binding (EUI-64 / group) -------------
  async function bindLanternToDeviceFromDB() {
    if (!currentLanternId) return;

    const lanternKey = String(currentLanternId).trim().toUpperCase();

    try {
      // 1) Prefer lantern binding endpoint (authoritative)
      const resLantern = await fetch(
        `${API_BASE}/api/lanterns/${encodeURIComponent(lanternKey)}`,
        { cache: "no-store" }
      );

      if (resLantern.ok) {
        const dev = await resLantern.json();
        applyDeviceBindingToUI(dev, lanternKey);
        return;
      }

      // 2) Fallback to devices list (filtered locally)
      const resAll = await fetch(ENDPOINTS.DEVICES, { cache: "no-store" });
      if (!resAll.ok) return;

      const dataAll = await resAll.json();
      const list = Array.isArray(dataAll) ? dataAll : (dataAll ? [dataAll] : []);

      const match = list.find(d =>
        String(d.lantern_id || d.lanternId || "").trim().toUpperCase() === lanternKey
      );

      if (!match) {
        console.warn("[time-profile] No device found for lantern", lanternKey);
        return;
      }

      applyDeviceBindingToUI(match, lanternKey);
    } catch (err) {
      console.error("[time-profile] bindLanternToDeviceFromDB error:", err);
    }
  }

  function applyDeviceBindingToUI(dev, lanternKey) {
  const eui64 = String(dev.eui64 || dev.EUI64 || dev.eui || "").trim();

  const targetValInput = document.getElementById("target_value");

  if (eui64 && targetValInput) {
    targetValInput.value = eui64.toUpperCase(); 
    setCmdTarget("eui64", eui64.replace(/^0x/i, "").toUpperCase());
  }

  const metaEl = document.getElementById("lanternMetaInfo");
  if (metaEl) {
    metaEl.textContent =
      `Lantern mode: ${lanternKey} — EUI-64: ${eui64.toUpperCase()}`;
  }

  console.log("[time-profile] Lantern binding applied:", { lanternKey, eui64 });
}

/*
  function applyDeviceBindingToUI(dev, lanternKey) {
    const nodeId  = dev.node_id  || dev.nodeId  || null;
    const groupId = dev.group_id || dev.group   || null;
    const otbrId  = dev.otbr_id  || dev.otbrId  || null;
    const eui64   = String(dev.eui64 || dev.EUI64 || dev.eui || "").trim();

    const targetTypeSel  = document.getElementById("target_type");
    const targetValInput = document.getElementById("target_value");

    if (eui64 && targetTypeSel && targetValInput) {
      targetTypeSel.value = "eui64";
      targetValInput.value = eui64.toUpperCase();
    } else if (groupId && targetTypeSel && targetValInput) {
      targetTypeSel.value = "group_id";
      targetValInput.value = String(groupId).trim();
    } else if (targetValInput) {
      targetValInput.value = "";
    }

    const metaEl = document.getElementById("lanternMetaInfo");
    if (metaEl) {
      const parts = [];
      if (eui64) parts.push(`EUI-64: ${eui64.toUpperCase()}`);
      if (nodeId) parts.push(`node_id: ${nodeId}`);
      if (groupId) parts.push(`group: ${groupId}`);
      if (otbrId) parts.push(`OTBR: ${otbrId}`);
      metaEl.textContent = `Lantern mode: ${lanternKey}` + (parts.length ? ` — ${parts.join(", ")}` : "");
    }

    console.log("[time-profile] Lantern binding applied:", { lanternKey, eui64, nodeId, groupId, otbrId });
  }
*/
  // async function bindLanternToDeviceFromDB() {
  //   if (!currentLanternId) return;

  //   try {
  //     let devices = [];

  //     // 1) Try filtered query by lantern_id
  //     try {
  //       const res = await fetch(
  //         `${ENDPOINTS.DEVICES}?lantern_id=${encodeURIComponent(currentLanternId)}`,
  //         { cache: 'no-store' }
  //       );
  //       if (res.ok) {
  //         const data = await res.json();
  //         if (Array.isArray(data)) {
  //           devices = data;
  //         } else if (data && typeof data === 'object') {
  //           devices = [data];
  //         }
  //       }
  //     } catch (e) {
  //       console.warn('[time-profile] filtered device query failed, fallback to full list:', e);
  //     }

  //     // 2) Fallback: load all devices + filter in JS
  //     if (!devices.length) {
  //       try {
  //         const resAll = await fetch(ENDPOINTS.DEVICES, { cache: 'no-store' });
  //         if (resAll.ok) {
  //           const dataAll = await resAll.json();
  //           if (Array.isArray(dataAll)) {
  //             devices = dataAll.filter((d) => {
  //               const lid = (d.lantern_id || d.lanternId || '').trim();
  //               return lid.toUpperCase() === currentLanternId.toUpperCase();
  //             });
  //           }
  //         }
  //       } catch (e) {
  //         console.error('[time-profile] failed to load full device list:', e);
  //       }
  //     }

  //     if (!devices.length) {
  //       console.warn('[time-profile] No device found for lantern', currentLanternId);
  //       const metaEl = document.getElementById('lanternMetaInfo');
  //       if (metaEl) {
  //         metaEl.textContent += ' — no Device row found for this lantern.';
  //       }
  //       return;
  //     }

  //     // Usually 1 device per lantern_id
  //     const dev = devices[0];

  //     const nodeId  = dev.node_id  || dev.nodeId  || null;
  //     const groupId = dev.group_id || dev.group   || null;
  //     const otbrId  = dev.otbr_id  || dev.otbrId  || null;
  //     const eui64   = (dev.eui64 || dev.EUI64 || dev.eui || '').trim();

  //     const targetTypeSel   = document.getElementById('target_type');
  //     const targetValInput  = document.getElementById('target_value');

  //     // 🔽 NEW: Prefer EUI-64 as target
  //     if (eui64 && targetTypeSel && targetValInput) {
  //       targetTypeSel.value = 'eui64';
  //       targetValInput.value = eui64.toUpperCase();
  //     } else if (groupId && targetTypeSel && targetValInput) {
  //       targetTypeSel.value = 'group_id';
  //       targetValInput.value = String(groupId).trim();
  //     }

  //     // Decorate info line
  //     const metaEl = document.getElementById('lanternMetaInfo');
  //     if (metaEl) {
  //       let parts = [];
  //       if (eui64) parts.push(`EUI-64: ${eui64.toUpperCase()}`);
  //       if (nodeId) parts.push(`node_id: ${nodeId}`);
  //       if (groupId) parts.push(`group: ${groupId}`);
  //       if (otbrId) parts.push(`OTBR: ${otbrId}`);

  //       if (parts.length) {
  //         metaEl.textContent = `Lantern mode: ${currentLanternId} — ${parts.join(', ')}`;
  //       } else {
  //         metaEl.textContent = `Lantern mode: ${currentLanternId} — device found but missing IDs.`;
  //       }
  //     }

  //     console.log('[time-profile] Lantern device binding:', {
  //       currentLanternId,
  //       eui64,
  //       nodeId,
  //       groupId,
  //       otbrId,
  //     });
  //   } catch (err) {
  //     console.error('[time-profile] bindLanternToDeviceFromDB error:', err);
  //   }
  // }


  // ---------------- Profiles (from config.json via API or per-lantern via DB) ----------------
  let allProfiles = [];
  let lastSelectedProfileId = 0;

  const profileSelect = document.getElementById("profile_select");

  function loadProfileToTable(profile) {
    const values = {};
    stageNames.forEach((stage) => {
      const t = profile[stage] || defaultValues[stage];
      values[stage] = {
        hour: t.h ?? t.hour,
        minute: t.m ?? t.minute,
        brightness: t.d ?? t.brightness,
        enabled: t.en ?? defaultValues[stage].enabled,
      };
    });
    populateStageTable(values);
    toggleStageInputs(true);
    updateChart();
  }

  async function loadGroupTemplateProfiles(groupId) {
    const gid = String(groupId || "").trim().toUpperCase();
    if (!gid) throw new Error("Missing groupId");

    const resGroup = await fetch(
      `${API_BASE}/api/time_profile/group/${encodeURIComponent(gid)}/profile`,
      { cache: "no-store" }
    );
    if (resGroup.ok) {
      const bundle = await resGroup.json().catch(() => null);
      if (Array.isArray(bundle?.profiles) && bundle.profiles.length > 0) {
        return {
          profiles: bundle.profiles,
          usedGlobal: false,
          sourceLantern: null,
          groupId: gid,
        };
      }
    }

    // Fallback: global template (template only, not saving global)
    const resGlobal = await fetch(`${API_BASE}/api/time_profile/get_profiles`, { cache: "no-store" });
    if (!resGlobal.ok) {
      const txt = await resGlobal.text().catch(() => "");
      throw new Error(txt || `Failed to load global template (${resGlobal.status})`);
    }
    const globalProfiles = await resGlobal.json();

    return {
      profiles: Array.isArray(globalProfiles) ? globalProfiles : [],
      usedGlobal: true,
      sourceLantern: null,
      groupId: gid,
    };
  }

  async function loadAllProfiles() {
    try {
      allProfiles = [];
      lanternMeta = null;

      console.log("[TP STATE]", { uiMode, currentLanternId, currentGroupId, cmd: getCmdTarget() });


      // ✅ 0) GROUP MODE
      if (uiMode === "group" && currentGroupId) {
        const tpl = await loadGroupTemplateProfiles(currentGroupId);
        allProfiles = tpl.profiles;

        // rebuild dropdown
        profileSelect.innerHTML = "";
        allProfiles.forEach((p) => {
          const opt = document.createElement("option");
          opt.value = p.p_id;
          opt.textContent = uiProfileNumber(p.p_id);
          profileSelect.appendChild(opt);
        });

        const metaEl = document.getElementById("lanternMetaInfo");
        if (metaEl) {
          metaEl.textContent = tpl.usedGlobal
            ? `Group mode: ${tpl.groupId} — using GLOBAL template (no group profile saved yet).`
            : `Group mode: ${tpl.groupId} — saved group profile loaded.`;
        }

        if (allProfiles.length > 0) {
          const first = allProfiles.find(p => Number(p.p_id) === 0) || allProfiles[0];
          logTimeProfileSelect(Number(first?.p_id ?? 0), Number(first?.p_id ?? 0));
          loadProfileToTable(first);
        }
        return; // ✅ stop here
      }

      // ✅ 1) LANTERN MODE (only when uiMode says lantern)
      if (uiMode === "lantern" && currentLanternId) {
        console.log("[time-profile] loading per-lantern profiles for", currentLanternId);

        const resLantern = await fetch(
          `${API_BASE}/api/time_profile/lantern/${encodeURIComponent(currentLanternId)}`,
          { cache: "no-store" }
        );

        if (!resLantern.ok) {
          const txt = await resLantern.text();
          console.error("[time-profile] lantern load failed:", txt);
          showToast("Failed to load lantern profiles, fallback to global.", true);
        } else {
          const data = await resLantern.json();
          lanternMeta = data;

          if (Array.isArray(data.profiles) && data.profiles.length > 0) {
            allProfiles = data.profiles;
          } else {
            console.log("[time-profile] lantern has no profiles yet, fallback to global template");
          }
        }
      }

      // ✅ 2) GLOBAL MODE fallback
      if (uiMode !== "lantern" || !currentLanternId || allProfiles.length === 0) {
        const resGlobal = await fetch(`${API_BASE}/api/time_profile/get_profiles`, {
          cache: "no-store",
        });
        if (!resGlobal.ok) {
          const txt = await resGlobal.text();
          console.error("[time-profile] global profile load failed:", txt);
          showToast("Failed to load global profiles", true);
          return;
        }
        const globalProfiles = await resGlobal.json();
        if (allProfiles.length === 0) {
          allProfiles = globalProfiles;
        }
      }

      // rebuild dropdown
      profileSelect.innerHTML = "";
      allProfiles.forEach((p) => {
        const opt = document.createElement("option");
        opt.value = p.p_id;
        opt.textContent = uiProfileNumber(p.p_id) + (p.active ? " (Active)" : "");
        profileSelect.appendChild(opt);
      });

      // meta
      const metaEl = document.getElementById("lanternMetaInfo");
      if (metaEl) {
        if (uiMode === "lantern" && currentLanternId) {
          const active = lanternMeta?.active_profile;
          const isNew = lanternMeta?.is_new;

          if (isNew || !Array.isArray(lanternMeta?.profiles) || lanternMeta.profiles.length === 0) {
            metaEl.textContent = `Lantern mode: ${currentLanternId} – no saved profiles in DB yet (using global template).`;
          } else {
            metaEl.textContent = `Lantern mode: ${currentLanternId} – DB active_profile: ${uiProfileNumber(active ?? 0)}, profiles: ${lanternMeta.profiles.length}.`;
          }

          if (lanternMeta?.eui64) metaEl.textContent += ` EUI-64: ${lanternMeta.eui64}`;
        } else {
          metaEl.textContent = "Global template mode – no specific lantern bound.";
        }
      }

      // sync active_profile dropdown in lantern mode only
      const activeSel = document.getElementById("active_profile");
      if (activeSel && uiMode === "lantern" && currentLanternId) {
        const ap = Number(lanternMeta?.active_profile);
        activeSel.value = Number.isFinite(ap) ? String(ap) : "0";
      }

      if (allProfiles.length > 0) {
        const first = allProfiles.find(p => Number(p.p_id) === 0) || allProfiles[0];
        logTimeProfileSelect(Number(first?.p_id ?? 0), Number(first?.p_id ?? 0));
        loadProfileToTable(first);
      }
    } catch (err) {
      console.error("[time-profile] loadAllProfiles error:", err);
      showToast("Failed to load profiles", true);
    }

    const desired = Number.isFinite(lastSelectedProfileId)
      ? lastSelectedProfileId
      : 0;

    const sel = allProfiles.find(p => Number(p.p_id) === desired) || allProfiles.find(p => Number(p.p_id) === 0) || allProfiles[0];
    if (sel) {
      profileSelect.value = String(sel.p_id);
      logTimeProfileSelect(desired, Number(sel.p_id));
      loadProfileToTable(sel);
    }

  }


  groupSelectedHandler = async (ev) => {
    const gid = String(ev.detail?.groupId || "").trim().toUpperCase();
    if (!gid) return;

    uiMode = "group";
    currentGroupId = gid;

    // group mode means NOT lantern mode
    currentLanternId = null;
    window.currentLanternId = null;

    setCmdTarget("group_id", gid);

    lanternMeta = null;
    allProfiles = [];
    await loadAllProfiles();

    showToast(`Group mode enabled: ${gid}`);
  };
  window.addEventListener("tp:group-selected", groupSelectedHandler);




  // async function loadAllProfiles() {
  //   try {
  //     if (currentLanternId) {
  //       console.log('[time-profile] loading per-lantern profiles for', currentLanternId);
  //       const resLantern = await fetch(
  //         `${API_BASE}/api/time_profile/lantern/${encodeURIComponent(currentLanternId)}`,
  //         { cache: 'no-store' }
  //       );

  //       if (!resLantern.ok) {
  //         const txt = await resLantern.text();
  //         console.error('[time-profile] lantern load failed:', txt);
  //         showToast('Failed to load lantern profiles, fallback to global.', true);
  //       } else {
  //         const data = await resLantern.json();
  //         lanternMeta = data;   // ⭐ keep full response

  //         if (Array.isArray(data.profiles) && data.profiles.length > 0) {
  //           allProfiles = data.profiles;
  //         } else {
  //           console.log('[time-profile] lantern has no profiles yet, fallback to global template');
  //         }
  //       }
  //     }

  //     // If not in lantern mode OR lantern has no profiles yet → use global template
  //     if (!currentLanternId || allProfiles.length === 0) {
  //       const resGlobal = await fetch(`${API_BASE}/api/time_profile/get_profiles`, {
  //         cache: 'no-store',
  //       });
  //       if (!resGlobal.ok) {
  //         const txt = await resGlobal.text();
  //         console.error('[time-profile] global profile load failed:', txt);
  //         showToast('Failed to load global profiles', true);
  //         return;
  //       }
  //       const globalProfiles = await resGlobal.json();
  //       // If we are in lantern mode and had no profiles, use global as initial template
  //       if (allProfiles.length === 0) {
  //         allProfiles = globalProfiles;
  //       }
  //     }

  //     profileSelect.innerHTML = '';
  //     allProfiles.forEach((p) => {
  //       const opt = document.createElement('option');
  //       opt.value = p.p_id;
  //       opt.textContent = `Profile ${p.p_id}` + (p.active ? ' (Active)' : '');
  //       profileSelect.appendChild(opt);
  //     });

  //     const metaEl = document.getElementById('lanternMetaInfo');
  //     if (metaEl) {
  //       if (currentLanternId) {
  //         const active = lanternMeta?.active_profile;
  //         const isNew = lanternMeta?.is_new;

  //         if (isNew || !Array.isArray(lanternMeta?.profiles) || lanternMeta.profiles.length === 0) {
  //           metaEl.textContent = `Lantern mode: ${currentLanternId} – no saved profiles in DB yet (using global template).`;
  //         } else {
  //           metaEl.textContent = `Lantern mode: ${currentLanternId} – DB active_profile: ${active ?? 0}, profiles: ${lanternMeta.profiles.length}.`;
  //         }

  //         if (lanternMeta?.eui64) {
  //           metaEl.textContent += ` EUI-64: ${lanternMeta.eui64}`;
  //         }
  //       } else {
  //         metaEl.textContent = 'Global template mode – no specific lantern bound.';
  //       }
  //     }

  //     // 🔽 NEW: sync DB active_profile -> dropdown when in lantern mode
  //     const activeSel = document.getElementById('active_profile');
  //     if (activeSel && currentLanternId) {
  //       const ap = Number(lanternMeta?.active_profile);
  //       if (Number.isFinite(ap)) {
  //         activeSel.value = String(ap);
  //       } else {
  //         // fallback if DB has no value yet
  //         activeSel.value = '0';
  //       }
  //     }


  //     if (allProfiles.length > 0) {
  //       loadProfileToTable(allProfiles[0]);
  //     }
  //   } catch (err) {
  //     console.error('[time-profile] loadAllProfiles error:', err);
  //     showToast('Failed to load profiles', true);
  //   }
  // }

  await loadAllProfiles();

  // After profiles + OTBR dropdown are loaded, if we’re in lantern mode,
  // auto-bind node_id / group / otbr from Device table.
  if (currentLanternId) {
    await bindLanternToDeviceFromDB();
  }

  // ---------------- Lantern context helper UI (manual binding) ----------------
  const lanternContextInput  = document.getElementById('lantern_context_id');
  const lanternContextLabel  = document.getElementById('lantern_context_label');
  const lanternContextBtn    = document.getElementById('lanternContextBtn');

  function refreshLanternContextUI() {
    if (!lanternContextLabel) return;
    if (currentLanternId) {
      lanternContextLabel.textContent = currentLanternId;
      if (lanternContextInput) {
        lanternContextInput.value = currentLanternId;
      }
    } else {
      lanternContextLabel.textContent = '(none)';
    }
  }

  refreshLanternContextUI();

  if (lanternContextBtn) {
    lanternContextBtn.onclick = async () => {
      const vRaw = lanternContextInput ? lanternContextInput.value.trim() : '';
      if (!vRaw) {
        showToast('Please enter a lantern ID for DB binding.', true);
        return;
      }

      const check = await setLanternContextGuarded(vRaw, { silent: false });
      if (!check.ok) return;

      // ✅ force lantern mode
      uiMode = "lantern";
      currentGroupId = null;
      setCmdTarget("", "");

      const titleEl = document.getElementById('tp-title');
      if (titleEl) titleEl.textContent = `Scene Management – Lantern ${currentLanternId}`;

      lanternMeta = null;
      allProfiles = [];
      await loadAllProfiles();
      await bindLanternToDeviceFromDB();

      showToast(`Lantern context set to ${currentLanternId}.`);
    };

    //   lanternContextBtn.addEventListener('click', async () => {
    //   const vRaw = lanternContextInput ? lanternContextInput.value.trim() : '';
    //   if (!vRaw) {
    //     showToast('Please enter a lantern ID for DB binding.', true);
    //     return;
    //   }

    //   // ✅ guard: only set context if lantern exists in DB
    //   const check = await setLanternContextGuarded(vRaw, { silent: false });
    //   if (!check.ok) {
    //     // do NOT change context
    //     return;
    //   }

    //   // Update title
    //   const titleEl = document.getElementById('tp-title');
    //   if (titleEl) {
    //     titleEl.textContent = `Time Profile Management – Lantern ${currentLanternId}`;
    //   }

    //   // Reset and reload in lantern mode (no route change)
    //   lanternMeta = null;
    //   allProfiles = [];
    //   await loadAllProfiles();
    //   await bindLanternToDeviceFromDB();

    //   showToast(`Lantern context set to ${currentLanternId}.`);
    // });

    // lanternContextBtn.addEventListener('click', async () => {
    //   const v = lanternContextInput ? lanternContextInput.value.trim() : '';
    //   if (!v) {
    //     showToast('Please enter a lantern ID for DB binding.', true);
    //     return;
    //   }

    //   // ✅ update BOTH local and global context
    //   currentLanternId = v;
    //   window.currentLanternId = v;

    //   // Update title + label
    //   const titleEl = document.getElementById('tp-title');
    //   if (titleEl) {
    //     titleEl.textContent = `Time Profile Management – Lantern ${v}`;
    //   }
    //   if (lanternContextLabel) {
    //     lanternContextLabel.textContent = v;
    //   }

    //   // // Reset and reload in lantern mode (no route change)
    //   // lanternMeta = null;
    //   // allProfiles = [];
    //   // await loadAllProfiles();

    //   // showToast(`Lantern context set to ${v}.`);
    //   // Reset and reload in lantern mode (no route change)
    //   lanternMeta = null;
    //   allProfiles = [];
    //   await loadAllProfiles();
    //   await bindLanternToDeviceFromDB();   // 🔽 NEW: auto-fill target selection

    //   showToast(`Lantern context set to ${v}.`);
    // });
  }

  // -------- Profile-level pagination (Prev/Next = switch profile 0–5) ------
  const stagePageInfo = document.getElementById("stagePageInfo");
  const prevStageBtn = document.getElementById("prevStagePage");
  const nextStageBtn = document.getElementById("nextStagePage");

  let profileIdOrder = allProfiles.map(p => p.p_id).sort((a, b) => a - b);
  let currentProfileIdx = profileIdOrder.indexOf(Number(profileSelect.value));
  if (currentProfileIdx < 0) currentProfileIdx = 0;

  function updateProfilePageLabel() {
    if (!stagePageInfo) return;
    const total = profileIdOrder.length || 1;
    const currentId = profileIdOrder[currentProfileIdx] ?? profileSelect.value ?? 0;
    stagePageInfo.textContent = `${uiProfileNumber(currentId)} of ${total}`;
    if (prevStageBtn) prevStageBtn.disabled = currentProfileIdx <= 0;
    if (nextStageBtn) nextStageBtn.disabled = currentProfileIdx >= total - 1;
  }

  function switchToProfileByIdx(idx) {
    if (idx < 0 || idx >= profileIdOrder.length) return;
    const profileId = profileIdOrder[idx];
    const sel = allProfiles.find(p => Number(p.p_id) === Number(profileId));
    if (sel) {
      profileSelect.value = String(profileId);
      logTimeProfileSelect(Number(profileId), Number(sel.p_id));
      loadProfileToTable(sel);
    }
    currentProfileIdx = idx;
    updateProfilePageLabel();
  }

  if (prevStageBtn) {
    prevStageBtn.onclick = () => {
      if (currentProfileIdx <= 0) return;
      switchToProfileByIdx(currentProfileIdx - 1);
    };
  }

  if (nextStageBtn) {
    nextStageBtn.onclick = () => {
      if (currentProfileIdx >= profileIdOrder.length - 1) return;
      switchToProfileByIdx(currentProfileIdx + 1);
    };
  }

  profileSelect.onchange = () => {
    lastSelectedProfileId = Number(profileSelect.value);
    const selectedId = Number(profileSelect.value);
    const idx = profileIdOrder.indexOf(selectedId);
    if (idx !== -1) {
      currentProfileIdx = idx;
    }
    const sel = allProfiles.find((p) => Number(p.p_id) === selectedId);
    if (sel) {
      logTimeProfileSelect(selectedId, Number(sel.p_id));
      loadProfileToTable(sel);
    }
    updateProfilePageLabel();
  };

  updateProfilePageLabel();

  // ---------------- Send Time Profile (manual, single) ----------------
  const sendProfileBtn = document.getElementById("sendProfileBtn");
  if (sendProfileBtn) {
    sendProfileBtn.onclick = async (event) => {
      event?.preventDefault();
      if (sendTimeProfileInFlight) {
        console.warn("[time-profile] duplicate Send to Target click ignored");
        return;
      }
      sendTimeProfileInFlight = true;
      sendProfileBtn.disabled = true;
      // const target_type = document.getElementById("target_type")?.value; // 'eui64' | 'group_id'
      // const target_value = document.getElementById("target_value")?.value.trim();
      try {
        const { target_type, target_value } = getCmdTarget();


        const index = parseInt(document.getElementById("profile_select").value, 10);
        const rows = document.querySelectorAll("#stageTableBody tr");

        const profileRaw = document.getElementById("profile_select")?.value;

        console.log("[time-profile debug]", {
          target_type,
          target_value,
          profileRaw,
          parsedIndex: index,
        });


        if (!target_type || !target_value || Number.isNaN(index)) {
          showToast("Missing Target or Profile Index", true);
          return;
        }

        const profile = {};
        rows.forEach((row) => {
          const stage = row.cells[0].innerText.trim();
          profile[stage] = {
            en: row.querySelector(".enable").checked,
            h: parseInt(row.querySelector(".hour").value, 10),
            m: parseInt(row.querySelector(".minute").value, 10),
            d: parseInt(row.querySelector(".brightness").value, 10),
          };
        });

        const isGroup = target_type === "group_id";

        const normalizedTargetValue = isGroup
          ? target_value.toUpperCase()
          : target_value.replace(/^0x/i, "").toUpperCase(); // for eui64

        const body = {
          index,
          profile_index: index,
          p_id: index,
          target_type,                 // 'eui64' or 'group_id'
          target_value: normalizedTargetValue,
          profile: { p_id: index, ...profile },
          ...(isGroup ? {} : { lantern_id: currentLanternId || null }), // ✅ only include for single-device flows
        };

        console.log("[time-profile] Sending smart time_profile payload:", body);


      // const body = {
      //   index,
      //   target_type,         // 'eui64' or 'group_id'
      //   target_value,
      //   profile,
      //   lantern_id: currentLanternId || null,  // optional hint if coming from map
      // };

      // console.log("[time-profile] Sending smart time_profile payload:", body);

        const res = await fetch(`${API_BASE}/api/time_profile/send_time_profile_smart`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });

        const data = await res.json().catch(() => ({}));
        console.log("[DEBUG] /send_time_profile_smart response:", data);

        if (res.ok) {
          const blocked = data.status === "blocked"
            || String(data.reason || data.message || "").toLowerCase().includes("disabled")
            || String(data.job?.detail || "").toLowerCase().includes("blocked=true");
          showToast(blocked ? TIME_PROFILE_PUSH_DISABLED_MESSAGE : (data.message || "Time Profile Sent!"));
        } else {
          showToast(data.error || "Failed to send profile.", true);
        }
      } catch (err) {
        console.error("[ERROR] send_time_profile_smart failed:", err);
        showToast("Error sending profile. Check console.", true);
      } finally {
        sendTimeProfileInFlight = false;
        sendProfileBtn.disabled = false;
      }
    };
  }

  // ---------------- Time Profile Scheduling (table-based) ----------------
  const scheduleProfileSelect = document.getElementById("schedule_profile");
  const scopeRadios = document.querySelectorAll("input[name='schedule_scope']");

  function applyScheduleModeUI() {
    const checked = document.querySelector("input[name='schedule_scope']:checked");
    const scope = checked ? checked.value : "single";

    if (scope === "full_set") {
      scheduleProfileSelect.disabled = true;
      scheduleProfileSelect.style.opacity = "0.5";
    } else {
      scheduleProfileSelect.disabled = false;
      scheduleProfileSelect.style.opacity = "1";
    }
  }

  scopeRadios.forEach((radio) => {
    radio.onchange = applyScheduleModeUI;
  });
  applyScheduleModeUI();

  async function loadSchedules() {
  try {
    const res = await fetch(`${API_BASE}/api/time_profile/schedules`, {
      cache: "no-store",
    });
    if (!res.ok) {
      const text = await res.text();
      console.error("[ERROR] Server returned:", text);
      showToast("Failed to load schedules", true);
      return;
    }

    const schedules = await res.json();

    const tbody = document.getElementById("scheduleTableBody");
    if (!tbody) {
      console.warn("[SCHEDULE] scheduleTableBody not found");
      return;
    }

    tbody.innerHTML = "";

    const now = new Date();

    schedules.forEach((s) => {
      const localTime = new Date(s.scheduledTime).toLocaleString();
      const row = document.createElement("tr");

      row.classList.remove("schedule-sent", "schedule-failed", "schedule-blink");

      if (s.status === "sent") row.classList.add("schedule-sent");
      if (s.status === "failed") row.classList.add("schedule-failed");

      if (s.status === "sent" && s.updatedAt) {
        const updated = new Date(s.updatedAt);
        if ((now - updated) / 1000 < 10) {
          row.classList.add("schedule-blink");
        }
      }

      const gapVal = s.gapSeconds != null ? s.gapSeconds : "";

      const { targetType, targetValue } = readScheduleTarget(s);

      row.innerHTML = `
        <td>${s.profileId == null ? '-' : uiProfileNumber(s.profileId)}</td>
        <td>${targetType}:${targetValue}</td>
        <td>${localTime}</td>
        <td>${gapVal}</td>
        <td>${s.status}</td>
        <td>
          <button type="button"
                  class="btn-ghost"
                  onclick="cancelSchedule('${s.id}')">
            Cancel
          </button>
        </td>
      `;

      tbody.appendChild(row);
    });
  } catch (err) {
    console.error("[ERROR] Failed to load schedules:", err);
    showToast("Failed to load schedules", true);
  }
}


  window.cancelSchedule = async function (id) {
    if (!id) return;
    try {
      const res = await fetch(`${API_BASE}/api/time_profile/schedules/${id}`, {
        method: "DELETE",
      });
      if (res.ok) {
        showToast("✅ Schedule cancelled.");
        await loadSchedules();
      } else {
        const text = await res.text();
        showToast("Failed to cancel schedule: " + text, true);
        console.error("[ERROR] Cancel schedule failed:", text);
      }
    } catch (err) {
      console.error("[ERROR] Cancel schedule error:", err);
      showToast("Error cancelling schedule.", true);
    }
  };

  // const scheduleBtn = document.getElementById("scheduleBtn");
  // if (scheduleBtn) {
  //   scheduleBtn.addEventListener("click", async () => {
  //     const scopeInput = document.querySelector("input[name='schedule_scope']:checked");
  //     const scope = scopeInput ? scopeInput.value : "single";

  //     const profileId = document.getElementById("schedule_profile").value;
  //     // const targetType = document.getElementById("target_type")?.value;
  //     // const targetId = document.getElementById("target_value")?.value.trim();
  //     const { target_type, target_value } = getCmdTarget();
  //     const { targetType, targetValue } = normalizeTarget(target_type, target_value);

  //     const scheduleInput = document.getElementById("schedule_time")?.value;
  //     const gapSeconds = Number(document.getElementById("schedule_gap")?.value || 5);

  //     if (scope === "single" && (profileId === "" || profileId == null)) {
  //       showToast("Please select a profile for Single mode.", true);
  //       return;
  //     }
  //     if (!targetType || !targetId) {
  //       showToast("Please select a target (node or group).", true);
  //       return;
  //     }
  //     if (!scheduleInput) {
  //       showToast("Please select a schedule time.", true);
  //       return;
  //     }

  //     const scheduledTimeLocal = scheduleInput.replace("T", " ");
  //     const parts = scheduledTimeLocal.split(/[- :]/).map(Number);
  //     if (parts.length !== 5 || parts.some(isNaN)) {
  //       showToast("Invalid date/time format.", true);
  //       return;
  //     }

  //     const body = {
  //       scope,
  //       profileId: scope === "single" ? Number(profileId) : null,

  //       // canonical
  //       targetType,
  //       targetValue,

  //       // backward compatibility (in case backend still reads these)
  //       target_type: targetType,
  //       target_value: targetValue,
  //       targetId: targetValue, // if backend/UI still uses targetId

  //       scheduledTime: scheduledTimeLocal,
  //       gapSeconds,
  //     };

  //     // const body = {
  //     //   scope,
  //     //   profileId: scope === "single" ? Number(profileId) : null,
  //     //   targetType,
  //     //   targetId,
  //     //   scheduledTime: scheduledTimeLocal,
  //     //   gapSeconds,
  //     // };

  //     console.log("[DEBUG] Scheduling payload:", body);

  //     try {
  //       const res = await fetch(`${API_BASE}/api/time_profile/schedules`, {
  //         method: "POST",
  //         headers: { "Content-Type": "application/json" },
  //         body: JSON.stringify(body),
  //       });

  //       if (!res.ok) {
  //         const txt = await res.text();
  //         console.error("[ERROR] Failed to schedule profile:", txt);
  //         showToast("Failed to schedule profile: " + txt, true);
  //         return;
  //       }

  //       const data = await res.json();
  //       showToast("✅ Profile schedule created!");
  //       console.log("[DEBUG] Scheduled profile response:", data);

  //       await loadSchedules();
  //     } catch (err) {
  //       console.error("[ERROR] Scheduling request failed:", err);
  //       showToast("Error scheduling profile. Check console for details.", true);
  //     }
  //   });
  const scheduleBtn = document.getElementById("scheduleBtn");
  if (scheduleBtn) {
    scheduleBtn.onclick = async (event) => {
      event?.preventDefault();
      if (scheduleTimeProfileInFlight) {
        console.warn("[time-profile] duplicate schedule click ignored");
        return;
      }
      scheduleTimeProfileInFlight = true;
      scheduleBtn.disabled = true;
      try {
        const scopeInput = document.querySelector("input[name='schedule_scope']:checked");
        const scope = scopeInput ? scopeInput.value : "single";

        const profileIdRaw = document.getElementById("schedule_profile")?.value;
        const scheduleInput = document.getElementById("schedule_time")?.value;
        const gapSeconds = Number(document.getElementById("schedule_gap")?.value || 5);

        const { target_type, target_value } = getCmdTarget();
        const { targetType, targetValue } = normalizeTarget(target_type, target_value);

        if (scope === "single" && (profileIdRaw === "" || profileIdRaw == null)) {
          showToast("Please select a profile for Single mode.", true);
          return;
        }

        // ✅ FIXED: use targetValue (not targetId)
        if (!targetType || !targetValue) {
          showToast("Please select a target (node or group).", true);
          return;
        }

        if (!scheduleInput) {
          showToast("Please select a schedule time.", true);
          return;
        }

        const scheduledTimeLocal = scheduleInput.replace("T", " ");

        const body = {
          scope,
          profileId: scope === "single" ? Number(profileIdRaw) : null,
          profile_index: scope === "single" ? Number(profileIdRaw) : null,

          // canonical
          targetType,
          targetValue,

          // backward compatibility (if backend still reads these)
          target_type: targetType,
          target_value: targetValue,
          targetId: targetValue,

          scheduledTime: scheduledTimeLocal,
          gapSeconds,
        };

        console.log("[DEBUG] Scheduling payload:", body);

        const res = await fetch(`${API_BASE}/api/time_profile/schedules`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });

        const data = await res.json().catch(() => ({}));

        if (!res.ok) {
          console.error("[ERROR] Failed to schedule profile:", data);
          showToast(data.error || "Failed to schedule profile.", true);
          return;
        }

        showToast("✅ Profile schedule created!");
        await loadSchedules(); // should populate the table
      } catch (err) {
        console.error("[ERROR] Scheduling request failed:", err);
        showToast("Error scheduling profile. Check console for details.", true);
      } finally {
        scheduleTimeProfileInFlight = false;
        scheduleBtn.disabled = false;
      }
    };
  

  } else {
    console.warn("scheduleBtn element not found!");
  }

  // ---------------- Active Profile Scheduling ----------------
  async function loadActiveSchedules() {
    try {
      const res = await fetch(`${API_BASE}/api/time_profile/active_schedules`, {
        cache: "no-store",
      });

      if (!res.ok) {
        const txt = await res.text();
        console.error("[ACTIVE-SCHEDULE] Server returned:", txt);
        showToast("Failed to load active profile schedules", true);
        return;
      }

      const schedules = await res.json();
      const tbody = document.getElementById("activeScheduleTableBody");
      if (!tbody) {
        console.warn("[ACTIVE-SCHEDULE] activeScheduleTableBody not found");
        return;
      }

      tbody.innerHTML = "";
      const now = new Date();

      schedules.forEach((s) => {
        const row = document.createElement("tr");
        row.classList.remove("schedule-sent", "schedule-failed", "schedule-blink");

        if (s.status === "sent") row.classList.add("schedule-sent");
        if (s.status === "failed") row.classList.add("schedule-failed");

        if (s.status === "sent" && s.updatedAt) {
          const updated = new Date(s.updatedAt);
          if ((now - updated) / 1000 < 10) {
            row.classList.add("schedule-blink");
          }
        }

        const localTime = s.scheduledTime
          ? new Date(s.scheduledTime).toLocaleString()
          : "-";

        const { targetType, targetValue } = readScheduleTarget(s);

        row.innerHTML = `
          <td>${s.activeProfile == null ? '-' : uiProfileNumber(s.activeProfile)}</td>
          <td>${targetType}:${targetValue}</td>
          <td>${localTime}</td>
          <td>${s.status}</td>
          <td>
            <button type="button"
                    class="btn-ghost"
                    onclick="cancelActiveSchedule('${s.id}')">
              Cancel
            </button>
          </td>
        `;

        tbody.appendChild(row);
      });
    } catch (err) {
      console.error("[ACTIVE-SCHEDULE] Failed to load active schedules:", err);
      showToast("Failed to load active profile schedules", true);
    }
  }

  window.cancelActiveSchedule = async function (id) {
    if (!id) return;

    try {
      const res = await fetch(`${API_BASE}/api/time_profile/active_schedules/${id}`, {
        method: "DELETE",
      });

      if (res.ok) {
        showToast("✅ Active profile schedule cancelled.");
        await loadActiveSchedules();
      } else {
        const txt = await res.text();
        console.error("[ACTIVE-SCHEDULE] Cancel failed:", txt);
        showToast("Failed to cancel active profile schedule: " + txt, true);
      }
    } catch (err) {
      console.error("[ACTIVE-SCHEDULE] Cancel error:", err);
      showToast("Error cancelling active profile schedule.", true);
    }
  };

  // Immediate "Set Active Now"
const setActiveNowBtn = document.getElementById("setActiveNowBtn");
if (setActiveNowBtn) {
  setActiveNowBtn.onclick = async (event) => {
    event?.preventDefault();
    if (activeProfileNowInFlight) {
      console.warn("[time-profile] duplicate Set Active Now click ignored");
      return;
    }
    activeProfileNowInFlight = true;
    setActiveNowBtn.disabled = true;
    try {
      const active_profile = Number(document.getElementById("active_profile")?.value);
      if (!Number.isFinite(active_profile)) {
        showToast("Missing Active Profile.", true);
        return;
      }

      // ✅ Single source of truth (set by Set Lantern / Set Target)
      const { target_type: targetType, target_value: targetId } = getCmdTarget();

      if (!targetType || !targetId) {
        showToast("Missing Target. Set Lantern (single) or Set Target (group).", true);
        return;
      }

      const normalizedTargetValue =
        targetType === "group_id"
          ? targetId.toUpperCase()
          : targetId.replace(/^0x/i, "").toUpperCase(); // eui64 normalize

      const payload = {
        target_type: targetType,
        target_value: normalizedTargetValue,
        active_profile,
        ...(targetType === "group_id" ? {} : { lantern_id: currentLanternId || null }),
      };

      console.log("[time-profile] Sending set_active_smart payload:", payload);

      const res = await fetch(`${API_BASE}/api/time_profile/set_active_smart`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = await res.json().catch(() => ({}));

      if (res.ok) {
        showToast(data.message || "Active profile queued!");

        // ✅ Only sync DB active_profile when in lantern mode AND single-device target
        if (currentLanternId && targetType !== "group_id") {
          try {
            await fetch(
              `${API_BASE}/api/time_profile/lantern/${encodeURIComponent(currentLanternId)}/active`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ active_profile }),
              }
            );
          } catch (e) {
            console.error("[time-profile] Lantern active_profile DB sync error:", e);
          }
        }
      } else {
        showToast(data.error || "Failed to set active profile.", true);
        console.error("[ERROR] Backend response:", data);
      }
    } catch (err) {
      console.error("[ERROR] set_active_smart failed:", err);
      showToast("Error setting active profile.", true);
    } finally {
      activeProfileNowInFlight = false;
      setActiveNowBtn.disabled = false;
    }
  };
}


  // // Immediate "Set Active Now"
  // const setActiveNowBtn = document.getElementById("setActiveNowBtn");
  // if (setActiveNowBtn) {
  //   setActiveNowBtn.addEventListener("click", async () => {
  //     const active_profile = Number(document.getElementById("active_profile")?.value);
  //     if (Number.isNaN(active_profile)) {
  //       showToast("Missing Active Profile.", true);
  //       return;
  //     }

  //     // ✅ GROUP MODE: user input is ONLY group_target_value
  //     const groupId = document.getElementById("group_target_value")?.value?.trim();

  //     // ✅ SINGLE MODE: target_value is EUI64 (already auto-filled by lantern binding)
  //     const eui64 = document.getElementById("target_value")?.value?.trim();

  //     // Decide mode automatically
  //     let target_type = "";
  //     let target_value = "";

  //     if (groupId) {
  //       target_type = "group_id";
  //       target_value = groupId;
  //     } else if (eui64) {
  //       target_type = "eui64";
  //       target_value = eui64;
  //     } else {
  //       showToast("Missing Target. Set Lantern (single) or Set Target (group).", true);
  //       return;
  //     }

  //     const payload = {
  //       target_type,
  //       target_value,
  //       active_profile,
  //       lantern_id: currentLanternId || null, // harmless for group mode
  //     };

  //     console.log("[time-profile] Sending set_active_smart payload:", payload);

  //     try {
  //       const res = await fetch(`${API_BASE}/api/time_profile/set_active_smart`, {
  //         method: "POST",
  //         headers: { "Content-Type": "application/json" },
  //         body: JSON.stringify(payload),
  //       });

  //       const data = await res.json().catch(() => ({}));

  //       if (res.ok) {
  //         showToast(data.message || "Active profile queued!");

  //         // Only sync DB active_profile when in lantern mode
  //         if (currentLanternId && !groupId) {
  //           try {
  //             await fetch(
  //               `${API_BASE}/api/time_profile/lantern/${encodeURIComponent(currentLanternId)}/active`,
  //               {
  //                 method: "POST",
  //                 headers: { "Content-Type": "application/json" },
  //                 body: JSON.stringify({ active_profile }),
  //               }
  //             );
  //           } catch (e) {
  //             console.error("[time-profile] Lantern active_profile DB sync error:", e);
  //           }
  //         }
  //       } else {
  //         showToast(data.error || "Failed to set active profile.", true);
  //         console.error("[ERROR] Backend response:", data);
  //       }
  //     } catch (err) {
  //       console.error("[ERROR] set_active_smart failed:", err);
  //       showToast("Error setting active profile.", true);
  //     }
  //   });
  // }



  const activeScheduleBtn = document.getElementById("activeScheduleBtn");
  if (activeScheduleBtn) {
    activeScheduleBtn.onclick = async (event) => {
      event?.preventDefault();
      if (activeProfileScheduleInFlight) {
        console.warn("[time-profile] duplicate active schedule click ignored");
        return;
      }
      activeProfileScheduleInFlight = true;
      activeScheduleBtn.disabled = true;
      try {
      // const target_type = document.getElementById("target_type")?.value;      // 'eui64' | 'group_id'
      // const target_value = document.getElementById("target_value")?.value.trim();
      

      const active_profile = Number(document.getElementById("active_profile")?.value);
      const { target_type, target_value } = getCmdTarget();

      console.log("[TP STATE]", {
        uiMode,
        currentLanternId,
        currentGroupId,
        cmd: { target_type, target_value },
      });

      const scheduleInput = document.getElementById("active_schedule_time")?.value;

      if (!target_type || !target_value) {
        showToast("Please select target type and target value.", true);
        return;
      }

      if (Number.isNaN(active_profile)) {
        showToast("Invalid active profile index.", true);
        return;
      }

      if (!scheduleInput) {
        showToast("Please select schedule time for active profile.", true);
        return;
      }

      const scheduledTimeLocal = scheduleInput.replace("T", " ");
      const parts = scheduledTimeLocal.split(/[- :]/).map(Number);
      if (parts.length !== 5 || parts.some(isNaN)) {
        showToast("Invalid date/time format.", true);
        return;
      }

      const body = {
        target_type,
        target_value,
        active_profile,
        scheduledTime: scheduledTimeLocal,
        lantern_id: currentLanternId || null, // optional hint
      };

      console.log("[DEBUG] Active profile schedule payload (smart):", body);

        const res = await fetch(`${API_BASE}/api/time_profile/active_schedules`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });

        if (!res.ok) {
          const txt = await res.text();
          console.error("[ERROR] Failed to schedule active profile:", txt);
          showToast("Failed to schedule active profile: " + txt, true);
          return;
        }

        const data = await res.json();
        console.log("[DEBUG] Active profile schedule response:", data);
        showToast("✅ Active profile schedule created!");

        await loadActiveSchedules();
      } catch (err) {
        console.error("[ERROR] Active profile schedule request failed:", err);
        showToast("Error scheduling active profile. Check console.", true);
      } finally {
        activeProfileScheduleInFlight = false;
        activeScheduleBtn.disabled = false;
      }
    };
  } else {
    console.warn("[ACTIVE-SCHEDULE] activeScheduleBtn not found in DOM");
  }


  // Initial loads & polling
  await loadSchedules();
  timeProfileSchedulePollId = setInterval(loadSchedules, 5000);

  await loadActiveSchedules();
  activeProfileSchedulePollId = setInterval(loadActiveSchedules, 7000);
};
