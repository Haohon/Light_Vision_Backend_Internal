import { getApiBase } from '../config.js';
import { socket } from '../socket.js';

const API_BASE = getApiBase();

let otaPollTimer = null;
let otaSocketHandler = null;
let otaSocketReloadTimer = null;
let ftdNextCursor = null;
let ftdCursorStack = [];
let ftdSelectionMode = 'selected';
let ftdSelected = new Set();
let ftdFilterOptions = null;
let ftdParlimenOptions = [];
let expandedHistoryRows = new Set();
let otaHistoryPage = 1;
let otaHistoryTotal = 0;
const OTA_HISTORY_LIMIT = 20;

const CURRENT_ROLLOUT_STATUSES = ['running', 'paused', 'publishing', 'received', 'downloading', 'verifying', 'rebooting'];
const ACTIVE_ATTEMPT_STATUSES = ['publishing', 'received', 'downloading', 'verifying', 'rebooting'];
const SUCCESS_ATTEMPT_STATUSES = ['succeeded', 'completed'];
const FAILED_ATTEMPT_STATUSES = ['failed', 'rejected'];

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function statusClass(status) {
  const normalized = String(status || 'pending').toLowerCase();
  if (['succeeded', 'completed'].includes(normalized)) return 'ok';
  if (['failed', 'rejected', 'paused'].includes(normalized)) return 'bad';
  if (['downloading', 'verifying', 'rebooting', 'running', 'publishing', 'received'].includes(normalized)) return 'active';
  return 'idle';
}

function jobStatus(job = {}) {
  const directStatus = job.rollout_status || job.rollout?.status || job.status || '';
  const attempts = Array.isArray(job.attempts) ? job.attempts : [];
  const activeAttempt = attempts.find((attempt) =>
    CURRENT_ROLLOUT_STATUSES.includes(String(attempt.status || '').toLowerCase())
  );

  return activeAttempt?.status || directStatus || 'unknown';
}

function isCurrentRollout(job = {}) {
  return CURRENT_ROLLOUT_STATUSES.includes(String(jobStatus(job)).toLowerCase());
}

function selectCurrentRollout(jobs = []) {
  return jobs.find(isCurrentRollout) || jobs[0] || null;
}

function jobTargetLabel(job = {}) {
  return job.rollout?.target_class === 'node-ftd' ? 'Node-FTD' : 'Node-OTBR';
}

function jobVersion(job = {}) {
  const attempts = Array.isArray(job.attempts) ? job.attempts : [];
  return job.fw_id || attempts[0]?.version || '-';
}

function jobFirmwareUrl(job = {}) {
  const attempts = Array.isArray(job.attempts) ? job.attempts : [];
  return job.rollout?.url || attempts[0]?.url || '';
}

function jobCounts(job = {}) {
  const attempts = Array.isArray(job.attempts) ? job.attempts : [];
  if (attempts.length) {
    return {
      total: attempts.length,
      success: attempts.filter((attempt) => SUCCESS_ATTEMPT_STATUSES.includes(String(attempt.status || '').toLowerCase())).length,
      fail: attempts.filter((attempt) => FAILED_ATTEMPT_STATUSES.includes(String(attempt.status || '').toLowerCase())).length,
      pending: attempts.filter((attempt) => String(attempt.status || '').toLowerCase() === 'pending').length,
      active: attempts.filter((attempt) => ACTIVE_ATTEMPT_STATUSES.includes(String(attempt.status || '').toLowerCase())).length,
    };
  }

  const progress = job.progress || {};
  return {
    total: Number(job.rollout?.total || 0),
    success: progress.success?.length ?? Number(job.rollout?.success || 0),
    fail: progress.fail?.length ?? Number(job.rollout?.fail || 0),
    pending: progress.pending?.length ?? Number(job.rollout?.pending || 0),
    active: progress.active?.length ?? Number(job.rollout?.active || 0),
  };
}

function jobDetail(job = {}) {
  const attempts = Array.isArray(job.attempts) ? job.attempts : [];
  const failed = attempts.find((attempt) => ['failed', 'rejected'].includes(String(attempt.status || '').toLowerCase()));
  const latest = attempts.find((attempt) => attempt.detail);
  return failed?.detail || latest?.detail || '-';
}

function attemptProgress(attempt = {}) {
  const status = String(attempt.status || '').toLowerCase();
  if (['succeeded', 'completed', 'valid', 'rebooting'].includes(status)) return 100;
  return Math.max(0, Math.min(100, Number(attempt.progress || 0)));
}

function jobProgressPercent(job = {}) {
  const attempts = Array.isArray(job.attempts) ? job.attempts : [];
  if (!attempts.length) {
    const counts = jobCounts(job);
    return counts.total ? Math.round((counts.success / counts.total) * 100) : 0;
  }
  const total = attempts.reduce((sum, attempt) => sum + attemptProgress(attempt), 0);
  return Math.round(total / attempts.length);
}

function currentAttemptRows(job = {}) {
  const attempts = Array.isArray(job.attempts) ? job.attempts : [];
  const active = attempts.filter((attempt) =>
    ACTIVE_ATTEMPT_STATUSES.includes(String(attempt.status || '').toLowerCase())
  );
  return active.length ? active : attempts.slice(0, 5);
}

