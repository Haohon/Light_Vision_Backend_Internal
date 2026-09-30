// s5-web/assets/js/views/register-otbr.js
// ================== View Register OTBR ==================

import { getApiBase } from '../config.js';

const API_BASE = getApiBase();

let allOtbr = [];
let otbrSocket = null;

const PARLIMEN_OPTIONS = [
  'Batu',
  'Kepong',
  'Segambut',
  'Titiwangsa',
  'Setiawangsa',
  'Wangsa Maju',
  'Bukit Bintang',
  'Lembah Pantai',
  'Seputeh',
  'Cheras',
  'Bandar Tun Razak',
];

export function viewRegisterOtbr() {
  return `
    <div class="otbr-page">
      <div class="otbr-page-header">
        <div>
          <h2>Register OTBR</h2>
          <p>Manage Node-OTBR and R5-OTBR registration, location registry, and operational status.</p>
        </div>

        <div class="realtime-pill" id="otbr-realtime-pill">
          <span class="realtime-dot offline"></span>
          <span id="otbr-realtime-text">Realtime disconnected</span>
        </div>
      </div>

      <section class="otbr-card">
        <div class="otbr-card-header">
          <div>
            <h3>OTBR Registration</h3>
            <span>Register or update OTBR gateway metadata for the S5 street light platform.</span>
          </div>
        </div>

        <form id="otbr-form" class="otbr-form">
          <div class="otbr-form-grid">
            <div class="form-group">
              <label for="otbr_type">OTBR Type <span>*</span></label>
              <select id="otbr_type" name="otbr_type" required>
                <option value="NODE_OTBR">Node-OTBR</option>
                <option value="R5_OTBR">R5-OTBR</option>
              </select>
              <small>Node-OTBR requires EUI64 identity. R5-OTBR can rely on MQTT/IP diagnostics.</small>
            </div>

            <div class="form-group">
              <label for="otbr_id">OTBR ID <span>*</span></label>
              <input
                type="text"
                id="otbr_id"
                name="otbr_id"
                required
                placeholder="e.g., otbr-876164"
                autocomplete="off"
              />
            </div>

            <div class="form-group" id="eui64-field-group">
              <label for="eui64">EUI64 ID <span>*</span></label>
              <input
                type="text"
                id="eui64"
                name="eui64"
                maxlength="16"
                placeholder="e.g., E4B323FFFE876164"
                autocomplete="off"
              />
              <small>Mandatory for Node-OTBR.</small>
            </div>

            <div class="form-group" id="ip-field-group">
              <label for="ipaddr">IPv4 Address</label>
              <input
                type="text"
                id="ipaddr"
                name="ipaddr"
                class="ip-mask"
                inputmode="numeric"
                placeholder="192.168.1.210"
                autocomplete="off"
              />
              <small>Optional. Used for manual Ping diagnostics if available.</small>
            </div>

            <div class="form-group">
              <label for="parlimen">Parlimen <span>*</span></label>
              <input
                type="text"
                id="parlimen"
                name="parlimen"
                list="parlimen-options"
                required
                placeholder="Search Parlimen..."
                autocomplete="off"
              />
              <datalist id="parlimen-options">
                ${PARLIMEN_OPTIONS.map((p) => `<option value="${escapeHtml(p)}"></option>`).join('')}
              </datalist>
            </div>

            <div class="form-group">
              <label>Location Registry</label>
              <div class="readonly-pill">Auto Registry Enabled</div>
              <small>Location is updated when the gateway reports valid GPS/location data.</small>
            </div>

            <div class="location-panel">
              <div class="location-fields">
                <div class="form-group">
                  <label for="lat">Latitude</label>
                  <input
                    type="number"
                    step="0.000001"
                    id="lat"
                    name="lat"
                    placeholder="Auto / optional manual"
                  />
                </div>

                <div class="form-group">
                  <label for="lon">Longitude</label>
                  <input
                    type="number"
                    step="0.000001"
                    id="lon"
                    name="lon"
                    placeholder="Auto / optional manual"
                  />
                </div>
              </div>

              <div class="map-preview" id="map-preview">
                <div class="map-preview-icon">⌖</div>
                <strong>Map Preview</strong>
                <span>Latitude and longitude will appear here for visual verification.</span>
              </div>
            </div>
          </div>

          <div class="form-actions">
            <button type="submit" id="register-btn" class="btn btn-primary">
              Register OTBR
            </button>

            <button type="button" id="cancel-edit-btn" class="btn btn-secondary">
              Cancel Edit
            </button>

            <div id="otbr-msg" class="form-message"></div>
          </div>
        </form>
      </section>

      <section class="otbr-card">
        <div class="otbr-table-header">
          <div>
            <h3>Registered OTBR List</h3>
            <span>Search, filter, edit, ping, or remove registered OTBR gateways.</span>
          </div>

          <div class="table-tools">
            <div class="table-search">
              <span>⌕</span>
              <input
                type="search"
                id="otbr-search"
                placeholder="Search OTBR ID, IP, EUI64, Parlimen..."
                autocomplete="off"
              />
            </div>

            <select id="otbr-status-filter">
              <option value="all">All Status</option>
              <option value="online">Online</option>
              <option value="offline">Offline</option>
              <option value="pending">Pending</option>
            </select>
          </div>
        </div>

        <div class="table-shell">
          <table id="otbr-table" class="modern-table">
            <thead>
              <tr>
                <th>OTBR ID</th>
                <th>Type</th>
                <th>EUI64</th>
                <th>IP Address</th>
                <th>Location</th>
                <th>Parlimen</th>
                <th>Status</th>
                <th>Actions</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody id="otbrTableBody"></tbody>
          </table>
        </div>
      </section>
    </div>
  `;
}

