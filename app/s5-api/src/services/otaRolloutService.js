import { Op } from 'sequelize';
import OtaJob from '../models/OtaJob.js';
import OtaAttempt from '../models/OtaAttempt.js';
import mqtt from '../config/mqtt.js';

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

function normalizeTargetClass(value) {
  const raw = String(value || 'node-otbr')
    .trim()
    .toLowerCase()
    .replace(/_/g, '-');
  if (['node-ftd', 'ftd', 'snode', 'ftd-eui64', 'ftd-eui64-list'].includes(raw)) return 'node-ftd';
  return 'node-otbr';
}

function normalizeEui64(value) {
  const cleaned = String(value || '')
    .replace(/[^a-fA-F0-9]/g, '')
    .toUpperCase();
  return cleaned.length > 0 ? cleaned : null;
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
