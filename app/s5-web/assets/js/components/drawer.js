import {
  loadNotifications,
  markNotificationRead,
  subscribeNotifications,
} from '../notifications/notificationStore.js';

let bindingsReady = false;
let unsubscribe = null;

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';

  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function targetText(target = {}) {
  const parts = [
    target.lantern_id && `Lantern ${target.lantern_id}`,
    target.node_id && `Node ${target.node_id}`,
    target.eui64 && `EUI ${target.eui64}`,
    target.otbr_id && `OTBR ${target.otbr_id}`,
    target.group_id && `Group ${target.group_id}`,
  ].filter(Boolean);

  return parts.slice(0, 2).join(' / ') || 'System';
}

function itemMarkup(item) {
  const unreadClass = item.read ? '' : ' is-unread';
  const severityClass = `drawer-severity-${item.severity}`;

  return `
    <article class="drawer-item${unreadClass}" data-key="${escapeHtml(item.key)}">
      <div class="drawer-item-top">
        <span class="drawer-kind">${escapeHtml(item.kind)}</span>
        <span class="drawer-severity ${severityClass}">${escapeHtml(item.severity)}</span>
      </div>
      <div class="drawer-title">${escapeHtml(item.title)}</div>
      <div class="drawer-message">${escapeHtml(item.message)}</div>
      <div class="drawer-meta">
        <span>${escapeHtml(targetText(item.target))}</span>
        <span>${escapeHtml(formatTime(item.createdAt))}</span>
      </div>
      <button class="drawer-read-btn" type="button" data-read-key="${escapeHtml(item.key)}">
        ${item.read ? 'Read' : 'Acknowledge'}
      </button>
    </article>
  `;
}

function renderSnapshot(snapshot) {
  const list = document.getElementById('alertList');
  const badge = document.getElementById('notificationBadge');
  const count = snapshot.stats.unreadAlerts;

  if (badge) {
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.hidden = count === 0;
  }

  if (!list) return;

  if (snapshot.loading && snapshot.items.length === 0) {
    list.innerHTML = '<div class="drawer-state">Loading alerts and events...</div>';
    return;
  }

  if (snapshot.error && snapshot.items.length === 0) {
    list.innerHTML = `<div class="drawer-state">Failed to load inbox: ${escapeHtml(snapshot.error)}</div>`;
    return;
  }

  const topItems = snapshot.items.slice(0, 30);
  if (topItems.length === 0) {
    list.innerHTML = '<div class="drawer-state">No alerts or events yet.</div>';
    return;
  }

  list.innerHTML = topItems.map(itemMarkup).join('');
}

export function renderDrawer() {
  return `
  <div class="drawer" id="drawer" inert role="dialog" aria-labelledby="drawerTitle" aria-hidden="true">
    <header class="drawer-header">
      <div>
        <strong id="drawerTitle">Events &amp; Alerts</strong>
        <span id="drawerSubtitle">Live operations inbox</span>
      </div>
      <button id="closeDrawer" class="drawer-close-btn" type="button" aria-label="Close alerts">
        <i data-lucide="x"></i>
      </button>
    </header>
    <div class="drawer-toolbar">
      <button id="drawerRefresh" type="button">
        <i data-lucide="refresh-cw"></i>
        <span>Refresh</span>
      </button>
      <a href="#/notifications" id="drawerOpenCenter">Open center</a>
    </div>
    <div class="drawer-list" id="alertList">
      <div class="drawer-state">Loading alerts and events...</div>
    </div>
  </div>`;
}

export async function openDrawer() {
  const drawer = document.getElementById('drawer');
  if (!drawer) return;

  drawer.classList.add('open');
  drawer.removeAttribute('inert');
  drawer.setAttribute('aria-hidden', 'false');
  drawer.querySelector('#closeDrawer')?.focus();
  await loadNotifications({ force: true });
}

export function closeDrawer() {
  const drawer = document.getElementById('drawer');
  if (!drawer) return;

  drawer.classList.remove('open');
  drawer.setAttribute('inert', '');
  drawer.setAttribute('aria-hidden', 'true');
  document.getElementById('openNotify')?.focus();
}

export function initDrawerBindings() {
  if (!unsubscribe) {
    unsubscribe = subscribeNotifications(renderSnapshot);
  }

  if (bindingsReady) return;
  bindingsReady = true;

  const notifyTab = document.getElementById('openNotify');
  notifyTab?.addEventListener('click', (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openDrawer();
  });

  document.addEventListener('click', (event) => {
    const readKey = event.target?.closest?.('[data-read-key]')?.dataset.readKey;
    if (readKey) {
      markNotificationRead(readKey);
      return;
    }

    if (event.target?.closest?.('#closeDrawer')) {
      closeDrawer();
      return;
    }

    if (event.target?.closest?.('#drawerRefresh')) {
      loadNotifications({ force: true });
    }
  });

  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeDrawer();
  });
}
