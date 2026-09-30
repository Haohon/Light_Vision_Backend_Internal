import { getApiBase } from '../config.js';

const API_BASE = getApiBase();
const PROFILE_COUNT = 6;

// Firmware-compatible stage layout.
// config.json expects 7 stages: t_on, t1..t5, t_off.
// Only t1..t5 have an enable flag. t_on and t_off are mandatory anchors.
const STAGE_DEFS = [
  { key: 't_on', label: 'ON', defaultTime: '19:00', defaultDim: 50, editableEnable: false, fixedEnabled: true },
  { key: 't1', label: 'T1', defaultTime: '19:05', defaultDim: 100, editableEnable: true, fixedEnabled: true },
  { key: 't2', label: 'T2', defaultTime: '00:01', defaultDim: 50, editableEnable: true, fixedEnabled: false },
  { key: 't3', label: 'T3', defaultTime: '01:00', defaultDim: 20, editableEnable: true, fixedEnabled: false },
  { key: 't4', label: 'T4', defaultTime: '03:00', defaultDim: 10, editableEnable: true, fixedEnabled: false },
  { key: 't5', label: 'T5', defaultTime: '05:30', defaultDim: 100, editableEnable: true, fixedEnabled: false },
  { key: 't_off', label: 'OFF', defaultTime: '07:00', defaultDim: 0, editableEnable: false, fixedEnabled: true },
];

const DEFAULT_PROFILE = STAGE_DEFS.map((stage) => ({
  key: stage.key,
  name: stage.label,
  time: stage.defaultTime,
  dim: stage.defaultDim,
  en: stage.fixedEnabled,
  editableEnable: stage.editableEnable,
}));

function uiProfileNumber(backendProfileId) {
  const n = Number(backendProfileId);
  return Number.isInteger(n) ? `P${n}` : '-';
}

function logSavePayload(scopeType, scopeId, backendProfileId) {
  console.log(
    `TIME_PROFILE_SAVE_PAYLOAD|ui_profile=${uiProfileNumber(backendProfileId)}|backend_p_id=${backendProfileId}|scope_type=${scopeType}|scope_id=${scopeId || '-'}`
  );
}

function logProfileSelect(selectedProfileId, matchedProfileId = selectedProfileId) {
  console.log(
    `TIME_PROFILE_SELECT|selected_label=${uiProfileNumber(selectedProfileId)}|selected_p_id=${selectedProfileId}|matched_profile_p_id=${matchedProfileId ?? '-'}`
  );
}

const state = {
  mode: 'lantern',
  target_type: '',
  target_value: '',
  lantern_id: '',
  group_id: '',
  eui64: '',
  otbr_id: '',
  groupMembers: [],
  groups: [],
  profiles: Array.from({ length: PROFILE_COUNT }, () => DEFAULT_PROFILE.map((s) => ({ ...s }))),
  activeProfile: 0,
  selectedProfile: 0,
  profileSource: 'global',
  chart: null,
};

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function normalizeId(value) {
  return String(value ?? '').trim();
}

function normalizeEui64(value) {
  return String(value || '').trim().replace(/^0x/i, '').toUpperCase();
}

function normalizeGroupId(value) {
  return String(value || '').trim().toUpperCase();
}

function normalizeTargetValue(targetType, targetValue) {
  if (targetType === 'group_id') return normalizeGroupId(targetValue);
  if (targetType === 'eui64') return normalizeEui64(targetValue);
  return String(targetValue || '').trim();
}

function clampInt(value, min, max, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(num)));
}

function timeFromStage(stage, fallback = '00:00') {
  if (stage?.time) return String(stage.time).slice(0, 5);
  const h = clampInt(stage?.h, 0, 23, Number(fallback.slice(0, 2)) || 0);
  const m = clampInt(stage?.m, 0, 59, Number(fallback.slice(3, 5)) || 0);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function normalizeStage(stage, index) {
  const def = STAGE_DEFS[index] || STAGE_DEFS[0];
  const hasExplicitEnable = Object.prototype.hasOwnProperty.call(stage || {}, 'en');
  const enabled = def.editableEnable
    ? (hasExplicitEnable ? !!stage.en : !!def.fixedEnabled)
    : true;

  return {
    key: String(stage?.key || def.key),
    name: String(stage?.name || def.label),
    time: timeFromStage(stage, def.defaultTime),
    dim: clampInt(stage?.dim ?? stage?.brightness ?? stage?.d, 0, 100, def.defaultDim),
    en: enabled,
    editableEnable: !!def.editableEnable,
  };
}

function normalizeProfile(profile) {
  if (profile && !Array.isArray(profile) && typeof profile === 'object') {
    return STAGE_DEFS.map((def, index) => normalizeStage({ key: def.key, name: def.label, ...(profile[def.key] || {}) }, index));
  }

  const source = Array.isArray(profile) ? profile : [];

  // Old UI format had 6 generic rows. Convert it safely into the new 7-stage firmware shape.
  if (source.length === 6 && !source.some((stage) => stage?.key === 't_on' || stage?.key === 't_off')) {
    const mapped = [source[0], source[1], source[2], source[3], source[4], source[5], { time: '07:00', dim: 0 }];
    return STAGE_DEFS.map((def, index) => normalizeStage({ key: def.key, name: def.label, ...(mapped[index] || {}) }, index));
  }

  return STAGE_DEFS.map((def, index) => normalizeStage({ key: def.key, name: def.label, ...(source[index] || {}) }, index));
}

function currentProfileRows() {
  return normalizeProfile(state.profiles[state.selectedProfile]);
}

function firmwareProfileFromStages(stages) {
  const rows = normalizeProfile(stages);
  return rows.reduce((out, stage, index) => {
    const def = STAGE_DEFS[index];
    const [hRaw = 0, mRaw = 0] = String(stage.time || def.defaultTime).split(':').map(Number);
    const item = {
      h: clampInt(hRaw, 0, 23, 0),
      m: clampInt(mRaw, 0, 59, 0),
      d: clampInt(stage.dim, 0, 100, def.defaultDim),
    };

    if (def.editableEnable) {
      item.en = !!stage.en;
    }

    out[def.key] = item;
    return out;
  }, {});
}

function firmwareProfileSet() {
  return Array.from({ length: PROFILE_COUNT }, (_, index) => ({
    p_id: index,
    ...firmwareProfileFromStages(state.profiles[index] || DEFAULT_PROFILE),
  }));
}

function normalizeProfileSet(profiles) {
  const rows = Array.isArray(profiles) ? profiles : [];
  return Array.from({ length: PROFILE_COUNT }, (_, index) => {
    const byId = rows.find((profile) => Number(profile?.p_id) === index);
    return normalizeProfile(byId || DEFAULT_PROFILE);
  });
}

function applyProfiles(profiles, activeProfile = undefined, source = 'global') {
  if (Array.isArray(profiles) && profiles.length) {
    state.profiles = normalizeProfileSet(profiles);
  }

  const activeRaw = Number(activeProfile);
  if (Number.isInteger(activeRaw) && activeRaw >= 0 && activeRaw <= 5) {
    state.activeProfile = activeRaw;
  }

  state.profileSource = source;
  logProfileSelect(state.selectedProfile, state.selectedProfile);
  renderStageTable();
  renderTargetSummary();
}

function resetProfilesToDefaults(source = 'default') {
  state.profiles = Array.from({ length: PROFILE_COUNT }, () => DEFAULT_PROFILE.map((s) => ({ ...s })));
  state.profileSource = source;
  renderStageTable();
  renderTargetSummary();
}

function showToast(message, type = 'info') {
  const el = document.getElementById('tp-toast');
  if (!el) return;
  el.textContent = message;
  el.className = `tp-toast show ${type}`;
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => {
    el.className = 'tp-toast';
  }, 3500);
}