function renderCurrentAttemptRows(job = {}) {
  const attempts = currentAttemptRows(job);
  if (!attempts.length) {
    return `<div class="ota-empty compact">No attempts</div>`;
  }

  return `
    <div class="ota-current-attempts">
      <table class="ota-mini-table">
        <thead>
          <tr>
            <th>Target</th>
            <th>Status</th>
            <th>Progress</th>
            <th>Detail</th>
          </tr>
        </thead>
        <tbody>
          ${attempts.map((attempt) => {
            const progress = attemptProgress(attempt);
            return `
              <tr>
                <td>
                  <strong>${escapeHtml(attempt.target_value || attempt.otbr_id || '-')}</strong>
                  <small>${escapeHtml(attempt.otbr_id || attempt.parent_otbr_id || '')}</small>
                </td>
                <td><span class="ota-status ${statusClass(attempt.status)}">${escapeHtml(attempt.status || '-')}</span></td>
                <td>
                  <div class="ota-progress compact">
                    <span style="width:${progress}%"></span>
                  </div>
                  <small>${progress}%</small>
                </td>
                <td>${escapeHtml(attempt.detail || '-')}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderAttemptDetailRows(attempts = []) {
  if (!attempts.length) {
    return `<tr><td colspan="7" class="ota-empty">No attempts</td></tr>`;
  }

  return attempts.map((attempt) => {
    const progress = attemptProgress(attempt);
    return `
      <tr>
        <td>${escapeHtml(attempt.otbr_id)}</td>
        <td>
          <strong>${escapeHtml(attempt.target_value || attempt.otbr_id)}</strong>
          <small>${escapeHtml(attempt.target_class || 'node-otbr')}</small>
        </td>
        <td><span class="ota-status ${statusClass(attempt.status)}">${escapeHtml(attempt.status)}</span></td>
        <td>
          <div class="ota-progress">
            <span style="width:${progress}%"></span>
          </div>
          <small>${progress}%</small>
        </td>
        <td>${escapeHtml(attempt.detail || '-')}</td>
        <td>${attempt.last_status_at ? new Date(attempt.last_status_at).toLocaleString() : '-'}</td>
        <td>${attempt.published_at ? new Date(attempt.published_at).toLocaleString() : '-'}</td>
      </tr>
    `;
  }).join('');
}

function renderAttemptDetailTable(attempts = []) {
  return `
    <div class="ota-table-wrap ota-attempts-wrap">
      <table class="ota-table ota-attempts-table">
        <thead>
          <tr>
            <th>Parent</th>
            <th>Target</th>
            <th>Status</th>
            <th>Progress</th>
            <th>Detail</th>
            <th>Updated</th>
            <th>Published</th>
          </tr>
        </thead>
        <tbody>${renderAttemptDetailRows(attempts)}</tbody>
      </table>
    </div>
  `;
}

function renderCurrentRollout(job) {
  if (!job) {
    return `<div class="ota-empty">No active rollout</div>`;
  }

  const counts = jobCounts(job);
  const status = jobStatus(job);
  const progress = jobProgressPercent(job);

  return `
    <div class="ota-current">
      <div class="ota-current-head">
        <div>
          <h3>#${escapeHtml(job.id)} ${escapeHtml(jobTargetLabel(job))}</h3>
          <span>${escapeHtml(jobVersion(job))}</span>
        </div>
        <span class="ota-status ${statusClass(status)}">${escapeHtml(status)}</span>
      </div>
      <div class="ota-stats">
        <span><strong>${counts.success}</strong>Success</span>
        <span><strong>${counts.fail}</strong>Failed</span>
        <span><strong>${counts.active}</strong>Active</span>
        <span><strong>${counts.pending}</strong>Pending</span>
      </div>
      <div class="ota-current-meta">
        <span>${job.createdAt ? new Date(job.createdAt).toLocaleString() : '-'}</span>
        <span>${counts.total} targets</span>
      </div>
      <div class="ota-overall-progress">
        <div class="ota-progress wide">
          <span style="width:${progress}%"></span>
        </div>
        <strong>${progress}%</strong>
      </div>
      ${renderCurrentAttemptRows(job)}
      <div class="ota-detail-line">${escapeHtml(jobDetail(job))}</div>
    </div>
  `;
}

function renderHistoryRow(job) {
  const id = String(job.id);
  const expanded = expandedHistoryRows.has(id);
  const status = jobStatus(job);
  const counts = jobCounts(job);
  const url = jobFirmwareUrl(job);
  const progressPercent = jobProgressPercent(job);
  const progressText = `${progressPercent}% · ${counts.success}/${counts.total || 0}`;

  return `
    <tr class="ota-history-row" data-job-id="${escapeHtml(id)}">
      <td>
        <button type="button" class="ota-row-toggle" data-job-id="${escapeHtml(id)}">${expanded ? '-' : '+'}</button>
        #${escapeHtml(id)}
      </td>
      <td>${escapeHtml(jobTargetLabel(job))}</td>
      <td>${escapeHtml(jobVersion(job))}</td>
      <td><span class="ota-status ${statusClass(status)}">${escapeHtml(status)}</span></td>
      <td>
        <div class="ota-progress compact">
          <span style="width:${progressPercent}%"></span>
        </div>
        <small>${escapeHtml(progressText)}</small>
      </td>
      <td>${job.createdAt ? new Date(job.createdAt).toLocaleString() : '-'}</td>
      <td><span class="ota-url-cell" title="${escapeHtml(url)}">${escapeHtml(url || '-')}</span></td>
      <td>${escapeHtml(jobDetail(job))}</td>
    </tr>
    ${expanded ? `
      <tr class="ota-history-detail">
        <td colspan="8">${renderAttemptDetailTable(job.attempts || [])}</td>
      </tr>
    ` : ''}
  `;
}

function renderHistoryTable(jobs = []) {
  if (!jobs.length) {
    return `<div class="ota-empty">No OTA history</div>`;
  }

  return `
    <div class="ota-table-wrap">
      <table class="ota-table ota-history-table">
        <thead>
          <tr>
            <th>ID</th>
            <th>Target</th>
            <th>Version</th>
            <th>Status</th>
            <th>Progress</th>
            <th>Started</th>
            <th>URL</th>
            <th>Detail</th>
          </tr>
        </thead>
        <tbody>${jobs.map(renderHistoryRow).join('')}</tbody>
      </table>
    </div>
  `;
}

function currentHistoryFilters() {
  return {
    range: document.getElementById('ota-history-range')?.value || '30d',
    from: document.getElementById('ota-history-from')?.value || '',
    to: document.getElementById('ota-history-to')?.value || '',
    status: document.getElementById('ota-history-status')?.value || '',
    target_class: document.getElementById('ota-history-target')?.value || '',
  };
}

function historyQueryString() {
  const params = new URLSearchParams({
    limit: String(OTA_HISTORY_LIMIT),
    page: String(otaHistoryPage),
  });

  Object.entries(currentHistoryFilters()).forEach(([key, value]) => {
    if (value) params.set(key, value);
  });

  return params.toString();
}

function parseJobsResponse(response) {
  if (Array.isArray(response)) {
    return {
      rows: response,
      total: response.length,
      page: 1,
      limit: response.length || OTA_HISTORY_LIMIT,
    };
  }

  return {
    rows: Array.isArray(response?.rows) ? response.rows : [],
    total: Number(response?.total || 0),
    page: Number(response?.page || otaHistoryPage),
    limit: Number(response?.limit || OTA_HISTORY_LIMIT),
  };
}

function syncHistoryControls(meta = {}) {
  const range = document.getElementById('ota-history-range')?.value || '30d';
  const custom = document.getElementById('ota-history-custom');
  const prev = document.getElementById('ota-history-prev');
  const next = document.getElementById('ota-history-next');
  const count = document.getElementById('ota-history-count');
  const total = Number(meta.total ?? otaHistoryTotal);
  const page = Number(meta.page || otaHistoryPage);
  const limit = Number(meta.limit || OTA_HISTORY_LIMIT);

  otaHistoryTotal = total;
  otaHistoryPage = page;
  if (custom) custom.classList.toggle('hidden', range !== 'custom');
  if (prev) prev.disabled = page <= 1;
  if (next) next.disabled = page * limit >= total;
  if (count) {
    const start = total === 0 ? 0 : ((page - 1) * limit) + 1;
    const end = Math.min(page * limit, total);
    count.textContent = `${start}-${end} / ${total}`;
  }
}

async function fetchJson(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    cache: 'no-store',
    ...options,
    headers: {
      ...(options.headers || {}),
    },
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    throw new Error(data?.error || `Request failed with HTTP ${res.status}`);
  }

  return data;
}

