import { isAheadOfClock } from '../utils/deviceClock.js';
import {
  LAMP_DARK_BELOW_W,
  isDarkByPower,
  isLitByCurrent,
  isLitByPower,
} from './engineLampBand.js';

const DEFAULT_SELMOS_BASE_URL = 'http://175.139.231.133:8096/selmos-RestWS/rest/iot-feed';
/*
 * How old a SELMOS reading may be before this module calls the controller
 * 'stale' and reports lamp/supply state as unknown.
 *
 * ONE HOUR, and deliberately NOT the rule engine's selmosStaleSeconds, which
 * is three. The two look like the same number but are different axes, the
 * split described in the connectivity tests: this one answers "is the
 * controller still online", the engine's answers "is this reading recent
 * enough to classify at all". A reading can be too old to call the lantern
 * online while still being the best statement of what it last reported, which
 * is exactly what the engine should record. Collapsing them onto one knob
 * silently doubled how long a silent controller kept reporting as online.
 */
const SELMOS_STALE_SECONDS = 60 * 60;
const SELMOS_TIMEOUT_MS = Number(process.env.SELMOS_TIMEOUT_MS || 15000);
const SELMOS_STATUS_RETRY_DELAY_MS = Math.min(
  2_000,
  Math.max(0, Number(process.env.SELMOS_STATUS_RETRY_DELAY_MS || 1_000) || 1_000),
);
const SELMOS_STATUS_CACHE_TTL_MS = Math.min(
  60_000,
  Math.max(5_000, Number(process.env.SELMOS_STATUS_CACHE_TTL_MS || 25_000) || 25_000),
);
const SELMOS_LOW_VOLTAGE_THRESHOLD = Number(process.env.ANALYTICS_LOW_VOLTAGE_THRESHOLD || 180);
const SELMOS_HIGH_VOLTAGE_THRESHOLD = Number(process.env.ANALYTICS_HIGH_VOLTAGE_THRESHOLD || 260);
const SELMOS_POWER_LOSS_VOLTAGE_THRESHOLD = Number(
  process.env.ANALYTICS_POWER_LOSS_VOLTAGE_THRESHOLD || 50,
);
// Lamp lit or dark by the engine's band (engineLampBand.js). Until 23 Oct this
// feed had its own: lit from 30 W or 0.15 A, a lamp fault under 10 W.
const SELMOS_NAIVE_TIMESTAMP_OFFSET = /^[+-]\d{2}:?\d{2}$/.test(
  String(process.env.SELMOS_NAIVE_TIMESTAMP_OFFSET || '+08:00').trim(),
)
  ? String(process.env.SELMOS_NAIVE_TIMESTAMP_OFFSET || '+08:00').trim()
  : '+08:00';
export const SELMOS_SOURCE_TIMEZONE_OFFSET = SELMOS_NAIVE_TIMESTAMP_OFFSET;
const SELMOS_RAW_TELEMETRY_CACHE_TTL_MS = Math.min(
  60_000,
  Math.max(30_000, Number(process.env.SELMOS_RAW_TELEMETRY_CACHE_TTL_MS || 45_000) || 45_000),
);
const SELMOS_RAW_TELEMETRY_STALE_TTL_MS = Math.min(
  60 * 60_000,
  Math.max(
    60_000,
    Number(process.env.SELMOS_RAW_TELEMETRY_STALE_TTL_MS || 10 * 60_000) || 10 * 60_000,
  ),
);
const SELMOS_RAW_TELEMETRY_RETRY_DELAY_MS = Math.min(
  2_000,
  Math.max(0, Number(process.env.SELMOS_RAW_TELEMETRY_RETRY_DELAY_MS || 250) || 250),
);
// Healthy nodes answer status-history in ~100-300ms (p50 measured against the
// production feed); the long tail is uncommissioned nodes that hang until the
// timeout fires. Because the sweep retries once and then falls back to
// /nodes/{id}/status, every hanging node used to burn 3x an 8s timeout of a
// worker slot. The floor is 1s so the timeout can be tuned near the real
// response time, which is what actually governs sweep throughput.
const SELMOS_RAW_TELEMETRY_ATTEMPT_TIMEOUT_MS = Math.min(
  12_000,
  Math.max(1_000, Number(process.env.SELMOS_RAW_TELEMETRY_ATTEMPT_TIMEOUT_MS || 8_000) || 8_000),
);
const SELMOS_RAW_TELEMETRY_CACHE_MAX_ENTRIES = Math.min(
  2_000,
  Math.max(10, Number(process.env.SELMOS_RAW_TELEMETRY_CACHE_MAX_ENTRIES || 500) || 500),
);

// SELMOS parliament discovery / bulk-status resilience.
const SELMOS_PARLIAMENT_LIST_CACHE_TTL_MS = Math.max(
  60_000,
  Number(process.env.SELMOS_PARLIAMENT_LIST_CACHE_TTL_MS || 60 * 60_000) || 60 * 60_000,
);
const SELMOS_PARLIAMENT_LIST_STALE_TTL_MS = Math.max(
  SELMOS_PARLIAMENT_LIST_CACHE_TTL_MS,
  Number(process.env.SELMOS_PARLIAMENT_LIST_STALE_TTL_MS || 24 * 60 * 60_000) || 24 * 60 * 60_000,
);
const SELMOS_PARLIAMENT_FAILURE_BACKOFF_MS = Math.min(
  5 * 60_000,
  Math.max(5_000, Number(process.env.SELMOS_PARLIAMENT_FAILURE_BACKOFF_MS || 30_000) || 30_000),
);
const SELMOS_PARLIAMENT_CONCURRENCY = Math.max(
  1,
  Math.min(8, Number(process.env.SELMOS_PARLIAMENT_CONCURRENCY || 3) || 3),
);

