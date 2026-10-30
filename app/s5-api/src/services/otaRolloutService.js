import { col, fn, Op, where } from 'sequelize';
import OtaJob from '../models/OtaJob.js';
import OtaAttempt from '../models/OtaAttempt.js';
import Otbr from '../models/OTBR.js';
import Device from '../models/Device.js';
import mqtt from '../config/mqtt.js';
import { listFtdTargetsForFilter, normalizeFilterSnapshot } from './ftdSelectionService.js';
import { isFtdOtaParentOtbrTarget } from './otaParentOtbrSupport.js';

const ACTIVE_ATTEMPT_STATUSES = ['publishing', 'received', 'downloading', 'verifying', 'rebooting'];
const TERMINAL_ATTEMPT_STATUSES = ['succeeded', 'failed', 'rejected'];
const VALID_DEVICE_STATUSES = [
  'received',
  'downloading',
  'verifying',
  'rebooting',
  'failed',
  'rejected',
  'valid',
  'rolled_back',
  'unreachable',
];
const SUPPORTED_FTD_HW = 'esp32-c6';
const DEFAULT_FTD_CHUNK_SIZE = 512;
const ATTEMPT_INSERT_BATCH_SIZE = 1000;
const OTA_HISTORY_DEFAULT_LIMIT = 20;
const OTA_HISTORY_MAX_LIMIT = 100;

function publish(topic, message, options = { qos: 1 }) {
  return new Promise((resolve, reject) => {
    mqtt.publish(topic, message, options, (err) => {
      if (err) {
        console.error(`[MQTT] Failed to publish to ${topic}:`, err);
        reject(err);
      } else {
        console.log(`[MQTT] Published to ${topic}: ${message}`);
        resolve();
      }
    });
  });
}

async function publishOtaUpdate({ otbrId, version, url, sha256, force = false }) {
  const topic = `otbr/${otbrId}/ota_update`;
  const payload = {
    target_type: 'otbr_id',
    target_value: otbrId,
    version,
    url,
    sha256,
    force: Boolean(force),
  };

  await publish(topic, JSON.stringify(payload), { qos: 1 });
  return { topic, payload };
}

async function publishFtdOtaUpdate({
  otbrId,
  targets,
  version,
  url,
  sha256,
  size,
  hw,
  imageId,
  chunkSize,
  force = false,
}) {
  const topic = `otbr/${otbrId}/ota_update`;
  const payload = {
    target_class: 'node-ftd',
    target_type: 'ftd_eui64_list',
    targets,
    version,
    url,
    size,
    sha256,
    hw,
    chunk_size: chunkSize,
    image_id: imageId,
    force: Boolean(force),
  };

  await publish(topic, JSON.stringify(payload), { qos: 1 });
  return { topic, payload };
}

function envFlag(name) {
  const value = String(process.env[name] || '')
    .trim()
    .toLowerCase();
  return ['1', 'true', 'yes', 'on'].includes(value);
}

function normalizeOtbrIds(body) {
  const raw = body.otbr_ids || body.otbrIds || body.targets || body.target_otbr_ids || [];
  const values = Array.isArray(raw) ? raw : [raw];
  const seen = new Set();

  return values
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .filter((value) => {
      if (seen.has(value)) return false;
      seen.add(value);
      return true;
    });
}

function normalizeTargetClass(value) {
  const raw = String(value || 'node-otbr')
    .trim()
    .toLowerCase()
    .replace(/_/g, '-');
  if (['node-ftd', 'ftd', 'snode', 'ftd-eui64', 'ftd-eui64-list'].includes(raw)) return 'node-ftd';
  return 'node-otbr';
}

