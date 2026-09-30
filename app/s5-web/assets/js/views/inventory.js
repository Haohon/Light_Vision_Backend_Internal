import {
  bindInventoryLanternToPole,
  bindInventoryNodeToLantern,
  createInventoryAsset,
  createInventoryPole,
  getInventoryDashboard,
} from '../api.js';

const state = {
  loading: true,
  error: '',
  toast: '',
  toastKind: 'info',
  rows: [],
  kpis: {},
  filters: {},
  selectedRow: null,
  query: {
    q: '',
    parlimen: '',
    pole: '',
    asset_type: '',
    status: '',
    quality: '',
    group: '',
    otbr: '',
  },
};

let toastTimer = null;

export function viewInventory() {
  return `
    <section id="inventory-root" class="inventory-dashboard">
      <header class="inventory-header">
        <div>
          <span class="inventory-eyebrow">Physical Assets</span>
          <h1>Inventory Dashboard</h1>
          <p>Track poles, lanterns, nodes, stock status, and live device binding.</p>
        </div>
        <div class="inventory-header-actions">
          <span id="inventoryUpdated" class="inventory-updated">Loading...</span>
          <button id="inventoryRefreshBtn" class="inventory-btn" type="button">
            <i data-lucide="refresh-cw"></i>
            Refresh
          </button>
        </div>
      </header>

      <div id="inventoryToast" class="inventory-toast" hidden></div>
      <div id="inventoryError" class="inventory-banner" hidden></div>

      <section class="inventory-kpis" id="inventoryKpis"></section>

      <section class="inventory-workspace">
        <div class="inventory-main">
          <div class="inventory-toolbar">
            <div class="inventory-search">
              <i data-lucide="search"></i>
              <input id="inventorySearch" type="search" placeholder="Search pole, lantern, node, EUI-64">
            </div>
            <select id="inventoryTypeFilter" aria-label="Asset type"></select>
            <select id="inventoryStatusFilter" aria-label="Status"></select>
            <select id="inventoryParlimenFilter" aria-label="Parlimen"></select>
            <select id="inventoryPoleFilter" aria-label="Pole"></select>
            <select id="inventoryQualityFilter" aria-label="Data quality"></select>
            <select id="inventoryGroupFilter" aria-label="Group"></select>
            <select id="inventoryOtbrFilter" aria-label="OTBR"></select>
          </div>

          <div class="inventory-health" id="inventoryHealth"></div>

          <div class="inventory-table-wrap">
            <table class="inventory-table">
              <thead>
                <tr>
                  <th>Pole</th>
                  <th>Lantern</th>
                  <th>Node / EUI-64</th>
                  <th>Class</th>
                  <th>OTBR / Group</th>
                  <th>Location</th>
                  <th>Status</th>
                  <th>Last Seen</th>
                </tr>
              </thead>
              <tbody id="inventoryRows"></tbody>
            </table>
          </div>
        </div>

        <aside class="inventory-side">
          <form id="inventoryPoleForm" class="inventory-form">
            <div class="inventory-form-head">
              <h2><i data-lucide="map-pin-plus"></i> Add Pole</h2>
            </div>
            <input name="pole_id" placeholder="Pole ID" required>
            <input name="parlimen" list="inventoryParlimenOptions" placeholder="Parlimen">
            <div class="inventory-form-grid">
              <input name="site" placeholder="Site">
              <input name="area" placeholder="Area">
              <input name="lat" placeholder="Latitude" inputmode="decimal">
              <input name="lon" placeholder="Longitude" inputmode="decimal">
            </div>
            <div class="inventory-form-grid">
              <select name="arm_count">
                <option value="1">Single Arm</option>
                <option value="2">Double Arm</option>
                <option value="3">3 Arm</option>
                <option value="4">4 Arm</option>
              </select>
              <select name="status">
                <option value="active">Active</option>
                <option value="planned">Planned</option>
                <option value="maintenance">Maintenance</option>
                <option value="retired">Retired</option>
              </select>
            </div>
            <textarea name="notes" placeholder="Notes"></textarea>
            <button class="inventory-btn inventory-btn--primary" type="submit">
              <i data-lucide="plus"></i>
              Save Pole
            </button>
          </form>

          <form id="inventoryBindLanternForm" class="inventory-form">
            <div class="inventory-form-head">
              <h2><i data-lucide="lightbulb"></i> Bind Lantern</h2>
            </div>
            <input name="pole_id" list="inventoryPoleOptions" placeholder="Pole ID" required>
            <div class="inventory-form-grid">
              <select name="arm_slot" required>
                <option value="1">Arm 1</option>
                <option value="2">Arm 2</option>
                <option value="3">Arm 3</option>
                <option value="4">Arm 4</option>
              </select>
              <input name="lantern_id" list="inventoryLanternOptions" placeholder="Lantern ID" required>
            </div>
            <div class="inventory-form-grid">
              <input name="model" placeholder="Model">
              <input name="serial_number" placeholder="Serial number">
            </div>
            <input name="installed_at" type="date" title="Installed date">
            <textarea name="notes" placeholder="Notes"></textarea>
            <button class="inventory-btn inventory-btn--primary" type="submit">
              <i data-lucide="link"></i>
              Bind Lantern
            </button>
          </form>

          <form id="inventoryBindNodeForm" class="inventory-form">
            <div class="inventory-form-head">
              <h2><i data-lucide="radio-tower"></i> Bind Node</h2>
            </div>
            <input name="lantern_id" list="inventoryLanternOptions" placeholder="Lantern ID" required>
            <input name="eui64" placeholder="Registered node EUI-64" required>
            <div class="inventory-form-grid">
              <select name="node_class">
                <option value="NODE_FTD">Node FTD</option>
                <option value="NODE_OTBR">Node OTBR</option>
              </select>
              <input name="otbr_id" placeholder="OTBR ID if needed">
            </div>
            <input name="group_id" placeholder="Group ID">
            <button class="inventory-btn inventory-btn--primary" type="submit">
              <i data-lucide="link-2"></i>
              Bind Node
            </button>
          </form>

          <form id="inventoryAssetForm" class="inventory-form">
            <div class="inventory-form-head">
              <h2><i data-lucide="package-plus"></i> Link Asset</h2>
            </div>
            <div class="inventory-form-grid">
              <select name="asset_type" required>
                <option value="lantern">Lantern</option>
                <option value="node">Node</option>
                <option value="otbr">OTBR</option>
                <option value="driver">Driver</option>
                <option value="sensor">Sensor</option>
                <option value="spare_part">Spare Part</option>
                <option value="pole">Pole</option>
              </select>
              <select name="status">
                <option value="installed">Installed</option>
                <option value="spare">Spare</option>
                <option value="faulty">Faulty</option>
                <option value="retired">Retired</option>
              </select>
            </div>
            <input name="pole_id" placeholder="Pole ID for installed asset">
            <input name="lantern_id" placeholder="Lantern ID">
            <input name="eui64" placeholder="Node/OTBR EUI-64">
            <div class="inventory-form-grid">
              <input name="model" placeholder="Model">
              <input name="serial_number" placeholder="Serial number">
              <input name="cost" placeholder="Cost" inputmode="decimal">
              <input name="installed_at" type="date" title="Installed date">
            </div>
            <textarea name="notes" placeholder="Notes"></textarea>
            <button class="inventory-btn inventory-btn--primary" type="submit">
              <i data-lucide="link"></i>
              Save Asset
            </button>
          </form>
          <datalist id="inventoryPoleOptions"></datalist>
          <datalist id="inventoryLanternOptions"></datalist>
          <datalist id="inventoryParlimenOptions"></datalist>
        </aside>
      </section>

      <aside id="inventoryDrawer" class="inventory-drawer" aria-hidden="true">
        <div class="inventory-drawer-head">
          <div>
            <span class="inventory-eyebrow">Asset Detail</span>
            <h2 id="inventoryDrawerTitle">No asset selected</h2>
          </div>
          <button id="inventoryDrawerClose" class="inventory-icon-btn" type="button" title="Close">
            <i data-lucide="x"></i>
          </button>
        </div>
        <div id="inventoryDrawerBody"></div>
      </aside>
    </section>
  `;
}