async function loadOtbrs() {
  const list = await fetchJson('/api/otbr');
  const otbrs = Array.isArray(list) ? list : [];
  const supportedOtbrs = otbrs.filter((otbr) => {
    const type = String(otbr.otbr_type || 'NODE_OTBR').trim().toUpperCase().replace(/-/g, '_');
    return type === 'NODE_OTBR' || type === 'R5_OTBR';
  });
  const body = document.getElementById('ota-otbr-list');

  if (!body) return;

  if (!supportedOtbrs.length) {
    body.innerHTML = `<div class="ota-empty">No supported OTBR records found.</div>`;
    return;
  }

  body.innerHTML = supportedOtbrs.map((otbr) => `
    <label class="ota-target">
      <input type="checkbox" name="otbr_id" value="${escapeHtml(otbr.otbr_id)}">
      <span>
        <strong>${escapeHtml(otbr.otbr_id)}</strong>
        <small>${escapeHtml(otbr.eui64 || otbr.ip || 'Node-OTBR')}</small>
      </span>
      <em class="${otbr.online ? 'online' : 'offline'}">${otbr.online ? 'Online' : 'Offline'}</em>
    </label>
  `).join('');
}

async function loadFtds() {
  const filters = currentFtdFilters();
  const params = new URLSearchParams({ limit: '50' });
  Object.entries(filters).forEach(([key, value]) => {
    if (value) params.set(key, value);
  });
  const cursor = ftdCursorStack[ftdCursorStack.length - 1];
  if (cursor) params.set('cursor', cursor);

  const result = await fetchJson(`/api/devices/ftd-search?${params.toString()}`);
  const devices = Array.isArray(result.rows) ? result.rows : [];
  const body = document.getElementById('ota-ftd-list');
  const count = document.getElementById('ota-ftd-count');
  const prev = document.getElementById('ota-ftd-prev');
  const next = document.getElementById('ota-ftd-next');

  if (!body) return;

  ftdNextCursor = result.next_cursor || null;
  if (count) {
    count.textContent = `${ftdSelected.size} selected / ${Number(result.total || 0)} matching`;
  }
  if (prev) prev.disabled = ftdCursorStack.length === 0;
  if (next) next.disabled = !ftdNextCursor;

  if (!devices.length) {
    body.innerHTML = `<div class="ota-empty">No registered FTD records found.</div>`;
    return;
  }

  body.innerHTML = devices.map((device) => {
    const eui64 = String(device.eui64 || '').toUpperCase();
    const parent = device.otbr_id || 'No parent OTBR';
    const checked = ftdSelected.has(eui64) ? 'checked' : '';
    return `
      <label class="ota-target">
        <input type="checkbox" name="ftd_eui64" value="${escapeHtml(eui64)}" ${checked} ${device.otbr_id ? '' : 'disabled'}>
        <span>
          <strong>${escapeHtml(eui64)}</strong>
          <small>node_id=${escapeHtml(device.node_id || '-')} group=${escapeHtml(device.group_id || '-')} parlimen=${escapeHtml(device.parlimen || '-')}</small>
        </span>
        <em class="${device.otbr_id ? 'online' : 'offline'}">${escapeHtml(parent)}</em>
      </label>
    `;
  }).join('');

  body.querySelectorAll('input[name="ftd_eui64"]').forEach((input) => {
    input.addEventListener('change', () => {
      const value = String(input.value || '').toUpperCase();
      if (input.checked) ftdSelected.add(value);
      else ftdSelected.delete(value);
      ftdSelectionMode = 'selected';
      syncFtdSelectionMode();
      if (count) count.textContent = `${ftdSelected.size} selected / ${Number(result.total || 0)} matching`;
    });
  });
}

async function loadJobs() {
  const [jobs, currentJobs] = await Promise.all([
    fetchJson(`/api/ota/jobs?${historyQueryString()}`),
    fetchJson('/api/ota/jobs?range=all&limit=10&page=1'),
  ]);
  const currentEl = document.getElementById('ota-current-rollout');
  const historyEl = document.getElementById('ota-history');
  const parsed = parseJobsResponse(jobs);
  const currentParsed = parseJobsResponse(currentJobs);
  const list = parsed.rows;
  const active = selectCurrentRollout(currentParsed.rows);

  if (currentEl) currentEl.innerHTML = renderCurrentRollout(active);
  if (historyEl) historyEl.innerHTML = renderHistoryTable(list);
  syncHistoryControls(parsed);
  bindHistoryRows();
}