function dispatchProfileUpdated(reason) {
  window.dispatchEvent(new CustomEvent('s5:time-profile-updated', {
    detail: {
      reason,
      mode: state.mode,
      lantern_id: state.lantern_id || '',
      eui64: state.eui64 || '',
      group_id: state.group_id || '',
      target_type: state.target_type || '',
      target_value: state.target_value || '',
      active_profile: state.activeProfile,
    },
  }));
}

async function fetchJson(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (!response.ok || data?.ok === false) {
    throw new Error(data?.error || data?.message || `Request failed (${response.status})`);
  }
  return data;
}

function getProfilePayload() {
  return Array.from(document.querySelectorAll('#tp-stage-body tr')).map((row, index) => {
    const def = STAGE_DEFS[index];
    return normalizeStage({
      key: row.dataset.stageKey || def.key,
      name: row.querySelector('[data-field="name"]')?.value || def.label,
      time: row.querySelector('[data-field="time"]')?.value,
      dim: row.querySelector('[data-field="dim"]')?.value,
      en: def.editableEnable ? row.querySelector('[data-field="en"]')?.checked : true,
    }, index);
  });
}

function setTarget(next) {
  const targetType = next?.target_type || '';
  const targetValue = normalizeTargetValue(targetType, next?.target_value || '');
  Object.assign(state, {
    target_type: '',
    target_value: '',
    lantern_id: '',
    group_id: '',
    eui64: '',
    otbr_id: '',
    groupMembers: [],
  }, next);
  state.target_type = targetType;
  state.target_value = targetValue;
  if (state.group_id) state.group_id = normalizeGroupId(state.group_id);
  if (state.eui64) state.eui64 = normalizeEui64(state.eui64);

  const targetTypeEl = document.getElementById('cmd_target_type');
  const targetValueEl = document.getElementById('cmd_target_value');
  if (targetTypeEl) targetTypeEl.value = state.target_type || '';
  if (targetValueEl) targetValueEl.value = state.target_value || '';
  renderTargetSummary();
}

function getCommandTarget() {
  const hiddenType = normalizeId(document.getElementById('cmd_target_type')?.value);
  const hiddenValue = normalizeId(document.getElementById('cmd_target_value')?.value);
  const targetType = hiddenType || state.target_type || '';
  const targetValue = normalizeTargetValue(targetType, hiddenValue || state.target_value || '');
  return { targetType, targetValue };
}

function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('[data-tp-mode]').forEach((button) => {
    button.classList.toggle('active', button.dataset.tpMode === mode);
  });
  document.querySelectorAll('[data-tp-pane]').forEach((pane) => {
    pane.hidden = pane.dataset.tpPane !== mode;
  });

  if (mode === 'global') {
    setTarget({ target_type: '', target_value: '' });
  } else if (mode === 'lantern') {
    setTarget({});
  } else {
    setTarget({});
  }
}

function targetLabel() {
  if (state.mode === 'global') return 'Global Template';
  if (state.mode === 'group' && state.group_id) return `Group ${state.group_id}`;
  if (state.mode === 'lantern' && state.lantern_id) return `${state.lantern_id} / ${state.eui64 || '-'}`;
  return 'No target selected';
}

function renderTargetSummary() {
  const el = document.getElementById('tp-target-summary');
  if (!el) return;
  const memberCount = state.groupMembers.length;
  el.innerHTML = `
    <div>
      <span class="tp-eyebrow">Target</span>
      <strong>${esc(targetLabel())}</strong>
    </div>
    <div>
      <span class="tp-eyebrow">Route</span>
      <strong>${esc(state.otbr_id || (state.mode === 'group' ? `${memberCount} nodes` : '-'))}</strong>
    </div>
    <div>
      <span class="tp-eyebrow">Profile</span>
      <strong>${uiProfileNumber(state.selectedProfile)}</strong>
    </div>
    <div>
      <span class="tp-eyebrow">Active</span>
      <strong>${Number.isInteger(state.activeProfile) ? uiProfileNumber(state.activeProfile) : '-'}</strong>
    </div>
    <div>
      <span class="tp-eyebrow">Source</span>
      <strong>${esc(state.profileSource || '-')}</strong>
    </div>
  `;
}