viewInventory.afterRender = function () {
  applyHashFilters();
  bindInventoryEvents();
  refreshInventory();
  renderIcons();
};

function bindInventoryEvents() {
  document.getElementById('inventoryRefreshBtn')?.addEventListener('click', () => refreshInventory());
  document.getElementById('inventoryDrawerClose')?.addEventListener('click', closeDrawer);

  document.getElementById('inventorySearch')?.addEventListener('input', debounce((event) => {
    state.query.q = event.target.value.trim();
    refreshInventory({ silent: true });
  }, 250));

  [
    ['inventoryTypeFilter', 'asset_type'],
    ['inventoryStatusFilter', 'status'],
    ['inventoryParlimenFilter', 'parlimen'],
    ['inventoryPoleFilter', 'pole'],
    ['inventoryQualityFilter', 'quality'],
    ['inventoryGroupFilter', 'group'],
    ['inventoryOtbrFilter', 'otbr'],
  ].forEach(([id, key]) => {
    document.getElementById(id)?.addEventListener('change', (event) => {
      state.query[key] = event.target.value;
      refreshInventory({ silent: true });
    });
  });

  document.getElementById('inventoryRows')?.addEventListener('click', (event) => {
    const rowEl = event.target.closest('[data-row-id]');
    if (!rowEl) return;
    const row = state.rows.find((item) => item.row_id === rowEl.dataset.rowId);
    if (row) openDrawer(row);
  });

  document.getElementById('inventoryDrawerBody')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-bind-arm]');
    if (!button) return;
    const form = document.getElementById('inventoryBindLanternForm');
    if (!form) return;
    form.elements.pole_id.value = button.dataset.bindPole || '';
    form.elements.arm_slot.value = button.dataset.bindArm || '1';
    form.elements.lantern_id.focus();
    closeDrawer();
  });

  document.getElementById('inventoryPoleForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const payload = formPayload(form, ['lat', 'lon', 'arm_count']);
    const result = await createInventoryPole(payload);
    if (!result) {
      showToast('Failed to save pole. Check duplicate Pole ID or backend status.', 'error');
      return;
    }
    form.reset();
    showToast('Pole saved.', 'success');
    await refreshInventory({ silent: true });
  });

  document.getElementById('inventoryAssetForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const payload = formPayload(form, ['cost']);
    const result = await createInventoryAsset(payload);
    if (!result) {
      showToast('Failed to save asset. Check Pole ID, serial number, and required fields.', 'error');
      return;
    }
    form.reset();
    form.elements.status.value = 'installed';
    showToast('Asset saved.', 'success');
    await refreshInventory({ silent: true });
  });

  document.getElementById('inventoryBindLanternForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const payload = formPayload(form, ['arm_slot']);
    const poleId = payload.pole_id;
    delete payload.pole_id;
    const result = await bindInventoryLanternToPole(poleId, payload);
    if (!result) {
      showToast('Failed to bind lantern. Check pole arm capacity and existing slot use.', 'error');
      return;
    }
    form.reset();
    showToast('Lantern bound to pole.', 'success');
    await refreshInventory({ silent: true });
  });

  document.getElementById('inventoryBindNodeForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const payload = formPayload(form);
    const lanternId = payload.lantern_id;
    delete payload.lantern_id;
    const result = await bindInventoryNodeToLantern(lanternId, payload);
    if (!result) {
      showToast('Failed to bind node. Check EUI-64, node class, and existing lantern binding.', 'error');
      return;
    }
    form.reset();
    form.elements.node_class.value = 'NODE_FTD';
    showToast('Node bound to lantern.', 'success');
    await refreshInventory({ silent: true });
  });
}