function bindOtaSocket() {
  if (!socket || socket.connected === undefined) return;
  if (otaSocketHandler) socket.off('ota_rollout_update', otaSocketHandler);
  if (otaSocketReloadTimer) clearTimeout(otaSocketReloadTimer);

  otaSocketHandler = () => {
    if (window.location.hash !== '#/ota-update') return;
    if (otaSocketReloadTimer) clearTimeout(otaSocketReloadTimer);
    otaSocketReloadTimer = setTimeout(() => {
      loadJobs().catch(() => {});
    }, 150);
  };

  socket.on('ota_rollout_update', otaSocketHandler);
}

function bindHistoryRows() {
  document.querySelectorAll('.ota-row-toggle').forEach((button) => {
    button.addEventListener('click', () => {
      const id = String(button.dataset.jobId || '');
      if (!id) return;
      if (expandedHistoryRows.has(id)) expandedHistoryRows.delete(id);
      else expandedHistoryRows.add(id);
      loadJobs().catch(() => {});
    });
  });
}

function bindHistoryFilters() {
  document.getElementById('ota-history-range')?.addEventListener('change', () => {
    otaHistoryPage = 1;
    syncHistoryControls();
    if (document.getElementById('ota-history-range')?.value !== 'custom') {
      loadJobs().catch(() => {});
    }
  });

  document.getElementById('ota-history-apply')?.addEventListener('click', () => {
    otaHistoryPage = 1;
    loadJobs().catch(() => {});
  });

  document.getElementById('ota-history-status')?.addEventListener('change', () => {
    otaHistoryPage = 1;
    loadJobs().catch(() => {});
  });

  document.getElementById('ota-history-target')?.addEventListener('change', () => {
    otaHistoryPage = 1;
    loadJobs().catch(() => {});
  });

  document.getElementById('ota-history-prev')?.addEventListener('click', () => {
    if (otaHistoryPage <= 1) return;
    otaHistoryPage -= 1;
    loadJobs().catch(() => {});
  });

  document.getElementById('ota-history-next')?.addEventListener('click', () => {
    if (otaHistoryPage * OTA_HISTORY_LIMIT >= otaHistoryTotal) return;
    otaHistoryPage += 1;
    loadJobs().catch(() => {});
  });
}

function optionHtml(value, label, selected = '') {
  return `<option value="${escapeHtml(value || '')}" ${value === selected ? 'selected' : ''}>${escapeHtml(label)}</option>`;
}

function getParlimenNameFromFeature(feature) {
  return String(
    feature?.properties?.Parliament ||
    feature?.properties?.PARLIMEN ||
    feature?.properties?.parlimen ||
    feature?.properties?.name ||
    ''
  ).trim();
}

async function loadFtdParlimenOptions() {
  const res = await fetch('/assets/data/geojson/kuala-lumpur-parlimen.geojson', { cache: 'no-store' });
  if (!res.ok) throw new Error(`Failed to load Kuala Lumpur Parlimen GeoJSON: HTTP ${res.status}`);

  const data = await res.json();
  const names = Array.isArray(data?.features)
    ? data.features.map(getParlimenNameFromFeature).filter(Boolean)
    : [];

  ftdParlimenOptions = [...new Set(names)]
    .sort((a, b) => a.localeCompare(b));
}

function renderFtdFilterOptions() {
  if (!ftdFilterOptions) return;

  const parlimen = document.getElementById('ota-ftd-parlimen');
  const otbr = document.getElementById('ota-ftd-otbr');
  const group = document.getElementById('ota-ftd-group');
  const status = document.getElementById('ota-ftd-status');
  const selectedParlimen = parlimen?.value || '';
  const selectedOtbr = otbr?.value || '';
  const selectedGroup = group?.value || '';
  const selectedStatus = status?.value || '';

  if (parlimen) {
    parlimen.innerHTML = optionHtml('', 'Choose Parlimen', selectedParlimen) + ftdParlimenOptions
      .map((name) => optionHtml(name, name, selectedParlimen))
      .join('');
  }

  if (otbr) {
    const unknownParlimen = ftdFilterOptions.special_values?.unknown_parlimen;
    const otbrs = (ftdFilterOptions.otbrs || [])
      .filter((item) => {
        if (!selectedParlimen) return true;
        if (selectedParlimen === unknownParlimen) return !String(item.parlimen || '').trim();
        return String(item.parlimen || '').trim().toUpperCase() === selectedParlimen.toUpperCase();
      });
    const validOtbr = !selectedOtbr || otbrs.some((item) => item.otbr_id === selectedOtbr);
    otbr.innerHTML = optionHtml('', 'Choose Node-OTBR', validOtbr ? selectedOtbr : '') + otbrs
      .map((item) => optionHtml(item.otbr_id, `${item.otbr_id} (${item.count})`, selectedOtbr))
      .join('');
    if (!validOtbr) otbr.value = '';
  }

  if (group) {
    const groups = ftdFilterOptions.groups || [];
    const validGroup = !selectedGroup || groups.some((item) => item.key === selectedGroup);
    group.innerHTML = optionHtml('', 'Choose Group', validGroup ? selectedGroup : '') + groups
      .map((item) => optionHtml(item.key, `${item.value} (${item.count})`, selectedGroup))
      .join('');
    if (!validGroup) group.value = '';
  }

  if (status) {
    status.innerHTML = optionHtml('', 'All Status') + (ftdFilterOptions.statuses || [])
      .map((item) => optionHtml(item.value, `${item.value} (${item.count})`, selectedStatus))
      .join('');
  }

  syncFtdCascadePath();
}

