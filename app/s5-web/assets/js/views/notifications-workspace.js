import {
  acknowledgeAlert,
  getAlerts,
  getEvents,
  resolveAlert,
} from '../api.js';
import { loadNotifications, subscribeNotifications } from '../notifications/notificationStore.js';

const state = {
  view: 'alerts',
  alerts: [],
  events: [],
  snapshot: null,
  unsubscribe: null,
  message: '',
};

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function formatNumber(value, decimals = 2) {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue.toFixed(decimals) : '-';
}

function rawPayload(item = {}) {
  return item.latest_payload || item.payload || item.raw?.latest_payload || item.raw?.payload || item.raw || item;
}

function setMessage(text) {
  state.message = text || '';
  const el = document.getElementById('notificationInlineStatus');
  if (el) el.textContent = state.message;
}

function valuesFromFilters(prefix) {
  const get = (id) => document.getElementById(`${prefix}-${id}`)?.value?.trim() || '';
  return {
    status: get('status'),
    event_code: get('event-code'),
    severity: get('severity'),
    eui64: get('eui64'),
    state: get('state'),
    date_from: get('date-from'),
    date_to: get('date-to'),
    limit: 100,
  };
}

function notificationQueryParams() {
  return new URLSearchParams((window.location.hash.split('?')[1] || '').trim());
}

function requestedNotificationTarget() {
  const params = notificationQueryParams();
  const alertId = params.get('alert');
  const eventId = params.get('event');
  if (alertId) return { kind: 'alert', id: alertId };
  if (eventId) return { kind: 'event', id: eventId };
  return null;
}

async function loadAlerts() {
  state.alerts = await getAlerts(valuesFromFilters('alert-filter'));
}

async function loadEvents() {
  state.events = await getEvents(valuesFromFilters('event-filter'));
}

async function refreshVisible({ forceStore = true } = {}) {
  setMessage('Loading...');
  try {
    if (state.view === 'alerts') await loadAlerts();
    if (state.view === 'events') await loadEvents();
    if (forceStore) await loadNotifications({ force: true });
    renderTables();
    setMessage('Updated');
  } catch (err) {
    setMessage(`Failed to load: ${err?.message || err}`);
  }
}

async function openRequestedNotification() {
  const target = requestedNotificationTarget();
  if (!target) return;

  state.view = target.kind === 'event' ? 'events' : 'alerts';
  if (target.kind === 'alert') {
    const statusFilter = document.getElementById('alert-filter-status');
    if (statusFilter) statusFilter.value = 'all';
  }

  await refreshVisible({ forceStore: false });
  showDetails(target.kind, target.id);
  setMessage(`${target.kind === 'alert' ? 'Alert' : 'Event'} ${target.id} opened from Analytics`);
}

function alertRow(alert) {
  const status = alert.status || 'active';
  const acknowledged = alert.acknowledged_at ? formatDate(alert.acknowledged_at) : '-';
  const disabledAck = status !== 'active' ? 'disabled' : '';
  const disabledResolve = status === 'resolved' ? 'disabled' : '';

  return `
    <tr class="notification-table-row alert-status-${escapeHtml(status)} severity-${escapeHtml(alert.severity || 'info')}">
      <td><span class="notification-pill status-${escapeHtml(status)}">${escapeHtml(status)}</span></td>
      <td><span class="notification-pill severity-${escapeHtml(alert.severity || 'info')}">${escapeHtml(alert.severity || 'info')}</span></td>
      <td>${escapeHtml(alert.event_code || 'general')}</td>
      <td>${escapeHtml(alert.event_name || '-')}</td>
      <td>${escapeHtml(alert.eui64 || alert.ftd_eui64 || alert.target?.eui64 || '-')}</td>
      <td>${escapeHtml(alert.otbr_id || alert.parent_otbr_id || alert.target?.otbr_id || '-')}</td>
      <td>${escapeHtml(alert.state || '-')}</td>
      <td>${escapeHtml(formatDate(alert.first_seen_at || alert.createdAt))}</td>
      <td>${escapeHtml(formatDate(alert.last_seen_at || alert.updatedAt || alert.createdAt))}</td>
      <td>${escapeHtml(alert.count ?? '-')}</td>
      <td>${escapeHtml(acknowledged)}</td>
      <td>
        <div class="notification-actions">
          <button type="button" data-alert-ack="${escapeHtml(alert.id)}" ${disabledAck}>Ack</button>
          <button type="button" data-alert-resolve="${escapeHtml(alert.id)}" ${disabledResolve}>Resolve</button>
          <button type="button" data-detail-kind="alert" data-detail-id="${escapeHtml(alert.id)}">Details</button>
        </div>
      </td>
    </tr>
  `;
}

