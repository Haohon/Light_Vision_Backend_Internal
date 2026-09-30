// File: s5-web/assets/js/views/lamp-control.js
import { getApiBase } from '../config.js';
const API_BASE = getApiBase();

export function viewLampControl() {
  return `
  <div class="lamp-container">
    <h2>Lamp Control</h2>
    <form id="lampForm">
      <label for="lamp_otbr">OTBR:</label>
      <select id="lamp_otbr"><option value="">Auto resolve from DB</option></select>

      <label for="node_group_type">Target Type:</label>
      <select id="node_group_type">
        <option value="">Select Type</option>
        <option value="node">Node</option>
        <option value="group">Group</option>
        <option value="eui64">EUI64</option>  <!-- ✅ New option added -->
      </select>

      <label for="manual_target">Node / Group / EUI64:</label>
      <input type="text" id="manual_target" placeholder="Enter Node ID, Group ID, or EUI64">

      <button type="button" id="refresh-btn">Refresh</button>

      <div class="command-buttons">
        <button type="button" class="lamp-btn" data-action="turn_on" style="background:#10b981;">Turn ON</button>
        <button type="button" class="lamp-btn" data-action="turn_off" style="background:#ef4444;">Turn OFF</button>
        <button type="button" class="lamp-btn" data-action="dim" style="background:#facc15; color:#000;">Dim</button>
        <button type="button" class="lamp-btn" data-action="auto" style="background:#9ca3af;">Auto Mode</button>
        <!-- ✅ New FindMe button -->
        <button type="button" class="lamp-btn" data-action="find_me" style="background:#0ea5e9;">Find Me</button>
      </div>

    </form>

    <div id="lamp-msg"></div>
    <hr>
    <h3>Command History</h3>
    <div style="overflow-x:auto;">
      <table>
        <thead>
          <tr><th>Time</th><th>Target</th><th>Action</th><th>Result</th></tr>
        </thead>
        <tbody id="recentCommandsBody"></tbody>
      </table>
    </div>
  </div>

  <div id="confirmModal" class="modal">
    <div class="modal-content">
      <p id="confirmText"></p>

      <!-- Password input -->
      <div id="passwordContainer" style="display:none; margin:10px 0;">
        <label for="confirmPassword">Enter Password:</label>
        <input type="password" id="confirmPassword" placeholder="Password">
      </div>

      <div id="dimSliderContainer">
        <label>Brightness: <span id="dimValue">50</span>%</label>
        <input type="range" id="dimSlider" min="10" max="100" step="10" value="50">
        <button id="sendDimBtn">Send Dim</button>
      </div>
      <div style="margin-top:12px; display:flex; gap:10px; justify-content:center;">
        <button id="confirmYes" style="background:#2196f3; color:white;">Yes</button>
        <button id="confirmCancel" style="background:#ccc; color:black;">Cancel</button>
      </div>
    </div>
  </div>
  `;
}

