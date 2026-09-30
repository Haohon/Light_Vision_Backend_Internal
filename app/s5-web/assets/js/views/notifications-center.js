import {
  clearNotificationReadState,
  loadNotifications,
  markNotificationRead,
  markNotificationsRead,
  subscribeNotifications,
} from '../notifications/notificationStore.js';

const state = {
  tab: 'all',
  severity: 'all',
  query: '',
  snapshot: null,
  unsubscribe: null,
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

  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function targetLabel(target = {}) {
  return [
    target.lantern_id && `Lantern ${target.lantern_id}`,
    target.node_id && `Node ${target.node_id}`,
    target.eui64 && `EUI ${target.eui64}`,
    target.otbr_id && `OTBR ${target.otbr_id}`,
    target.group_id && `Group ${target.group_id}`,
  ].filter(Boolean).join(' / ') || 'System';
}

function filterItems(items = []) {
  const query = state.query.trim().toLowerCase();

  return items.filter((item) => {
    if (state.tab !== 'all' && item.kind !== state.tab.slice(0, -1)) return false;
    if (state.severity !== 'all' && item.severity !== state.severity) return false;
    if (!query) return true;

    const haystack = [
      item.title,
      item.message,
      item.type,
      item.kind,
      item.severity,
      targetLabel(item.target),
      item.source,
    ].join(' ').toLowerCase();

    return haystack.includes(query);
  });
}

function renderStats(snapshot) {
  const latest = snapshot.stats.latest;
  const latestText = latest ? `${latest.title} at ${formatDate(latest.createdAt)}` : 'No recent activity';

  return `
    <section class="notification-summary-grid" aria-label="Notification summary">
      <div class="notification-stat">
        <span class="notification-stat-label">Unread Alerts</span>
        <strong>${snapshot.stats.unreadAlerts}</strong>
      </div>
      <div class="notification-stat">
        <span class="notification-stat-label">Critical</span>
        <strong>${snapshot.stats.critical}</strong>
      </div>
      <div class="notification-stat">
        <span class="notification-stat-label">Warnings</span>
        <strong>${snapshot.stats.warning}</strong>
      </div>
      <div class="notification-stat notification-stat-wide">
        <span class="notification-stat-label">Latest Live Item</span>
        <strong>${escapeHtml(latestText)}</strong>
      </div>
    </section>
  `;
}

function renderItem(item) {
  const unreadClass = item.read ? '' : ' is-unread';

  return `
    <article class="notification-row${unreadClass}" data-key="${escapeHtml(item.key)}">
      <div class="notification-row-main">
        <div class="notification-row-title">
          <span class="notification-dot notification-dot-${item.severity}"></span>
          <strong>${escapeHtml(item.title)}</strong>
          <span class="notification-kind">${escapeHtml(item.kind)}</span>
          <span class="notification-severity notification-severity-${item.severity}">${escapeHtml(item.severity)}</span>
        </div>
        <p>${escapeHtml(item.message)}</p>
        <div class="notification-meta">
          <span>${escapeHtml(targetLabel(item.target))}</span>
          <span>${escapeHtml(item.type)}</span>
          <span>${escapeHtml(item.source)}</span>
        </div>
      </div>
      <div class="notification-row-side">
        <time>${escapeHtml(formatDate(item.createdAt))}</time>
        <button type="button" data-ack-key="${escapeHtml(item.key)}" ${item.read ? 'disabled' : ''}>
          ${item.read ? 'Acknowledged' : 'Acknowledge'}
        </button>
      </div>
    </article>
  `;
}

function renderList(snapshot) {
  const root = document.getElementById('notificationList');
  const count = document.getElementById('notificationResultCount');
  if (!root || !count) return;

  const filtered = filterItems(snapshot.items);
  count.textContent = `${filtered.length} item${filtered.length === 1 ? '' : 's'}`;

  if (snapshot.loading && snapshot.items.length === 0) {
    root.innerHTML = '<div class="notification-state">Loading alerts and events...</div>';
    return;
  }

  if (snapshot.error && snapshot.items.length === 0) {
    root.innerHTML = `<div class="notification-state">Failed to load notifications: ${escapeHtml(snapshot.error)}</div>`;
    return;
  }

  if (filtered.length === 0) {
    root.innerHTML = '<div class="notification-state">No matching alerts or events.</div>';
    return;
  }

  root.innerHTML = filtered.map(renderItem).join('');
}

function renderSnapshot(snapshot) {
  if (!snapshot) return;
  state.snapshot = snapshot;

  const summary = document.getElementById('notificationSummary');
  if (summary) summary.innerHTML = renderStats(snapshot);

  document.querySelectorAll('[data-notification-tab]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.notificationTab === state.tab);
  });

  renderList(snapshot);
  window.lucide?.createIcons?.({ width: 16, height: 16 });
}