const SELMOS_NODE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const selmosRawTelemetryCache = new Map();
const parliamentStatusRequests = new Map();
const parliamentStatusCache = new Map();
let parliamentListCache = null;

export function isSelmosConfigured() {
  return Boolean(process.env.SELMOS_USERNAME && process.env.SELMOS_PASSWORD);
}

/*
 * One switch for every pull from the SELMOS vendor API: the 5-minute status
 * sync, the per-minute raw sweep, the map's background refresh behind
 * /selmos/overview-points, and the drawer's per-node status-history fetch.
 * They all end in selmosFetch, so gating it there is what guarantees nothing
 * slips through. Turned off 2026-10-01 so SELMOS lanterns are driven only by
 * the heartbeat simulator; what is already stored keeps serving the map.
 */
export function isSelmosIngestEnabled() {
  return !['0', 'false', 'no', 'off'].includes(
    String(process.env.SELMOS_INGEST_ENABLED || 'true')
      .trim()
      .toLowerCase(),
  );
}

export function selmosIngestDisabledError() {
  const error = new Error('SELMOS ingestion is switched off (SELMOS_INGEST_ENABLED=false)');
  error.status = 503;
  error.code = 'selmos_ingest_disabled';
  return error;
}

export function isSelmosMergeEnabled() {
  const val = String(process.env.SELMOS_MERGE_ENABLED || '')
    .trim()
    .toLowerCase();
  if (val === 'false') return false;
  return true;
}

function selmosBaseUrl() {
  return String(process.env.SELMOS_BASE_URL || DEFAULT_SELMOS_BASE_URL).replace(/\/$/, '');
}

function basicAuthHeader() {
  const username = process.env.SELMOS_USERNAME;
  const password = process.env.SELMOS_PASSWORD;
  if (!username || !password) {
    const error = new Error('SELMOS credentials are not configured');
    error.status = 503;
    throw error;
  }

  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

async function selmosFetch(path, { timeoutMs = SELMOS_TIMEOUT_MS } = {}) {
  if (!isSelmosIngestEnabled()) throw selmosIngestDisabledError();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${selmosBaseUrl()}${path}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: basicAuthHeader(),
      },
      signal: controller.signal,
    });

    const contentType = response.headers.get('content-type') || '';
    const body = contentType.includes('application/json')
      ? await response.json()
      : await response.text();

    if (!response.ok) {
      const error = new Error(`SELMOS API ${response.status}: ${path}`);
      error.status = response.status;
      error.body = body;
      throw error;
    }

    return body;
  } catch (err) {
    if (err.name === 'AbortError') {
      const error = new Error(`SELMOS API timeout: ${path}`);
      error.status = 504;
      throw error;
    }
    if (!err.status) {
      const error = new Error(`SELMOS API network error: ${err.message}`);
      error.status = 502;
      error.cause = err;
      throw error;
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.items)) return value.items;
  if (Array.isArray(value?.data)) return value.data;
  if (Array.isArray(value?.rows)) return value.rows;
  return [];
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function nullableNumber(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  return finiteNumber(value);
}

function nullableText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
}

function normalizeToken(value) {
  return String(value || '')
    .trim()
    .toLowerCase();
}

export function canonicalizeSelmosParliament(value) {
  const original = String(value || '')
    .replace(/\s+/g, ' ')
    .trim();
  const normalized = original
    .replace(/^PARLIMEN\s+/i, '')
    .trim()
    .toUpperCase();
  if (normalized === 'BUKIT BINTANG 2') return 'Parlimen Bukit Bintang';
  return original || 'SELMOS';
}

export function validateSelmosNodeId(value) {
  const nodeId = String(value ?? '').trim();
  if (!nodeId || nodeId.length > 128 || !SELMOS_NODE_ID_PATTERN.test(nodeId)) {
    const error = new Error(
      'Invalid SELMOS node ID. Use 1-128 letters, numbers, dots, underscores, colons, or hyphens.',
    );
    error.status = 400;
    error.code = 'invalid_selmos_node_id';
    throw error;
  }
  return nodeId;
}

export function parseSelmosTimestampMs(value) {
  if (!value) return null;
  const normalized = String(value).trim().replace(' ', 'T');
  // SELMOS emits its report timestamps without an offset, in Malaysia time.
  // Attach it explicitly instead of relying on the Node process timezone.
  const timestamp = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)
    ? normalized
    : `${normalized}${SELMOS_NAIVE_TIMESTAMP_OFFSET}`;
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? parsed : null;
}

