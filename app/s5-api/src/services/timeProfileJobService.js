import fs from 'fs';
import path from 'path';
import { Op, fn, col, where as sqlWhere } from 'sequelize';

import Device from '../models/Device.js';
import OTBR from '../models/OTBR.js';
import TimeProfileJob from '../models/TimeProfileJob.js';
import TimeProfileAttempt from '../models/TimeProfileAttempt.js';
import ActiveProfileJob from '../models/ActiveProfileJob.js';
import ActiveProfileAttempt from '../models/ActiveProfileAttempt.js';
import LanternProfile from '../models/LanternProfile.js';
import { publishSetActiveProfile, publishTimeProfile } from './mqttHandler.js';
import { normalizeTimeProfileForFtd } from './timeProfilePayload.js';

const CONFIG_PATH = path.join(process.cwd(), 'src/config/config.json');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const norm = (value) => String(value || '').trim();
const normUpper = (value) => norm(value).toUpperCase();
const normEui64 = (value) => norm(value).replace(/^0x/i, '').toUpperCase();
const groupProfileOwnerKey = (groupId) => `__GROUP__:${normUpper(groupId)}`;
const PROFILE_STAGE_KEYS = ['t_on', 't1', 't2', 't3', 't4', 't5', 't_off'];
const ENABLE_STAGE_KEYS = new Set(['t1', 't2', 't3', 't4', 't5']);
export const FTD_TIME_PROFILE_PUSH_ENABLED =
  String(process.env.FTD_TIME_PROFILE_PUSH_ENABLED || 'false')
    .trim()
    .toLowerCase() === 'true';
export const FTD_TIME_PROFILE_BLOCK_REASON =
  'Node-FTD firmware 1.0.1 crashes on /snode/time_profile. Profile saved in server DB only. Use set_active_profile for existing device profiles.';
const UNSAFE_TIME_PROFILE_DETAIL =
  'Node-FTD firmware currently cannot safely accept /snode/time_profile.';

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

function stageFromLegacyTime(stage = {}) {
  if (!stage.time) return stage;
  const [h = 0, m = 0] = String(stage.time || '00:00')
    .split(':')
    .map(Number);
  return {
    ...stage,
    h: Number.isFinite(h) ? h : stage.h,
    m: Number.isFinite(m) ? m : stage.m,
  };
}

