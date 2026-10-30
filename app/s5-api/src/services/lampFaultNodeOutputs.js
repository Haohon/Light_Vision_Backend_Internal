/*
 * The controller's own outputs behind every lamp-not-lighting fault (R08), so
 * the map can say whether the lamp or the controller is at fault (user rule
 * 2026-10-13: Device faults split into Lantern fault and Node fault).
 *
 * R08 is "told ON, mains normal, under 15 W". Whether the lamp was ever
 * switched is in the node's status byte: its ON, DIM and OFF outputs. Over the
 * night of 12-13 Oct, of S3 readings told ON at 206-260 V with zero-cross:
 *
 *   ON output set (1/x/x)           1,683 lanterns   99.8-100% lit, ~171 W
 *   ON clear, DIM or OFF set        266 lanterns     0-15% lit, ~8-11 W
 *   all three clear (0/0/0)         102 lanterns     93.7% lit -- these
 *                                                    nodes do not report them
 *
 * So a dark lamp with its ON output clear and DIM or OFF set is the controller
 * holding it off (as R17 already says for 0/0/1), not the lamp. ADA5 showed it
 * on one lamp: dark at ~11 W with 0/1/1 from 19:08 to 22:09, then after a
 * four-minute supply cut it powered up with 1/0/1 and drew 182.7 W.
 *
 * The rule decision does not keep these bits, and a decision made before they
 * mattered never would, so they are read here from the lantern's latest
 * reading TOLD ON (lamp_ctrl 1) within the map's 48 h retention -- the morning
 * switch-off reading (lamp_ctrl 0, outputs off) would make every lamp fault
 * look like a controller fault. Only R08 rows are looked up: ~200 lanterns,
 * one indexed read each on (identity_key, source_timestamp).
 *
 * Sets `node_outputs` to "on/dim/off" (e.g. "0/1/1"), or null when there is no
 * such reading (SELMOS lanterns, which report no status byte).
 */
import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import { DEVICE_FAULT_LAYERS_FROM_MS } from '../config/deviceFaultLayers.js';

const RETENTION_MS = 48 * 60 * 60 * 1000;
const CACHE_TTL_MS = 60 * 1000;
const cache = new Map(); // identity -> { at, outputs }

export function resetLampFaultNodeOutputsCache() {
  cache.clear();
}

const keysOf = (row) =>
  [row.identity_key, row.node_id, row.eui64, row.lantern_id]
    .map((value) =>
      String(value ?? '')
        .trim()
        .toUpperCase(),
    )
    .filter((value) => value && !['DEFAULT', 'NULL', '-', '1', '2'].includes(value));

const bit = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

// The ON output clear while DIM or OFF is set: the controller is holding the
// lamp off, so the fault is the node's. All three clear is a node that does
// not report them, and no reading cannot say; both stay the lamp's. Kept in
// step with the browser's utils/controllerFault.js.
export const isControllerHoldingLampOff = (nodeOutputs) => {
  const parts = String(nodeOutputs || '')
    .split('/')
    .map((part) => Number(part));
  if (parts.length !== 3 || parts.some((part) => !Number.isFinite(part))) return false;
  const [on, dim, off] = parts;
  return on === 0 && (dim === 1 || off === 1);
};

export const formatNodeOutputs = (row) => {
  const on = bit(row?.on_ctrl);
  const dim = bit(row?.dim_ctrl);
  const off = bit(row?.off_ctrl);
  return on === null || dim === null || off === null ? null : `${on}/${dim}/${off}`;
};

async function queryLatestToldOnOutputs(keys, sinceIso) {
  return sequelize.query(
    `
    SELECT DISTINCT ON (identity_key)
      upper(identity_key) AS identity_key,
      canonical_payload ->> 'on_ctrl' AS on_ctrl,
      canonical_payload ->> 'dim_ctrl' AS dim_ctrl,
      canonical_payload ->> 'off_ctrl' AS off_ctrl
    FROM canonical_node_observations
    WHERE identity_key IN (:keys)
      AND data_source = 'CANONICAL_HEARTBEAT_V1'
      AND source_timestamp >= :since
      AND canonical_payload ->> 'lamp_ctrl' = '1'
    ORDER BY identity_key, source_timestamp DESC
  `,
    { replacements: { keys, since: sinceIso }, type: QueryTypes.SELECT },
  );
}

