// new s5-api/src/controllers/timeProfileController.js
import fs from 'fs';
import path from 'path';
import { fn, col, where as sqlWhere } from 'sequelize';

import Profile from '../models/Profile.js';   // legacy
import Device from '../models/Device.js';
import Otbr from '../models/OTBR.js';
import Schedule from '../models/Schedule.js';
import ActiveProfileSchedule from '../models/ActiveProfileSchedule.js';
import LanternProfile from '../models/LanternProfile.js';
import TimeProfileJob from '../models/TimeProfileJob.js';
import TimeProfileAttempt from '../models/TimeProfileAttempt.js';
import ActiveProfileJob from '../models/ActiveProfileJob.js';
import ActiveProfileAttempt from '../models/ActiveProfileAttempt.js';
import { getLanternBinding } from '../services/lanternService.js';

import { publishSetActiveProfile, publishTimeProfile } from '../services/mqttHandler.js';
import {
  createActiveProfileJob,
  createTimeProfileJob,
  executeActiveProfileJob,
  executeTimeProfileJob,
  FTD_TIME_PROFILE_BLOCK_REASON,
  FTD_TIME_PROFILE_PUSH_ENABLED,
  getExpectedProfileState,
  getPopupProfileSummary,
  listActiveProfileJobs,
  listTimeProfileJobs,
} from '../services/timeProfileJobService.js';

const CONFIG_PATH = path.join(process.cwd(), 'src/config/config.json');
const isTimeProfilePushDisabledError = (err) => err?.code === 'FTD_TIME_PROFILE_PUSH_DISABLED';

// -------- Legacy Profile CRUD (optional) --------
export async function listProfiles(req, res, next) {
  try {
    const profiles = await Profile.findAll({ order: [['index', 'ASC']] });
    res.json(profiles);
  } catch (e) {
    next(e);
  }
}

export async function upsertProfile(req, res, next) {
  try {
    const [profile] = await Profile.upsert(req.body, { returning: true });
    res.json(profile);
  } catch (e) {
    next(e);
  }
}

export async function distributeProfile(req, res, next) {
  try {
    const { targets, schedule } = req.body;
    res.json({ ok: true, count: targets?.length || 0, schedule: schedule || 'now' });
  } catch (e) {
    next(e);
  }
}

async function resolveSmartEui64Target(eui64Raw) {
  const eui64 = normHex(eui64Raw);
  if (!eui64) return null;

  // 1) First try normal FTD/device table
  const dev = await Device.findOne({ where: { eui64 } });

  if (dev) {
    const json = dev.toJSON ? dev.toJSON() : dev;

    return {
      kind: 'device',
      eui64,
      lantern_id: json.lantern_id ? String(json.lantern_id).trim().toUpperCase() : null,
      node_id: json.node_id ? String(json.node_id).trim().toUpperCase() : null,
      group_id: json.group_id ? String(json.group_id).trim().toUpperCase() : null,
      otbr_id: json.otbr_id ? String(json.otbr_id).trim() : null,
    };
  }

  // 2) Then try NODE_OTBR / R5_OTBR table
  const otbr = await Otbr.findOne({ where: { eui64 } });

  if (otbr) {
    const json = otbr.toJSON ? otbr.toJSON() : otbr;

    return {
      kind: 'otbr',
      eui64,
      lantern_id: json.lantern_id ? String(json.lantern_id).trim().toUpperCase() : null,
      node_id: null,
      group_id: null,
      otbr_id: json.otbr_id ? String(json.otbr_id).trim() : null,
      otbr_type: json.otbr_type || null,
    };
  }

  return null;
}

async function resolveEui64ForLantern(lanternId) {
  if (!lanternId) return null;

  try {
    // 🔁 Adjust "lantern_id" / "eui64" if your Device model uses other field names
    const dev = await Device.findOne({ where: { lantern_id: lanternId } });
    if (dev && dev.eui64) {
      return String(dev.eui64).trim();
    }
  } catch (err) {
    console.error('[resolveEui64ForLantern] lookup failed:', err);
  }

  return null;
}

const normHex = (s) =>
  String(s || '').trim().replace(/^0x/i, '').toUpperCase();

const normString = (s) => String(s || '').trim();

const PROFILE_STAGE_KEYS = ['t_on', 't1', 't2', 't3', 't4', 't5', 't_off'];
const ENABLE_STAGE_KEYS = new Set(['t1', 't2', 't3', 't4', 't5']);
const groupProfileOwnerKey = (groupId) => `__GROUP__:${String(groupId || '').trim().toUpperCase()}`;

function parseStageInt(value, min, max, path, errors) {
  if (value === undefined || value === null || value === '') {
    errors.push(`${path} is required`);
    return min;
  }

  const num = Number(value);
  if (!Number.isInteger(num)) {
    errors.push(`${path} must be an integer`);
    return min;
  }

  if (num < min || num > max) {
    errors.push(`${path} must be between ${min} and ${max}`);
    return Math.max(min, Math.min(max, num));
  }

  return num;
}

function validateAndNormalizeFirmwareStage(key, stage = {}, path = key) {
  const errors = [];

  if (!stage || typeof stage !== 'object' || Array.isArray(stage)) {
    errors.push(`${path} must be an object`);
    stage = {};
  }

  const nextStage = {
    h: parseStageInt(stage.h, 0, 23, `${path}.h`, errors),
    m: parseStageInt(stage.m, 0, 59, `${path}.m`, errors),
    d: parseStageInt(stage.d ?? stage.dim, 0, 100, `${path}.d`, errors),
  };

  if (ENABLE_STAGE_KEYS.has(key)) {
    nextStage.en = stage.en === undefined ? false : !!stage.en;
  }

  return { stage: nextStage, errors };
}

function validateAndNormalizeFirmwareProfile(profile = {}, fallbackId = 0, label = 'profile') {
  const errors = [];
  const profileId = Number(profile?.p_id ?? fallbackId);

  if (!Number.isInteger(profileId) || profileId < 0 || profileId > 5) {
    errors.push(`${label}.p_id must be between 0 and 5`);
  }

  const out = { p_id: Number.isInteger(profileId) ? Math.max(0, Math.min(5, profileId)) : fallbackId };

  if (Array.isArray(profile)) {
    if (profile.length !== PROFILE_STAGE_KEYS.length) {
      errors.push(`${label} array must contain exactly ${PROFILE_STAGE_KEYS.length} stages`);
    }

    PROFILE_STAGE_KEYS.forEach((key, index) => {
      const result = validateAndNormalizeFirmwareStage(key, profile[index], `${label}.${key}`);
      out[key] = result.stage;
      errors.push(...result.errors);
    });

    return { profile: out, errors };
  }

  if (!profile || typeof profile !== 'object') {
    errors.push(`${label} must be an object`);
    profile = {};
  }

  PROFILE_STAGE_KEYS.forEach((key) => {
    if (!Object.prototype.hasOwnProperty.call(profile, key)) {
      errors.push(`${label}.${key} is required`);
    }

    const result = validateAndNormalizeFirmwareStage(key, profile[key], `${label}.${key}`);
    out[key] = result.stage;
    errors.push(...result.errors);
  });

  return { profile: out, errors };
}

function normalizeFirmwareProfile(profile = {}, fallbackId = 0) {
  return validateAndNormalizeFirmwareProfile(profile, fallbackId).profile;
}

function normalizeProfileSet(profiles) {
  if (!Array.isArray(profiles)) return null;

  const errors = [];
  const normalized = Array.from({ length: 6 }, (_, index) => {
    const source = profiles.find((profile) => Number(profile?.p_id) === index) || {};
    const result = validateAndNormalizeFirmwareProfile(source, index, `profiles[p_id=${index}]`);
    errors.push(...result.errors);
    return result.profile;
  });

  if (errors.length) {
    const err = new Error('Invalid profile set');
    err.statusCode = 400;
    err.details = errors;
    throw err;
  }

  return normalized;
}

function normalizeLiteralProfileIndex(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 5) return null;
  return n;
}

function normalizeStoredProfileSetForPopup(profiles) {
  if (!Array.isArray(profiles)) return [];
  try {
    return normalizeProfileSet(profiles) || [];
  } catch {
    return [];
  }
}

function readGlobalProfileSetForPopup() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const config = JSON.parse(raw);
    return normalizeStoredProfileSetForPopup(config.p || config.profiles || []);
  } catch (err) {
    console.warn('[resolveActiveProfile] failed to read global config profiles:', err.message);
    return [];
  }
}

async function resolveTargetForActiveProfile(input = {}) {
  const eui64 = normHex(input.eui64);
  const nodeId = normHex(input.node_id || input.nodeId);
  const lanternId = normString(input.lantern_id || input.lanternId).toUpperCase();
  const explicitGroupId = normString(input.group_id || input.groupId).toUpperCase();

  let device = null;
  let otbr = null;

  if (eui64) {
    device = await Device.findOne({ where: sqlWhere(fn('upper', col('eui64')), eui64) });
  }
  if (!device && nodeId) {
    device = await Device.findOne({ where: sqlWhere(fn('upper', col('node_id')), nodeId) });
  }
  if (!device && lanternId) {
    device = await Device.findOne({ where: sqlWhere(fn('upper', col('lantern_id')), lanternId) });
  }

  if (!device && eui64) {
    otbr = await Otbr.findOne({ where: sqlWhere(fn('upper', col('eui64')), eui64) });
  }
  if (!device && !otbr && lanternId) {
    otbr = await Otbr.findOne({ where: sqlWhere(fn('upper', col('lantern_id')), lanternId) });
  }

  const row = device?.toJSON ? device.toJSON() : (device || (otbr?.toJSON ? otbr.toJSON() : otbr) || {});

  return {
    eui64: eui64 || normHex(row.eui64),
    node_id: nodeId || normHex(row.node_id),
    lantern_id: lanternId || normString(row.lantern_id).toUpperCase() || null,
    group_id: explicitGroupId || normString(row.group_id).toUpperCase() || null,
    otbr_id: row.otbr_id || null,
  };
}

