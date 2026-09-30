import { getLanternOverview, getTimeProfilePopupSummary } from '../../api.js';
import { getApiBase } from '../../config.js';
import {
  fetchResolvedActiveProfile,
  getHeartbeatActiveProfile,
} from '../../utils/time-profile-popup.js';
import {
  deriveLanternOverviewMetrics,
  escapeHtml,
  fmtDateTime,
  fmtDuration,
  fmtNumber,
  fmtPercent,
  fmtTimeOnly,
  freshnessLabel,
  isDisplayIncident,
  normalizeLanternId,
  normalizeOverviewPayload,
  operationWindowText,
  REFRESH_MS,
  safeClass,
} from './metrics.js';
import {
  cleanupLanternOverviewMap,
  focusLanternOverviewLngLat,
  focusLanternOverviewParlimen,
  highlightJalan,
  highlightLantern,
  mountLanternOverviewMap,
  setLanternOverviewViewMode,
  updateLanternOverviewMap,
} from './map.js';

const PARLIMEN_GEOJSON_URL = '/assets/data/geojson/kuala-lumpur-parlimen.geojson';
const API_BASE = getApiBase();

let refreshTimer = null;
let refreshInFlight = false;
let currentPayload = null;
let currentMetrics = null;
let lastSuccessfulRefreshAt = null;
let selectedParlimen = '';
let selectedJalan = '';
let parlimenFilterActive = false;
let profileRequestToken = 0;

function resetOverviewSelectionState() {
  selectedParlimen = '';
  selectedJalan = '';
  parlimenFilterActive = false;
  profileRequestToken += 1;
  highlightJalan('');
  highlightLantern('');
  focusLanternOverviewParlimen('');
  document.querySelectorAll('[data-parlimen-filter]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.parlimenFilter === 'all');
  });
}

function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function setKpi(key, value, note) {
  const valueEl = document.querySelector(`[data-lantern-overview-kpi="${key}"]`);
  if (valueEl) valueEl.textContent = value;
  const noteEl = document.querySelector(`[data-lantern-overview-kpi-note="${key}"]`);
  if (noteEl) noteEl.textContent = note || '';
}

function setStateTotal(key, value) {
  const el = document.querySelector(`[data-lantern-overview-state="${key}"]`);
  if (el) el.textContent = fmtNumber(value);
}

function renderStatusStrip(summary = {}, metrics = {}) {
  const lastUpdated = summary.last_updated || summary.updated_at || summary.updatedAt;
  const lastUpdatedText = lastUpdated
    ? `${fmtTimeOnly(lastUpdated)} | ${fmtDuration(metrics.lastUpdatedAge)}`
    : '--';

  setText('lo-last-updated', lastUpdatedText);
  setText('lo-operation-window', metrics.operationText || operationWindowText());
  setText('lo-data-freshness', `${freshnessLabel(metrics.dataFreshness)} | ${fmtPercent(metrics.dataHealthPercent)}`);
  setText('lo-active-alerts', fmtNumber(metrics.activeAlerts));

  const operation = document.getElementById('lo-operation-window');
  operation?.classList.toggle('is-active', Boolean(metrics.isNight));

  const freshness = document.getElementById('lo-data-freshness');
  freshness?.setAttribute('data-freshness', metrics.dataFreshness || 'unknown');
}

function renderKpis(metrics = {}) {
  setKpi('total', fmtNumber(metrics.total), metrics.total ? 'Lantern inventory' : 'No lantern data');
  setKpi('expected', fmtNumber(metrics.expected), metrics.isNight ? 'Night target' : 'Outside operation');
  setKpi('active', fmtNumber(metrics.active), metrics.expected > 0 ? `${fmtPercent(metrics.activeRatioPercent)} of expected` : '--');
  setKpi('blackout', fmtNumber(metrics.blackout), metrics.blackout > 0 ? 'Critical lanterns' : 'Clear');
  setKpi('offline', fmtNumber(metrics.offline), `${fmtPercent(metrics.offlinePercent)} of lanterns | >=1h`);
  setKpi('availability', fmtPercent(metrics.availabilityPercent), metrics.availabilityPercent >= 95 ? 'Excellent' : 'Review');

  const root = document.querySelector('.lantern-overview-page');
  root?.classList.toggle('is-day-mode', !metrics.isNight);
  root?.classList.toggle('is-night-mode', Boolean(metrics.isNight));

  document.querySelectorAll('.lo-kpi.is-night-only').forEach((card) => {
    card.classList.toggle('is-muted', !metrics.isNight);
  });
}

function renderStateTotals(metrics = {}) {
  setStateTotal('on', metrics.on || 0);
  setStateTotal('off', metrics.off || 0);
  setStateTotal('dim', metrics.dim || 0);
  setStateTotal('faulty', metrics.faulty || 0);
  setStateTotal('power_loss', metrics.powerLoss || 0);
  setStateTotal('blackout', metrics.blackout || 0);
  setText('lo-status-total', `${fmtNumber(metrics.total || 0)} Lanterns`);
}