function clampInt(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

function parseDateStart(value) {
  const raw = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseDateEnd(value) {
  const raw = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw}T23:59:59.999Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

function historyDateWhere({ range, from, to }) {
  const normalizedRange = String(range || '30d')
    .trim()
    .toLowerCase();
  const createdAt = {};
  const now = Date.now();

  if (normalizedRange === 'custom') {
    const fromDate = parseDateStart(from);
    const toDate = parseDateEnd(to);
    if (fromDate) createdAt[Op.gte] = fromDate;
    if (toDate) createdAt[Op.lte] = toDate;
  } else if (normalizedRange !== 'all') {
    const days = normalizedRange === '7d' ? 7 : normalizedRange === '90d' ? 90 : 30;
    createdAt[Op.gte] = new Date(now - days * 24 * 60 * 60 * 1000);
  }

  return Object.keys(createdAt).length ? createdAt : null;
}

function normalizeEui64(value) {
  const cleaned = String(value || '')
    .replace(/[^a-fA-F0-9]/g, '')
    .toUpperCase();
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeFtdEui64s(body) {
  const raw =
    body.ftd_eui64s ||
    body.ftdEui64s ||
    body.targets ||
    body.target_values ||
    body.targetValues ||
    [];
  const values = Array.isArray(raw) ? raw : [raw];
  const seen = new Set();

  return values
    .map(normalizeEui64)
    .filter(Boolean)
    .filter((value) => {
      if (seen.has(value)) return false;
      seen.add(value);
      return true;
    });
}

function normalizeSelectionMode(body) {
  const raw = String(body.selection_mode || body.selectionMode || '')
    .trim()
    .toLowerCase();
  if (raw === 'filter' || body.target_filter || body.targetFilter) return 'filter';
  return 'selected';
}

function plainValue(row, key) {
  return typeof row?.get === 'function' ? row.get(key) : row?.[key];
}

async function bulkCreateAttempts(rows) {
  for (let i = 0; i < rows.length; i += ATTEMPT_INSERT_BATCH_SIZE) {
    await OtaAttempt.bulkCreate(rows.slice(i, i + ATTEMPT_INSERT_BATCH_SIZE));
  }
}

function assertCommonFirmwareRequest(body) {
  const version = String(body.version || '').trim();
  const url = String(body.url || '').trim();
  const sha256 = String(body.sha256 || '')
    .trim()
    .toLowerCase();

  if (!version) {
    const err = new Error('version is required');
    err.status = 400;
    throw err;
  }

  if (!url) {
    const err = new Error('url is required');
    err.status = 400;
    throw err;
  }

  if (!/^https:\/\//i.test(url)) {
    const allowHttp = envFlag('OTA_ALLOW_INSECURE_HTTP_DEV');
    if (!allowHttp || !/^http:\/\//i.test(url)) {
      const err = new Error(
        'url must start with https:// unless OTA_ALLOW_INSECURE_HTTP_DEV is enabled for http://',
      );
      err.status = 400;
      throw err;
    }
  }

  if (!/^[a-f0-9]{64}$/i.test(sha256)) {
    const err = new Error('sha256 must be a 64-character hex string');
    err.status = 400;
    throw err;
  }

  return { version, url, sha256 };
}

function assertValidRequest(body) {
  const common = assertCommonFirmwareRequest(body);
  const otbrIds = normalizeOtbrIds(body);

  if (otbrIds.length === 0) {
    const err = new Error('At least one OTBR ID is required');
    err.status = 400;
    throw err;
  }

  return {
    otbrIds,
    ...common,
    force: body.force === true || body.force === 'true' || body.force === 1 || body.force === '1',
  };
}

function assertValidFtdRequest(body) {
  const common = assertCommonFirmwareRequest(body);
  const selectionMode = normalizeSelectionMode(body);
  const ftdEui64s = normalizeFtdEui64s(body);
  const targetFilter = normalizeFilterSnapshot(body.target_filter || body.targetFilter || {});
  const size = Number(body.size || body.image_size || body.imageSize);
  const chunkSize = Number(body.chunk_size || body.chunkSize || DEFAULT_FTD_CHUNK_SIZE);
  const hw = String(body.hw || '')
    .trim()
    .toLowerCase();
  const imageId = String(body.image_id || body.imageId || '').trim();

  if (selectionMode === 'selected' && ftdEui64s.length === 0) {
    const err = new Error('At least one FTD EUI64 is required');
    err.status = 400;
    throw err;
  }

  if (!Number.isInteger(size) || size <= 0) {
    const err = new Error('size is required and must be a positive integer');
    err.status = 400;
    throw err;
  }

  if (hw !== SUPPORTED_FTD_HW) {
    const err = new Error(`hw must be ${SUPPORTED_FTD_HW}`);
    err.status = 400;
    throw err;
  }

  if (!imageId) {
    const err = new Error('image_id is required');
    err.status = 400;
    throw err;
  }

  if (!Number.isInteger(chunkSize) || chunkSize <= 0 || chunkSize > 4096) {
    const err = new Error('chunk_size must be an integer between 1 and 4096');
    err.status = 400;
    throw err;
  }

  return {
    selectionMode,
    ftdEui64s,
    targetFilter,
    ...common,
    size,
    hw,
    imageId,
    chunkSize,
    force: body.force === true || body.force === 'true' || body.force === 1 || body.force === '1',
  };
}

async function loadJob(jobId) {
  const job = await OtaJob.findByPk(jobId);
  if (!job) return null;

  const attempts = await OtaAttempt.findAll({
    where: { job_id: job.id },
    order: [['sequence', 'ASC']],
  });

  const payload = job.toJSON();
  payload.attempts = attempts.map((attempt) => attempt.toJSON());
  payload.rollout_status = payload.rollout?.status || payload.status;
  return payload;
}

async function refreshJobProgress(jobId) {
  const job = await OtaJob.findByPk(jobId);
  const attempts = await OtaAttempt.findAll({
    where: { job_id: jobId },
    order: [['sequence', 'ASC']],
  });

  const labelFor = (a) => a.target_value || a.otbr_id;
  const success = attempts.filter((a) => a.status === 'succeeded').map(labelFor);
  const fail = attempts.filter((a) => ['failed', 'rejected'].includes(a.status)).map(labelFor);
  const pending = attempts.filter((a) => a.status === 'pending').map(labelFor);
  const active = attempts.filter((a) => ACTIVE_ATTEMPT_STATUSES.includes(a.status)).map(labelFor);
  const paused = fail.length > 0 && pending.length > 0;
  const completed = attempts.length > 0 && success.length === attempts.length;
  const previousRollout = job?.rollout && typeof job.rollout === 'object' ? job.rollout : {};

  await OtaJob.update(
    {
      status: completed
        ? 'completed'
        : paused
          ? 'failed'
          : fail.length > 0 && active.length === 0
            ? 'failed'
            : 'running',
      progress: { success, fail, pending, active },
      rollout: {
        ...previousRollout,
        status: completed
          ? 'completed'
          : paused
            ? 'paused'
            : fail.length > 0
              ? 'failed'
              : 'running',
        total: attempts.length,
        success: success.length,
        fail: fail.length,
        pending: pending.length,
        active: active.length,
      },
    },
    {
      where: { id: jobId },
    },
  );
}

async function publishNextAttempt(jobId) {
  const job = await OtaJob.findByPk(jobId);
  if (!job || job.status !== 'running') return null;

  const blocking = await OtaAttempt.findOne({
    where: {
      job_id: jobId,
      status: { [Op.in]: [...ACTIVE_ATTEMPT_STATUSES, 'failed', 'rejected'] },
    },
    order: [['sequence', 'ASC']],
  });

  if (blocking) {
    await refreshJobProgress(jobId);
    return blocking;
  }

  const next = await OtaAttempt.findOne({
    where: { job_id: jobId, status: 'pending' },
    order: [['sequence', 'ASC']],
  });

  if (!next) {
    await refreshJobProgress(jobId);
    return null;
  }

  await next.update({
    status: 'publishing',
    detail: 'publishing OTA command',
    progress: 0,
  });

  try {
    const published = await publishOtaUpdate({
      otbrId: next.otbr_id,
      version: next.version,
      url: next.url,
      sha256: next.sha256,
      force: next.force,
    });

    await next.update({
      status: 'publishing',
      detail: 'OTA command published',
      topic: published.topic,
      published_at: new Date(),
    });
  } catch (err) {
    await next.update({
      status: 'failed',
      detail: `MQTT publish failed: ${err.message}`,
      completed_at: new Date(),
    });
  }

  await refreshJobProgress(jobId);
  return next;
}

export async function createOtaRollout(body) {
  const targetClass = normalizeTargetClass(body?.target_class || body?.targetClass);
  if (targetClass === 'node-ftd') {
    return createFtdOtaRollout(body);
  }

  const request = assertValidRequest(body || {});

  const otbrs = await Otbr.findAll({
    where: {
      otbr_id: { [Op.in]: request.otbrIds },
      otbr_type: 'NODE_OTBR',
    },
    order: [['otbr_id', 'ASC']],
  });

  const foundIds = new Set(otbrs.map((otbr) => otbr.otbr_id));
  const missing = request.otbrIds.filter((otbrId) => !foundIds.has(otbrId));
  if (missing.length > 0) {
    const err = new Error(`Unknown or unsupported Node-OTBR target(s): ${missing.join(', ')}`);
    err.status = 400;
    throw err;
  }

  const job = await OtaJob.create({
    fw_id: request.version,
    targets: request.otbrIds,
    status: 'running',
    rollout: {
      status: 'running',
      target_class: 'node-otbr',
      total: request.otbrIds.length,
      success: 0,
      fail: 0,
      pending: request.otbrIds.length,
      active: 0,
      url: request.url,
      sha256: request.sha256,
      force: request.force,
    },
    progress: {
      success: [],
      fail: [],
      pending: request.otbrIds,
      active: [],
    },
  });

  await Promise.all(
    request.otbrIds.map((otbrId, index) =>
      OtaAttempt.create({
        job_id: job.id,
        otbr_id: otbrId,
        target_class: 'node-otbr',
        target_type: 'otbr_id',
        target_value: otbrId,
        parent_otbr_id: otbrId,
        sequence: index,
        version: request.version,
        url: request.url,
        sha256: request.sha256,
        force: request.force,
        status: 'pending',
      }),
    ),
  );

  await publishNextAttempt(job.id);
  return loadJob(job.id);
}

async function createFtdOtaRollout(body) {
  const request = assertValidFtdRequest(body || {});

  let orderedDevices = [];
  let targetValues = [];

  if (request.selectionMode === 'filter') {
    orderedDevices = await listFtdTargetsForFilter(request.targetFilter);
    if (orderedDevices.length === 0) {
      const err = new Error('No FTD targets match target_filter');
      err.status = 400;
      throw err;
    }
    targetValues = orderedDevices.map((device) => normalizeEui64(plainValue(device, 'eui64')));
  } else {
    const devices = await Device.findAll({
      where: where(fn('upper', col('eui64')), { [Op.in]: request.ftdEui64s }),
      order: [['eui64', 'ASC']],
    });

    const devicesByEui = new Map(devices.map((device) => [normalizeEui64(device.eui64), device]));
    const missing = request.ftdEui64s.filter((eui64) => !devicesByEui.has(eui64));
    if (missing.length > 0) {
      const err = new Error(`Unknown FTD target(s): ${missing.join(', ')}`);
      err.status = 400;
      throw err;
    }

    orderedDevices = request.ftdEui64s.map((eui64) => devicesByEui.get(eui64));
    targetValues = request.ftdEui64s;
  }

  const withoutParent = orderedDevices
    .filter((device) => !String(plainValue(device, 'otbr_id') || '').trim())
    .map((device) => normalizeEui64(plainValue(device, 'eui64')));
  if (withoutParent.length > 0) {
    const err = new Error(`FTD target(s) without parent OTBR: ${withoutParent.join(', ')}`);
    err.status = 400;
    throw err;
  }

  const parentOtbrIds = [
    ...new Set(
      orderedDevices
        .map((device) => String(plainValue(device, 'otbr_id') || '').trim())
        .filter(isFtdOtaParentOtbrTarget),
    ),
  ];

  if (parentOtbrIds.length === 0) {
    const err = new Error(
      'FTD target(s) without parent OTBR: no eligible parent OTBR IDs were provided',
    );
    err.status = 400;
    throw err;
  }

  const job = await OtaJob.create({
    fw_id: request.version,
    targets: request.selectionMode === 'filter' ? ['target_filter'] : targetValues,
    status: 'running',
    rollout: {
      status: 'running',
      target_class: 'node-ftd',
      selection_mode: request.selectionMode,
      target_filter: request.selectionMode === 'filter' ? request.targetFilter : null,
      phase: 'pilot',
      total: targetValues.length,
      success: 0,
      fail: 0,
      pending: targetValues.length,
      active: 0,
      url: request.url,
      size: request.size,
      sha256: request.sha256,
      hw: request.hw,
      image_id: request.imageId,
      chunk_size: request.chunkSize,
      force: request.force,
      policy: '1 pilot -> batches of 5 -> remaining',
    },
    progress: {
      success: [],
      fail: [],
      pending: targetValues,
      active: [],
    },
  });

  await bulkCreateAttempts(
    orderedDevices.map((device, index) => {
      const eui64 = normalizeEui64(plainValue(device, 'eui64'));
      const parentOtbrId = String(plainValue(device, 'otbr_id') || '').trim();
      return {
        job_id: job.id,
        otbr_id: parentOtbrId,
        target_class: 'node-ftd',
        target_type: 'ftd_eui64',
        target_value: eui64,
        parent_otbr_id: parentOtbrId,
        node_id: plainValue(device, 'node_id') || null,
        group_id: plainValue(device, 'group_id') || null,
        sequence: index,
        version: request.version,
        url: request.url,
        sha256: request.sha256,
        image_size: request.size,
        hw: request.hw,
        image_id: request.imageId,
        chunk_size: request.chunkSize,
        force: request.force,
        status: 'pending',
      };
    }),
  );

  const targetsByParent = new Map();
  for (const device of orderedDevices) {
    const parentOtbrId = String(plainValue(device, 'otbr_id') || '').trim();
    const eui64 = normalizeEui64(plainValue(device, 'eui64'));
    if (!targetsByParent.has(parentOtbrId)) {
      targetsByParent.set(parentOtbrId, []);
    }
    targetsByParent.get(parentOtbrId).push(eui64);
  }

  for (const [parentOtbrId, targets] of targetsByParent.entries()) {
    const attempts = await OtaAttempt.findAll({
      where: {
        job_id: job.id,
        parent_otbr_id: parentOtbrId,
        target_value: { [Op.in]: targets },
      },
    });

    await Promise.all(
      attempts.map((attempt) =>
        attempt.update({
          status: 'publishing',
          detail: 'publishing FTD OTA command to parent OTBR',
          progress: 0,
        }),
      ),
    );

    try {
      const published = await publishFtdOtaUpdate({
        otbrId: parentOtbrId,
        targets,
        version: request.version,
        url: request.url,
        sha256: request.sha256,
        size: request.size,
        hw: request.hw,
        imageId: request.imageId,
        chunkSize: request.chunkSize,
        force: request.force,
      });

      await Promise.all(
        attempts.map((attempt) =>
          attempt.update({
            detail: 'FTD OTA command published to parent OTBR',
            topic: published.topic,
            published_at: new Date(),
          }),
        ),
      );
    } catch (err) {
      await Promise.all(
        attempts.map((attempt) =>
          attempt.update({
            status: 'failed',
            detail: `MQTT publish failed: ${err.message}`,
            completed_at: new Date(),
          }),
        ),
      );
    }
  }

  await refreshJobProgress(job.id);
  return loadJob(job.id);
}

export async function listOtaRollouts({
  limit = OTA_HISTORY_DEFAULT_LIMIT,
  page = 1,
  range = '30d',
  from = '',
  to = '',
  status = '',
  targetClass = '',
} = {}) {
  const cappedLimit = clampInt(limit, OTA_HISTORY_DEFAULT_LIMIT, 1, OTA_HISTORY_MAX_LIMIT);
  const currentPage = clampInt(page, 1, 1, 100000);
  const whereClause = {};
  const dateWhere = historyDateWhere({ range, from, to });
  const normalizedStatus = String(status || '')
    .trim()
    .toLowerCase();
  const normalizedTargetClass = targetClass ? normalizeTargetClass(targetClass) : '';

  if (dateWhere) whereClause.createdAt = dateWhere;
  if (['running', 'completed', 'failed', 'paused'].includes(normalizedStatus)) {
    whereClause.rollout = { [Op.contains]: { status: normalizedStatus } };
  }
  if (normalizedTargetClass) {
    whereClause.rollout = {
      ...(whereClause.rollout || {}),
      [Op.contains]: {
        ...((whereClause.rollout && whereClause.rollout[Op.contains]) || {}),
        target_class: normalizedTargetClass,
      },
    };
  }

  const { rows: jobs, count } = await OtaJob.findAndCountAll({
    where: whereClause,
    order: [['createdAt', 'DESC']],
    limit: cappedLimit,
    offset: (currentPage - 1) * cappedLimit,
  });

  const result = [];
  for (const job of jobs) {
    result.push(await loadJob(job.id));
  }
  return {
    rows: result,
    total: count,
    page: currentPage,
    limit: cappedLimit,
  };
}

export async function getOtaRollout(id) {
  return loadJob(id);
}

export async function handleOtaStatusMessage(topic, payload, io = null) {
  if (!payload || payload.event !== 'ota_update_status') return false;

  const otbrId = String(payload.otbr_id || topic.split('/')[2] || '').trim();
  const targetClass = normalizeTargetClass(
    payload.node_class || payload.target_class || payload.target_type || payload.target,
  );
  const targetValue = normalizeEui64(payload.target_value || payload.eui64 || payload.ftd_eui64);
  const version = String(payload.version || '').trim();
  const deviceStatus = String(payload.status || payload.state || '')
    .trim()
    .toLowerCase();

  if (!otbrId || !VALID_DEVICE_STATUSES.includes(deviceStatus)) {
    return false;
  }

  const mappedStatus =
    deviceStatus === 'rebooting' || deviceStatus === 'valid'
      ? 'succeeded'
      : deviceStatus === 'rolled_back' || deviceStatus === 'unreachable'
        ? 'failed'
        : deviceStatus;

  const whereClause = {
    status: { [Op.in]: ['pending', ...ACTIVE_ATTEMPT_STATUSES] },
  };

  if (targetClass === 'node-ftd' && targetValue) {
    whereClause.target_class = 'node-ftd';
    whereClause.target_value = targetValue;
    whereClause.parent_otbr_id = otbrId;
    if (version) whereClause.version = version;
  } else {
    if (!version) return false;
    whereClause.target_class = 'node-otbr';
    whereClause.otbr_id = otbrId;
    whereClause.version = version;
  }

  const attempt = await OtaAttempt.findOne({
    where: whereClause,
    order: [['createdAt', 'DESC']],
  });

  if (!attempt) return false;

  const progress = Number.isFinite(Number(payload.progress))
    ? Math.max(0, Math.min(100, Number(payload.progress)))
    : attempt.progress;

  await attempt.update({
    status: mappedStatus,
    progress: ['rebooting', 'valid'].includes(deviceStatus) ? 100 : progress,
    detail: payload.detail || payload.reason || attempt.detail,
    raw_status: payload,
    last_status_at: new Date(),
    completed_at: TERMINAL_ATTEMPT_STATUSES.includes(mappedStatus)
      ? new Date()
      : attempt.completed_at,
  });

  await refreshJobProgress(attempt.job_id);

  const rollout = await loadJob(attempt.job_id);
  if (io && rollout) {
    io.emit('ota_rollout_update', rollout);
  }

  if (mappedStatus === 'succeeded' && attempt.target_class === 'node-otbr') {
    await publishNextAttempt(attempt.job_id);
  }

  return true;
}