async function refreshInventory({ silent = false } = {}) {
  state.loading = !silent;
  state.error = '';
  if (!silent) renderLoading();

  const data = await getInventoryDashboard(state.query);
  state.kpis = data?.kpis || {};
  state.rows = Array.isArray(data?.rows) ? data.rows : [];
  state.filters = data?.filters || {};
  state.error = window.__S5_BACKEND_OFFLINE__ ? 'Inventory data is unavailable. Showing empty or cached-safe state.' : '';

  renderInventory(data);
}

function renderInventory(data = {}) {
  renderKpis();
  renderHealth();
  renderFilters();
  renderDatalists();
  renderRows();
  openHashTarget();

  const updated = document.getElementById('inventoryUpdated');
  if (updated) {
    updated.textContent = data.generated_at
      ? `Updated ${new Date(data.generated_at).toLocaleTimeString()}`
      : 'Updated just now';
  }

  const error = document.getElementById('inventoryError');
  if (error) {
    error.hidden = !state.error;
    error.textContent = state.error;
  }

  renderIcons();
}

function renderDatalists() {
  const poleOptions = document.getElementById('inventoryPoleOptions');
  const lanternOptions = document.getElementById('inventoryLanternOptions');
  const parlimenOptions = document.getElementById('inventoryParlimenOptions');
  if (poleOptions) {
    const poles = [...new Set(state.rows.map((row) => row.pole_id).filter(Boolean))].sort();
    poleOptions.innerHTML = poles.map((poleId) => `<option value="${escapeAttr(poleId)}"></option>`).join('');
  }
  if (parlimenOptions) {
    const parlimens = [...new Set(state.rows.map((row) => row.parlimen).filter(Boolean))].sort();
    parlimenOptions.innerHTML = parlimens.map((name) => `<option value="${escapeAttr(name)}"></option>`).join('');
  }
  if (lanternOptions) {
    const lanterns = [...new Set([
      ...state.rows.map((row) => row.lantern_id).filter(Boolean),
      ...state.rows.flatMap((row) => (row.arm_slots || []).map((slot) => slot.lantern_id).filter(Boolean)),
    ])].sort();
    lanternOptions.innerHTML = lanterns.map((lanternId) => `<option value="${escapeAttr(lanternId)}"></option>`).join('');
  }
}