function renderPriorityAlert(metrics = {}) {
  const target = document.getElementById('lo-priority-alert');
  const severity = document.getElementById('lo-priority-severity');
  if (!target) return;

  const item = metrics.priorityIncident || {};
  const type = safeClass(item.type || 'normal');
  if (severity) severity.textContent = type === 'normal' ? 'Normal' : type.replace(/_/g, ' ');

  target.innerHTML = `
    <button class="lo-priority-card-inner ${type}" type="button" ${item.lat && item.lng ? `data-lat="${escapeHtml(item.lat)}" data-lng="${escapeHtml(item.lng)}"` : ''}>
      <span class="lo-priority-icon"><i data-lucide="${type === 'normal' ? 'check' : type === 'day' ? 'moon' : 'triangle-alert'}"></i></span>
      <span class="lo-priority-content">
        <strong>${escapeHtml(item.title || 'Priority Alert')}</strong>
        <em>${escapeHtml(item.subtitle || '')}</em>
        <small>${escapeHtml(item.message || '')}</small>
        <b>${escapeHtml(item.action || 'Inspect on map')}</b>
      </span>
    </button>
  `;
}

function normalizeKey(value = '') {
  return String(value ?? '').trim().toUpperCase();
}

function resolvePointJalan(point = {}) {
  return String(point.jalan || point.zone_name || point.group_id || point.road || point.street || 'Unknown').trim() || 'Unknown';
}

function resolveZoneJalan(zone = {}) {
  return String(zone.jalan || zone.zone_name || zone.group_id || 'Unknown').trim() || 'Unknown';
}

function getOverviewPoints() {
  return currentPayload?.points || currentPayload?.lantern_light_points || currentPayload?.heatmap_points || [];
}

function pointMatchesSelection(point = {}, { parlimen = selectedParlimen, jalan = selectedJalan } = {}) {
  const pointParlimen = normalizeKey(point.parlimen || 'Unknown');
  const pointJalan = normalizeKey(resolvePointJalan(point));
  if (parlimenFilterActive && parlimen && pointParlimen !== normalizeKey(parlimen)) return false;
  if (jalan && pointJalan !== normalizeKey(jalan)) return false;
  return true;
}

function getLanternsForJalan(jalan, parlimen = selectedParlimen) {
  return getOverviewPoints()
    .filter((point) => pointMatchesSelection(point, { parlimen, jalan }))
    .sort((a, b) =>
      String(a.lantern_id || '').localeCompare(String(b.lantern_id || '')) ||
      String(a.node_id || '').localeCompare(String(b.node_id || ''))
    );
}

function zoneSort(a, b) {
  const affectedA = Number(a.blackout || 0) + Number(a.power_loss || 0) + Number(a.faulty || 0);
  const affectedB = Number(b.blackout || 0) + Number(b.power_loss || 0) + Number(b.faulty || 0);
  return Number(b.blackout || 0) - Number(a.blackout || 0) ||
    Number(b.power_loss || 0) - Number(a.power_loss || 0) ||
    Number(b.faulty || 0) - Number(a.faulty || 0) ||
    affectedB - affectedA ||
    Number(b.total || 0) - Number(a.total || 0) ||
    resolveZoneJalan(a).localeCompare(resolveZoneJalan(b));
}

function jalanSort(a, b) {
  return resolveZoneJalan(a).localeCompare(resolveZoneJalan(b)) ||
    String(a.parlimen || '').localeCompare(String(b.parlimen || ''));
}

function centerFromTotals(row = {}) {
  const coordCount = Number(row.coord_count || row.coordCount || 0);
  const latSum = Number(row.lat_sum || row.latSum || 0);
  const lngSum = Number(row.lon_sum ?? row.lng_sum ?? row.lngSum ?? row.lonSum ?? 0);

  if (coordCount > 0 && Number.isFinite(latSum) && Number.isFinite(lngSum)) {
    return { lat: latSum / coordCount, lng: lngSum / coordCount };
  }

  return {
    lat: row.center?.lat ?? '',
    lng: row.center?.lng ?? row.center?.lon ?? '',
  };
}

function buildJalanRowsForPanel(zones = []) {
  const scopedZones = [...zones]
    .filter((zone) => !parlimenFilterActive || !selectedParlimen || normalizeKey(zone.parlimen || 'Unknown') === normalizeKey(selectedParlimen));

  if (parlimenFilterActive) return scopedZones.sort(jalanSort);

  const byJalan = new Map();
  scopedZones.forEach((zone) => {
    const zoneName = resolveZoneJalan(zone);
    const key = normalizeKey(zoneName);
    if (!key) return;

    if (!byJalan.has(key)) {
      byJalan.set(key, {
        ...zone,
        zone_name: zoneName,
        jalan: zoneName,
        parlimen: '',
        total: 0,
        active: 0,
        on: 0,
        off: 0,
        offline: 0,
        blackout: 0,
        power_loss: 0,
        dim: 0,
        faulty: 0,
        under_observation: 0,
        lat_sum: 0,
        lon_sum: 0,
        coord_count: 0,
        center: { lat: '', lng: '' },
      });
    }

    const row = byJalan.get(key);
    ['total', 'active', 'on', 'off', 'offline', 'blackout', 'power_loss', 'dim', 'faulty', 'under_observation'].forEach((field) => {
      row[field] = Number(row[field] || 0) + Number(zone[field] || 0);
    });

    const center = centerFromTotals(zone);
    const lat = Number(center.lat);
    const lng = Number(center.lng ?? center.lon);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      row.lat_sum += lat;
      row.lon_sum += lng;
      row.coord_count += 1;
      row.center = {
        lat: row.lat_sum / row.coord_count,
        lng: row.lon_sum / row.coord_count,
      };
    }
  });

  return [...byJalan.values()].sort(jalanSort);
}