async function findNodeProfileSetForActiveProfile(target = {}) {
  if (target.eui64) {
    const row = await LanternProfile.findOne({
      where: sqlWhere(fn('upper', col('eui64')), target.eui64),
    });
    const profiles = normalizeStoredProfileSetForPopup(row?.profiles || []);
    if (profiles.length) {
      return {
        profiles,
        source: 'node',
        source_id: target.eui64,
        scope_type: 'eui64',
        scope_id: target.eui64,
      };
    }
  }

  const ownerKeys = [
    target.lantern_id ? String(target.lantern_id).trim().toUpperCase() : null,
    target.node_id ? String(target.node_id).trim().toUpperCase() : null,
  ].filter(Boolean);

  for (const ownerKey of ownerKeys) {
    const row = await LanternProfile.findOne({ where: { lantern_id: ownerKey } });
    const profiles = normalizeStoredProfileSetForPopup(row?.profiles || []);
    if (profiles.length) {
      return {
        profiles,
        source: 'node',
        source_id: ownerKey,
        scope_type: ownerKey === target.node_id ? 'node_id' : 'lantern_id',
        scope_id: ownerKey,
      };
    }
  }

  return null;
}

async function findGroupProfileSetForActiveProfile(target = {}) {
  if (!target.group_id) return null;
  const groupKey = groupProfileOwnerKey(target.group_id);
  const row = await LanternProfile.findOne({ where: { lantern_id: groupKey } });
  const profiles = normalizeStoredProfileSetForPopup(row?.profiles || []);
  if (!profiles.length) return null;
  return {
    profiles,
    source: 'group',
    source_id: target.group_id,
    scope_type: 'group_id',
    scope_id: target.group_id,
  };
}

async function resolveSavedProfileByActiveIndex(input = {}) {
  const activeProfile = normalizeLiteralProfileIndex(input.active_profile ?? input.activeProfile);
  if (activeProfile === null) {
    const err = new Error('active_profile must be an integer between 0 and 5');
    err.statusCode = 400;
    throw err;
  }

  const target = await resolveTargetForActiveProfile(input);
  const preferredScope = normString(input.preferred_scope || input.preferredScope || input.scope_type || input.scopeType).toLowerCase();
  const candidates = [];

  const nodeBundle = await findNodeProfileSetForActiveProfile(target);
  const groupBundle = await findGroupProfileSetForActiveProfile(target);

  if (preferredScope === 'group_id' || preferredScope === 'group') {
    if (groupBundle) candidates.push(groupBundle);
    if (nodeBundle) candidates.push(nodeBundle);
  } else {
    if (nodeBundle) candidates.push(nodeBundle);
    if (groupBundle) candidates.push(groupBundle);
  }

  const globalProfiles = readGlobalProfileSetForPopup();
  if (globalProfiles.length) {
    candidates.push({
      profiles: globalProfiles,
      source: 'global',
      source_id: 'config.json',
      scope_type: 'global',
      scope_id: 'config.json',
    });
  }

  for (const candidate of candidates) {
    const profile = candidate.profiles.find((item) => Number(item?.p_id) === activeProfile);
    if (profile) {
      return {
        ok: true,
        success: true,
        ...target,
        active_profile: activeProfile,
        backend_p_id: activeProfile,
        matched_p_id: Number(profile.p_id),
        profile_source: candidate.source,
        profile_source_id: candidate.source_id,
        selected_scope_type: candidate.scope_type || candidate.source,
        selected_scope_id: candidate.scope_id || candidate.source_id,
        preferred_scope: preferredScope || null,
        fallback_used: candidate.source === 'global',
        profile,
        message: candidate.source === 'global'
          ? `Using global fallback profile ${activeProfile}.`
          : `Using ${candidate.source} saved profile ${activeProfile}.`,
      };
    }
  }

  return {
    ok: true,
    success: true,
    ...target,
    active_profile: activeProfile,
    backend_p_id: activeProfile,
    matched_p_id: null,
    profile_source: 'none',
    profile_source_id: null,
    selected_scope_type: 'none',
    selected_scope_id: null,
    preferred_scope: preferredScope || null,
    fallback_used: false,
    profile: null,
    message: `No saved profile found for active profile ${activeProfile}.`,
  };
}

function summarizeAttemptRows(rows) {
  const summary = { total: rows.length, pending: 0, sending: 0, sent: 0, failed: 0, skipped: 0, cancelled: 0 };
  for (const row of rows) {
    const status = String(row.status || '').toLowerCase();
    if (Object.prototype.hasOwnProperty.call(summary, status)) summary[status] += 1;
  }
  return summary;
}


async function resolveLanternDevice(lanternIdRaw) {
  const lanternId = String(lanternIdRaw || '').trim().toUpperCase();
  if (!lanternId) return null;

  try {
    const device = await getLanternBinding(lanternId); // uses Device under the hood
    if (!device) return null;

    const json = device.toJSON ? device.toJSON() : device;
    return {
      lantern_id: lanternId,
      eui64: json.eui64 ? String(json.eui64).trim() : null,
      node_id: json.node_id ? String(json.node_id).trim().toUpperCase() : null,
      otbr_id: json.otbr_id ? String(json.otbr_id).trim() : null,
    };
  } catch (err) {
    console.error('[resolveLanternDevice] error:', err);
    return null;
  }
}


// -------- Active Profile (immediate) --------
export async function setActiveProfileHandler(req, res) {
  console.log('[DEBUG] Incoming payload:', req.body);
  let { otbr_id, target_type, target_value, active_profile } = req.body || {};

  if (!otbr_id || !target_type || !target_value || active_profile === undefined) {
    return res.status(400).json({ error: 'Missing OTBR, target, or active_profile' });
  }

  active_profile = Number(active_profile);
  if (Number.isNaN(active_profile)) {
    return res.status(400).json({ error: 'active_profile must be a number' });
  }
  if (!['node_id', 'group_id'].includes(target_type)) {
    return res.status(400).json({ error: 'target_type must be node_id/group_id' });
  }
  if (active_profile < 0 || active_profile > 5) {
    return res.status(400).json({ error: 'active_profile must be between 0-5' });
  }

  let otbrRecord;
  try {
    otbrRecord = await Otbr.findOne({ where: { otbr_id } });
  } catch (dbErr) {
    return res.status(500).json({ error: 'Database query failed', details: dbErr.message });
  }

  if (!otbrRecord) {
    return res.status(404).json({ error: `OTBR '${otbr_id}' not found` });
  }

  const mqttPayload = { target_type, target_value, active_profile };
  try {
    await publishSetActiveProfile(otbr_id, target_type, target_value, active_profile);
  } catch (mqttErr) {
    return res.status(500).json({ error: 'MQTT publish failed', details: mqttErr.message });
  }

  return res.json({
    message: `Active profile ${active_profile} command sent to '${target_value}' via OTBR '${otbr_id}'`,
    payload: mqttPayload
  });
}

// -------- Active Profile (immediate) by Lantern --------
export async function setActiveProfileByLantern(req, res) {
  try {
    const lanternParam = req.params.lanternId || req.body.lantern_id;
    const lanternId = String(lanternParam || '').trim().toUpperCase();

    if (!lanternId) {
      return res.status(400).json({ error: 'lanternId is required' });
    }

    let { active_profile } = req.body || {};
    active_profile = Number(active_profile);

    if (!Number.isFinite(active_profile) || active_profile < 0 || active_profile > 5) {
      return res.status(400).json({ error: 'active_profile must be between 0–5' });
    }

    const dev = await resolveLanternDevice(lanternId);
    if (!dev) {
      return res.status(404).json({ error: `No Device binding for lantern_id '${lanternId}'` });
    }

    const { otbr_id, node_id, eui64 } = dev;
    if (!otbr_id || !node_id) {
      return res.status(400).json({
        error: `Device for lantern '${lanternId}' is missing otbr_id or node_id`,
        details: dev,
      });
    }

    const mqttPayload = {
      target_type: 'node_id',
      target_value: node_id,
      active_profile,
      lantern_id: lanternId,
      eui64,
    };

    console.log('[setActiveProfileByLantern] MQTT payload:', {
      lanternId,
      otbr_id,
      mqttPayload,
    });

    await publishSetActiveProfile(otbr_id, 'node_id', node_id, active_profile);

    return res.json({
      ok: true,
      message: `Active profile ${active_profile} sent for lantern '${lanternId}' via OTBR '${otbr_id}' (node_id=${node_id})`,
      lantern_id: lanternId,
      otbr_id,
      node_id,
      eui64,
      payload: mqttPayload,
    });
  } catch (err) {
    console.error('❌ setActiveProfileByLantern error:', err);
    return res.status(500).json({
      error: 'MQTT publish failed for lantern',
      details: err.message,
    });
  }
}


// -------- Dropdown Helpers --------
export async function getAllNodeIds(req, res) {
  try {
    const devices = await Device.findAll({ attributes: ['node_id'] });
    const nodeIds = [...new Set(devices.map(d => d.node_id))];
    res.json(nodeIds);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch node IDs' });
  }
}