export function normalizeSelmosRawTelemetry(payload, fallbackNodeId = null) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    const error = new Error('SELMOS raw telemetry response must be a JSON object');
    error.status = 502;
    error.code = 'invalid_selmos_raw_telemetry';
    throw error;
  }

  const reportedAtMs = parseSelmosTimestampMs(payload.time_stamp);
  return {
    acknowledgement_code: nullableText(payload.ack_code),
    node_id: nullableText(payload.node_id) || nullableText(fallbackNodeId),
    reported_at: Number.isFinite(reportedAtMs) ? new Date(reportedAtMs).toISOString() : null,
    voltage: nullableNumber(payload.vrms),
    current: nullableNumber(payload.irms),
    active_power: nullableNumber(payload.pwr),
    on_control: nullableNumber(payload.on_ctrl),
    off_control: nullableNumber(payload.off_ctrl),
    dim: nullableNumber(payload.dim_ctrl),
    control_mode: nullableNumber(payload.ctrl_mode),
    lamp_control: nullableNumber(payload.lamp_ctrl),
    ac_status: nullableNumber(payload.ac_status),
    dc_status: nullableNumber(payload.dc_status),
    message_id: nullableText(payload.msg_id),
    satellite_info: nullableText(payload.siv),
    hdop: nullableText(payload.hdop),
    gps_time_fix: nullableNumber(payload.gps_timefix),
    zero_cross_detection: nullableNumber(payload.zcd),
    voltage_sensor: nullableNumber(payload.vsensor),
    auto_profile: nullableNumber(payload.auto_profile),
    queue_message: nullableNumber(payload.queue_msg),
    power_factor: nullableNumber(payload.pf),
    raw: { ...payload },
  };
}

export function normalizeSelmosLiveStatusFallback(payload, fallbackNodeId = null) {
  const latestStatus = payload?.latest_status ?? payload?.latestStatus;
  if (!latestStatus || typeof latestStatus !== 'object' || Array.isArray(latestStatus)) {
    const error = new Error('SELMOS live status response does not contain latest_status');
    error.status = 502;
    error.code = 'invalid_selmos_live_status';
    throw error;
  }

  const node = payload?.node && typeof payload.node === 'object' ? payload.node : {};
  const raw = {
    telemetry_source: 'live_status_fallback',
    node_id:
      nullableText(latestStatus.node_id) ||
      nullableText(latestStatus.node_name) ||
      nullableText(node.node) ||
      nullableText(fallbackNodeId),
    ack_code: nullableText(latestStatus.ack_code) || nullableText(latestStatus.final_status),
    time_stamp: nullableText(latestStatus.refresh_time) || nullableText(latestStatus.generate_time),
    vrms: latestStatus.vrms ?? latestStatus.voltage ?? null,
    irms: latestStatus.irms ?? latestStatus.current ?? null,
    pwr: latestStatus.pwr ?? latestStatus.active_power ?? null,
    dim_ctrl: latestStatus.dim_ctrl ?? latestStatus.dim ?? null,
  };

  return {
    ...normalizeSelmosRawTelemetry(raw, fallbackNodeId),
    telemetry_source: 'live_status_fallback',
  };
}

function pruneSelmosRawTelemetryCache(now = Date.now()) {
  for (const [key, entry] of selmosRawTelemetryCache.entries()) {
    if (entry.staleUntil <= now) selmosRawTelemetryCache.delete(key);
  }
  while (selmosRawTelemetryCache.size >= SELMOS_RAW_TELEMETRY_CACHE_MAX_ENTRIES) {
    const oldestKey = selmosRawTelemetryCache.keys().next().value;
    if (oldestKey === undefined) break;
    selmosRawTelemetryCache.delete(oldestKey);
  }
}

function isTransientSelmosError(error) {
  // Switched off on purpose: retrying only adds a delay before the same answer.
  if (error?.code === 'selmos_ingest_disabled') return false;
  const status = Number(error?.status);
  return (
    status === 408 ||
    status === 429 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status >= 500
  );
}

const wait = (delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs));

async function fetchSelmosRawHistoryWithRetry(nodeId, { fastFail = false } = {}) {
  const path = `/nodes/${encodeURIComponent(nodeId)}/status-history`;
  try {
    return await selmosFetch(path, { timeoutMs: SELMOS_RAW_TELEMETRY_ATTEMPT_TIMEOUT_MS });
  } catch (error) {
    // A node with a failure already on record is overwhelmingly likely to be
    // uncommissioned rather than briefly flaky, so it gets one attempt and no
    // retry. Retrying every known-bad node is what let a few thousand dead
    // rows consume most of the sweep's wall clock.
    if (fastFail || !isTransientSelmosError(error)) throw error;
    if (SELMOS_RAW_TELEMETRY_RETRY_DELAY_MS > 0) {
      await wait(SELMOS_RAW_TELEMETRY_RETRY_DELAY_MS);
    }
    return selmosFetch(path, { timeoutMs: SELMOS_RAW_TELEMETRY_ATTEMPT_TIMEOUT_MS });
  }
}