function renderStageTable() {
  const body = document.getElementById('tp-stage-body');
  if (!body) return;
  const profile = currentProfileRows();
  body.innerHTML = profile.map((stage, index) => {
    const def = STAGE_DEFS[index];
    const disabledClass = def.editableEnable && !stage.en ? ' disabled' : '';
    const enableCell = def.editableEnable
      ? `<label class="tp-switch" title="Enable ${esc(stage.name)}">
           <input data-field="en" type="checkbox" ${stage.en ? 'checked' : ''}>
           <span></span>
         </label>`
      : `<span class="tp-fixed-stage">Always</span>`;

    return `
      <tr data-stage-key="${esc(def.key)}" class="${disabledClass}">
        <td>
          <input data-field="name" value="${esc(stage.name)}" aria-label="Stage ${index + 1} name" readonly>
          <small class="tp-stage-key">${esc(def.key)}</small>
        </td>
        <td>${enableCell}</td>
        <td><input data-field="time" type="time" value="${esc(stage.time)}" aria-label="Stage ${index + 1} time"></td>
        <td>
          <div class="tp-dim-cell">
            <input data-field="dim" type="range" min="0" max="100" value="${stage.dim}">
            <input data-field="dim" class="tp-dim-number" type="number" min="0" max="100" value="${stage.dim}">
          </div>
        </td>
      </tr>
    `;
  }).join('');

  body.querySelectorAll('[data-field="dim"]').forEach((input) => {
    input.addEventListener('input', (event) => {
      const row = event.target.closest('tr');
      const value = clampInt(event.target.value, 0, 100, 0);
      row.querySelectorAll('[data-field="dim"]').forEach((other) => { other.value = value; });
      syncSelectedProfileFromTable();
    });
  });

  body.querySelectorAll('[data-field="en"]').forEach((input) => {
    input.addEventListener('change', (event) => {
      event.target.closest('tr')?.classList.toggle('disabled', !event.target.checked);
      syncSelectedProfileFromTable();
    });
  });

  body.querySelectorAll('input').forEach((input) => {
    input.addEventListener('change', syncSelectedProfileFromTable);
  });
  renderChart();
}

function syncSelectedProfileFromTable() {
  state.profiles[state.selectedProfile] = normalizeProfile(getProfilePayload());
  renderChart();
}

function timeToMinutes(time) {
  const [hRaw = 0, mRaw = 0] = String(time || '00:00').split(':').map(Number);
  const h = Number.isFinite(hRaw) ? Math.max(0, Math.min(23, Math.trunc(hRaw))) : 0;
  const m = Number.isFinite(mRaw) ? Math.max(0, Math.min(59, Math.trunc(mRaw))) : 0;
  return h * 60 + m;
}

function minutesToHourLabel(minutes) {
  const normalized = ((minutes % 1440) + 1440) % 1440;
  const h = Math.floor(normalized / 60);
  return `${String(h).padStart(2, '0')}:00`;
}

function stageMinuteInCycle(stage, startMinute) {
  let minute = timeToMinutes(stage.time);
  if (minute < startMinute) minute += 1440;
  return minute;
}

function buildHourlyBrightnessSeries(profileRows) {
  const rows = normalizeProfile(profileRows);
  const onStage = rows.find((stage) => stage.key === 't_on') || rows[0];
  const offStage = rows.find((stage) => stage.key === 't_off') || rows[rows.length - 1];
  const startMinute = timeToMinutes(onStage.time);
  let endMinute = timeToMinutes(offStage.time);
  if (endMinute <= startMinute) endMinute += 1440;

  const events = rows
    .filter((stage) => stage.key === 't_on' || stage.key === 't_off' || stage.en)
    .map((stage) => ({
      key: stage.key,
      minute: stageMinuteInCycle(stage, startMinute),
      dim: stage.key === 't_off' ? 0 : clampInt(stage.dim, 0, 100, 0),
    }))
    .filter((event) => event.minute >= startMinute && event.minute <= endMinute)
    .sort((a, b) => a.minute - b.minute);

  const firstHour = Math.floor(startMinute / 60) * 60;
  const lastHour = Math.ceil(endMinute / 60) * 60;
  const labels = [];
  const values = [];
  const tooltipStages = [];

  for (let minute = firstHour; minute <= lastHour; minute += 60) {
    const active = [...events].reverse().find((event) => event.minute <= minute);
    labels.push(minutesToHourLabel(minute));
    values.push(active ? active.dim : 0);
    tooltipStages.push(active ? active.key : 'before_on');
  }

  return { labels, values, tooltipStages };
}

function renderChart() {
  const canvas = document.getElementById('tpProfileChart');
  if (!canvas || typeof Chart === 'undefined') return;

  const { labels, values, tooltipStages } = buildHourlyBrightnessSeries(currentProfileRows());

  if (state.chart) {
    state.chart.data.labels = labels;
    state.chart.data.datasets[0].data = values;
    state.chart.data.datasets[0].stepped = true;
    state.chart.data.datasets[0].tension = 0;
    state.chart.data.datasets[0].pointRadius = 3;
    state.chart.data.datasets[0].metaStages = tooltipStages;
    state.chart.update();
    return;
  }

  state.chart = new Chart(canvas, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: 'Brightness by Hour',
        data: values,
        borderColor: '#2563eb',
        backgroundColor: 'rgba(37,99,235,.12)',
        fill: true,
        stepped: true,
        tension: 0,
        pointRadius: 3,
        metaStages: tooltipStages,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (context) => {
              const stageKey = context.dataset.metaStages?.[context.dataIndex] || '-';
              return `Brightness: ${context.parsed.y}% (${stageKey})`;
            },
          },
        },
      },
      scales: {
        x: { title: { display: true, text: 'Hour' } },
        y: { min: 0, max: 100, ticks: { callback: (value) => `${value}%` } },
      },
    },
  });
}

function renderGroupOptions() {
  const select = document.getElementById('tp-group-select');
  if (!select) return;
  const query = normalizeId(document.getElementById('tp-group-search')?.value).toLowerCase();
  const rows = state.groups.filter((group) => {
    const text = `${group.group_id || group.id || ''} ${group.name || ''}`.toLowerCase();
    return !query || text.includes(query);
  });
  select.innerHTML = `<option value="">Select group</option>${rows.map((group) => {
    const id = group.group_id || group.id || group.name;
    const label = group.name && group.name !== id ? `${group.name} (${id})` : id;
    return `<option value="${esc(id)}">${esc(label)}</option>`;
  }).join('')}`;
  select.value = state.group_id || '';
}

