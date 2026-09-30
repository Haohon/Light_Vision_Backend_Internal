const PROFILE_STAGE_KEYS = ['t_on', 't1', 't2', 't3', 't4', 't5', 't_off'];
const OPTIONAL_STAGE_KEYS = ['t1', 't2', 't3', 't4', 't5'];
const ROUTING_FIELDS = [
  'target_type',
  'target_value',
  'eui64',
  'node_id',
  'lantern_id',
  'group_id',
  'node_class',
];
const ROUTING_FIELDS_FOR_FLAT_PAYLOAD = ROUTING_FIELDS;

function firstDefined(...values) {
  return values.find((value) => value !== undefined && value !== null && value !== '');
}

function requireInteger(value, min, max, path) {
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new Error(`${path} must be an integer from ${min} to ${max}`);
  }
  return num;
}

function requireStageNumber(stage, key, stageKey) {
  const num = Number(stage?.[key]);
  if (!Number.isFinite(num)) {
    throw new Error(`${stageKey}.${key} must be a valid number`);
  }
  return num;
}

function requireStageObject(stage, stageKey) {
  if (!stage || typeof stage !== 'object' || Array.isArray(stage)) {
    throw new Error(`${stageKey} is required`);
  }
  return stage;
}

function cleanRequiredStage(stage, stageKey, includeDim) {
  const source = requireStageObject(stage, stageKey);
  const out = {
    h: requireStageNumber(source, 'h', stageKey),
    m: requireStageNumber(source, 'm', stageKey),
  };

  if (includeDim) {
    out.d = requireStageNumber(source, 'd', stageKey);
  }

  return out;
}

function cleanFtdOffStage(stage) {
  const source = requireStageObject(stage, 't_off');
  return {
    h: requireStageNumber(source, 'h', 't_off'),
    m: requireStageNumber(source, 'm', 't_off'),
    d: source.d === undefined || source.d === null
      ? 0
      : requireStageNumber(source, 'd', 't_off'),
  };
}

function cleanOptionalStage(stage, stageKey) {
  if (stage === undefined || stage === null) return undefined;
  const source = requireStageObject(stage, stageKey);
  const out = {
    h: requireStageNumber(source, 'h', stageKey),
    m: requireStageNumber(source, 'm', stageKey),
  };

  if (source.d !== undefined && source.d !== null) {
    out.d = requireStageNumber(source, 'd', stageKey);
  }
  if (source.en !== undefined && source.en !== null) {
    out.en = !!source.en;
  }

  return out;
}

function profileInput(input = {}) {
  const ftdPayload = input.ftd_payload && typeof input.ftd_payload === 'object' && !Array.isArray(input.ftd_payload)
    ? input.ftd_payload
    : {};
  const nested = input.profile && typeof input.profile === 'object' && !Array.isArray(input.profile)
    ? input.profile
    : {};

  return { ...input, ...nested, ...ftdPayload };
}

export function normalizeTimeProfileForFtd(input = {}) {
  const source = profileInput(input);
  const index = requireInteger(
    firstDefined(
      input.index,
      input.profile_index,
      input.p_id,
      input.profile?.p_id,
      input.ftd_payload?.index
    ),
    0,
    5,
    'index'
  );

  const ftdPayload = {
    index,
    t_on: cleanRequiredStage(source.t_on, 't_on', true),
  };

  for (const key of OPTIONAL_STAGE_KEYS) {
    const stage = cleanOptionalStage(source[key], key);
    if (stage) ftdPayload[key] = stage;
  }

  ftdPayload.t_off = cleanFtdOffStage(source.t_off);
  return ftdPayload;
}

export const normalizeTimeProfileForFirmware = normalizeTimeProfileForFtd;

function inferTargetType(payload = {}) {
  if (payload.target_type) return payload.target_type;
  if (payload.eui64) return 'eui64';
  if (payload.group_id) return 'group_id';
  if (payload.node_id) return 'node_id';
  if (payload.lantern_id) return 'lantern_id';
  return null;
}

function inferTargetValue(payload = {}, targetType) {
  return firstDefined(
    payload.target_value,
    targetType === 'eui64' ? payload.eui64 : undefined,
    targetType === 'group_id' ? payload.group_id : undefined,
    targetType === 'node_id' ? payload.node_id : undefined,
    targetType === 'lantern_id' ? payload.lantern_id : undefined,
    payload.eui64
  );
}

export function buildCleanTimeProfilePayload(otbrId, payload = {}) {
  if (!otbrId) {
    throw new Error('otbr_id is required');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('time profile payload must be an object');
  }

  const targetType = inferTargetType(payload);
  const targetValue = inferTargetValue(payload, targetType);
  if (!targetType) {
    throw new Error('target_type is required for time profile routing');
  }
  if (!targetValue && !payload.eui64) {
    throw new Error('target_value or eui64 is required for time profile routing');
  }

  const flatPayload = normalizeTimeProfileForFtd(payload);
  const routedPayload = {
    target_type: targetType,
    target_value: targetValue || payload.eui64,
  };

  for (const field of ROUTING_FIELDS_FOR_FLAT_PAYLOAD.slice(2)) {
    if (payload[field] !== undefined && payload[field] !== null && payload[field] !== '') {
      routedPayload[field] = payload[field];
    }
  }

  return { ...flatPayload, ...routedPayload };
}