async function fetchSelmosRawTelemetry(nodeId, { fastFail = false } = {}) {
  try {
    return {
      payload: await fetchSelmosRawHistoryWithRetry(nodeId, { fastFail }),
      source: 'raw_status_history',
    };
  } catch (historyError) {
    // The reduced fields the live-status fallback would return are already
    // refreshed fleet-wide by the bulk parliament sync, so for a known-bad
    // node the fallback request buys nothing and costs another timeout.
    if (fastFail) throw historyError;
    try {
      const path = `/nodes/${encodeURIComponent(nodeId)}/status`;
      const payload = await selmosFetch(path, {
        timeoutMs: SELMOS_RAW_TELEMETRY_ATTEMPT_TIMEOUT_MS,
      });
      console.warn(
        `[selmos] raw status-history unavailable for ${nodeId}; using live node status fallback:`,
        historyError.message,
      );
      return {
        payload,
        source: 'live_status_fallback',
      };
    } catch (statusError) {
      historyError.liveStatusFallbackError = statusError;
      throw historyError;
    }
  }
}

function normalizeStatusToken(value) {
  return normalizeToken(value).replace(/[\s-]+/g, '_');
}

function hasExplicitPowerLoss(latestStatus = {}) {
  return [latestStatus?.status, latestStatus?.final_status, latestStatus?.secondary_status]
    .map(normalizeStatusToken)
    .some((value) =>
      ['cut', 'power_loss', 'power_cut', 'no_power', 'e2', 'ac_loss', 'ac_missing'].includes(value),
    );
}

function hasPowerLossEvidence(latestStatus = {}) {
  const voltage = finiteNumber(latestStatus?.voltage);
  if (hasExplicitPowerLoss(latestStatus)) return true;
  const finalStatus = normalizeStatusToken(latestStatus?.final_status);
  if (['off', '0'].includes(finalStatus)) return false;
  return voltage !== null && voltage < SELMOS_POWER_LOSS_VOLTAGE_THRESHOLD;
}

function hasSupplyVoltageFault(latestStatus = {}) {
  const voltage = finiteNumber(latestStatus?.voltage);
  return (
    voltage !== null &&
    voltage >= SELMOS_POWER_LOSS_VOLTAGE_THRESHOLD &&
    (voltage < SELMOS_LOW_VOLTAGE_THRESHOLD || voltage > SELMOS_HIGH_VOLTAGE_THRESHOLD)
  );
}

export function hasLanternLoadFault(latestStatus = {}) {
  const dim = finiteNumber(latestStatus?.dim);
  const activePower = finiteNumber(latestStatus?.active_power);
  const finalStatus = normalizeStatusToken(latestStatus?.final_status);
  // Full reported output with only standby-level power is contradictory live
  // evidence. Treat both OFF and FAULT controller reports as a lantern fault;
  // ordinary scheduled-off readings remain normal when reported dim is 0%.
  return (
    ['off', 'fault'].includes(finalStatus) &&
    dim !== null &&
    dim >= 100 &&
    activePower !== null &&
    isDarkByPower(activePower)
  );
}

function isFreshSelmosHeartbeat(refreshMs, nowMs = Date.now()) {
  return (
    Number.isFinite(refreshMs) &&
    !isAheadOfClock(refreshMs, nowMs) &&
    Math.max(0, nowMs - refreshMs) <= SELMOS_STALE_SECONDS * 1000
  );
}

function selmosPowerFactor(latestStatus = {}) {
  const reported = finiteNumber(latestStatus.power_factor ?? latestStatus.pf);
  if (reported !== null && reported >= 0 && reported <= 1) {
    return { value: reported, source: 'selmos_reported', confidence: 'reported' };
  }

  const voltage = finiteNumber(latestStatus.voltage);
  const current = finiteNumber(latestStatus.current);
  const activePower = finiteNumber(latestStatus.active_power);
  const apparentPower = voltage !== null && current !== null ? Math.abs(voltage * current) : null;
  if (activePower === null || apparentPower === null || apparentPower < 1) {
    return { value: null, source: null, confidence: 'unavailable' };
  }

  const ratio = Math.abs(activePower) / apparentPower;
  if (!Number.isFinite(ratio) || ratio > 1.2) {
    return { value: null, source: null, confidence: 'invalid' };
  }
  return {
    value: Number(Math.min(1, ratio).toFixed(3)),
    source: 'derived_from_active_power_voltage_current',
    confidence: isLitByCurrent(current) ? 'medium' : 'low_load',
  };
}

