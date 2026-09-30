// s5-web/assets/js/views/register-ftd.js
export function viewRegisterFtd() {
  return `
  <div class="ftd-container">
    <h2>Register FTD Device</h2>

    <label for="otbrid">Target OTBR:</label>
    <select id="otbrid" name="otbrid" required></select>

    <form id="ftdForm">
      <label for="eui64">EUI-64:</label>
      <input type="text" id="eui64" name="eui64" required placeholder="e.g., 5ccf7fa123456789" />

      <div class="form-row">
        <div>
          <label for="nodeid">Node ID:</label>
          <input type="text" id="nodeid" name="nodeid" placeholder="e.g., FAFF" />
        </div>
        <div>
          <label for="groupid">Group ID:</label>
          <input type="text" id="groupid" name="groupid" placeholder="e.g., A5" />
        </div>
      </div>

      <div class="form-row">
        <div>
          <label for="lat">Latitude:</label>
          <input type="number" step="0.000001" id="lat" name="lat" placeholder="e.g., 3.123456" />
        </div>
        <div>
          <label for="lon">Longitude:</label>
          <input type="number" step="0.000001" id="lon" name="lon" placeholder="e.g., 101.654321" />
        </div>
      </div>

      <button type="submit">Register</button>
    </form>

    <!-- Confirmation Modal -->
    <div id="confirmModal" class="modal" style="display:none; position:fixed; top:0; left:0; width:100%; height:100%; background:rgba(0,0,0,0.4); justify-content:center; align-items:center; z-index:1000;">
      <div class="modal-content" style="background:white; padding:20px; border-radius:8px; max-width:400px; width:90%;">
        <h3 id="confirmText">Confirm action</h3>
        <label for="confirmPassword">Enter Password:</label>
        <input type="password" id="confirmPassword" style="width:100%; padding:6px; margin:8px 0; border-radius:4px; border:1px solid #ccc;" />
        <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:12px;">
          <button id="confirmYes" style="background:#2196f3; color:white;">Yes</button>
          <button id="confirmCancel" style="background:#ccc;">Cancel</button>
        </div>
      </div>
    </div>


    <div id="status"></div>
    <div id="mqtt-status">Waiting for FTD response...</div>

    <hr>

    <h3>Registered FTD List</h3>
    <input type="text" id="ftdFilter" placeholder="Filter by OTBR / Group / Node / Status" />

    <div style="overflow-x:auto;">
      <table>
        <thead>
          <tr>
            <th>EUI64</th>
            <th>Node ID</th>
            <th>Group ID</th>
            <th>OTBR ID</th>
            <th>Status</th>
            <th>Lat</th>
            <th>Lon</th>
            <th>Registered Time</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody id="ftdTableBody"></tbody>
      </table>
    </div>

    <div id="pagination"></div>
  </div>
  `;
}

import { getApiBase } from '../config.js';
import { socket } from '../socket.js';
const API_BASE = getApiBase();

// Provide both new and legacy endpoints in one place
const ENDPOINTS = {
  DEVICES: `${API_BASE}/api/devices`,
  DEVICE: (id) => `${API_BASE}/api/devices/${encodeURIComponent(id)}`,
  OTBR_PRIMARY: `${API_BASE}/api/otbr`,
  OTBR_LEGACY: `${API_BASE}/api/otbr/list`,
};