function validateAndNormalizeFirmwareStage(key, stage = {}, path = key) {
  const errors = [];

  if (!stage || typeof stage !== 'object' || Array.isArray(stage)) {
    errors.push(`${path} must be an object`);
    stage = {};
  }

  stage = stageFromLegacyTime(stage);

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

  const out = {
    p_id: Number.isInteger(profileId) ? Math.max(0, Math.min(5, profileId)) : fallbackId,
  };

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

function assertNormalizedProfile(profile, label = 'profile') {
  const result = validateAndNormalizeFirmwareProfile(profile, Number(profile?.p_id ?? 0), label);
  if (result.errors.length) {
    const err = new Error('Invalid time profile');
    err.details = result.errors;
    throw err;
  }
  return result.profile;
}

function normalizeProfileSet(profiles, label = 'profiles') {
  if (!Array.isArray(profiles) || profiles.length === 0) return [];

  const errors = [];
  if (profiles.length < 6) {
    errors.push(`${label} must contain 6 profiles (p_id 0..5)`);
  }

  const normalized = Array.from({ length: 6 }, (_, index) => {
    const result = validateAndNormalizeFirmwareProfile(
      profiles[index] || {},
      index,
      `${label}[${index}]`,
    );
    errors.push(...result.errors);
    return result.profile;
  });

  if (errors.length) {
    const err = new Error('Invalid profile set');
    err.details = errors;
    throw err;
  }

  return normalized;
}

function normalizeStoredProfileSet(profiles, label = 'stored_profiles') {
  try {
    return normalizeProfileSet(profiles, label);
  } catch (err) {
    if (!Array.isArray(profiles) || profiles.length === 0) return [];

    const migrated = profiles.map((profile, index) => {
      if (Array.isArray(profile) && profile.length === 6) {
        return {
          p_id: index,
          t_on: profile[0],
          t1: profile[1],
          t2: profile[2],
          t3: profile[3],
          t4: profile[4],
          t5: profile[5],
          t_off: { h: 7, m: 0, d: 0 },
        };
      }
      return profile;
    });

    try {
      return normalizeProfileSet(migrated, label);
    } catch {
      return [];
    }
  }
}

function parseScheduleTime(value) {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    const [year, month, day, hour, minute] = value.replace('T', ' ').split(/[- :]/).map(Number);
    return new Date(year, month - 1, day, hour, minute);
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function normalizeProfileIndex(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }

  const raw = Number(value);

  // Frontend, backend DB, and firmware use literal profile IDs 0..5.
  // P0 = 0, P1 = 1, P2 = 2, P3 = 3, P4 = 4, P5 = 5.
  // Do not convert 1..6 to 0..5 here.
  if (!Number.isInteger(raw) || raw < 0 || raw > 5) {
    return null;
  }

  return raw;
}
function readConfigProfiles() {
  const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
  const config = JSON.parse(raw);
  const profiles = config.p || config.profiles || [];
  return Array.isArray(profiles) ? profiles : [];
}

async function readSavedProfilesForTarget(targetType, targetValue, targets = []) {
  let ownerKey = null;

  if (targetType === 'group_id') {
    ownerKey = groupProfileOwnerKey(targetValue);
  } else if (targetType === 'lantern_id') {
    ownerKey = normUpper(targetValue);
  } else if (targetType === 'eui64') {
    const firstLantern = targets.find((target) => target.lantern_id)?.lantern_id;
    if (firstLantern) ownerKey = normUpper(firstLantern);
  } else if (targetType === 'node_id') {
    const firstLantern = targets.find((target) => target.lantern_id)?.lantern_id;
    if (firstLantern) ownerKey = normUpper(firstLantern);
  }

  if (!ownerKey) return [];

  const row = await LanternProfile.findOne({ where: { lantern_id: ownerKey } });
  return normalizeProfileSet(row?.profiles || []);
}

export function buildFtdTimeProfilePayload(input = {}) {
  return normalizeTimeProfileForFtd(input);
}

function deviceTarget(device) {
  const json = device.toJSON ? device.toJSON() : device;
  return {
    lantern_id: json.lantern_id || null,
    eui64: normEui64(json.eui64),
    node_id: json.node_id || null,
    otbr_id: json.otbr_id || null,
    group_id: json.group_id || null,
    node_class: 'NODE_FTD',
  };
}

function otbrTarget(otbr) {
  const json = otbr.toJSON ? otbr.toJSON() : otbr;
  return {
    lantern_id: json.lantern_id || null,
    eui64: normEui64(json.eui64),
    node_id: null,
    otbr_id: json.otbr_id || null,
    group_id: json.group_id || null,
    node_class: 'NODE_OTBR',
  };
}

async function resolveSingleTarget(targetType, targetValue) {
  const value = norm(targetValue);
  if (!value) return [];

  if (targetType === 'eui64') {
    const eui64 = normEui64(value);
    const device = await Device.findOne({ where: { eui64 } });
    return device ? [deviceTarget(device)] : [];
  }

  if (targetType === 'lantern_id') {
    const lanternId = normUpper(value);
    const device = await Device.findOne({ where: { lantern_id: lanternId } });
    if (device) return [deviceTarget(device)];
    const otbr = await OTBR.findOne({ where: { lantern_id: lanternId } });
    return otbr ? [otbrTarget(otbr)] : [];
  }

  if (targetType === 'node_id') {
    const device = await Device.findOne({ where: { node_id: normUpper(value) } });
    return device ? [deviceTarget(device)] : [];
  }

  return [];
}

export function buildTimeProfileGroupTargets(devices = [], otbrs = []) {
  return validTargets([...devices.map(deviceTarget), ...otbrs.map(otbrTarget)]);
}

export async function resolveTimeProfileTargets(targetType, targetValue) {
  if (targetType === 'group_id') {
    const groupId = normUpper(targetValue);
    const groupWhere = sqlWhere(fn('upper', col('group_id')), groupId);
    const [devices, otbrs] = await Promise.all([
      Device.findAll({ where: groupWhere }),
      OTBR.findAll({ where: groupWhere }),
    ]);
    return buildTimeProfileGroupTargets(devices, otbrs);
  }

  return resolveSingleTarget(targetType, targetValue);
}

function validTargets(targets) {
  const seen = new Set();
  const out = [];
  for (const target of targets) {
    const key = target.eui64 || `${target.node_class}:${target.lantern_id}`;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(target);
  }
  return out;
}

export async function createTimeProfileJob(input = {}) {
  const targetType = input.target_type || input.targetType || 'eui64';
  const targetValue = input.target_value || input.targetId || input.targetValue;
  const scope = input.scope || 'single';
  const scheduledTime = parseScheduleTime(input.scheduled_time || input.scheduledTime);
  const gapSeconds = Math.max(0, Number(input.gap_seconds ?? input.gapSeconds ?? 2));
  const profileIndex = normalizeProfileIndex(
    input.index ??
      input.profile_index ??
      input.profileId ??
      input.p_id ??
      input.profile?.p_id ??
      input.ftd_payload?.index,
  );

  console.log(
    `TIME_PROFILE_JOB|event=normalize_index raw_index=${input.index ?? '-'} raw_profile_index=${input.profile_index ?? '-'} raw_p_id=${input.p_id ?? '-'} normalized=${profileIndex ?? '-'}`,
  );

  if (!['lantern_id', 'group_id', 'eui64', 'node_id'].includes(targetType)) {
    throw new Error('target_type must be lantern_id, group_id, eui64, or node_id');
  }
  if (!norm(targetValue)) throw new Error('target_value is required');
  if (!['single', 'full_set'].includes(scope)) throw new Error('scope must be single or full_set');
  if (scope === 'single' && profileIndex == null) throw new Error('profile index is required');

  const targets = validTargets(await resolveTimeProfileTargets(targetType, targetValue));
  if (!targets.length) throw new Error(`No targets found for ${targetType}:${targetValue}`);
  if (!FTD_TIME_PROFILE_PUSH_ENABLED) {
    console.log(
      `TIME_PROFILE_JOB|event=blocked reason=ftd_time_profile_push_disabled target_type=${targetType} target_value=${norm(targetValue)}`,
    );
    console.log(
      `TIME_PROFILE_JOB|event=db_saved_only profile_index=${profileIndex ?? '-'} scope=${scope} target=${norm(targetValue)}`,
    );
  }
  if (targetType === 'group_id') {
    const skippedCount = targets.filter((target) => !target.eui64 || !target.otbr_id).length;
    console.log(
      `TIME_PROFILE_JOB|event=resolve_group group_id=${normUpper(targetValue)} total=${targets.length} valid=${targets.length - skippedCount} skipped=${skippedCount}`,
    );
  }

  let singleProfile = null;
  let configProfiles = [];

  if (scope === 'single') {
    if (!input.profile) throw new Error('profile is required for single profile jobs');
    singleProfile = assertNormalizedProfile(
      { ...(input.profile || {}), p_id: profileIndex },
      `profile[${profileIndex}]`,
    );
  }

  if (scope === 'full_set') {
    // Priority order:
    // 1) full profile set sent by frontend for the current target
    // 2) saved DB profile bundle owned by the target/group
    // 3) global config.json fallback
    configProfiles = normalizeProfileSet(
      input.profiles || input.profile_set || [],
      'input.profiles',
    );
    if (!configProfiles.length) {
      configProfiles = await readSavedProfilesForTarget(targetType, targetValue, targets);
    }
    if (!configProfiles.length) {
      configProfiles = normalizeProfileSet(readConfigProfiles(), 'config.p');
    }
    if (!configProfiles.length) throw new Error('No profiles available for full_set job');
  }

  const indexes =
    scope === 'full_set'
      ? Array.from({ length: Math.min(configProfiles.length, 6) }, (_, index) => index)
      : [profileIndex];

  const job = await TimeProfileJob.create({
    target_mode: targetType === 'group_id' ? 'group' : 'single',
    target_type: targetType,
    target_value: norm(targetValue),
    profile_index: scope === 'single' ? profileIndex : null,
    scope,
    scheduled_time: scheduledTime,
    gap_seconds: gapSeconds,
    profile_snapshot: scope === 'single' ? singleProfile : null,
    target_snapshot: { count: targets.length, targets },
    status: scheduledTime ? 'scheduled' : 'created',
  });

  const attempts = [];
  for (const target of targets) {
    for (const index of indexes) {
      const profile = scope === 'full_set' ? configProfiles[index] : singleProfile;
      attempts.push({
        job_id: job.id,
        profile_index: index,
        lantern_id: target.lantern_id,
        eui64: target.eui64,
        otbr_id: target.otbr_id,
        node_id: target.node_id,
        node_class: target.node_class,
        group_id: target.group_id,
        payload_snapshot: profile || null,
        status:
          !FTD_TIME_PROFILE_PUSH_ENABLED || !target.eui64 || !target.otbr_id
            ? 'skipped'
            : 'pending',
        detail: !FTD_TIME_PROFILE_PUSH_ENABLED
          ? UNSAFE_TIME_PROFILE_DETAIL
          : target.eui64 && target.otbr_id
            ? null
            : 'missing eui64 or otbr_id',
      });
      if (!FTD_TIME_PROFILE_PUSH_ENABLED || !target.eui64 || !target.otbr_id) {
        const reason = !FTD_TIME_PROFILE_PUSH_ENABLED
          ? 'unsafe_ftd_time_profile_push'
          : !target.eui64
            ? 'missing_eui64'
            : 'missing_otbr_id';
        console.log(
          `TIME_PROFILE_JOB|event=skip_device reason=${reason} lantern_id=${target.lantern_id || '-'} eui64=${target.eui64 || '-'} otbr_id=${target.otbr_id || '-'}`,
        );
      }
    }
  }
  await TimeProfileAttempt.bulkCreate(attempts);
  return job;
}

export async function executeTimeProfileJob(jobId) {
  const job = await TimeProfileJob.findByPk(jobId);
  if (!job || ['completed', 'partial', 'failed', 'cancelled', 'running'].includes(job.status))
    return job;

  job.status = 'running';
  job.started_at = job.started_at || new Date();
  await job.save();

  const attempts = await TimeProfileAttempt.findAll({
    where: { job_id: job.id, status: 'pending' },
    order: [['id', 'ASC']],
  });

  let sent = 0;
  let failed = 0;
  const perOtbr = {};
  if (!FTD_TIME_PROFILE_PUSH_ENABLED) {
    for (const attempt of attempts) {
      attempt.status = 'skipped';
      attempt.detail = UNSAFE_TIME_PROFILE_DETAIL;
      await attempt.save();
      console.log(
        `TIME_PROFILE_JOB|event=skip_device reason=unsafe_ftd_time_profile_push eui64=${attempt.eui64 || '-'} otbr_id=${attempt.otbr_id || '-'}`,
      );
    }
    const skipped = await TimeProfileAttempt.count({
      where: { job_id: job.id, status: 'skipped' },
    });
    job.completed_at = new Date();
    job.status = 'partial';
    job.detail = `blocked=true reason=${FTD_TIME_PROFILE_BLOCK_REASON} sent=0 failed=0 skipped=${skipped} per_otbr={}`;
    await job.save();
    console.log(
      `TIME_PROFILE_JOB|event=blocked reason=ftd_time_profile_push_disabled target_type=${job.target_type} target_value=${job.target_value}`,
    );
    console.log(
      `TIME_PROFILE_JOB|event=complete job_id=${job.id} sent=0 skipped=${skipped} failed=0`,
    );
    return job;
  }

  for (const attempt of attempts) {
    try {
      attempt.status = 'sending';
      await attempt.save();
      const ftdPayload = buildFtdTimeProfilePayload({
        index: attempt.profile_index,
        profile: attempt.payload_snapshot || job.profile_snapshot,
      });
      console.log(
        `TIME_PROFILE_JOB|event=build_ftd_payload target=${attempt.eui64} index=${ftdPayload.index} payload=${JSON.stringify(ftdPayload)}`,
      );
      const payload = {
        ...ftdPayload,
        target_type: 'eui64',
        target_value: attempt.eui64,
        eui64: attempt.eui64,
        node_id: attempt.node_id,
        lantern_id: attempt.lantern_id,
        group_id: attempt.group_id,
        node_class: attempt.node_class,
      };
      console.log(
        `TIME_PROFILE_JOB|event=publish_device otbr_id=${attempt.otbr_id} eui64=${attempt.eui64} index=${ftdPayload.index}`,
      );
      await publishTimeProfile(attempt.otbr_id, payload);
      attempt.status = 'sent';
      attempt.sent_at = new Date();
      attempt.detail = null;
      sent += 1;
      perOtbr[attempt.otbr_id] = (perOtbr[attempt.otbr_id] || 0) + 1;
    } catch (error) {
      attempt.status = 'failed';
      attempt.detail = error.message;
      failed += 1;
    }
    await attempt.save();
    if (Number(job.gap_seconds) > 0) await sleep(Number(job.gap_seconds) * 1000);
  }

  const skipped = await TimeProfileAttempt.count({ where: { job_id: job.id, status: 'skipped' } });
  job.completed_at = new Date();
  job.status = failed > 0 || skipped > 0 ? (sent > 0 ? 'partial' : 'failed') : 'completed';
  job.detail = `sent=${sent} failed=${failed} skipped=${skipped} per_otbr=${JSON.stringify(perOtbr)}`;
  await job.save();
  console.log(
    `TIME_PROFILE_JOB|event=complete job_id=${job.id} sent=${sent} skipped=${skipped} failed=${failed}`,
  );
  return job;
}

export async function createActiveProfileJob(input = {}) {
  const targetType = input.target_type || input.targetType || 'eui64';
  const targetValue = input.target_value || input.targetId || input.targetValue;
  const activeProfile = normalizeProfileIndex(input.active_profile ?? input.activeProfile);
  console.log(
    `ACTIVE_PROFILE_JOB|event=normalize_active_profile raw_active_profile=${input.active_profile ?? '-'} raw_activeProfile=${input.activeProfile ?? '-'} normalized=${activeProfile ?? '-'}`,
  );
  const scheduledTime = parseScheduleTime(input.scheduled_time || input.scheduledTime);
  const gapSeconds = Math.max(0, Number(input.gap_seconds ?? input.gapSeconds ?? 2));

  if (activeProfile == null) throw new Error('active_profile must be between 0 and 5');
  if (!['lantern_id', 'group_id', 'eui64', 'node_id'].includes(targetType)) {
    throw new Error('target_type must be lantern_id, group_id, eui64, or node_id');
  }
  if (!norm(targetValue)) throw new Error('target_value is required');

  const targets = validTargets(await resolveTimeProfileTargets(targetType, targetValue));
  if (!targets.length) throw new Error(`No targets found for ${targetType}:${targetValue}`);
  if (targetType === 'group_id') {
    const skippedCount = targets.filter((target) => !target.eui64 || !target.otbr_id).length;
    console.log(
      `ACTIVE_PROFILE_JOB|event=resolve_group group_id=${normUpper(targetValue)} total=${targets.length} valid=${targets.length - skippedCount} skipped=${skippedCount}`,
    );
  }

  const job = await ActiveProfileJob.create({
    target_mode: targetType === 'group_id' ? 'group' : 'single',
    target_type: targetType,
    target_value: norm(targetValue),
    active_profile: activeProfile,
    scheduled_time: scheduledTime,
    gap_seconds: gapSeconds,
    target_snapshot: { count: targets.length, targets },
    profile_snapshot: input.profile || null,
    status: scheduledTime ? 'scheduled' : 'created',
  });

  await ActiveProfileAttempt.bulkCreate(
    targets.map((target) => {
      if (!target.eui64 || !target.otbr_id) {
        const reason = !target.eui64 ? 'missing_eui64' : 'missing_otbr_id';
        console.log(
          `ACTIVE_PROFILE_JOB|event=skip_device reason=${reason} lantern_id=${target.lantern_id || '-'} eui64=${target.eui64 || '-'} otbr_id=${target.otbr_id || '-'}`,
        );
      }
      return {
        job_id: job.id,
        active_profile: activeProfile,
        lantern_id: target.lantern_id,
        eui64: target.eui64,
        otbr_id: target.otbr_id,
        node_id: target.node_id,
        node_class: target.node_class,
        group_id: target.group_id,
        status: target.eui64 && target.otbr_id ? 'pending' : 'skipped',
        detail: target.eui64 && target.otbr_id ? null : 'missing eui64 or otbr_id',
      };
    }),
  );

  return job;
}

export async function executeActiveProfileJob(jobId) {
  const job = await ActiveProfileJob.findByPk(jobId);
  if (!job || ['completed', 'partial', 'failed', 'cancelled', 'running'].includes(job.status))
    return job;

  job.status = 'running';
  job.started_at = job.started_at || new Date();
  await job.save();

  const attempts = await ActiveProfileAttempt.findAll({
    where: { job_id: job.id, status: 'pending' },
    order: [['id', 'ASC']],
  });

  let sent = 0;
  let failed = 0;
  const perOtbr = {};
  for (const attempt of attempts) {
    try {
      attempt.status = 'sending';
      await attempt.save();
      console.log(
        `ACTIVE_PROFILE_JOB|event=publish_device otbr_id=${attempt.otbr_id} eui64=${attempt.eui64} active_profile=${attempt.active_profile}`,
      );
      await publishSetActiveProfile(
        attempt.otbr_id,
        'eui64',
        attempt.eui64,
        attempt.active_profile,
      );
      attempt.status = 'sent';
      attempt.sent_at = new Date();
      attempt.detail = null;
      sent += 1;
      perOtbr[attempt.otbr_id] = (perOtbr[attempt.otbr_id] || 0) + 1;
    } catch (error) {
      attempt.status = 'failed';
      attempt.detail = error.message;
      failed += 1;
    }
    await attempt.save();
    if (Number(job.gap_seconds) > 0) await sleep(Number(job.gap_seconds) * 1000);
  }

  const skipped = await ActiveProfileAttempt.count({
    where: { job_id: job.id, status: 'skipped' },
  });
  job.completed_at = new Date();
  job.status = failed > 0 || skipped > 0 ? (sent > 0 ? 'partial' : 'failed') : 'completed';
  job.detail = `sent=${sent} failed=${failed} skipped=${skipped} per_otbr=${JSON.stringify(perOtbr)}`;
  await job.save();
  console.log(
    `ACTIVE_PROFILE_JOB|event=complete job_id=${job.id} sent=${sent} skipped=${skipped} failed=${failed}`,
  );
  return job;
}

export async function runDueTimeProfileJobs(now = new Date()) {
  const jobs = await TimeProfileJob.findAll({
    where: { status: 'scheduled', scheduled_time: { [Op.lte]: now } },
    order: [['scheduled_time', 'ASC']],
  });
  for (const job of jobs) await executeTimeProfileJob(job.id);
  return jobs.length;
}

export async function runDueActiveProfileJobs(now = new Date()) {
  const jobs = await ActiveProfileJob.findAll({
    where: { status: 'scheduled', scheduled_time: { [Op.lte]: now } },
    order: [['scheduled_time', 'ASC']],
  });
  for (const job of jobs) await executeActiveProfileJob(job.id);
  return jobs.length;
}

export async function listTimeProfileJobs(limit = 100) {
  return TimeProfileJob.findAll({ order: [['createdAt', 'DESC']], limit });
}

export async function listActiveProfileJobs(limit = 100) {
  return ActiveProfileJob.findAll({ order: [['createdAt', 'DESC']], limit });
}

function malaysiaMinuteOfDay(date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kuala_Lumpur',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value || 0);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value || 0);
  return hour * 60 + minute;
}

function stageMinute(stage) {
  return Number(stage?.h || 0) * 60 + Number(stage?.m || 0);
}

function isStageEnabled(key, stage) {
  return !ENABLE_STAGE_KEYS.has(key) || stage?.en === true;
}

export function expectedBrightnessFromProfile(profile, at = new Date()) {
  const normalized = assertNormalizedProfile(profile || {}, 'expected_profile');
  const minute = malaysiaMinuteOfDay(at);
  const onMinute = stageMinute(normalized.t_on);
  const offMinute = stageMinute(normalized.t_off);
  const wrapsMidnight = onMinute > offMinute;

  let activeMinute = minute;
  let isWithinWindow = false;
  if (wrapsMidnight) {
    isWithinWindow = minute >= onMinute || minute < offMinute;
    if (minute < offMinute) activeMinute += 1440;
  } else {
    isWithinWindow = minute >= onMinute && minute < offMinute;
  }

  if (!isWithinWindow) {
    return {
      expected_brightness: 0,
      expected_on: false,
      active_stage: 'off',
      local_minute: minute,
    };
  }

  const stages = PROFILE_STAGE_KEYS.map((key) => {
    let stageAt = stageMinute(normalized[key]);
    if (wrapsMidnight && stageAt < onMinute) stageAt += 1440;
    return {
      key,
      minute: stageAt,
      dim: Number(normalized[key]?.d || 0),
      enabled: isStageEnabled(key, normalized[key]),
    };
  })
    .filter((stage) => stage.enabled)
    .sort((a, b) => a.minute - b.minute);

  let active = stages[0] || { key: 't_on', dim: 0 };
  for (const stage of stages) {
    if (stage.minute <= activeMinute) active = stage;
  }

  return {
    expected_brightness: active.dim,
    expected_on: active.dim > 0,
    active_stage: active.key,
    local_minute: minute,
  };
}

async function resolveExpectedTarget(input = {}) {
  if (input.eui64) {
    const targets = await resolveSingleTarget('eui64', input.eui64);
    return {
      ...(targets[0] || { eui64: normEui64(input.eui64) }),
      lantern_id: norm(input.lantern_id) || targets[0]?.lantern_id || null,
      group_id: norm(input.group_id) || targets[0]?.group_id || null,
      node_id: norm(input.node_id) || targets[0]?.node_id || null,
    };
  }
  if (input.lantern_id) {
    const targets = await resolveSingleTarget('lantern_id', input.lantern_id);
    return {
      ...(targets[0] || { lantern_id: normUpper(input.lantern_id) }),
      group_id: norm(input.group_id) || targets[0]?.group_id || null,
      node_id: norm(input.node_id) || targets[0]?.node_id || null,
    };
  }
  if (input.node_id) {
    const targets = await resolveSingleTarget('node_id', input.node_id);
    return {
      ...(targets[0] || { node_id: normUpper(input.node_id) }),
      group_id: norm(input.group_id) || targets[0]?.group_id || null,
    };
  }
  throw new Error('eui64, lantern_id, or node_id is required');
}

async function findProfileBundleForTarget(target) {
  const ownerKeys = [
    target.lantern_id ? normUpper(target.lantern_id) : null,
    target.group_id ? groupProfileOwnerKey(target.group_id) : null,
  ].filter(Boolean);

  for (const ownerKey of ownerKeys) {
    const row = await LanternProfile.findOne({ where: { lantern_id: ownerKey } });
    const profiles = normalizeStoredProfileSet(row?.profiles || []);
    if (profiles.length) {
      return {
        profiles,
        active_profile: normalizeProfileIndex(row.active_profile) ?? 0,
        source: ownerKey.startsWith('__GROUP__:') ? 'group_profile' : 'lantern_profile',
        source_id: ownerKey,
      };
    }
  }

  const profiles = normalizeProfileSet(readConfigProfiles(), 'config.p');
  return {
    profiles,
    active_profile: 0,
    source: 'config',
    source_id: 'config.json',
  };
}

// The profile a node is running at `at`: the last one sent to it, else its
// lantern's or group's stored profile, else config. Shared by
// getExpectedProfileState and getProfileSwitchOnWindow so both read the same one.
async function resolveActiveProfile(input = {}, at = new Date()) {
  const target = await resolveExpectedTarget(input);
  const activeAttempt = target.eui64
    ? await ActiveProfileAttempt.findOne({
        where: {
          eui64: target.eui64,
          status: 'sent',
          sent_at: { [Op.lte]: at },
        },
        order: [['sent_at', 'DESC']],
      })
    : null;

  const bundle = await findProfileBundleForTarget(target);
  const activeIndex =
    normalizeProfileIndex(activeAttempt?.active_profile) ?? bundle.active_profile ?? 0;

  const profileAttempt = target.eui64
    ? await TimeProfileAttempt.findOne({
        where: {
          eui64: target.eui64,
          profile_index: activeIndex,
          status: 'sent',
          sent_at: { [Op.lte]: at },
        },
        order: [['sent_at', 'DESC']],
      })
    : null;

  const profile = profileAttempt?.payload_snapshot || bundle.profiles[activeIndex];
  if (!profile) throw new Error(`No profile ${activeIndex} found for target`);
  return { target, profile, activeIndex, activeAttempt, profileAttempt, bundle };
}

/*
 * The minute of the day (Malaysia time) at which a profile first lights the
 * lamp: its t_on, or the first enabled stage after it with a level above 0.
 * Null when the profile never lights it. Read by the 19:00 carry-over
 * (powerUpCarryOverService), which starts at each node's own switch-on.
 */
export function profileSwitchOnMinute(profile) {
  const normalized = assertNormalizedProfile(profile || {}, 'switch_on_profile');
  const onMinute = stageMinute(normalized.t_on);
  const offMinute = stageMinute(normalized.t_off);
  const wrapsMidnight = onMinute > offMinute;
  const lit = PROFILE_STAGE_KEYS.filter((key) => key !== 't_off')
    .map((key) => {
      let minute = stageMinute(normalized[key]);
      if (wrapsMidnight && minute < onMinute) minute += 1440;
      return {
        key,
        minute,
        dim: Number(normalized[key]?.d || 0),
        enabled: isStageEnabled(key, normalized[key]),
      };
    })
    .filter((stage) => stage.enabled && stage.minute >= onMinute && stage.dim > 0)
    .sort((a, b) => a.minute - b.minute)[0];
  return lit ? lit.minute % 1440 : null;
}

// A node's switch-on and switch-off minutes from the profile it is running.
export async function getProfileSwitchOnWindow(input = {}) {
  const at = input.at ? new Date(input.at) : new Date();
  if (Number.isNaN(at.getTime())) throw new Error('at must be a valid date');
  const { profile, activeIndex, profileAttempt, bundle } = await resolveActiveProfile(input, at);
  const normalized = assertNormalizedProfile(profile, 'switch_on_profile');
  return {
    on_minute: profileSwitchOnMinute(normalized),
    off_minute: stageMinute(normalized.t_off),
    active_profile: activeIndex,
    profile_source: profileAttempt ? 'time_profile_attempt' : bundle.source,
    profile_source_id: profileAttempt?.id || bundle.source_id,
  };
}

export async function getExpectedProfileState(input = {}) {
  const at = input.at ? new Date(input.at) : new Date();
  if (Number.isNaN(at.getTime())) throw new Error('at must be a valid date');

  const { target, profile, activeIndex, activeAttempt, profileAttempt, bundle } =
    await resolveActiveProfile(input, at);

  const expected = expectedBrightnessFromProfile(profile, at);
  return {
    ...expected,
    eui64: target.eui64 || null,
    lantern_id: target.lantern_id || null,
    node_id: target.node_id || null,
    otbr_id: target.otbr_id || null,
    group_id: target.group_id || null,
    node_class: target.node_class || null,
    active_profile: activeIndex,
    profile_source: profileAttempt ? 'time_profile_attempt' : bundle.source,
    profile_source_id: profileAttempt?.id || bundle.source_id,
    active_source: activeAttempt ? 'active_profile_attempt' : bundle.source,
    active_source_id: activeAttempt?.id || bundle.source_id,
    at: at.toISOString(),
  };
}

export async function getPopupProfileSummary(input = {}) {
  const at = input.at ? new Date(input.at) : new Date();
  if (Number.isNaN(at.getTime())) throw new Error('at must be a valid date');

  const target = await resolveExpectedTarget(input);
  const bundle = await findProfileBundleForTarget(target);
  const activeIndex = normalizeProfileIndex(bundle.active_profile) ?? 0;
  const profile = bundle.profiles[activeIndex];
  if (!profile) throw new Error(`No profile ${activeIndex} found for target`);

  const normalizedProfile = assertNormalizedProfile(profile, 'popup_profile');
  const expected = expectedBrightnessFromProfile(normalizedProfile, at);

  return {
    ok: true,
    ...expected,
    eui64: target.eui64 || null,
    lantern_id: target.lantern_id || null,
    node_id: target.node_id || null,
    otbr_id: target.otbr_id || null,
    group_id: target.group_id || null,
    node_class: target.node_class || null,
    active_profile: activeIndex,
    profile_source: bundle.source,
    profile_source_id: bundle.source_id,
    active_source: bundle.source,
    active_source_id: bundle.source_id,
    profile: normalizedProfile,
    updated_at: new Date().toISOString(),
    at: at.toISOString(),
  };
}
