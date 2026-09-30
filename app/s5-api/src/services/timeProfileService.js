// src/services/timeProfileService.js
import fs from 'fs';
import path from 'path';
import { fn, col, where as sqlWhere } from 'sequelize';

import LanternProfile from '../models/LanternProfile.js';
import Device from '../models/Device.js';

const CONFIG_PATH = path.join(process.cwd(), 'src/config/config.json');

const PROFILE_COUNT = 6;
const PROFILE_STAGE_KEYS = ['t_on', 't1', 't2', 't3', 't4', 't5', 't_off'];
const ENABLE_STAGE_KEYS = new Set(['t1', 't2', 't3', 't4', 't5']);

const DEFAULT_PROFILE_SET = Array.from({ length: PROFILE_COUNT }, (_, index) => ({
  p_id: index,
  t_on: { h: 19, m: 0, d: 50 },
  t1: { h: 19, m: 5, d: 100, en: true },
  t2: { h: 0, m: 1, d: 50, en: false },
  t3: { h: 1, m: 0, d: 20, en: false },
  t4: { h: 3, m: 0, d: 10, en: false },
  t5: { h: 5, m: 30, d: 100, en: false },
  t_off: { h: 7, m: 0, d: 0 },
}));

const normString = (value) => String(value ?? '').trim();

const normUpper = (value) => normString(value).toUpperCase();

const normEui64 = (value) =>
  normString(value).replace(/[^0-9a-fA-F]/g, '').toUpperCase();

export const groupProfileOwnerKey = (groupId) =>
  `__GROUP__:${normUpper(groupId)}`;

function modelHasAttribute(model, attrName) {
  return Boolean(model?.rawAttributes?.[attrName]);
}

function upperWhere(columnName, value) {
  return sqlWhere(fn('upper', col(columnName)), normUpper(value));
}

function firstDefined(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== '');
}

function normalizeProfileIndex(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }

  const raw = Number(value);

  // Backend/firmware profile IDs are literal 0..5.
  // Do NOT convert 1..6 -> 0..5 here, because the frontend already sends 0..5.
  if (!Number.isInteger(raw) || raw < 0 || raw > 5) {
    return null;
  }

  return raw;
}

