import { Op } from 'sequelize';
import SelmosHeartbeat from '../models/SelmosHeartbeat.js';
import SelmosNodeStatus from '../models/SelmosNodeStatus.js';
import StreetlightRuleState from '../models/StreetlightRuleState.js';
import {
  classifySelmosHealth,
  classifySelmosOperationalState,
  canonicalizeSelmosParliament,
  getNodeStatusHistory,
  getNormalizedOverviewPoints,
  isSelmosConfigured,
  isSelmosIngestEnabled,
  listConfiguredParliamentStatuses,
  normalizeSelmosNodeStatus,
  parseSelmosTimestampMs,
  selmosIngestDisabledError,
  SELMOS_SOURCE_TIMEZONE_OFFSET,
} from './selmosService.js';
import { normalizeSelmosObservation } from './streetlightRuleEngineV2.js';
import { RULE_CATALOG } from './streetlightRuleEngine.js';
import { evaluateAndPersistStreetlightHeartbeat } from './streetlightLiveEvaluationService.js';
import { invalidateLanternOverviewSnapshots } from './lanternOverviewRevisionService.js';
import { isCanonicalOwnedNode } from '../config/canonicalOwnedNodes.js';
import { fetchLatestCanonicalTelemetry } from './canonicalTelemetryService.js';
import { isPlaceholderLanternId, usableLanternId } from '../utils/selmosLanternIdentity.js';

let activeSync = null;
let lastSyncResult = null;
let activeRawTelemetrySweep = null;
let lastRawTelemetrySweepResult = null;
const SELMOS_OVERVIEW_CACHE_TTL_MS = Number(process.env.SELMOS_OVERVIEW_CACHE_TTL_MS || 60_000);
const SELMOS_RAW_SWEEP_BATCH_SIZE = Math.max(
  1,
  Math.min(5_000, Number(process.env.SELMOS_RAW_SWEEP_BATCH_SIZE || 100) || 100),
);
const SELMOS_RAW_SWEEP_CONCURRENCY = Math.max(
  1,
  Math.min(64, Number(process.env.SELMOS_RAW_SWEEP_CONCURRENCY || 4) || 4),
);
const SELMOS_RAW_SWEEP_REQUEST_DELAY_MS = Math.max(
  0,
  Math.min(5_000, Number(process.env.SELMOS_RAW_SWEEP_REQUEST_DELAY_MS || 100) || 100),
);
const SELMOS_RAW_REFRESH_MINUTES = Math.max(
  15,
  Number(process.env.SELMOS_RAW_REFRESH_MINUTES || 360) || 360,
);
const SELMOS_RAW_FAILURE_RETRY_MINUTES = Math.max(
  5,
  Number(process.env.SELMOS_RAW_FAILURE_RETRY_MINUTES || 60) || 60,
);
const SELMOS_LIVE_STATE_REFRESH_SECONDS = Math.max(
  30,
  Math.min(300, Number(process.env.SELMOS_LIVE_STATE_REFRESH_SECONDS || 60) || 60),
);
// About 18% of the fleet (7.4k nodes) are uncommissioned and answer
// /nodes/{id}/status-history with a permanent HTTP 500. Under the old flat
// SELMOS_RAW_FAILURE_RETRY_MINUTES gate every one of them re-entered the
// candidate pool once an hour, forever, consuming batch slots that a real
// node could have used. Failures now back off exponentially from that same
// base delay (x2 per consecutive failure, capped), so a permanently dead
// node settles at one probe per SELMOS_RAW_FAILURE_BACKOFF_CAP_MINUTES
// instead of 24 per day. A single success resets the counter, so a node that
// is merely being recommissioned returns to the normal cadence immediately.
const SELMOS_RAW_FAILURE_BACKOFF_CAP_MINUTES = Math.max(
  SELMOS_RAW_FAILURE_RETRY_MINUTES,
  Number(process.env.SELMOS_RAW_FAILURE_BACKOFF_CAP_MINUTES || 1_440) || 1_440,
);
const SELMOS_RAW_FAILURE_BACKOFF_MAX_DOUBLINGS = 10;
// A 502/503/504 means OUR request to the vendor did not complete -- most
// commonly the sweep's own concurrency contending for a slow endpoint, not a
// fact about the node. Riding the same hours-long backoff as a real 404/500
// meant a node that merely timed out once could sit unrefreshed for most of
// a day; the only way to see its current state sooner was to open its
// lantern detail drawer by hand, which calls the same endpoint directly and
// ignores backoff entirely -- exactly the "it only updates when I click it"
// behavior this tier exists to fix. These retry on a much shorter cadence so
// the routine sweep clears transient congestion within a cycle or two.
const SELMOS_RAW_TRANSIENT_FAILURE_RETRY_MINUTES = Math.max(
  1,
  Number(process.env.SELMOS_RAW_TRANSIENT_FAILURE_RETRY_MINUTES || 2) || 2,
);
const SELMOS_RAW_TRANSIENT_FAILURE_BACKOFF_CAP_MINUTES = Math.max(
  SELMOS_RAW_TRANSIENT_FAILURE_RETRY_MINUTES,
  Number(process.env.SELMOS_RAW_TRANSIENT_FAILURE_BACKOFF_CAP_MINUTES || 20) || 20,
);
const SELMOS_TRANSIENT_ERROR_STATUSES = new Set([502, 503, 504]);
// Every sweep batch previously ranked all currently on/dim/faulted nodes
// ahead of the aging backlog with no cap on how many of those "live" rows
// could fill the batch. On a fleet where 100+ nodes are lit at any moment
// (routine at night), the live tier alone fills every slot every cycle and
// an idle/off node with no active fault can never reach the front of the
// queue -- observed in production as a raw telemetry record stuck 2 days
// stale next to a 23-minute-old bulk status for the same node. Reserving a
// fixed share of each batch for the oldest backlog rows, regardless of how
// much live traffic exists, guarantees the backlog always drains.
const SELMOS_RAW_SWEEP_BACKLOG_RESERVE_RATIO = Math.max(
  0,
  Math.min(1, Number(process.env.SELMOS_RAW_SWEEP_BACKLOG_RESERVE_RATIO || 0.3) || 0.3),
);
// The fast bulk status poll covers the whole fleet every sync, while the raw
// per-node sweep only revisits a node every SELMOS_RAW_REFRESH_MINUTES. Rule
// states used to advance on the raw path alone, so a cleared fault could stay
// displayed for hours. Evaluating the changed bulk rows keeps classification
// staleness at the bulk-poll cadence.
const SELMOS_BULK_V2_EVAL_ENABLED =
  String(process.env.SELMOS_BULK_V2_EVAL_ENABLED || 'true')
    .trim()
    .toLowerCase() !== 'false';
const SELMOS_BULK_V2_EVAL_CONCURRENCY = Math.max(
  1,
  Math.min(32, Number(process.env.SELMOS_BULK_V2_EVAL_CONCURRENCY || 8) || 8),
);
const SELMOS_BULK_V2_EVAL_MAX_ROWS = Math.max(
  1,
  Math.min(50_000, Number(process.env.SELMOS_BULK_V2_EVAL_MAX_ROWS || 5_000) || 5_000),
);
const selmosOverviewCache = new Map();
const SELMOS_MAP_OVERVIEW_ATTRIBUTES = [
  'node_id',
  'lantern_id',
  'parliament_id',
  'parliament',
  'street_code',
  'node_type',
  'lat',
  'lon',
  'status',
  'current',
  'voltage',
  'active_power',
  'dim',
  'manual',
  'final_status',
  'secondary_status',
  'refresh_time',
  'raw_reported_at',
  'vrms',
  'irms',
  'pwr',
  'pf',
  'off_ctrl',
  'on_ctrl',
  'dim_ctrl',
  'lamp_ctrl',
  'gps_timefix',
  'zcd',
  'vsensor',
  'raw_source',
];

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function nullableFiniteNumber(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  return finiteNumber(value);
}

function parseSelmosDate(value) {
  const timestampMs = parseSelmosTimestampMs(value);
  return Number.isFinite(timestampMs) ? new Date(timestampMs) : null;
}

