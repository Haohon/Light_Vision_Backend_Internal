// s5-api/src/services/commissionLogService.js
import { col, fn, where } from 'sequelize';
import CommissionLog from '../models/CommissionLog.js';
import Device from '../models/Device.js';

function normalizeString(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text.length ? text : null;
}

export function normalizeEui64(value) {
  const raw = normalizeString(value);
  if (!raw) return null;

  const cleaned = raw.replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  return cleaned.length ? cleaned : null;
}

function extractEui64({ target_id, payload }) {
  return (
    normalizeEui64(payload?.eui64) ||
    normalizeEui64(payload?.target_id) ||
    normalizeEui64(payload?.node_id) ||
    normalizeEui64(target_id)
  );
}

async function findDeviceByEui64(eui64) {
  const normalized = normalizeEui64(eui64);
  if (!normalized) return null;

  return Device.findOne({
    where: where(fn('upper', col('eui64')), normalized),
  });
}

export async function isEui64AlreadyCommissioned({ target_id, payload }) {
  const eui64 = extractEui64({ target_id, payload });
  if (!eui64) return false;

  const device = await findDeviceByEui64(eui64);
  return device?.status === 'commissioned';
}

/**
 * Save commission audit log.
 *
 * Important:
 * We intentionally keep logs even if the device is already commissioned.
 * This prevents missing history when debugging repeated sends, OTBR replies,
 * or operator actions.
 */
export async function saveCommissionLog({
  otbr_id,
  target_id,
  status,
  step,
  message,
  payload,
  created_at,
}) {
  const safeOtbrId = normalizeString(otbr_id) || 'unknown';
  const safeTargetId =
    normalizeString(target_id) || extractEui64({ target_id, payload }) || 'unknown';
  const safeStatus = normalizeString(status) || 'INFO';
  const safeStep = normalizeString(step) || 'unknown';
  const safePayload = payload && typeof payload === 'object' ? payload : {};

  return CommissionLog.create({
    otbr_id: safeOtbrId,
    target_id: safeTargetId,
    status: safeStatus,
    step: safeStep,
    message: message || null,
    payload: safePayload,
    created_at: created_at || new Date(),
  });
}

export async function getCommissionHistory({
  otbr_id,
  target_id,
  status,
  limit = 100,
  offset = 0,
}) {
  const whereClause = {};

  if (normalizeString(otbr_id)) {
    whereClause.otbr_id = normalizeString(otbr_id);
  }

  if (normalizeString(target_id)) {
    whereClause.target_id = normalizeString(target_id);
  }

  if (normalizeString(status)) {
    whereClause.status = normalizeString(status);
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const safeOffset = Math.max(Number(offset) || 0, 0);

  const { rows, count } = await CommissionLog.findAndCountAll({
    where: whereClause,
    order: [['created_at', 'DESC']],
    limit: safeLimit,
    offset: safeOffset,
  });

  return {
    rows,
    count,
    limit: safeLimit,
    offset: safeOffset,
  };
}