function normalizeProfilesArray(value) {
  if (Array.isArray(value)) return value;

  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  return [];
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function stageFromLegacyTime(stage = {}) {
  if (!stage?.time) return stage;

  const [hRaw, mRaw] = String(stage.time || '00:00').split(':').map(Number);

  return {
    ...stage,
    h: Number.isFinite(hRaw) ? hRaw : stage.h,
    m: Number.isFinite(mRaw) ? mRaw : stage.m,
  };
}

function defaultStageForKey(key) {
  return DEFAULT_PROFILE_SET[0][key] || {};
}

function normalizeStage(key, stage = {}) {
  const def = defaultStageForKey(key);
  const source = stageFromLegacyTime(
    stage && typeof stage === 'object' && !Array.isArray(stage)
      ? stage
      : {}
  );

  const out = {
    h: clampInt(source.h, 0, 23, def.h ?? 0),
    m: clampInt(source.m, 0, 59, def.m ?? 0),
    d: clampInt(source.d ?? source.dim ?? source.brightness, 0, 100, def.d ?? 0),
  };

  if (ENABLE_STAGE_KEYS.has(key)) {
    out.en = source.en === undefined ? !!def.en : !!source.en;
  }

  return out;
}

function normalizeFirmwareProfile(profile = {}, fallbackId = 0) {
  const profileId = normalizeProfileIndex(profile?.p_id, fallbackId) ?? fallbackId;
  const out = { p_id: profileId };

  if (Array.isArray(profile)) {
    // Support old UI array format.
    const source = profile.length === 6
      ? [...profile, { h: 7, m: 0, d: 0 }]
      : profile;

    PROFILE_STAGE_KEYS.forEach((key, index) => {
      out[key] = normalizeStage(key, source[index]);
    });

    return out;
  }

  const source =
    profile && typeof profile === 'object' && !Array.isArray(profile)
      ? profile
      : {};

  PROFILE_STAGE_KEYS.forEach((key) => {
    out[key] = normalizeStage(key, source[key]);
  });

  return out;
}

function normalizeProfileSet(profilesRaw) {
  const profiles = normalizeProfilesArray(profilesRaw);

  if (!profiles.length) return [];

  return Array.from({ length: PROFILE_COUNT }, (_, index) => {
    const byId = profiles.find((profile) => Number(profile?.p_id) === index);
    const byPosition = profiles[index];

    return normalizeFirmwareProfile(byId || byPosition || {}, index);
  });
}

function findProfileById(profiles, profileId) {
  return profiles.find((profile) => Number(profile?.p_id) === profileId) || null;
}

async function findDeviceByField(fieldName, rawValue, normalizer = normUpper) {
  if (!rawValue || !modelHasAttribute(Device, fieldName)) return null;

  const normalized = normalizer(rawValue);
  if (!normalized) return null;

  const row = await Device.findOne({
    where: upperWhere(fieldName, normalized),
  });

  return row?.toJSON ? row.toJSON() : row;
}

async function resolveTarget(input = {}) {
  const rawTargetType = normString(input.target_type ?? input.targetType).toLowerCase();

  let targetType = rawTargetType;
  let targetValue = firstDefined(
    input.target_value,
    input.targetValue,
    input.eui64,
    input.node_id,
    input.nodeId,
    input.lantern_id,
    input.lanternId,
    input.group_id,
    input.groupId
  );

  if (!targetType) {
    if (input.eui64) targetType = 'eui64';
    else if (input.group_id || input.groupId) targetType = 'group_id';
    else if (input.node_id || input.nodeId) targetType = 'node_id';
    else if (input.lantern_id || input.lanternId) targetType = 'lantern_id';
  }

  if (!targetValue) {
    if (targetType === 'eui64') targetValue = input.eui64;
    else if (targetType === 'group_id') targetValue = input.group_id ?? input.groupId;
    else if (targetType === 'node_id') targetValue = input.node_id ?? input.nodeId;
    else if (targetType === 'lantern_id') targetValue = input.lantern_id ?? input.lanternId;
  }

  const target = {
    target_type: targetType || null,
    target_value: targetValue ? normString(targetValue) : null,
    eui64: normEui64(input.eui64),
    node_id: normUpper(input.node_id ?? input.nodeId),
    lantern_id: normUpper(input.lantern_id ?? input.lanternId),
    group_id: normUpper(input.group_id ?? input.groupId),
    otbr_id: normString(input.otbr_id ?? input.otbrId) || null,
  };

  let device = null;

  if (targetType === 'eui64') {
    target.eui64 = normEui64(targetValue);
    device = await findDeviceByField('eui64', target.eui64, normEui64);
  } else if (targetType === 'node_id') {
    target.node_id = normUpper(targetValue);
    device = await findDeviceByField('node_id', target.node_id, normUpper);
  } else if (targetType === 'lantern_id') {
    target.lantern_id = normUpper(targetValue);
    device = await findDeviceByField('lantern_id', target.lantern_id, normUpper);
  } else if (targetType === 'group_id') {
    target.group_id = normUpper(targetValue);
  }

  if (device) {
    target.eui64 = target.eui64 || normEui64(device.eui64);
    target.node_id = target.node_id || normUpper(device.node_id);
    target.lantern_id = target.lantern_id || normUpper(device.lantern_id);
    target.group_id = target.group_id || normUpper(device.group_id);
    target.otbr_id = target.otbr_id || normString(device.otbr_id) || null;
  }

  if (target.target_type === 'eui64') target.target_value = target.eui64;
  if (target.target_type === 'node_id') target.target_value = target.node_id;
  if (target.target_type === 'lantern_id') target.target_value = target.lantern_id;
  if (target.target_type === 'group_id') target.target_value = target.group_id;

  return target;
}

async function findLanternProfileByLanternId(ownerKey) {
  const key = normUpper(ownerKey);
  if (!key || !modelHasAttribute(LanternProfile, 'lantern_id')) return null;

  const row = await LanternProfile.findOne({
    where: upperWhere('lantern_id', key),
  });

  return row?.toJSON ? row.toJSON() : row;
}

async function findLanternProfileByEui64(eui64Raw) {
  const eui64 = normEui64(eui64Raw);
  if (!eui64 || !modelHasAttribute(LanternProfile, 'eui64')) return null;

  const row = await LanternProfile.findOne({
    where: upperWhere('eui64', eui64),
  });

  return row?.toJSON ? row.toJSON() : row;
}

function buildProfileResult({
  target,
  row,
  source,
  sourceId,
  scopeType,
  scopeId,
  activeOverride = null,
  fallbackUsed = false,
}) {
  if (!row) return null;

  const profiles = normalizeProfileSet(row.profiles ?? row.p);
  if (!profiles.length) return null;

  const activeId =
    normalizeProfileIndex(activeOverride, null) ??
    normalizeProfileIndex(row.active_profile, null) ??
    normalizeProfileIndex(row.auto_profile, 0) ??
    0;

  const matched = findProfileById(profiles, activeId);
  if (!matched) {
    return null;
  }

  return {
    ok: true,
    success: true,

    target_type: target?.target_type || null,
    target_value: target?.target_value || null,

    eui64: target?.eui64 || normEui64(row.eui64) || null,
    node_id: target?.node_id || normUpper(row.node_id) || null,
    lantern_id: target?.lantern_id || normUpper(row.lantern_id) || null,
    group_id: target?.group_id || normUpper(row.group_id) || null,
    otbr_id: target?.otbr_id || normString(row.otbr_id) || null,

    active_profile: activeId,
    backend_p_id: activeId,
    matched_p_id: Number(matched.p_id),

    profile_source: source,
    profile_source_id: sourceId,
    selected_scope_type: scopeType,
    selected_scope_id: scopeId,
    fallback_used: fallbackUsed,

    profile: matched,
    profiles,
  };
}

async function findNodeProfileResult(target, activeOverride = null) {
  // 1. Prefer direct EUI64 ownership if LanternProfile has eui64 column.
  if (target.eui64) {
    const row = await findLanternProfileByEui64(target.eui64);
    const result = buildProfileResult({
      target,
      row,
      source: 'node',
      sourceId: target.eui64,
      scopeType: 'eui64',
      scopeId: target.eui64,
      activeOverride,
      fallbackUsed: false,
    });

    if (result) return result;
  }

  // 2. Then try owner keys stored inside LanternProfile.lantern_id.
  const ownerKeys = [
    target.lantern_id,
    target.node_id,
    target.eui64,
  ].filter(Boolean);

  for (const ownerKey of ownerKeys) {
    const row = await findLanternProfileByLanternId(ownerKey);
    const result = buildProfileResult({
      target,
      row,
      source: 'node',
      sourceId: ownerKey,
      scopeType: ownerKey === target.node_id
        ? 'node_id'
        : ownerKey === target.eui64
          ? 'eui64'
          : 'lantern_id',
      scopeId: ownerKey,
      activeOverride,
      fallbackUsed: false,
    });

    if (result) return result;
  }

  return null;
}

async function findGroupProfileResult(target, activeOverride = null) {
  if (!target.group_id) return null;

  const groupKey = groupProfileOwnerKey(target.group_id);
  const row = await findLanternProfileByLanternId(groupKey);

  return buildProfileResult({
    target,
    row,
    source: 'group',
    sourceId: target.group_id,
    scopeType: 'group_id',
    scopeId: target.group_id,
    activeOverride,
    fallbackUsed: false,
  });
}

function readGlobalProfileResult(target, activeOverride = null) {
  if (!fs.existsSync(CONFIG_PATH)) return null;

  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const config = JSON.parse(raw);

    const profiles = normalizeProfileSet(config.p || config.profiles);
    if (!profiles.length) return null;

    const activeId =
      normalizeProfileIndex(activeOverride, null) ??
      normalizeProfileIndex(config.auto_profile, null) ??
      normalizeProfileIndex(config.active_profile, 0) ??
      0;

    const matched = findProfileById(profiles, activeId);
    if (!matched) return null;

    return {
      ok: true,
      success: true,

      target_type: target?.target_type || null,
      target_value: target?.target_value || null,

      eui64: target?.eui64 || null,
      node_id: target?.node_id || null,
      lantern_id: target?.lantern_id || null,
      group_id: target?.group_id || null,
      otbr_id: target?.otbr_id || null,

      active_profile: activeId,
      backend_p_id: activeId,
      matched_p_id: Number(matched.p_id),

      profile_source: 'global',
      profile_source_id: 'config.json',
      selected_scope_type: 'global',
      selected_scope_id: 'config.json',
      fallback_used: true,

      profile: matched,
      profiles,
    };
  } catch (err) {
    console.warn('[timeProfileService] failed to read global config profile:', err.message);
    return null;
  }
}

