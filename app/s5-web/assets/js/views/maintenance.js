import {
  acknowledgeAlert,
  createIssueFromAlert,
  getAlerts,
  getInventoryDashboard,
  getLatestHeartbeats,
  getNodes,
  getOtaJobs,
  getOtbrList,
  pollAllHeartbeats,
  pollOtbrHeartbeat,
  resolveAlert,
  updateMaintenanceActionNote,
  API_BASE,
} from '../api.js';
import { navigate } from '../router.js';
import { socket } from '../socket.js';

const REFRESH_MS = 30000;
const STALE_HEARTBEAT_MS = 30 * 60 * 1000;
const MAX_ALERT_ROWS = 8;
const MAX_REPORT_ROWS_PER_COLUMN = 10;
const MAX_OTA_ROWS = 6;
const MAX_WATCHLIST_ROWS = 12;
const MAINTENANCE_REPORTS_ENDPOINT = '/api/maintenance/reports';

const state = {
  loading: true,
  refreshing: false,
  lastUpdated: null,
  error: '',
  toast: '',
  toastKind: 'info',
  alerts: [],
  maintenanceReports: [],
  nodes: [],
  heartbeats: {},
  otbrs: [],
  otaJobs: [],
  inventoryRows: [],
};

let refreshTimer = null;
let refreshPromise = null;
let socketHandlers = [];
let healthChart = null;
let otaChart = null;

export function viewMaintenance() {
  return `
    <section id="maintenance-root" class="maintenance-dashboard">
      <div class="maintenance-header">
        <div>
          <span class="maintenance-eyebrow">Operations</span>
          <h1>Maintenance Dashboard</h1>
          <p>Live alerts, heartbeat freshness, OTA rollout health, and field watchlist.</p>
        </div>
        <div class="maintenance-header-actions">
          <span id="maintenanceLastUpdated" class="maintenance-updated">Loading...</span>
          <button id="maintenanceRefreshBtn" class="maintenance-btn" type="button">
            <i data-lucide="refresh-cw"></i>
            Refresh
          </button>
          <button id="maintenancePollAllBtn" class="maintenance-btn maintenance-btn--primary" type="button">
            <i data-lucide="radio-tower"></i>
            Poll FTDs
          </button>
        </div>
      </div>

      <div id="maintenanceOfflineBanner" class="maintenance-banner" hidden>
        Backend data is unavailable. Showing the last loaded layout with empty/error states.
      </div>
      <div id="maintenanceToast" class="maintenance-toast" hidden></div>
      <div id="maintenanceReviewModal" class="maintenance-modal" hidden>
        <div class="maintenance-modal-panel" role="dialog" aria-modal="true" aria-labelledby="maintenanceReviewTitle">
          <div class="maintenance-modal-head">
            <div>
              <h2 id="maintenanceReviewTitle">Review Issue</h2>
              <p id="maintenanceReviewMeta">Maintenance report</p>
            </div>
            <button class="maintenance-icon-btn" type="button" data-maint-action="close-review" title="Close review">
              <i data-lucide="x"></i>
            </button>
          </div>
          <form id="maintenanceReviewForm" class="maintenance-review-form">
            <input id="maintenanceReviewId" type="hidden">
            <label>
              <span>Action Note</span>
              <textarea id="maintenanceReviewNote" required rows="4"></textarea>
            </label>
            <label>
              <span>Decision</span>
              <select id="maintenanceReviewStatus" required>
                <option value="in_progress">Assign / Start Work</option>
                <option value="on_hold">Need Review / Hold</option>
                <option value="resolved">Resolved</option>
              </select>
            </label>
            <div class="maintenance-modal-actions">
              <button class="maintenance-btn" type="button" data-maint-action="close-review">Cancel</button>
              <button class="maintenance-btn maintenance-btn--primary" type="submit">Save Review</button>
            </div>
          </form>
        </div>
      </div>

      <div class="maintenance-grid">
        <section class="maintenance-card maintenance-card--wide">
          <div class="maintenance-card-head">
            <div>
              <h2><i data-lucide="activity"></i> System Health</h2>
              <p>Fleet reachability and current maintenance pressure.</p>
            </div>
          </div>
          <div id="maintenanceHealthBody" class="maintenance-card-body maintenance-loading">Loading health data...</div>
        </section>

        <section class="maintenance-card">
          <div class="maintenance-card-head">
            <div>
              <h2><i data-lucide="bell-ring"></i> Alerts</h2>
              <p>Active and acknowledged maintenance signals.</p>
            </div>
          </div>
          <div id="maintenanceAlertsBody" class="maintenance-card-body maintenance-loading">Loading alerts...</div>
        </section>

        <section class="maintenance-card maintenance-card--wide">
          <div class="maintenance-card-head">
            <div>
              <h2><i data-lucide="ticket"></i> Maintenance Reports</h2>
              <p>Maintenance reports grouped by current field resolution status.</p>
            </div>
          </div>
          <div id="maintenanceReportsBody" class="maintenance-card-body maintenance-loading">Loading reports...</div>
        </section>

        <section class="maintenance-card">
          <div class="maintenance-card-head">
            <div>
              <h2><i data-lucide="cloud-upload"></i> OTA Status</h2>
              <p>Recent firmware rollout progress.</p>
            </div>
            <button id="maintenanceOtaBtn" class="maintenance-icon-btn" type="button" title="Open OTA Update">
              <i data-lucide="external-link"></i>
            </button>
          </div>
          <div id="maintenanceOtaBody" class="maintenance-card-body maintenance-loading">Loading OTA jobs...</div>
        </section>

        <section class="maintenance-card">
          <div class="maintenance-card-head">
            <div>
              <h2><i data-lucide="list-checks"></i> Watchlist</h2>
              <p>Offline OTBRs and stale device heartbeats.</p>
            </div>
          </div>
          <div id="maintenanceWatchlistBody" class="maintenance-card-body maintenance-loading">Loading watchlist...</div>
        </section>
      </div>
    </section>
  `;
}