export function rawColumnsFromSelmosTelemetry(telemetry = {}, syncedAt = new Date()) {
  const raw =
    telemetry.raw && typeof telemetry.raw === 'object' && !Array.isArray(telemetry.raw)
      ? telemetry.raw
      : {};
  const reportedAt = parseSelmosDate(telemetry.reported_at || raw.time_stamp);

  return {
    ack_code: telemetry.acknowledgement_code ?? raw.ack_code ?? null,
    raw_reported_at: reportedAt,
    vrms: nullableFiniteNumber(telemetry.voltage ?? raw.vrms),
    irms: nullableFiniteNumber(telemetry.current ?? raw.irms),
    pwr: nullableFiniteNumber(telemetry.active_power ?? raw.pwr),
    pf: nullableFiniteNumber(telemetry.power_factor ?? raw.pf),
    on_ctrl: nullableFiniteNumber(telemetry.on_control ?? raw.on_ctrl),
    off_ctrl: nullableFiniteNumber(telemetry.off_control ?? raw.off_ctrl),
    dim_ctrl: nullableFiniteNumber(telemetry.dim ?? raw.dim_ctrl),
    ctrl_mode: nullableFiniteNumber(telemetry.control_mode ?? raw.ctrl_mode),
    lamp_ctrl: nullableFiniteNumber(telemetry.lamp_control ?? raw.lamp_ctrl),
    ac_status: nullableFiniteNumber(telemetry.ac_status ?? raw.ac_status),
    dc_status: nullableFiniteNumber(telemetry.dc_status ?? raw.dc_status),
    msg_id: telemetry.message_id ?? raw.msg_id ?? null,
    siv: telemetry.satellite_info ?? raw.siv ?? null,
    hdop: telemetry.hdop ?? raw.hdop ?? null,
    gps_timefix: nullableFiniteNumber(telemetry.gps_time_fix ?? raw.gps_timefix),
    zcd: nullableFiniteNumber(telemetry.zero_cross_detection ?? raw.zcd),
    vsensor: nullableFiniteNumber(telemetry.voltage_sensor ?? raw.vsensor),
    auto_profile: nullableFiniteNumber(telemetry.auto_profile ?? raw.auto_profile),
    queue_msg: nullableFiniteNumber(telemetry.queue_message ?? raw.queue_msg),
    raw_payload: raw,
    raw_source: telemetry.telemetry_source || raw.telemetry_source || 'raw_status_history',
    raw_synced_at: syncedAt,
  };
}

export function operationalColumnsFromSelmosTelemetry(
  telemetry = {},
  columns = {},
  syncedAt = new Date(),
) {
  if (!columns.raw_reported_at) return null;
  // live_status_fallback (SELMOS's /nodes/{id}/status, used when
  // /status-history fails) always reports voltage/current/active_power as a
  // placeholder 0 -- confirmed directly against node 3D50's response, whose
  // real concurrent reading was 187.63V/0.042A/6.5W. Timestamp precedence
  // above normally prevents this from overwriting a live operational
  // snapshot, but it would win if this fallback ever reports a timestamp
  // strictly newer than what the bulk sync has on file. Never let it stand
  // in for a real electrical reading, at any timestamp.
  if (telemetry.telemetry_source === 'live_status_fallback') return null;
  const rawStatus = String(telemetry.acknowledgement_code || '')
    .trim()
    .toLowerCase();
  const finalStatus = ['on', 'off', 'fault', 'cut', 'power_loss'].includes(rawStatus)
    ? rawStatus
    : null;
  if (columns.pwr === null && columns.irms === null && !finalStatus) return null;
  const snapshot = {
    refresh_time: columns.raw_reported_at.toISOString(),
    generate_time: columns.raw_reported_at.toISOString(),
    voltage: columns.vrms,
    current: columns.irms,
    active_power: columns.pwr,
    dim: columns.dim_ctrl,
    final_status: finalStatus,
    status: finalStatus,
  };
  const operational = classifySelmosOperationalState(snapshot, syncedAt.getTime());
  return {
    status: operational.operational_status,
    current: columns.irms,
    voltage: columns.vrms,
    active_power: columns.pwr,
    dim: columns.dim_ctrl,
    final_status: finalStatus,
    secondary_status: null,
    refresh_time: columns.raw_reported_at,
    generate_time: columns.raw_reported_at,
    heartbeat_age_seconds: Math.max(
      0,
      Math.round((syncedAt.getTime() - columns.raw_reported_at.getTime()) / 1000),
    ),
    status_payload: columns.raw_payload || telemetry.raw || null,
    last_synced_at: syncedAt,
  };
}

const rawUpdateColumns = [
  'ack_code',
  'raw_reported_at',
  'vrms',
  'irms',
  'pwr',
  'pf',
  'on_ctrl',
  'off_ctrl',
  'dim_ctrl',
  'ctrl_mode',
  'lamp_ctrl',
  'ac_status',
  'dc_status',
  'msg_id',
  'siv',
  'hdop',
  'gps_timefix',
  'zcd',
  'vsensor',
  'auto_profile',
  'queue_msg',
  'raw_payload',
  'raw_source',
  'raw_synced_at',
];

export function buildSelmosRawHistoryRow(resolvedNodeId, existing = {}, columns = {}) {
  return {
    node_id: resolvedNodeId,
    lantern_id: existing?.lantern_id || resolvedNodeId,
    parliament_id: existing?.parliament_id || null,
    parliament: existing?.parliament || null,
    street_code: existing?.street_code || null,
    pole_id: existing?.pole_id || null,
    node_type: existing?.node_type || 'selmos',
    status: existing?.status || null,
    current: columns.irms ?? null,
    voltage: columns.vrms ?? null,
    active_power: columns.pwr ?? null,
    dim: columns.dim_ctrl ?? null,
    final_status: existing?.final_status || null,
    secondary_status: existing?.secondary_status || null,
    refresh_time: columns.raw_reported_at || null,
    generate_time: columns.raw_reported_at || null,
    ...columns,
  };
}

export function buildSelmosCanonicalRawInput(
  resolvedNodeId,
  existing = {},
  telemetry = {},
  columns = {},
  syncedAt = new Date(),
) {
  const incomingRaw =
    telemetry.raw && typeof telemetry.raw === 'object' && !Array.isArray(telemetry.raw)
      ? telemetry.raw
      : columns.raw_payload || {};
  return {
    ...existing,
    ...columns,
    ...incomingRaw,
    node_id: resolvedNodeId,
    raw_payload: incomingRaw,
    raw_reported_at: columns.raw_reported_at || null,
    raw_synced_at: syncedAt,
  };
}

export async function persistSelmosRawTelemetry(telemetry = {}, { nodeId, io = null } = {}) {
  const resolvedNodeId = String(telemetry.node_id || nodeId || '').trim();
  if (!resolvedNodeId) {
    const error = new Error('Cannot store SELMOS raw telemetry without a node ID');
    error.status = 502;
    throw error;
  }

  const syncedAt = new Date();
  const columns = rawColumnsFromSelmosTelemetry(telemetry, syncedAt);
  // live_status_fallback is what /nodes/{id}/status-history falls back to
  // when the vendor's per-node history endpoint fails: /nodes/{id}/status,
  // SELMOS's own coarse on/off label. That endpoint always reports
  // voltage/current/active_power (and every other 22-field register) as 0/
  // null -- verified directly against node 3D50 (latest_status: {voltage: 0,
  // current: 0, active_power: 0, final_status: "off"} while its real,
  // concurrently-stored reading was 187.63V/0.042A/6.5W, still squarely
  // inside R10's Low Voltage band). None of it is a genuine reading, so
  // nothing from this source may be written or evaluated as one -- not the
  // rule engine's input, not the operational snapshot, not the 22-field raw
  // columns. The one prior fix that only excluded it from evaluation and the
  // operational columns still let this exact zeroed row overwrite
  // selmos_node_statuses' raw columns on every fallback hit, which is why
  // the "All Telemetry Fields" panel kept showing vrms/irms/pwr all 0 with a
  // stale timestamp that never advanced -- this source reports the same
  // vendor timestamp every time, so the same zeros got rewritten repeatedly.
  const isLiveStatusFallback = telemetry.telemetry_source === 'live_status_fallback';
  const existing = await SelmosNodeStatus.findByPk(resolvedNodeId, { raw: true });
  const existingRawMs = existing?.raw_reported_at
    ? new Date(existing.raw_reported_at).getTime()
    : Number.NEGATIVE_INFINITY;
  const incomingRawMs = columns.raw_reported_at?.getTime() ?? Number.NEGATIVE_INFINITY;
  const isLatestRaw = incomingRawMs >= existingRawMs;
  const existingOperationalMs = existing?.refresh_time
    ? new Date(existing.refresh_time).getTime()
    : Number.NEGATIVE_INFINITY;
  const candidateOperationalColumns =
    incomingRawMs > existingOperationalMs
      ? operationalColumnsFromSelmosTelemetry(telemetry, columns, syncedAt)
      : null;
  const isLatestOperational = Boolean(candidateOperationalColumns);
  const operationalColumns = candidateOperationalColumns;

  if (isLatestRaw && !isLiveStatusFallback) {
    // Both provider feeds describe device observations. The newest device
    // timestamp owns the operational snapshot; fetch/sync time is never used
    // for precedence, so a delayed response cannot roll live state backward.
    await SelmosNodeStatus.bulkCreate(
      [
        {
          node_id: resolvedNodeId,
          lantern_id: existing?.lantern_id || resolvedNodeId,
          node_type: existing?.node_type || 'selmos',
          ...columns,
          ...(operationalColumns || {}),
        },
      ],
      {
        updateOnDuplicate: operationalColumns
          ? [
              ...rawUpdateColumns,
              'status',
              'current',
              'voltage',
              'active_power',
              'dim',
              'final_status',
              'secondary_status',
              'refresh_time',
              'generate_time',
              'heartbeat_age_seconds',
              'status_payload',
              'last_synced_at',
              'updated_at',
            ]
          : rawUpdateColumns,
      },
    );
  }

  let historyStored = false;
  // Same exclusion as above: this table's unique (node_id, refresh_time)
  // index would let the fallback's zeros silently overwrite a real reading
  // already stored under the same vendor timestamp.
  if (columns.raw_reported_at && !isLiveStatusFallback) {
    // Merge extended telemetry into the bulk-status heartbeat when both feeds
    // share a timestamp, otherwise append a distinct timestamped record.
    await SelmosHeartbeat.bulkCreate(
      [buildSelmosRawHistoryRow(resolvedNodeId, existing, columns)],
      {
        updateOnDuplicate: [
          'current',
          'voltage',
          'active_power',
          'dim',
          ...rawUpdateColumns,
          'updated_at',
        ],
      },
    );
    historyStored = true;
  }

  // Same exclusion again: feeding the fallback's zeros into the rule engine
  // as a genuine electrical reading gets classified as "HELD/UNCLASSIFIED",
  // which the lifecycle reducer accepts as valid evidence that no fault term
  // matched -- instantly clearing a real, still-active fault to RESOLVED.
  // This is why opening a lantern's detail drawer (which triggers exactly
  // this fallback whenever /status-history times out) could flip a
  // genuinely faulty lantern to healthy on the spot.
  const canonicalV2 = normalizeSelmosObservation(
    buildSelmosCanonicalRawInput(resolvedNodeId, existing, telemetry, columns, syncedAt),
    {
      sourceTimezoneOffset: SELMOS_SOURCE_TIMEZONE_OFFSET,
      receivedAt: syncedAt,
      dimCtrlIsPercent: false,
      commandSemanticsConfirmed: false,
    },
  );
  if (canonicalV2.parse_ok && !isLiveStatusFallback) {
    try {
      // A classification update can cause connected maps to refetch
      // immediately. Drop the cached rule overlay before broadcasting so the
      // refetch cannot receive the pre-transition SELMOS snapshot.
      selmosOverviewCache.clear();
      await evaluateAndPersistStreetlightHeartbeat(
        {
          canonical_v2: canonicalV2,
          data_source: 'SELMOS_DB',
          // Never a placeholder ('DEFAULT', '1', ...): that would key this
          // lantern's rule state onto a row thousands of others share.
          lantern_id: usableLanternId(existing?.lantern_id, resolvedNodeId),
          node_id: resolvedNodeId,
          group_id: existing?.street_code || null,
          parlimen: existing?.parliament || null,
        },
        { io, now: syncedAt },
      );
    } catch (error) {
      console.error(`[selmos-v2] evaluation failed for ${resolvedNodeId}:`, error.message);
    }
  }

  await SelmosNodeStatus.update(
    {
      raw_attempted_at: syncedAt,
      raw_error: null,
      raw_error_status: null,
      raw_failure_count: 0,
    },
    {
      where: { node_id: resolvedNodeId },
    },
  );

  if (isLatestOperational) {
    selmosOverviewCache.clear();
    invalidateLanternOverviewSnapshots();
    io?.emit?.('selmos:status-update', {
      node_id: resolvedNodeId,
      lantern_id: existing?.lantern_id || resolvedNodeId,
      parlimen: existing?.parliament || null,
      reported_at: columns.raw_reported_at.toISOString(),
      status: operationalColumns?.status || null,
      source: columns.raw_source,
    });
  }

  return {
    ...telemetry,
    storage: {
      latest: isLatestRaw,
      history: historyStored,
      extended: columns.raw_source === 'raw_status_history',
      canonical_v2: canonicalV2,
      operational_state_changed: isLatestOperational,
      stored_at: syncedAt.toISOString(),
    },
  };
}

