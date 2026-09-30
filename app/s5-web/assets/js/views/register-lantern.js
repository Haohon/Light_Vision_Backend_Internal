// s5-web/assets/js/views/register-lantern.js

import { navigate } from '../router.js';
import { getApiBase } from '../config.js';

const API_BASE = getApiBase();

export function viewRegisterLantern() {
  return `
  <section class="card" style="padding:16px; max-width:1024px; margin:0 auto;">
    <h2 style="margin-bottom:4px;">FTD Replacement</h2>
    <p style="margin-bottom:16px; font-size:13px; color:#666;">
      Bind a physical lantern ID (e.g. <code>JRB3-01-A</code>) to an already registered FTD by <code>EUI-64</code>,
      for Replacment. Once bound, this lantern ID will own its time profiles and active profile.
    </p>

    <div style="margin-bottom:12px;">
      <button id="btnBackManagement" class="btn btn-secondary" style="padding:6px 12px; font-size:13px;">
        <i data-lucide="arrow-left"></i> Back to Management
      </button>
    </div>

    <!-- Bind Form -->
    <div class="card" style="padding:16px; background:#f9f9f9; border-radius:8px; margin-bottom:16px;">
      <form id="registerLanternForm" autocomplete="off">
        <div style="
          display:grid;
          grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
          gap:16px 24px;
        ">
          <!-- Lantern ID -->
          <div class="form-field">
            <label for="lanternId" style="display:block; font-size:13px; font-weight:500; margin-bottom:4px;">
              Lantern ID <span style="color:#c62828">*</span>
            </label>
            <input
              type="text"
              id="lanternId"
              name="lantern_id"
              placeholder="JRB3-01-A"
              required
              style="width:100%; padding:6px 8px; border-radius:4px; border:1px solid #ccc; font-size:13px;"
            />
            <div style="font-size:11px; color:#777; margin-top:2px;">
              Human-readable ID printed on pole. Stored in UPPERCASE.
            </div>
          </div>

          <!-- EUI-64 -->
          <div class="form-field">
            <label for="eui64" style="display:block; font-size:13px; font-weight:500; margin-bottom:4px;">
              EUI-64 (FTD) <span style="color:#c62828">*</span>
            </label>
            <input
              type="text"
              id="eui64"
              name="eui64"
              placeholder="F4CE36FFFE123456"
              required
              style="width:100%; padding:6px 8px; border-radius:4px; border:1px solid #ccc; font-size:13px;"
            />
            <div style="font-size:11px; color:#777; margin-top:2px;">
              Must match an existing FTD that was already registered.
            </div>
          </div>

          <!-- GROUP ID (optional) -->
          <div class="form-field">
            <label for="groupId" style="display:block; font-size:13px; font-weight:500; margin-bottom:4px;">
              GROUP ID
            </label>
            <input
              type="text"
              id="groupId"
              name="group_id"
              placeholder="A1 / Z3 / CUSTOM"
              style="width:100%; padding:6px 8px; border-radius:4px; border:1px solid #ccc; font-size:13px;"
            />
            <div style="font-size:11px; color:#777; margin-top:2px;">
              Optional; will override existing group for this FTD if provided.
            </div>
          </div>

          <!-- Latitude -->
          <div class="form-field">
            <label for="lat" style="display:block; font-size:13px; font-weight:500; margin-bottom:4px;">
              Latitude
            </label>
            <input
              type="text"
              id="lat"
              name="location_lat"
              placeholder="3.112345"
              style="width:100%; padding:6px 8px; border-radius:4px; border:1px solid:#ccc; font-size:13px;"
            />
          </div>

          <!-- Longitude -->
          <div class="form-field">
            <label for="lon" style="display:block; font-size:13px; font-weight:500; margin-bottom:4px;">
              Longitude
            </label>
            <input
              type="text"
              id="lon"
              name="location_lon"
              placeholder="101.612345"
              style="width:100%; padding:6px 8px; border-radius:4px; border:1px solid:#ccc; font-size:13px;"
            />
          </div>
        </div>

        <div style="margin-top:16px; display:flex; gap:8px; flex-wrap:wrap;">
          <button
            type="submit"
            id="btnRegisterLanternSubmit"
            class="btn btn-primary"
            style="background:#1976d2; color:#fff; border:none; padding:8px 16px; border-radius:4px; font-size:13px; cursor:pointer;"
          >
            <i data-lucide="link"></i> Bind Lantern to FTD
          </button>
          <button
            type="button"
            id="btnResetLanternForm"
            class="btn btn-secondary"
            style="background:#eee; color:#333; border:none; padding:8px 16px; border-radius:4px; font-size:13px; cursor:pointer;"
          >
            <i data-lucide="undo-2"></i> Reset
          </button>
        </div>
      </form>
    </div>

    <!-- Lantern List -->
    <div class="card" style="padding:16px; margin-top:8px;">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
        <h3 style="margin:0; font-size:15px;">Lantern List</h3>
        <span id="lanternListCount" style="font-size:11px; color:#666;">Loading...</span>
      </div>

      <div style="overflow-x:auto;">
        <table style="width:100%; border-collapse:collapse; font-size:13px;">
          <thead>
            <tr style="background:#eee;">
              <th style="text-align:left; padding:6px 8px;">Lantern ID</th>
              <th style="text-align:left; padding:6px 8px;">EUI-64</th>
              <th style="text-align:left; padding:6px 8px;">Lat</th>
              <th style="text-align:left; padding:6px 8px;">Lon</th>
            </tr>
          </thead>
          <tbody id="lanternListBody"></tbody>
        </table>
      </div>
    </div>

    <div id="lanternToast" class="lantern-toast" style="
      position:fixed;
      right:16px;
      bottom:16px;
      min-width:220px;
      max-width:320px;
      background:#323232;
      color:#fff;
      padding:10px 12px;
      border-radius:6px;
      font-size:13px;
      box-shadow:0 3px 10px rgba(0,0,0,0.3);
      opacity:0;
      transform:translateY(10px);
      transition:opacity 0.2s ease, transform 0.2s ease;
      z-index:2000;
    "></div>
  </section>
  `;
}