viewMaintenance.afterRender = function () {
  cleanupMaintenance();
  attachStaticHandlers();
  attachSocketRefresh();
  refreshMaintenance({ initial: true });
  refreshTimer = window.setInterval(() => refreshMaintenance({ silent: true }), REFRESH_MS);
  window.addEventListener('hashchange', cleanupOnRouteLeave);
  renderIcons();
};

viewMaintenance.cleanup = cleanupMaintenance;

function attachStaticHandlers() {
  document.getElementById('maintenanceRefreshBtn')?.addEventListener('click', () => {
    refreshMaintenance();
  });

  document.getElementById('maintenancePollAllBtn')?.addEventListener('click', async () => {
    setActionBusy('maintenancePollAllBtn', true);
    const result = await pollAllHeartbeats();
    setActionBusy('maintenancePollAllBtn', false);
    showToast(result ? 'FTD heartbeat poll queued.' : 'Failed to queue FTD heartbeat poll.', result ? 'success' : 'error');
    refreshMaintenance({ silent: true });
  });

  document.getElementById('maintenanceOtaBtn')?.addEventListener('click', () => navigate('#/ota-update'));

  document.getElementById('maintenance-root')?.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-maint-action]');
    if (!button) return;

    const action = button.dataset.maintAction;
    const id = button.dataset.id;
    if (!action) return;

    if (action === 'close-review') {
      closeReviewModal();
      return;
    }

    if (action === 'open-review') {
      openReviewModal(id);
      return;
    }

    if (!id) return;

    button.disabled = true;

    if (action === 'ack-alert') {
      const result = await acknowledgeAlert(id);
      showToast(result ? 'Alert acknowledged.' : 'Failed to acknowledge alert.', result ? 'success' : 'error');
      await refreshMaintenance({ silent: true });
    }

    if (action === 'resolve-alert') {
      const result = await resolveAlert(id);
      showToast(result ? 'Alert resolved.' : 'Failed to resolve alert.', result ? 'success' : 'error');
      await refreshMaintenance({ silent: true });
    }

    if (action === 'create-issue') {
      const result = await createIssueFromAlert(id);
      const created = !!result?.created;
      showToast(
        result ? (created ? 'Issue created from alert.' : 'Issue already exists for this alert.') : 'Failed to create issue.',
        result ? 'success' : 'error'
      );
      await refreshMaintenance({ silent: true });
    }

    if (action === 'poll-otbr') {
      const result = await pollOtbrHeartbeat(id);
      showToast(result ? `OTBR poll queued for ${id}.` : `Failed to queue OTBR poll for ${id}.`, result ? 'success' : 'error');
      await refreshMaintenance({ silent: true });
    }

    button.disabled = false;
  });

  document.getElementById('maintenanceReviewForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    await saveReviewActionNote();
  });
}