const waitForRawSweep = (delayMs) =>
  delayMs > 0 ? new Promise((resolve) => setTimeout(resolve, delayMs)) : Promise.resolve();

async function runWithConcurrency(rows, concurrency, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, rows.length) }, async () => {
    while (cursor < rows.length) {
      const index = cursor;
      cursor += 1;
      await worker(rows[index], index);
    }
  });
  await Promise.all(runners);
}

export async function syncSelmosRawTelemetryBatch({
  source = 'scheduled',
  batchSize,
  io = null,
} = {}) {
  if (!isSelmosConfigured()) {
    const error = new Error('SELMOS credentials are not configured');
    error.status = 503;
    throw error;
  }
  // Before the candidate query, not after: with ingestion off, every node
  // would fail anyway and the sweep would only cost a table scan.
  if (!isSelmosIngestEnabled()) throw selmosIngestDisabledError();
  if (activeRawTelemetrySweep) return activeRawTelemetrySweep;

  activeRawTelemetrySweep = (async () => {
    const startedAt = new Date();
    const limit = Math.max(1, Math.min(5_000, Number(batchSize) || SELMOS_RAW_SWEEP_BATCH_SIZE));
    const staleBefore = new Date(startedAt.getTime() - SELMOS_RAW_REFRESH_MINUTES * 60_000);
    const liveRefreshBefore = new Date(
      startedAt.getTime() - SELMOS_LIVE_STATE_REFRESH_SECONDS * 1000,
    );
    const freshOperationalAfter = new Date(startedAt.getTime() - 60 * 60_000);
    const candidateAttributes = [
      'node_id',
      'raw_synced_at',
      'raw_attempted_at',
      'raw_failure_count',
      'raw_error_status',
    ];
    const transientStatusList = [...SELMOS_TRANSIENT_ERROR_STATUSES].join(', ');
    // Consecutive-failure backoff. Nodes with a clean record (count 0) are not
    // gated here at all -- their cadence is owned by the staleness windows
    // below -- so lowering SELMOS_RAW_REFRESH_MINUTES speeds healthy nodes up
    // without the retry delay silently becoming the binding constraint.
    //
    // A 502/503/504 (our request failed to complete) uses a much shorter
    // base delay and cap than a real vendor 404/500 (the endpoint answered
    // and said no) -- see SELMOS_RAW_TRANSIENT_FAILURE_RETRY_MINUTES above.
    // "raw_error_status" is null on rows written before that column existed;
    // those fall back to the long/permanent tier until their next failure
    // records a status, which is the safe default.
    const failureBackoffLiteral = SelmosNodeStatus.sequelize.literal(`(
      COALESCE("raw_failure_count", 0) = 0
      OR "raw_attempted_at" IS NULL
      OR "raw_attempted_at" < now() - (interval '1 minute' * LEAST(
        CASE WHEN "raw_error_status" IN (${transientStatusList})
          THEN ${SELMOS_RAW_TRANSIENT_FAILURE_BACKOFF_CAP_MINUTES}
          ELSE ${SELMOS_RAW_FAILURE_BACKOFF_CAP_MINUTES}
        END,
        CASE WHEN "raw_error_status" IN (${transientStatusList})
          THEN ${SELMOS_RAW_TRANSIENT_FAILURE_RETRY_MINUTES}
          ELSE ${SELMOS_RAW_FAILURE_RETRY_MINUTES}
        END * power(
          2,
          LEAST(COALESCE("raw_failure_count", 0), ${SELMOS_RAW_FAILURE_BACKOFF_MAX_DOUBLINGS})
        )
      ))
    )`);
    const liveOrFaultedWhere = {
      [Op.and]: [
        { refresh_time: { [Op.gte]: freshOperationalAfter } },
        {
          [Op.or]: [
            { status: { [Op.in]: ['on', 'dim'] } },
            {
              [Op.and]: [{ pwr: { [Op.gt]: 10 } }, { irms: { [Op.lt]: 0.1 } }],
            },
          ],
        },
        {
          [Op.or]: [{ raw_synced_at: null }, { raw_synced_at: { [Op.lt]: liveRefreshBefore } }],
        },
        {
          [Op.or]: [
            { raw_attempted_at: null },
            { raw_attempted_at: { [Op.lt]: liveRefreshBefore } },
          ],
        },
        failureBackoffLiteral,
      ],
    };
    const backlogWhere = {
      [Op.and]: [
        {
          [Op.or]: [{ raw_synced_at: null }, { raw_synced_at: { [Op.lt]: staleBefore } }],
        },
        failureBackoffLiteral,
      ],
    };
    // Reserve a fixed share of the batch for the oldest backlog rows so the
    // live/faulted tier can never consume every slot and starve the rest of
    // the fleet (see SELMOS_RAW_SWEEP_BACKLOG_RESERVE_RATIO above).
    const backlogReserve = Math.min(
      limit,
      Math.ceil(limit * SELMOS_RAW_SWEEP_BACKLOG_RESERVE_RATIO),
    );
    const liveOrFaultedLimit = Math.max(0, limit - backlogReserve);
    const [liveOrFaultedCandidates, backlogCandidates] = await Promise.all([
      liveOrFaultedLimit > 0
        ? SelmosNodeStatus.findAll({
            attributes: candidateAttributes,
            where: liveOrFaultedWhere,
            order: [
              [
                SelmosNodeStatus.sequelize.literal(`CASE WHEN EXISTS (
            SELECT 1
            FROM streetlight_rule_states AS slrs
            WHERE upper(slrs.identity_key) = upper("SelmosNodeStatus"."node_id")
              AND slrs.status = 'ACTIVE'
              AND slrs.active_rule_id IN ('R08', 'R09')
          ) THEN 0 ELSE 1 END`),
                'ASC',
              ],
              [SelmosNodeStatus.sequelize.literal('"raw_attempted_at" IS NOT NULL'), 'ASC'],
              ['raw_attempted_at', 'ASC'],
              ['node_id', 'ASC'],
            ],
            limit: liveOrFaultedLimit,
            raw: true,
          })
        : [],
      backlogReserve > 0
        ? SelmosNodeStatus.findAll({
            attributes: candidateAttributes,
            where: backlogWhere,
            order: [
              [SelmosNodeStatus.sequelize.literal('"raw_synced_at" ASC NULLS FIRST')],
              [SelmosNodeStatus.sequelize.literal('"raw_attempted_at" IS NOT NULL'), 'ASC'],
              ['raw_attempted_at', 'ASC'],
              ['node_id', 'ASC'],
            ],
            // Fetch up to the whole batch, not just the reserve: the reserve is a
            // floor that guarantees the backlog always drains, never a ceiling.
            // The live tier is separately capped at liveOrFaultedLimit, so any
            // slot it does not use is handed to the backlog by the trim below.
            limit,
            raw: true,
          })
        : [],
    ]);
    const seenCandidateIds = new Set();
    // Live rows stay in front (they are the ones a user is most likely to be
    // looking at), then the oldest backlog rows fill every remaining slot.
    // Previously both lists were hard-capped, so on a fleet that is entirely
    // off during daylight the live tier contributed ~2 rows and the other ~68
    // slots of a 100-row batch were simply left empty -- the sweep ran all day
    // at a third of its configured throughput.
    const candidates = [...liveOrFaultedCandidates, ...backlogCandidates]
      .filter((candidate) => {
        if (seenCandidateIds.has(candidate.node_id)) return false;
        seenCandidateIds.add(candidate.node_id);
        return true;
      })
      .slice(0, limit);

    let storedLatest = 0;
    let storedHistory = 0;
    let storedExtended = 0;
    let storedFallback = 0;
    let failedCount = 0;
    const failureSamples = [];
    await runWithConcurrency(candidates, SELMOS_RAW_SWEEP_CONCURRENCY, async (candidate) => {
      try {
        const telemetry = await getNodeStatusHistory(candidate.node_id, {
          fastFail: Number(candidate.raw_failure_count || 0) > 0,
        });
        const persisted = await persistSelmosRawTelemetry(telemetry, {
          nodeId: candidate.node_id,
          io,
        });
        if (persisted.storage?.latest) storedLatest += 1;
        if (persisted.storage?.history) storedHistory += 1;
        if (persisted.storage?.extended) storedExtended += 1;
        else storedFallback += 1;
      } catch (error) {
        failedCount += 1;
        await SelmosNodeStatus.update(
          {
            raw_attempted_at: new Date(),
            raw_error: String(error?.message || 'Unknown SELMOS telemetry error').slice(0, 1_000),
            raw_error_status: Number.isFinite(Number(error?.status)) ? Number(error.status) : null,
            raw_failure_count: SelmosNodeStatus.sequelize.literal(
              'COALESCE("raw_failure_count", 0) + 1',
            ),
          },
          {
            where: { node_id: candidate.node_id },
          },
        );
        if (failureSamples.length < 25) {
          failureSamples.push({
            node_id: candidate.node_id,
            status: Number(error?.status) || null,
            error: error?.message || 'Unknown SELMOS telemetry error',
          });
        }
      } finally {
        await waitForRawSweep(SELMOS_RAW_SWEEP_REQUEST_DELAY_MS);
      }
    });

    const [totalNodes, coveredNodes] = await Promise.all([
      SelmosNodeStatus.count(),
      SelmosNodeStatus.count({ where: { raw_source: 'raw_status_history' } }),
    ]);
    lastRawTelemetrySweepResult = {
      ok: failedCount === 0,
      source,
      started_at: startedAt.toISOString(),
      finished_at: new Date().toISOString(),
      attempted: candidates.length,
      stored_latest: storedLatest,
      stored_history: storedHistory,
      stored_extended: storedExtended,
      stored_fallback: storedFallback,
      failed: failedCount,
      failure_samples: failureSamples,
      coverage: {
        covered: coveredNodes,
        total: totalNodes,
        percentage: totalNodes > 0 ? Number(((coveredNodes / totalNodes) * 100).toFixed(2)) : 0,
      },
      config: {
        batch_size: limit,
        concurrency: SELMOS_RAW_SWEEP_CONCURRENCY,
        refresh_minutes: SELMOS_RAW_REFRESH_MINUTES,
        live_state_refresh_seconds: SELMOS_LIVE_STATE_REFRESH_SECONDS,
        failure_retry_minutes: SELMOS_RAW_FAILURE_RETRY_MINUTES,
      },
    };
    return lastRawTelemetrySweepResult;
  })().finally(() => {
    activeRawTelemetrySweep = null;
  });

  return activeRawTelemetrySweep;
}