function renderLoading() {
  const rows = document.getElementById('inventoryRows');
  if (rows) rows.innerHTML = `<tr><td colspan="8" class="inventory-empty">Loading inventory...</td></tr>`;
}

function renderKpis() {
  const el = document.getElementById('inventoryKpis');
  if (!el) return;
  const items = [
    ['Poles', state.kpis.total_poles, 'map-pin'],
    ['Lanterns', state.kpis.installed_lanterns, 'lightbulb'],
    ['Nodes', state.kpis.installed_nodes, 'radio-tower'],
    ['Spares', state.kpis.spare_assets, 'package'],
    ['Faulty', state.kpis.faulty_assets, 'triangle-alert'],
    ['Retired', state.kpis.retired_assets, 'archive'],
  ];
  el.innerHTML = items.map(([label, value, icon]) => `
    <article class="inventory-kpi">
      <i data-lucide="${icon}"></i>
      <span>${escapeHtml(label)}</span>
      <strong>${Number(value || 0).toLocaleString()}</strong>
    </article>
  `).join('');
}

function renderHealth() {
  const el = document.getElementById('inventoryHealth');
  if (!el) return;
  const items = [
    ['Online', state.kpis.online, 'online'],
    ['Stale', state.kpis.stale, 'stale'],
    ['Offline', state.kpis.offline, 'offline'],
    ['Unbound', state.kpis.unbound, 'unbound'],
    ['Missing GPS', state.kpis.missing_location, 'missing'],
    ['Quality', state.kpis.quality_warnings, 'quality'],
  ];
  el.innerHTML = items.map(([label, value, kind]) => `
    <div class="inventory-health-pill inventory-health-pill--${kind}">
      <span>${escapeHtml(label)}</span>
      <strong>${Number(value || 0).toLocaleString()}</strong>
    </div>
  `).join('');
}

