import { getAlerts, getEvents } from '../api.js';
import { socket } from '../socket.js';

const READ_KEY = 's5.notification.read.v1';
const MAX_ITEMS = 300;

const listeners = new Set();
let activeAlerts = [];
let events = [];
let loading = false;
let error = null;
let booted = false;
let socketsBound = false;
let readRecords = readStoredRecords();

function readStoredRecords() {
  try {
    const parsed = JSON.parse(localStorage.getItem(READ_KEY) || '[]');
    if (Array.isArray(parsed)) {
      const migratedAt = new Date().toISOString();
      return Object.fromEntries(parsed.filter(Boolean).map((key) => [key, migratedAt]));
    }
    if (parsed && typeof parsed === 'object') return parsed;
    return {};
  } catch {
    return {};
  }
}

function persistReadRecords() {
  localStorage.setItem(READ_KEY, JSON.stringify(readRecords));
}

function emit() {
  const snapshot = getNotificationSnapshot();
  listeners.forEach((listener) => listener(snapshot));
}

function toText(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  const text = String(value).trim();
  return text || fallback;
}

function normalizeSeverity(value, fallback = 'info') {
  const text = toText(value, fallback).toLowerCase();
  if (['critical', 'error', 'danger', 'high'].includes(text)) return 'critical';
  if (['warning', 'warn', 'medium'].includes(text)) return 'warning';
  return 'info';
}