export async function getAllOtbrIds(req, res) {
  try {
    const otbrs = await Otbr.findAll({ attributes: ['otbr_id'] });
    const otbrIds = otbrs.map(o => o.otbr_id);
    res.json(otbrIds);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch OTBR IDs' });
  }
}

// -------- Profiles (config.json) --------
export function getProfiles(req, res) {
  try {
    const data = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    res.json(data.p || []);
  } catch (err) {
    console.error('❌ Failed to load profiles from config.json:', err);
    res.status(500).json({ error: 'Failed to load profiles' });
  }
}

// -------- Manual Send Time Profile --------
export async function sendTimeProfile(req, res) {
  try {
    const { otbr_id, node_id, group_id, payload } = req.body || {};

    if (!otbr_id || !payload || (!node_id && !group_id)) {
      return res.status(400).json({
        error: "Missing otbr_id, node_id/group_id, or payload"
      });
    }

    const targetKey = node_id ? "node_id" : "group_id";
    const targetValue = node_id || group_id;

    const enrichedPayload = {
      ...payload,
      [targetKey]: targetValue
    };

    console.log("[DEBUG] sendTimeProfile → MQTT payload:", enrichedPayload);

    await publishTimeProfile(otbr_id, enrichedPayload);

    return res.json({
      message: `Time profile ${payload.index} sent via OTBR '${otbr_id}' to ${targetKey} '${targetValue}'`,
      payload: enrichedPayload
    });
  } catch (err) {
    console.error("❌ sendTimeProfile error:", err);
    if (isTimeProfilePushDisabledError(err)) {
      return res.json({
        ok: true,
        status: 'blocked',
        reason: FTD_TIME_PROFILE_BLOCK_REASON,
        message: 'Time profile saved/queued in server only. Current Node-FTD firmware does not safely support remote /snode/time_profile update. Use Set Active Profile for existing profiles or deploy fixed FTD firmware before enabling push.',
      });
    }
    return res.status(500).json({
      error: "MQTT publish failed",
      details: err.message
    });
  }
}

// -------- Manual Send Time Profile by Lantern (lantern_id → Device → MQTT) --------
export async function sendTimeProfileByLantern(req, res) {
  try {
    const lanternParam = req.params.lanternId || req.body.lantern_id;
    const lanternId = String(lanternParam || '').trim().toUpperCase();

    if (!lanternId) {
      return res.status(400).json({ error: 'lanternId is required' });
    }

    const dev = await resolveLanternDevice(lanternId);
    if (!dev) {
      return res.status(404).json({ error: `No Device binding for lantern_id '${lanternId}'` });
    }

    const { otbr_id, node_id, eui64 } = dev;
    if (!otbr_id || !node_id) {
      return res.status(400).json({
        error: `Device for lantern '${lanternId}' is missing otbr_id or node_id`,
        details: dev,
      });
    }

    // Payload is similar to frontend manual send: { index, t_on, t1..t5, t_off }
    const { index } = req.body || {};
    if (index === undefined || index === null) {
      return res.status(400).json({ error: 'index (profile index) is required' });
    }

    const idx = Number(index);
    if (!Number.isInteger(idx) || idx < 0 || idx > 5) {
      return res.status(400).json({ error: 'index must be between 0–5' });
    }

    const { t_on, t1, t2, t3, t4, t5, t_off } = req.body || {};
    const stages = { t_on, t1, t2, t3, t4, t5, t_off };
    for (const key of ['t_on', 't1', 't2', 't3', 't4', 't5', 't_off']) {
      if (!stages[key]) {
        return res.status(400).json({ error: `Missing stage: ${key}` });
      }
    }

    const mqttPayload = {
      index: idx,
      node_id,              // what the FTD actually uses
      eui64,                // extra metadata if you want to use it in MQTT handler
      ...stages,            // t_on..t_off
    };

    console.log('[sendTimeProfileByLantern] MQTT payload:', {
      lanternId,
      otbr_id,
      mqttPayload,
    });

    await publishTimeProfile(otbr_id, mqttPayload);

    return res.json({
      ok: true,
      message: `Time profile ${idx} sent for lantern '${lanternId}' via OTBR '${otbr_id}' (node_id=${node_id})`,
      lantern_id: lanternId,
      otbr_id,
      node_id,
      eui64,
      payload: mqttPayload,
    });
  } catch (err) {
    console.error('❌ sendTimeProfileByLantern error:', err);
    if (isTimeProfilePushDisabledError(err)) {
      return res.json({
        ok: true,
        status: 'blocked',
        reason: FTD_TIME_PROFILE_BLOCK_REASON,
        message: 'Time profile saved/queued in server only. Current Node-FTD firmware does not safely support remote /snode/time_profile update. Use Set Active Profile for existing profiles or deploy fixed FTD firmware before enabling push.',
      });
    }
    return res.status(500).json({
      error: 'MQTT publish failed for lantern',
      details: err.message,
    });
  }
}