// ================== After Render ==================

viewRegisterOtbr.afterRender = function () {
  injectRegisterOtbrStyles();

  console.log('[AfterRender] Initializing viewRegisterOtbr...');

  const form = document.getElementById('otbr-form');
  const msgEl = document.getElementById('otbr-msg');
  const cancelBtn = document.getElementById('cancel-edit-btn');
  const registerBtn = document.getElementById('register-btn');
  const tbody = document.getElementById('otbrTableBody');

  const otbrTypeEl = document.getElementById('otbr_type');
  const eui64Group = document.getElementById('eui64-field-group');
  const eui64Input = document.getElementById('eui64');
  const ipGroup = document.getElementById('ip-field-group');
  const ipInput = document.getElementById('ipaddr');
  const latInput = document.getElementById('lat');
  const lonInput = document.getElementById('lon');
  const parlimenInput = document.getElementById('parlimen');
  const mapPreview = document.getElementById('map-preview');
  const searchInput = document.getElementById('otbr-search');
  const statusFilter = document.getElementById('otbr-status-filter');
  const realtimePill = document.getElementById('otbr-realtime-pill');
  const realtimeText = document.getElementById('otbr-realtime-text');

  document.getElementById('confirmModal')?.remove();

  const modal = document.createElement('div');
  modal.id = 'confirmModal';
  modal.className = 'confirm-modal';
  modal.innerHTML = `
    <div class="confirm-dialog">
      <h3 id="confirmText">Confirm action</h3>

      <label for="confirmPassword">Enter Password</label>
      <input
        type="password"
        id="confirmPassword"
        placeholder="Admin password"
        autocomplete="current-password"
      />

      <div class="confirm-actions">
        <button id="confirmCancel" class="btn btn-secondary" type="button">Cancel</button>
        <button id="confirmYes" class="btn btn-primary" type="button">Confirm</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const modalText = modal.querySelector('#confirmText');
  const modalPassword = modal.querySelector('#confirmPassword');
  const modalConfirm = modal.querySelector('#confirmYes');
  const modalCancel = modal.querySelector('#confirmCancel');

  let modalCallback = null;
  let lastRealtimeMessageTimer = null;

  function showModal(message, callback) {
    modalText.textContent = message;
    modalPassword.value = '';
    modal.classList.add('show');
    modalCallback = callback;

    setTimeout(() => modalPassword.focus(), 50);
  }

  function closeModal() {
    modal.classList.remove('show');
    modalCallback = null;
  }

  modalConfirm.onclick = () => {
    const pwd = modalPassword.value.trim();

    if (!pwd) {
      showMessage('Password is required', 'error');
      return;
    }

    modal.classList.remove('show');

    if (modalCallback) {
      modalCallback(pwd);
    }
  };

  modalCancel.onclick = closeModal;

  modal.addEventListener('click', (event) => {
    if (event.target === modal) {
      closeModal();
    }
  });

  function showMessage(message, type = 'info', timeoutMs = 4500) {
    msgEl.textContent = message;
    msgEl.className = `form-message ${type}`;

    if (lastRealtimeMessageTimer) {
      clearTimeout(lastRealtimeMessageTimer);
    }

    if (message && timeoutMs > 0) {
      lastRealtimeMessageTimer = setTimeout(() => {
        msgEl.textContent = '';
        msgEl.className = 'form-message';
      }, timeoutMs);
    }
  }

  function setRealtimeState(state, text) {
    const dot = realtimePill?.querySelector('.realtime-dot');

    if (!realtimePill || !dot || !realtimeText) return;

    dot.classList.remove('online', 'offline', 'connecting');
    dot.classList.add(state);

    realtimeText.textContent = text;
  }

  function normalize(value) {
    return String(value ?? '').toLowerCase().trim();
  }

  function isValidIPv4(value) {
    if (!value) return true;

    const parts = value.split('.');
    if (parts.length !== 4) return false;

    return parts.every((part) => {
      if (!/^\d{1,3}$/.test(part)) return false;
      const n = Number(part);
      return n >= 0 && n <= 255;
    });
  }

  function isValidEui64(value) {
    return /^[A-F0-9]{16}$/.test(value);
  }

  function resolveOtbrStatus(otbr) {
    const status = normalize(otbr.status);

    if (['online', 'offline', 'pending'].includes(status)) {
      return status;
    }

    if (otbr.online === true) {
      return 'online';
    }

    if (
      otbr.last_seen_at ||
      otbr.lastSeenAt ||
      otbr.uptime_s ||
      otbr.nat64_prefix ||
      otbr.dataset?.last_gateway_status_at ||
      otbr.dataset?.last_gateway_status
    ) {
      return 'offline';
    }

    return 'pending';
  }

  function statusBadge(status) {
    const safeStatus = ['online', 'offline', 'pending'].includes(status) ? status : 'pending';
    const label = safeStatus.charAt(0).toUpperCase() + safeStatus.slice(1);

    return `<span class="status-badge status-${safeStatus}">${label}</span>`;
  }

  function formatOtbrType(type) {
    if (type === 'NODE_OTBR') return 'Node-OTBR';
    if (type === 'R5_OTBR') return 'R5-OTBR';
    if (type === 'node_otbr') return 'Node-OTBR';
    if (type === 'r5_otbr') return 'R5-OTBR';

    return '-';
  }

  function formatDate(value) {
    if (!value) return '-';

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '-';

    return date.toLocaleString();
  }

  function updateMapPreview() {
    const lat = latInput.value;
    const lon = lonInput.value;

    if (!lat || !lon) {
      mapPreview.classList.remove('has-location');
      mapPreview.innerHTML = `
        <div class="map-preview-icon">⌖</div>
        <strong>Map Preview</strong>
        <span>Latitude and longitude will appear here for visual verification.</span>
      `;
      return;
    }

    mapPreview.classList.add('has-location');
    mapPreview.innerHTML = `
      <div class="map-preview-icon">⌖</div>
      <strong>${escapeHtml(lat)}, ${escapeHtml(lon)}</strong>
      <span>Location coordinates detected. Verify this before saving.</span>
    `;
  }

  function applyOtbrTypeRules() {
    const type = otbrTypeEl.value;

    if (type === 'NODE_OTBR') {
      eui64Group.classList.remove('hidden');
      eui64Input.required = true;

      ipGroup.classList.remove('hidden');
      ipInput.required = false;
      return;
    }

    if (type === 'R5_OTBR') {
      eui64Group.classList.add('hidden');
      eui64Input.required = false;
      eui64Input.value = '';

      ipGroup.classList.remove('hidden');
      ipInput.required = false;
    }
  }

  function resetFormState() {
    form.reset();

    registerBtn.textContent = 'Register OTBR';
    registerBtn.dataset.editing = '';
    registerBtn.dataset.editingId = '';

    cancelBtn.style.display = 'none';

    applyOtbrTypeRules();
    updateMapPreview();
  }

  function getPayloadFromForm() {
    const payload = {
      otbr_type: otbrTypeEl.value,
      otbr_id: document.getElementById('otbr_id').value.trim(),
      eui64: eui64Input.value.trim() || null,
      ip: ipInput.value.trim() || null,
      lat: latInput.value ? parseFloat(latInput.value) : null,
      lon: lonInput.value ? parseFloat(lonInput.value) : null,
      parlimen: parlimenInput.value.trim(),
    };

    if (!payload.otbr_id) {
      throw new Error('OTBR ID is required');
    }

    if (!payload.parlimen) {
      throw new Error('Parlimen is required');
    }

    if (payload.otbr_type === 'NODE_OTBR') {
      if (!payload.eui64) {
        throw new Error('EUI64 ID is required for Node-OTBR');
      }

      if (!isValidEui64(payload.eui64)) {
        throw new Error('EUI64 must be 16 hexadecimal characters');
      }
    }

    if (payload.ip && !isValidIPv4(payload.ip)) {
      throw new Error('Invalid IPv4 address format');
    }

    if (
      (payload.lat !== null && Number.isNaN(payload.lat)) ||
      (payload.lon !== null && Number.isNaN(payload.lon))
    ) {
      throw new Error('Latitude and longitude must be valid numbers');
    }

    return payload;
  }

  async function loadOtbrList() {
    try {
      tbody.innerHTML = `<tr><td colspan="9" class="table-empty">Loading OTBR list...</td></tr>`;

      const res = await fetch(`${API_BASE}/api/otbr`, {
        cache: 'no-store',
      });

      const result = await res.json();

      if (!res.ok) {
        throw new Error(result.error || `HTTP ${res.status}`);
      }

      allOtbr = Array.isArray(result) ? result : [];
      renderTable();
    } catch (err) {
      console.error(err);
      tbody.innerHTML = `<tr><td colspan="9" class="table-empty error-text">Failed to load OTBR list: ${escapeHtml(err.message)}</td></tr>`;
    }
  }

  function renderTable() {
    tbody.innerHTML = '';

    const q = normalize(searchInput.value);
    const selectedStatus = statusFilter.value;

    const filtered = (allOtbr || []).filter((otbr) => {
      const dataset = otbr.dataset || {};
      const status = resolveOtbrStatus(otbr);

      const lat = dataset.lat ?? otbr.lat ?? '';
      const lon = dataset.lon ?? otbr.lon ?? '';
      const parlimen = dataset.parlimen ?? otbr.parlimen ?? '';
      const type = otbr.otbr_type || dataset.otbr_type || '';
      const eui64 = otbr.eui64 || dataset.eui64 || '';

      const searchable = normalize([
        otbr.otbr_id,
        type,
        eui64,
        otbr.ip,
        lat,
        lon,
        parlimen,
        status,
      ].join(' '));

      const matchesSearch = !q || searchable.includes(q);
      const matchesStatus = selectedStatus === 'all' || status === selectedStatus;

      return matchesSearch && matchesStatus;
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="9" class="table-empty">No OTBR matched the current filter</td></tr>`;
      return;
    }

    filtered.forEach((otbr) => {
      const dataset = otbr.dataset || {};

      const lat = dataset.lat ?? otbr.lat ?? null;
      const lon = dataset.lon ?? otbr.lon ?? null;
      const parlimen = dataset.parlimen ?? otbr.parlimen ?? '-';
      const type = otbr.otbr_type || dataset.otbr_type || '-';
      const eui64 = otbr.eui64 || dataset.eui64 || '-';
      const status = resolveOtbrStatus(otbr);

      const updatedTime = formatDate(
        otbr.last_seen_at ||
        otbr.lastSeenAt ||
        otbr.updatedAt ||
        otbr.updated_at ||
        otbr.createdAt ||
        otbr.created_at
      );

      const locationText = lat !== null && lon !== null
        ? `${Number(lat).toFixed(6)}, ${Number(lon).toFixed(6)}`
        : `<span class="muted">Waiting registry</span>`;

      const tr = document.createElement('tr');
      tr.dataset.otbrId = otbr.otbr_id;
      tr.innerHTML = `
        <td><strong>${escapeHtml(otbr.otbr_id)}</strong></td>
        <td>${escapeHtml(formatOtbrType(type))}</td>
        <td>${escapeHtml(eui64)}</td>
        <td>${escapeHtml(otbr.ip || '-')}</td>
        <td>${locationText}</td>
        <td>${escapeHtml(parlimen)}</td>
        <td>${statusBadge(status)}</td>
        <td>
          <div class="action-group">
            <button class="icon-btn ping-btn" data-id="${escapeHtml(otbr.otbr_id)}" title="Ping OTBR">⚡</button>
            <button class="icon-btn edit-btn" data-id="${escapeHtml(otbr.otbr_id)}" title="Edit OTBR">✎</button>
            <button class="icon-btn delete-btn" data-id="${escapeHtml(otbr.otbr_id)}" title="Delete OTBR">🗑</button>
          </div>
        </td>
        <td>${escapeHtml(updatedTime)}</td>
      `;

      tbody.appendChild(tr);
    });

    tbody.querySelectorAll('.edit-btn').forEach((btn) => {
      btn.onclick = () => window.editOtbr(btn.dataset.id);
    });

    tbody.querySelectorAll('.delete-btn').forEach((btn) => {
      btn.onclick = () => window.deleteOtbr(btn.dataset.id);
    });

    tbody.querySelectorAll('.ping-btn').forEach((btn) => {
      btn.onclick = () => window.pingOtbr(btn.dataset.id);
    });
  }

  function normalizeSocketStatusPayload(data) {
    const otbrId = data?.otbr_id || data?.otbrId;

    if (!otbrId) {
      return null;
    }

    const online = data.online === true || data.status === 'online';

    const rawPayload = data.payload || data.raw || data;

    const lat =
      data.lat ??
      data.latitude ??
      rawPayload?.lat ??
      rawPayload?.latitude ??
      undefined;

    const lon =
      data.lon ??
      data.lng ??
      data.longitude ??
      rawPayload?.lon ??
      rawPayload?.lng ??
      rawPayload?.longitude ??
      undefined;

    const parlimen =
      data.parlimen ??
      rawPayload?.parlimen ??
      undefined;

    return {
      otbr_id: otbrId,
      eui64: data.eui64 || rawPayload?.eui64 || null,
      otbr_type: data.otbr_type || data.otbrType || rawPayload?.otbr_type || 'NODE_OTBR',
      online,
      status: online ? 'online' : 'offline',
      last_seen_at: data.last_seen_at || data.lastSeenAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lat,
      lon,
      parlimen,
      dataset: {
        ...(data.dataset || {}),
        last_socket_status: data,
        last_socket_status_at: new Date().toISOString(),
      },
    };
  }

  function upsertOtbrFromSocket(data, eventName = 'otbr_status_update') {
    const incoming = normalizeSocketStatusPayload(data);

    if (!incoming) {
      return;
    }

    const idx = allOtbr.findIndex((item) => item.otbr_id === incoming.otbr_id);

    if (idx >= 0) {
      const current = allOtbr[idx];

      allOtbr[idx] = {
        ...current,
        ...incoming,
        eui64: incoming.eui64 || current.eui64,
        otbr_type: incoming.otbr_type || current.otbr_type,
        ip: incoming.ip || current.ip,
        lat: incoming.lat !== undefined ? incoming.lat : current.lat,
        lon: incoming.lon !== undefined ? incoming.lon : current.lon,
        parlimen: incoming.parlimen !== undefined ? incoming.parlimen : current.parlimen,
        dataset: {
          ...(current.dataset || {}),
          ...(incoming.dataset || {}),
        },
      };
    } else {
      allOtbr.unshift(incoming);
    }

    renderTable();

    console.log(`[OTBR UI] ${eventName}:`, incoming);
    showMessage(`Realtime update: ${incoming.otbr_id} is ${incoming.status}`, 'success', 2500);
  }

  async function loadSocketIoClient() {
    if (window.io) return window.io;

    return new Promise((resolve, reject) => {
      const existingScript = document.querySelector('script[data-socketio-client="true"]');

      if (existingScript) {
        existingScript.addEventListener('load', () => resolve(window.io));
        existingScript.addEventListener('error', reject);
        return;
      }

      const script = document.createElement('script');
      script.src = `${API_BASE || ''}/socket.io/socket.io.js`;
      script.async = true;
      script.dataset.socketioClient = 'true';

      script.onload = () => {
        if (window.io) {
          resolve(window.io);
        } else {
          reject(new Error('Socket.IO client loaded but window.io is missing'));
        }
      };

      script.onerror = () => {
        reject(new Error('Failed to load Socket.IO client'));
      };

      document.head.appendChild(script);
    });
  }

  async function initOtbrRealtimeSocket() {
    try {
      setRealtimeState('connecting', 'Realtime connecting...');

      const ioClient = await loadSocketIoClient();

      if (otbrSocket) {
        otbrSocket.off('connect');
        otbrSocket.off('disconnect');
        otbrSocket.off('connect_error');
        otbrSocket.off('otbr_status_update');
        otbrSocket.off('otbr_self_heartbeat_update');
        otbrSocket.off('otbr_heartbeat_update');
        otbrSocket.off('otbr_status');
      }

      if (!otbrSocket || !otbrSocket.connected) {
        otbrSocket = ioClient(API_BASE || undefined, {
          transports: ['websocket', 'polling'],
          withCredentials: true,
          reconnection: true,
          reconnectionAttempts: Infinity,
          reconnectionDelay: 1000,
          timeout: 8000,
        });
      }

      otbrSocket.on('connect', () => {
        console.log('[OTBR UI] Socket connected:', otbrSocket.id);
        setRealtimeState('online', 'Realtime connected');
      });

      otbrSocket.on('disconnect', (reason) => {
        console.warn('[OTBR UI] Socket disconnected:', reason);
        setRealtimeState('offline', 'Realtime disconnected');
      });

      otbrSocket.on('connect_error', (err) => {
        console.error('[OTBR UI] Socket connect error:', err.message);
        setRealtimeState('offline', 'Realtime connection failed');
      });

      otbrSocket.on('otbr_status_update', (data) => {
        upsertOtbrFromSocket(data, 'otbr_status_update');
      });

      otbrSocket.on('otbr_self_heartbeat_update', (data) => {
        upsertOtbrFromSocket(data, 'otbr_self_heartbeat_update');
      });

      otbrSocket.on('otbr_heartbeat_update', (data) => {
        upsertOtbrFromSocket(data, 'otbr_heartbeat_update');
      });

      // Compatibility if backend emits this name later.
      otbrSocket.on('otbr_status', (data) => {
        upsertOtbrFromSocket(data, 'otbr_status');
      });
    } catch (err) {
      console.error('[OTBR UI] Failed to initialize realtime socket:', err);
      setRealtimeState('offline', 'Realtime unavailable');
      showMessage(`Failed to start realtime updates: ${err.message}`, 'error');
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();

    let payload;

    try {
      payload = getPayloadFromForm();
    } catch (err) {
      showMessage(err.message, 'error');
      return;
    }

    const isEdit = registerBtn.dataset.editing === 'true';
    const editingId = registerBtn.dataset.editingId || payload.otbr_id;
    const actionText = isEdit ? 'Save changes to' : 'Register';

    showModal(`${actionText} OTBR "${payload.otbr_id}"?`, async (password) => {
      try {
        registerBtn.disabled = true;

        const url = isEdit
          ? `${API_BASE}/api/otbr/${encodeURIComponent(editingId)}`
          : `${API_BASE}/api/otbr`;

        const method = isEdit ? 'PATCH' : 'POST';

        const res = await fetch(url, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, password }),
        });

        const result = await res.json();

        if (!res.ok) {
          throw new Error(result.error || `HTTP ${res.status}`);
        }

        showMessage(result.message || (isEdit ? 'OTBR updated' : 'OTBR registered'), 'success');

        resetFormState();
        await loadOtbrList();
      } catch (err) {
        console.error(err);
        showMessage(`Failed: ${err.message}`, 'error');
      } finally {
        registerBtn.disabled = false;
      }
    });
  });

  cancelBtn.addEventListener('click', () => {
    resetFormState();
  });

  otbrTypeEl.addEventListener('change', applyOtbrTypeRules);

  ipInput.addEventListener('input', () => {
    const cleaned = ipInput.value.replace(/[^\d.]/g, '');
    const parts = cleaned.split('.').slice(0, 4).map((part) => part.slice(0, 3));
    ipInput.value = parts.join('.');
  });

  eui64Input.addEventListener('input', () => {
    eui64Input.value = eui64Input.value
      .replace(/[^a-fA-F0-9]/g, '')
      .toUpperCase()
      .slice(0, 16);
  });

  latInput.addEventListener('input', updateMapPreview);
  lonInput.addEventListener('input', updateMapPreview);

  searchInput.addEventListener('input', renderTable);
  statusFilter.addEventListener('change', renderTable);

  window.deleteOtbr = function deleteOtbr(otbrId) {
    showModal(`Delete OTBR "${otbrId}"?`, async (password) => {
      try {
        const res = await fetch(`${API_BASE}/api/otbr/${encodeURIComponent(otbrId)}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password }),
        });

        const result = await res.json();

        if (!res.ok) {
          throw new Error(result.error || `HTTP ${res.status}`);
        }

        showMessage(result.message || 'Deleted successfully', 'success');
        await loadOtbrList();
      } catch (err) {
        console.error(err);
        showMessage(`Delete failed: ${err.message}`, 'error');
      }
    });
  };

  window.editOtbr = function editOtbr(otbrId) {
    const otbr = allOtbr.find((o) => o.otbr_id === otbrId);

    if (!otbr) {
      showMessage('OTBR not found', 'error');
      return;
    }

    const dataset = otbr.dataset || {};

    otbrTypeEl.value = otbr.otbr_type || dataset.otbr_type || 'NODE_OTBR';
    document.getElementById('otbr_id').value = otbr.otbr_id || '';
    eui64Input.value = otbr.eui64 || dataset.eui64 || '';
    ipInput.value = otbr.ip || '';
    latInput.value = dataset.lat ?? otbr.lat ?? '';
    lonInput.value = dataset.lon ?? otbr.lon ?? '';
    parlimenInput.value = dataset.parlimen ?? otbr.parlimen ?? '';

    registerBtn.textContent = 'Save Changes';
    registerBtn.dataset.editing = 'true';
    registerBtn.dataset.editingId = otbr.otbr_id;

    cancelBtn.style.display = 'inline-block';

    applyOtbrTypeRules();
    updateMapPreview();

    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  window.pingOtbr = async function pingOtbr(otbrId) {
    const otbr = allOtbr.find((o) => o.otbr_id === otbrId);

    if (!otbr) {
      showMessage('OTBR not found', 'error');
      return;
    }

    if (!otbr.ip) {
      showMessage(`No IP address configured for ${otbrId}`, 'error');
      return;
    }

    try {
      showMessage(`Pinging ${otbrId}...`, 'info');

      const res = await fetch(
        `${API_BASE}/api/otbr/ping/${encodeURIComponent(otbr.ip)}?otbr_id=${encodeURIComponent(otbrId)}&_=${Date.now()}`,
        { cache: 'no-store' }
      );

      const result = await res.json();

      if (!res.ok) {
        throw new Error(result.error || `HTTP ${res.status}`);
      }

      showMessage(
        result.alive
          ? `OTBR ${otbrId} is reachable via ${result.method}`
          : `OTBR ${otbrId} is not reachable`,
        result.alive ? 'success' : 'error'
      );

      await loadOtbrList();
    } catch (err) {
      console.error(err);
      showMessage(`Ping failed: ${err.message}`, 'error');
    }
  };

  applyOtbrTypeRules();
  updateMapPreview();
  loadOtbrList();
  initOtbrRealtimeSocket();
};

// ================== Helpers ==================

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function injectRegisterOtbrStyles() {
  if (document.getElementById('register-otbr-style')) {
    return;
  }

  const style = document.createElement('style');
  style.id = 'register-otbr-style';
  style.textContent = `
    .otbr-page {
      width: 100%;
      max-width: 1440px;
      margin: 0 auto;
      padding: 24px;
      color: #172033;
      background: #f5f7fb;
    }

    .otbr-page-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      margin-bottom: 18px;
    }

    .otbr-page-header h2 {
      margin: 0;
      font-size: 26px;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: #111827;
    }

    .otbr-page-header p {
      margin: 6px 0 0;
      color: #64748b;
      font-size: 14px;
    }

    .realtime-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      height: 34px;
      padding: 0 12px;
      border-radius: 999px;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      color: #475569;
      font-size: 13px;
      font-weight: 700;
      box-shadow: 0 6px 18px rgba(15, 23, 42, 0.05);
      white-space: nowrap;
    }

    .realtime-dot {
      width: 9px;
      height: 9px;
      border-radius: 999px;
      background: #94a3b8;
    }

    .realtime-dot.online {
      background: #22c55e;
      box-shadow: 0 0 0 4px rgba(34, 197, 94, 0.14);
    }

    .realtime-dot.offline {
      background: #ef4444;
      box-shadow: 0 0 0 4px rgba(239, 68, 68, 0.12);
    }

    .realtime-dot.connecting {
      background: #f59e0b;
      box-shadow: 0 0 0 4px rgba(245, 158, 11, 0.14);
    }

    .otbr-card {
      background: #ffffff;
      border: 1px solid #e5e7eb;
      border-radius: 16px;
      box-shadow: 0 10px 28px rgba(15, 23, 42, 0.06);
      padding: 20px;
      margin-bottom: 20px;
    }

    .otbr-card-header,
    .otbr-table-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      margin-bottom: 18px;
    }

    .otbr-card-header h3,
    .otbr-table-header h3 {
      margin: 0;
      font-size: 18px;
      font-weight: 700;
      color: #111827;
    }

    .otbr-card-header span,
    .otbr-table-header span {
      display: block;
      margin-top: 4px;
      color: #64748b;
      font-size: 13px;
    }

    .otbr-form-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px 20px;
    }

    .form-group {
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .form-group label {
      font-size: 13px;
      font-weight: 700;
      color: #334155;
    }

    .form-group label span {
      color: #dc2626;
    }

    .form-group small {
      color: #64748b;
      font-size: 12px;
      line-height: 1.4;
    }

    .form-group input,
    .form-group select,
    .table-tools input,
    .table-tools select,
    .confirm-dialog input {
      height: 40px;
      border: 1px solid #d7dce5;
      border-radius: 10px;
      padding: 0 12px;
      font-size: 14px;
      color: #111827;
      background: #ffffff;
      outline: none;
      transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
      box-sizing: border-box;
    }

    .form-group input:focus,
    .form-group select:focus,
    .table-tools input:focus,
    .table-tools select:focus,
    .confirm-dialog input:focus {
      border-color: #2563eb;
      box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.14);
    }

    .form-group input::placeholder {
      color: #9ca3af;
    }

    .ip-mask {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      letter-spacing: 0.02em;
    }

    .readonly-pill {
      height: 40px;
      display: inline-flex;
      align-items: center;
      width: fit-content;
      padding: 0 12px;
      border-radius: 999px;
      background: #eff6ff;
      color: #1d4ed8;
      border: 1px solid #bfdbfe;
      font-size: 13px;
      font-weight: 700;
    }

    .location-panel {
      grid-column: 1 / -1;
      display: grid;
      grid-template-columns: 1fr 1.2fr;
      gap: 20px;
      padding: 16px;
      border: 1px solid #e5e7eb;
      border-radius: 14px;
      background: linear-gradient(135deg, #f8fafc 0%, #ffffff 100%);
    }

    .location-fields {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 14px;
    }

    .map-preview {
      min-height: 112px;
      border: 1px dashed #cbd5e1;
      border-radius: 14px;
      background:
        linear-gradient(90deg, rgba(148, 163, 184, 0.12) 1px, transparent 1px),
        linear-gradient(rgba(148, 163, 184, 0.12) 1px, transparent 1px),
        #f8fafc;
      background-size: 18px 18px;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      color: #475569;
      text-align: center;
      padding: 16px;
    }

    .map-preview-icon {
      width: 36px;
      height: 36px;
      border-radius: 50%;
      background: #e0f2fe;
      color: #0369a1;
      display: grid;
      place-items: center;
      font-size: 20px;
      margin-bottom: 8px;
    }

    .map-preview strong {
      font-size: 14px;
      color: #0f172a;
    }

    .map-preview span {
      margin-top: 4px;
      font-size: 12px;
      color: #64748b;
    }

    .map-preview.has-location {
      border-style: solid;
      border-color: #93c5fd;
      background: #eff6ff;
    }

    .form-actions {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-top: 18px;
      padding-top: 16px;
      border-top: 1px solid #eef2f7;
    }

    .btn {
      height: 40px;
      padding: 0 16px;
      border: 0;
      border-radius: 10px;
      font-weight: 700;
      font-size: 14px;
      cursor: pointer;
      transition: transform 0.12s ease, box-shadow 0.12s ease, opacity 0.12s ease;
    }

    .btn:hover {
      transform: translateY(-1px);
    }

    .btn:disabled {
      opacity: 0.55;
      cursor: not-allowed;
      transform: none;
    }

    .btn-primary {
      background: #2563eb;
      color: #ffffff;
      box-shadow: 0 8px 18px rgba(37, 99, 235, 0.22);
    }

    .btn-secondary {
      background: #f1f5f9;
      color: #334155;
    }

    #cancel-edit-btn {
      display: none;
    }

    .form-message {
      margin-left: auto;
      font-size: 13px;
      font-weight: 700;
    }

    .form-message.success {
      color: #15803d;
    }

    .form-message.error {
      color: #dc2626;
    }

    .form-message.info {
      color: #2563eb;
    }

    .table-tools {
      display: flex;
      gap: 10px;
      align-items: center;
    }

    .table-search {
      height: 40px;
      min-width: 340px;
      display: flex;
      align-items: center;
      gap: 8px;
      border: 1px solid #d7dce5;
      border-radius: 10px;
      padding: 0 12px;
      background: #ffffff;
    }

    .table-search span {
      color: #64748b;
      font-size: 16px;
    }

    .table-search input {
      border: 0;
      box-shadow: none;
      padding: 0;
      width: 100%;
    }

    .table-search input:focus {
      box-shadow: none;
    }

    .table-tools select {
      min-width: 150px;
    }

    .table-shell {
      width: 100%;
      overflow-x: auto;
      border: 1px solid #e5e7eb;
      border-radius: 14px;
    }

    .modern-table {
      width: 100%;
      min-width: 1100px;
      border-collapse: separate;
      border-spacing: 0;
      background: #ffffff;
    }

    .modern-table thead th {
      position: sticky;
      top: 0;
      z-index: 1;
      background: #f8fafc;
      color: #475569;
      font-size: 12px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      text-align: left;
      padding: 13px 14px;
      border-bottom: 1px solid #e5e7eb;
    }

    .modern-table tbody td {
      padding: 13px 14px;
      border-bottom: 1px solid #eef2f7;
      color: #334155;
      font-size: 13px;
      vertical-align: middle;
    }

    .modern-table tbody tr:hover {
      background: #f8fafc;
    }

    .modern-table tbody tr:last-child td {
      border-bottom: 0;
    }

    .table-empty {
      text-align: center;
      color: #64748b;
      padding: 28px !important;
    }

    .error-text {
      color: #dc2626 !important;
    }

    .status-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 26px;
      padding: 0 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 800;
      white-space: nowrap;
    }

    .status-badge::before {
      content: "";
      width: 7px;
      height: 7px;
      border-radius: 50%;
    }

    .status-online {
      color: #166534;
      background: #dcfce7;
    }

    .status-online::before {
      background: #22c55e;
    }

    .status-offline {
      color: #991b1b;
      background: #fee2e2;
    }

    .status-offline::before {
      background: #ef4444;
    }

    .status-pending {
      color: #374151;
      background: #e5e7eb;
    }

    .status-pending::before {
      background: #9ca3af;
    }

    .action-group {
      display: inline-flex;
      gap: 6px;
    }

    .icon-btn {
      width: 32px;
      height: 32px;
      border: 1px solid #e2e8f0;
      border-radius: 9px;
      background: #ffffff;
      color: #334155;
      cursor: pointer;
      display: inline-grid;
      place-items: center;
      font-size: 15px;
      transition: background 0.12s ease, border-color 0.12s ease, transform 0.12s ease;
    }

    .icon-btn:hover {
      background: #f8fafc;
      border-color: #cbd5e1;
      transform: translateY(-1px);
    }

    .icon-btn.ping-btn {
      color: #ca8a04;
      background: #fefce8;
      border-color: #fde68a;
    }

    .icon-btn.edit-btn {
      color: #2563eb;
    }

    .icon-btn.delete-btn {
      color: #dc2626;
    }

    .muted {
      color: #94a3b8;
    }

    .hidden {
      display: none !important;
    }

    .confirm-modal {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.45);
      justify-content: center;
      align-items: center;
      z-index: 1000;
      padding: 16px;
    }

    .confirm-modal.show {
      display: flex;
    }

    .confirm-dialog {
      background: #ffffff;
      border-radius: 16px;
      padding: 20px;
      max-width: 420px;
      width: 100%;
      box-shadow: 0 24px 70px rgba(15, 23, 42, 0.24);
    }

    .confirm-dialog h3 {
      margin: 0 0 14px;
      font-size: 18px;
      color: #111827;
    }

    .confirm-dialog label {
      display: block;
      font-size: 13px;
      font-weight: 700;
      color: #334155;
      margin-bottom: 7px;
    }

    .confirm-dialog input {
      width: 100%;
    }

    .confirm-actions {
      display: flex;
      justify-content: flex-end;
      gap: 10px;
      margin-top: 16px;
    }

    @media (max-width: 1100px) {
      .otbr-page-header {
        flex-direction: column;
      }

      .otbr-form-grid {
        grid-template-columns: 1fr;
      }

      .location-panel {
        grid-template-columns: 1fr;
      }

      .otbr-table-header {
        flex-direction: column;
      }

      .table-tools {
        width: 100%;
      }

      .table-search {
        min-width: 0;
        flex: 1;
      }
    }
  `;

  document.head.appendChild(style);
}