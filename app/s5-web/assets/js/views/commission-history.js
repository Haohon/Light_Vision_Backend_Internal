// // s5-web/assets/js/views/commission-history.js
// import { getApiBase } from '../config.js';
// import { navigate } from '../router.js';

// const API_BASE = getApiBase();

// // 🔹 View function (router expects a function)
// export function commissionHistory() {
//   return `
//     <section class="commission-page card">
//       <style>
//         .commission-page {
//           padding: 16px;
//           max-width: 1200px;
//           margin: 0 auto;
//           font-family: 'Roboto', sans-serif;
//         }

//         .commission-header {
//           display: flex;
//           justify-content: space-between;
//           align-items: center;
//           margin-bottom: 12px;
//         }

//         .commission-header h2 {
//           margin: 0;
//           font-size: 1.3rem;
//           display: flex;
//           align-items: center;
//           gap: 6px;
//         }

//         .commission-header button {
//           border: none;
//           border-radius: 6px;
//           padding: 6px 10px;
//           background: #265d73;
//           color: #fff;
//           font-size: 0.85rem;
//           cursor: pointer;
//         }

//         .commission-header button i {
//           margin-right: 4px;
//         }

//         .commission-card {
//           margin-bottom: 16px;
//           padding: 12px 14px;
//           border-radius: 8px;
//           background: #ffffff;
//           border: 1px solid #ddd;
//         }

//         .commission-card h3 {
//           margin: 0 0 10px 0;
//           font-size: 1rem;
//         }

//         .commission-filters {
//           display: flex;
//           gap: 8px;
//           flex-wrap: wrap;
//         }

//         .commission-filter-group {
//           min-width: 160px;
//         }

//         .commission-filter-group label {
//           font-size: 0.8rem;
//           display: block;
//           margin-bottom: 2px;
//           color: #4b5563;
//         }

//         .commission-filter-group input,
//         .commission-filter-group select {
//           width: 100%;
//           padding: 4px 6px;
//           border-radius: 6px;
//           border: 1px solid #d1d5db;
//           font-size: 0.85rem;
//           box-sizing: border-box;
//         }

//         .commission-filter-actions {
//           align-self: flex-end;
//         }

//         .commission-filter-actions button {
//           border: none;
//           border-radius: 6px;
//           padding: 6px 10px;
//           background: #007bff;
//           color: #fff;
//           font-size: 0.85rem;
//           cursor: pointer;
//         }

//         .commission-filter-actions button i {
//           margin-right: 4px;
//         }

//         /* 🔹 Table styling – match OTBR status table */
//         .table-container {
//           margin-top: 10px;
//           border: 1px solid #ddd;
//           border-radius: 8px;
//           overflow: hidden;
//           background-color: #fff;
//           max-height: 400px;
//           overflow-y: auto;
//         }

//         .table-container table {
//           border-collapse: collapse;
//           width: 100%;
//         }

//         .table-container th,
//         .table-container td {
//           padding: 8px 10px;
//           text-align: left;
//           border-bottom: 1px solid #eee;
//           font-size: 0.9rem;
//           vertical-align: top;
//         }

//         .table-container th {
//           background-color: #f7f7f7;
//           font-weight: 600;
//         }

//         .table-container th:first-child,
//         .table-container td:first-child {
//           width: 40px;
//           text-align: center;
//         }

//         .table-container tbody tr:nth-child(even) {
//           background-color: #fafafa;
//         }

//         .commission-table-empty,
//         .commission-table-error {
//           padding: 8px 10px;
//           text-align: center;
//           color: #666;
//         }

//         /* 🔹 Status badges – same feel as your FTD table */
//         .status-badge {
//           display: inline-block;
//           padding: 3px 8px;
//           border-radius: 12px;
//           font-size: 0.8rem;
//           font-weight: 600;
//           white-space: nowrap;
//         }

//         .status-uncommissioned {
//           background-color: #eee;
//           color: #555;
//         }

//         .status-started {
//           background-color: #fff3cd;
//           color: #856404;
//         }

//         .status-success {
//           background-color: #d4edda;
//           color: #155724;
//         }

//         .status-timeout {
//           background-color: #ffe8e1;
//           color: #c05621;
//         }

//         .status-failed {
//           background-color: #f8d7da;
//           color: #721c24;
//         }

//         .status-unknown {
//           background-color: #e2e3e5;
//           color: #41464b;
//         }

//         .status-info {
//           background-color: #e1ecff;
//           color: #1d4ed8;
//         }
//       </style>

//       <div class="commission-header">
//         <h2>
//           <i class="fa fa-history"></i>
//           Commission History
//         </h2>
//         <button id="btnBackManagement">
//           <i class="fa fa-arrow-left"></i>
//           Back to Management
//         </button>
//       </div>