function eventRow(event) {
  return `
    <tr class="notification-table-row severity-${escapeHtml(event.severity || 'info')}">
      <td>${escapeHtml(formatDate(event.createdAt || event.created_at))}</td>
      <td>${escapeHtml(event.event_code || '-')}</td>
      <td>${escapeHtml(event.event_name || '-')}</td>
      <td><span class="notification-pill severity-${escapeHtml(event.severity || 'info')}">${escapeHtml(event.severity || 'info')}</span></td>
      <td>${escapeHtml(event.state || '-')}</td>
      <td>${escapeHtml(event.eui64 || event.ftd_eui64 || event.target?.eui64 || '-')}</td>
      <td>${escapeHtml(event.otbr_id || event.parent_otbr_id || event.target?.otbr_id || '-')}</td>
      <td>${escapeHtml(formatNumber(event.tilt_angle_deg))}</td>
      <td>${escapeHtml(formatNumber(event.roll_deg))}</td>
      <td>${escapeHtml(formatNumber(event.pitch_deg))}</td>
      <td>${escapeHtml(event.mag_mg ?? '-')}</td>
      <td>${escapeHtml(event.seq ?? '-')}</td>
      <td>${escapeHtml(event.source || event.topic || '-')}</td>
      <td><button type="button" data-detail-kind="event" data-detail-id="${escapeHtml(event.id)}">Details</button></td>
    </tr>
  `;
}

function renderStats() {
  const snapshot = state.snapshot || { stats: {} };
  const el = document.getElementById('notificationSummary');
  if (!el) return;
  el.innerHTML = `
    <section class="notification-summary-grid" aria-label="Notification summary">
      <div class="notification-stat"><span class="notification-stat-label">Unread Active</span><strong>${snapshot.stats.unreadAlerts || 0}</strong></div>
      <div class="notification-stat"><span class="notification-stat-label">Active Alerts</span><strong>${snapshot.stats.alerts || 0}</strong></div>
      <div class="notification-stat"><span class="notification-stat-label">Critical</span><strong>${snapshot.stats.critical || 0}</strong></div>
      <div class="notification-stat"><span class="notification-stat-label">Events Loaded</span><strong>${state.events.length}</strong></div>
    </section>
  `;
}

function renderTables() {
  renderStats();
  document.querySelectorAll('[data-notification-view]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.notificationView === state.view);
  });

  const alertsPanel = document.getElementById('alertsPanel');
  const eventsPanel = document.getElementById('eventsPanel');
  if (alertsPanel) alertsPanel.hidden = state.view !== 'alerts';
  if (eventsPanel) eventsPanel.hidden = state.view !== 'events';

  const alertBody = document.getElementById('alertsTableBody');
  const eventBody = document.getElementById('eventsTableBody');

  if (alertBody) {
    alertBody.innerHTML = state.alerts.length
      ? state.alerts.map(alertRow).join('')
      : '<tr><td colspan="12" class="notification-empty-cell">No matching alerts.</td></tr>';
  }

  if (eventBody) {
    eventBody.innerHTML = state.events.length
      ? state.events.map(eventRow).join('')
      : '<tr><td colspan="14" class="notification-empty-cell">No matching events.</td></tr>';
  }
}

function showDetails(kind, id) {
  const list = kind === 'alert' ? state.alerts : state.events;
  const item = list.find((entry) => String(entry.id) === String(id));
  if (!item) {
    setMessage(`${kind === 'alert' ? 'Alert' : 'Event'} ${id} was not found in the loaded results.`);
    return;
  }

  const modal = document.getElementById('notificationDetailsModal');
  const title = document.getElementById('notificationDetailsTitle');
  const body = document.getElementById('notificationDetailsBody');
  if (!modal || !title || !body) return;

  title.textContent = `${kind === 'alert' ? 'Alert' : 'Event'} ${id}`;
  body.textContent = JSON.stringify(rawPayload(item), null, 2);
  modal.classList.add('show');
  modal.setAttribute('aria-hidden', 'false');
}

function closeDetails() {
  const modal = document.getElementById('notificationDetailsModal');
  modal?.classList.remove('show');
  modal?.setAttribute('aria-hidden', 'true');
}

