// s5-web/assets/js/views/commission.js
import { getApiBase } from '../config.js';

const API_BASE = getApiBase();

const ENDPOINTS = {
  OTBR: `${API_BASE}/api/otbr`,
  CANDIDATES: `${API_BASE}/api/commissioning/candidates`,
  SEND: `${API_BASE}/api/commissioning/send`,
  HISTORY: `${API_BASE}/api/commissioning/history`,
};

export function viewCommission() {
  return `
    <div class="commission-container">
      <div class="commission-header">
        <h2>Commission Node-FTD Devices</h2>
        <button
          id="backToMgmt"
          style="background:#265d73; color:#fff; border:none; border-radius:6px; padding:6px 12px; cursor:pointer;"
        >
          ← Back to Management
        </button>
      </div>

      <div style="display:flex; align-items:center; gap:10px; margin-bottom:10px; flex-wrap:wrap;">
        <label for="otbrSelect">OTBR:</label>
        <select id="otbrSelect"></select>

        <button id="refreshCommissionBtn">Refresh</button>
        <button id="sendCommissionBtn">Send to OTBR</button>

        <span id="commissionSummary" style="font-size:13px; color:#555;"></span>
      </div>

      <div style="margin-bottom:10px; font-size:13px; color:#666;">
        Status flow:
        <b>pending</b> →
        <b>queued</b> →
        <b>sent</b> →
        <b>commissioned</b> /
        <b>failed</b>
      </div>

      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>
              <input type="checkbox" id="selectAll">
            </th>
            <th>Node ID</th>
            <th>EUI64</th>
            <th>Group ID</th>
            <th>Status</th>
            <th>Timestamp</th>
          </tr>
        </thead>
        <tbody id="commissionTableBody"></tbody>
      </table>

      <div class="pagination">
        <button id="prevPage">Previous</button>
        <span id="pageInfo"></span>
        <button id="nextPage">Next</button>
      </div>

      <div style="margin-top:20px;">
        <h3 style="margin-bottom:8px;">Commission History</h3>
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>OTBR</th>
              <th>Target</th>
              <th>Status</th>
              <th>Step</th>
              <th>Message</th>
            </tr>
          </thead>
          <tbody id="commissionHistoryBody"></tbody>
        </table>
      </div>
    </div>
  `;
}

