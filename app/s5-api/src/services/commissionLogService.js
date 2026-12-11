import CommissionLog from '../models/CommissionLog.js';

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