/**
 * Generic resolver for the current S5 profile model.
 *
 * Candidate order:
 *   default: node/lantern profile -> group profile -> global config
 *   preferred_scope='group_id' or 'group': group profile -> node/lantern profile -> global config
 *
 * Returns rich metadata so UI/popup/analytics can know the profile source.
 */
export async function getActiveProfileForTarget(input = {}) {
  try {
    const target = await resolveTarget(input);
    const activeOverride = normalizeProfileIndex(
      input.active_profile ?? input.activeProfile,
      null
    );

    const preferredScope = normString(
      input.preferred_scope ?? input.preferredScope ?? input.scope_type ?? input.scopeType
    ).toLowerCase();

    const nodeResultPromise = () => findNodeProfileResult(target, activeOverride);
    const groupResultPromise = () => findGroupProfileResult(target, activeOverride);

    const candidates =
      preferredScope === 'group' || preferredScope === 'group_id'
        ? [groupResultPromise, nodeResultPromise]
        : [nodeResultPromise, groupResultPromise];

    for (const getCandidate of candidates) {
      const result = await getCandidate();
      if (result) return result;
    }

    const globalResult = readGlobalProfileResult(target, activeOverride);
    if (globalResult) return globalResult;

    return {
      ok: false,
      success: false,

      target_type: target.target_type,
      target_value: target.target_value,

      eui64: target.eui64 || null,
      node_id: target.node_id || null,
      lantern_id: target.lantern_id || null,
      group_id: target.group_id || null,
      otbr_id: target.otbr_id || null,

      active_profile: activeOverride ?? 0,
      backend_p_id: activeOverride ?? 0,
      matched_p_id: null,

      profile_source: 'none',
      profile_source_id: null,
      selected_scope_type: 'none',
      selected_scope_id: null,
      fallback_used: false,

      profile: null,
      profiles: [],
      reason: 'profile_not_found',
      message: 'No saved or global time profile found for target.',
    };
  } catch (err) {
    console.error('[timeProfileService] getActiveProfileForTarget failed:', err);

    return {
      ok: false,
      success: false,
      active_profile: 0,
      backend_p_id: 0,
      matched_p_id: null,
      profile_source: 'error',
      profile_source_id: null,
      selected_scope_type: 'error',
      selected_scope_id: null,
      fallback_used: false,
      profile: null,
      profiles: [],
      reason: 'resolver_error',
      error: err.message,
    };
  }
}