export function viewNotifications() {
  return `
    <div id="notifications-root" class="notifications-center-root">
      <header class="notifications-header">
        <div>
          <h1>Notifications Center</h1>
          <p>Live alerts, device events, and operator acknowledgement state.</p>
        </div>
        <div class="notification-header-actions">
          <button id="notificationRefresh" type="button">
            <i data-lucide="refresh-cw"></i>
            <span>Refresh</span>
          </button>
          <button id="notificationMarkVisible" type="button">
            <i data-lucide="check-check"></i>
            <span>Acknowledge visible</span>
          </button>
        </div>
      </header>

      <div id="notificationSummary"></div>

      <section class="notification-panel" aria-label="Notifications inbox">
        <div class="notification-toolbar">
          <div class="notification-tabs" role="tablist" aria-label="Notification type">
            <button class="is-active" type="button" data-notification-tab="all">All</button>
            <button type="button" data-notification-tab="alerts">Alerts</button>
            <button type="button" data-notification-tab="events">Events</button>
          </div>

          <div class="notification-filters">
            <label>
              <span>Severity</span>
              <select id="notificationSeverity">
                <option value="all">All</option>
                <option value="critical">Critical</option>
                <option value="warning">Warning</option>
                <option value="info">Info</option>
              </select>
            </label>
            <label>
              <span>Search</span>
              <input id="notificationSearch" type="search" placeholder="Node, EUI, type, message">
            </label>
          </div>
        </div>

        <div class="notification-list-header">
          <strong>Inbox</strong>
          <span id="notificationResultCount">0 items</span>
        </div>

        <div id="notificationList" class="notification-list">
          <div class="notification-state">Loading alerts and events...</div>
        </div>
      </section>

      <footer class="notification-footer-actions">
        <button id="notificationClearRead" type="button">Reset local acknowledgement state</button>
      </footer>
    </div>
  `;
}

viewNotifications.afterRender = function () {
  state.unsubscribe?.();
  state.unsubscribe = subscribeNotifications(renderSnapshot);

  document.querySelectorAll('[data-notification-tab]').forEach((button) => {
    button.addEventListener('click', () => {
      state.tab = button.dataset.notificationTab || 'all';
      renderSnapshot(state.snapshot);
    });
  });

  document.getElementById('notificationSeverity')?.addEventListener('change', (event) => {
    state.severity = event.target.value || 'all';
    renderSnapshot(state.snapshot);
  });

  document.getElementById('notificationSearch')?.addEventListener('input', (event) => {
    state.query = event.target.value || '';
    renderSnapshot(state.snapshot);
  });

  document.getElementById('notificationRefresh')?.addEventListener('click', () => {
    loadNotifications({ force: true });
  });

  document.getElementById('notificationMarkVisible')?.addEventListener('click', () => {
    const keys = filterItems(state.snapshot?.items || []).map((item) => item.key);
    markNotificationsRead(keys);
  });

  document.getElementById('notificationClearRead')?.addEventListener('click', () => {
    clearNotificationReadState();
  });

  document.getElementById('notificationList')?.addEventListener('click', (event) => {
    const key = event.target?.closest?.('[data-ack-key]')?.dataset.ackKey;
    if (key) markNotificationRead(key);
  });

  loadNotifications();
  window.lucide?.createIcons?.({ width: 16, height: 16 });
};