function renderGroupMembers() {
  const body = document.getElementById('tp-group-members');
  const count = document.getElementById('tp-group-count');
  if (!body || !count) return;
  count.textContent = `${state.groupMembers.length} nodes`;
  if (!state.groupMembers.length) {
    body.innerHTML = `<tr><td colspan="4" class="tp-empty">No group selected</td></tr>`;
    return;
  }
  body.innerHTML = state.groupMembers.slice(0, 50).map((member) => `
    <tr>
      <td>${esc(member.lantern_id || '-')}</td>
      <td>${esc(member.eui64 || member.target_value || '-')}</td>
      <td>${esc(member.otbr_id || '-')}</td>
      <td>${esc(member.node_class || 'NODE_FTD')}</td>
    </tr>
  `).join('');
}

async function loadGroups() {
  try {
    const rows = await fetchJson('/api/groups');
    state.groups = Array.isArray(rows) ? rows : (rows.rows || rows.groups || []);
    renderGroupOptions();
  } catch (error) {
    showToast(error.message, 'error');
  }
}

async function loadGlobalProfiles() {
  const data = await fetchJson('/api/time_profile/get_profiles');
  const profiles = data.profiles || data.data?.profiles || data;
  if (Array.isArray(profiles) && profiles.length) {
    applyProfiles(profiles, state.activeProfile, 'global template');
  } else {
    resetProfilesToDefaults('default');
  }
}

async function resolveLantern() {
  const lanternId = normalizeId(document.getElementById('tp-lantern-id')?.value);
  if (!lanternId) {
    showToast('Enter Lantern ID', 'error');
    return;
  }
  try {
    const data = await fetchJson(`/api/lanterns/${encodeURIComponent(lanternId)}`);
    const eui64 = data.eui64 || data.lantern?.eui64 || data.row?.eui64;
    const otbrId = data.otbr_id || data.lantern?.otbr_id || data.row?.otbr_id;
    if (!eui64) throw new Error('Lantern has no EUI64');
    setTarget({
      target_type: 'eui64',
      target_value: normalizeEui64(eui64),
      lantern_id: normalizeId(lanternId).toUpperCase(),
      eui64,
      otbr_id: otbrId || '',
    });
    await loadLanternProfile(state.lantern_id);
    showToast('Lantern resolved', 'success');
  } catch (error) {
    showToast(error.message, 'error');
  }
}

async function resolveEui64Target(eui64Raw) {
  const eui64 = normalizeEui64(eui64Raw);
  if (!eui64) return;

  try {
    const data = await fetchJson(`/api/lanterns/by-eui64/${encodeURIComponent(eui64)}`);
    const lanternId = data.lantern_id || data.lanternId || data.lantern?.lantern_id || data.row?.lantern_id || '';
    const otbrId = data.otbr_id || data.lantern?.otbr_id || data.row?.otbr_id || '';
    setTarget({
      target_type: 'eui64',
      target_value: eui64,
      lantern_id: normalizeId(lanternId).toUpperCase(),
      eui64,
      otbr_id: otbrId,
    });
    if (state.lantern_id) {
      const input = document.getElementById('tp-lantern-id');
      if (input) input.value = state.lantern_id;
      await loadLanternProfile(state.lantern_id);
    }
    showToast('Target resolved', 'success');
  } catch (error) {
    setTarget({
      target_type: 'eui64',
      target_value: eui64,
      eui64,
    });
    showToast('EUI64 target selected', 'success');
  }
}

async function loadLanternProfile(lanternId) {
  try {
    const data = await fetchJson(`/api/time_profile/lantern/${encodeURIComponent(lanternId)}`);
    const profiles = data.profiles || data.data?.profiles || [];
    if (Array.isArray(profiles) && profiles.length) {
      applyProfiles(profiles, data.active_profile ?? data.activeProfile, `lantern:${lanternId}`);
      return;
    }
  } catch (error) {
    console.warn('[time-profile-v2] lantern profile fallback:', error.message);
  }

  await loadGlobalProfiles();
  state.profileSource = 'global fallback';
  renderStageTable();
  renderTargetSummary();
}

async function loadGroupTemplateProfiles(groupId) {
  const gid = normalizeGroupId(groupId);

  if (!gid) {
    await loadGlobalProfiles();
    return;
  }

  try {
    const bundle = await fetchJson(`/api/time_profile/group/${encodeURIComponent(gid)}/profile`);
    const profiles = bundle.profiles || bundle.data?.profiles || [];

    if (Array.isArray(profiles) && profiles.length) {
      applyProfiles(
        profiles,
        bundle.active_profile ?? bundle.activeProfile,
        `group:${gid}`
      );
      showToast(`Group profile loaded for ${gid}`, 'success');
      return;
    }
  } catch (error) {
    console.warn('[time-profile] group profile fallback:', error.message);
  }

  await loadGlobalProfiles();
  state.profileSource = `group:${gid} global fallback`;
  renderTargetSummary();
  showToast('No saved group profile yet. Using global template.', 'info');
}

async function loadGroupMembers(groupId) {
  const gid = normalizeGroupId(groupId);

  if (!gid) {
    setTarget({});
    renderGroupMembers();
    return;
  }

  try {
    const data = await fetchJson(`/api/time_profile/group/${encodeURIComponent(gid)}/eui64s`);

    const members = Array.isArray(data)
      ? data
      : (data.rows || data.members || data.eui64s || []);

    setTarget({
      target_type: 'group_id',
      target_value: gid,
      group_id: gid,
      groupMembers: members,
    });

    renderGroupMembers();
    await loadGroupTemplateProfiles(gid);
  } catch (error) {
    console.error('[time-profile] loadGroupMembers failed:', error);
    showToast(error.message || 'Failed to load group members', 'error');
  }
}

function buildCommandPayload() {
  syncSelectedProfileFromTable();

  const { targetType, targetValue } = getCommandTarget();

  if (!targetType || !targetValue) {
    throw new Error('Select a target first');
  }

  const selectedFirmwareProfile = {
    p_id: state.selectedProfile,
    ...firmwareProfileFromStages(state.profiles[state.selectedProfile]),
  };

  return {
    target_type: targetType,
    target_value: targetValue,

    index: state.selectedProfile,
    profile_index: state.selectedProfile,
    p_id: state.selectedProfile,

    profile: selectedFirmwareProfile,
    profiles: firmwareProfileSet(),

    ...(targetType === 'group_id'
      ? {
          group_id: normalizeGroupId(targetValue),
        }
      : {
          lantern_id: state.lantern_id || null,
          eui64: targetType === 'eui64'
            ? normalizeEui64(targetValue)
            : normalizeEui64(state.eui64 || ''),
        }),
  };
}