//       <div class="commission-card">
//         <h3>Filters</h3>
//         <div class="commission-filters">
//           <div class="commission-filter-group">
//             <label>OTBR ID</label>
//             <input
//               id="filterOtbr"
//               placeholder="sripetaling01"
//             />
//           </div>

//           <div class="commission-filter-group">
//             <label>Target (Node / EUI64)</label>
//             <input
//               id="filterTarget"
//               placeholder="FCAE / 404CCAFF..."
//             />
//           </div>

//           <div class="commission-filter-group">
//             <label>Status</label>
//             <select id="filterStatus">
//               <option value="">All</option>
//               <option value="SUCCESS">SUCCESS</option>
//               <option value="ERROR">ERROR</option>
//               <option value="INFO">INFO</option>
//               <option value="TIMEOUT">TIMEOUT</option>
//             </select>
//           </div>

//           <div class="commission-filter-actions">
//             <button id="btnApplyFilter">
//               <i class="fa fa-search"></i>
//               Apply
//             </button>
//           </div>
//         </div>
//       </div>

//       <div class="commission-card">
//         <h3>Logs</h3>
//         <div class="table-container">
//           <table>
//             <thead>
//               <tr>
//                 <th>#</th>
//                 <th>Node ID</th>
//                 <th>EUI-64</th>
//                 <th>Status</th>
//                 <th>Reason</th>
//                 <th>Last Update (MYT)</th>
//               </tr>
//             </thead>
//             <tbody id="historyTbody">
//               <tr>
//                 <td colspan="6" class="commission-table-empty">
//                   Loading...
//                 </td>
//               </tr>
//             </tbody>
//           </table>
//         </div>
//       </div>
//     </section>
//   `;
// }

// // 🔹 After-render hook
// commissionHistory.afterRender = function () {
//   const tbody     = document.getElementById('historyTbody');
//   const fOtbr     = document.getElementById('filterOtbr');
//   const fTarget   = document.getElementById('filterTarget');
//   const fStatus   = document.getElementById('filterStatus');
//   const btnFilter = document.getElementById('btnApplyFilter');
//   const btnBack   = document.getElementById('btnBackManagement');

//   // Back button → go to management dashboard
//   btnBack?.addEventListener('click', (e) => {
//     e.preventDefault();
//     navigate('#/management'); // adjust if you have a dedicated management route
//   });

//   function toMYT(dateStr) {
//     if (!dateStr) return '-';
//     const d = new Date(dateStr);
//     return d.toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur' });
//   }

//   function getStatusAndClass(row) {
//     const payloadStatus = row.payload && row.payload.status;
//     const raw = (payloadStatus || row.status || 'uncommissioned').toLowerCase();

//     if (!raw || raw === 'uncommissioned') {
//       return { label: 'UNCOMMISSIONED', cls: 'status-uncommissioned' };
//     }
//     if (raw === 'started') {
//       return { label: 'COMMISSIONING…', cls: 'status-started' };
//     }
//     if (raw === 'success' || raw === 'commissioned') {
//       return { label: 'COMMISSIONED', cls: 'status-success' };
//     }
//     if (raw === 'timeout') {
//       return { label: 'TIMEOUT', cls: 'status-timeout' };
//     }
//     if (raw === 'failed' || raw === 'error') {
//       return { label: 'FAILED', cls: 'status-failed' };
//     }
//     if (raw === 'info') {
//       return { label: 'INFO', cls: 'status-info' };
//     }
//     return { label: raw.toUpperCase(), cls: 'status-unknown' };
//   }

//   function getNodeId(row) {
//     if (row.payload && row.payload.node_id) return row.payload.node_id;
//     return row.node_id || row.target_id || '-';
//   }

//   function getEui64(row) {
//     if (row.payload && row.payload.eui64) return row.payload.eui64;
//     return row.target_id || '-';
//   }

//   function getReason(row) {
//     if (row.payload && row.payload.reason) return row.payload.reason;
//     if (row.message) return row.message;
//     return '-';
//   }

//   function getLastUpdate(row) {
//     if (row.payload && row.payload.timestamp) {
//       // Already in +08:00 format from your backend
//       return row.payload.timestamp;
//     }
//     if (row.created_at) return toMYT(row.created_at);
//     return '-';
//   }

//   async function loadHistory() {
//     if (!tbody) return;

//     // Build query params fresh every call
//     const params = new URLSearchParams();
//     params.set('limit', '200');

//     const otbrVal   = fOtbr?.value.trim();
//     const targetVal = fTarget?.value.trim();
//     const statusVal = fStatus?.value;

//     if (otbrVal)   params.set('otbr_id',   otbrVal);
//     if (targetVal) params.set('target_id', targetVal);
//     if (statusVal) params.set('status',    statusVal);

//     // Show loading row and clear previous content
//     tbody.innerHTML = `
//       <tr>
//         <td colspan="6" class="commission-table-empty">
//           Loading...
//         </td>
//       </tr>
//     `;