function renderFilters() {
  setSelectOptions('inventoryTypeFilter', 'All types', state.filters.asset_types || [], state.query.asset_type);
  setSelectOptions('inventoryStatusFilter', 'All status', state.filters.statuses || [], state.query.status);
  setSelectOptions('inventoryParlimenFilter', 'All Parlimen', state.filters.parlimens || [], state.query.parlimen);
  setSelectOptions('inventoryPoleFilter', 'All poles', state.filters.poles || [], state.query.pole);
  setSelectOptions('inventoryQualityFilter', 'All quality', state.filters.quality_flags || [], state.query.quality);
  setSelectOptions('inventoryGroupFilter', 'All groups', state.filters.groups || [], state.query.group);
  setSelectOptions('inventoryOtbrFilter', 'All OTBR', state.filters.otbrs || [], state.query.otbr);
}

function renderRows() {
  const tbody = document.getElementById('inventoryRows');
  if (!tbody) return;

  if (!state.rows.length) {
    tbody.innerHTML = `<tr><td colspan="8" class="inventory-empty">No inventory rows found.</td></tr>`;
    return;
  }

  tbody.innerHTML = state.rows.map((row) => `
    <tr data-row-id="${escapeAttr(row.row_id)}">
      <td>
        <strong>${escapeHtml(row.pole_id || 'Unassigned')}</strong>
        <small>${escapeHtml([row.parlimen, row.site, row.area, formatArmLabel(row.arm_count)].filter(Boolean).join(' / ') || row.source || '-')}</small>
        ${qualityChips(row.quality_flags)}
      </td>
      <td>
        <strong>${escapeHtml(row.lantern_id || '-')}</strong>
        <small>${escapeHtml(row.arm_slot ? `Arm ${row.arm_slot}` : '')}</small>
      </td>
      <td>
        <strong>${escapeHtml(row.node_id || '-')}</strong>
        <small>${escapeHtml(row.eui64 || '-')}</small>
      </td>
      <td>${badge(row.node_class || row.asset_type || '-')}</td>
      <td>
        <strong>${escapeHtml(row.otbr_id || '-')}</strong>
        <small>${escapeHtml(row.group_id || '-')}</small>
      </td>
      <td>${formatLocation(row)}</td>
      <td>
        ${statusBadge(row.health)}
        <small>${escapeHtml(row.asset_status || row.pole_status || '-')}</small>
      </td>
      <td>${formatDate(row.last_seen_at)}</td>
    </tr>
  `).join('');
}