// -------- Update Profile (config.json as source of truth) --------
export async function updateProfile(req, res) {
  let { profileIndex, stages } = req.body;

  if (profileIndex == null || stages == null) {
    return res.status(400).json({ error: 'Missing profileIndex or stages' });
  }

  const profileIdNum = Number(profileIndex);
  if (!Number.isInteger(profileIdNum) || profileIdNum < 0 || profileIdNum > 5) {
    return res.status(400).json({ error: 'Invalid profileIndex' });
  }

  const validationInput = Array.isArray(stages)
    ? stages
    : { ...(stages || {}), p_id: profileIdNum };
  const validation = validateAndNormalizeFirmwareProfile(validationInput, profileIdNum, `profile[${profileIdNum}]`);

  if (validation.errors.length) {
    return res.status(400).json({
      error: 'Invalid time profile stages',
      details: validation.errors,
    });
  }

  let config;
  try {
    const raw = await fs.promises.readFile(CONFIG_PATH, 'utf-8');
    config = JSON.parse(raw);
  } catch (err) {
    console.error('❌ Failed to read config.json:', err);
    return res.status(500).json({ error: 'Failed to read config.json' });
  }

  if (!Array.isArray(config.p)) {
    config.p = [];
  }

  let jsonProfile = config.p.find(p => Number(p.p_id) === profileIdNum);
  if (!jsonProfile) {
    jsonProfile = { p_id: profileIdNum };
    config.p.push(jsonProfile);
  }

  Object.assign(jsonProfile, validation.profile);

  try {
    await fs.promises.writeFile(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8');
    console.log('🔥 config.json profile updated:', profileIdNum);
  } catch (err) {
    console.error('❌ Failed to write config.json:', err);
    return res.status(500).json({ error: 'Failed to save profiles to config.json' });
  }

  return res.json({
    ok: true,
    profile: {
      json: jsonProfile
    }
  });
}

// -------- Scheduling (Time Profile) --------
function toTimeProfileScheduleDto(row, source) {
  if (source === 'job') {
    return {
      id: `job-${row.id}`,
      kind: 'time_profile',
      source: 'job',
      jobId: row.id,
      profileIndex: row.profile_index,
      profileId: row.profile_index,
      targetType: row.target_type,
      targetValue: row.target_value,
      targetId: row.target_value,
      scheduledTime: row.scheduled_time,
      status: row.status,
      gapSeconds: row.gap_seconds,
      scope: row.scope,
      attemptsAvailable: true,
    };
  }

  return {
    id: row.id,
    kind: 'time_profile',
    source: 'legacy_schedule',
    profileIndex: row.profileId,
    profileId: row.profileId,
    targetType: row.targetType,
    targetValue: row.targetId,
    targetId: row.targetId,
    scheduledTime: row.scheduledTime,
    status: row.status,
    gapSeconds: row.gapSeconds ?? null,
    scope: row.scope ?? 'single',
    attemptsAvailable: false,
  };
}

function toActiveProfileScheduleDto(row, source) {
  if (source === 'job') {
    return {
      id: `job-${row.id}`,
      kind: 'active_profile',
      source: 'job',
      jobId: row.id,
      activeProfile: row.active_profile,
      targetType: row.target_type,
      targetValue: row.target_value,
      targetId: row.target_value,
      scheduledTime: row.scheduled_time,
      status: row.status,
      gapSeconds: row.gap_seconds,
      attemptsAvailable: true,
    };
  }

  return {
    id: row.id,
    kind: 'active_profile',
    source: 'legacy_schedule',
    activeProfile: row.activeProfile,
    targetType: row.targetType,
    targetValue: row.targetId,
    targetId: row.targetId,
    scheduledTime: row.scheduledTime,
    status: row.status,
    gapSeconds: row.gapSeconds ?? null,
    attemptsAvailable: false,
  };
}

export async function listSchedules(req, res) {
  try {
    const schedules = await Schedule.findAll({
      order: [['scheduledTime', 'ASC']]
    });
    const jobs = await listTimeProfileJobs(100);

    res.json([
      ...jobs.map((job) => toTimeProfileScheduleDto(job, 'job')),
      ...schedules.map((schedule) => toTimeProfileScheduleDto(schedule, 'legacy_schedule')),
    ]);
  } catch (err) {
    console.error('❌ Failed to fetch schedules:', err);
    res.status(500).json({ error: 'Failed to fetch schedules' });
  }
}

// export async function createSchedule(req, res) {
//   try {
//     console.log('🔥 createSchedule called with body:', req.body);

//     const target_type =
//       req.body.target_type ||
//       req.body.targetType ||
//       'node_id';

//     const target_value =
//       req.body.target_value ||
//       req.body.targetId;

//     const scope =
//       req.body.scope ||
//       'single';

//     const profile_index =
//       req.body.profile_index ?? req.body.profileId;

//     const scheduled_time =
//       req.body.scheduled_time || req.body.scheduledTime;

//     if (!target_value || !scheduled_time) {
//       return res.status(400).json({ error: 'Missing target or scheduled time' });
//     }

//     if (!['node_id', 'group_id'].includes(target_type)) {
//       return res.status(400).json({ error: 'Invalid target_type (must be node_id/group_id)' });
//     }

//     if (!['single', 'full_set'].includes(scope)) {
//       return res.status(400).json({ error: 'Invalid scope (must be single/full_set)' });
//     }

//     let baseTime;
//     if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(scheduled_time)) {
//       const [year, month, day, hour, minute] = scheduled_time
//         .replace('T', ' ')
//         .split(/[- :]/)
//         .map(Number);
//       baseTime = new Date(year, month - 1, day, hour, minute);
//     } else {
//       baseTime = new Date(scheduled_time);
//     }

//     if (isNaN(baseTime.getTime())) {
//       return res.status(400).json({ error: 'Invalid scheduled_time format' });
//     }

//     if (scope === 'single') {
//       const idx = Number(profile_index);
//       if (!Number.isInteger(idx) || idx < 0) {
//         return res.status(400).json({ error: 'Invalid or missing profile_index/profileId for single scope' });
//       }
//     }

//     let profiles = [];
//     if (scope === 'full_set') {
//       try {
//         const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
//         const config = JSON.parse(raw);
//         profiles = config.p || config.profiles || [];
//         if (!Array.isArray(profiles) || profiles.length === 0) {
//           return res.status(500).json({ error: 'No profiles defined in config.json' });
//         }
//       } catch (err) {
//         console.error('[SCHEDULE-API] Failed to read/parse config.json:', err);
//         return res.status(500).json({ error: 'Failed to load profile config' });
//       }
//     }

//     const schedulesToCreate = [];

//     if (target_type === 'node_id') {
//       if (scope === 'single') {
//         const idx = Number(profile_index);
//         schedulesToCreate.push({
//           targetType: 'node_id',
//           targetId: target_value,
//           profileId: idx,
//           scheduledTime: baseTime,
//           status: 'scheduled'
//         });
//       } else if (scope === 'full_set') {
//         profiles.forEach((_, idx) => {
//           const offsetMs = idx * PROFILE_GAP_SEC * 1000;
//           schedulesToCreate.push({
//             targetType: 'node_id',
//             targetId: target_value,
//             profileId: idx,
//             scheduledTime: new Date(baseTime.getTime() + offsetMs),
//             status: 'scheduled'
//           });
//         });
//       }
//     }

//     if (target_type === 'group_id') {
//       const devicesInGroup = await Device.findAll({
//         where: { group_id: target_value }
//       });

//       if (!devicesInGroup || devicesInGroup.length === 0) {
//         return res
//           .status(404)
//           .json({ error: `No devices found for group_id ${target_value}` });
//       }

//       if (scope === 'single') {
//         const idx = Number(profile_index);

//         devicesInGroup.forEach((dev, devIdx) => {
//           const offsetSec = devIdx * NODE_GAP_SEC;
//           const offsetMs = offsetSec * 1000;

//           schedulesToCreate.push({
//             targetType: 'node_id',
//             targetId: dev.node_id,
//             profileId: idx,
//             scheduledTime: new Date(baseTime.getTime() + offsetMs),
//             status: 'scheduled'
//           });
//         });
//       } else if (scope === 'full_set') {
//         devicesInGroup.forEach((dev, devIdx) => {
//           profiles.forEach((_, idx) => {
//             const offsetSec =
//               devIdx * NODE_GAP_SEC + idx * PROFILE_GAP_SEC;
//             const offsetMs = offsetSec * 1000;

//             schedulesToCreate.push({
//               targetType: 'node_id',
//               targetId: dev.node_id,
//               profileId: idx,
//               scheduledTime: new Date(baseTime.getTime() + offsetMs),
//               status: 'scheduled'
//             });
//           });
//         });
//       }
//     }

//     const created = await Schedule.bulkCreate(schedulesToCreate);

//     console.log(
//       `[SCHEDULE-API] Created ${created.length} schedule entries for ${target_type}:${target_value}, scope=${scope}`
//     );

//     return res.status(201).json({
//       ok: true,
//       count: created.length,
//       target_type,
//       target_value,
//       scope
//     });
//   } catch (err) {
//     console.error('❌ Failed to create schedule:', err);
//     res.status(500).json({ error: 'Failed to create schedule' });
//   }
// }

export async function createSchedule(req, res) {
  try {
    console.log('🔥 createSchedule called with body:', req.body);
    const job = await createTimeProfileJob(req.body || {});
    return res.status(201).json({
      ok: true,
      status: FTD_TIME_PROFILE_PUSH_ENABLED ? job.status : 'blocked',
      reason: FTD_TIME_PROFILE_PUSH_ENABLED ? undefined : FTD_TIME_PROFILE_BLOCK_REASON,
      count: job.target_snapshot?.count || 1,
      target_type: job.target_type,
      target_value: job.target_value,
      scope: job.scope,
      schedule: toTimeProfileScheduleDto(job, 'job'),
      job,
    });
  } catch (err) {
    console.error('❌ Failed to create schedule:', err);
    res.status(500).json({ error: 'Failed to create schedule' });
  }
}


export async function cancelSchedule(req, res) {
  try {
    if (String(req.params.id || '').startsWith('job-')) {
      const jobId = String(req.params.id).replace(/^job-/, '');
      const job = await TimeProfileJob.findByPk(jobId);
      if (!job) return res.status(404).json({ error: 'Schedule not found' });
      job.status = 'cancelled';
      job.completed_at = new Date();
      await job.save();
      return res.json({ message: 'Schedule cancelled successfully' });
    }

    const deleted = await Schedule.destroy({ where: { id: req.params.id } });
    if (!deleted) return res.status(404).json({ error: 'Schedule not found' });
    res.json({ message: 'Schedule cancelled successfully' });
  } catch (err) {
    console.error('❌ Failed to cancel schedule:', err);
    res.status(500).json({ error: 'Failed to cancel schedule' });
  }
}



// -------- Scheduling (Active Profile – separate table) --------

export async function listActiveProfileSchedules(req, res) {
  try {
    const schedules = await ActiveProfileSchedule.findAll({
      order: [['scheduledTime', 'ASC']],
    });
    const jobs = await listActiveProfileJobs(100);
    res.json([
      ...jobs.map((job) => toActiveProfileScheduleDto(job, 'job')),
      ...schedules.map((schedule) => toActiveProfileScheduleDto(schedule, 'legacy_schedule')),
    ]);
  } catch (err) {
    console.error('❌ Failed to fetch active profile schedules:', err);
    res.status(500).json({ error: 'Failed to fetch active profile schedules' });
  }
}

/**
 * Body example (frontend):
 * {
 *   "targetType": "node_id" | "group_id",
 *   "targetId": "FCAE" | "A1",
 *   "activeProfile": 0,
 *   "scheduledTime": "2025-11-25T03:00"  // local
 * }
 */
// export async function createActiveProfileSchedule(req, res) {
//   try {
//     console.log('🔥 createActiveProfileSchedule body:', req.body);

//     const targetType =
//       req.body.target_type ||
//       req.body.targetType ||
//       'node_id';

//     const targetId =
//       req.body.target_value ||
//       req.body.targetId;

//     const activeProfile = Number(
//       req.body.active_profile ?? req.body.activeProfile
//     );

//     const scheduled_time =
//       req.body.scheduled_time || req.body.scheduledTime;

//     if (!targetId || scheduled_time == null || Number.isNaN(activeProfile)) {
//       return res.status(400).json({
//         error: 'Missing targetId, scheduledTime, or activeProfile',
//       });
//     }

//     if (!['node_id', 'group_id'].includes(targetType)) {
//       return res
//         .status(400)
//         .json({ error: 'Invalid targetType (must be node_id/group_id)' });
//     }

//     if (activeProfile < 0 || activeProfile > 5) {
//       return res
//         .status(400)
//         .json({ error: 'activeProfile must be between 0–5' });
//     }

//     let baseTime;
//     if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(scheduled_time)) {
//       const [year, month, day, hour, minute] = scheduled_time
//         .replace('T', ' ')
//         .split(/[- :]/)
//         .map(Number);
//       baseTime = new Date(year, month - 1, day, hour, minute);
//     } else {
//       baseTime = new Date(scheduled_time);
//     }

//     if (isNaN(baseTime.getTime())) {
//       return res.status(400).json({ error: 'Invalid scheduledTime format' });
//     }

//     const created = await ActiveProfileSchedule.create({
//       targetType,
//       targetId,
//       activeProfile,
//       scheduledTime: baseTime,
//       status: 'scheduled',
//     });

//     return res.status(201).json({
//       ok: true,
//       id: created.id,
//       targetType,
//       targetId,
//       activeProfile,
//       scheduledTime: created.scheduledTime,
//     });
//   } catch (err) {
//     console.error('❌ Failed to create active profile schedule:', err);
//     res.status(500).json({ error: 'Failed to create active profile schedule' });
//   }
// }

export async function createActiveProfileSchedule(req, res) {
  try {
    console.log('🔥 createActiveProfileSchedule body:', req.body);
    const job = await createActiveProfileJob(req.body || {});
    return res.status(201).json({
      ok: true,
      id: `job-${job.id}`,
      targetType: job.target_type,
      targetId: job.target_value,
      activeProfile: job.active_profile,
      scheduledTime: job.scheduled_time,
      schedule: toActiveProfileScheduleDto(job, 'job'),
      job,
    });
  } catch (err) {
    console.error('❌ Failed to create active profile schedule:', err);
    res.status(500).json({ error: 'Failed to create active profile schedule' });
  }
}


export async function cancelActiveProfileSchedule(req, res) {
  try {
    if (String(req.params.id || '').startsWith('job-')) {
      const jobId = String(req.params.id).replace(/^job-/, '');
      const job = await ActiveProfileJob.findByPk(jobId);
      if (!job) return res.status(404).json({ error: 'Active profile schedule not found' });
      job.status = 'cancelled';
      job.completed_at = new Date();
      await job.save();
      return res.json({ message: 'Active profile schedule cancelled successfully' });
    }

    const deleted = await ActiveProfileSchedule.destroy({
      where: { id: req.params.id },
    });
    if (!deleted) {
      return res.status(404).json({ error: 'Active profile schedule not found' });
    }
    res.json({ message: 'Active profile schedule cancelled successfully' });
  } catch (err) {
    console.error('❌ Failed to cancel active profile schedule:', err);
    res.status(500).json({ error: 'Failed to cancel active profile schedule' });
  }
}

// ---------------------------------------------------------------------------
// Per-Lantern Time Profiles (DB-backed by LanternProfile)
// Each lantern_id (e.g. "JRB3-01-A") owns its own profiles + active_profile
// JSON format stays exactly like config.json.p, just stored in Postgres.
// ---------------------------------------------------------------------------

/**
 * GET /api/time_profile/lantern/:lanternId
 *
 * Returns:
 * {
 *   lantern_id,
 *   eui64,           // optional, if you decide to bind later
 *   profiles: [...], // same structure as config.json.p
 *   active_profile
 * }
 *
 * If this lantern has no record yet, we return an empty profiles array,
 * and let the frontend decide what default to apply.
 */
export async function getLanternProfile(req, res) {
  const lanternId = String(req.params.lanternId || '').trim();

  if (!lanternId) {
    return res.status(400).json({ error: 'lanternId is required' });
  }

  try {
    const lp = await LanternProfile.findOne({ where: { lantern_id: lanternId } });

    // 🔍 always try to fetch bound eui64 from Device
    const boundEui64 = await resolveEui64ForLantern(lanternId);

    if (!lp) {
      // No profile row yet, but we might still know its EUI-64
      return res.json({
        lantern_id: lanternId,
        eui64: boundEui64 || null,
        profiles: [],
        active_profile: 0,
        is_new: true,
      });
    }

    return res.json({
      lantern_id: lp.lantern_id,
      eui64: lp.eui64 || boundEui64 || null,   // ✅ prefer stored, fallback to Device binding
      profiles: lp.profiles || [],
      active_profile: lp.active_profile ?? 0,
    });
  } catch (err) {
    console.error('[getLanternProfile] error:', err);
    return res.status(500).json({ error: 'Failed to load lantern profile' });
  }
}


/**
 * POST /api/time_profile/lantern/:lanternId
 *
 * Body example:
 * {
 *   "profiles": [ { "p_id": 0, "t_on": {...}, "t1": {...}, ..., "t_off": {...} }, ... ],
 *   "active_profile": 0,
 *   "eui64": "000B57FFFE123456"   // optional
 * }
 *
 * This is the "save" path: once you bind a lantern, you store its own copy
 * of the time profiles in DB with the exact config.json-like format.
 */
export async function saveLanternProfile(req, res) {
  const lanternId = String(req.params.lanternId || '').trim();

  if (!lanternId) {
    return res.status(400).json({ error: 'lanternId is required' });
  }

  const { profiles, active_profile, eui64 } = req.body || {};
  let normalizedProfiles;
  try {
    normalizedProfiles = normalizeProfileSet(profiles);
  } catch (err) {
    return res.status(400).json({
      error: err.message || 'Invalid profile set',
      details: err.details || [],
    });
  }

  if (!normalizedProfiles) {
    return res.status(400).json({ error: 'profiles (array) is required' });
  }

  const idx = Number(active_profile);
  const hasValidActive = Number.isFinite(idx) && idx >= 0 && idx <= 5;

  // 🔍 Decide finalEui64:
  //  1. Prefer eui64 from body if sent
  //  2. Else resolve from Device binding
  let finalEui64 = eui64 ? String(eui64).trim() : null;

  if (!finalEui64) {
    finalEui64 = await resolveEui64ForLantern(lanternId);
  }

  try {
    const [lp, created] = await LanternProfile.findOrCreate({
      where: { lantern_id: lanternId },
      defaults: {
        lantern_id: lanternId,
        profiles: normalizedProfiles,
        active_profile: hasValidActive ? idx : 0,
        eui64: finalEui64 || null,
      },
    });

    if (!created) {
      lp.profiles = normalizedProfiles;
      if (hasValidActive) {
        lp.active_profile = idx;
      }
      if (finalEui64) {
        lp.eui64 = finalEui64;
      }
      await lp.save();
    }

    return res.json({
      ok: true,
      lantern_id: lp.lantern_id,
      eui64: lp.eui64,
      profiles: lp.profiles,
      active_profile: lp.active_profile,
    });
  } catch (err) {
    console.error('[saveLanternProfile] error:', err);
    return res.status(500).json({ error: 'Failed to save lantern profile' });
  }
}



/**
 * GET /api/time_profile/group/:groupId/profile
 *
 * Stores group-owned profile bundles using the existing LanternProfile table.
 * Storage key is internal only: __GROUP__:<GROUP_ID>.
 * This avoids a migration while keeping group profile loading durable across page refresh.
 */
export async function getGroupProfile(req, res) {
  const groupId = String(req.params.groupId || '').trim();

  if (!groupId) {
    return res.status(400).json({ error: 'groupId is required' });
  }

  const ownerKey = groupProfileOwnerKey(groupId);

  try {
    const lp = await LanternProfile.findOne({ where: { lantern_id: ownerKey } });

    const [deviceCount, otbrCount] = await Promise.all([
      Device.count({ where: { group_id: groupId } }).catch(() => 0),
      Otbr.count({ where: { group_id: groupId } }).catch(() => 0),
    ]);

    if (!lp) {
      return res.json({
        ok: true,
        group_id: groupId,
        scope_type: 'group_id',
        scope_id: groupId,
        profile_owner_key: ownerKey,
        profiles: [],
        active_profile: 0,
        member_count: deviceCount + otbrCount,
        is_new: true,
      });
    }

    return res.json({
      ok: true,
      group_id: groupId,
      scope_type: 'group_id',
      scope_id: groupId,
      profile_owner_key: ownerKey,
      profiles: lp.profiles || [],
      active_profile: lp.active_profile ?? 0,
      member_count: deviceCount + otbrCount,
      is_new: false,
    });
  } catch (err) {
    console.error('[getGroupProfile] error:', err);
    return res.status(500).json({ error: 'Failed to load group profile' });
  }
}

/**
 * POST /api/time_profile/group/:groupId/profile
 *
 * Body:
 * {
 *   profiles: [ { p_id, t_on, t1..t5, t_off }, ... ],
 *   active_profile: 0..5
 * }
 */
export async function saveGroupProfile(req, res) {
  const groupId = String(req.params.groupId || '').trim();

  if (!groupId) {
    return res.status(400).json({ error: 'groupId is required' });
  }

  const { profiles, active_profile } = req.body || {};
  let normalizedProfiles;
  try {
    normalizedProfiles = normalizeProfileSet(profiles);
  } catch (err) {
    return res.status(400).json({
      error: err.message || 'Invalid profile set',
      details: err.details || [],
    });
  }

  if (!normalizedProfiles) {
    return res.status(400).json({ error: 'profiles (array) is required' });
  }

  const idx = Number(active_profile);
  const hasValidActive = Number.isInteger(idx) && idx >= 0 && idx <= 5;
  const ownerKey = groupProfileOwnerKey(groupId);

  try {
    const [lp, created] = await LanternProfile.findOrCreate({
      where: { lantern_id: ownerKey },
      defaults: {
        lantern_id: ownerKey,
        profiles: normalizedProfiles,
        active_profile: hasValidActive ? idx : 0,
        eui64: null,
      },
    });

    if (!created) {
      lp.profiles = normalizedProfiles;
      if (hasValidActive) lp.active_profile = idx;
      lp.eui64 = null;
      await lp.save();
    }

    return res.json({
      ok: true,
      group_id: groupId,
      scope_type: 'group_id',
      scope_id: groupId,
      profile_owner_key: ownerKey,
      profiles: lp.profiles,
      active_profile: lp.active_profile,
    });
  } catch (err) {
    console.error('[saveGroupProfile] error:', err);
    return res.status(500).json({ error: 'Failed to save group profile' });
  }
}

/**
 * POST /api/time_profile/group/:groupId/profile/active
 * Body: { active_profile: 0..5 }
 */
export async function setGroupActiveProfile(req, res) {
  const groupId = String(req.params.groupId || '').trim();
  const { active_profile } = req.body || {};

  if (!groupId) {
    return res.status(400).json({ error: 'groupId is required' });
  }

  const idx = Number(active_profile);
  if (!Number.isInteger(idx) || idx < 0 || idx > 5) {
    return res.status(400).json({ error: 'active_profile must be between 0–5' });
  }

  const ownerKey = groupProfileOwnerKey(groupId);

  try {
    const [lp] = await LanternProfile.findOrCreate({
      where: { lantern_id: ownerKey },
      defaults: {
        lantern_id: ownerKey,
        profiles: [],
        active_profile: idx,
        eui64: null,
      },
    });

    lp.active_profile = idx;
    await lp.save();

    return res.json({
      ok: true,
      group_id: groupId,
      profile_owner_key: ownerKey,
      active_profile: lp.active_profile,
    });
  } catch (err) {
    console.error('[setGroupActiveProfile] error:', err);
    return res.status(500).json({ error: 'Failed to update group active_profile' });
  }
}



/**
 * POST /api/time_profile/lantern/:lanternId/active
 *
 * Body:
 * { "active_profile": 0..5 }
 *
 * This only updates the DB owner of active_profile for that lantern.
 * It does NOT send MQTT by itself – you can still use setActiveProfileHandler
 * to push to the FTD when needed.
 */
export async function setLanternActiveProfile(req, res) {
  const lanternId = String(req.params.lanternId || '').trim();
  const { active_profile } = req.body || {};

  if (!lanternId) {
    return res.status(400).json({ error: 'lanternId is required' });
  }

  const idx = Number(active_profile);
  if (!Number.isFinite(idx) || idx < 0 || idx > 5) {
    return res.status(400).json({ error: 'active_profile must be between 0–5' });
  }

  try {
    const [lp] = await LanternProfile.findOrCreate({
      where: { lantern_id: lanternId },
      defaults: {
        lantern_id: lanternId,
        profiles: [],
        active_profile: idx,
      },
    });

    lp.active_profile = idx;
    await lp.save();

    return res.json({
      ok: true,
      lantern_id: lp.lantern_id,
      active_profile: lp.active_profile,
    });
  } catch (err) {
    console.error('[setLanternActiveProfile] error:', err);
    return res.status(500).json({ error: 'Failed to update lantern active_profile' });
  }
}


/**
 * POST /api/time_profile/send_time_profile_smart
 *
 * Body:
 * {
 *   index: 0..5,
 *   target_type: "lantern_id" | "group_id" | "eui64",
 *   target_value: "JRB3-01-A" | "G1" | "E4B3...",
 *   profile: { t_on, t1..t5, t_off },
 *   lantern_id?: "JRB3-01-A"
 * }
 *
 * Behaviour:
 * - lantern_id: resolve lantern -> Device -> (otbr_id, node_id, eui64) and send MQTT.
 * - eui64:      resolve Device by eui64 -> (otbr_id, node_id, lantern_id) and send MQTT.
 * - group_id:   find all devices in group, group by otbr_id, send one MQTT per OTBR with { group_id }.
 */
export async function sendTimeProfileSmart(req, res) {
  try {
    const job = await createTimeProfileJob(req.body || {});
    await executeTimeProfileJob(job.id);
    const fresh = await TimeProfileJob.findByPk(job.id);
    const attempts = await TimeProfileAttempt.findAll({
      where: { job_id: job.id },
      order: [['id', 'ASC']],
    });
    if (!FTD_TIME_PROFILE_PUSH_ENABLED) {
      return res.json({
        ok: true,
        status: 'blocked',
        reason: FTD_TIME_PROFILE_BLOCK_REASON,
        message: 'Time profile saved/queued in server only. Current Node-FTD firmware does not safely support remote /snode/time_profile update. Use Set Active Profile for existing profiles or deploy fixed FTD firmware before enabling push.',
        job: fresh || job,
        summary: {
          total: attempts.length,
          sent: attempts.filter((attempt) => attempt.status === 'sent').length,
          skipped: attempts.filter((attempt) => attempt.status === 'skipped').length,
          failed: attempts.filter((attempt) => attempt.status === 'failed').length,
        },
        attempts,
      });
    }
    return res.json({
      ok: true,
      message: `Time profile job ${job.id} processed`,
      job: fresh || job,
      attempts,
    });

    const {
      index,
      target_type,
      target_value,
      profile,
      lantern_id,
    } = req.body || {};

    const idx = Number(index);
    if (!Number.isInteger(idx) || idx < 0 || idx > 5) {
      return res.status(400).json({ error: 'index must be 0–5' });
    }

    if (!target_type || !['lantern_id', 'group_id', 'eui64'].includes(target_type)) {
      return res
        .status(400)
        .json({ error: 'target_type must be lantern_id, group_id, or eui64' });
    }

    const tv = normString(target_value);
    if (!tv) {
      return res.status(400).json({ error: 'target_value is required' });
    }

    // Normalise stages format: { t_on, t1..t5, t_off }
    const stageKeys = ['t_on', 't1', 't2', 't3', 't4', 't5', 't_off'];
    const enrichedProfile = {};
    for (const key of stageKeys) {
      const s = profile?.[key] || {};
      enrichedProfile[key] = {
        h: Number.isFinite(s.h) ? s.h : 0,
        m: Number.isFinite(s.m) ? s.m : 0,
        d: Number.isFinite(s.d) ? s.d : 0,
        en: s.en === undefined ? false : !!s.en,
      };
    }

    // ---------- CASE 1: single lantern by lantern_id ----------
    if (target_type === 'lantern_id') {
      const lanternId = tv.toUpperCase();
      const dev = await resolveLanternDevice(lanternId);   // uses getLanternBinding(Device)

      if (!dev) {
        return res
          .status(404)
          .json({ error: `No Device binding found for lantern_id ${lanternId}` });
      }

      if (!dev.otbr_id) {
        return res
          .status(400)
          .json({ error: 'Device is missing otbr_id' });
      }

      const payload = {
        index: idx,
        lantern_id: lanternId,
        // keep these as metadata if OTBR wants them
        node_id: dev.node_id,
        eui64: dev.eui64,
        ...enrichedProfile,
      };

      console.log('[sendTimeProfileSmart] single lantern ->', {
        lantern_id: lanternId,
        otbr_id: dev.otbr_id,
        node_id: dev.node_id,
        eui64: dev.eui64,
      });

      await publishTimeProfile(dev.otbr_id, payload);

      return res.json({
        ok: true,
        message: `Time profile ${idx} sent to lantern ${lanternId} via OTBR ${dev.otbr_id}`,
        target: {
          lantern_id: lanternId,
          node_id: dev.node_id,
          eui64: dev.eui64,
          otbr_id: dev.otbr_id,
        },
      });
    }

    // ---------- CASE 2: single device by EUI-64 ----------
    if (target_type === 'eui64') {
      const target = await resolveSmartEui64Target(tv);

      if (!target) {
        return res.status(404).json({
          error: `No Device or OTBR found for EUI-64 ${normHex(tv)}`,
        });
      }

      if (!target.otbr_id) {
        return res.status(400).json({
          error: 'Resolved target is missing otbr_id',
          target,
        });
      }

      const payload = {
        index: idx,
        target_type: 'eui64',
        target_value: target.eui64,

        // metadata
        eui64: target.eui64,
        lantern_id: target.lantern_id,
        node_id: target.node_id,
        target_kind: target.kind,

        // profile stages
        ...enrichedProfile,
      };

      console.log('[sendTimeProfileSmart] eui64 resolved ->', {
        kind: target.kind,
        lantern_id: target.lantern_id,
        eui64: target.eui64,
        otbr_id: target.otbr_id,
        node_id: target.node_id,
      });

      await publishTimeProfile(target.otbr_id, payload);

      return res.json({
        ok: true,
        message: `Time profile ${idx} sent to ${target.kind} EUI-64 ${target.eui64} via OTBR ${target.otbr_id}`,
        target,
        payload,
      });
    }

    // ---------- CASE 3: group by group_id (fan-out per target) ----------
    if (target_type === 'group_id') {
      const group_id = tv.toUpperCase();

      // Fetch only what we need
      const [devices, otbrs] = await Promise.all([
        Device.findAll({
          where: { group_id },
          attributes: ['eui64', 'otbr_id', 'node_id', 'lantern_id'],
        }),
        Otbr.findAll({
          where: { group_id },
          attributes: ['eui64', 'otbr_id', 'lantern_id', 'group_id'],
        }),
      ]);
      const rawTargets = [
        ...devices.map((d) => ({
          eui64: d.eui64 ? normHex(d.eui64) : '',
          otbr_id: d.otbr_id ? String(d.otbr_id).trim() : '',
          node_id: d.node_id ? String(d.node_id).trim().toUpperCase() : null,
          lantern_id: d.lantern_id ? String(d.lantern_id).trim().toUpperCase() : null,
          node_class: 'NODE_FTD',
          source: d,
        })),
        ...otbrs.map((o) => ({
          eui64: o.eui64 ? normHex(o.eui64) : '',
          otbr_id: o.otbr_id ? String(o.otbr_id).trim() : '',
          node_id: null,
          lantern_id: o.lantern_id ? String(o.lantern_id).trim().toUpperCase() : null,
          node_class: 'NODE_OTBR',
          source: o,
        })),
      ];
      const seenTargets = new Set();
      const targets = rawTargets.filter((target) => {
        const key = target.eui64 || `${target.node_class}:${target.lantern_id || target.otbr_id || ''}`;
        if (!key || seenTargets.has(key)) return false;
        seenTargets.add(key);
        return true;
      });

      if (!targets.length) {
        return res
          .status(404)
          .json({ error: `No devices or node-otbr found for group_id ${group_id}` });
      }

      // Group by OTBR and skip invalid registrations
      const byOtbr = new Map();
      const skipped = [];

      for (const target of targets) {
        const { otbr_id, eui64 } = target;

        if (!otbr_id || !eui64) {
          skipped.push({
            lantern_id: target.source?.lantern_id || null,
            node_id: target.source?.node_id || null,
            eui64: target.source?.eui64 || null,
            otbr_id: target.source?.otbr_id || null,
            node_class: target.node_class,
            reason: !otbr_id ? 'missing otbr_id' : 'missing eui64',
          });
          continue;
        }

        if (!byOtbr.has(otbr_id)) byOtbr.set(otbr_id, []);
        byOtbr.get(otbr_id).push({
          eui64,
          node_id: target.node_id,
          lantern_id: target.lantern_id,
          node_class: target.node_class,
        });
      }

      if (!byOtbr.size) {
        return res.status(400).json({
          error: 'Targets in group have no valid (otbr_id, eui64) to publish',
          skipped,
        });
      }

      // Optional throttle (recommended if group is large)
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const PER_DEVICE_DELAY_MS = 50;

      const results = [];
      for (const [otbr_id, devs] of byOtbr.entries()) {
        let sent = 0;

        for (const dev of devs) {
          const payload = {
            index: idx,
            group_id,            // metadata (optional but useful for logs)
            target_type: 'eui64',
            target_value: dev.eui64,
            eui64: dev.eui64,    // ✅ per-device targeting
            node_id: dev.node_id,
            lantern_id: dev.lantern_id,
            node_class: dev.node_class,
            ...enrichedProfile,  // t_on..t_off
          };

          await publishTimeProfile(otbr_id, payload);
          sent += 1;

          if (PER_DEVICE_DELAY_MS > 0) {
            await sleep(PER_DEVICE_DELAY_MS);
          }
        }

        results.push({ otbr_id, count: sent });
      }

      return res.json({
        ok: true,
        message: `Time profile ${idx} sent to group ${group_id} (${targets.length} target(s)) across ${results.length} OTBR(s)`,
        results,
        skipped,
      });
    }


    // ---------- CASE 3: group by group_id ----------
    // if (target_type === 'group_id') {
    //   const group_id = tv;
    //   const devices = await Device.findAll({
    //     where: { group_id },
    //   });

    //   if (!devices.length) {
    //     return res
    //       .status(404)
    //       .json({ error: `No devices found for group_id ${group_id}` });
    //   }

    //   // group devices by OTBR
    //   const byOtbr = new Map();
    //   for (const d of devices) {
    //     if (!d.otbr_id) continue;
    //     if (!byOtbr.has(d.otbr_id)) byOtbr.set(d.otbr_id, []);
    //     byOtbr.get(d.otbr_id).push(d);
    //   }

    //   if (!byOtbr.size) {
    //     return res
    //       .status(400)
    //       .json({ error: 'Devices in group have no otbr_id set' });
    //   }

    //   const results = [];
    //   for (const [otbr_id, devs] of byOtbr.entries()) {
    //     // Assuming OTBR understands group_id fanout
    //     const payload = {
    //       index: idx,
    //       group_id,
    //       ...enrichedProfile,
    //     };

    //     console.log('[sendTimeProfileSmart] group_id ->', {
    //       otbr_id,
    //       group_id,
    //       count: devs.length,
    //     });

    //     await publishTimeProfile(otbr_id, payload);
    //     results.push({ otbr_id, count: devs.length });
    //   }

    //   return res.json({
    //     ok: true,
    //     message: `Time profile ${idx} sent to group ${group_id} across ${results.length} OTBR(s)`,
    //     results,
    //   });
    // }

    // Should never reach here
    return res.status(400).json({ error: 'Unsupported target_type' });
  } catch (err) {
    console.error('[sendTimeProfileSmart] error:', err);
    return res.status(500).json({ error: 'MQTT publish failed', details: err.message });
  }
}



/**
 * POST /api/time_profile/set_active_smart
 *
 * Body:
 * {
 *   target_type: "lantern_id" | "group_id" | "eui64",
 *   target_value: "JRB3-01-A" | "G1" | "E4B3...",
 *   active_profile: 0..5,
 *   lantern_id?: "JRB3-01-A"
 * }
 *
 * Behaviour:
 * - lantern_id: resolve Device -> (otbr_id, ...) and call publishSetActiveProfile('lantern_id', lanternId, ap)
 * - eui64:      resolve Device -> (otbr_id, ...) and call publishSetActiveProfile('eui64', eui64, ap)
 * - group_id:   resolve devices, group by otbr_id, call publishSetActiveProfile('group_id', group_id, ap) per OTBR
 */
export async function setActiveProfileSmart(req, res) {
  try {
    const job = await createActiveProfileJob(req.body || {});
    await executeActiveProfileJob(job.id);
    const fresh = await ActiveProfileJob.findByPk(job.id);
    const attempts = await ActiveProfileAttempt.findAll({
      where: { job_id: job.id },
      order: [['id', 'ASC']],
    });
    return res.json({
      ok: true,
      message: `Active profile job ${job.id} processed`,
      job: fresh || job,
      summary: {
        total: attempts.length,
        sent: attempts.filter((attempt) => attempt.status === 'sent').length,
        skipped: attempts.filter((attempt) => attempt.status === 'skipped').length,
        failed: attempts.filter((attempt) => attempt.status === 'failed').length,
      },
      attempts,
    });

    let { target_type, target_value, active_profile, lantern_id } = req.body || {};

    if (!target_type || !['lantern_id', 'group_id', 'eui64'].includes(target_type)) {
      return res
        .status(400)
        .json({ error: 'target_type must be lantern_id, group_id, or eui64' });
    }

    const tv = normString(target_value);
    if (!tv) {
      return res.status(400).json({ error: 'target_value is required' });
    }

    const ap = Number(active_profile);
    if (!Number.isInteger(ap) || ap < 0 || ap > 5) {
      return res
        .status(400)
        .json({ error: 'active_profile must be an integer between 0–5' });
    }

    // ---------- CASE 1: single lantern by lantern_id ----------
    if (target_type === 'lantern_id') {
      const lanternId = tv.toUpperCase();
      const dev = await resolveLanternDevice(lanternId);

      if (!dev) {
        return res
          .status(404)
          .json({ error: `No Device binding found for lantern_id ${lanternId}` });
      }

      if (!dev.otbr_id) {
        return res
          .status(400)
          .json({ error: 'Device is missing otbr_id' });
      }

      await publishSetActiveProfile(
        dev.otbr_id,
        'lantern_id',
        lanternId,
        ap
      );

      return res.json({
        ok: true,
        message: `Active profile ${ap} command sent to lantern ${lanternId} via OTBR ${dev.otbr_id}`,
        target: {
          lantern_id: lanternId,
          node_id: dev.node_id,
          eui64: dev.eui64,
          otbr_id: dev.otbr_id,
        },
      });
    }

    // ---------- CASE 2: single device by EUI-64 ----------
    if (target_type === 'eui64') {
      const target = await resolveSmartEui64Target(tv);

      if (!target) {
        return res.status(404).json({
          error: `No Device or OTBR found for EUI-64 ${normHex(tv)}`,
        });
      }

      if (!target.otbr_id) {
        return res.status(400).json({
          error: 'Resolved target is missing otbr_id',
          target,
        });
      }

      await publishSetActiveProfile(
        target.otbr_id,
        'eui64',
        target.eui64,
        ap
      );

      return res.json({
        ok: true,
        message: `Active profile ${ap} command sent to ${target.kind} EUI-64 ${target.eui64} via OTBR ${target.otbr_id}`,
        target,
      });
    }

    // ---------- CASE 3: group by group_id (fan-out per device) ----------
    if (target_type === 'group_id') {
      const group_id = tv.toUpperCase();

      // Fetch only what we need (faster, cleaner)
      const devices = await Device.findAll({
        where: { group_id },
        attributes: ['eui64', 'otbr_id', 'node_id', 'lantern_id'],
      });

      if (!devices.length) {
        return res
          .status(404)
          .json({ error: `No devices found for group_id ${group_id}` });
      }

      // Group by OTBR, and skip bad rows
      const byOtbr = new Map();
      const skipped = [];

      for (const d of devices) {
        const otbr_id = d.otbr_id ? String(d.otbr_id).trim() : '';
        const eui64 = d.eui64 ? normHex(d.eui64) : '';

        if (!otbr_id || !eui64) {
          skipped.push({
            lantern_id: d.lantern_id || null,
            node_id: d.node_id || null,
            eui64: d.eui64 || null,
            otbr_id: d.otbr_id || null,
            reason: !otbr_id ? 'missing otbr_id' : 'missing eui64',
          });
          continue;
        }

        if (!byOtbr.has(otbr_id)) byOtbr.set(otbr_id, []);
        byOtbr.get(otbr_id).push({
          eui64,
          node_id: d.node_id ? String(d.node_id).trim().toUpperCase() : null,
          lantern_id: d.lantern_id ? String(d.lantern_id).trim().toUpperCase() : null,
        });
      }

      if (!byOtbr.size) {
        return res.status(400).json({
          error: 'Devices in group have no valid (otbr_id, eui64) to publish',
          skipped,
        });
      }

      // Publish per device (safe, OTBR does not need group fanout support)
      const results = [];
      for (const [otbr_id, devs] of byOtbr.entries()) {
        let sent = 0;

        for (const dev of devs) {
          await publishSetActiveProfile(
            otbr_id,
            'eui64',        // ✅ per-device targeting
            dev.eui64,
            ap
          );
          sent += 1;
        }

        results.push({ otbr_id, count: sent });
      }

      return res.json({
        ok: true,
        message: `Active profile ${ap} sent to group ${group_id} (${devices.length} devices) across ${results.length} OTBR(s)`,
        results,
        skipped,
      });
    }


    // ---------- CASE 3: group by group_id ----------
  //   if (target_type === 'group_id') {
  //     const group_id = tv;
  //     const devices = await Device.findAll({
  //       where: { group_id },
  //     });

  //     if (!devices.length) {
  //       return res
  //         .status(404)
  //         .json({ error: `No devices found for group_id ${group_id}` });
  //     }

  //     const byOtbr = new Map();
  //     for (const d of devices) {
  //       if (!d.otbr_id) continue;
  //       if (!byOtbr.has(d.otbr_id)) byOtbr.set(d.otbr_id, []);
  //       byOtbr.get(d.otbr_id).push(d);
  //     }

  //     if (!byOtbr.size) {
  //       return res
  //         .status(400)
  //         .json({ error: 'Devices in group have no otbr_id set' });
  //     }

  //     const results = [];
  //     for (const [otbr_id, devs] of byOtbr.entries()) {
  //       // assume OTBR can handle group_id fanout
  //       await publishSetActiveProfile(
  //         otbr_id,
  //         'group_id',
  //         group_id,
  //         ap
  //       );
  //       results.push({ otbr_id, count: devs.length });
  //     }

  //     return res.json({
  //       ok: true,
  //       message: `Active profile ${ap} scheduled for group ${group_id} on ${results.length} OTBR(s)`,
  //       results,
  //     });
  //   }

    return res.status(400).json({ error: 'Unsupported target_type' });
  } catch (err) {
    console.error('[setActiveProfileSmart] error:', err);
    return res.status(500).json({ error: 'MQTT publish failed', details: err.message });
  }
}

export async function createTimeProfileJobHandler(req, res) {
  try {
    const job = await createTimeProfileJob(req.body || {});
    if (!job.scheduled_time) {
      await executeTimeProfileJob(job.id);
    }
    const fresh = await job.constructor.findByPk(job.id);
    const attempts = await TimeProfileAttempt.findAll({
      where: { job_id: job.id },
      order: [['id', 'ASC']],
    });
    if (!FTD_TIME_PROFILE_PUSH_ENABLED) {
      return res.status(201).json({
        ok: true,
        status: 'blocked',
        reason: FTD_TIME_PROFILE_BLOCK_REASON,
        job: fresh || job,
        summary: {
          total: attempts.length,
          sent: attempts.filter((attempt) => attempt.status === 'sent').length,
          skipped: attempts.filter((attempt) => attempt.status === 'skipped').length,
          failed: attempts.filter((attempt) => attempt.status === 'failed').length,
        },
        attempts,
      });
    }
    return res.status(201).json({ ok: true, job: fresh || job, attempts });
  } catch (err) {
    console.error('[timeProfileJob] create failed:', err);
    return res.status(400).json({ ok: false, error: err.message });
  }
}

export async function listTimeProfileJobsHandler(req, res) {
  try {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));
    const rows = await listTimeProfileJobs(limit);
    return res.json({ rows, total: rows.length });
  } catch (err) {
    console.error('[timeProfileJob] list failed:', err);
    return res.status(500).json({ error: 'Failed to list time profile jobs' });
  }
}