function renderZones(zones = []) {
  const target = document.getElementById('lo-zone-list');
  const count = document.getElementById('lo-zone-count');
  const rankedZones = [...zones]
    .filter((zone) => !parlimenFilterActive || !selectedParlimen || normalizeKey(zone.parlimen || 'Unknown') === normalizeKey(selectedParlimen))
    .filter((zone) => Number(zone.blackout || 0) + Number(zone.power_loss || 0) + Number(zone.faulty || 0) > 0)
    .sort(zoneSort);

  if (count) count.textContent = fmtNumber(rankedZones.length);
  if (!target) return;

  if (!rankedZones.length) {
    target.innerHTML = `<div class="lo-empty compact">${selectedParlimen ? 'No affected Jalan for selected parlimen.' : 'No affected zones.'}</div>`;
    return;
  }

  target.innerHTML = rankedZones.slice(0, selectedParlimen ? 50 : 10).map((zone, index) => {
    const blackout = Number(zone.blackout || 0);
    const powerLoss = Number(zone.power_loss || 0);
    const faulty = Number(zone.faulty || 0);
    const incidentTotal = blackout + powerLoss + faulty;
    const lat = zone.center?.lat ?? '';
    const lng = zone.center?.lng ?? zone.center?.lon ?? '';
    const zoneName = resolveZoneJalan(zone);
    const meta = [
      zone.parlimen && zone.parlimen !== zoneName ? zone.parlimen : '',
      `${fmtNumber(blackout)} blackout`,
      `${fmtNumber(powerLoss)} power loss`,
      `${fmtNumber(faulty)} fault`,
      `${fmtNumber(zone.total || 0)} lantern`,
    ].filter(Boolean).join(' | ');
    const statusClass = blackout > 0 ? 'blackout' : powerLoss > 0 ? 'power_loss' : faulty > 0 ? 'faulty' : 'normal';
    return `
      <button class="lo-zone-row ${statusClass} ${normalizeKey(selectedJalan) === normalizeKey(zoneName) ? 'is-active' : ''}" type="button" data-jalan-select="${escapeHtml(zoneName)}" data-lat="${escapeHtml(lat)}" data-lng="${escapeHtml(lng)}">
        <span class="lo-rank">${index + 1}</span>
        <span class="lo-row-main">
          <strong>${escapeHtml(zoneName)}</strong>
          <small>${escapeHtml(meta)}</small>
        </span>
        <span class="lo-row-metric">${fmtNumber(incidentTotal)}<small>affected</small></span>
      </button>
    `;
  }).join('');
}

function renderJalanList(zones = []) {
  const target = document.getElementById('lo-jalan-list');
  const count = document.getElementById('lo-jalan-count');

  if (!parlimenFilterActive) {
    if (count) count.textContent = '0';
    if (target) target.innerHTML = '<div class="lo-empty compact">Select a Parlimen to view Jalan.</div>';
    return;
  }

  const jalanRows = buildJalanRowsForPanel(zones);

  if (count) count.textContent = fmtNumber(jalanRows.length);
  if (!target) return;

  if (!jalanRows.length) {
    target.innerHTML = `<div class="lo-empty compact">${selectedParlimen ? 'No Jalan found for selected parlimen.' : 'No Jalan found.'}</div>`;
    return;
  }

  target.innerHTML = jalanRows.slice(0, selectedParlimen ? 80 : 30).map((zone) => {
    const zoneName = resolveZoneJalan(zone);
    const blackout = Number(zone.blackout || 0);
    const powerLoss = Number(zone.power_loss || 0);
    const faulty = Number(zone.faulty || 0);
    const center = centerFromTotals(zone);
    const lat = center.lat ?? '';
    const lng = center.lng ?? center.lon ?? '';
    const meta = [
      parlimenFilterActive && zone.parlimen && zone.parlimen !== zoneName ? zone.parlimen : '',
      `${fmtNumber(zone.total || 0)} lantern`,
      blackout || powerLoss || faulty ? `${fmtNumber(blackout + powerLoss + faulty)} affected` : 'normal',
    ].filter(Boolean).join(' | ');
    return `
      <button class="lo-zone-row jalan ${normalizeKey(selectedJalan) === normalizeKey(zoneName) ? 'is-active' : ''}" type="button" data-jalan-select="${escapeHtml(zoneName)}" data-lat="${escapeHtml(lat)}" data-lng="${escapeHtml(lng)}">
        <span class="lo-rank"><i data-lucide="route"></i></span>
        <span class="lo-row-main">
          <strong>${escapeHtml(zoneName)}</strong>
          <small>${escapeHtml(meta)}</small>
        </span>
        <span class="lo-row-metric">${fmtNumber(zone.total || 0)}<small>lanterns</small></span>
      </button>
    `;
  }).join('');
}