export async function applyLampFaultNodeOutputs(
  rows,
  { nowMs = Date.now(), query = queryLatestToldOnOutputs } = {},
) {
  if (!Array.isArray(rows) || !rows.length) return 0;
  const targets = [];
  for (const row of rows) {
    if (row.active_rule_id === 'R08' && row.lifecycle_status === 'ACTIVE') targets.push(row);
    else if (row.node_outputs !== undefined) row.node_outputs = null;
  }
  if (!targets.length) return 0;

  const missing = new Set();
  for (const row of targets) {
    for (const key of keysOf(row)) {
      const entry = cache.get(key);
      if (!entry || nowMs - entry.at >= CACHE_TTL_MS) missing.add(key);
    }
  }
  if (missing.size) {
    const found = await query([...missing], new Date(nowMs - RETENTION_MS).toISOString());
    const byKey = new Map(
      (found || []).map((row) => [String(row.identity_key).toUpperCase(), formatNodeOutputs(row)]),
    );
    for (const key of missing) cache.set(key, { at: nowMs, outputs: byKey.get(key) ?? null });
  }

  let applied = 0;
  for (const row of targets) {
    let outputs = null;
    for (const key of keysOf(row)) {
      outputs = cache.get(key)?.outputs ?? null;
      if (outputs) break;
    }
    row.node_outputs = outputs;
    if (outputs) applied += 1;
  }
  return applied;
}

/*
 * The same evidence as of a moment in the past, for the historical views
 * (user rule 2026-10-13: a fault judged the node's is never called a lantern
 * fault, in history either). For each identity and instant: the outputs of
 * the latest reading told ON at or before it, within the same 48 h. A night
 * hour finds one of its own readings; a daytime hour, the night before's
 * last. Judged at each moment rather than from today's outputs, since a
 * controller can behave differently from one night to the next.
 *
 * One LIMIT 1 probe per pair on (identity_key, source_timestamp): about six
 * page reads each on a cold night (2026-09-27), never a scan of the 17 GB
 * table. A settled moment never changes, so it is cached; one in the last
 * ten minutes is rounded to its minute and re-read after a minute.
 */
const SETTLED_MS = 10 * 60 * 1000;
const PAST_CACHE_MAX = 50_000;
const PAIRS_PER_QUERY = 2000;
const pastCache = new Map(); // `${identity}|${atMs}` -> { at, outputs }

async function queryToldOnOutputsAt(identities, ats) {
  return sequelize.query(
    `
    SELECT p.identity_key, p.at,
           x.on_ctrl, x.dim_ctrl, x.off_ctrl
    FROM unnest(ARRAY[:identities]::text[], ARRAY[:ats]::timestamptz[]) AS p(identity_key, at)
    CROSS JOIN LATERAL (
      SELECT
        o.canonical_payload ->> 'on_ctrl' AS on_ctrl,
        o.canonical_payload ->> 'dim_ctrl' AS dim_ctrl,
        o.canonical_payload ->> 'off_ctrl' AS off_ctrl
      FROM canonical_node_observations o
      WHERE o.identity_key = p.identity_key
        AND o.data_source = 'CANONICAL_HEARTBEAT_V1'
        AND o.source_timestamp <= p.at
        AND o.source_timestamp > p.at - interval '48 hours'
        AND o.canonical_payload ->> 'lamp_ctrl' = '1'
      ORDER BY o.source_timestamp DESC
      LIMIT 1
    ) x
  `,
    { replacements: { identities, ats }, type: QueryTypes.SELECT },
  );
}

export const controllerOutputsKey = (identity, atMs) =>
  `${String(identity ?? '')
    .trim()
    .toUpperCase()}|${Number(atMs)}`;

export function resetControllerOutputsAtCache() {
  pastCache.clear();
}