export function viewNotifications() {
  return `
    <div id="notifications-root" class="notifications-center-root">
      <header class="notifications-header">
        <div>
          <h1>Notifications Center</h1>
          <p>Actionable tilt alerts and immutable device event history.</p>
        </div>
        <div class="notification-header-actions">
          <button id="notificationRefresh" type="button"><i data-lucide="refresh-cw"></i><span>Refresh</span></button>
        </div>
      </header>

      <div id="notificationSummary"></div>

      <section class="notification-panel" aria-label="Notifications workspace">
        <div class="notification-toolbar">
          <div class="notification-tabs" role="tablist" aria-label="Notification view">
            <button class="is-active" type="button" data-notification-view="alerts">Alerts</button>
            <button type="button" data-notification-view="events">Events</button>
          </div>
          <span id="notificationInlineStatus" class="notification-inline-status"></span>
        </div>

        <div id="alertsPanel">
          <div class="notification-filters notification-table-filters">
            <label><span>Status</span><select id="alert-filter-status"><option value="active">Active</option><option value="acknowledged">Acknowledged</option><option value="resolved">Resolved</option><option value="all">All</option></select></label>
            <label><span>Event Code</span><input id="alert-filter-event-code" type="search" placeholder="T2"></label>
            <label><span>Severity</span><select id="alert-filter-severity"><option value="">All</option><option value="critical">Critical</option><option value="warning">Warning</option><option value="info">Info</option></select></label>
            <label><span>EUI64</span><input id="alert-filter-eui64" type="search" placeholder="Device EUI64"></label>
            <button id="alertFilterApply" type="button">Apply</button>
          </div>
          <div class="notification-table-wrap">
            <table class="notification-table">
              <thead><tr><th>Status</th><th>Severity</th><th>Event Code</th><th>Event Name</th><th>Device EUI64</th><th>OTBR ID</th><th>State</th><th>First Seen</th><th>Last Seen</th><th>Count</th><th>Acknowledged</th><th>Actions</th></tr></thead>
              <tbody id="alertsTableBody"><tr><td colspan="12" class="notification-empty-cell">Loading alerts...</td></tr></tbody>
            </table>
          </div>
        </div>

        <div id="eventsPanel" hidden>
          <div class="notification-filters notification-table-filters">
            <label><span>Event Code</span><input id="event-filter-event-code" type="search" placeholder="T2"></label>
            <label><span>Severity</span><select id="event-filter-severity"><option value="">All</option><option value="critical">Critical</option><option value="warning">Warning</option><option value="info">Info</option></select></label>
            <label><span>State</span><select id="event-filter-state"><option value="">All</option><option value="active">Active</option><option value="cleared">Cleared</option></select></label>
            <label><span>EUI64</span><input id="event-filter-eui64" type="search" placeholder="Device EUI64"></label>
            <label><span>From</span><input id="event-filter-date-from" type="date"></label>
            <label><span>To</span><input id="event-filter-date-to" type="date"></label>
            <button id="eventFilterApply" type="button">Apply</button>
          </div>
          <div class="notification-table-wrap">
            <table class="notification-table">
              <thead><tr><th>Time</th><th>Event Code</th><th>Event Name</th><th>Severity</th><th>State</th><th>Device EUI64</th><th>OTBR ID</th><th>Tilt</th><th>Roll</th><th>Pitch</th><th>Mag</th><th>Seq</th><th>Source</th><th>Details</th></tr></thead>
              <tbody id="eventsTableBody"><tr><td colspan="14" class="notification-empty-cell">Loading events...</td></tr></tbody>
            </table>
          </div>
        </div>
      </section>

      <div id="notificationDetailsModal" class="notification-details-modal" aria-hidden="true">
        <div class="notification-details-panel">
          <div class="notification-details-header">
            <strong id="notificationDetailsTitle">Details</strong>
            <button id="notificationDetailsClose" type="button" aria-label="Close details"><i data-lucide="x"></i></button>
          </div>
          <pre id="notificationDetailsBody"></pre>
        </div>
      </div>
    </div>
  `;
}

viewNotifications.afterRender = function () {
  state.view = requestedNotificationTarget()?.kind === 'event' ? 'events' : 'alerts';
  state.unsubscribe?.();
  state.unsubscribe = subscribeNotifications((snapshot) => {
    state.snapshot = snapshot;
    renderStats();
  });

  document.querySelectorAll('[data-notification-view]').forEach((button) => {
    button.addEventListener('click', async () => {
      state.view = button.dataset.notificationView || 'alerts';
      renderTables();
      await refreshVisible({ forceStore: false });
    });
  });

  document.getElementById('notificationRefresh')?.addEventListener('click', () => refreshVisible());
  document.getElementById('alertFilterApply')?.addEventListener('click', () => refreshVisible());
  document.getElementById('eventFilterApply')?.addEventListener('click', () => refreshVisible());
  document.getElementById('notificationDetailsClose')?.addEventListener('click', closeDetails);
  document.getElementById('notificationDetailsModal')?.addEventListener('click', (event) => {
    if (event.target.id === 'notificationDetailsModal') closeDetails();
  });

  document.getElementById('alertsPanel')?.addEventListener('click', async (event) => {
    const ackId = event.target?.closest?.('[data-alert-ack]')?.dataset.alertAck;
    const resolveId = event.target?.closest?.('[data-alert-resolve]')?.dataset.alertResolve;
    const detail = event.target?.closest?.('[data-detail-kind]');
    if (ackId) {
      setMessage('Acknowledging...');
      await acknowledgeAlert(ackId);
      await refreshVisible();
      return;
    }
    if (resolveId) {
      setMessage('Resolving...');
      await resolveAlert(resolveId);
      await refreshVisible();
      return;
    }
    if (detail) showDetails(detail.dataset.detailKind, detail.dataset.detailId);
  });

  document.getElementById('eventsPanel')?.addEventListener('click', (event) => {
    const detail = event.target?.closest?.('[data-detail-kind]');
    if (detail) showDetails(detail.dataset.detailKind, detail.dataset.detailId);
  });

  if (requestedNotificationTarget()) {
    openRequestedNotification().catch((err) => setMessage(`Failed to open linked record: ${err?.message || err}`));
  } else {
    refreshVisible();
  }
  window.lucide?.createIcons?.({ width: 16, height: 16 });
};