export async function cancelTimeProfileJobHandler(req, res) {
  try {
    const job = await TimeProfileJob.findByPk(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    job.status = 'cancelled';
    job.completed_at = new Date();
    await job.save();
    return res.json({ ok: true, job });
  } catch (err) {
    console.error('[timeProfileJob] cancel failed:', err);
    return res.status(500).json({ error: 'Failed to cancel time profile job' });
  }
}

export async function createActiveProfileJobHandler(req, res) {
  try {
    const job = await createActiveProfileJob(req.body || {});
    if (!job.scheduled_time) {
      await executeActiveProfileJob(job.id);
    }
    const fresh = await job.constructor.findByPk(job.id);
    const attempts = await ActiveProfileAttempt.findAll({
      where: { job_id: job.id },
      order: [['id', 'ASC']],
    });
    return res.status(201).json({
      ok: true,
      job: fresh || job,
      summary: {
        total: attempts.length,
        sent: attempts.filter((attempt) => attempt.status === 'sent').length,
        skipped: attempts.filter((attempt) => attempt.status === 'skipped').length,
        failed: attempts.filter((attempt) => attempt.status === 'failed').length,
      },
      attempts,
    });
  } catch (err) {
    console.error('[activeProfileJob] create failed:', err);
    return res.status(400).json({ ok: false, error: err.message });
  }
}

export async function listActiveProfileJobsHandler(req, res) {
  try {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 100)));
    const rows = await listActiveProfileJobs(limit);
    return res.json({ rows, total: rows.length });
  } catch (err) {
    console.error('[activeProfileJob] list failed:', err);
    return res.status(500).json({ error: 'Failed to list active profile jobs' });
  }
}