function attachSocketRefresh() {
  if (!socket || typeof socket.on !== 'function') return;

  const events = [
    'device_alert_update',
    'device_alert_resolved',
    'device_event_update',
    'snode_heartbeat_update',
    'otbr_status_update',
    'otbr_heartbeat_update',
    'ota_rollout_update',
  ];

  const handler = debounce(() => refreshMaintenance({ silent: true }), 500);
  socketHandlers = events.map((eventName) => {
    socket.on(eventName, handler);
    return { eventName, handler };
  });
}

async function refreshMaintenance({ initial = false, silent = false } = {}) {
  if (refreshPromise) return refreshPromise;

  state.loading = initial;
  state.refreshing = !initial;
  if (!silent) {
    state.error = '';
    renderShellState();
  }

  refreshPromise = Promise.all([
    getAlerts({ limit: 100 }),
    getMaintenanceReports(),
    getNodes(),
    getLatestHeartbeats(),
    getOtbrList(),
    getOtaJobs({ limit: 20 }),
    getInventoryDashboard(),
  ])
    .then(([alerts, reports, nodes, heartbeats, otbrs, otaJobs, inventory]) => {
      state.alerts = Array.isArray(alerts) ? alerts : [];
      state.maintenanceReports = Array.isArray(reports) ? reports : [];
      state.nodes = Array.isArray(nodes) ? nodes : [];
      state.heartbeats = heartbeats && typeof heartbeats === 'object' ? heartbeats : {};
      state.otbrs = Array.isArray(otbrs) ? otbrs : [];
      state.otaJobs = Array.isArray(otaJobs) ? otaJobs : [];
      state.inventoryRows = Array.isArray(inventory?.rows) ? inventory.rows : [];
      state.lastUpdated = new Date();
      state.error = window.__S5_BACKEND_OFFLINE__ ? 'Some maintenance data could not be loaded.' : '';
    })
    .catch((err) => {
      state.error = err?.message || 'Failed to load maintenance data.';
    })
    .finally(() => {
      state.loading = false;
      state.refreshing = false;
      refreshPromise = null;
      renderAll();
    });

  return refreshPromise;
}

function renderAll() {
  renderShellState();
  renderSystemHealth();
  renderAlerts();
  renderMaintenanceReports();
  renderOtaStatus();
  renderWatchlist();
  renderIcons();
}

function renderShellState() {
  const lastUpdated = document.getElementById('maintenanceLastUpdated');
  if (lastUpdated) {
    if (state.loading) lastUpdated.textContent = 'Loading...';
    else if (state.refreshing) lastUpdated.textContent = 'Refreshing...';
    else lastUpdated.textContent = state.lastUpdated ? `Updated ${formatRelativeTime(state.lastUpdated)}` : 'Not updated';
  }

  const banner = document.getElementById('maintenanceOfflineBanner');
  if (banner) {
    banner.hidden = !(state.error || window.__S5_BACKEND_OFFLINE__);
    banner.textContent = state.error || 'Backend data is unavailable.';
  }
}

function renderSystemHealth() {
  const target = document.getElementById('maintenanceHealthBody');
  if (!target) return;
  if (state.loading) {
    target.innerHTML = loadingBlock('Loading health data...');
    return;
  }

  const heartbeatRows = heartbeatList();
  const staleFtdCount = heartbeatRows.filter((row) => isFtdHeartbeat(row) && isStale(row.ts)).length;
  const otbrCounts = countByStatus(state.otbrs.map((otbr) => normalizeStatus(otbr.status || (otbr.online ? 'online' : 'offline'))));
  const alertCounts = countByStatus(state.alerts.map((alert) => normalizeStatus(alert.status || 'active')));
  const totalOtbr = state.otbrs.length;
  const onlineOtbr = otbrCounts.online || 0;
  const offlineOtbr = otbrCounts.offline || 0;
  const pendingOtbr = Math.max(0, totalOtbr - onlineOtbr - offlineOtbr);
  const activeAlerts = state.alerts.filter((alert) => normalizeStatus(alert.status || 'active') !== 'resolved').length;
  const recentHeartbeat = newestHeartbeat(heartbeatRows);

  target.innerHTML = `
    <div class="maintenance-health-layout">
      <div class="maintenance-chart-wrap">
        <canvas id="maintenanceHealthChart"></canvas>
      </div>
      <div class="maintenance-kpis">
        ${metricCard('FTDs', state.nodes.length, `${staleFtdCount} stale`)}
        ${metricCard('OTBR Online', `${onlineOtbr}/${totalOtbr}`, `${offlineOtbr} offline, ${pendingOtbr} pending`)}
        ${metricCard('Alerts', activeAlerts, `${alertCounts.acknowledged || 0} acknowledged`)}
        ${metricCard('Latest HB', recentHeartbeat ? formatRelativeTime(recentHeartbeat) : '-', 'Newest heartbeat')}
      </div>
    </div>
  `;

  drawDoughnut('maintenanceHealthChart', 'health', {
    labels: ['Online OTBR', 'Offline OTBR', 'Pending OTBR', 'Stale FTD'],
    data: [onlineOtbr, offlineOtbr, pendingOtbr, staleFtdCount],
    colors: ['#059669', '#dc2626', '#64748b', '#f59e0b'],
  });
}

