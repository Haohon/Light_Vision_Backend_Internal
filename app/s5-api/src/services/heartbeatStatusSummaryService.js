import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';

export const STATUS_SUMMARY_CODES = Object.freeze([
  'H1',
  'H2',
  'H3',
  'H4',
  'E1',
  'E2',
  'E3',
  'E4',
  'NO1',
  'NO2',
  'NO3',
]);

const KL_OFFSET_MS = 8 * 60 * 60 * 1000;
const WINDOW_MS = 24 * 60 * 60 * 1000;
// The counts span a 24-hour window and cost a 0.4 s scan; a minute behind is fine.
const CACHE_TTL_MS = 60_000;

let allNodeCache = {
  windowStartMs: null,
  expiresAt: 0,
  value: null,
  promise: null,
};

export function normalizeStatusSummaryNodeId(value) {
  if (value == null) return null;
  const normalized = String(value).trim().replace(/^0x/i, '').toUpperCase();
  return normalized || null;
}

export function normalizeStatusSummaryAck(raw) {
  if (raw == null || raw === '') return null;
  const text = String(raw).trim().toUpperCase();
  if (!text) return null;

  if (STATUS_SUMMARY_CODES.includes(text)) return text;

  const aliases = {
    '0X20': 'H1',
    20: 'H1',
    '0X21': 'H2',
    21: 'H2',
    '0X40': 'H3',
    40: 'H3',
    '0X41': 'H4',
    41: 'H4',
    '0X10': 'H1',
    10: 'H1',
    '0X11': 'H2',
    11: 'H2',
    '0X12': 'H3',
    12: 'H3',
    '0X13': 'H4',
    13: 'H4',
    '0X30': 'E1',
    30: 'E1',
    48: 'E1',
    '0X31': 'E2',
    31: 'E2',
    49: 'E2',
    '0X32': 'E3',
    32: 'E3',
    '0X33': 'E4',
    33: 'E4',
    '0X50': 'NO1',
    50: 'NO1',
    80: 'NO1',
    '0X51': 'NO2',
    51: 'NO2',
    81: 'NO2',
    '0X52': 'NO3',
    52: 'NO3',
    82: 'NO3',
  };

  return aliases[text] || null;
}

export function getActiveStatusWindow(nowValue = Date.now()) {
  const nowMs = nowValue instanceof Date ? nowValue.getTime() : Number(nowValue);
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const klWallClock = new Date(safeNowMs + KL_OFFSET_MS);
  const year = klWallClock.getUTCFullYear();
  const month = klWallClock.getUTCMonth();
  const day = klWallClock.getUTCDate();
  const hour = klWallClock.getUTCHours();

  let startMs = Date.UTC(year, month, day, 19) - KL_OFFSET_MS;
  if (hour < 19) startMs -= WINDOW_MS;

  return {
    startMs,
    endMs: startMs + WINDOW_MS,
  };
}

// Every lantern row of the latest-heartbeats list carries this label; building
// it (two zoned toLocaleDateString calls) per row was most of that list's time.
const windowLabels = new Map();

function formatWindowLabel(windowStartMs) {
  let label = windowLabels.get(windowStartMs);
  if (label === undefined) {
    if (windowLabels.size > 16) windowLabels.clear();
    label = buildWindowLabel(windowStartMs);
    windowLabels.set(windowStartMs, label);
  }
  return label;
}

function buildWindowLabel(windowStartMs) {
  const formatDate = (date) =>
    date.toLocaleDateString('en-GB', {
      timeZone: 'Asia/Kuala_Lumpur',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });

  return `${formatDate(new Date(windowStartMs))} 19:00 → ${formatDate(new Date(windowStartMs + WINDOW_MS))} 19:00`;
}

export function makeEmptyStatusSummary(windowStartMs = getActiveStatusWindow().startMs) {
  return {
    H1: 0,
    H2: 0,
    H3: 0,
    H4: 0,
    E1: 0,
    E2: 0,
    E3: 0,
    E4: 0,
    NO1: 0,
    NO2: 0,
    NO3: 0,
    window_label: formatWindowLabel(windowStartMs),
  };
}