function openDrawer(row) {
  state.selectedRow = row;
  const drawer = document.getElementById('inventoryDrawer');
  const title = document.getElementById('inventoryDrawerTitle');
  const body = document.getElementById('inventoryDrawerBody');
  if (!drawer || !title || !body) return;

  title.textContent = row.pole_id || row.lantern_id || row.node_id || row.eui64 || 'Unassigned Asset';
  body.innerHTML = `
    <div class="inventory-detail-grid">
      ${detailItem('Pole ID', row.pole_id)}
      ${detailItem('Parlimen', row.parlimen)}
      ${detailItem('Pole Arm', formatArmLabel(row.arm_count))}
      ${detailItem('Arm Slot', row.arm_slot ? `Arm ${row.arm_slot}` : '-')}
      ${detailItem('Lantern ID', row.lantern_id)}
      ${detailItem('Node ID', row.node_id)}
      ${detailItem('EUI-64', row.eui64)}
      ${detailItem('Node Class', row.node_class)}
      ${detailItem('OTBR', row.otbr_id)}
      ${detailItem('Group', row.group_id)}
      ${detailItem('Health', row.health)}
      ${detailItem('Asset Status', row.asset_status)}
      ${detailItem('Pole Status', row.pole_status)}
      ${detailItem('Pole QR', row.pole?.qr_code_id)}
      ${detailItem('Asset QR', row.asset?.qr_code_id)}
      ${detailItem('Location', row.missing_location ? 'Missing' : `${row.lat}, ${row.lon}`)}
      ${detailItem('Last Seen', formatDate(row.last_seen_at))}
    </div>
    ${renderAssetChain(row)}
    ${renderQualityFlags(row)}
    ${renderQrPayloads(row)}
    ${renderArmSlots(row)}
    <div class="inventory-detail-block">
      <h3>Physical Asset</h3>
      <pre>${escapeHtml(JSON.stringify(row.asset || row.pole || {}, null, 2))}</pre>
    </div>
    <div class="inventory-detail-block">
      <h3>Live Device Data</h3>
      <pre>${escapeHtml(JSON.stringify({ live: row.live, heartbeat: row.heartbeat }, null, 2))}</pre>
    </div>
  `;
  drawer.classList.add('is-open');
  drawer.setAttribute('aria-hidden', 'false');
  renderIcons();
}

function applyHashFilters() {
  const queryText = window.location.hash.split('?')[1] || '';
  if (!queryText) return;

  const params = new URLSearchParams(queryText);
  const map = {
    pole_id: 'pole',
    pole: 'pole',
    lantern_id: 'q',
    eui64: 'q',
    node_id: 'q',
    parlimen: 'parlimen',
    quality: 'quality',
  };

  Object.entries(map).forEach(([param, key]) => {
    const value = params.get(param);
    if (value) state.query[key] = value.trim();
  });
}

function openHashTarget() {
  const queryText = window.location.hash.split('?')[1] || '';
  if (!queryText || state.selectedRow) return;

  const params = new URLSearchParams(queryText);
  const poleId = params.get('pole_id') || params.get('pole');
  const lanternId = params.get('lantern_id');
  const eui64 = params.get('eui64');

  const target = state.rows.find((row) => (
    (poleId && String(row.pole_id || '').toUpperCase() === poleId.toUpperCase()) ||
    (lanternId && String(row.lantern_id || '').toUpperCase() === lanternId.toUpperCase()) ||
    (eui64 && String(row.eui64 || '').toUpperCase() === eui64.toUpperCase())
  ));

  if (target) openDrawer(target);
}

function renderAssetChain(row) {
  const chain = Array.isArray(row.asset_chain) ? row.asset_chain : [];
  if (!chain.length) return '';
  return `
    <div class="inventory-detail-block">
      <h3>Asset Chain</h3>
      <div class="inventory-chain">
        ${chain.map((item) => `<span>${escapeHtml(item)}</span>`).join('')}
      </div>
    </div>
  `;
}

function renderQualityFlags(row) {
  const flags = Array.isArray(row.quality_flags) ? row.quality_flags : [];
  if (!flags.length) return '';
  return `
    <div class="inventory-detail-block">
      <h3>Data Quality</h3>
      <div class="inventory-quality-list">
        ${flags.map((flag) => `<span class="inventory-quality-chip">${escapeHtml(formatLabel(flag))}</span>`).join('')}
      </div>
    </div>
  `;
}

function renderQrPayloads(row) {
  const payloads = row.qr_payloads || {};
  const entries = Object.entries(payloads);
  if (!entries.length) return '';
  return `
    <div class="inventory-detail-block">
      <h3>QR Ready Links</h3>
      <div class="inventory-qr-list">
        ${entries.map(([label, value]) => `
          <a href="${escapeAttr(value)}">
            <span>${escapeHtml(formatLabel(label))}</span>
            <code>${escapeHtml(value)}</code>
          </a>
        `).join('')}
      </div>
    </div>
  `;
}