function rowFromSelmosStatus(item = {}, now = new Date()) {
  const point = normalizeSelmosNodeStatus(item, now.getTime());
  const node = item.node || item;
  const latest = item.latest_status ?? item.latestStatus ?? null;
  // A sync timestamp proves when we fetched the API, not when the lantern reported.
  // Never substitute it for a missing device heartbeat.
  const refreshTime = parseSelmosDate(latest?.refresh_time || latest?.generate_time);
  const generateTime = parseSelmosDate(latest?.generate_time);

  return {
    node_id: point.node_id || point.lantern_id,
    lantern_id: point.lantern_id || point.node_id,
    parliament_id: node.parliament_id || null,
    parliament: canonicalizeSelmosParliament(
      node.parliament_description || node.parliament || node.parliament_id || 'SELMOS',
    ),
    street_code: node.street_code || null,
    pole_id: node.pole_id || null,
    node_type: node.node_type || 'selmos',
    lat: finiteNumber(point.lat),
    lon: finiteNumber(point.lng),
    // Persist the authoritative derived condition. The physical lamp output
    // may be OFF while the condition is FAULTY (100% dim with <10W load).
    status: point.status || point.current_state || 'offline',
    current: finiteNumber(latest?.current),
    voltage: finiteNumber(latest?.voltage),
    active_power: finiteNumber(latest?.active_power),
    dim: finiteNumber(latest?.dim),
    manual: latest?.manual == null ? null : String(latest.manual),
    final_status: latest?.final_status || null,
    secondary_status: latest?.secondary_status || null,
    site_inspect: latest?.site_inspect == null ? null : String(latest.site_inspect),
    refresh_time: refreshTime,
    generate_time: generateTime,
    heartbeat_age_seconds: point.heartbeat_age_seconds,
    node_payload: node,
    status_payload: latest,
    last_synced_at: now,
    synced_at: now,
  };
}

function pointFromStoredRow(row = {}, { includeDetails = true } = {}) {
  const value = typeof row.get === 'function' ? row.get({ plain: true }) : row;
  const refreshTime =
    value.refresh_time instanceof Date ? value.refresh_time.toISOString() : value.refresh_time;
  const ageSeconds = value.refresh_time
    ? Math.max(0, Math.round((Date.now() - new Date(value.refresh_time).getTime()) / 1000))
    : null;
  const telemetry = {
    status: value.status,
    final_status: value.final_status,
    secondary_status: value.secondary_status,
    voltage: value.voltage,
    current: value.current,
    active_power: value.active_power,
    dim: value.dim,
    refresh_time: refreshTime,
  };
  const operational = classifySelmosOperationalState(telemetry, Date.now());
  const status = operational.operational_status;
  const brightness = finiteNumber(value.dim);
  const classification = classifySelmosHealth(telemetry, status);
  const displayStatus = classification.lantern_faulty ? 'faulty' : status;

  return {
    lantern_id: value.lantern_id || value.node_id,
    eui64: '',
    node_id: value.node_id,
    node_class: value.node_type || 'selmos',
    group_id: '',
    otbr_id: '',
    lat: finiteNumber(value.lat),
    lng: finiteNumber(value.lon),
    status: displayStatus,
    current_state: operational.lamp_state,
    lamp_state: operational.lamp_state,
    controller_status: operational.controller_status,
    supply_status: operational.supply_status,
    confidence: operational.confidence,
    confidence_level: operational.confidence_level,
    state_reason: classification.reason || operational.state_reason,
    expected_on: null,
    last_seen: refreshTime,
    heartbeat_age_seconds: ageSeconds,
    glow_intensity:
      operational.lamp_state === 'on' || operational.lamp_state === 'dim'
        ? Number(Math.max(0.45, Math.min(1, (brightness ?? 100) / 100)).toFixed(2))
        : 0,
    parlimen: canonicalizeSelmosParliament(value.parliament || value.parliament_id || 'SELMOS'),
    jalan: value.street_code || null,
    active_profile: null,
    auto_profile: null,
    control_profile: null,
    lamp_mode: value.manual || '',
    vrms: value.voltage ?? null,
    irms: value.current ?? null,
    power: value.active_power ?? null,
    pwr: value.active_power ?? null,
    raw_reported_at:
      value.raw_reported_at instanceof Date
        ? value.raw_reported_at.toISOString()
        : value.raw_reported_at,
    raw_vrms: value.vrms ?? null,
    raw_irms: value.irms ?? null,
    raw_pwr: value.pwr ?? null,
    raw_pf: value.pf ?? null,
    off_ctrl: value.off_ctrl ?? null,
    on_ctrl: value.on_ctrl ?? null,
    dim_ctrl: value.dim_ctrl ?? null,
    lamp_ctrl: value.lamp_ctrl ?? null,
    gps_timefix: value.gps_timefix ?? null,
    zcd: value.zcd ?? null,
    vsensor: value.vsensor ?? null,
    raw_source: value.raw_source ?? null,
    pf: operational.power_factor,
    power_factor: operational.power_factor,
    power_factor_source: operational.power_factor_source,
    power_factor_confidence: operational.power_factor_confidence,
    issue_status: ['faulty', 'power_loss', 'supply_fault', 'offline'].includes(displayStatus)
      ? displayStatus
      : null,
    actual_state: operational.lamp_state,
    selmos_reported_state: value.final_status || value.status || null,
    availability_status: operational.controller_status === 'online' ? 'ONLINE' : 'STALE',
    mains_status:
      operational.supply_status === 'power_loss'
        ? 'POWER_LOSS'
        : operational.supply_status.toUpperCase(),
    power_loss_status: operational.supply_status === 'power_loss' ? 'ACTIVE' : 'NORMAL',
    power_loss_reason: operational.supply_status === 'power_loss' ? classification.reason : null,
    ...classification,
    expected_power_w: null,
    load_ratio: null,
    source: 'selmos',
    data_source: 'selmos',
    ...(includeDetails
      ? {
          selmos_node: value.node_payload || null,
          selmos_latest_status: value.status_payload || null,
          raw_telemetry: storedRawTelemetryFromRow(value),
          raw_telemetry_available: Boolean(value.raw_reported_at),
        }
      : {}),
  };
}