async function saveProfileToGroup(groupId, profileSet) {
  const gid = normalizeGroupId(groupId);

  const selectedFirmwareProfile = {
    p_id: state.selectedProfile,
    ...firmwareProfileFromStages(state.profiles[state.selectedProfile]),
  };

  return fetchJson(`/api/time_profile/group/${encodeURIComponent(gid)}/profile`, {
    method: 'POST',
    body: JSON.stringify({
      profiles: profileSet,
      active_profile: state.activeProfile,
      profile_index: state.selectedProfile,
      p_id: state.selectedProfile,
      profile: selectedFirmwareProfile,
    }),
  });
}

async function saveProfile() {
  syncSelectedProfileFromTable();
  const selectedFirmwareProfile = {
    p_id: state.selectedProfile,
    ...firmwareProfileFromStages(state.profiles[state.selectedProfile]),
  };
  const profileSet = firmwareProfileSet();

  if (state.mode === 'lantern' && state.lantern_id) {
    logSavePayload('lantern_id', state.lantern_id, state.selectedProfile);
    await fetchJson(`/api/time_profile/lantern/${encodeURIComponent(state.lantern_id)}`, {
      method: 'POST',
      body: JSON.stringify({
        profiles: profileSet,
        active_profile: state.activeProfile,
        profile_index: state.selectedProfile,
        p_id: state.selectedProfile,
        profile: selectedFirmwareProfile,
        eui64: state.eui64 || undefined,
      }),
    });
    state.profileSource = `lantern:${state.lantern_id}`;
    showToast(`Profile saved for lantern ${state.lantern_id}`, 'success');
  } else if (state.mode === 'group' && state.group_id) {
    logSavePayload('group_id', state.group_id, state.selectedProfile);
    await saveProfileToGroup(state.group_id, profileSet);
    state.profileSource = `group:${state.group_id}`;
    showToast(`Profile saved for group ${state.group_id}`, 'success');
  } else {
    logSavePayload('global', 'config', state.selectedProfile);
    await fetchJson('/api/time_profile/update_profile', {
      method: 'POST',
      body: JSON.stringify({
        profileIndex: state.selectedProfile,
        profile_index: state.selectedProfile,
        p_id: state.selectedProfile,
        profile: selectedFirmwareProfile,
        stages: [
          selectedFirmwareProfile.t_on,
          selectedFirmwareProfile.t1,
          selectedFirmwareProfile.t2,
          selectedFirmwareProfile.t3,
          selectedFirmwareProfile.t4,
          selectedFirmwareProfile.t5,
          selectedFirmwareProfile.t_off,
        ],
      }),
    });
    state.profileSource = 'global template';
    showToast('Global template saved to config.json', 'success');
  }
  renderTargetSummary();
  dispatchProfileUpdated('profile_saved');
}

function countAttempts(attempts = [], status) {
  return attempts.filter((attempt) =>
    String(attempt?.status || '').toLowerCase() === status
  ).length;
}

function summarizeTimeProfileResponse(data = {}) {
  const summary = data.summary || {};
  const attempts = Array.isArray(data.attempts)
    ? data.attempts
    : Array.isArray(data.job?.attempts)
      ? data.job.attempts
      : [];

  return {
    status: String(data.status || data.job?.status || '').toLowerCase(),
    reason: String(data.reason || data.message || data.job?.reason || ''),
    total: Number(summary.total ?? attempts.length ?? 0),
    sent: Number(summary.sent ?? countAttempts(attempts, 'sent') ?? 0),
    skipped: Number(summary.skipped ?? countAttempts(attempts, 'skipped') ?? 0),
    failed: Number(summary.failed ?? countAttempts(attempts, 'failed') ?? 0),
  };
}

function isTimeProfilePushBlocked(data = {}) {
  const status = String(data.status || data.job?.status || '').toLowerCase();
  const text = JSON.stringify(data).toLowerCase();

  return (
    status === 'blocked' ||
    text.includes('ftd_time_profile_push_disabled') ||
    text.includes('unsafe_ftd_time_profile_push') ||
    text.includes('saved/queued in server only') ||
    text.includes('does not safely support remote /snode/time_profile') ||
    text.includes('firmware 1.0.1 crashes')
  );
}

function setButtonBusy(buttonId, busy) {
  const btn = document.getElementById(buttonId);
  if (!btn) return;

  btn.disabled = !!busy;
  btn.dataset.busy = busy ? '1' : '0';
}