function renderIncidents(incidents = [], metrics = {}) {
  const target = document.getElementById('lo-incident-list');
  const displayIncidents = (Array.isArray(incidents) ? incidents : []).filter(isDisplayIncident);
  const incidentCount = document.getElementById('lo-incident-count');
  if (incidentCount) incidentCount.textContent = fmtNumber(displayIncidents.length);
  if (!target) return;

  if (!displayIncidents.length) {
    target.innerHTML = `
      <div class="lo-empty-state">
        <i data-lucide="circle-check"></i>
        <strong>${metrics?.isNight ? 'No live incidents' : 'No blackout incidents'}</strong>
        <small>${metrics?.isNight ? 'Lantern light operation is clear.' : 'Outside operation window.'}</small>
      </div>
    `;
    return;
  }

  target.innerHTML = displayIncidents.slice(0, 7).map((item) => {
    const lanternId = normalizeLanternId(item.lantern_id ?? item.lanternId ?? item.lanternID);
    const title = item.title || lanternId || item.zone || 'Incident';
    const lat = item.lat ?? '';
    const lng = item.lng ?? item.lon ?? '';

    return `
      <button class="lo-incident-row ${safeClass(item.type)}" type="button" data-lat="${escapeHtml(lat)}" data-lng="${escapeHtml(lng)}">
        <span class="lo-pill">${escapeHtml(String(item.type || 'incident').replace(/_/g, ' '))}</span>
        <span class="lo-row-main">
          <strong>${escapeHtml(title)}</strong>
          <small>${escapeHtml(item.jalan || item.zone || item.parlimen || 'Unknown')} | ${fmtNumber(item.count)} affected | ${fmtNumber(item.duration_minutes)} min</small>
        </span>
      </button>
    `;
  }).join('');
}

function parlimenShortName(name = '') {
  const text = String(name || '').trim();
  if (!text) return '--';
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 1) return words[0].slice(0, 3).toUpperCase();
  return words.slice(0, 2).map((word) => word[0]).join('').toUpperCase();
}

async function renderParlimenList() {
  const target = document.getElementById('lo-parlimen-list');
  if (!target) return;
  target.innerHTML = '<span class="lo-parlimen-loading">...</span>';

  try {
    const res = await fetch(PARLIMEN_GEOJSON_URL, { cache: 'force-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const names = [...new Set((data.features || [])
      .map((feature) => feature.properties?.Parliament || feature.properties?.parlimen || feature.properties?.name)
      .filter(Boolean))]
      .sort((a, b) => String(a).localeCompare(String(b)));

    target.innerHTML = names.map((name) => `
      <button type="button" class="lo-parlimen-action" data-parlimen-filter="${escapeHtml(name)}" title="${escapeHtml(name)}" aria-label="${escapeHtml(name)}">
        <span>${escapeHtml(parlimenShortName(name))}</span>
      </button>
    `).join('');
    resetOverviewSelectionState();
  } catch (err) {
    console.warn('[LanternOverview] parlimen list failed:', err.message);
    target.innerHTML = '<span class="lo-parlimen-loading">--</span>';
  }
}

function openBottomSheet(html) {
  const target = document.getElementById('lo-bottom-popup');
  if (!target) return;
  target.innerHTML = html;
  target.setAttribute('aria-hidden', 'false');
  target.classList.add('is-open');
  window.lucide?.createIcons?.({ width: 16, height: 16 });
}

function closeBottomSheet() {
  const target = document.getElementById('lo-bottom-popup');
  if (!target) return;
  profileRequestToken += 1;
  highlightLantern('');
  target.innerHTML = '';
  target.setAttribute('aria-hidden', 'true');
  target.classList.remove('is-open');
}

function pointFromSelection(selection) {
  const props = selection?.properties || selection || {};
  const lanternId = normalizeLanternId(props.lantern_id ?? props.lanternId ?? props.lanternID);
  const existing = getOverviewPoints().find((point) => normalizeLanternId(point.lantern_id) === lanternId);
  return existing || props;
}

function firstValue(...values) {
  return values.find((value) => value !== null && value !== undefined && value !== '');
}

function fmtMeasurement(value, unit = '', decimals = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '--';
  return `${n.toFixed(decimals)}${unit}`;
}

function statusLabel(value) {
  return String(value || 'unknown').replace(/_/g, ' ');
}

function profileStageLabel(key = '') {
  return ({ t_on: 'ON', t1: 'T1', t2: 'T2', t3: 'T3', t4: 'T4', t5: 'T5', t_off: 'OFF' }[key]) || String(key).toUpperCase();
}

function formatProfileTime(stage = {}) {
  const hour = Number(stage.h ?? stage.hour ?? stage.hours);
  const minute = Number(stage.m ?? stage.minute ?? stage.minutes ?? 0);
  if (!Number.isFinite(hour)) return '--';
  return `${String(hour).padStart(2, '0')}:${String(Number.isFinite(minute) ? minute : 0).padStart(2, '0')}`;
}