/**
 * Backward-compatible wrapper.
 *
 * Existing callers that expect:
 *   { active_profile, profile }
 * will still work.
 *
 * New callers also get:
 *   profile_source, fallback_used, matched_p_id, eui64, node_id, group_id, otbr_id
 */
export async function getActiveProfileForLantern(lanternIdRaw, options = {}) {
  const lanternId = normUpper(lanternIdRaw);
  if (!lanternId) return null;

  return getActiveProfileForTarget({
    ...options,
    target_type: 'lantern_id',
    target_value: lanternId,
    lantern_id: lanternId,
  });
}

export async function getActiveProfileForEui64(eui64Raw, options = {}) {
  const eui64 = normEui64(eui64Raw);
  if (!eui64) return null;

  return getActiveProfileForTarget({
    ...options,
    target_type: 'eui64',
    target_value: eui64,
    eui64,
  });
}

export async function getActiveProfileForNodeId(nodeIdRaw, options = {}) {
  const nodeId = normUpper(nodeIdRaw);
  if (!nodeId) return null;

  return getActiveProfileForTarget({
    ...options,
    target_type: 'node_id',
    target_value: nodeId,
    node_id: nodeId,
  });
}

export async function getActiveProfileForGroup(groupIdRaw, options = {}) {
  const groupId = normUpper(groupIdRaw);
  if (!groupId) return null;

  return getActiveProfileForTarget({
    ...options,
    target_type: 'group_id',
    target_value: groupId,
    group_id: groupId,
    preferred_scope: 'group_id',
  });
}

export default {
  getActiveProfileForTarget,
  getActiveProfileForLantern,
  getActiveProfileForEui64,
  getActiveProfileForNodeId,
  getActiveProfileForGroup,
};