export function classifySelmosOperationalState(latestStatus = null, nowMs = Date.now()) {
  const refreshMs = parseSelmosTimestampMs(
    latestStatus?.refresh_time || latestStatus?.generate_time,
  );
  const dimLevel = finiteNumber(latestStatus?.dim);
  const brightness = dimLevel === null ? null : Math.max(0, Math.min(100, dimLevel));
  const powerFactor = selmosPowerFactor(latestStatus || {});

  if (!latestStatus || !isFreshSelmosHeartbeat(refreshMs, nowMs)) {
    return {
      controller_status: latestStatus ? 'stale' : 'offline',
      lamp_state: 'unknown',
      supply_status: 'unknown',
      confidence: 0,
      confidence_level: 'unknown',
      state_reason: 'SELMOS telemetry is missing or stale',
      dim_level: brightness,
      brightness,
      brightness_source: brightness === null ? null : 'selmos_reported_dim',
      power_factor: powerFactor.value,
      power_factor_source: powerFactor.source,
      power_factor_confidence: powerFactor.confidence,
      operational_status: 'offline',
    };
  }

  const voltage = finiteNumber(latestStatus.voltage);
  const current = finiteNumber(latestStatus.current);
  const activePower = finiteNumber(latestStatus.active_power);
  const explicitPowerLoss = hasExplicitPowerLoss(latestStatus);
  const finalStatus = normalizeStatusToken(latestStatus.final_status);
  const explicitlyOff = ['off', '0'].includes(finalStatus);
  const lowVoltageConfirmsLoss =
    voltage !== null && voltage < SELMOS_POWER_LOSS_VOLTAGE_THRESHOLD && !explicitlyOff;
  const supplyStatus =
    explicitPowerLoss || lowVoltageConfirmsLoss
      ? 'power_loss'
      : voltage === null || (explicitlyOff && voltage < SELMOS_POWER_LOSS_VOLTAGE_THRESHOLD)
        ? 'unknown'
        : voltage < SELMOS_LOW_VOLTAGE_THRESHOLD
          ? 'under_voltage'
          : voltage > SELMOS_HIGH_VOLTAGE_THRESHOLD
            ? 'over_voltage'
            : 'available';

  if (supplyStatus !== 'available' && supplyStatus !== 'unknown') {
    return {
      controller_status: 'online',
      lamp_state: supplyStatus === 'power_loss' ? 'off' : 'unknown',
      supply_status: supplyStatus,
      confidence: 0.99,
      confidence_level: 'high',
      state_reason:
        supplyStatus === 'power_loss'
          ? 'Voltage/status confirms loss of supply'
          : 'Supply voltage is outside the configured range',
      dim_level: brightness,
      brightness,
      brightness_source: brightness === null ? null : 'selmos_reported_dim',
      power_factor: powerFactor.value,
      power_factor_source: powerFactor.source,
      power_factor_confidence: powerFactor.confidence,
      operational_status: supplyStatus === 'power_loss' ? 'power_loss' : 'supply_fault',
    };
  }

  const powerEvidence = activePower === null ? null : isLitByPower(activePower);
  const currentEvidence = current === null ? null : isLitByCurrent(current);
  let lampState = 'unknown';
  let confidence = 0.35;
  let reason = 'Electrical lamp-load evidence is unavailable';

  if (powerEvidence !== null) {
    // Active power is the primary evidence of real lamp output. Current can
    // include reactive/driver standby current at low load and must not, by
    // itself, turn a valid low-power OFF reading into a sensor fault.
    lampState = powerEvidence ? 'on' : 'off';
    const currentAgrees = currentEvidence === null || currentEvidence === powerEvidence;
    confidence = currentAgrees ? 0.98 : 0.82;
    reason = powerEvidence
      ? `Active power is at or above ${LAMP_DARK_BELOW_W}W`
      : `Active power is below ${LAMP_DARK_BELOW_W}W and indicates standby/off`;
  } else if (currentEvidence !== null) {
    lampState = currentEvidence ? 'on' : 'off';
    confidence = 0.72;
    reason = 'Lamp state inferred from current because active power is unavailable';
  } else {
    if (['off', '0'].includes(finalStatus)) {
      lampState = 'off';
      confidence = 0.55;
      reason = 'No usable load readings; SELMOS final status reports OFF';
    } else if (['on', 'normal', '1'].includes(finalStatus)) {
      lampState = 'on';
      confidence = 0.55;
      reason = 'No usable load readings; SELMOS final status reports ON';
    }
  }

  if (lampState === 'on' && brightness !== null && brightness > 0 && brightness < 100)
    lampState = 'dim';

  return {
    controller_status: 'online',
    lamp_state: lampState,
    supply_status: supplyStatus,
    confidence: Number(confidence.toFixed(2)),
    confidence_level: confidence >= 0.9 ? 'high' : confidence >= 0.65 ? 'medium' : 'low',
    state_reason: reason,
    dim_level: brightness,
    brightness,
    brightness_source: brightness === null ? null : 'selmos_reported_dim',
    power_factor: powerFactor.value,
    power_factor_source: powerFactor.source,
    power_factor_confidence: powerFactor.confidence,
    operational_status: lampState,
  };
}

export function normalizeSelmosStatus(latestStatus = null, nowMs = Date.now()) {
  return classifySelmosOperationalState(latestStatus, nowMs).operational_status;
}