viewCommission.afterRender = function afterRenderCommission() {
  let allDevices = [];
  let currentPage = 1;
  const pageSize = 10;

  const otbrSelect = document.getElementById('otbrSelect');
  const tbody = document.getElementById('commissionTableBody');
  const historyBody = document.getElementById('commissionHistoryBody');
  const pageInfo = document.getElementById('pageInfo');
  const prevBtn = document.getElementById('prevPage');
  const nextBtn = document.getElementById('nextPage');
  const selectAll = document.getElementById('selectAll');
  const backBtn = document.getElementById('backToMgmt');
  const sendBtn = document.getElementById('sendCommissionBtn');
  const refreshBtn = document.getElementById('refreshCommissionBtn');
  const summary = document.getElementById('commissionSummary');

  backBtn.addEventListener('click', () => {
    window.location.href = '#/management';
  });

  otbrSelect.addEventListener('change', async () => {
    currentPage = 1;
    selectAll.checked = false;
    await loadDevices();
    await loadHistory();
  });

  refreshBtn.addEventListener('click', async () => {
    await loadDevices();
    await loadHistory();
  });

  selectAll.addEventListener('change', function onSelectAllChange() {
    document.querySelectorAll('.device-checkbox').forEach((checkbox) => {
      checkbox.checked = this.checked;
    });
  });

  prevBtn.addEventListener('click', () => {
    if (currentPage > 1) {
      currentPage -= 1;
      selectAll.checked = false;
      renderPage();
    }
  });

  nextBtn.addEventListener('click', () => {
    const totalPages = getTotalPages();

    if (currentPage < totalPages) {
      currentPage += 1;
      selectAll.checked = false;
      renderPage();
    }
  });

  sendBtn.addEventListener('click', sendSelectedDevices);

  init();

  async function init() {
    tbody.innerHTML = `<tr><td colspan="7">Loading...</td></tr>`;
    historyBody.innerHTML = `<tr><td colspan="6">Loading...</td></tr>`;

    await loadOtbrList();
    await loadDevices();
    await loadHistory();

    bindSocketUpdates();
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  function normalizeStatus(value) {
    const status = String(value || 'pending').trim().toLowerCase();
    return status || 'pending';
  }

  function formatDate(value) {
    if (!value) return '-';

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '-';

    return date.toLocaleString();
  }

  function statusClass(status) {
    const s = normalizeStatus(status);

    if (s === 'commissioned') return 'status-commissioned';
    if (s === 'sent') return 'status-sent';
    if (s === 'queued') return 'status-sent';
    if (s === 'failed' || s === 'error') return 'status-error';
    if (s === 'skipped') return 'status-skipped';

    return 'status-pending';
  }

  function getSelectedOtbrId() {
    return otbrSelect.value || '';
  }

  async function loadOtbrList() {
    try {
      const res = await fetch(ENDPOINTS.OTBR);

      if (!res.ok) {
        throw new Error(`Failed to load OTBR list: HTTP ${res.status}`);
      }

      const payload = await res.json();
      const list = Array.isArray(payload) ? payload : payload.rows || payload.data || [];

      otbrSelect.innerHTML = '';

      if (!list.length) {
        otbrSelect.innerHTML = `<option value="">No OTBR found</option>`;
        return;
      }

      list.forEach((otbr) => {
        const otbrId = otbr.otbr_id || otbr.id || '';
        if (!otbrId) return;

        const opt = document.createElement('option');
        opt.value = otbrId;

        const type = otbr.otbr_type || otbr.type || 'R5_OTBR';
        const ip = otbr.ip || otbr.ip_address || otbr.host || 'no-ip';
        const online = otbr.online === true ? 'online' : 'unknown';

        opt.textContent = `${otbrId} | ${type} | ${ip} | ${online}`;
        otbrSelect.appendChild(opt);
      });
    } catch (err) {
      console.error('[Commission] loadOtbrList error:', err);
      otbrSelect.innerHTML = `<option value="">Failed to load OTBR</option>`;
    }
  }

  async function loadDevices() {
    const otbrId = getSelectedOtbrId();

    if (!otbrId) {
      allDevices = [];
      renderPage();
      return;
    }

    tbody.innerHTML = `<tr><td colspan="7">Loading devices...</td></tr>`;

    try {
      const url = `${ENDPOINTS.CANDIDATES}?otbr_id=${encodeURIComponent(otbrId)}`;
      const res = await fetch(url);

      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || `HTTP ${res.status}`);
      }

      const payload = await res.json();
      allDevices = Array.isArray(payload) ? payload : payload.rows || payload.data || [];

      renderPage();
    } catch (err) {
      console.error('[Commission] loadDevices error:', err);
      allDevices = [];
      tbody.innerHTML = `<tr><td colspan="7">Failed to load devices</td></tr>`;
      pageInfo.textContent = '';
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      summary.textContent = '';
    }
  }

  function getTotalPages() {
    return Math.max(Math.ceil(allDevices.length / pageSize), 1);
  }

  function renderPage() {
    tbody.innerHTML = '';

    const totalPages = getTotalPages();
    const start = (currentPage - 1) * pageSize;
    const pageDevices = allDevices.slice(start, start + pageSize);

    if (!pageDevices.length) {
      tbody.innerHTML = `<tr><td colspan="7">No pending devices found</td></tr>`;
      pageInfo.textContent = 'Page 1 of 1';
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      summary.textContent = `0 device(s)`;
      return;
    }

    pageDevices.forEach((device, idx) => {
      const index = start + idx + 1;
      const eui64 = device.eui64 || '';
      const nodeId = device.node_id || device.nodeId || eui64 || '-';
      const groupId = device.group_id || '-';
      const status = normalizeStatus(device.status);
      const createdAt =
        device.created_at ||
        device.createdAt ||
        device.registered_at ||
        device.updated_at ||
        device.updatedAt ||
        null;

      const tr = document.createElement('tr');
      tr.dataset.eui64 = eui64;

      tr.innerHTML = `
        <td>${index}</td>
        <td>
          <input
            type="checkbox"
            class="device-checkbox"
            value="${escapeHtml(eui64)}"
            ${status === 'commissioned' ? 'disabled' : ''}
          >
        </td>
        <td>${escapeHtml(nodeId)}</td>
        <td>${escapeHtml(eui64)}</td>
        <td>${escapeHtml(groupId)}</td>
        <td class="${statusClass(status)}">${escapeHtml(status)}</td>
        <td>${escapeHtml(formatDate(createdAt))}</td>
      `;

      tbody.appendChild(tr);
    });

    pageInfo.textContent = `Page ${currentPage} of ${totalPages}`;
    prevBtn.disabled = currentPage <= 1;
    nextBtn.disabled = currentPage >= totalPages;
    summary.textContent = `${allDevices.length} device(s)`;
  }

  async function sendSelectedDevices() {
    const selected = [...document.querySelectorAll('.device-checkbox:checked')]
      .map((checkbox) => checkbox.value)
      .filter(Boolean);

    const otbrId = getSelectedOtbrId();

    if (!otbrId) {
      alert('Select OTBR');
      return;
    }

    if (!selected.length) {
      alert('Select at least one device on this page');
      return;
    }

    sendBtn.disabled = true;
    sendBtn.textContent = 'Sending...';

    markVisibleRows(selected, 'queued');

    try {
      const res = await fetch(ENDPOINTS.SEND, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          otbr_id: otbrId,
          list: selected,
        }),
      });

      const payload = await res.json().catch(() => ({}));

      if (!res.ok || payload.ok === false) {
        throw new Error(payload.error || payload.detail || `HTTP ${res.status}`);
      }

      const sent = payload.summary?.sent ?? selected.length;
      const skipped = payload.summary?.skipped ?? 0;
      const notFound = payload.summary?.not_found ?? 0;

      alert(`Commission command sent. Sent: ${sent}, skipped: ${skipped}, not found: ${notFound}`);

      selectAll.checked = false;
      await loadDevices();
      await loadHistory();
    } catch (err) {
      console.error('[Commission] sendSelectedDevices error:', err);
      alert(`Error: ${err.message}`);

      markVisibleRows(selected, 'pending');
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = 'Send to OTBR';
    }
  }

  function markVisibleRows(eui64List, status) {
    const targetSet = new Set(eui64List);

    [...tbody.querySelectorAll('tr')].forEach((row) => {
      const eui64 = row.dataset.eui64;
      if (!targetSet.has(eui64)) return;

      const statusCell = row.querySelector('td:nth-child(6)');
      if (!statusCell) return;

      statusCell.textContent = status;
      statusCell.className = statusClass(status);
    });
  }

  async function loadHistory() {
    const otbrId = getSelectedOtbrId();

    if (!otbrId) {
      historyBody.innerHTML = `<tr><td colspan="6">Select OTBR</td></tr>`;
      return;
    }

    try {
      const url = `${ENDPOINTS.HISTORY}?otbr_id=${encodeURIComponent(otbrId)}&limit=30`;
      const res = await fetch(url);

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const payload = await res.json();
      const rows = Array.isArray(payload) ? payload : payload.rows || [];

      renderHistory(rows);
    } catch (err) {
      console.error('[Commission] loadHistory error:', err);
      historyBody.innerHTML = `<tr><td colspan="6">Failed to load history</td></tr>`;
    }
  }

  function renderHistory(rows) {
    historyBody.innerHTML = '';

    if (!rows.length) {
      historyBody.innerHTML = `<tr><td colspan="6">No history found</td></tr>`;
      return;
    }

    rows.forEach((row) => {
      const tr = document.createElement('tr');

      tr.innerHTML = `
        <td>${escapeHtml(formatDate(row.created_at || row.createdAt))}</td>
        <td>${escapeHtml(row.otbr_id || '-')}</td>
        <td>${escapeHtml(row.target_id || '-')}</td>
        <td class="${statusClass(row.status)}">${escapeHtml(row.status || '-')}</td>
        <td>${escapeHtml(row.step || '-')}</td>
        <td>${escapeHtml(row.message || '-')}</td>
      `;

      historyBody.appendChild(tr);
    });
  }

  function bindSocketUpdates() {
    /**
     * Optional real-time update.
     * Your mqttHandler already emits commission_status_update.
     * This block only works if your app already exposes window.socket or window.io.
     */
    try {
      const socket = window.socket || (window.io ? window.io() : null);

      if (!socket || socket.__commissionBound) return;

      socket.__commissionBound = true;

      socket.on('commission_status_update', async (event) => {
        const selectedOtbr = getSelectedOtbrId();

        if (event?.otbr_id && selectedOtbr && event.otbr_id !== selectedOtbr) {
          return;
        }

        updateVisibleRowFromEvent(event);
        await loadHistory();
      });
    } catch (err) {
      console.warn('[Commission] socket binding skipped:', err.message);
    }
  }

  function updateVisibleRowFromEvent(event) {
    const eui64 = event?.eui64 || event?.target_id || event?.node_id;
    if (!eui64) return;

    const normalized = String(eui64).replace(/[^a-fA-F0-9]/g, '').toUpperCase();

    [...tbody.querySelectorAll('tr')].forEach((row) => {
      const rowEui = String(row.dataset.eui64 || '').replace(/[^a-fA-F0-9]/g, '').toUpperCase();
      if (rowEui !== normalized) return;

      const statusCell = row.querySelector('td:nth-child(6)');
      if (!statusCell) return;

      const nextStatus = normalizeStatus(event.status);
      statusCell.textContent = nextStatus;
      statusCell.className = statusClass(nextStatus);
    });
  }
};