viewRegisterLantern.afterRender = function () {
  const form = document.getElementById('registerLanternForm');
  const btnSubmit = document.getElementById('btnRegisterLanternSubmit');
  const btnReset = document.getElementById('btnResetLanternForm');
  const btnBack = document.getElementById('btnBackManagement');

  btnBack?.addEventListener('click', (e) => {
    e.preventDefault();
    navigate('#/management');
  });

  btnReset?.addEventListener('click', () => form?.reset());

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!btnSubmit) return;

    const fd = new FormData(form);

    let lantern_id = String(fd.get('lantern_id') || '').trim().toUpperCase();
    let eui64      = String(fd.get('eui64') || '').trim();
    const group_id = String(fd.get('group_id') || '').trim();
    const latStr   = String(fd.get('location_lat') || '').trim();
    const lonStr   = String(fd.get('location_lon') || '').trim();

    if (!lantern_id || !eui64) {
      showLanternToast('Lantern ID and EUI-64 are required', 'error');
      return;
    }

    eui64 = normalizeHex(eui64);

    const payload = {
      lantern_id,
      eui64,
      group_id: group_id || null,
      location_lat: latStr ? Number(latStr) : null,
      location_lon: lonStr ? Number(lonStr) : null,
    };

    btnSubmit.disabled = true;

    try {
      const res = await fetch(`${API_BASE}/api/lanterns/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const data = await safeJson(res);
        const msg = data?.error || `Failed to bind lantern (HTTP ${res.status})`;
        showLanternToast(msg, 'error');
      } else {
        showLanternToast('Lantern successfully bound to FTD', 'success');
        form.reset();
        // reload table so new lantern appears
        loadLanternList();
      }
    } catch (err) {
      console.error('[register-lantern] error:', err);
      showLanternToast('Network error while binding lantern', 'error');
    } finally {
      btnSubmit.disabled = false;
    }
  });

  // initial load of list
  loadLanternList();

  if (window.lucide) {
    lucide.createIcons({
      width: 20,
      height: 20
    });
  }
};

// ---------- helpers ----------

function normalizeHex(s) {
  const raw = String(s || '').trim();
  if (!raw) return '';
  return raw.replace(/^0x/i, '').toUpperCase();
}

async function safeJson(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

let toastTimer = null;
function showLanternToast(message, type = 'success') {
  const el = document.getElementById('lanternToast');
  if (!el) return;
  el.textContent = message;
  el.style.background = type === 'error' ? '#c62828' : '#2e7d32';
  el.style.opacity = '1';
  el.style.transform = 'translateY(0)';

  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(10px)';
  }, 3000);
}

async function loadLanternList() {
  const tbody = document.getElementById('lanternListBody');
  const countLabel = document.getElementById('lanternListCount');
  if (!tbody) return;

  tbody.innerHTML = '';
  if (countLabel) countLabel.textContent = 'Loading...';

  try {
    const res = await fetch(`${API_BASE}/api/lanterns`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = await res.json();

    const lanterns = (list || []).filter((d) => d.lantern_id); // only those already bound
    lanterns.sort((a, b) => String(a.lantern_id).localeCompare(String(b.lantern_id)));

    if (countLabel) {
      countLabel.textContent = `${lanterns.length} lantern(s)`;
    }

    if (!lanterns.length) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td colspan="4" style="padding:6px 8px; font-size:12px; color:#777;">No lanterns bound yet.</td>`;
      tbody.appendChild(tr);
      return;
    }

    lanterns.forEach((dev) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td style="padding:6px 8px;">${dev.lantern_id || ''}</td>
        <td style="padding:6px 8px;">${dev.eui64 || ''}</td>
        <td style="padding:6px 8px;">${dev.location_lat ?? ''}</td>
        <td style="padding:6px 8px;">${dev.location_lon ?? ''}</td>
      `;
      tbody.appendChild(tr);
    });
  } catch (err) {
    console.error('[register-lantern] failed to load lantern list:', err);
    if (countLabel) countLabel.textContent = 'Failed to load lanterns';
    const tr = document.createElement('tr');
    tr.innerHTML = `<td colspan="4" style="padding:6px 8px; font-size:12px; color:#c62828;">Failed to load lantern list</td>`;
    tbody.appendChild(tr);
  }
}