//     try {
//       const res  = await fetch(`${API_BASE}/api/commissioning/history?${params.toString()}`);
//       const data = await res.json();

//       if (!data.ok || !data.rows || !data.rows.length) {
//         tbody.innerHTML = `
//           <tr>
//             <td colspan="6" class="commission-table-empty">
//               No records found
//             </td>
//           </tr>
//         `;
//         return;
//       }

//       // Build rows first, then replaceChildren to avoid appending
//       const newRows = data.rows.map((row, idx) => {
//         const tr = document.createElement('tr');

//         const nodeId     = getNodeId(row);
//         const eui64      = getEui64(row);
//         const reason     = getReason(row);
//         const lastUpdate = getLastUpdate(row);
//         const { label, cls } = getStatusAndClass(row);

//         const badge = `
//           <span class="status-badge ${cls}">
//             ${label}
//           </span>
//         `;

//         tr.innerHTML = `
//           <td>${idx + 1}</td>
//           <td>${nodeId}</td>
//           <td>${eui64}</td>
//           <td>${badge}</td>
//           <td>${reason}</td>
//           <td>${lastUpdate}</td>
//         `;

//         return tr;
//       });

//       // 🔹 Hard overwrite existing rows
//       tbody.replaceChildren(...newRows);
//     } catch (err) {
//       console.error('[CommissionHistory] error:', err);
//       tbody.innerHTML = `
//         <tr>
//           <td colspan="6" class="commission-table-error">
//             Error loading data
//           </td>
//         </tr>
//       `;
//     }
//   }

//   btnFilter?.addEventListener('click', (e) => {
//     e.preventDefault();
//     loadHistory();
//   });

//   // First load
//   loadHistory();
// };



// s5-web/assets/js/views/commission-history.js
import { getApiBase } from '../config.js';
import { navigate } from '../router.js';
import { socket } from '../socket.js';  // ✅ Named import (NOT default)

const API_BASE = getApiBase();
const COMMISSION_SOCKET_EVENT = 'commission_status_update'; 
// ⬆️ Make sure your backend emits this event name via Socket.IO

// 🔹 View function (router expects a function)
export function commissionHistory() {
  return `
    <section class="commission-page card">
      <div class="commission-header">
        <h2>
          <i data-lucide="history"></i>
          Commission History
        </h2>
        <button id="btnBackManagement">
          <i data-lucide="arrow-left"></i>
          Back to Management
        </button>
      </div>

      <div class="commission-card">
        <h3>Filters</h3>
        <div class="commission-filters">
          <div class="commission-filter-group">
            <label>OTBR ID</label>
            <input
              id="filterOtbr"
              placeholder="sripetaling01"
            />
          </div>

          <div class="commission-filter-group">
            <label>Target (Node / EUI64)</label>
            <input
              id="filterTarget"
              placeholder="FCAE / 404CCAFF..."
            />
          </div>

          <div class="commission-filter-group">
            <label>Status</label>
            <select id="filterStatus">
              <option value="">All</option>
              <option value="SUCCESS">SUCCESS</option>
              <option value="ERROR">ERROR</option>
              <option value="INFO">INFO</option>
              <option value="TIMEOUT">TIMEOUT</option>
            </select>
          </div>

          <div class="commission-filter-actions">
            <button id="btnApplyFilter">
              <i data-lucide="search"></i>
              Apply
            </button>
          </div>
        </div>
      </div>

      <div class="commission-card">
        <h3>Logs</h3>
        <div class="table-container">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Node ID</th>
                <th>EUI-64</th>
                <th>Status</th>
                <th>Reason</th>
                <th>Last Update (MYT)</th>
              </tr>
            </thead>
            <tbody id="historyTbody">
              <tr>
                <td colspan="6" class="commission-table-empty">
                  Loading...
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
  `;
}