export async function cancelActiveProfileJobHandler(req, res) {
  try {
    const job = await ActiveProfileJob.findByPk(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });
    job.status = 'cancelled';
    job.completed_at = new Date();
    await job.save();
    return res.json({ ok: true, job });
  } catch (err) {
    console.error('[activeProfileJob] cancel failed:', err);
    return res.status(500).json({ error: 'Failed to cancel active profile job' });
  }
}

export async function getTimeProfileJobHandler(req, res) {
  try {
    const job = await TimeProfileJob.findByPk(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const attempts = await TimeProfileAttempt.findAll({
      where: { job_id: job.id },
      order: [['id', 'ASC']],
    });

    return res.json({
      ok: true,
      job,
      attempts,
      summary: summarizeAttemptRows(attempts),
    });
  } catch (err) {
    console.error('[timeProfileJob] detail failed:', err);
    return res.status(500).json({ error: 'Failed to read time profile job' });
  }
}

export async function listTimeProfileJobAttemptsHandler(req, res) {
  try {
    const job = await TimeProfileJob.findByPk(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const attempts = await TimeProfileAttempt.findAll({
      where: { job_id: job.id },
      order: [['id', 'ASC']],
    });

    return res.json({
      ok: true,
      job_id: job.id,
      rows: attempts,
      summary: summarizeAttemptRows(attempts),
      total: attempts.length,
    });
  } catch (err) {
    console.error('[timeProfileJob] attempts list failed:', err);
    return res.status(500).json({ error: 'Failed to list time profile attempts' });
  }
}

export async function getActiveProfileJobHandler(req, res) {
  try {
    const job = await ActiveProfileJob.findByPk(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const attempts = await ActiveProfileAttempt.findAll({
      where: { job_id: job.id },
      order: [['id', 'ASC']],
    });

    return res.json({
      ok: true,
      job,
      attempts,
      summary: summarizeAttemptRows(attempts),
    });
  } catch (err) {
    console.error('[activeProfileJob] detail failed:', err);
    return res.status(500).json({ error: 'Failed to read active profile job' });
  }
}

export async function listActiveProfileJobAttemptsHandler(req, res) {
  try {
    const job = await ActiveProfileJob.findByPk(req.params.id);
    if (!job) return res.status(404).json({ error: 'Job not found' });

    const attempts = await ActiveProfileAttempt.findAll({
      where: { job_id: job.id },
      order: [['id', 'ASC']],
    });

    return res.json({
      ok: true,
      job_id: job.id,
      rows: attempts,
      summary: summarizeAttemptRows(attempts),
      total: attempts.length,
    });
  } catch (err) {
    console.error('[activeProfileJob] attempts list failed:', err);
    return res.status(500).json({ error: 'Failed to list active profile attempts' });
  }
}

export async function expectedProfileStateHandler(req, res) {
  try {
    const result = await getExpectedProfileState({
      eui64: req.query.eui64,
      lantern_id: req.query.lantern_id || req.query.lanternId,
      node_id: req.query.node_id || req.query.nodeId,
      group_id: req.query.group_id || req.query.groupId,
      at: req.query.at || req.query.ts,
    });
    return res.json({ ok: true, ...result });
  } catch (err) {
    console.error('[timeProfile] expected state failed:', err);
    return res.status(400).json({ ok: false, error: err.message });
  }
}

export async function popupProfileSummaryHandler(req, res) {
  try {
    const result = await getPopupProfileSummary({
      eui64: req.query.eui64,
      lantern_id: req.query.lantern_id || req.query.lanternId,
      node_id: req.query.node_id || req.query.nodeId,
      group_id: req.query.group_id || req.query.groupId,
      at: req.query.at || req.query.ts,
    });
    return res.json(result);
  } catch (err) {
    console.error('[timeProfile] popup summary failed:', err);
    return res.status(400).json({ ok: false, error: err.message });
  }
}

export async function resolveActiveProfileHandler(req, res) {
  try {
    const result = await resolveSavedProfileByActiveIndex({
      eui64: req.query.eui64,
      lantern_id: req.query.lantern_id || req.query.lanternId,
      node_id: req.query.node_id || req.query.nodeId,
      group_id: req.query.group_id || req.query.groupId,
      active_profile: req.query.active_profile ?? req.query.activeProfile,
      preferred_scope: req.query.preferred_scope || req.query.preferredScope || req.query.scope_type || req.query.scopeType,
    });
    return res.json(result);
  } catch (err) {
    const status = err.statusCode || 400;
    console.error('[timeProfile] resolve active profile failed:', err);
    return res.status(status).json({ ok: false, success: false, error: err.message });
  }
}