function storedRawTelemetryFromRow(row = {}, telemetrySource = null) {
  const value = typeof row.get === 'function' ? row.get({ plain: true }) : row;
  const rawReportedAt =
    value.raw_reported_at instanceof Date
      ? value.raw_reported_at.toISOString()
      : value.raw_reported_at;
  const refreshTime =
    value.refresh_time instanceof Date ? value.refresh_time.toISOString() : value.refresh_time;

  return {
    time_stamp: rawReportedAt || refreshTime || null,
    dc_status: value.dc_status ?? null,
    vrms: value.vrms ?? value.voltage ?? null,
    irms: value.irms ?? value.current ?? null,
    pwr: value.pwr ?? value.active_power ?? null,
    pf: value.pf ?? null,
    node_id: value.node_id || value.lantern_id || null,
    ack_code: value.ack_code ?? null,
    msg_id: value.msg_id ?? null,
    siv: value.siv ?? null,
    hdop: value.hdop ?? null,
    gps_timefix: value.gps_timefix ?? null,
    ac_status: value.ac_status ?? null,
    zcd: value.zcd ?? null,
    vsensor: value.vsensor ?? null,
    off_ctrl: value.off_ctrl ?? null,
    on_ctrl: value.on_ctrl ?? null,
    dim_ctrl: value.dim_ctrl ?? value.dim ?? null,
    auto_profile: value.auto_profile ?? null,
    ctrl_mode: value.ctrl_mode ?? null,
    lamp_ctrl: value.lamp_ctrl ?? null,
    queue_msg: value.queue_msg ?? null,
    telemetry_source: telemetrySource || value.raw_source || 'stored_selmos_snapshot',
    raw_synced_at: value.raw_synced_at || value.last_synced_at || null,
  };
}

function filteredWhere(query = {}) {
  const where = {};
  const parlimen = String(query.parlimen || query.parliament || '').trim();
  if (parlimen) {
    where[Op.or] = [
      { parliament: { [Op.iLike]: parlimen } },
      { parliament: { [Op.iLike]: `Parlimen ${parlimen}` } },
      { parliament_id: { [Op.iLike]: parlimen } },
    ];
  }
  return where;
}

export function selectCanonicalSelmosLatestRows(incomingRows = [], storedRows = []) {
  const storedByNode = new Map(
    storedRows.filter((row) => row?.node_id).map((row) => [String(row.node_id), row]),
  );
  const rowsToWrite = [];
  const canonicalRows = [];

  for (const incoming of incomingRows) {
    const existing = storedByNode.get(String(incoming.node_id));
    const incomingMs = incoming.refresh_time
      ? new Date(incoming.refresh_time).getTime()
      : Number.NEGATIVE_INFINITY;
    const existingMs = existing?.refresh_time
      ? new Date(existing.refresh_time).getTime()
      : Number.NEGATIVE_INFINITY;

    // SELMOS occasionally returns different values for the exact same report
    // timestamp. A device report is immutable: only a strictly newer timestamp
    // may replace the canonical latest snapshot.
    if (!existing || incomingMs > existingMs) {
      rowsToWrite.push(incoming);
      canonicalRows.push(incoming);
      storedByNode.set(String(incoming.node_id), incoming);
    } else {
      canonicalRows.push(existing);
    }
  }

  return { rowsToWrite, canonicalRows };
}

export function buildSelmosCanonicalStatusInput(row = {}, syncedAt = new Date()) {
  const reportedAt =
    row.refresh_time instanceof Date
      ? row.refresh_time
      : row.refresh_time
        ? new Date(row.refresh_time)
        : null;
  // The bulk row's device timestamp was already resolved to an absolute
  // instant by parseSelmosDate, so emit ISO-8601 with an explicit zone. A
  // Date object would stringify into a form the normalizer cannot parse,
  // which would null out source_timestamp and defeat the lifecycle
  // duplicate / out-of-order guard.
  const timeStamp =
    reportedAt && Number.isFinite(reportedAt.getTime()) ? reportedAt.toISOString() : null;

  const rawPayload =
    row.raw_payload && typeof row.raw_payload === 'object' && !Array.isArray(row.raw_payload)
      ? row.raw_payload
      : null;
  const rawReportedAt =
    row.raw_reported_at instanceof Date
      ? row.raw_reported_at
      : row.raw_reported_at
        ? new Date(row.raw_reported_at)
        : null;
  const rawDescribesThisReading = Boolean(
    rawPayload &&
      reportedAt &&
      Number.isFinite(reportedAt.getTime()) &&
      rawReportedAt &&
      Number.isFinite(rawReportedAt.getTime()) &&
      rawReportedAt.getTime() === reportedAt.getTime(),
  );

  // Built explicitly rather than by spreading the row: raw_input is persisted
  // with every decision, and the row carries full node/status payload blobs.
  return {
    node_id: row.node_id || null,
    time_stamp: timeStamp,
    raw_reported_at: timeStamp,
    status: row.status ?? null,
    final_status: row.final_status ?? null,
    secondary_status: row.secondary_status ?? null,
    /*
     * The controller acknowledgement -- the ONLY field on this row that can
     * ever produce an R12 power loss, and the one that has to be taken from
     * the raw telemetry rather than from the column beside it.
     *
     * The engine accepts exactly one kind of explicit power-cut evidence: the
     * controller's own E2 ack (the COMPACT_ACK note in
     * streetlightRuleEngineV2.js). `status`, `final_status` and
     * `secondary_status` above are SELMOS's own DERIVED verdicts and the
     * engine refuses to read a cut out of them. So while this path had three
     * fields that look like a power cut, it had none the engine would accept,
     * and the historical review reported 0 critical faults for hours in which
     * lanterns did acknowledge one.
     *
     * DO NOT use `row.ack_code`. That column is written on INSERT and is
     * absent from the status upsert's updateOnDuplicate list, so it is frozen
     * at whatever the node last acked whenever its row was first created --
     * node 4021's row says E2 and was created 2026-08-27. On the night of
     * 2026-09-17, 354 rows carried a stale E2 in that column; only 4 of them
     * had actually acknowledged one.
     *
     * `raw_payload` is the real Telemetry 22 reading and `raw_reported_at` is
     * its own timestamp. The raw sweep runs separately from the bulk status
     * poll and can fall days behind (node 01F7: raw_reported_at 2026-09-02
     * against refresh_time 2026-09-16, raw_error_status 500), so the payload
     * counts only when it is the reading THIS row describes. Requiring the two
     * timestamps to match is what separates the 4 genuine cuts from the 350
     * stale ones, and it agrees with the night report, which reaches the same
     * acks through selmos_heartbeats.
     */
    ack_code: rawDescribesThisReading ? (rawPayload.ack_code ?? null) : null,
    vrms: finiteNumber(row.voltage),
    irms: finiteNumber(row.current),
    pwr: finiteNumber(row.active_power),
    /*
     * The bulk status feed reports voltage / current / active_power / dim and
     * NO power factor, so every canonical observation built from it carried a
     * null pf -- 1.1% of SELMOS rows had one, against 100% of the
     * canonical-heartbeat rows, and the drawer's history chart showed "--" for
     * power factor on nearly every lantern.
     *
     * The raw Telemetry 22 sweep does read one into `pf`, so take it from
     * there under exactly the gate `ack_code` above uses: the raw sweep runs
     * separately and can fall days behind the bulk poll, so its reading counts
     * only when it is the reading THIS row describes. An ungated read would
     * caption a fresh voltage with a days-old power factor.
     */
    pf: rawDescribesThisReading ? finiteNumber(row.pf) : null,
    // Reported dim feeds dim_ctrl_raw only. The numeric dim_ctrl command is
    // never inferred from it, matching the raw-telemetry path.
    dim: finiteNumber(row.dim),
    raw_synced_at: syncedAt,
  };
}