function formatProfileBrightness(stage = {}) {
  const dim = firstValue(stage.d, stage.dim, stage.brightness, stage.level);
  const n = Number(dim);
  return Number.isFinite(n) ? `${n}%` : '--';
}

function isProfileStageEnabled(key, stage = {}) {
  if (key === 't_on' || key === 't_off') return true;
  if (stage.en === undefined || stage.en === null) return true;
  return stage.en === true ||
    stage.en === 1 ||
    stage.en === '1' ||
    String(stage.en).trim().toLowerCase() === 'true';
}

function formatExpectedBrightness(summary = {}) {
  const raw = firstValue(summary.expected_brightness, summary.brightness, summary.dim);
  const n = Number(raw);
  return Number.isFinite(n) ? `${n}%` : '--';
}

function renderProfileSummary(profileSummary) {
  if (!profileSummary?.ok || !profileSummary.profile) {
    return `
      <section class="lo-profile-card lo-profile-empty">
        <div class="lo-section-title"><span>Active Timetable</span><strong>--</strong></div>
        <div class="lo-empty compact">No active timetable found.</div>
      </section>
    `;
  }

  const profile = profileSummary.profile || {};
  const stages = ['t_on', 't1', 't2', 't3', 't4', 't5', 't_off']
    .filter((key) => profile[key])
    .map((key) => {
      const enabled = isProfileStageEnabled(key, profile[key]);
      return `
      <span class="lo-timetable-stage ${enabled ? 'is-enabled' : 'is-disabled'}">
        <b>${escapeHtml(profileStageLabel(key))}</b>
        <strong>${escapeHtml(formatProfileTime(profile[key]))}</strong>
        <em>${escapeHtml(formatProfileBrightness(profile[key]))}</em>
      </span>
    `;
    }).join('');

  return `
    <section class="lo-profile-card">
      <div class="lo-section-title">
        <span>Active Timetable</span>
        <strong>${escapeHtml(profileSummary.profile_source || 'profile')}</strong>
      </div>
      <div class="lo-profile-summary">
        <span><b>Active Profile</b><strong>P${escapeHtml(profileSummary.active_profile ?? '--')}</strong></span>
        <span><b>Expected Now</b><strong>${escapeHtml(formatExpectedBrightness(profileSummary))}</strong></span>
        <!-- <span><b>Source</b><strong>${escapeHtml(profileSummary.profile_source_id || '--')}</strong></span> -->
      </div>
      <div class="lo-timetable-grid">${stages || '<div class="lo-empty compact">No active timetable found.</div>'}</div>
    </section>
  `;
}

function renderLanternListForJalan(jalan) {
  const lanterns = getLanternsForJalan(jalan);
  selectedJalan = jalan || '';

  if (!lanterns.length) {
    openBottomSheet(`
      <div class="lo-bottom-popup-card lo-bottom-popup-card-wide">
        <button type="button" class="lo-bottom-popup-close" data-popup-close aria-label="Close lantern list"><i data-lucide="x"></i></button>
        <div class="lo-bottom-popup-head">
          <span class="lo-popup-status normal">Jalan</span>
          <strong>${escapeHtml(jalan || 'Jalan')}</strong>
          <small>${escapeHtml(selectedParlimen || 'All Parlimen')}</small>
        </div>
        <div class="lo-empty compact">No lantern found for this Jalan.</div>
      </div>
    `);
    return;
  }

  const counts = lanterns.reduce((acc, point) => {
    const status = safeClass(point.current_state || point.status || 'unknown');
    acc[status] = (acc[status] || 0) + 1;
    return acc;
  }, {});

  openBottomSheet(`
    <div class="lo-bottom-popup-card lo-bottom-popup-card-wide lo-lantern-list-card">
      <button type="button" class="lo-bottom-popup-close" data-popup-close aria-label="Close lantern list"><i data-lucide="x"></i></button>
      <div class="lo-bottom-popup-head">
        <span class="lo-popup-status normal">Jalan</span>
        <strong>${escapeHtml(jalan || 'Jalan')}</strong>
        <small>${escapeHtml(selectedParlimen || 'All Parlimen')} | ${fmtNumber(lanterns.length)} lanterns</small>
        <div class="lo-mini-counts">
          <span>${fmtNumber(counts.on || 0)} ON</span>
          <span>${fmtNumber(counts.off || 0)} OFF</span>
          <span>${fmtNumber(counts.dim || 0)} DIM</span>
          <span>${fmtNumber(counts.blackout || 0)} BLACKOUT</span>
          <span>${fmtNumber(counts.power_loss || 0)} POWER LOSS</span>
        </div>
      </div>
      <div class="lo-lantern-list">
        ${lanterns.map((point) => {
          const status = safeClass(point.current_state || point.status || 'unknown');
          const heartbeatAge = point.heartbeat_age_seconds != null
            ? fmtDuration(point.heartbeat_age_seconds)
            : fmtDuration(point.last_seen ? Math.max(0, Math.floor((Date.now() - new Date(point.last_seen).getTime()) / 1000)) : null);
          return `
            <button type="button" class="lo-lantern-row ${status}" data-lantern-detail="${escapeHtml(point.lantern_id)}">
              <span class="lo-popup-status ${status}">${escapeHtml(statusLabel(status))}</span>
              <span class="lo-row-main">
                <strong>${escapeHtml(point.lantern_id || 'Lantern')}</strong>
                <small>${escapeHtml(point.node_id || '--')} | ${escapeHtml(point.group_id || '--')} | ${escapeHtml(heartbeatAge)}</small>
              </span>
              <span class="lo-row-metric">${fmtNumber(point.brightness)}%<small>brightness</small></span>
            </button>
          `;
        }).join('')}
      </div>
    </div>
  `);
}

