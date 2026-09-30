// ---------- modal-setLantern.js ----------
import { getApiBase } from '../config.js';
const API_BASE = getApiBase();

// ---------- Bind "Set Lantern ID" button in popup ----------
export function bindSetLanternIdButton() {
  const btn = document.querySelector('.lantern-btn-change-profile');
  if (!btn) return;

  btn.addEventListener('click', async () => {
    const eui64 = btn.dataset.eui64;
    const currentLanternId = btn.dataset.lanternId || '';
    const nodeClass = btn.dataset.nodeClass || 'NODE_FTD';
    const otbrId = btn.dataset.otbrId || '';

    let gps = {
      lat: btn.dataset.lat || '',
      lon: btn.dataset.lon || '',
    };

    if (!gps.lat || !gps.lon) {
      gps = await fetchDeviceGPS(eui64, nodeClass);
    }

    console.log('Set Lantern Modal Data:', {
      lanternId: currentLanternId,
      eui64,
      nodeClass,
      otbrId,
      lat: gps.lat,
      lon: gps.lon,
    });

    openSetLanternIdModal(eui64, currentLanternId, gps, {
      nodeClass,
      otbrId,
    });
  });
}

// ---------- Open Modal ----------
function openSetLanternIdModal(eui64, existingLanternId = '', gps = {}, meta = {}) {
  document.getElementById('set-lantern-id-modal')?.remove();

  const modal = document.createElement('div');
  modal.id = 'set-lantern-id-modal';

  modal.innerHTML = `
    <div class="modal-backdrop"></div>
    <div class="modal-card lantern-id-modal">
      <h3>Set Lantern Details</h3>

      <div class="modal-field">
        <label>Lantern ID</label>
        <input id="lantern-id-input" type="text" value="${existingLanternId}" placeholder="e.g. JRB3-01-A" />
      </div>

      <div class="modal-field">
        <label>EUI-64</label>
        <input id="eui64-input" type="text" value="${eui64}" readonly />
      </div>

      <div class="modal-field-row">
        <div class="modal-field">
          <label>Latitude</label>
          <input id="lat-input" type="text" value="${gps.lat ?? ''}" readonly />
        </div>
        <div class="modal-field">
          <label>Longitude</label>
          <input id="lon-input" type="text" value="${gps.lon ?? ''}" readonly />
        </div>
      </div>

      <div class="modal-actions">
        <button class="btn-secondary" id="cancel-lantern-id">Cancel</button>
        <button class="btn-primary" id="save-lantern-id">Save</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  // Cancel button
  document.getElementById('cancel-lantern-id').addEventListener('click', () => modal.remove());

  // Save button
  document.getElementById('save-lantern-id').addEventListener('click', async () => {
    const lanternId = document.getElementById('lantern-id-input').value.trim();
    if (!lanternId) {
      alert('Lantern ID is required');
      return;
    }

    console.log('Saving Lantern ID:', lanternId, 'for EUI-64:', eui64);
    await saveLanternIdToDB({
      eui64,
      lanternId,
      nodeClass: meta.nodeClass,
      otbrId: meta.otbrId,
      lat: gps.lat,
      lon: gps.lon,
    });
    modal.remove();
  });
}

function normalizeEui64(v) {
  return String(v || "")
    .trim()
    .replace(/^0x/i, "")
    .toUpperCase();
}

async function fetchDeviceGPS(eui64) {
  try {
    const key = normalizeEui64(eui64);

    // Fetch locations list (your working endpoint)
    const res = await fetch(`${API_BASE}/api/devices/nodes_locations`, {
      cache: "no-store",
      headers: { "Accept": "application/json" },
    });

    if (!res.ok) throw new Error(`Failed to fetch nodes_locations (${res.status})`);

    const rows = await res.json();

    // Match by eui64 or node_id
    const hit = rows.find(r => {
      const rKey = normalizeEui64(r?.eui64 || r?.node_id);
      return rKey === key;
    });

    return {
      lat: hit?.lat ?? "",
      lon: hit?.lon ?? "",
    };
  } catch (err) {
    console.error(err);
    return { lat: "", lon: "" };
  }
}

function updateOpenLanternPopup(eui64, lanternId) {
  const title = document.querySelector('.lantern-popup-title');
  if (title) {
    title.textContent = lanternId || normalizeEui64(eui64);
  }

  const btn = document.querySelector('.lantern-btn-change-profile');
  if (btn) {
    btn.dataset.lanternId = lanternId || '';
  }

  console.log('[Set Lantern ID] Popup updated:', {
    eui64,
    lanternId,
  });
}


// async function fetchDeviceGPS(eui64) {
//   try {
//     const res = await fetch(`${API_BASE}/api/lanterns/${eui64}/gps`);
//     if (!res.ok) throw new Error('Failed to fetch GPS');

//     const data = await res.json();
//     console.log('Fetched GPS:', data);
//     return { lat: data.lat, lon: data.lon };
//   } catch (err) {
//     console.error(err);
//     return { lat: '', lon: '' };
//   }
// }

async function saveLanternIdToDB({
  eui64,
  lanternId,
  nodeClass = 'NODE_FTD',
  otbrId = '',
  lat = '',
  lon = '',
}) {
  try {
    const payload = {
      eui64: normalizeEui64(eui64),

      // Send both for compatibility
      lantern_id: lanternId,
      lanternId,

      node_class: nodeClass,
      nodeClass,

      otbr_id: otbrId,

      lat: lat === '' ? null : Number(lat),
      lon: lon === '' ? null : Number(lon),

      location_lat: lat === '' ? null : Number(lat),
      location_lon: lon === '' ? null : Number(lon),
    };

    console.log('[Set Lantern ID] POST payload:', payload);

    const res = await fetch(`${API_BASE}/api/lanterns/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      throw new Error(data.error || data.message || `Save failed (${res.status})`);
    }

    const savedLanternId =
      data?.data?.lantern_id ||
      data?.data?.record?.lantern_id ||
      data?.lantern_id ||
      lanternId;

    updateOpenLanternPopup(eui64, savedLanternId);

    alert('Lantern ID saved successfully');

    window.dispatchEvent(new CustomEvent('s5:lantern-id-updated', {
      detail: data,
    }));

    return data;
  } catch (err) {
    console.error('[Set Lantern ID] Error:', err);
    alert(`Error saving Lantern ID: ${err.message}`);
    throw err;
  }
}