/**
 * Re-run the V2 rule engine for the bulk-status rows whose telemetry changed.
 *
 * Only changed rows are evaluated: an unchanged row repeats a source
 * timestamp the lifecycle reducer has already seen and would be returned as
 * `duplicate_held` anyway.
 */
export async function evaluateSelmosStatusRows(
  latestRows = [],
  { io = null, now = new Date() } = {},
) {
  const summary = { evaluated: 0, skipped: 0, failed: 0, deferred: 0 };
  if (!SELMOS_BULK_V2_EVAL_ENABLED || !latestRows.length) return summary;

  let rows = latestRows;
  if (rows.length > SELMOS_BULK_V2_EVAL_MAX_ROWS) {
    // Bound a catch-up burst (e.g. the first sync after downtime) so one cycle
    // cannot run unbounded. Newest reports win; the rest are picked up on a
    // later cycle when they report again.
    rows = [...rows]
      .sort(
        (left, right) =>
          new Date(right.refresh_time || 0).getTime() - new Date(left.refresh_time || 0).getTime(),
      )
      .slice(0, SELMOS_BULK_V2_EVAL_MAX_ROWS);
    summary.deferred = latestRows.length - rows.length;
  }

  const failureSamples = [];
  await runWithConcurrency(rows, SELMOS_BULK_V2_EVAL_CONCURRENCY, async (row) => {
    const nodeId = String(row?.node_id || '').trim();
    if (!nodeId) {
      summary.skipped += 1;
      return;
    }
    try {
      const canonicalV2 = normalizeSelmosObservation(buildSelmosCanonicalStatusInput(row, now), {
        sourceTimezoneOffset: SELMOS_SOURCE_TIMEZONE_OFFSET,
        receivedAt: now,
        dimCtrlIsPercent: false,
        commandSemanticsConfirmed: false,
      });
      if (canonicalV2.parse_ok !== true) {
        summary.skipped += 1;
        return;
      }
      await evaluateAndPersistStreetlightHeartbeat(
        {
          canonical_v2: canonicalV2,
          data_source: 'SELMOS_DB',
          lantern_id: usableLanternId(row.lantern_id, nodeId),
          node_id: nodeId,
          group_id: row.street_code || null,
          parlimen: row.parliament || null,
        },
        { io, now },
      );
      summary.evaluated += 1;
    } catch (error) {
      summary.failed += 1;
      if (failureSamples.length < 3) {
        failureSamples.push(`${nodeId}: ${error?.message || error}`);
      }
    }
  });

  if (summary.failed) {
    console.error(
      `[selmos-v2] bulk evaluation failed for ${summary.failed} node(s); samples: ${failureSamples.join(' | ')}`,
    );
  }
  return summary;
}

export async function persistSelmosStatusRows(
  rawRows = [],
  { source = 'api-status', io = null, parliamentId = null, now = new Date() } = {},
) {
  const sourceRows = rawRows.map((item) =>
    parliamentId
      ? {
          ...item,
          node: {
            ...(item.node || {}),
            parliament_id: item.node?.parliament_id || parliamentId,
          },
        }
      : item,
  );
  const normalizedRows = sourceRows.map((item) => rowFromSelmosStatus(item, now));
  const rows = normalizedRows.filter((row) => row.node_id && row.refresh_time);
  const invalidRows = normalizedRows.filter((row) => !row.node_id || !row.refresh_time);
  const proposedLatestRows = rows.map(({ synced_at, ...row }) => row);
  const historyRows = rows.map(({ last_synced_at, heartbeat_age_seconds, ...row }) => row);
  const storedRows = proposedLatestRows.length
    ? await SelmosNodeStatus.findAll({
        attributes: [
          'node_id',
          'lantern_id',
          'parliament_id',
          'parliament',
          'street_code',
          'status',
          'current',
          'voltage',
          'active_power',
          'dim',
          'final_status',
          'secondary_status',
          'refresh_time',
          'generate_time',
        ],
        where: { node_id: { [Op.in]: proposedLatestRows.map((row) => row.node_id) } },
        raw: true,
      })
    : [];
  const { rowsToWrite: latestRows } = selectCanonicalSelmosLatestRows(
    proposedLatestRows,
    storedRows,
  );

  if (latestRows.length) {
    await SelmosNodeStatus.bulkCreate(latestRows, {
      updateOnDuplicate: [
        'lantern_id',
        'parliament_id',
        'parliament',
        'street_code',
        'pole_id',
        'node_type',
        'lat',
        'lon',
        'status',
        'current',
        'voltage',
        'active_power',
        'dim',
        'manual',
        'final_status',
        'secondary_status',
        'site_inspect',
        'refresh_time',
        'generate_time',
        'heartbeat_age_seconds',
        'node_payload',
        'status_payload',
        'last_synced_at',
        'updated_at',
      ],
    });
  }

  if (historyRows.length) {
    await SelmosHeartbeat.bulkCreate(historyRows, { ignoreDuplicates: true });
  }

  // Classify before invalidating and broadcasting: a client that refetches on
  // the status-update broadcast must not be served a pre-transition rule
  // overlay. The cache is cleared first as well so an evaluation-triggered
  // classification broadcast cannot hand out a stale SELMOS snapshot either.
  selmosOverviewCache.clear();
  const v2Summary = await evaluateSelmosStatusRows(latestRows, { io, now });

  selmosOverviewCache.clear();
  if (latestRows.length) {
    invalidateLanternOverviewSnapshots();
    const parliaments = [...new Set(latestRows.map((row) => row.parliament).filter(Boolean))];
    io?.emit?.('selmos:status-update', {
      source,
      updated: latestRows.length,
      parlimen: parliaments.length === 1 ? parliaments[0] : null,
      parliaments,
      latest_reported_at: latestRows.reduce((latest, row) => {
        const value = row.refresh_time?.toISOString?.() || row.refresh_time || null;
        return !latest || (value && value > latest) ? value : latest;
      }, null),
    });
  }

  return {
    fetched: sourceRows.length,
    valid: rows.length,
    invalid: invalidRows.length,
    invalid_samples: invalidRows.slice(0, 10).map((row) => ({
      node_id: row.node_id || null,
      lantern_id: row.lantern_id || null,
      parliament_id: row.parliament_id || null,
      refresh_time: row.refresh_time || null,
    })),
    stored_latest: latestRows.length,
    unchanged_latest: rows.length - latestRows.length,
    stored_history_attempted: historyRows.length,
    v2_evaluated: v2Summary.evaluated,
    v2_skipped: v2Summary.skipped,
    v2_failed: v2Summary.failed,
    v2_deferred: v2Summary.deferred,
  };
}

export async function reconcileStoredSelmosRawOperationalSnapshots({
  io = null,
  now = new Date(),
} = {}) {
  const rows = await SelmosNodeStatus.findAll({
    where: {
      [Op.and]: [
        {
          [Op.or]: [
            { refresh_time: null },
            SelmosNodeStatus.sequelize.where(
              SelmosNodeStatus.sequelize.col('raw_reported_at'),
              Op.gt,
              SelmosNodeStatus.sequelize.col('refresh_time'),
            ),
          ],
        },
        {
          [Op.or]: [
            { pwr: { [Op.ne]: null } },
            { irms: { [Op.ne]: null } },
            { ack_code: { [Op.in]: ['on', 'off', 'fault', 'cut', 'power_loss'] } },
          ],
        },
      ],
      raw_reported_at: { [Op.ne]: null },
    },
    order: [['raw_reported_at', 'DESC']],
    limit: 10_000,
    raw: true,
  });
  const updates = rows
    .map((row) => {
      const columns = {
        raw_reported_at: new Date(row.raw_reported_at),
        vrms: nullableFiniteNumber(row.vrms),
        irms: nullableFiniteNumber(row.irms),
        pwr: nullableFiniteNumber(row.pwr),
        dim_ctrl: nullableFiniteNumber(row.dim_ctrl),
        raw_payload: row.raw_payload || {},
      };
      const operational = operationalColumnsFromSelmosTelemetry(
        {
          acknowledgement_code: row.ack_code,
          raw: row.raw_payload || {},
        },
        columns,
        now,
      );
      return operational
        ? {
            node_id: row.node_id,
            lantern_id: row.lantern_id || row.node_id,
            node_type: row.node_type || 'selmos',
            ...operational,
          }
        : null;
    })
    .filter(Boolean);

  if (updates.length) {
    await SelmosNodeStatus.bulkCreate(updates, {
      updateOnDuplicate: [
        'status',
        'current',
        'voltage',
        'active_power',
        'dim',
        'final_status',
        'secondary_status',
        'refresh_time',
        'generate_time',
        'heartbeat_age_seconds',
        'status_payload',
        'last_synced_at',
        'updated_at',
      ],
    });
    selmosOverviewCache.clear();
    invalidateLanternOverviewSnapshots();
    io?.emit?.('selmos:status-update', {
      source: 'stored-raw-reconciliation',
      updated: updates.length,
      parlimen: null,
      latest_reported_at: updates[0]?.refresh_time?.toISOString?.() || null,
    });
  }

  return { scanned: rows.length, updated: updates.length };
}