viewRegisterFtd.afterRender = function () {
  //const socket = io(); // assumes socket.io client is included globally

  socket.on('ftd_registration_response', (data) => {
    const el = document.getElementById("mqtt-status");
    if (el) {
      el.textContent = `${(data.status || 'info').toUpperCase()}: ${data.message || ''}`;
      el.style.color = data.status === "success" ? "green" : (data.status === "skipped" ? "orange" : "red");
    }
    loadFtdList();
  });

  let allDevices = [];
  let currentPage = 1;
  const rowsPerPage = 10;

  async function loadFtdList() {
    try {
      const res = await fetch(ENDPOINTS.DEVICES); // GET /api/devices
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      allDevices = Array.isArray(data) ? data : [];
      currentPage = 1;
      renderTable();
    } catch (err) {
      console.error("[loadFtdList] Failed:", err);
      const tbody = document.getElementById("ftdTableBody");
      if (tbody) tbody.innerHTML = `<tr><td colspan="9">Failed to load devices</td></tr>`;
    }
  }

  function niceTime(d) {
    // Support multiple timestamp fields across old/new models
    const raw =
      d.registered_at || d.createdAt || d.created_at || d.updatedAt || d.updated_at || d.ts_ms;
    if (!raw) return '-';
    const t = typeof raw === 'number' ? new Date(raw) : new Date(String(raw));
    return isNaN(t.getTime()) ? '-' : t.toLocaleString();
  }

  function renderTable() {
    const tbody = document.getElementById("ftdTableBody");
    tbody.innerHTML = "";

    if (!allDevices.length) {
      tbody.innerHTML = `<tr><td colspan="9">No devices found</td></tr>`;
      return;
    }

    const start = (currentPage - 1) * rowsPerPage;
    const end = start + rowsPerPage;
    const pageData = allDevices.slice(start, end);

    pageData.forEach(d => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${d.eui64 || '-'}</td>
        <td>${d.node_id || '-'}</td>
        <td>${d.group_id ?? '-'}</td>
        <td>${d.otbr_id || '-'}</td>
        <td>${d.status || '-'}</td>
        <td>${d.lat ?? '-'}</td>
        <td>${d.lon ?? '-'}</td>
        <td>${niceTime(d)}</td>
        <td>
          <button class="edit-btn" onclick="editFtd('${d.eui64}')">✏️</button>
          <button class="delete-btn" onclick="deleteFtd('${d.eui64}')">🗑️</button>
        </td>
      `;
      tbody.appendChild(tr);
    });

    renderPagination();
  }

  // Live filter
  const filterEl = document.getElementById("ftdFilter");
  filterEl.addEventListener("input", function () {
    const term = this.value.trim().toLowerCase();
    const filtered = allDevices.filter(d =>
      (d.otbr_id && d.otbr_id.toLowerCase().includes(term)) ||
      (d.group_id && String(d.group_id).toLowerCase().includes(term)) ||
      (d.node_id && d.node_id.toLowerCase().includes(term)) ||
      (d.status && d.status.toLowerCase().includes(term))
    );
    renderFilteredTable(filtered);
  });

  function renderFilteredTable(data) {
    const tbody = document.getElementById("ftdTableBody");
    tbody.innerHTML = "";

    if (!data || !data.length) {
      tbody.innerHTML = `<tr><td colspan="9">No matching devices</td></tr>`;
      return;
    }

    data.forEach(d => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${d.eui64 || '-'}</td>
        <td>${d.node_id || '-'}</td>
        <td>${d.group_id ?? '-'}</td>
        <td>${d.otbr_id || '-'}</td>
        <td>${d.status || '-'}</td>
        <td>${d.lat ?? '-'}</td>
        <td>${d.lon ?? '-'}</td>
        <td>${niceTime(d)}</td>
        <td>
          <button class="edit-btn" onclick="editFtd('${d.eui64}')">✏️</button>
          <button class="delete-btn" onclick="deleteFtd('${d.eui64}')">🗑️</button>
        </td>
      `;
      tbody.appendChild(tr);
    });
  }

  function renderPagination() {
    const totalPages = Math.ceil(allDevices.length / rowsPerPage);
    const paginationDiv = document.getElementById("pagination");
    paginationDiv.innerHTML = "";
    if (totalPages <= 1) return;

    for (let i = 1; i <= totalPages; i++) {
      const btn = document.createElement("button");
      btn.textContent = i;
      btn.disabled = i === currentPage;
      btn.onclick = () => { currentPage = i; renderTable(); };
      paginationDiv.appendChild(btn);
    }
  }

  // Global handlers (exposed to HTML buttons)
  // window.deleteFtd = async function (eui64) {
  //   if (!eui64) return alert("Invalid EUI64");
  //   if (!confirm(`Delete FTD ${eui64}?`)) return;
  //   try {
  //     const res = await fetch(ENDPOINTS.DEVICE(eui64), { method: 'DELETE' });
  //     const result = await res.json().catch(() => ({}));
  //     if (!res.ok) throw new Error(result.error || `HTTP ${res.status}`);
  //     alert(result.message || "Deleted successfully");
  //     loadFtdList();
  //   } catch (err) {
  //     console.error("[deleteFtd] Error:", err);
  //     alert("Failed to delete device — see console");
  //   }
  // };

  function normalizeEui64(v) {
  return String(v || '')
    .trim()
    .replace(/[^0-9a-fA-F]/g, '') // remove ":" "-" spaces etc
    .toLowerCase();
}