export function classifySelmosHealth(latestStatus = {}, status = '') {
  const normalizedStatus = normalizeStatusToken(status);
  const feedStatus = normalizeStatusToken(latestStatus?.status);
  const finalStatus = normalizeStatusToken(latestStatus?.final_status);
  const secondaryStatus = normalizeStatusToken(latestStatus?.secondary_status);
  const voltage = finiteNumber(latestStatus?.voltage);
  const activePower = finiteNumber(latestStatus?.active_power);
  const powerLoss = normalizedStatus === 'power_loss' || hasPowerLossEvidence(latestStatus);
  const supplyFault = normalizedStatus === 'supply_fault' || hasSupplyVoltageFault(latestStatus);
  const lanternFault = hasLanternLoadFault(latestStatus);
  const sensorToken =
    secondaryStatus.includes('sensor') ||
    finalStatus.includes('sensor') ||
    feedStatus.includes('sensor');
  // A raw SELMOS "fault" token has no electrical domain by itself. Keep it
  // as SUSPECT evidence; never promote it to SENSOR_FAULT without an explicit
  // sensor token or measurement proof.
  const unconfirmedFaultToken = [normalizedStatus, feedStatus, finalStatus, secondaryStatus].some(
    (value) => ['fault', 'faulty', 'abnormal', 'alarm', 'error'].includes(value),
  );

  if (!latestStatus || normalizedStatus === 'offline') {
    return {
      health_status: 'UNKNOWN',
      fault_code: 'NODE_OFFLINE',
      fault_domain: 'communication',
      severity: 'warning',
      lantern_faulty: false,
      confirmed: false,
      reason: 'SELMOS status is missing or stale',
    };
  }

  if (powerLoss) {
    return {
      health_status: 'CRITICAL',
      fault_code: 'SUPPLY_POWER_CUT',
      fault_domain: 'supply',
      severity: 'critical',
      lantern_faulty: false,
      confirmed: true,
      reason: 'SELMOS voltage/status indicates power loss',
    };
  }

  if (supplyFault && voltage !== null && voltage < SELMOS_LOW_VOLTAGE_THRESHOLD) {
    return {
      health_status: 'SUPPLY_FAULT',
      fault_code: 'SUPPLY_UNDERVOLTAGE',
      fault_domain: 'supply',
      severity: 'major',
      lantern_faulty: false,
      confirmed: true,
      reason: `SELMOS voltage ${voltage}V is below ${SELMOS_LOW_VOLTAGE_THRESHOLD}V`,
    };
  }

  if (supplyFault && voltage !== null && voltage > SELMOS_HIGH_VOLTAGE_THRESHOLD) {
    return {
      health_status: 'SUPPLY_FAULT',
      fault_code: 'SUPPLY_OVERVOLTAGE',
      fault_domain: 'supply',
      severity: 'major',
      lantern_faulty: false,
      confirmed: true,
      reason: `SELMOS voltage ${voltage}V is above ${SELMOS_HIGH_VOLTAGE_THRESHOLD}V`,
    };
  }

  if (lanternFault) {
    return {
      health_status: 'FAULTY',
      fault_code: 'LANTERN_LOW_LOAD_AT_FULL_DIM',
      fault_domain: 'lantern',
      severity: 'major',
      lantern_faulty: true,
      confirmed: true,
      reason: `SELMOS reports 100% dim/brightness but active power is below ${LAMP_DARK_BELOW_W}W`,
    };
  }

  if (sensorToken) {
    return {
      health_status: 'SENSOR_FAULT',
      fault_code: 'VOLTAGE_SENSOR_INCONSISTENT',
      fault_domain: 'sensor',
      severity: 'warning',
      lantern_faulty: false,
      confirmed: false,
      reason: 'SELMOS secondary status indicates sensor issue',
    };
  }

  if (unconfirmedFaultToken) {
    return {
      health_status: 'SUSPECT',
      fault_code: 'SELMOS_STATUS_FAULTY_UNCONFIRMED',
      fault_domain: 'selmos',
      severity: 'warning',
      lantern_faulty: false,
      confirmed: false,
      reason: 'SELMOS fault status is unconfirmed by lantern/load evidence',
    };
  }

  return {
    health_status: 'NORMAL',
    fault_code: normalizedStatus === 'off' ? 'NORMAL_STANDBY' : 'NORMAL',
    fault_domain: null,
    severity: 'normal',
    lantern_faulty: false,
    confirmed: true,
    reason:
      activePower !== null && activePower > 0
        ? 'SELMOS reports normal active load'
        : 'SELMOS reports normal status',
  };
}