async function loadFtdFilterOptions() {
  const filters = currentFtdFilters();
  const params = new URLSearchParams();
  if (filters.parlimen) params.set('parlimen', filters.parlimen);
  if (filters.otbr_id) params.set('otbr_id', filters.otbr_id);
  ftdFilterOptions = await fetchJson(`/api/devices/ftd-filter-options?${params.toString()}`);
  renderFtdFilterOptions();
}

function currentFtdFilters() {
  return {
    parlimen: document.getElementById('ota-ftd-parlimen')?.value || '',
    otbr_id: document.getElementById('ota-ftd-otbr')?.value || '',
    group_id: document.getElementById('ota-ftd-group')?.value || '',
    status: document.getElementById('ota-ftd-status')?.value || '',
    q: document.getElementById('ota-ftd-q')?.value.trim() || '',
  };
}

function resetFtdPage() {
  ftdNextCursor = null;
  ftdCursorStack = [];
}

function compactFilter(filters) {
  return Object.fromEntries(Object.entries(filters).filter(([, value]) => value));
}

function syncFtdSelectionMode() {
  const mode = document.getElementById('ota-ftd-selection-mode');
  const selectVisible = document.getElementById('ota-ftd-select-visible');
  if (mode) {
    mode.textContent = ftdSelectionMode === 'filter'
      ? 'Matching filter'
      : 'Selected nodes';
  }
  if (selectVisible) {
    selectVisible.disabled = ftdSelectionMode === 'filter';
  }
}

function syncFtdCascadePath() {
  const el = document.getElementById('ota-ftd-cascade-path');
  if (!el) return;

  const filters = currentFtdFilters();
  const parts = [
    filters.parlimen || 'Choose Parlimen',
    filters.otbr_id || 'Choose Node-OTBR',
    filters.group_id || 'Choose Group',
  ];

  el.textContent = parts.join(' / ');
}

async function refreshFtdCascade({ clearSelection = false } = {}) {
  resetFtdPage();
  ftdSelectionMode = 'selected';
  if (clearSelection) ftdSelected.clear();
  syncFtdSelectionMode();
  syncFtdCascadePath();
  await loadFtdFilterOptions();
  await loadFtds();
}

function selectedOtbrIds() {
  return [...document.querySelectorAll('input[name="otbr_id"]:checked')]
    .map((input) => input.value)
    .filter(Boolean);
}

function selectedFtdEui64s() {
  return [...ftdSelected];
}

function currentTargetClass() {
  return document.querySelector('input[name="ota-target-class"]:checked')?.value || 'node-otbr';
}

async function submitOta(e) {
  e.preventDefault();

  const msg = document.getElementById('ota-message');
  const button = document.getElementById('ota-submit');
  const targetClass = currentTargetClass();
  const payload = {
    target_class: targetClass,
    version: document.getElementById('ota-version')?.value.trim(),
    url: document.getElementById('ota-url')?.value.trim(),
    sha256: document.getElementById('ota-sha256')?.value.trim(),
    force: Boolean(document.getElementById('ota-force')?.checked),
  };

  if (targetClass === 'node-ftd') {
    payload.selection_mode = ftdSelectionMode;
    if (ftdSelectionMode === 'filter') {
      payload.target_filter = compactFilter(currentFtdFilters());
    } else {
      payload.targets = selectedFtdEui64s();
    }
    payload.size = Number(document.getElementById('ota-size')?.value);
    payload.hw = document.getElementById('ota-hw')?.value.trim();
    payload.image_id = document.getElementById('ota-image-id')?.value.trim();
    payload.chunk_size = Number(document.getElementById('ota-chunk-size')?.value || 512);
  } else {
    payload.otbr_ids = selectedOtbrIds();
  }

  if (msg) {
    msg.className = 'ota-message';
    msg.textContent = '';
  }

  try {
    if (button) button.disabled = true;
    await fetchJson('/api/ota/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (msg) {
      msg.className = 'ota-message ok';
      msg.textContent = 'OTA rollout started.';
    }
    await loadJobs();
  } catch (err) {
    if (msg) {
      msg.className = 'ota-message bad';
      msg.textContent = err.message;
    }
  } finally {
    if (button) button.disabled = false;
  }
}

function bindSelectButtons() {
  document.getElementById('ota-select-all')?.addEventListener('click', () => {
    const selector = currentTargetClass() === 'node-ftd' ? 'input[name="ftd_eui64"]:not(:disabled)' : 'input[name="otbr_id"]';
    document.querySelectorAll(selector).forEach((input) => {
      input.checked = true;
      if (input.name === 'ftd_eui64') ftdSelected.add(String(input.value || '').toUpperCase());
    });
    ftdSelectionMode = 'selected';
    syncFtdSelectionMode();
  });

  document.getElementById('ota-clear-all')?.addEventListener('click', () => {
    document.querySelectorAll('input[name="otbr_id"], input[name="ftd_eui64"]').forEach((input) => {
      input.checked = false;
    });
    ftdSelected.clear();
    ftdSelectionMode = 'selected';
    syncFtdSelectionMode();
    loadFtds().catch(() => {});
  });
}