export function aggregateStatusSummaryRows(
  rows = [],
  windowStartMs = getActiveStatusWindow().startMs,
) {
  const summaries = new Map();

  for (const row of rows) {
    const nodeId = normalizeStatusSummaryNodeId(row.node_id ?? row.node_key);
    const status = normalizeStatusSummaryAck(row.ack_code ?? row.status);
    const count = Number(row.received_count ?? row.count ?? 0);
    if (!nodeId || !status || !Number.isFinite(count) || count <= 0) continue;

    const summary = summaries.get(nodeId) || makeEmptyStatusSummary(windowStartMs);
    summary[status] += count;
    summaries.set(nodeId, summary);
  }

  return summaries;
}

function mergeStatusSummaries(summaries, aliases, windowStartMs) {
  const merged = makeEmptyStatusSummary(windowStartMs);
  const keys = new Set(aliases.map(normalizeStatusSummaryNodeId).filter(Boolean));

  for (const key of keys) {
    const summary = summaries.get(key);
    if (!summary) continue;
    for (const code of STATUS_SUMMARY_CODES) merged[code] += Number(summary[code] || 0);
  }

  return merged;
}

async function queryAllNodeStatusSummaries(window) {
  const rows = await sequelize.query(
    `
      SELECT
        upper(regexp_replace(btrim(node_id), '^0x', '', 'i')) AS node_id,
        ack_code,
        count(*)::integer AS received_count
      FROM heartbeats
      WHERE created_at >= :start
        AND created_at < :end
        AND node_id IS NOT NULL
      GROUP BY upper(regexp_replace(btrim(node_id), '^0x', '', 'i')), ack_code
    `,
    {
      replacements: {
        start: new Date(window.startMs),
        end: new Date(window.endMs),
      },
      type: QueryTypes.SELECT,
    },
  );

  return aggregateStatusSummaryRows(rows, window.startMs);
}

export async function getAllNodeStatusSummaries({ now = Date.now(), bypassCache = false } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const window = getActiveStatusWindow(safeNowMs);

  if (
    !bypassCache &&
    allNodeCache.windowStartMs === window.startMs &&
    allNodeCache.value &&
    allNodeCache.expiresAt > safeNowMs
  ) {
    return { summaries: allNodeCache.value, window };
  }

  if (!bypassCache && allNodeCache.windowStartMs === window.startMs && allNodeCache.promise) {
    return allNodeCache.promise;
  }

  const pending = queryAllNodeStatusSummaries(window)
    .then((summaries) => {
      allNodeCache = {
        windowStartMs: window.startMs,
        expiresAt: Math.min(safeNowMs + CACHE_TTL_MS, window.endMs),
        value: summaries,
        promise: null,
      };
      return { summaries, window };
    })
    .catch((error) => {
      allNodeCache.promise = null;
      throw error;
    });

  allNodeCache = {
    windowStartMs: window.startMs,
    expiresAt: 0,
    value: null,
    promise: pending,
  };

  return pending;
}

export function getStatusSummaryForAliases(aggregate, ...aliases) {
  if (!aggregate?.summaries || !aggregate?.window) return null;
  return mergeStatusSummaries(aggregate.summaries, aliases, aggregate.window.startMs);
}

export async function queryStatusSummaryForAliases(aliases, { now = Date.now() } = {}) {
  const normalizedAliases = [...new Set(aliases.map(normalizeStatusSummaryNodeId).filter(Boolean))];
  const window = getActiveStatusWindow(now);
  if (!normalizedAliases.length) return makeEmptyStatusSummary(window.startMs);

  const rows = await sequelize.query(
    `
      SELECT
        upper(regexp_replace(btrim(node_id), '^0x', '', 'i')) AS node_id,
        ack_code,
        count(*)::integer AS received_count
      FROM heartbeats
      WHERE created_at >= :start
        AND created_at < :end
        AND upper(regexp_replace(btrim(node_id), '^0x', '', 'i')) IN (:aliases)
      GROUP BY upper(regexp_replace(btrim(node_id), '^0x', '', 'i')), ack_code
    `,
    {
      replacements: {
        start: new Date(window.startMs),
        end: new Date(window.endMs),
        aliases: normalizedAliases,
      },
      type: QueryTypes.SELECT,
    },
  );

  const summaries = aggregateStatusSummaryRows(rows, window.startMs);
  return mergeStatusSummaries(summaries, normalizedAliases, window.startMs);
}

export function clearStatusSummaryCache() {
  allNodeCache = {
    windowStartMs: null,
    expiresAt: 0,
    value: null,
    promise: null,
  };
}