function renderLanternDetail(point, profileSummary = null, { loadingProfile = false } = {}) {
  const targetPoint = pointFromSelection(point);
  const status = safeClass(targetPoint.status || targetPoint.current_state || 'unknown');
  const heartbeatAge = targetPoint.heartbeat_age_seconds != null
    ? fmtDuration(targetPoint.heartbeat_age_seconds)
    : fmtDuration(targetPoint.last_seen ? Math.max(0, Math.floor((Date.now() - new Date(targetPoint.last_seen).getTime()) / 1000)) : null);
  const profile = firstValue(profileSummary?.active_profile, targetPoint.active_profile, targetPoint.auto_profile, '--');
  const profileHtml = loadingProfile
    ? `
      <section class="lo-profile-card">
        <div class="lo-section-title"><span>Active Timetable</span><strong>Loading</strong></div>
        <div class="lo-empty compact">Loading active timetable...</div>
      </section>
    `
    : renderProfileSummary(profileSummary);

  openBottomSheet(`
    <div class="lo-bottom-popup-card lo-bottom-popup-card-wide ${status}" data-bottom-lantern-id="${escapeHtml(targetPoint.lantern_id || '')}">
      <button type="button" class="lo-bottom-popup-close" data-popup-close aria-label="Close lantern details"><i data-lucide="x"></i></button>
      <div class="lo-bottom-popup-head">
        <span class="lo-popup-status ${status}">${escapeHtml(statusLabel(status))}</span>
        <strong>${escapeHtml(targetPoint.lantern_id || 'Lantern')}</strong>
        <small>${escapeHtml(resolvePointJalan(targetPoint))} | ${escapeHtml(targetPoint.parlimen || 'Unknown')}</small>
        ${selectedJalan ? `<button type="button" class="lo-back-link" data-jalan-select="${escapeHtml(selectedJalan)}"><i data-lucide="list"></i><span>Lantern List</span></button>` : ''}
      </div>
      <div class="lo-bottom-detail">
        <div class="lo-bottom-popup-grid">
          <span><b>Voltage</b><strong>${fmtMeasurement(targetPoint.vrms, 'V')}</strong></span>
          <span><b>Current</b><strong>${fmtMeasurement(targetPoint.irms, 'A', 3)}</strong></span>
          <span><b>Power</b><strong>${fmtMeasurement(firstValue(targetPoint.power, targetPoint.pwr), 'W')}</strong></span>
          <span><b>Power Factor</b><strong>${fmtMeasurement(targetPoint.pf, '', 3)}</strong></span>
          <span><b>Brightness</b><strong>${fmtNumber(targetPoint.brightness)}%</strong></span>
          <span><b>Availability</b><strong>${escapeHtml(targetPoint.availability_status || '--')}</strong></span>
          <span><b>Fault</b><strong>${escapeHtml(targetPoint.lantern_fault_code || 'None')} ${escapeHtml(targetPoint.lantern_fault_label || '')}</strong></span>
          <span><b>Fault Status</b><strong>${escapeHtml(targetPoint.lantern_fault_status || 'NORMAL')}</strong></span>
          <span><b>Expected State</b><strong>${escapeHtml(targetPoint.expected_state || (targetPoint.expected_on ? 'ON' : 'OFF'))}</strong></span>
          <span><b>Expected PWM</b><strong>${targetPoint.expected_pwm == null ? '--' : `${fmtNumber(targetPoint.expected_pwm)}%`}</strong></span>
          <span><b>Actual State</b><strong>${escapeHtml(targetPoint.actual_state || '--')}</strong></span>
          <span><b>Fault Reason</b><strong>${escapeHtml(targetPoint.lantern_fault_reason || '--')}</strong></span>
          <span><b>Mains Status</b><strong>${escapeHtml(targetPoint.mains_status || '--')}</strong></span>
          <span><b>Power Loss</b><strong>${escapeHtml(targetPoint.power_loss_status || 'NORMAL')}</strong></span>
          <span><b>Power Loss Reason</b><strong>${escapeHtml(targetPoint.power_loss_reason || '--')}</strong></span>
          <span><b>Blackout</b><strong>${escapeHtml(targetPoint.blackout_status || 'NORMAL')}</strong></span>
          <span><b>Blackout Incident</b><strong>${escapeHtml(targetPoint.blackout_incident_id || '--')}</strong></span>
          <!-- <span><b>Active Profile</b><strong>${escapeHtml(profile)}</strong></span> -->
          <span><b>Expected ON</b><strong>${targetPoint.expected_on ? 'Yes' : 'No'}</strong></span>
          <!-- <span><b>OTBR</b><strong>${escapeHtml(targetPoint.otbr_id || '--')}</strong></span> -->
          <span><b>Group</b><strong>${escapeHtml(targetPoint.group_id || '--')}</strong></span>
          <span><b>Node</b><strong>${escapeHtml(targetPoint.node_id || '--')}</strong></span>
          <span><b>Last Seen</b><strong>${fmtDateTime(targetPoint.last_seen)} (${heartbeatAge})</strong></span>
        </div>
        ${profileHtml}
      </div>
    </div>
  `);
}