export async function syncSelmosStatuses({ source = 'manual', io = null } = {}) {
  if (!isSelmosConfigured()) {
    const error = new Error('SELMOS credentials are not configured');
    error.status = 503;
    throw error;
  }
  if (!isSelmosIngestEnabled()) throw selmosIngestDisabledError();

  if (activeSync) return activeSync;

  activeSync = (async () => {
    const startedAt = new Date();
    const rawRows = await listConfiguredParliamentStatuses();
    const persisted = await persistSelmosStatusRows(rawRows, { source, io });
    const rawReconciliation = await reconcileStoredSelmosRawOperationalSnapshots({ io });

    // Legacy SELMOS-specific fault/blackout classifiers are intentionally not
    // invoked. Extended raw observations flow through the shared V2 engine.
    const incidents = { authority: 'streetlight_rule_engine_v2', legacy_reconciliation: false };
    const deviceAlerts = { authority: 'streetlight_rule_engine_v2', legacy_reconciliation: false };

    lastSyncResult = {
      ok: true,
      source,
      started_at: startedAt.toISOString(),
      finished_at: new Date().toISOString(),
      fetched: persisted.fetched,
      valid: persisted.valid,
      invalid: persisted.invalid,
      invalid_samples: persisted.invalid_samples,
      stored_latest: persisted.stored_latest,
      unchanged_latest: persisted.unchanged_latest,
      stored_history_attempted: persisted.stored_history_attempted,
      v2_evaluated: persisted.v2_evaluated,
      v2_skipped: persisted.v2_skipped,
      v2_failed: persisted.v2_failed,
      v2_deferred: persisted.v2_deferred,
      raw_operational_reconciliation: rawReconciliation,
      incidents,
      device_alerts: deviceAlerts,
    };
    return lastSyncResult;
  })().finally(() => {
    activeSync = null;
  });

  return activeSync;
}

// The planner's row estimate for the history table. An exact count(*) of it
// (14 GB, ~13M rows) reads ~5.4 GB of pages on this HDD-backed host; a status
// readout does not need the last row.
async function estimatedSelmosHeartbeatCount() {
  const [row] = await SelmosHeartbeat.sequelize.query(
    "SELECT reltuples::bigint AS estimate FROM pg_class WHERE relname = 'selmos_heartbeats'",
    { type: 'SELECT' },
  );
  const estimate = Number(row?.estimate);
  return Number.isFinite(estimate) && estimate >= 0 ? estimate : null;
}

export async function getSelmosSyncStatus() {
  const [latestCount, historyCount, rawCoverageCount, latestSynced, latestRawSynced] =
    await Promise.all([
      SelmosNodeStatus.count(),
      estimatedSelmosHeartbeatCount(),
      SelmosNodeStatus.count({ where: { raw_source: 'raw_status_history' } }),
      SelmosNodeStatus.max('last_synced_at'),
      SelmosNodeStatus.max('raw_synced_at'),
    ]);

  return {
    configured: isSelmosConfigured(),
    running: Boolean(activeSync),
    latest_count: latestCount,
    history_count: historyCount,
    history_count_is_estimate: true,
    latest_synced_at: latestSynced ? new Date(latestSynced).toISOString() : null,
    last_sync: lastSyncResult,
    raw_telemetry: {
      running: Boolean(activeRawTelemetrySweep),
      covered: rawCoverageCount,
      total: latestCount,
      coverage_pct:
        latestCount > 0 ? Number(((rawCoverageCount / latestCount) * 100).toFixed(2)) : 0,
      latest_synced_at: latestRawSynced ? new Date(latestRawSynced).toISOString() : null,
      last_sweep: lastRawTelemetrySweepResult,
    },
  };
}

// Above this many identities, a WHERE identity_key IN (...) OR node_id IN (...)
// clause carries tens of thousands of bound parameters (SELMOS covers the
// whole fleet, unlike a scoped parliament/group request) and touches nearly
// every row in streetlight_rule_states anyway. Parsing/binding a
// multi-thousand-parameter clause on every request, with no reusable plan
// cache hit since the list length differs call to call, costs more than
// reading the table straight through. Mirrors the same threshold already
// used for this exact tradeoff in analyticsController.js's rule-state
// overlay.
const SELMOS_RULE_STATE_IN_THRESHOLD = 2000;
const SELMOS_RULE_STATE_FULL_SCAN_CACHE_TTL_MS = Math.max(
  1_000,
  Number(process.env.ANALYTICS_RULE_STATE_SCAN_TTL_MS || 5_000),
);
let selmosRuleStateFullScanCache = { at: 0, promise: null };

function fetchAllRuleStatesForSelmosOverview() {
  const now = Date.now();
  if (
    selmosRuleStateFullScanCache.promise &&
    now - selmosRuleStateFullScanCache.at < SELMOS_RULE_STATE_FULL_SCAN_CACHE_TTL_MS
  ) {
    return selmosRuleStateFullScanCache.promise;
  }
  const promise = StreetlightRuleState.findAll({ raw: true });
  selmosRuleStateFullScanCache = { at: now, promise };
  promise.catch(() => {
    if (selmosRuleStateFullScanCache.promise === promise) {
      selmosRuleStateFullScanCache = { at: 0, promise: null };
    }
  });
  return promise;
}

/**
 * Replace a migrated node's SELMOS telemetry with its latest canonical reading.
 *
 * Identity stays SELMOS's: lat/lon, lantern_id and parliament are not in the
 * canonical schema at all, so the point keeps them. Only the measurements and
 * the state derived from them are swapped.
 *
 * The derived state is recomputed with the same two classifiers the SELMOS path
 * uses, rather than mapped by hand, so a migrated lantern and a SELMOS one are
 * described in exactly the same vocabulary -- including the stale branch: when
 * the canonical reading ages out, classifySelmosOperationalState reports it as
 * stale and the map keeps showing the last known state instead of flipping the
 * lantern to OFF.
 */
export function applyCanonicalTelemetryToPoint(point, reading) {
  const telemetry = {
    voltage: reading.vrms,
    current: reading.irms,
    active_power: reading.power_w,
    dim: reading.brightness_percent,
    refresh_time: reading.source_timestamp,
    // final_status / status are SELMOS's own derived verdict. The canonical
    // stream carries no equivalent, and the V2 engine already refuses to treat
    // that vendor verdict as evidence, so nothing is substituted for it here.
  };
  const operational = classifySelmosOperationalState(telemetry, Date.now());
  const status = operational.operational_status;
  const classification = classifySelmosHealth(telemetry, status);
  // nullableFiniteNumber, not finiteNumber: Number(null) is 0, so the plain
  // conversion turns "this node does not report brightness" into "this node is
  // at 0% dim". node-zigbee ships brightness_pct: null on every heartbeat, so
  // that would claim full dim for all 267 migrated lanterns -- while they draw
  // full power, which is precisely the contradiction R08 keys on.
  const brightness = nullableFiniteNumber(reading.brightness_percent);
  const ageSeconds = reading.source_timestamp
    ? Math.max(0, Math.round((Date.now() - new Date(reading.source_timestamp).getTime()) / 1000))
    : null;

  return {
    ...point,
    status: classification.lantern_faulty ? 'faulty' : status,
    current_state: operational.lamp_state,
    lamp_state: operational.lamp_state,
    controller_status: operational.controller_status,
    supply_status: operational.supply_status,
    confidence: operational.confidence,
    confidence_level: operational.confidence_level,
    state_reason: classification.reason || operational.state_reason,
    last_seen: reading.source_timestamp,
    heartbeat_age_seconds: ageSeconds,
    glow_intensity:
      operational.lamp_state === 'on' || operational.lamp_state === 'dim'
        ? Number(Math.max(0.45, Math.min(1, (brightness ?? 100) / 100)).toFixed(2))
        : 0,
    vrms: reading.vrms,
    irms: reading.irms,
    power: reading.power_w,
    pwr: reading.power_w,
    pf: reading.pf,
    power_factor: reading.pf,
    power_factor_source: 'canonical_reported_pf',
    power_factor_confidence: reading.pf === null ? 'unknown' : 'high',
    raw_vrms: reading.vrms,
    raw_irms: reading.irms,
    raw_pwr: reading.power_w,
    raw_pf: reading.pf,
    raw_reported_at: reading.source_timestamp,
    raw_source: 'canonical',
    on_ctrl: reading.on_ctrl,
    off_ctrl: reading.off_ctrl,
    dim_ctrl: reading.dim_ctrl,
    lamp_ctrl: reading.lamp_ctrl,
    zcd: reading.zcd,
    vsensor: reading.vsensor,
    gps_timefix: reading.gps_timefix,
    ack_code: reading.ack_code,
    actual_state: operational.lamp_state,
    availability_status: operational.controller_status === 'online' ? 'ONLINE' : 'STALE',
    mains_status:
      operational.supply_status === 'power_loss'
        ? 'POWER_LOSS'
        : operational.supply_status.toUpperCase(),
    power_loss_status: operational.supply_status === 'power_loss' ? 'ACTIVE' : 'NORMAL',
    power_loss_reason: operational.supply_status === 'power_loss' ? classification.reason : null,
    issue_status: ['faulty', 'power_loss', 'supply_fault', 'offline'].includes(
      classification.lantern_faulty ? 'faulty' : status,
    )
      ? classification.lantern_faulty
        ? 'faulty'
        : status
      : null,
    ...classification,
    // After the classification spread on purpose: classifySelmosHealth carries
    // its own brightness_source, derived from the SELMOS dim column this point
    // is no longer showing.
    brightness,
    dim_level: brightness,
    brightness_source: brightness === null ? null : 'canonical_reported_dim',
    // The SELMOS verdict is not carried over: it describes a reading this point
    // is no longer showing.
    selmos_reported_state: null,
    source: 'canonical',
    data_source: 'CANONICAL_HEARTBEAT_V1',
    telemetry_source: 'canonical',
    canonical_device_timestamp: reading.device_timestamp_raw,
    canonical_gateway_id: reading.gateway_id,
  };
}