export function normalizeSelmosNodeStatus(item = {}, nowMs = Date.now()) {
  const node = item.node || item;
  const latestStatus = item.latest_status ?? item.latestStatus ?? null;
  const lat = finiteNumber(node.latit ?? node.lat ?? node.latitude);
  const lng = finiteNumber(node.longi ?? node.lng ?? node.lon ?? node.longitude);
  const nodeId = String(node.node || latestStatus?.node_name || '').trim();
  const lanternId = String(node.lantern_id || nodeId).trim();
  const operational = classifySelmosOperationalState(latestStatus, nowMs);
  const status = operational.operational_status;
  const classification = classifySelmosHealth(latestStatus, status);
  const displayStatus = classification.lantern_faulty ? 'faulty' : status;
  const refreshMs = parseSelmosTimestampMs(
    latestStatus?.refresh_time || latestStatus?.generate_time,
  );
  const brightness = finiteNumber(latestStatus?.dim);
  const heartbeatAgeSeconds = refreshMs
    ? Math.max(0, Math.round((nowMs - refreshMs) / 1000))
    : null;

  return {
    lantern_id: lanternId,
    eui64: '',
    node_id: nodeId,
    node_class: node.node_type || 'selmos',
    group_id: '',
    otbr_id: '',
    lat,
    lng,
    status: displayStatus,
    current_state: operational.lamp_state,
    lamp_state: operational.lamp_state,
    controller_status: operational.controller_status,
    supply_status: operational.supply_status,
    confidence: operational.confidence,
    confidence_level: operational.confidence_level,
    state_reason: classification.reason || operational.state_reason,
    brightness,
    dim_level: brightness,
    brightness_source: operational.brightness_source,
    expected_on: null,
    last_seen: latestStatus?.refresh_time || latestStatus?.generate_time || null,
    heartbeat_age_seconds: heartbeatAgeSeconds,
    glow_intensity:
      operational.lamp_state === 'on' || operational.lamp_state === 'dim'
        ? Number(Math.max(0.45, Math.min(1, (brightness ?? 100) / 100)).toFixed(2))
        : 0,
    parlimen: canonicalizeSelmosParliament(
      node.parliament_description || node.parliament || node.parliament_id || 'SELMOS',
    ),
    jalan: node.street_code || null,
    active_profile: null,
    auto_profile: null,
    control_profile: null,
    lamp_mode: latestStatus?.manual ?? '',
    vrms: latestStatus?.voltage ?? null,
    irms: latestStatus?.current ?? null,
    power: latestStatus?.active_power ?? null,
    pwr: latestStatus?.active_power ?? null,
    pf: operational.power_factor,
    power_factor: operational.power_factor,
    power_factor_source: operational.power_factor_source,
    power_factor_confidence: operational.power_factor_confidence,
    issue_status: ['faulty', 'power_loss', 'supply_fault', 'offline'].includes(displayStatus)
      ? displayStatus
      : null,
    lantern_fault_code: classification.lantern_faulty ? classification.fault_code : null,
    lantern_fault_label: classification.lantern_faulty ? 'Full dim with low active power' : null,
    lantern_fault_status: classification.lantern_faulty ? 'ACTIVE' : 'NORMAL',
    expected_pwm: null,
    expected_state: null,
    actual_state: operational.lamp_state,
    selmos_reported_state: latestStatus?.final_status || latestStatus?.status || null,
    availability_status: operational.controller_status === 'online' ? 'ONLINE' : 'STALE',
    lantern_fault_reason: classification.lantern_faulty ? classification.reason : null,
    mains_status:
      operational.supply_status === 'power_loss'
        ? 'POWER_LOSS'
        : operational.supply_status.toUpperCase(),
    power_loss_status: operational.supply_status === 'power_loss' ? 'ACTIVE' : 'NORMAL',
    power_loss_reason: operational.supply_status === 'power_loss' ? classification.reason : null,
    blackout_status: null,
    group_blackout_active: false,
    blackout_affected_count: 0,
    blackout_required_count: 0,
    blackout_largest_continuous_cluster: 0,
    blackout_group_id: null,
    blackout_incident_id: null,
    ...classification,
    expected_power_w: null,
    load_ratio: null,
    source: 'selmos',
    data_source: 'selmos',
    selmos_node: node,
    selmos_latest_status: latestStatus,
  };
}

export async function listParliaments() {
  const now = Date.now();

  if (parliamentListCache && parliamentListCache.expiresAt > now) {
    return parliamentListCache.payload;
  }

  let lastError = null;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const payload = await selmosFetch('/parliaments');
      const fetchedAt = Date.now();

      parliamentListCache = {
        payload,
        fetchedAt,
        expiresAt: fetchedAt + SELMOS_PARLIAMENT_LIST_CACHE_TTL_MS,
        staleUntil: fetchedAt + SELMOS_PARLIAMENT_LIST_STALE_TTL_MS,
      };

      return payload;
    } catch (error) {
      lastError = error;

      if (attempt >= 2 || !isTransientSelmosError(error)) {
        break;
      }

      if (SELMOS_STATUS_RETRY_DELAY_MS > 0) {
        await wait(SELMOS_STATUS_RETRY_DELAY_MS);
      }
    }
  }

  if (parliamentListCache && parliamentListCache.staleUntil > Date.now()) {
    console.warn(
      '[selmos] parliament discovery unavailable; using last-known-good parliament list:',
      lastError?.message,
    );

    // Short backoff prevents every caller from immediately retrying an
    // already-failing upstream endpoint.
    parliamentListCache.expiresAt = Date.now() + SELMOS_PARLIAMENT_FAILURE_BACKOFF_MS;
    return parliamentListCache.payload;
  }

  throw lastError;
}

export async function listNodes({ parliamentId, parliament } = {}) {
  if (parliamentId) {
    return selmosFetch(`/nodes?parliament_id=${encodeURIComponent(parliamentId)}`);
  }
  if (parliament) {
    return selmosFetch(`/nodes?parliament=${encodeURIComponent(parliament)}`);
  }

  const error = new Error('Missing parliament_id or parliament query parameter');
  error.status = 400;
  throw error;
}

export async function listParliamentNodes(parliamentId) {
  return selmosFetch(`/parliaments/${encodeURIComponent(parliamentId)}/nodes`);
}

export async function getNodeStatus(nodeId) {
  return selmosFetch(`/nodes/${encodeURIComponent(nodeId)}/status`);
}

