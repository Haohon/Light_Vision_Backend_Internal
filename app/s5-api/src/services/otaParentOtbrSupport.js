function normalizeOtbrType(value) {
  const raw = String(value || '')
    .trim()
    .toUpperCase()
    .replace(/-/g, '_');

  if (raw === 'NODE_OTBR' || raw === 'NODE_OTBR_GATEWAY' || raw === 'NODE_OTBR_MQTT') {
    return 'NODE_OTBR';
  }

  if (raw === 'R5_OTBR' || raw === 'RASPBERRY_PI_OTBR' || raw === 'R5_OTBR_GATEWAY') {
    return 'R5_OTBR';
  }

  return raw;
}

export function isSupportedFtdParentOtbrType(value) {
  const normalized = normalizeOtbrType(value);
  return normalized === 'NODE_OTBR' || normalized === 'R5_OTBR';
}

export function isFtdOtaParentOtbrTarget(value) {
  return String(value || '').trim().length > 0;
}

export function normalizeSupportedFtdParentOtbrType(value) {
  const normalized = normalizeOtbrType(value);
  return isSupportedFtdParentOtbrType(normalized) ? normalized : null;
}