function bindFtdFilters() {
  ['ota-ftd-parlimen', 'ota-ftd-otbr', 'ota-ftd-group', 'ota-ftd-status'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', () => {
      if (id === 'ota-ftd-parlimen') {
        const otbr = document.getElementById('ota-ftd-otbr');
        const group = document.getElementById('ota-ftd-group');
        if (otbr) otbr.value = '';
        if (group) group.value = '';
        refreshFtdCascade({ clearSelection: true }).catch(() => {});
        return;
      }

      if (id === 'ota-ftd-otbr') {
        const group = document.getElementById('ota-ftd-group');
        if (group) group.value = '';
        refreshFtdCascade({ clearSelection: true }).catch(() => {});
        return;
      }

      refreshFtdCascade({ clearSelection: true }).catch(() => {});
    });
  });

  document.getElementById('ota-ftd-q')?.addEventListener('input', () => {
    clearTimeout(document.getElementById('ota-ftd-q')._otaTimer);
    document.getElementById('ota-ftd-q')._otaTimer = setTimeout(() => {
      resetFtdPage();
      ftdSelectionMode = 'selected';
      syncFtdSelectionMode();
      syncFtdCascadePath();
      loadFtds().catch(() => {});
    }, 250);
  });

  document.getElementById('ota-ftd-prev')?.addEventListener('click', () => {
    ftdCursorStack.pop();
    loadFtds().catch(() => {});
  });

  document.getElementById('ota-ftd-next')?.addEventListener('click', () => {
    if (ftdNextCursor) {
      ftdCursorStack.push(ftdNextCursor);
      loadFtds().catch(() => {});
    }
  });

  document.getElementById('ota-ftd-select-visible')?.addEventListener('click', () => {
    document.querySelectorAll('input[name="ftd_eui64"]:not(:disabled)').forEach((input) => {
      input.checked = true;
      ftdSelected.add(String(input.value || '').toUpperCase());
    });
    ftdSelectionMode = 'selected';
    syncFtdSelectionMode();
    loadFtds().catch(() => {});
  });

  document.getElementById('ota-ftd-select-filter')?.addEventListener('click', () => {
    ftdSelectionMode = 'filter';
    syncFtdSelectionMode();
  });
}

function bindTargetMode() {
  const sync = () => {
    const mode = currentTargetClass();
    document.getElementById('ota-otbr-panel')?.classList.toggle('hidden', mode !== 'node-otbr');
    document.getElementById('ota-ftd-panel')?.classList.toggle('hidden', mode !== 'node-ftd');
    document.getElementById('ota-ftd-fields')?.classList.toggle('hidden', mode !== 'node-ftd');
  };

  document.querySelectorAll('input[name="ota-target-class"]').forEach((input) => {
    input.addEventListener('change', sync);
  });
  sync();
}

function injectStyles() {
  if (document.getElementById('ota-update-styles')) return;

  const style = document.createElement('style');
  style.id = 'ota-update-styles';
  style.textContent = `
    .ota-page{padding:24px;display:flex;flex-direction:column;gap:16px;color:#111827;background:#f8fafc;min-height:calc(100vh - 80px)}
    .ota-page-header{display:flex;align-items:center;justify-content:space-between;gap:12px}
    .ota-page h1,.ota-page h2,.ota-page h3{margin:0;letter-spacing:0}
    .ota-page h1{font-size:1.35rem;font-weight:800}
    .ota-page h2{font-size:.98rem;font-weight:800}
    .ota-page h3{font-size:.84rem;font-weight:800}
    .ota-layout{display:grid;grid-template-columns:minmax(340px,430px) minmax(0,1fr);gap:16px;align-items:start}
    .ota-monitor{display:flex;flex-direction:column;gap:16px;min-width:0}
    .ota-panel{background:#fff;border:1px solid #e5e7eb;border-radius:8px;box-shadow:0 1px 2px rgba(15,23,42,.04)}
    .ota-panel-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 16px;border-bottom:1px solid #eef2f7}
    .ota-panel-body{padding:14px 16px}
    .ota-form{display:flex;flex-direction:column;gap:14px}
    .ota-section{display:flex;flex-direction:column;gap:10px}
    .ota-section+.ota-section{border-top:1px solid #eef2f7;padding-top:14px}
    .ota-section-title{font-size:.76rem;font-weight:800;color:#475569;text-transform:uppercase}
    .ota-field{display:flex;flex-direction:column;gap:5px}
    .ota-field label{font-size:.74rem;font-weight:750;color:#374151}
    .ota-field input,.ota-field select{height:38px;border:1px solid #d1d5db;border-radius:6px;padding:0 10px;font:inherit;background:#fff;color:#111827}
    .ota-field-row{display:grid;grid-template-columns:1fr 1fr;gap:10px}
    .ota-mode{display:grid;grid-template-columns:1fr 1fr;gap:8px}
    .ota-mode label{display:flex;align-items:center;gap:8px;border:1px solid #d1d5db;border-radius:6px;padding:9px 10px;font-weight:750;cursor:pointer;background:#fff}
    .ota-mode input{width:15px;height:15px}
    .ota-targets{display:flex;flex-direction:column;gap:8px;max-height:270px;overflow:auto;border:1px solid #e5e7eb;border-radius:8px;padding:8px;background:#fbfdff}
    .ota-targets>div{display:flex;flex-direction:column;gap:7px}
    .ota-target{display:grid;grid-template-columns:auto minmax(0,1fr) auto;align-items:center;gap:9px;background:#fff;border:1px solid #e5e7eb;border-radius:6px;padding:8px 9px}
    .ota-target strong{font-size:.86rem}
    .ota-target small{display:block;color:#64748b;margin-top:2px;font-size:.76rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .ota-target em{font-style:normal;font-size:.72rem;font-weight:750}
    .ota-target em.online{color:#047857}.ota-target em.offline{color:#b91c1c}
    .ota-filter-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
    .ota-filter-grid select,.ota-filter-grid input{height:36px;border:1px solid #d1d5db;border-radius:6px;padding:0 9px;font:inherit;min-width:0;background:#fff}
    .ota-history-filters{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px}
    .ota-history-filters select,.ota-history-filters input{height:32px;border:1px solid #d1d5db;border-radius:6px;padding:0 8px;font:inherit;font-size:.82rem;background:#fff;color:#111827}
    .ota-history-custom{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
    .ota-history-pager{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:12px;flex-wrap:wrap}
    .ota-toolbar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
    .ota-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
    .ota-meta{color:#64748b;font-size:.8rem}
    .ota-cascade-path{color:#475569;font-size:.78rem;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .ota-btn{border:1px solid #d1d5db;border-radius:6px;background:#fff;color:#111827;height:36px;padding:0 11px;font-weight:750;cursor:pointer}
    .ota-btn.small{height:30px;padding:0 9px;font-size:.78rem}
    .ota-btn.primary{background:#2563eb;border-color:#2563eb;color:#fff}
    .ota-btn:disabled{opacity:.55;cursor:not-allowed}
    .ota-force{display:flex;align-items:center;gap:8px;color:#374151;font-weight:750;font-size:.86rem}
    .ota-message{min-height:18px;font-size:.84rem;color:#64748b}.ota-message.ok{color:#047857}.ota-message.bad{color:#b91c1c}
    .ota-current{display:flex;flex-direction:column;gap:12px}
    .ota-current-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
    .ota-current-head span,.ota-current-meta{color:#64748b;font-size:.82rem}
    .ota-current-meta{display:flex;gap:12px;flex-wrap:wrap}
    .ota-stats{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
    .ota-stats span{border:1px solid #e5e7eb;border-radius:6px;padding:9px;color:#64748b;font-size:.74rem}
    .ota-stats strong{display:block;color:#111827;font-size:1rem}
    .ota-overall-progress{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:10px}
    .ota-overall-progress strong{font-size:.86rem;color:#111827}
    .ota-current-attempts{border:1px solid #e5e7eb;border-radius:8px;overflow:auto}
    .ota-mini-table{width:100%;border-collapse:collapse;font-size:.8rem}
    .ota-mini-table th,.ota-mini-table td{padding:8px;border-bottom:1px solid #eef2f7;text-align:left;vertical-align:middle}
    .ota-mini-table th{font-size:.68rem;color:#64748b;text-transform:uppercase;background:#f8fafc}
    .ota-mini-table tr:last-child td{border-bottom:0}
    .ota-mini-table small{display:block;color:#64748b;margin-top:2px}
    .ota-detail-line{font-size:.84rem;color:#374151;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .ota-status{display:inline-flex;align-items:center;border-radius:999px;padding:3px 8px;font-size:.68rem;font-weight:800;text-transform:uppercase;white-space:nowrap}
    .ota-status.ok{background:#dcfce7;color:#166534}.ota-status.bad{background:#fee2e2;color:#991b1b}.ota-status.active{background:#dbeafe;color:#1d4ed8}.ota-status.idle{background:#f1f5f9;color:#475569}
    .ota-table-wrap{overflow:auto}
    .ota-table{width:100%;border-collapse:collapse;font-size:.84rem}
    .ota-table th,.ota-table td{padding:10px;border-bottom:1px solid #eef2f7;text-align:left;vertical-align:middle}
    .ota-table th{font-size:.7rem;color:#64748b;text-transform:uppercase;font-weight:800;background:#f8fafc}
    .ota-table td small{display:block;color:#64748b;margin-top:2px}
    .ota-history-row:hover td{background:#fbfdff}
    .ota-history-detail td{background:#fbfdff}
    .ota-row-toggle{width:24px;height:24px;border:1px solid #d1d5db;background:#fff;border-radius:5px;margin-right:6px;cursor:pointer;font-weight:800}
    .ota-url-cell{display:block;max-width:260px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#475569}
    .ota-progress{height:7px;width:110px;background:#e5e7eb;border-radius:999px;overflow:hidden}
    .ota-progress.compact{width:90px;margin-bottom:3px}
    .ota-progress.wide{width:100%;height:8px}
    .ota-progress span{display:block;height:100%;background:#2563eb;border-radius:999px}
    .ota-attempts-wrap{border:1px solid #e5e7eb;border-radius:8px;background:#fff}
    .ota-empty{padding:16px;color:#64748b;text-align:center}
    .ota-empty.compact{padding:10px}
    .hidden{display:none!important}
    @media (max-width: 1040px){.ota-layout{grid-template-columns:1fr}}
    @media (max-width: 640px){.ota-page{padding:16px}.ota-mode,.ota-field-row,.ota-filter-grid,.ota-stats{grid-template-columns:1fr}.ota-page-header{align-items:flex-start;flex-direction:column}}
  `;
  document.head.appendChild(style);
}