async function sendNow() {
  let payload;

  try {
    payload = buildCommandPayload();
  } catch (error) {
    showToast(error.message || 'Select a target first', 'error');
    return;
  }

  const btn = document.getElementById('tp-send-now');
  if (btn?.dataset.busy === '1') return;

  setButtonBusy('tp-send-now', true);

  try {
    console.log('[time-profile] SEND_TO_TARGET payload:', payload);

    const data = await fetchJson('/api/time_profile/send_time_profile_smart', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    console.log('[time-profile] SEND_TO_TARGET response:', data);

    const summary = summarizeTimeProfileResponse(data);

    if (isTimeProfilePushBlocked(data)) {
      showToast(
        `Profile saved in server only. FTD push skipped. Sent=${summary.sent}, skipped=${summary.skipped}, failed=${summary.failed}`,
        'warning'
      );
    } else {
      showToast(
        `Time profile command processed. Sent=${summary.sent}, skipped=${summary.skipped}, failed=${summary.failed}`,
        summary.failed > 0 ? 'warning' : 'success'
      );
    }

    await loadSchedules();
  } catch (error) {
    console.error('[time-profile] SEND_TO_TARGET failed:', error);
    showToast(error.message || 'Failed to send time profile', 'error');
  } finally {
    setButtonBusy('tp-send-now', false);
  }
}

async function setActiveNow() {
  const { targetType, targetValue } = getCommandTarget();

  if (!targetType || !targetValue) {
    showToast('Select a target first', 'error');
    return;
  }

  const btn = document.getElementById('tp-set-active');
  if (btn?.dataset.busy === '1') return;

  setButtonBusy('tp-set-active', true);

  try {
    const payload = {
      target_type: targetType,
      target_value: targetValue,
      active_profile: state.selectedProfile,

      ...(targetType === 'group_id'
        ? {
            group_id: normalizeGroupId(targetValue),
          }
        : {
            lantern_id: state.lantern_id || null,
            eui64: targetType === 'eui64'
              ? normalizeEui64(targetValue)
              : normalizeEui64(state.eui64 || ''),
          }),
    };

    console.log('[time-profile] SET_ACTIVE payload:', payload);

    const data = await fetchJson('/api/time_profile/set_active_smart', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    console.log('[time-profile] SET_ACTIVE response:', data);

    state.activeProfile = state.selectedProfile;

    if (state.mode === 'lantern' && state.lantern_id) {
      await fetchJson(`/api/time_profile/lantern/${encodeURIComponent(state.lantern_id)}/active`, {
        method: 'POST',
        body: JSON.stringify({ active_profile: state.selectedProfile }),
      });
    }

    if (state.mode === 'group' && state.group_id) {
      await fetchJson(`/api/time_profile/group/${encodeURIComponent(state.group_id)}/profile/active`, {
        method: 'POST',
        body: JSON.stringify({ active_profile: state.selectedProfile }),
      });
    }

    const summary = summarizeTimeProfileResponse(data);

    dispatchProfileUpdated('active_profile_set');

    showToast(
      `Active profile command processed. Sent=${summary.sent}, skipped=${summary.skipped}, failed=${summary.failed}`,
      summary.failed > 0 ? 'warning' : 'success'
    );

    renderTargetSummary();
    await loadActiveSchedules();
  } catch (error) {
    console.error('[time-profile] SET_ACTIVE failed:', error);
    showToast(error.message || 'Failed to set active profile', 'error');
  } finally {
    setButtonBusy('tp-set-active', false);
  }
}

async function scheduleProfile() {
  const scheduledTime = document.getElementById('tp-schedule-at')?.value;

  if (!scheduledTime) {
    showToast('Select schedule time', 'error');
    return;
  }

  let payload;

  try {
    payload = buildCommandPayload();
  } catch (error) {
    showToast(error.message || 'Select a target first', 'error');
    return;
  }

  const scope = document.getElementById('tp-scope')?.value || 'single';

  try {
    const data = await fetchJson('/api/time_profile/schedules', {
      method: 'POST',
      body: JSON.stringify({
        scope,

        profileId: scope === 'single' ? state.selectedProfile : null,
        profile_index: scope === 'single' ? state.selectedProfile : null,
        p_id: scope === 'single' ? state.selectedProfile : null,

        targetType: payload.target_type,
        targetValue: payload.target_value,
        target_type: payload.target_type,
        target_value: payload.target_value,
        targetId: payload.target_value,

        scheduledTime: scheduledTime.replace('T', ' '),
        scheduled_time: scheduledTime.replace('T', ' '),

        gapSeconds: Number(document.getElementById('tp-gap-seconds')?.value || 5),
        gap_seconds: Number(document.getElementById('tp-gap-seconds')?.value || 5),

        profile: payload.profile,
        profiles: firmwareProfileSet(),
      }),
    });

    if (isTimeProfilePushBlocked(data)) {
      showToast('Schedule saved. Time-profile push is currently blocked for this firmware.', 'warning');
    } else {
      showToast('Schedule created', 'success');
    }

    await loadSchedules();
  } catch (error) {
    console.error('[time-profile] scheduleProfile failed:', error);
    showToast(error.message || 'Failed to create schedule', 'error');
  }
}

async function scheduleActiveProfile() {
  const scheduledTime = document.getElementById('tp-active-schedule-at')?.value || document.getElementById('tp-schedule-at')?.value;
  if (!scheduledTime) {
    showToast('Select schedule time', 'error');
    return;
  }
  const { targetType, targetValue } = getCommandTarget();
  if (!targetType || !targetValue) {
    showToast('Select a target first', 'error');
    return;
  }
  await fetchJson('/api/time_profile/active_schedules', {
    method: 'POST',
    body: JSON.stringify({
      target_type: targetType,
      target_value: targetValue,
      active_profile: state.selectedProfile,
      scheduledTime: scheduledTime.replace('T', ' '),
      lantern_id: targetType === 'group_id' ? null : (state.lantern_id || null),
      gapSeconds: Number(document.getElementById('tp-gap-seconds')?.value || 5),
    }),
  });
  showToast('Active profile schedule created', 'success');
  await loadActiveSchedules();
}

function statusBadge(status) {
  const value = String(status || 'unknown').toLowerCase();
  return `<span class="tp-status ${esc(value)}">${esc(value)}</span>`;
}

function renderJobDetail(title, rows = [], summary = null) {
  const box = document.getElementById('tp-job-detail');
  if (!box) return;

  if (!rows.length) {
    box.innerHTML = `
      <div class="tp-mini-head"><span>${esc(title)}</span></div>
      <div class="tp-empty detail">No attempt rows found for this job.</div>
    `;
    return;
  }

  const summaryText = summary
    ? `total=${summary.total ?? rows.length} sent=${summary.sent ?? 0} failed=${summary.failed ?? 0} skipped=${summary.skipped ?? 0} pending=${summary.pending ?? 0}`
    : `${rows.length} attempts`;

  box.innerHTML = `
    <div class="tp-mini-head">
      <span>${esc(title)}</span>
      <strong>${esc(summaryText)}</strong>
    </div>
    <div class="tp-table-wrap tp-attempt-wrap">
      <table class="tp-table tp-attempt-table">
        <thead>
          <tr>
            <th>ID</th><th>Profile</th><th>Lantern</th><th>EUI64</th><th>OTBR</th><th>Class</th><th>Status</th><th>Sent At</th><th>Detail</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((row) => `
            <tr>
              <td>${esc(row.id)}</td>
              <td>${row.profile_index !== undefined ? esc(uiProfileNumber(row.profile_index)) : esc(uiProfileNumber(row.active_profile))}</td>
              <td>${esc(row.lantern_id || '-')}</td>
              <td>${esc(row.eui64 || '-')}</td>
              <td>${esc(row.otbr_id || '-')}</td>
              <td>${esc(row.node_class || '-')}</td>
              <td>${statusBadge(row.status)}</td>
              <td>${esc(formatDate(row.sent_at || row.sentAt))}</td>
              <td>${esc(row.detail || '-')}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}

async function loadJobAttempts(kind, jobId) {
  const id = String(jobId || '').trim();
  if (!id) return;

  const path = kind === 'active'
    ? `/api/time_profile/active-jobs/${encodeURIComponent(id)}/attempts`
    : `/api/time_profile/jobs/${encodeURIComponent(id)}/attempts`;

  try {
    const data = await fetchJson(path);
    const rows = Array.isArray(data) ? data : (data.rows || data.attempts || []);
    renderJobDetail(`${kind === 'active' ? 'Active Profile' : 'Time Profile'} Job #${id} Attempts`, rows, data.summary || null);
  } catch (error) {
    renderJobDetail('Job Attempts', [], null);
    showToast(error.message, 'error');
  }
}

function bindJobRows(body) {
  body.querySelectorAll('[data-job-id]').forEach((row) => {
    row.addEventListener('click', () => loadJobAttempts(row.dataset.jobKind, row.dataset.jobId));
  });
}

function scheduleRowsFromResponse(data) {
  return Array.isArray(data) ? data : (data.rows || data.schedules || []);
}

function scheduleAttemptsAttrs(row, kind) {
  if (!row.attemptsAvailable || !row.jobId) return { clickable: '', attrs: '' };
  return {
    clickable: ' tp-clickable-row',
    attrs: ` data-job-kind="${esc(kind)}" data-job-id="${esc(row.jobId)}" title="Click to view per-target attempts"`,
  };
}

async function loadSchedules() {
  const body = document.getElementById('tp-schedule-body');
  if (!body) return;
  try {
    const data = await fetchJson('/api/time_profile/schedules');
    const rows = scheduleRowsFromResponse(data);
    body.innerHTML = rows.length ? rows.map((row) => {
      const { clickable, attrs } = scheduleAttemptsAttrs(row, 'profile');
      return `
        <tr class="${clickable}"${attrs}>
          <td>${esc(row.id)}</td>
          <td>${esc(uiProfileNumber(row.profileIndex ?? row.profileId ?? row.profile_id))}</td>
          <td>${esc(row.targetType || row.target_type || '-')}</td>
          <td>${esc(row.targetValue || row.targetId || row.target_value || row.target_id || '-')}</td>
          <td>${esc(formatDate(row.scheduledTime || row.scheduled_time))}</td>
          <td>${statusBadge(row.status)}</td>
        </tr>
      `;
    }).join('') : `<tr><td colspan="6" class="tp-empty">No schedules</td></tr>`;
    bindJobRows(body);
  } catch (error) {
    body.innerHTML = `<tr><td colspan="6" class="tp-empty">${esc(error.message)}</td></tr>`;
  }
}

async function loadActiveSchedules() {
  const body = document.getElementById('tp-active-body');
  if (!body) return;
  try {
    const data = await fetchJson('/api/time_profile/active_schedules');
    const rows = scheduleRowsFromResponse(data);
    body.innerHTML = rows.length ? rows.map((row) => {
      const { clickable, attrs } = scheduleAttemptsAttrs(row, 'active');
      return `
        <tr class="${clickable}"${attrs}>
          <td>${esc(row.id)}</td>
          <td>${esc(uiProfileNumber(row.activeProfile ?? row.active_profile))}</td>
          <td>${esc(row.targetType || row.target_type || '-')}</td>
          <td>${esc(row.targetValue || row.targetId || row.target_value || row.target_id || '-')}</td>
          <td>${esc(formatDate(row.scheduledTime || row.scheduled_time))}</td>
          <td>${statusBadge(row.status)}</td>
        </tr>
      `;
    }).join('') : `<tr><td colspan="6" class="tp-empty">No active profile schedules</td></tr>`;
    bindJobRows(body);
  } catch (error) {
    body.innerHTML = `<tr><td colspan="6" class="tp-empty">${esc(error.message)}</td></tr>`;
  }
}

function formatDate(value) {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function bindEvents() {
  document.querySelectorAll('[data-tp-mode]').forEach((button) => {
    button.addEventListener('click', () => setMode(button.dataset.tpMode));
  });

  document.getElementById('tp-resolve-lantern')?.addEventListener('click', resolveLantern);
  document.getElementById('tp-lantern-id')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') resolveLantern();
  });
  document.getElementById('tp-group-search')?.addEventListener('input', renderGroupOptions);
  document.getElementById('tp-group-select')?.addEventListener('change', (event) => loadGroupMembers(event.target.value));
  document.getElementById('tp-profile-select')?.addEventListener('change', (event) => {
    syncSelectedProfileFromTable();
    state.selectedProfile = Number(event.target.value || 0);
    logProfileSelect(state.selectedProfile, state.selectedProfile);
    renderStageTable();
    renderTargetSummary();
  });
  document.getElementById('tp-load-global')?.addEventListener('click', async () => {
    await loadGlobalProfiles();
    showToast('Global template loaded', 'success');
  });
  document.getElementById('tp-save-profile')?.addEventListener('click', () => saveProfile().catch((error) => showToast(error.message, 'error')));
  document.getElementById('tp-send-now')?.addEventListener('click', () => sendNow().catch((error) => showToast(error.message, 'error')));
  document.getElementById('tp-set-active')?.addEventListener('click', () => setActiveNow().catch((error) => showToast(error.message, 'error')));
  document.getElementById('tp-schedule-profile')?.addEventListener('click', () => scheduleProfile().catch((error) => showToast(error.message, 'error')));
  document.getElementById('tp-schedule-active')?.addEventListener('click', () => scheduleActiveProfile().catch((error) => showToast(error.message, 'error')));
  document.getElementById('tp-refresh-history')?.addEventListener('click', async () => {
    await Promise.all([loadSchedules(), loadActiveSchedules()]);
    showToast('History refreshed', 'success');
  });
}

export function viewTimeProfile() {
  const options = Array.from({ length: PROFILE_COUNT }, (_, index) => `<option value="${index}">${uiProfileNumber(index)}</option>`).join('');
  return `
    <section class="tp-page">
      <input type="hidden" id="cmd_target_type">
      <input type="hidden" id="cmd_target_value">
      <div id="tp-toast" class="tp-toast"></div>

      <div class="tp-header">
        <div>
          <h1>Scene Management</h1>
          <p>Time Profile</p>
        </div>
        <button class="tp-btn subtle" id="tp-refresh-history" type="button">Refresh</button>
      </div>

      <div class="tp-summary" id="tp-target-summary"></div>

      <div class="tp-layout">
        <aside class="tp-panel tp-target-panel">
          <div class="tp-panel-head">
            <h2>Target</h2>
          </div>
          <div class="tp-mode-tabs">
            <button type="button" data-tp-mode="lantern" class="active">Single Lantern</button>
            <button type="button" data-tp-mode="group">Group</button>
            <button type="button" data-tp-mode="global">Global Template</button>
          </div>

          <div class="tp-target-pane" data-tp-pane="lantern">
            <label>Lantern ID</label>
            <div class="tp-inline">
              <input id="tp-lantern-id" placeholder="JRB3-01-A">
              <button class="tp-btn" id="tp-resolve-lantern" type="button">Resolve</button>
            </div>
          </div>

          <div class="tp-target-pane" data-tp-pane="group" hidden>
            <label>Group</label>
            <input id="tp-group-search" placeholder="Search group">
            <select id="tp-group-select"></select>
            <div class="tp-mini-head">
              <span>Members</span>
              <strong id="tp-group-count">0 nodes</strong>
            </div>
            <div class="tp-table-wrap small">
              <table class="tp-table">
                <thead><tr><th>Lantern</th><th>EUI64</th><th>OTBR</th><th>Class</th></tr></thead>
                <tbody id="tp-group-members"><tr><td colspan="4" class="tp-empty">No group selected</td></tr></tbody>
              </table>
            </div>
          </div>

          <div class="tp-target-pane" data-tp-pane="global" hidden>
            <button class="tp-btn wide" id="tp-load-global" type="button">Load Global Template</button>
          </div>
        </aside>

        <main class="tp-main">
          <section class="tp-panel">
            <div class="tp-panel-head">
              <h2>Profile Editor</h2>
              <select id="tp-profile-select">${options}</select>
            </div>
            <div class="tp-editor-grid">
              <div class="tp-table-wrap">
                <table class="tp-table tp-stage-table">
                  <thead><tr><th>Stage</th><th>Enable</th><th>Time</th><th>Brightness</th></tr></thead>
                  <tbody id="tp-stage-body"></tbody>
                </table>
              </div>
              <div class="tp-chart-box">
                <canvas id="tpProfileChart"></canvas>
              </div>
            </div>
          </section>

          <section class="tp-panel">
            <div class="tp-panel-head">
              <h2>Schedule / History</h2>
              <div class="tp-inline compact">
                <label>Gap</label>
                <input id="tp-gap-seconds" type="number" min="0" value="5">
              </div>
            </div>
            <div class="tp-history-grid">
              <div>
                <div class="tp-mini-head"><span>Time Profile Schedule</span></div>
                <div class="tp-table-wrap">
                  <table class="tp-table">
                    <thead><tr><th>ID</th><th>Profile</th><th>Target</th><th>Value</th><th>Time</th><th>Status</th></tr></thead>
                    <tbody id="tp-schedule-body"></tbody>
                  </table>
                </div>
              </div>
              <div>
                <div class="tp-mini-head"><span>Active Profile Schedule</span></div>
                <div class="tp-table-wrap">
                  <table class="tp-table">
                    <thead><tr><th>ID</th><th>Active</th><th>Target</th><th>Value</th><th>Time</th><th>Status</th></tr></thead>
                    <tbody id="tp-active-body"></tbody>
                  </table>
                </div>
              </div>
            </div>
            <div id="tp-job-detail" class="tp-job-detail">
              <div class="tp-mini-head"><span>Job Attempt Details</span></div>
              <div class="tp-empty detail">Click a job row to view per-target delivery attempts.</div>
            </div>
          </section>
        </main>

        <aside class="tp-panel tp-actions">
          <div class="tp-panel-head"><h2>Actions</h2></div>
          <label>Scope</label>
          <select id="tp-scope">
            <option value="single">Selected Profile</option>
            <option value="full_set">Full Set</option>
          </select>
          <button class="tp-btn primary wide" id="tp-send-now" type="button">Send to Target</button>
          <button class="tp-btn wide" id="tp-set-active" type="button">Set Active Now</button>
          <button class="tp-btn subtle wide" id="tp-save-profile" type="button">Save Profile</button>
          <label>Schedule Time</label>
          <input id="tp-schedule-at" type="datetime-local">
          <button class="tp-btn wide" id="tp-schedule-profile" type="button">Schedule Profile</button>
          <label>Active Schedule Time</label>
          <input id="tp-active-schedule-at" type="datetime-local">
          <button class="tp-btn wide" id="tp-schedule-active" type="button">Schedule Active</button>
        </aside>
      </div>
    </section>
  `;
}

viewTimeProfile.afterRender = async function () {
  Object.assign(state, {
    mode: 'lantern',
    target_type: '',
    target_value: '',
    lantern_id: '',
    group_id: '',
    eui64: '',
    otbr_id: '',
    groupMembers: [],
    selectedProfile: 0,
    activeProfile: 0,
    profileSource: 'global',
  });
  if (state.chart) {
    state.chart.destroy();
    state.chart = null;
  }

  bindEvents();
  setMode('lantern');
  renderStageTable();
  await Promise.allSettled([loadGroups(), loadGlobalProfiles(), loadSchedules(), loadActiveSchedules()]);

  const params = new URLSearchParams(window.location.hash.split('?')[1] || '');
  const lanternId = params.get('lantern') || params.get('lantern_id') || params.get('lanternId');
  const eui64 = params.get('eui64');
  if (lanternId) {
    const input = document.getElementById('tp-lantern-id');
    if (input) input.value = lanternId;
    await resolveLantern();
  } else if (eui64) {
    await resolveEui64Target(eui64);
  }
};