export async function getStoredSelmosOverviewPoints(query = {}, { includeDetails = true } = {}) {
  const rows = await SelmosNodeStatus.findAll({
    ...(includeDetails ? {} : { attributes: SELMOS_MAP_OVERVIEW_ATTRIBUTES }),
    where: filteredWhere(query),
    order: [
      ['parliament', 'ASC'],
      ['lantern_id', 'ASC'],
      ['node_id', 'ASC'],
    ],
    raw: true,
  });

  const points = rows
    .map((row) => pointFromStoredRow(row, { includeDetails }))
    .filter(
      (point) =>
        point.lantern_id &&
        Number.isFinite(Number(point.lat)) &&
        Number.isFinite(Number(point.lng)),
    );
  // Nodes migrated to the canonical Kafka stream take their telemetry from
  // there instead of from the SELMOS columns above. Cutover is per node, on its
  // first canonical heartbeat: a listed node that Kafka has not spoken for yet
  // keeps showing its last SELMOS reading, so listing a node can never blank it
  // off the map.
  const ownedIdentities = points
    .map((point) => point.node_id)
    .filter((nodeId) => isCanonicalOwnedNode(nodeId));
  if (ownedIdentities.length) {
    try {
      const canonicalByIdentity = await fetchLatestCanonicalTelemetry(ownedIdentities);
      if (canonicalByIdentity.size) {
        for (let index = 0; index < points.length; index += 1) {
          const point = points[index];
          if (!isCanonicalOwnedNode(point.node_id)) continue;
          const reading = canonicalByIdentity.get(
            String(point.node_id || '')
              .trim()
              .replace(/^0x/i, '')
              .toUpperCase(),
          );
          if (reading) points[index] = applyCanonicalTelemetryToPoint(point, reading);
        }
      }
    } catch (error) {
      // A failed overlay must degrade to the SELMOS reading, never drop the
      // lantern: these nodes exist on the map only through their SELMOS row.
      console.error('[canonical-owned] telemetry overlay failed:', error.message);
    }
  }

  // A placeholder lantern_id is not an identity (see selmosLanternIdentity).
  const lanternKey = (point) =>
    isPlaceholderLanternId(point.lantern_id) ? null : point.lantern_id;
  const identities = [
    ...new Set(
      points
        .flatMap((point) => [lanternKey(point), point.node_id])
        .filter(Boolean)
        .map((value) => String(value).trim().toUpperCase()),
    ),
  ];
  const states = identities.length
    ? identities.length > SELMOS_RULE_STATE_IN_THRESHOLD
      ? await fetchAllRuleStatesForSelmosOverview()
      : await StreetlightRuleState.findAll({
          where: {
            [Op.or]: [
              { identity_key: { [Op.in]: identities } },
              { node_id: { [Op.in]: identities } },
            ],
          },
          raw: true,
        })
    : [];
  const byIdentity = new Map();
  for (const state of states) {
    for (const value of [state.identity_key, state.node_id]) {
      const key = String(value || '')
        .trim()
        .toUpperCase();
      if (key) byIdentity.set(key, state);
    }
  }
  return points.map((point) => {
    const state = [lanternKey(point), point.node_id]
      .map((value) =>
        String(value || '')
          .trim()
          .toUpperCase(),
      )
      .map((key) => key && byIdentity.get(key))
      .find(Boolean);
    if (!state?.latest_decision) return point;
    const ruleId = state.active_rule_id || null;
    const rule = ruleId ? RULE_CATALOG[ruleId] : null;
    const active = state.status === 'ACTIVE' && Boolean(rule);
    return {
      ...point,
      rule_id: ruleId || state.latest_decision.primary_rule_id || null,
      active_rule_id: ruleId,
      candidate_rule_id: state.candidate_rule_id || null,
      lifecycle_status: state.status,
      rule_version: state.rule_version,
      config_version: state.config_version,
      rule_category: rule?.category || state.latest_decision.rule_category || null,
      health_status: active
        ? rule.health
        : state.latest_decision.quality?.status === 'VALID'
          ? 'NORMAL'
          : 'UNKNOWN',
      fault_code: active ? rule.label : null,
      fault_domain: active ? rule.domain : null,
      severity: active ? rule.severity : 'normal',
      priority: active ? rule.priority : null,
      lantern_faulty: active && ['R08', 'R09'].includes(ruleId),
      lantern_fault_code: active && ['R08', 'R09'].includes(ruleId) ? ruleId : null,
      lantern_fault_label: active && ['R08', 'R09'].includes(ruleId) ? rule.label : null,
      lantern_fault_status: active && ['R08', 'R09'].includes(ruleId) ? 'ACTIVE' : 'NORMAL',
      power_loss_status: active && ruleId === 'R12' ? 'ACTIVE' : 'NORMAL',
      effective_command: state.latest_decision.effective_command,
      secondary_faults: state.latest_decision.secondary_faults || [],
      classification_authority: 'streetlight_rule_engine_v2',
    };
  });
}

export async function getStoredSelmosRawTelemetry(nodeId) {
  const resolvedNodeId = String(nodeId || '').trim();
  if (!resolvedNodeId) return null;
  const row = await SelmosNodeStatus.findByPk(resolvedNodeId, { raw: true });
  return row ? storedRawTelemetryFromRow(row, 'stored_raw_fallback') : null;
}

// Only the columns storedRawTelemetryFromRow actually reads. This is the
// continuously-synced 22-field record (syncSelmosRawTelemetryBatch keeps it
// fresh in the background for every node) served straight from the DB, so a
// map-wide prefetch never has to fan live calls out to the SELMOS upstream.
const RAW_TELEMETRY_ATTRIBUTES = [
  'node_id',
  'lantern_id',
  'parliament',
  'parliament_id',
  'raw_reported_at',
  'refresh_time',
  'dc_status',
  'vrms',
  'voltage',
  'irms',
  'current',
  'pwr',
  'active_power',
  'pf',
  'ack_code',
  'msg_id',
  'siv',
  'hdop',
  'gps_timefix',
  'ac_status',
  'zcd',
  'vsensor',
  'off_ctrl',
  'on_ctrl',
  'dim_ctrl',
  'dim',
  'auto_profile',
  'ctrl_mode',
  'lamp_ctrl',
  'queue_msg',
  'raw_source',
  'raw_synced_at',
  'last_synced_at',
];

export async function getStoredSelmosRawTelemetryBulk(query = {}) {
  const rows = await SelmosNodeStatus.findAll({
    attributes: RAW_TELEMETRY_ATTRIBUTES,
    where: filteredWhere(query),
    order: [
      ['parliament', 'ASC'],
      ['lantern_id', 'ASC'],
      ['node_id', 'ASC'],
    ],
    raw: true,
  });
  return rows
    .filter((row) => row.node_id || row.lantern_id)
    .map((row) => storedRawTelemetryFromRow(row, 'stored_bulk_snapshot'));
}

export async function getStoredOrLiveSelmosOverviewPoints(
  query = {},
  { includeDetails = true } = {},
) {
  const parlimen = String(query.parlimen || query.parliament || '')
    .trim()
    .toUpperCase();
  const cacheKey = JSON.stringify({ includeDetails, parlimen });
  const cached = selmosOverviewCache.get(cacheKey);
  const now = Date.now();
  if (cached && now - cached.timestamp < SELMOS_OVERVIEW_CACHE_TTL_MS) {
    return cached.promise;
  }

  const promise = (async () => {
    const stored = await getStoredSelmosOverviewPoints(query, { includeDetails });
    if (stored.length) return stored;
    try {
      const timeoutPromise = new Promise((resolve) => setTimeout(() => resolve([]), 3000));
      return await Promise.race([getNormalizedOverviewPoints(), timeoutPromise]);
    } catch {
      return [];
    }
  })();

  selmosOverviewCache.set(cacheKey, { timestamp: now, promise });

  if (selmosOverviewCache.size > 20) {
    for (const [k, v] of selmosOverviewCache.entries()) {
      if (now - v.timestamp > SELMOS_OVERVIEW_CACHE_TTL_MS) {
        selmosOverviewCache.delete(k);
      }
    }
  }

  try {
    return await promise;
  } catch (e) {
    selmosOverviewCache.delete(cacheKey);
    throw e;
  }
}