export function viewOtaUpdate() {
  return `
    <div class="ota-page">
      <div class="ota-page-header">
        <h1 id="ota-page-title">OTA Update</h1>
        <button type="button" class="ota-btn small" id="ota-refresh">Refresh</button>
      </div>

      <div class="ota-layout">
        <section class="ota-panel">
          <div class="ota-panel-head">
            <h2>Start OTA Rollout</h2>
          </div>

          <div class="ota-panel-body">
            <form id="ota-form" class="ota-form">
              <div class="ota-section">
                <div class="ota-section-title">Target</div>
                <div class="ota-mode">
                  <label>
                    <input type="radio" name="ota-target-class" value="node-otbr" checked>
                    Node-OTBR
                  </label>
                  <label>
                    <input type="radio" name="ota-target-class" value="node-ftd">
                    Node-FTD
                  </label>
                </div>
              </div>

              <div class="ota-section">
                <div class="ota-section-title">Firmware</div>
                <div class="ota-field">
                  <label for="ota-version">Version</label>
                  <input id="ota-version" required placeholder="1.2.3">
                </div>

                <div class="ota-field">
                  <label for="ota-url">URL</label>
                  <input id="ota-url" required placeholder="https://github.com/owner/repo/releases/download/tag/firmware.bin">
                </div>

                <div class="ota-field">
                  <label for="ota-sha256">SHA-256</label>
                  <input id="ota-sha256" required minlength="64" maxlength="64">
                </div>

                <label class="ota-force">
                  <input type="checkbox" id="ota-force">
                  Force
                </label>
              </div>

              <div id="ota-ftd-fields" class="ota-section hidden">
                <div class="ota-section-title">Node-FTD Image</div>
                <div class="ota-field-row">
                  <div class="ota-field">
                    <label for="ota-size">Image Size</label>
                    <input id="ota-size" type="number" min="1" placeholder="1439000">
                  </div>

                  <div class="ota-field">
                    <label for="ota-chunk-size">Chunk Size</label>
                    <input id="ota-chunk-size" type="number" min="1" max="4096" value="512">
                  </div>
                </div>

                <div class="ota-field-row">
                  <div class="ota-field">
                    <label for="ota-hw">Hardware</label>
                    <input id="ota-hw" value="esp32-c6">
                  </div>

                  <div class="ota-field">
                    <label for="ota-image-id">Image ID</label>
                    <input id="ota-image-id" placeholder="node-ftd-1.0.4">
                  </div>
                </div>
              </div>

              <div class="ota-section">
                <div class="ota-section-title">Selection</div>
                <div class="ota-toolbar">
                  <div class="ota-actions">
                    <button type="button" class="ota-btn" id="ota-select-all">Select Page</button>
                    <button type="button" class="ota-btn" id="ota-clear-all">Clear</button>
                  </div>
                </div>

                <div id="ota-otbr-panel" class="ota-targets">
                  <div id="ota-otbr-list">
                    <div class="ota-empty">Loading Node-OTBR list...</div>
                  </div>
                </div>

                <div id="ota-ftd-panel" class="ota-targets hidden">
                  <div class="ota-filter-grid">
                    <select id="ota-ftd-parlimen" aria-label="Parlimen filter">
                      <option value="">Parlimen</option>
                    </select>
                    <select id="ota-ftd-otbr" aria-label="Node-OTBR filter">
                      <option value="">Node-OTBR</option>
                    </select>
                    <select id="ota-ftd-group" aria-label="Group filter">
                      <option value="">Group</option>
                    </select>
                    <select id="ota-ftd-status" aria-label="Status filter">
                      <option value="">Status</option>
                    </select>
                    <input id="ota-ftd-q" placeholder="Search">
                  </div>
                  <div class="ota-toolbar">
                    <span class="ota-cascade-path" id="ota-ftd-cascade-path">Parlimen / Node-OTBR / Group</span>
                    <span class="ota-meta" id="ota-ftd-selection-mode">Selected nodes</span>
                  </div>
                  <div class="ota-toolbar">
                    <span class="ota-meta" id="ota-ftd-count">0 selected / 0 matching</span>
                    <div class="ota-actions">
                      <button type="button" class="ota-btn" id="ota-ftd-select-filter">Select Matching</button>
                      <button type="button" class="ota-btn" id="ota-ftd-prev">Prev</button>
                      <button type="button" class="ota-btn" id="ota-ftd-next">Next</button>
                    </div>
                  </div>
                  <div id="ota-ftd-list">
                    <div class="ota-empty">Loading Node-FTD list...</div>
                  </div>
                </div>
              </div>

              <div class="ota-section">
                <div class="ota-section-title">Review</div>
                <div class="ota-actions">
                  <button type="submit" class="ota-btn primary" id="ota-submit">Start OTA</button>
                  <div id="ota-message" class="ota-message"></div>
                </div>
              </div>
            </form>
          </div>
        </section>

        <div class="ota-monitor">
          <section class="ota-panel">
            <div class="ota-panel-head">
              <h2>Current Rollout</h2>
            </div>
            <div class="ota-panel-body" id="ota-current-rollout">
              <div class="ota-empty">Loading</div>
            </div>
          </section>

          <section class="ota-panel">
            <div class="ota-panel-head">
              <h2>OTA History</h2>
            </div>
            <div class="ota-panel-body">
              <div class="ota-history-filters">
                <select id="ota-history-range" aria-label="History range">
                  <option value="7d">7 Days</option>
                  <option value="30d" selected>30 Days</option>
                  <option value="90d">90 Days</option>
                  <option value="all">All</option>
                  <option value="custom">Custom</option>
                </select>
                <span id="ota-history-custom" class="ota-history-custom hidden">
                  <input id="ota-history-from" type="date" aria-label="History from date">
                  <input id="ota-history-to" type="date" aria-label="History to date">
                </span>
                <select id="ota-history-status" aria-label="History status">
                  <option value="">All Status</option>
                  <option value="running">Running</option>
                  <option value="paused">Paused</option>
                  <option value="completed">Completed</option>
                  <option value="failed">Failed</option>
                </select>
                <select id="ota-history-target" aria-label="History target">
                  <option value="">All Targets</option>
                  <option value="node-otbr">Node-OTBR</option>
                  <option value="node-ftd">Node-FTD</option>
                </select>
                <button type="button" class="ota-btn small" id="ota-history-apply">Apply</button>
              </div>
              <div id="ota-history">
                <div class="ota-empty">Loading</div>
              </div>
              <div class="ota-history-pager">
                <span class="ota-meta" id="ota-history-count">0-0 / 0</span>
                <div class="ota-actions">
                  <button type="button" class="ota-btn small" id="ota-history-prev">Prev</button>
                  <button type="button" class="ota-btn small" id="ota-history-next">Next</button>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  `;
}