function qualityChips(flags = []) {
  if (!Array.isArray(flags) || !flags.length) return '';
  return `
    <div class="inventory-quality-row">
      ${flags.slice(0, 2).map((flag) => `<span>${escapeHtml(formatLabel(flag))}</span>`).join('')}
      ${flags.length > 2 ? `<span>+${flags.length - 2}</span>` : ''}
    </div>
  `;
}

function renderArmSlots(row) {
  const slots = Array.isArray(row.arm_slots) ? row.arm_slots : [];
  if (!row.pole_id || !slots.length) return '';

  return `
    <div class="inventory-detail-block">
      <h3>Pole Arm Slots</h3>
      <div class="inventory-arm-slots">
        ${slots.map((slot) => `
          <div class="inventory-arm-slot">
            <div>
              <strong>Arm ${escapeHtml(slot.arm_slot)}</strong>
              <span>${slot.occupied ? escapeHtml(slot.lantern_id || '-') : 'Empty'}</span>
            </div>
            <div>
              <small>${escapeHtml(slot.node_id || 'No node bound')}</small>
              <small>${escapeHtml(slot.eui64 || '')}</small>
            </div>
            ${slot.occupied ? '' : `<button class="inventory-mini-btn" type="button" data-bind-arm="${escapeAttr(slot.arm_slot)}" data-bind-pole="${escapeAttr(row.pole_id)}">Bind Lantern</button>`}
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

function closeDrawer() {
  const drawer = document.getElementById('inventoryDrawer');
  drawer?.classList.remove('is-open');
  drawer?.setAttribute('aria-hidden', 'true');
}

function setSelectOptions(id, label, values, current) {
  const select = document.getElementById(id);
  if (!select) return;
  const previous = select.value || current || '';
  select.innerHTML = [
    `<option value="">${escapeHtml(label)}</option>`,
    ...values.map((value) => `<option value="${escapeAttr(value)}">${escapeHtml(formatLabel(value))}</option>`),
  ].join('');
  select.value = previous;
}

function formPayload(form, numericFields = []) {
  const payload = {};
  const data = new FormData(form);
  data.forEach((value, key) => {
    const text = String(value || '').trim();
    if (!text) return;
    payload[key] = numericFields.includes(key) ? Number(text) : text;
  });
  return payload;
}

function formatLocation(row) {
  if (row.missing_location) return `<span class="inventory-muted">Missing</span>`;
  return `<span>${escapeHtml(Number(row.lat).toFixed(5))}, ${escapeHtml(Number(row.lon).toFixed(5))}</span>`;
}

function formatDate(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return escapeHtml(String(value));
  return date.toLocaleString();
}

function detailItem(label, value) {
  return `
    <div class="inventory-detail-item">
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(value || '-')}</strong>
    </div>
  `;
}

function badge(value) {
  return `<span class="inventory-badge">${escapeHtml(formatLabel(value))}</span>`;
}

function statusBadge(value) {
  const kind = String(value || 'unknown').toLowerCase();
  return `<span class="inventory-status inventory-status--${escapeAttr(kind)}">${escapeHtml(formatLabel(value || 'unknown'))}</span>`;
}

function formatLabel(value) {
  return String(value || '').replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
}

function formatArmLabel(value) {
  const count = Number(value || 0);
  if (count === 1) return 'Single Arm';
  if (count === 2) return 'Double Arm';
  if (count === 3) return '3 Arm';
  if (count === 4) return '4 Arm';
  return '';
}

function showToast(message, kind = 'info') {
  const el = document.getElementById('inventoryToast');
  if (!el) return;
  el.textContent = message;
  el.className = `inventory-toast inventory-toast--${kind}`;
  el.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.hidden = true;
  }, 3200);
}

function renderIcons() {
  window.lucide?.createIcons?.({ width: 18, height: 18 });
}

function debounce(fn, wait) {
  let timer = null;
  return (...args) => {
    if (timer) clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), wait);
  };
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, '&#96;');
}