// 🔹 After-render hook
commissionHistory.afterRender = function () {
  const tbody     = document.getElementById('historyTbody');
  const fOtbr     = document.getElementById('filterOtbr');
  const fTarget   = document.getElementById('filterTarget');
  const fStatus   = document.getElementById('filterStatus');
  const btnFilter = document.getElementById('btnApplyFilter');
  const btnBack   = document.getElementById('btnBackManagement');

  // Back button → go to management dashboard
  btnBack?.addEventListener('click', (e) => {
    e.preventDefault();
    navigate('#/management'); // adjust if needed
  });

  function toMYT(dateStr) {
    if (!dateStr) return '-';
    const d = new Date(dateStr);
    return d.toLocaleString('en-MY', { timeZone: 'Asia/Kuala_Lumpur' });
  }

  function getStatusAndClass(row) {
    const payloadStatus = row.payload && row.payload.status;
    const raw = (payloadStatus || row.status || 'uncommissioned').toLowerCase();

    if (!raw || raw === 'uncommissioned') {
      return { label: 'UNCOMMISSIONED', cls: 'status-uncommissioned' };
    }
    if (raw === 'started') {
      return { label: 'COMMISSIONING…', cls: 'status-started' };
    }
    if (raw === 'success' || raw === 'commissioned') {
      return { label: 'COMMISSIONED', cls: 'status-success' };
    }
    if (raw === 'timeout') {
      return { label: 'TIMEOUT', cls: 'status-timeout' };
    }
    if (raw === 'failed' || raw === 'error') {
      return { label: 'FAILED', cls: 'status-failed' };
    }
    if (raw === 'info') {
      return { label: 'INFO', cls: 'status-info' };
    }
    return { label: raw.toUpperCase(), cls: 'status-unknown' };
  }

  function getNodeId(row) {
    if (row.payload && row.payload.node_id) return row.payload.node_id;
    return row.node_id || row.target_id || '-';
  }

  function getEui64(row) {
    if (row.payload && row.payload.eui64) return row.payload.eui64;
    return row.target_id || '-';
  }

  function getReason(row) {
    if (row.payload && row.payload.reason) return row.payload.reason;
    if (row.message) return row.message;
    return '-';
  }

  function getLastUpdate(row) {
    if (row.payload && row.payload.timestamp) {
      // Already in +08:00 format from your backend
      return row.payload.timestamp;
    }
    if (row.created_at) return toMYT(row.created_at);
    return '-';
  }

  // 🔹 options.showLoading controls the "Loading..." row
  async function loadHistory(options = {}) {
    const { showLoading = true } = options;

    if (!tbody) return;

    const params = new URLSearchParams();
    params.set('limit', '200');

    const otbrVal   = fOtbr?.value.trim();
    const targetVal = fTarget?.value.trim();
    const statusVal = fStatus?.value;

    if (otbrVal)   params.set('otbr_id',   otbrVal);
    if (targetVal) params.set('target_id', targetVal);
    if (statusVal) params.set('status',    statusVal);

    if (showLoading) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="commission-table-empty">
            Loading...
          </td>
        </tr>
      `;
    }

    try {
      const res  = await fetch(`${API_BASE}/api/commissioning/history?${params.toString()}`);
      const data = await res.json();

      if (!data.ok || !data.rows || !data.rows.length) {
        tbody.innerHTML = `
          <tr>
            <td colspan="6" class="commission-table-empty">
              No records found
            </td>
          </tr>
        `;
        return;
      }

      const newRows = data.rows.map((row, idx) => {
        const tr = document.createElement('tr');

        const nodeId     = getNodeId(row);
        const eui64      = getEui64(row);
        const reason     = getReason(row);
        const lastUpdate = getLastUpdate(row);
        const { label, cls } = getStatusAndClass(row);

        const badge = `
          <span class="status-badge ${cls}">
            ${label}
          </span>
        `;

        tr.innerHTML = `
          <td>${idx + 1}</td>
          <td>${nodeId}</td>
          <td>${eui64}</td>
          <td>${badge}</td>
          <td>${reason}</td>
          <td>${lastUpdate}</td>
        `;

        return tr;
      });

      tbody.replaceChildren(...newRows);
    } catch (err) {
      console.error('[CommissionHistory] error:', err);
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="commission-table-error">
            Error loading data
          </td>
        </tr>
      `;
    }
  }

  // 🔹 Manual filter apply → show loading
  btnFilter?.addEventListener('click', (e) => {
    e.preventDefault();
    loadHistory({ showLoading: true });
  });

  // 🔹 Socket.IO realtime updates – no loading, debounced
  if (socket && socket.connected !== undefined) {
    // clear old handler if exists to avoid duplicates
    if (commissionHistory._socketHandler) {
      socket.off('commission_status_update', commissionHistory._socketHandler);
    }
    if (commissionHistory._reloadTimer) {
      clearTimeout(commissionHistory._reloadTimer);
      commissionHistory._reloadTimer = null;
    }

    const scheduleReload = () => {
      // debounce: if multiple events arrive in a burst, refresh once
      if (commissionHistory._reloadTimer) {
        clearTimeout(commissionHistory._reloadTimer);
      }
      commissionHistory._reloadTimer = setTimeout(() => {
        loadHistory({ showLoading: false });
      }, 300); // tweak delay if you want
    };

    commissionHistory._socketHandler = (payload) => {
      console.log('[CommissionHistory] Realtime update received:', payload);
      scheduleReload();
    };

    socket.on('commission_status_update', commissionHistory._socketHandler);
  } else {
    console.warn('[CommissionHistory] Socket.IO not available');
  }

  // First load → show loading
  loadHistory({ showLoading: true });

  if (window.lucide) lucide.createIcons();
};