// Attach interactive behavior after render
viewLampControl.afterRender = function () {
  const otbrSelect = document.getElementById('lamp_otbr');
  const typeSelect = document.getElementById('node_group_type');
  const manualTarget = document.getElementById('manual_target');
  const refreshBtn = document.getElementById('refresh-btn');
  const commandContainer = document.querySelector('.command-buttons');

  const confirmModal = document.getElementById('confirmModal');
  const confirmText = document.getElementById('confirmText');
  const confirmYes = document.getElementById('confirmYes');
  const confirmCancel = document.getElementById('confirmCancel');
  const dimSliderContainer = document.getElementById('dimSliderContainer');
  const dimSlider = document.getElementById('dimSlider');
  const dimValue = document.getElementById('dimValue');
  const sendDimBtn = document.getElementById('sendDimBtn');
  const passwordContainer = document.getElementById('passwordContainer');

  // Load OTBRs
  async function loadOtbrOptions() {
    otbrSelect.innerHTML = '<option value="">Auto resolve from DB</option>';
    try {
      const res = await fetch(`${API_BASE}/api/otbr`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const otbrs = await res.json();
      otbrs.forEach(o => {
        const opt = document.createElement('option');
        opt.value = o.otbr_id;
        opt.textContent = o.otbr_id;
        otbrSelect.appendChild(opt);
      });
    } catch (err) {
      console.error('[LampControl] loadOtbrOptions:', err);
    }
  }
  loadOtbrOptions();

  // Confirmation modal
  function showConfirm(target, action, callback) {
    const PASSWORD_REQUIRED = true; // toggle password requirement
    const correctPassword = "1234"; // change to your real logic

    confirmText.textContent = `Confirm ${action.toUpperCase()} for "${target}"?`;
    dimSliderContainer.style.display = (action === 'dim') ? 'block' : 'none';
    if (passwordContainer) {
      passwordContainer.style.display = PASSWORD_REQUIRED ? 'block' : 'none';
    }
    confirmModal.classList.add('show');

    // cleanup previous listeners safely
    if (confirmYes) confirmYes.onclick = null;
    if (confirmCancel) confirmCancel.onclick = null;
    if (sendDimBtn) sendDimBtn.onclick = null;
    if (dimSlider) dimSlider.oninput = null;

    const close = () => confirmModal.classList.remove('show');

    if (action !== 'dim') {
      if (confirmYes) confirmYes.style.display = 'inline-block';
      if (confirmYes) {
        confirmYes.onclick = () => {
          if (PASSWORD_REQUIRED) {
            const pwInput = document.getElementById('confirmPassword');
            if (!pwInput.value) return alert("Password required!");
            if (pwInput.value !== correctPassword) return alert("Incorrect password!");
            pwInput.value = ""; // clear
          }
          close();
          callback({});
        };
      }
    } else {
      if (confirmYes) confirmYes.style.display = 'none';
      if (dimValue && dimSlider) {
        dimValue.textContent = dimSlider.value;
        dimSlider.oninput = () => dimValue.textContent = dimSlider.value;
      }
      if (sendDimBtn && dimSlider && dimValue) {
        sendDimBtn.onclick = () => {
          if (PASSWORD_REQUIRED) {
            const pwInput = document.getElementById('confirmPassword');
            if (!pwInput.value) return alert("Password required!");
            if (pwInput.value !== correctPassword) return alert("Incorrect password!");
            pwInput.value = ""; // clear
          }
          const brightness = Number(dimSlider.value);
          close();
          callback({ brightness });
          dimSlider.value = 50;
          dimValue.textContent = 50;
        };
      }
    }

    if (confirmCancel) {
      confirmCancel.onclick = close;
    }
  }

  // Click outside / ESC to close
  confirmModal.onclick = e => { if (e.target === confirmModal) confirmModal.classList.remove('show'); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape') confirmModal.classList.remove('show'); });

  // Command buttons
  commandContainer.addEventListener('click', (e) => {
    const btn = e.target.closest('.lamp-btn');
    if (!btn) return;

    const target = manualTarget.value.trim();
    if (!target) { alert('Enter Node/Group ID/EUI64'); return; }

    const action = btn.dataset.action;
    showConfirm(target, action, (extra = {}) => {
      window.sendLampCommand(target, action, extra);
    });
  });

  // Refresh
  refreshBtn.onclick = () => {
    loadOtbrOptions();
    manualTarget.value = '';
    typeSelect.value = '';
  };
};

// Global command sender used by the modal AND the Lamp Control page
window.sendLampCommand = async function (target, action, extra = {}) {
  const otbrSelect = document.getElementById('lamp_otbr');
  const typeSelect = document.getElementById('node_group_type');
  const tbody = document.getElementById('recentCommandsBody');
  const toast = document.getElementById('lamp-msg');

  // 1) OTBR ID: prefer value passed from popup (extra.otbr_id), fallback to dropdown
  const otbr_id =
    (extra.otbr_id && String(extra.otbr_id).trim()) ||
    otbrSelect?.value?.trim();

  // 2) Target type (node / group): prefer popup, else UI, else default to 'node'
  const target_type_ui =
    extra.target_type ||
    typeSelect?.value?.trim() ||
    'node'; // popup / map case uses node by default

  const target_value = target;

  // Map UI -> API field names
  const mappedTargetType =
    (target_type_ui === 'node') ? 'node_id' :
    (target_type_ui === 'group') ? 'group_id' :
    (target_type_ui === 'eui64') ? 'eui64' :  // ✅ New mapping for EUI64
    target_type_ui;

  // -------- Validation --------
  // otbr_id is optional for node_id, eui64, and group_id.
  // Backend resolves node/eui64 targets from DB.
  // For group_id, backend expands group_id -> devices[] -> eui64/IPv6 targets,
  // then publishes one MQTT command per affected OTBR.
  if (!target_type_ui) {
    alert('Select target type (Node/Group)');
    return;
  }
  if (!target_value) {
    alert('Enter Node/Group ID');
    return;
  }

  let displayAction = action;
  if ((action === 'dim' || action === 'find_me') && extra.brightness !== undefined) {
    displayAction = `${action} (${extra.brightness}%)`;
  }

  // Target text for history table
  const targetDescription = otbr_id
    ? `${mappedTargetType}:${target_value} @ ${otbr_id}`
    : `${mappedTargetType}:${target_value}`;

  // Add pending row (only if the table exists – on /lamp-control page)
  const now = new Date().toLocaleTimeString();
  const rowHtml = `<tr>
    <td>${now}</td>
    <td>${targetDescription}</td>
    <td>${displayAction}</td>
    <td class="cmd-result">Pending</td>
  </tr>`;
  tbody?.insertAdjacentHTML('afterbegin', rowHtml);
  const firstRow = tbody?.querySelector('tr');
  const resultCell = firstRow?.querySelector('.cmd-result');

  // Toast (if present)
  if (toast) {
    const viaText = otbr_id ? ` via ${otbr_id}` : ' via auto-resolved OTBR(s)';
    toast.textContent = `⏳ Sending "${displayAction}" to ${target_value}${viaText}...`;
  }

  try {
    // Build request body – otbr_id may be undefined; backend resolves it from DB
    const body = {
      target_type: mappedTargetType,
      target_value,
      command: action,
    };

    if (otbr_id) {
      body.otbr_id = otbr_id;
    }
    if ((action === 'dim' || action === 'find_me') && extra.brightness !== undefined) {
      body.dim = Number(extra.brightness);
    }

    const res = await fetch(`${API_BASE}/api/lamp_control/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      if (resultCell) resultCell.textContent = `Failed: ${err.error || res.status}`;
      if (toast) toast.textContent = `❌ ${err.error || `Failed (${res.status})`}`;
      return;
    }

    const data = await res.json();
    if (resultCell) resultCell.textContent = 'Success';
    if (toast) {
      toast.textContent = `✅ ${data.message || 'Command sent'}`;
      setTimeout(() => (toast.textContent = ''), 2000);
    }
  } catch (e) {
    console.error('[LampControl] sendLampCommand error:', e);
    if (resultCell) resultCell.textContent = `Failed: ${e.message}`;
    if (toast) toast.textContent = `❌ ${e.message}`;
  }
};