window.deleteFtd = async function (eui64) {
  const raw = eui64;                 // what user clicked / displayed
  const norm = normalizeEui64(eui64); // what backend should receive

  if (!norm) return alert("Invalid EUI64");

  if (!confirm(`Delete FTD ${raw}?\nThis will delete at OTBR first, then remove from DB.`)) return;

  try {
    const res = await fetch(ENDPOINTS.DEVICE(norm), { method: 'DELETE' });
    const result = await res.json().catch(() => ({}));

    if (!res.ok) throw new Error(result.error || result.message || `HTTP ${res.status}`);

    alert(result.message || "Deleted successfully");
    loadFtdList();
  } catch (err) {
    console.error("[deleteFtd] Error:", err);
    alert(`Delete failed: ${err.message}`);
  }
};


//   window.deleteFtd = async function (eui64) {
//   if (!eui64) return alert("Invalid EUI64");
//   if (!confirm(`Delete FTD ${eui64}?\nThis will delete at OTBR first, then remove from DB.`)) return;
//   try {
//     const res = await fetch(ENDPOINTS.DEVICE(eui64), { method: 'DELETE' });
//     const result = await res.json().catch(() => ({}));
//     if (!res.ok) throw new Error(result.error || `HTTP ${res.status}`);
//     alert(result.message || "Deleted successfully");
//     loadFtdList();
//   } catch (err) {
//     console.error("[deleteFtd] Error:", err);
//     alert(`Delete failed: ${err.message}`);
//   }
// };


  window.editFtd = function (eui64) {
    const tbody = document.getElementById("ftdTableBody");
    const tr = Array.from(tbody.querySelectorAll("tr"))
      .find(row => (row.cells[0]?.textContent || '').trim() === eui64);
    if (!tr) return alert("Device row not found");

    const actionTd = tr.cells[tr.cells.length - 1];
    const editBtn = actionTd.querySelector(".edit-btn");
    const deleteBtn = actionTd.querySelector(".delete-btn");
    editBtn.style.display = "none";
    deleteBtn.style.display = "none";

    const editableCols = [1, 2, 5, 6]; // Node ID, Group ID, Lat, Lon
    const originalValues = [];

    editableCols.forEach((i, idx) => {
      const cell = tr.cells[i];
      originalValues.push(cell.textContent.trim());
      cell.contentEditable = "true";
      cell.style.backgroundColor = "#dbf4fd";
      cell.style.border = "1px solid #ccc";
      cell.style.padding = "2px 4px";
      if (idx === 0) {
        cell.focus();
        const range = document.createRange();
        range.selectNodeContents(cell);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    });

    let saveBtn = actionTd.querySelector(".save-btn");
    if (!saveBtn) {
      saveBtn = document.createElement("button");
      saveBtn.textContent = "💾 Save";
      saveBtn.className = "save-btn";
      saveBtn.style.marginRight = "4px";
      actionTd.appendChild(saveBtn);
    }
    saveBtn.style.display = "inline-block";

    let cancelBtn = actionTd.querySelector(".cancel-btn");
    if (!cancelBtn) {
      cancelBtn = document.createElement("button");
      cancelBtn.textContent = "❌ Cancel";
      cancelBtn.className = "cancel-btn";
      cancelBtn.style.marginRight = "4px";
      actionTd.appendChild(cancelBtn);
    }
    cancelBtn.style.display = "inline-block";

    saveBtn.onclick = async () => {
      const rawEui = tr.cells[0].textContent.trim();
      const eui = normalizeEui64(rawEui);   // ✅ normalize before PATCH

      const updatedData = {};
      editableCols.forEach((i, idx) => {
        const current = tr.cells[i].textContent.trim();
        if (current !== originalValues[idx]) {
          switch (i) {
            case 1: updatedData.node_id = current; break;
            case 2: updatedData.group_id = current || null; break;
            case 5: updatedData.lat = current !== '' ? parseFloat(current) : null; break;
            case 6: updatedData.lon = current !== '' ? parseFloat(current) : null; break;
          }
        }
      });

      if (!Object.keys(updatedData).length) {
        alert("No changes to save");
        return cancelBtn.click();
      }

      try {
        const res = await fetch(ENDPOINTS.DEVICE(eui), {   // ✅ use normalized
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(updatedData)
        });

        const result = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(result.error || result.message || `HTTP ${res.status}`);

        alert(`Device ${result.device?.eui64 || rawEui} updated successfully`);
        cancelBtn.click();
        loadFtdList();
      } catch (err) {
        console.error("[editFtd] Update failed:", err);
        alert(`Failed to update device: ${err.message}`);
      }
    };

    // saveBtn.onclick = async () => {
    //   const eui = tr.cells[0].textContent.trim();
    //   const updatedData = {};
    //   editableCols.forEach((i, idx) => {
    //     const current = tr.cells[i].textContent.trim();
    //     if (current !== originalValues[idx]) {
    //       switch (i) {
    //         case 1: updatedData.node_id = current; break;
    //         case 2: updatedData.group_id = current || null; break;
    //         case 5: updatedData.lat = current !== '' ? parseFloat(current) : null; break;
    //         case 6: updatedData.lon = current !== '' ? parseFloat(current) : null; break;
    //       }
    //     }
    //   });

    //   if (!Object.keys(updatedData).length) {
    //     alert("No changes to save");
    //     return cancelBtn.click();
    //   }

    //   try {
    //     const res = await fetch(ENDPOINTS.DEVICE(eui), {
    //       method: 'PATCH',
    //       headers: { 'Content-Type': 'application/json' },
    //       body: JSON.stringify(updatedData)
    //     });
    //     const result = await res.json();
    //     if (!res.ok) throw new Error(result.error || `HTTP ${res.status}`);
    //     alert(`Device ${result.device?.eui64 || eui} updated successfully`);
    //     cancelBtn.click();
    //     loadFtdList();
    //   } catch (err) {
    //     console.error("[editFtd] Update failed:", err);
    //     alert(`Failed to update device: ${err.message}`);
    //   }
    // };

    cancelBtn.onclick = () => {
      editableCols.forEach((i, idx) => {
        const cell = tr.cells[i];
        cell.textContent = originalValues[idx];
        cell.contentEditable = "false";
        cell.style.backgroundColor = "";
        cell.style.border = "none";
        cell.style.padding = "";
      });
      exitEditMode();
    };

    function exitEditMode() {
      editBtn.style.display = "inline-block";
      deleteBtn.style.display = "inline-block";
      saveBtn.style.display = "none";
      cancelBtn.style.display = "none";
    }
  };

  // Register form
    document.getElementById('ftdForm').addEventListener('submit', async function (e) {
      e.preventDefault();

      const eui64 = document.getElementById('eui64').value.trim();
      const otbr_id = document.getElementById('otbrid').value.trim();
      const nodeRaw = document.getElementById('nodeid').value.trim();
      const groupRaw = document.getElementById('groupid').value.trim();
      const latRaw = document.getElementById('lat').value;
      const lonRaw = document.getElementById('lon').value;

      // ✅ Only enforce EUI-64 + OTBR as mandatory
      if (!eui64) {
        alert('EUI-64 is required');
        return;
      }
      if (!otbr_id) {
        alert('Target OTBR is required');
        return;
      }

      const payload = {
        eui64,
        otbr_id,
        // Optional fields: only send if user filled something
        ...(nodeRaw ? { node_id: nodeRaw } : {}),
        ...(groupRaw ? { group_id: groupRaw } : {}),
        lat: latRaw !== "" ? parseFloat(latRaw) : null,
        lon: lonRaw !== "" ? parseFloat(lonRaw) : null,
      };

      try {
        const res = await fetch(ENDPOINTS.DEVICES, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const result = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(result.message || result.error || `HTTP ${res.status}`);

        const status = document.getElementById('status');
        status.textContent = result.message || 'Registered';
        setTimeout(() => (status.textContent = ""), 4000);
        this.reset();
        loadFtdList();
      } catch (err) {
        console.error("[register] Failed:", err);
        alert(`Registration failed: ${err.message}`);
      }
    });

  // document.getElementById('ftdForm').addEventListener('submit', async function (e) {
  //   e.preventDefault();
  //   const payload = {
  //     eui64: document.getElementById('eui64').value.trim(),
  //     node_id: document.getElementById('nodeid').value.trim(),
  //     group_id: document.getElementById('groupid').value.trim(),
  //     otbr_id: document.getElementById('otbrid').value.trim(),
  //     lat: document.getElementById('lat').value !== "" ? parseFloat(document.getElementById('lat').value) : null,
  //     lon: document.getElementById('lon').value !== "" ? parseFloat(document.getElementById('lon').value) : null
  //   };

  //   try {
  //     const res = await fetch(ENDPOINTS.DEVICES, {
  //       method: 'POST',
  //       headers: { 'Content-Type': 'application/json' },
  //       body: JSON.stringify(payload)
  //     });
  //     const result = await res.json().catch(() => ({}));
  //     if (!res.ok) throw new Error(result.message || result.error || `HTTP ${res.status}`);
      
  //     const status = document.getElementById('status');
  //     status.textContent = result.message || 'Registered';
  //     setTimeout(() => (status.textContent = ""), 4000);
  //     this.reset();
  //     loadFtdList();
  //   } catch (err) {
  //     console.error("[register] Failed:", err);
  //     alert(`Registration failed: ${err.message}`);
  //   }
  // });

  // Load OTBR list with graceful fallback
  (async function loadOtbrList() {
    const dropdown = document.getElementById('otbrid');
    const tryFetch = async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
    try {
      let data;
      try {
        data = await tryFetch(ENDPOINTS.OTBR_PRIMARY); // preferred: GET /api/otbr
      } catch {
        data = await tryFetch(ENDPOINTS.OTBR_LEGACY);  // legacy: GET /api/otbr/list
      }
      dropdown.innerHTML = '';
      data.forEach(otbr => {
        const option = document.createElement('option');
        option.value = otbr.otbr_id || otbr.id || '';
        const ip = otbr.ip || otbr.ipaddr || 'no-ip';
        option.textContent = `${otbr.otbr_id || otbr.id} (${ip})`;
        dropdown.appendChild(option);
      });
    } catch (err) {
      console.error("[OTBR] Failed to load list:", err);
      dropdown.innerHTML = '<option value="">(failed to load)</option>';
    }
  })();

  // Initial load
  loadFtdList();
};