/*
 * The settled part of the cache, to keep across a restart (27 Oct). A
 * restart emptied it, and the first Historical warm-up then probed every
 * lantern-hour of two nights again on the hard disk: 442 s against 5.6 s
 * warm, long enough to stall Kafka and restart the ingestion services. A
 * settled moment's outputs never change, so a saved one is as good as new.
 * [[cacheKey, outputs], ...], newest last.
 */
export function controllerOutputsSnapshot({ nowMs = Date.now() } = {}) {
  const entries = [];
  for (const [cacheKey, entry] of pastCache) {
    const atMs = Number(cacheKey.slice(cacheKey.lastIndexOf('|') + 1));
    if (Number.isFinite(atMs) && nowMs - atMs >= SETTLED_MS)
      entries.push([cacheKey, entry.outputs ?? null]);
  }
  return entries;
}

// Puts a saved snapshot back, ahead of anything cached since (which wins).
export function restoreControllerOutputs(entries = [], { nowMs = Date.now() } = {}) {
  const current = [...pastCache];
  pastCache.clear();
  let restored = 0;
  for (const item of Array.isArray(entries) ? entries : []) {
    if (!Array.isArray(item) || typeof item[0] !== 'string') continue;
    pastCache.set(item[0], { at: nowMs, outputs: item[1] ?? null });
    restored += 1;
  }
  for (const [key, entry] of current) {
    pastCache.delete(key);
    pastCache.set(key, entry);
  }
  while (pastCache.size > PAST_CACHE_MAX) pastCache.delete(pastCache.keys().next().value);
  return restored;
}

/*
 * pairs: [{ identity, atMs }]. Returns a Map controllerOutputsKey(identity,
 * atMs) -> "on/dim/off", or null where there is no such reading.
 */
export async function controllerOutputsAt(
  pairs = [],
  { nowMs = Date.now(), query = queryToldOnOutputsAt } = {},
) {
  const result = new Map();
  const missing = new Map(); // cache key -> [result keys]
  for (const pair of Array.isArray(pairs) ? pairs : []) {
    const identity = String(pair?.identity ?? '')
      .trim()
      .toUpperCase();
    const atMs = Math.min(Number(pair?.atMs), nowMs);
    if (!identity || !Number.isFinite(atMs)) continue;
    const resultKey = controllerOutputsKey(identity, pair.atMs);
    if (result.has(resultKey)) continue;
    // From the device fault layers on, an R08 is the lamp's by the engine's
    // own numbers: no outputs, so nothing re-reads it as the controller's.
    if (atMs >= DEVICE_FAULT_LAYERS_FROM_MS) {
      result.set(resultKey, null);
      continue;
    }
    const settled = nowMs - atMs >= SETTLED_MS;
    const lookupMs = settled ? atMs : Math.floor(atMs / 60_000) * 60_000;
    const cacheKey = `${identity}|${lookupMs}`;
    const entry = pastCache.get(cacheKey);
    if (entry && (settled || nowMs - entry.at < CACHE_TTL_MS)) {
      result.set(resultKey, entry.outputs);
      continue;
    }
    if (!missing.has(cacheKey)) missing.set(cacheKey, { identity, lookupMs, resultKeys: [] });
    missing.get(cacheKey).resultKeys.push(resultKey);
  }

  const wanted = [...missing.entries()];
  for (let index = 0; index < wanted.length; index += PAIRS_PER_QUERY) {
    const chunk = wanted.slice(index, index + PAIRS_PER_QUERY);
    const rows = await query(
      chunk.map(([, item]) => item.identity),
      chunk.map(([, item]) => new Date(item.lookupMs).toISOString()),
    );
    const found = new Map(
      (rows || []).map((row) => [
        `${String(row.identity_key).toUpperCase()}|${new Date(row.at).getTime()}`,
        formatNodeOutputs(row),
      ]),
    );
    for (const [cacheKey, item] of chunk) {
      const outputs = found.get(cacheKey) ?? null;
      pastCache.delete(cacheKey);
      pastCache.set(cacheKey, { at: nowMs, outputs });
      for (const resultKey of item.resultKeys) result.set(resultKey, outputs);
    }
  }
  while (pastCache.size > PAST_CACHE_MAX) pastCache.delete(pastCache.keys().next().value);
  return result;
}