export async function getNodeStatusHistory(nodeId, { fastFail = false } = {}) {
  const validatedNodeId = validateSelmosNodeId(nodeId);
  const cacheKey = validatedNodeId.toUpperCase();
  const now = Date.now();
  const cached = selmosRawTelemetryCache.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.promise;

  pruneSelmosRawTelemetryCache(now);

  const staleEntry = cached?.staleUntil > now ? cached : null;
  const nextEntry = {
    expiresAt: now + SELMOS_RAW_TELEMETRY_CACHE_TTL_MS,
    staleUntil: staleEntry?.staleUntil || now + SELMOS_RAW_TELEMETRY_STALE_TTL_MS,
    promise: null,
  };
  const promise = fetchSelmosRawTelemetry(validatedNodeId, { fastFail })
    .then(({ payload, source }) => {
      const normalized =
        source === 'live_status_fallback'
          ? normalizeSelmosLiveStatusFallback(payload, validatedNodeId)
          : normalizeSelmosRawTelemetry(payload, validatedNodeId);
      nextEntry.staleUntil = Date.now() + SELMOS_RAW_TELEMETRY_STALE_TTL_MS;
      return {
        ...normalized,
        telemetry_source: source,
      };
    })
    .catch((error) => {
      const current = selmosRawTelemetryCache.get(cacheKey);
      if (staleEntry) {
        console.warn(
          `[selmos] raw telemetry refresh failed for ${validatedNodeId}; serving last-known-good value:`,
          error.message,
        );
        return staleEntry.promise;
      }
      if (current?.promise === promise) {
        selmosRawTelemetryCache.delete(cacheKey);
      }
      throw error;
    });

  nextEntry.promise = promise;
  selmosRawTelemetryCache.set(cacheKey, nextEntry);
  return promise;
}

export async function listParliamentNodeStatuses(parliamentId) {
  const normalizedParliamentId = String(parliamentId || '').trim();
  const requestKey = normalizedParliamentId.toUpperCase();
  const cached = parliamentStatusCache.get(requestKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.payload;
  }
  const activeRequest = parliamentStatusRequests.get(requestKey);
  if (activeRequest) return activeRequest;

  const path = `/parliaments/${encodeURIComponent(normalizedParliamentId)}/nodes/status`;
  const request = selmosFetch(path)
    .catch(async (error) => {
      const status = Number(error?.status) || 0;
      if (status !== 429 && status < 500) throw error;
      if (SELMOS_STATUS_RETRY_DELAY_MS > 0) {
        await new Promise((resolve) => setTimeout(resolve, SELMOS_STATUS_RETRY_DELAY_MS));
      }
      return selmosFetch(path);
    })
    .then((payload) => {
      parliamentStatusCache.set(requestKey, {
        fetchedAt: Date.now(),
        expiresAt: Date.now() + SELMOS_STATUS_CACHE_TTL_MS,
        payload,
      });
      return payload;
    })
    .catch((error) => {
      if (!cached) throw error;
      console.warn(
        `[selmos] parliament status refresh failed for ${normalizedParliamentId}; serving last-known-good value:`,
        error.message,
      );
      cached.expiresAt = Date.now() + SELMOS_STATUS_CACHE_TTL_MS;
      return cached.payload;
    })
    .finally(() => {
      if (parliamentStatusRequests.get(requestKey) === request) {
        parliamentStatusRequests.delete(requestKey);
      }
    });

  parliamentStatusRequests.set(requestKey, request);
  return request;
}

async function fetchParliamentStatusChunks(parliamentIds = []) {
  const ids = [
    ...new Set(parliamentIds.map((value) => String(value || '').trim()).filter(Boolean)),
  ];

  const chunks = [];

  for (let offset = 0; offset < ids.length; offset += SELMOS_PARLIAMENT_CONCURRENCY) {
    const batch = ids.slice(offset, offset + SELMOS_PARLIAMENT_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (parliamentId) => {
        try {
          return {
            parliament_id: parliamentId,
            rows: asArray(await listParliamentNodeStatuses(parliamentId)),
          };
        } catch (err) {
          console.warn('[selmos] skipping parliament status feed:', parliamentId, err.message);
          return {
            parliament_id: parliamentId,
            rows: [],
            error: err.message,
          };
        }
      }),
    );

    chunks.push(...results);
  }

  return chunks;
}

export async function listConfiguredParliamentStatuses() {
  const configured = String(process.env.SELMOS_PARLIAMENT_IDS || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  let parliamentIds = configured;

  if (!parliamentIds.length) {
    const parliaments = asArray(await listParliaments());
    parliamentIds = parliaments
      .map((parliament) => parliament.parliament_id || parliament.id || parliament.description)
      .filter(Boolean);
  }

  const chunks = await fetchParliamentStatusChunks(parliamentIds);

  return chunks.flatMap((chunk) =>
    chunk.rows.map((row) => ({
      ...row,
      node: {
        ...(row.node || {}),
        parliament_id: row.node?.parliament_id || chunk.parliament_id,
      },
    })),
  );
}

export async function getNormalizedOverviewPoints() {
  if (!isSelmosConfigured()) return [];
  const rows = await listConfiguredParliamentStatuses();
  const nowMs = Date.now();
  return rows
    .map((row) => normalizeSelmosNodeStatus(row, nowMs))
    .filter(
      (point) =>
        point.lantern_id &&
        Number.isFinite(Number(point.lat)) &&
        Number.isFinite(Number(point.lng)),
    );
}
