const STAGES = [
  ['t_on', 'T ON'],
  ['t1', 'T1'],
  ['t2', 'T2'],
  ['t3', 'T3'],
  ['t4', 'T4'],
  ['t5', 'T5'],
  ['t_off', 'T OFF'],
];

export function normalizePopupEui64(value) {
  return String(value || '').trim().replace(/^0x/i, '').toUpperCase();
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function stageTime(stage) {
  if (!stage) return '-';
  if (stage.time) return String(stage.time);
  const h = Number(stage.h);
  const m = Number(stage.m);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return '-';
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function stageDim(stage) {
  const d = Number(stage?.d ?? stage?.dim);
  return Number.isFinite(d) ? d : '-';
}

function profileLabel(backendProfileId) {
  const n = Number(backendProfileId);
  return Number.isInteger(n) ? `P${n}` : '-';
}

function isStageDisabled(key, stage) {
  if (!stage) return false;
  if (key === 't_on' || key === 't_off') return false;
  if (stage.en === undefined || stage.en === null) return false;
  return !(stage.en === true || stage.en === 1 || stage.en === '1' || String(stage.en).toLowerCase() === 'true');
}

export function normalizeProfileIndex(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 5 ? n : null;
}

function parseControlProfileAutoProfile(value) {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).trim();
  const parsed = /^0x/i.test(text)
    ? Number.parseInt(text, 16)
    : (/^[0-9a-fA-F]{2}$/.test(text) ? Number.parseInt(text, 16) : Number(text));
  if (!Number.isFinite(parsed)) return null;
  return normalizeProfileIndex((parsed >> 4) & 0x0f);
}

export function getHeartbeatActiveProfile(heartbeat = {}) {
  const autoProfile = normalizeProfileIndex(heartbeat.auto_profile);
  if (autoProfile !== null) return { activeProfile: autoProfile, field: 'auto_profile' };

  const activeProfile = normalizeProfileIndex(heartbeat.heartbeat_active_profile ?? heartbeat.active_profile);
  if (activeProfile !== null) return { activeProfile, field: 'active_profile' };

  const controlProfile = parseControlProfileAutoProfile(heartbeat.control_profile ?? heartbeat.ctrl_profile);
  if (controlProfile !== null) return { activeProfile: controlProfile, field: 'control_profile' };

  return { activeProfile: null, field: null };
}

export async function fetchResolvedActiveProfile(
  apiBase,
  { eui64, nodeId, node_id, lanternId, lantern_id, groupId, group_id, active_profile, preferredScope, preferred_scope } = {}
) {
  const params = new URLSearchParams();
  if (eui64) params.set('eui64', normalizePopupEui64(eui64));
  if (lanternId || lantern_id) params.set('lantern_id', lanternId || lantern_id);
  if (nodeId || node_id) params.set('node_id', nodeId || node_id);
  if (groupId || group_id) params.set('group_id', groupId || group_id);
  if (preferredScope || preferred_scope) params.set('preferred_scope', preferredScope || preferred_scope);
  params.set('active_profile', String(active_profile));

  const res = await fetch(`${apiBase}/api/time_profile/resolve-active-profile?${params.toString()}`, {
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false || data.success === false) {
    throw new Error(data.error || `Failed to resolve active profile (${res.status})`);
  }
  return data;
}

export function renderProfileUnavailable(reason) {
  return `
    <div class="lantern-profile-message lantern-profile-message-warning">
      ${esc(reason || 'Active profile unavailable from latest heartbeat.')}
    </div>
  `;
}

export function renderTimeProfilePopupSection(result = {}) {
  const active = result.active_profile ?? '-';
  const profile = result.profile || null;
  if (!profile) {
    return renderProfileUnavailable(result.message || `No saved profile found for active profile ${active}.`);
  }
  console.debug(
    `TIME_PROFILE_SELECT|selected_label=${profileLabel(active)}|selected_p_id=${Number(active)}|matched_profile_p_id=${Number(profile.p_id)}`
  );

  return renderPopupProfileTable(
    { active_profile: active, profile },
    'lantern-popup-table lantern-profile'
  );
}

export function renderPopupProfileTable(summary = {}, tableClass = 'lantern-popup-table lantern-profile') {
  const profile = summary.profile || {};
  const active = summary.active_profile ?? '-';
  const times = STAGES.map(([key]) => {
    const disabled = isStageDisabled(key, profile[key]);
    return `<td${disabled ? ' class="is-disabled"' : ''}>${esc(stageTime(profile[key]))}</td>`;
  }).join('');
  const dims = STAGES.map(([key]) => {
    const disabled = isStageDisabled(key, profile[key]);
    return `<td${disabled ? ' class="is-disabled"' : ''}>${esc(stageDim(profile[key]))}</td>`;
  }).join('');
  const headings = STAGES.map(([, label]) => `<th>${esc(label)}</th>`).join('');

  return `
    <table class="${tableClass}">
      <thead>
        <tr><th>Profile</th>${headings}</tr>
      </thead>
      <tbody>
        <tr><td>${esc(profileLabel(active))}</td>${times}</tr>
        <tr><td><strong>Dimming</strong></td>${dims}</tr>
      </tbody>
    </table>
  `;
}

export function renderPopupProfileMeta(summary = {}) {
  const source = summary.profile_source || '-';
  const expected = summary.expected_on === true ? 'ON' : (summary.expected_on === false ? 'OFF' : '-');
  const brightness = summary.expected_brightness ?? '-';
  return `
    <div class="popup-profile-meta">
      Source: <strong>${esc(source)}</strong>
      <span>Expected: <strong>${esc(expected)}</strong></span>
      <span>Brightness: <strong>${esc(brightness)}%</strong></span>
    </div>
  `;
}

export async function fetchPopupProfileSummary(apiBase, { eui64, lanternId, nodeId, groupId } = {}) {
  const params = new URLSearchParams();
  if (eui64) params.set('eui64', normalizePopupEui64(eui64));
  if (lanternId) params.set('lantern_id', lanternId);
  if (nodeId) params.set('node_id', nodeId);
  if (groupId) params.set('group_id', groupId);

  const res = await fetch(`${apiBase}/api/time_profile/popup-summary?${params.toString()}`, {
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Failed to load profile (${res.status})`);
  }
  return data;
}

export function hydratePopupProfile(root, summary, tableClass) {
  if (!root || !summary) return;

  const tableTarget = root.querySelector('[data-popup-profile-table]');
  if (tableTarget) {
    tableTarget.innerHTML = renderPopupProfileTable(summary, tableClass);
  }

  const metaTarget = root.querySelector('[data-popup-profile-meta]');
  if (metaTarget) {
    metaTarget.innerHTML = renderPopupProfileMeta(summary);
  }

  const title = root.querySelector('[data-popup-profile-index]');
  if (title) {
    title.textContent = summary.active_profile ?? '-';
  }
}