async function renderLanternDetailWithProfile(selection) {
  const point = pointFromSelection(selection);
  const token = profileRequestToken + 1;
  profileRequestToken = token;
  renderLanternDetail(point, null, { loadingProfile: true });

  const heartbeatProfile = getHeartbeatActiveProfile(point);
  const profileSummary = heartbeatProfile.activeProfile !== null
    ? await fetchResolvedActiveProfile(API_BASE, {
      lantern_id: point.lantern_id,
      eui64: point.eui64,
      node_id: point.node_id,
      group_id: point.group_id,
      active_profile: heartbeatProfile.activeProfile,
      preferredScope: point.group_id ? 'group_id' : 'eui64',
    })
    : await getTimeProfilePopupSummary({
      lantern_id: point.lantern_id,
      eui64: point.eui64,
      node_id: point.node_id,
      group_id: point.group_id,
    });

  if (profileRequestToken !== token) return;
  renderLanternDetail(point, profileSummary, { loadingProfile: false });
}

function renderBottomPopup(selection) {
  if (!selection) {
    closeBottomSheet();
    return;
  }
  renderLanternDetailWithProfile(selection);
}

function refreshBottomSheetAfterDataUpdate() {
  if (!selectedJalan) return;
  const currentLantern = document.querySelector('[data-bottom-lantern-id]')?.dataset.bottomLanternId;
  if (currentLantern) {
    const point = getOverviewPoints().find((item) => normalizeLanternId(item.lantern_id) === normalizeLanternId(currentLantern));
    if (point) renderLanternDetailWithProfile(point);
    return;
  }
  renderLanternListForJalan(selectedJalan);
}

function renderDataHealth(metrics = {}, summary = {}) {
  const target = document.getElementById('lo-data-health');
  if (!target) return;

  const freshness = metrics.dataFreshness || 'unknown';
  const lastUpdated = summary.last_updated || summary.updated_at || summary.updatedAt;
  const lastSync = lastUpdated ? fmtTimeOnly(lastUpdated) : '--';
  const lastAge = lastUpdated ? fmtDuration(metrics.lastUpdatedAge) : '--';
  const dashboardSync = lastSuccessfulRefreshAt ? fmtTimeOnly(lastSuccessfulRefreshAt) : '--';

  target.innerHTML = `
    <div class="lo-health-row">
      <span>Freshness</span>
      <strong class="lo-health-badge ${safeClass(freshness)}">${freshnessLabel(freshness)}</strong>
      <b>${fmtPercent(metrics.dataHealthPercent)}</b>
    </div>
    <div class="lo-health-row">
      <span>Heartbeat Success</span>
      <strong class="lo-health-badge ${metrics.heartbeatSuccessPercent >= 95 ? 'excellent' : metrics.heartbeatSuccessPercent >= 80 ? 'warning' : 'critical'}">${metrics.heartbeatSuccessPercent >= 95 ? 'Excellent' : metrics.heartbeatSuccessPercent >= 80 ? 'Review' : 'Critical'}</strong>
      <b>${fmtPercent(metrics.heartbeatSuccessPercent)}</b>
    </div>
    <div class="lo-health-row">
      <span>Oldest Heartbeat</span>
      <strong>${fmtDuration(metrics.oldestHeartbeatAge)}</strong>
      <b>${fmtNumber(metrics.criticalStaleCount)} critical</b>
    </div>
    <div class="lo-health-row">
      <span>Server Sync</span>
      <strong>${lastSync}</strong>
      <b class="lo-sync-age">${lastAge}</b>
    </div>
    <div class="lo-health-row">
      <span>Dashboard Fetch</span>
      <strong>${dashboardSync}</strong>
      <b>local</b>
    </div>
  `;
}

function renderAll(payload, metrics) {
  renderStatusStrip(payload.summary, metrics);
  renderKpis(metrics);
  renderStateTotals(metrics);
  renderPriorityAlert(metrics);
  renderZones(payload.zones);
  renderJalanList(payload.zones);
  renderIncidents(payload.incidents, metrics);
  renderDataHealth(metrics, payload.summary);
  updateLanternOverviewMap(payload);
  refreshBottomSheetAfterDataUpdate();
  window.lucide?.createIcons?.({ width: 16, height: 16 });
}