function titleize(value) {
  return toText(value, 'Notification')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function dateValue(...values) {
  for (const value of values) {
    if (!value) continue;
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return new Date().toISOString();
}

function timestampMs(value) {
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

function targetFrom(raw = {}) {
  const scope = raw.scope || {};
  const details = raw.details || {};
  const meta = raw.meta || {};
  const target = raw.target || {};

  return {
    node_id: raw.node_id || target.node_id || details.node_id || scope.node_id || meta.node_id || null,
    eui64: raw.eui64 || raw.ftd_eui64 || target.eui64 || details.eui64 || details.ftd_eui64 || scope.eui64 || meta.eui64 || null,
    lantern_id: raw.lantern_id || target.lantern_id || details.lantern_id || scope.lantern_id || meta.lantern_id || null,
    otbr_id: raw.otbr_id || raw.parent_otbr_id || target.otbr_id || details.otbr_id || details.parent_otbr_id || scope.otbr_id || meta.otbr_id || null,
    group_id: raw.group_id || target.group_id || details.group_id || scope.group_id || meta.group_id || null,
  };
}

function targetLabel(target = {}) {
  return target.lantern_id || target.node_id || target.eui64 || target.otbr_id || target.group_id || '';
}

function inferEventSeverity(raw = {}) {
  const text = `${raw.severity || ''} ${raw.status || ''} ${raw.state || ''} ${raw.type || ''} ${raw.event || ''}`.toLowerCase();
  if (raw.alert_required || text.includes('critical') || text.includes('alarm') || text.includes('fault')) return 'critical';
  if (text.includes('warn') || text.includes('fail') || text.includes('offline') || text.includes('detach')) return 'warning';
  return 'info';
}

function stableId(kind, raw = {}, source = '') {
  if (kind === 'alert' && raw.alert_key) return `alert:${raw.alert_key}`;
  if (raw.id !== null && raw.id !== undefined) return `${kind}:${raw.id}`;

  const target = targetFrom(raw);
  const type = raw.type || raw.event || raw.category || 'notification';
  const createdAt = raw.createdAt || raw.ts || raw.timestamp || raw.received_at || raw.server_received_at || raw.last_seen_at || raw.last_seenAt || '';
  return `${kind}:${type}:${targetLabel(target) || source}:${createdAt || JSON.stringify(raw).slice(0, 80)}`;
}

function isBackendAcknowledged(raw = {}) {
  return raw.status === 'acknowledged' || Boolean(raw.acknowledged_at);
}

function alertReadAt(raw = {}, fallback = null) {
  return dateValue(raw.last_seen_at, raw.lastSeenAt, raw.updatedAt, raw.updated_at, raw.createdAt, raw.created_at, fallback);
}

function isLocallyRead(key, alertTimestamp) {
  const readAt = readRecords[key];
  if (!readAt) return false;
  return timestampMs(readAt) >= timestampMs(alertTimestamp);
}

function isAlertRead(key, raw = {}, alertTimestamp = null) {
  if (raw.status === 'resolved' || isBackendAcknowledged(raw)) return true;
  return isLocallyRead(key, alertTimestamp || alertReadAt(raw));
}

function normalizeAlert(raw = {}, source = 'api') {
  const createdAt = dateValue(raw.last_seen_at, raw.last_seenAt, raw.createdAt, raw.created_at, raw.ts, raw.timestamp, raw.received_at, raw.server_received_at);
  const severity = normalizeSeverity(raw.severity || raw.sev || inferEventSeverity(raw));
  const type = toText(raw.type || raw.event, 'alert');
  const key = stableId('alert', { ...raw, createdAt }, source);
  const lastSeenAt = raw.last_seen_at || raw.lastSeenAt || createdAt;
  const alertTimestamp = alertReadAt(raw, createdAt);

  return {
    key,
    id: raw.id ?? null,
    alert_key: raw.alert_key || null,
    kind: 'alert',
    status: raw.status || 'active',
    severity,
    type,
    event: raw.event || type,
    event_code: raw.event_code || null,
    event_name: raw.event_name || null,
    state: raw.state || null,
    alarm: raw.alarm,
    count: raw.count ?? null,
    acknowledged_at: raw.acknowledged_at || raw.acknowledgedAt || null,
    first_seen_at: raw.first_seen_at || raw.firstSeenAt || null,
    last_seen_at: lastSeenAt,
    resolved_at: raw.resolved_at || raw.resolvedAt || null,
    is_unread: Boolean(raw.is_unread),
    title: toText(raw.title || raw.event_name || raw.event_code, titleize(type)),
    message: toText(raw.message || raw.title || raw.event_name || raw.reason, titleize(type)),
    target: targetFrom(raw),
    source,
    createdAt,
    raw,
    read: isAlertRead(key, raw, alertTimestamp),
  };
}

function normalizeEvent(raw = {}, source = 'api') {
  const details = raw.details || {};
  const merged = { ...details, ...raw };
  const createdAt = dateValue(raw.createdAt, raw.created_at, raw.ts, raw.timestamp, raw.received_at, raw.server_received_at, details.ts);
  const type = toText(raw.type || raw.event || details.type || details.event, 'event');

  return {
    key: stableId('event', { ...merged, createdAt }, source),
    id: raw.id ?? null,
    kind: 'event',
    severity: normalizeSeverity(raw.severity || details.severity || inferEventSeverity(merged)),
    type,
    event: raw.event || details.event || type,
    event_code: raw.event_code || details.event_code || null,
    event_name: raw.event_name || details.event_name || null,
    state: raw.state || details.state || null,
    title: toText(raw.title || details.title || raw.event_name || raw.event_code, titleize(type)),
    message: toText(raw.message || details.message || raw.reason || details.reason || raw.event_name || details.event_name, titleize(type)),
    target: targetFrom(merged),
    source: raw.source || details.source || source,
    createdAt,
    raw,
    read: true,
  };
}

function sortNewest(items) {
  return [...items].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

function upsertByKey(list, item) {
  const byKey = new Map(list.map((entry) => [entry.key, entry]));
  const existing = byKey.get(item.key);
  byKey.set(item.key, existing ? { ...existing, ...item } : item);
  return sortNewest([...byKey.values()]).slice(0, MAX_ITEMS);
}

function replaceAlerts(nextAlerts = []) {
  activeAlerts = sortNewest(nextAlerts.filter((item) => item.status !== 'resolved')).slice(0, MAX_ITEMS);
}

function replaceEvents(nextEvents = []) {
  events = sortNewest(nextEvents).slice(0, MAX_ITEMS);
}

function applyAlertUpdate(raw, source) {
  const alert = normalizeAlert(raw, source);
  if (alert.status === 'resolved') {
    activeAlerts = activeAlerts.filter((item) => item.key !== alert.key);
    return;
  }
  activeAlerts = upsertByKey(activeAlerts, alert);
}

function applyAlertResolved(raw, source) {
  const alert = normalizeAlert({ ...raw, status: 'resolved' }, source);
  activeAlerts = activeAlerts.filter((item) => item.key !== alert.key);
}

function applyEventUpdate(raw, source) {
  events = upsertByKey(events, normalizeEvent(raw, source));
}

function bindSockets() {
  if (socketsBound || !socket?.on) return;
  socketsBound = true;

  socket.on('device_alert_update', (payload) => {
    applyAlertUpdate(payload, 'device_alert_update');
    emit();
  });

  socket.on('device_alert_resolved', (payload) => {
    applyAlertResolved(payload, 'device_alert_resolved');
    emit();
  });

  socket.on('device_event_update', (payload) => {
    applyEventUpdate(payload, 'device_event_update');
    emit();
  });

  socket.on('snode_tilt_alarm_update', (payload) => {
    applyEventUpdate(payload, 'snode_tilt_alarm_update');
    emit();
  });

  socket.on('commission_status_update', (payload) => {
    applyEventUpdate(payload, 'commission_status_update');
    emit();
  });
}

export async function loadNotifications({ force = false } = {}) {
  if (loading) return getNotificationSnapshot();
  if (booted && !force) return getNotificationSnapshot();

  loading = true;
  error = null;
  emit();

  try {
    const [alerts, eventRows] = await Promise.all([getAlerts(), getEvents()]);
    replaceAlerts(Array.isArray(alerts) ? alerts.map((alert) => normalizeAlert(alert, 'api')) : []);
    replaceEvents(Array.isArray(eventRows) ? eventRows.map((event) => normalizeEvent(event, 'api')) : []);
    booted = true;
  } catch (err) {
    error = err?.message || 'Failed to load notifications';
  } finally {
    loading = false;
    bindSockets();
    emit();
  }

  return getNotificationSnapshot();
}

export function subscribeNotifications(listener) {
  listeners.add(listener);
  listener(getNotificationSnapshot());
  loadNotifications();

  return () => {
    listeners.delete(listener);
  };
}

export function markNotificationRead(key) {
  if (!key) return;
  const alert = activeAlerts.find((item) => item.key === key);
  readRecords[key] = alertReadAt(alert || {}, new Date().toISOString());
  persistReadRecords();
  activeAlerts = activeAlerts.map((item) => item.key === key ? { ...item, read: true } : item);
  emit();
}

export function markNotificationsRead(keys = []) {
  const now = new Date().toISOString();
  keys.filter(Boolean).forEach((key) => {
    const alert = activeAlerts.find((item) => item.key === key);
    readRecords[key] = alertReadAt(alert || {}, now);
  });
  persistReadRecords();
  activeAlerts = activeAlerts.map((item) => ({ ...item, read: isAlertRead(item.key, item, alertReadAt(item)) }));
  emit();
}

export function clearNotificationReadState() {
  readRecords = {};
  persistReadRecords();
  activeAlerts = activeAlerts.map((item) => ({ ...item, read: isBackendAcknowledged(item.raw) }));
  emit();
}

export function getNotificationSnapshot() {
  const visibleAlerts = activeAlerts
    .filter((item) => item.status !== 'resolved')
    .map((item) => ({
      ...item,
      read: isAlertRead(item.key, item, alertReadAt(item)),
    }));

  const viewEvents = events.map((item) => ({ ...item, read: true }));
  const items = sortNewest([...visibleAlerts, ...viewEvents]).slice(0, MAX_ITEMS);
  const unreadAlerts = visibleAlerts.filter((item) => item.status === 'active' && !item.read).length;

  return {
    activeAlerts: visibleAlerts,
    events: viewEvents,
    items,
    loading,
    error,
    stats: {
      total: items.length,
      unreadAlerts,
      alerts: visibleAlerts.length,
      events: viewEvents.length,
      critical: visibleAlerts.filter((item) => item.severity === 'critical').length,
      warning: visibleAlerts.filter((item) => item.severity === 'warning').length,
      latest: items[0] || null,
    },
  };
}