viewOtaUpdate.afterRender = function () {
  injectStyles();
  clearInterval(otaPollTimer);
  document.getElementById('ota-form')?.addEventListener('submit', submitOta);
  document.getElementById('ota-refresh')?.addEventListener('click', loadJobs);
  bindSelectButtons();
  bindFtdFilters();
  bindHistoryFilters();
  bindTargetMode();
  bindOtaSocket();
  syncFtdSelectionMode();
  syncHistoryControls();

  loadOtbrs().catch((err) => {
    const el = document.getElementById('ota-otbr-list');
    if (el) el.innerHTML = `<div class="ota-empty">${escapeHtml(err.message)}</div>`;
  });

  loadFtdParlimenOptions()
    .then(loadFtdFilterOptions)
    .then(loadFtds)
    .catch((err) => {
      const el = document.getElementById('ota-ftd-list');
      if (el) el.innerHTML = `<div class="ota-empty">${escapeHtml(err.message)}</div>`;
    });

  loadJobs().catch((err) => {
    const currentEl = document.getElementById('ota-current-rollout');
    const historyEl = document.getElementById('ota-history');
    if (currentEl) currentEl.innerHTML = `<div class="ota-empty">${escapeHtml(err.message)}</div>`;
    if (historyEl) historyEl.innerHTML = `<div class="ota-empty">${escapeHtml(err.message)}</div>`;
  });

  otaPollTimer = setInterval(() => {
    if (window.location.hash === '#/ota-update') {
      loadJobs().catch(() => {});
    } else {
      clearInterval(otaPollTimer);
    }
  }, 5000);
};