async function refreshOverview({ silent = false } = {}) {
  if (refreshInFlight) return;
  refreshInFlight = true;

  const status = document.getElementById('lo-status');
  if (!silent && status) status.textContent = 'Loading lantern overview...';

  try {
    const rawPayload = await getLanternOverview();
    const payload = normalizeOverviewPayload(rawPayload);
    const metrics = deriveLanternOverviewMetrics(payload);

    currentPayload = payload;
    currentMetrics = metrics;
    lastSuccessfulRefreshAt = new Date().toISOString();
    renderAll(payload, metrics);
    if (status) status.textContent = '';
  } catch (err) {
    console.warn('[LanternOverview] refresh failed:', err);
    if (status) {
      const lastText = currentPayload?.summary?.last_updated
        ? `Showing last known server data from ${fmtDateTime(currentPayload.summary.last_updated)}.`
        : 'No cached overview data available.';
      status.textContent = `Live data unavailable. ${lastText}`;
    }
  } finally {
    refreshInFlight = false;
  }
}

function bindPageClicks() {
  const clickHandler = (event) => {
    const toggle = event.target.closest('[data-info-panel-toggle]');
    if (toggle) {
      const page = document.querySelector('.lantern-overview-page');
      const collapsed = !page?.classList.contains('is-info-collapsed');
      page?.classList.toggle('is-info-collapsed', collapsed);
      toggle.setAttribute('aria-label', collapsed ? 'Expand info panel' : 'Collapse info panel');
      toggle.setAttribute('title', collapsed ? 'Expand info panel' : 'Collapse info panel');
      toggle.innerHTML = `<i data-lucide="${collapsed ? 'panel-right-open' : 'panel-right-close'}"></i>`;
      window.lucide?.createIcons?.({ width: 16, height: 16 });
      return;
    }

    if (event.target.closest('[data-popup-close]')) {
      renderBottomPopup(null);
      return;
    }

    const lanternButton = event.target.closest('[data-lantern-detail]');
    if (lanternButton) {
      const lanternId = lanternButton.dataset.lanternDetail || '';
      const point = getOverviewPoints().find((item) => normalizeLanternId(item.lantern_id) === normalizeLanternId(lanternId));
      if (point) {
        highlightLantern(lanternId, point);
        focusLanternOverviewLngLat(point.lng ?? point.lon, point.lat, 17);
        renderLanternDetailWithProfile(point);
      }
      return;
    }

    const jalanButton = event.target.closest('[data-jalan-select]');
    if (jalanButton) {
      selectedJalan = jalanButton.dataset.jalanSelect || '';
      highlightJalan(selectedJalan);
      focusLanternOverviewLngLat(jalanButton.dataset.lng, jalanButton.dataset.lat, 15);
      renderZones(currentPayload?.zones || []);
      renderJalanList(currentPayload?.zones || []);
      renderLanternListForJalan(selectedJalan);
      return;
    }

    const parlimenButton = event.target.closest('[data-parlimen-filter]');
    if (parlimenButton) {
      const name = parlimenButton.dataset.parlimenFilter || '';
      selectedParlimen = name === 'all' ? '' : name;
      parlimenFilterActive = name !== 'all';
      selectedJalan = '';
      highlightJalan('');
      highlightLantern('');
      closeBottomSheet();
      document.querySelectorAll('[data-parlimen-filter]').forEach((button) => {
        button.classList.toggle('is-active', button === parlimenButton);
      });
      renderZones(currentPayload?.zones || []);
      renderJalanList(currentPayload?.zones || []);
      focusLanternOverviewParlimen(selectedParlimen);
      return;
    }

    const viewMode = event.target.closest('[data-view-mode]');
    if (viewMode) {
      setLanternOverviewViewMode(viewMode.dataset.viewMode);
      return;
    }

    const row = event.target.closest('[data-lat][data-lng]');
    if (!row) return;
    focusLanternOverviewLngLat(row.dataset.lng, row.dataset.lat);
  };

  document.getElementById('app-main')?.addEventListener('click', clickHandler);
  return () => document.getElementById('app-main')?.removeEventListener('click', clickHandler);
}

export async function mountLanternOverview() {
  window.__S5_LANTERN_OVERVIEW_CLEANUP__?.();

  const mapRoot = document.getElementById('lantern-overview-map');
  if (!mapRoot) return;

  selectedParlimen = '';
  selectedJalan = '';
  parlimenFilterActive = false;
  profileRequestToken += 1;
  window.lucide?.createIcons?.({ width: 16, height: 16 });
  const unbindClicks = bindPageClicks();
  await renderParlimenList();
  resetOverviewSelectionState();

  mountLanternOverviewMap(mapRoot, async () => {
    resetOverviewSelectionState();
    await refreshOverview();
  }, {
    onLanternSelect: renderBottomPopup,
  });

  refreshTimer = window.setInterval(() => refreshOverview({ silent: true }), REFRESH_MS);

  window.__S5_LANTERN_OVERVIEW_CLEANUP__ = () => {
    unbindClicks();
    if (refreshTimer) window.clearInterval(refreshTimer);
    refreshTimer = null;
    refreshInFlight = false;
    currentPayload = null;
    currentMetrics = null;
    lastSuccessfulRefreshAt = null;
    selectedParlimen = '';
    selectedJalan = '';
    parlimenFilterActive = false;
    profileRequestToken += 1;
    renderBottomPopup(null);
    cleanupLanternOverviewMap();
  };
}