function renderAlerts() {
  const target = document.getElementById('maintenanceAlertsBody');
  if (!target) return;
  if (state.loading) {
    target.innerHTML = loadingBlock('Loading alerts...');
    return;
  }

  const rows = state.alerts.slice(0, MAX_ALERT_ROWS);
  if (!rows.length) {
    target.innerHTML = emptyBlock('No active alerts.');
    return;
  }

  target.innerHTML = `
    <div class="maintenance-table-wrap">
      <table class="maintenance-table">
        <thead>
          <tr>
            <th>Alert</th>
            <th>Target</th>
            <th>Status</th>
            <th>Seen</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(renderAlertRow).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderMaintenanceReports() {
  const target = document.getElementById('maintenanceReportsBody');
  if (!target) return;
  if (state.loading) {
    target.innerHTML = loadingBlock('Loading reports...');
    return;
  }

  const groups = groupMaintenanceReports(state.maintenanceReports);

  target.innerHTML = `
    <div class="maintenance-report-board" role="list">
      ${groups.map(renderReportColumn).join('')}
    </div>
  `;
}

function renderOtaStatus() {
  const target = document.getElementById('maintenanceOtaBody');
  if (!target) return;
  if (state.loading) {
    target.innerHTML = loadingBlock('Loading OTA jobs...');
    return;
  }

  const rows = state.otaJobs.slice(0, MAX_OTA_ROWS);
  if (!rows.length) {
    target.innerHTML = emptyBlock('No OTA jobs found.');
    drawDoughnut('maintenanceOtaChart', 'ota', { labels: [], data: [], colors: [] });
    return;
  }

  const counts = jobStatusCounts(state.otaJobs);
  target.innerHTML = `
    <div class="maintenance-health-layout maintenance-health-layout--compact">
      <div class="maintenance-chart-wrap maintenance-chart-wrap--small">
        <canvas id="maintenanceOtaChart"></canvas>
      </div>
      <div class="maintenance-ota-summary">
        ${metricCard('Running', counts.running || 0, 'Active rollouts')}
        ${metricCard('Completed', counts.completed || 0, 'Finished rollouts')}
      </div>
    </div>
    <div class="maintenance-list">
      ${rows.map(renderOtaJob).join('')}
    </div>
  `;

  drawDoughnut('maintenanceOtaChart', 'ota', {
    labels: ['Running', 'Completed', 'Failed', 'Created'],
    data: [counts.running || 0, counts.completed || 0, counts.failed || 0, counts.created || 0],
    colors: ['#2563eb', '#059669', '#dc2626', '#64748b'],
  });
}

function renderWatchlist() {
  const target = document.getElementById('maintenanceWatchlistBody');
  if (!target) return;
  if (state.loading) {
    target.innerHTML = loadingBlock('Loading watchlist...');
    return;
  }

  const rows = buildWatchlist().slice(0, MAX_WATCHLIST_ROWS);
  if (!rows.length) {
    target.innerHTML = emptyBlock('No stale or offline devices right now.');
    return;
  }

  target.innerHTML = `
    <div class="maintenance-table-wrap">
      <table class="maintenance-table">
        <thead>
          <tr>
            <th>Target</th>
            <th>Issue</th>
            <th>Last Seen</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(renderWatchlistRow).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderAlertRow(alert) {
  const id = alert.id ?? alert.alert_id ?? alert.alert_key;
  const status = normalizeStatus(alert.status || 'active');
  const severity = normalizeStatus(alert.severity || alert.level || 'medium');
  const label = alert.title || alert.event_name || alert.event || alert.type || alert.event_code || 'Alert';
  const target = alert.eui64 || alert.node_id || alert.otbr_id || alert.target || '-';
  const seenAt = alert.last_seen_at || alert.updatedAt || alert.createdAt;

  return `
    <tr>
      <td>
        <strong>${escapeHtml(label)}</strong>
        <small>${escapeHtml(alert.event_code || alert.alert_key || '')}</small>
      </td>
      <td>${escapeHtml(target)}</td>
      <td>
        <span class="maintenance-badge ${badgeClass(severity)}">${escapeHtml(severity)}</span>
        <span class="maintenance-badge ${badgeClass(status)}">${escapeHtml(status)}</span>
      </td>
      <td>${formatDate(seenAt)}</td>
      <td>
        <div class="maintenance-actions">
          <button class="maintenance-icon-btn" type="button" data-maint-action="ack-alert" data-id="${escapeAttr(id)}" title="Acknowledge alert">
            <i data-lucide="check"></i>
          </button>
          <button class="maintenance-icon-btn" type="button" data-maint-action="resolve-alert" data-id="${escapeAttr(id)}" title="Resolve alert">
            <i data-lucide="check-check"></i>
          </button>
          <button class="maintenance-icon-btn" type="button" data-maint-action="create-issue" data-id="${escapeAttr(id)}" title="Create issue">
            <i data-lucide="ticket-plus"></i>
          </button>
        </div>
      </td>
    </tr>
  `;
}

function renderReportColumn(group) {
  const rows = group.rows.slice(0, MAX_REPORT_ROWS_PER_COLUMN);
  const hiddenCount = Math.max(0, group.rows.length - rows.length);
  return `
    <section class="maintenance-report-column" role="listitem" aria-label="${escapeAttr(group.label)}">
      <div class="maintenance-report-column-head">
        <h3>${escapeHtml(group.label)}</h3>
        <span>${group.rows.length}</span>
      </div>
      <div class="maintenance-report-table">
        <div class="maintenance-report-table-head">
          <span>Issue Type</span>
          <span>Location</span>
          <span>Asset ID</span>
          <span>Action Note</span>
        </div>
        <div class="maintenance-report-table-body">
          ${rows.length ? rows.map(renderReportRow).join('') : emptyReportRows()}
          ${hiddenCount ? `<div class="maintenance-report-more">+${hiddenCount} more</div>` : ''}
        </div>
      </div>
    </section>
  `;
}

function renderReportRow(report) {
  const id = report.id ?? report.ticket_id;
  const note = report.actionNote || report.action_note || report.note || '';
  return `
    <div
      class="maintenance-report-row"
      data-report-id="${escapeAttr(id)}"
      data-report-issue="${escapeAttr(report.issueType || report.issue_type || report.type || '-')}"
      data-report-asset="${escapeAttr(report.assetId || report.asset_id || report.device_id || report.eui64 || '-')}"
      data-report-status="${escapeAttr(report.status || 'open')}"
      data-report-note="${escapeAttr(note)}"
    >
      <span>${escapeHtml(report.issueType || report.issue_type || report.type || '-')}</span>
      <span>${escapeHtml(report.location || report.site || '-')}</span>
      <span>${escapeHtml(report.assetId || report.asset_id || report.device_id || report.eui64 || '-')}</span>
      <span class="maintenance-report-action-note">
        <span>${escapeHtml(note || 'No action note')}</span>
        <button class="maintenance-icon-btn" type="button" data-maint-action="open-review" data-id="${escapeAttr(id)}" title="Review issue">
          <i data-lucide="clipboard-pen"></i>
        </button>
      </span>
    </div>
  `;
}

function emptyReportRows() {
  return `<div class="maintenance-report-empty">No reports</div>`;
}

function groupMaintenanceReports(reports = []) {
  const groups = [
    { key: 'pending', label: 'Pending Issue', statuses: ['open', 'pending', 'created', 'new'], rows: [] },
    { key: 'in_progress', label: 'In Progress', statuses: ['in_progress', 'assigned', 'acknowledged', 'running'], rows: [] },
    { key: 'resolved', label: 'Resolved', statuses: ['resolved', 'verified', 'completed', 'closed'], rows: [] },
    { key: 'unresolved', label: 'Unresolved Issue', statuses: ['on_hold', 'unresolved', 'reopened', 'failed', 'rejected'], rows: [] },
  ];

  reports.forEach((report) => {
    const status = normalizeStatus(report.status || 'open');
    const group = groups.find((item) => item.statuses.includes(status)) || groups[3];
    group.rows.push(report);
  });

  groups.forEach((group) => {
    group.rows.sort((a, b) => getTime(b.updatedAt || b.createdAt || b.updated_at || b.created_at) - getTime(a.updatedAt || a.createdAt || a.updated_at || a.created_at));
  });

  return groups;
}

async function getMaintenanceReports() {
  try {
    const response = await fetch(`${API_BASE}${MAINTENANCE_REPORTS_ENDPOINT}`, {
      cache: 'no-store',
      credentials: 'include',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.rows)) return data.rows;
    if (Array.isArray(data?.data)) return data.data;
  } catch (err) {
    console.warn('[maintenance] reports request failed:', err?.message || err);
  }
  return [];
}

function openReviewModal(id) {
  const row = document.querySelector(`.maintenance-report-row[data-report-id="${cssEscape(id)}"]`);
  const modal = document.getElementById('maintenanceReviewModal');
  if (!row || !modal) return;

  const currentStatus = normalizeStatus(row.dataset.reportStatus || 'in_progress');
  const decisionStatus = ['on_hold', 'resolved'].includes(currentStatus) ? currentStatus : 'in_progress';

  document.getElementById('maintenanceReviewId').value = id;
  document.getElementById('maintenanceReviewNote').value = row.dataset.reportNote || '';
  document.getElementById('maintenanceReviewStatus').value = decisionStatus;

  const meta = document.getElementById('maintenanceReviewMeta');
  if (meta) {
    meta.textContent = `${row.dataset.reportIssue || 'Maintenance issue'} - ${row.dataset.reportAsset || '-'}`;
  }

  modal.hidden = false;
  document.getElementById('maintenanceReviewNote')?.focus();
  renderIcons();
}

function closeReviewModal() {
  const modal = document.getElementById('maintenanceReviewModal');
  if (modal) modal.hidden = true;
}

async function saveReviewActionNote() {
  const id = document.getElementById('maintenanceReviewId')?.value;
  const actionNote = document.getElementById('maintenanceReviewNote')?.value.trim();
  const status = document.getElementById('maintenanceReviewStatus')?.value;
  if (!id || !actionNote || !status) {
    showToast('Action note and decision are required.', 'error');
    return;
  }

  const result = await updateMaintenanceActionNote(id, {
    action_note: actionNote,
    status,
  });

  showToast(result ? 'Issue review saved.' : 'Failed to save issue review.', result ? 'success' : 'error');
  if (result) {
    closeReviewModal();
    await refreshMaintenance({ silent: true });
  }
}

function renderOtaJob(job) {
  const status = normalizeStatus(job.rollout_status || job.rollout?.status || job.status || 'created');
  const counts = otaJobCounts(job);
  const progress = counts.total ? Math.round((counts.success / counts.total) * 100) : jobProgress(job);
  const version = job.fw_id || job.rollout?.version || job.attempts?.[0]?.version || '-';
  const targetClass = job.rollout?.target_class || job.attempts?.[0]?.target_class || 'node-otbr';

  return `
    <article class="maintenance-job">
      <div>
        <strong>#${escapeHtml(job.id)} ${escapeHtml(version)}</strong>
        <small>${escapeHtml(targetClass)} - ${formatDate(job.updatedAt || job.createdAt)}</small>
      </div>
      <span class="maintenance-badge ${badgeClass(status)}">${escapeHtml(status)}</span>
      <div class="maintenance-progress" title="${progress}%">
        <span style="width:${Math.max(0, Math.min(100, progress))}%"></span>
      </div>
      <small>${counts.success}/${counts.total || 0} succeeded, ${counts.fail} failed</small>
    </article>
  `;
}

function renderWatchlistRow(row) {
  const canPollOtbr = row.kind === 'otbr' && row.id;
  const chain = findInventoryChain(row.id);
  return `
    <tr>
      <td>
        <strong>${escapeHtml(row.label)}</strong>
        <small>${escapeHtml(chain || row.kind.toUpperCase())}</small>
      </td>
      <td><span class="maintenance-badge ${badgeClass(row.severity)}">${escapeHtml(row.issue)}</span></td>
      <td>${row.lastSeen ? formatDate(row.lastSeen) : '-'}</td>
      <td>
        ${canPollOtbr ? `
          <button class="maintenance-icon-btn" type="button" data-maint-action="poll-otbr" data-id="${escapeAttr(row.id)}" title="Poll OTBR heartbeat">
            <i data-lucide="radio-tower"></i>
          </button>
        ` : '<span class="maintenance-muted">Poll all FTDs</span>'}
      </td>
    </tr>
  `;
}

function findInventoryChain(id) {
  const target = String(id || '').trim().replace(/^0x/i, '').toUpperCase();
  if (!target) return '';

  const row = state.inventoryRows.find((item) => {
    const ids = [item.eui64, item.node_id, item.otbr_id, item.lantern_id]
      .map((value) => String(value || '').trim().replace(/^0x/i, '').toUpperCase());
    return ids.includes(target);
  });

  if (!row) return '';
  return [row.parlimen, row.pole_id, row.arm_slot ? `Arm ${row.arm_slot}` : '', row.lantern_id]
    .filter(Boolean)
    .join(' / ');
}

function buildWatchlist() {
  const offlineOtbrs = state.otbrs
    .filter((otbr) => normalizeStatus(otbr.status || (otbr.online ? 'online' : 'offline')) !== 'online')
    .map((otbr) => ({
      kind: 'otbr',
      id: otbr.otbr_id,
      label: otbr.otbr_id || otbr.eui64 || `OTBR ${otbr.id}`,
      issue: normalizeStatus(otbr.status || 'offline'),
      severity: 'high',
      lastSeen: otbr.last_seen_at || otbr.updatedAt,
    }));

  const staleFtds = heartbeatList()
    .filter((row) => isFtdHeartbeat(row) && isStale(row.ts))
    .map((row) => ({
      kind: 'ftd',
      id: row.eui64 || row.node_id || row.key,
      label: row.eui64 || row.node_id || row.key,
      issue: 'stale heartbeat',
      severity: 'medium',
      lastSeen: row.ts,
    }));

  return [...offlineOtbrs, ...staleFtds]
    .sort((a, b) => getTime(b.lastSeen) - getTime(a.lastSeen));
}

function heartbeatList() {
  return Object.entries(state.heartbeats || {}).map(([key, value]) => ({
    key,
    ...(value || {}),
    ts: normalizeHeartbeatTime(value),
  }));
}

function normalizeHeartbeatTime(row = {}) {
  const raw = row.ts_ms || row.timestamp_ms || row.reported_time || row.timestamp || row.updatedAt || row.createdAt;
  if (!raw) return null;
  if (typeof raw === 'number') return raw > 1e12 ? raw : raw * 1000;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function newestHeartbeat(rows) {
  const newest = rows.reduce((max, row) => Math.max(max, row.ts || 0), 0);
  return newest ? new Date(newest) : null;
}

function isFtdHeartbeat(row) {
  return !row.is_node_otbr && normalizeStatus(row.node_class || 'node-ftd') !== 'node-otbr';
}

function isStale(ts) {
  if (!ts) return true;
  return Date.now() - ts > STALE_HEARTBEAT_MS;
}

function otaJobCounts(job = {}) {
  const attempts = Array.isArray(job.attempts) ? job.attempts : [];
  if (attempts.length) {
    return {
      total: attempts.length,
      success: attempts.filter((a) => ['succeeded', 'completed'].includes(normalizeStatus(a.status))).length,
      fail: attempts.filter((a) => ['failed', 'rejected'].includes(normalizeStatus(a.status))).length,
    };
  }
  const progress = job.progress || {};
  return {
    total: Number(job.rollout?.total || progress.total || 0),
    success: Array.isArray(progress.success) ? progress.success.length : Number(job.rollout?.success || 0),
    fail: Array.isArray(progress.fail) ? progress.fail.length : Number(job.rollout?.fail || 0),
  };
}

function jobProgress(job = {}) {
  const counts = otaJobCounts(job);
  if (counts.total) return Math.round((counts.success / counts.total) * 100);
  const percent = Number(job.rollout?.percent || job.progress?.percent || 0);
  return Number.isFinite(percent) ? percent : 0;
}

function jobStatusCounts(jobs = []) {
  return countByStatus(jobs.map((job) => normalizeStatus(job.rollout_status || job.rollout?.status || job.status || 'created')));
}

function countByStatus(values = []) {
  return values.reduce((acc, value) => {
    acc[value] = (acc[value] || 0) + 1;
    return acc;
  }, {});
}

function metricCard(label, value, note) {
  return `
    <div class="maintenance-metric">
      <span>${escapeHtml(label)}</span>
      <strong>${escapeHtml(value)}</strong>
      <small>${escapeHtml(note)}</small>
    </div>
  `;
}

function loadingBlock(message) {
  return `<div class="maintenance-state"><i data-lucide="loader-2"></i>${escapeHtml(message)}</div>`;
}

function emptyBlock(message) {
  return `<div class="maintenance-state maintenance-state--empty"><i data-lucide="circle-dashed"></i>${escapeHtml(message)}</div>`;
}

function drawDoughnut(canvasId, key, config) {
  const canvas = document.getElementById(canvasId);
  if (!canvas || typeof Chart === 'undefined') return;

  if (key === 'health' && healthChart) healthChart.destroy();
  if (key === 'ota' && otaChart) otaChart.destroy();

  const chart = new Chart(canvas.getContext('2d'), {
    type: 'doughnut',
    data: {
      labels: config.labels,
      datasets: [{
        data: config.data,
        backgroundColor: config.colors,
        borderColor: '#ffffff',
        borderWidth: 2,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '68%',
      plugins: {
        legend: { display: false },
      },
    },
  });

  if (key === 'health') healthChart = chart;
  if (key === 'ota') otaChart = chart;
}

function showToast(message, kind = 'info') {
  state.toast = message;
  state.toastKind = kind;
  const toast = document.getElementById('maintenanceToast');
  if (!toast) return;
  toast.textContent = message;
  toast.className = `maintenance-toast ${kind}`;
  toast.hidden = false;
  window.setTimeout(() => {
    const current = document.getElementById('maintenanceToast');
    if (current && current.textContent === message) current.hidden = true;
  }, 3500);
}

function setActionBusy(id, busy) {
  const button = document.getElementById(id);
  if (button) button.disabled = busy;
}

function cleanupOnRouteLeave() {
  if (window.location.hash !== '#/maintenance') cleanupMaintenance();
}

function cleanupMaintenance() {
  if (refreshTimer) {
    window.clearInterval(refreshTimer);
    refreshTimer = null;
  }

  window.removeEventListener('hashchange', cleanupOnRouteLeave);

  if (socket && typeof socket.off === 'function') {
    socketHandlers.forEach(({ eventName, handler }) => socket.off(eventName, handler));
  }
  socketHandlers = [];

  if (healthChart) {
    healthChart.destroy();
    healthChart = null;
  }
  if (otaChart) {
    otaChart.destroy();
    otaChart = null;
  }
}

function debounce(fn, ms) {
  let timer = null;
  return (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), ms);
  };
}

function badgeClass(value) {
  const status = normalizeStatus(value);
  if (['critical', 'high', 'failed', 'offline', 'rejected'].includes(status)) return 'is-bad';
  if (['medium', 'pending', 'created', 'acknowledged', 'running', 'sending'].includes(status)) return 'is-warn';
  if (['low', 'open', 'active'].includes(status)) return 'is-info';
  if (['online', 'resolved', 'verified', 'completed', 'succeeded'].includes(status)) return 'is-ok';
  return 'is-muted';
}

function normalizeStatus(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, '_');
}

function getTime(value) {
  if (!value) return 0;
  if (typeof value === 'number') return value;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatDate(value) {
  const time = getTime(value);
  if (!time) return '-';
  return new Date(time).toLocaleString();
}

function formatRelativeTime(value) {
  const time = value instanceof Date ? value.getTime() : getTime(value);
  if (!time) return '-';
  const diffMs = Date.now() - time;
  const abs = Math.abs(diffMs);
  if (abs < 60000) return 'just now';
  if (abs < 3600000) return `${Math.round(abs / 60000)} min ago`;
  if (abs < 86400000) return `${Math.round(abs / 3600000)} hr ago`;
  return `${Math.round(abs / 86400000)} day ago`;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(value) {
  return escapeHtml(value);
}

function cssEscape(value) {
  if (window.CSS?.escape) return window.CSS.escape(String(value ?? ''));
  return String(value ?? '').replace(/["\\]/g, '\\$&');
}

function renderIcons() {
  if (window.lucide?.createIcons) window.lucide.createIcons();
}
