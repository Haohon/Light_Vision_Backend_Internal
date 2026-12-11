/*
 * Historical nights kept in the database (user, 13 Nov 2026: "when i switch to
 * last week ... the data needed to be wait long time").
 *
 * Opening a past night on the Historical map built it from the raw readings
 * and the rule engine's events: 49 s for 5 Nov on this disk, every time the
 * night had left the API's memory (2 hours, and on every restart). A settled
 * night does not change, so its inputs are built once and kept here, and the
 * night is put back together from them in about a second.
 *
 * What is kept is only what belongs to the night itself: its readings by hour,
 * the hours each lantern was heard, its faults by hour, under-voltage events,
 * operating transitions, field reports, blackout groups, controller outputs and
 * late power ON verdicts. The lantern register, control profiles, install dates
 * and settings are read fresh each time, as before.
 *
 * Correctness:
 *  - Only a SETTLED night is kept (ended over 6 hours ago, every hour present,
 *    and no input fell back to an empty answer).
 *  - `logic` names the code that produced the inputs; a kept night from older
 *    code is not used.
 *  - A rewrite of a time range (the re-judge script, a reading replay) records
 *    a change marker (invalidateHistoricalStore); a kept night or hour whose
 *    window overlaps a marker newer than the build is not used, and is rebuilt.
 *    A build's time is taken when it STARTS, so a re-judge that lands while a
 *    night is being built still invalidates what that build then saves.
 *  - Anything missing, unreadable or not storable falls back to the live build:
 *    nothing is ever worse than before.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { QueryTypes } from 'sequelize';

import sequelize from '../config/db.js';

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const NIGHTS = 'historical_night_store';
const HOURS = 'historical_hour_rows_store';
const CHANGES = 'historical_store_invalidations';

// Bump when a helper deeper than the loaders listed in storeLogicOf changes
// what a night's inputs hold.
export const HISTORICAL_STORE_REVISION = 1;

/*
 * Codec: JSON with tags, so Maps, Sets, Dates, undefined, NaN and -0 come back
 * exactly as they went in (node's isDeepStrictEqual holds). Every non-primitive
 * is a tagged array, so a tag can never be mistaken for data. A value of any
 * other kind (a class instance, a Buffer, a function) is refused: such a night
 * is simply not kept.
 */
export class NotStorableError extends Error {}

export function encodeStored(value) {
  if (value === null) return null;
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return value;
    case 'number':
      if (Number.isNaN(value)) return ['n', 'NaN'];
      if (value === Infinity) return ['n', 'Infinity'];
      if (value === -Infinity) return ['n', '-Infinity'];
      if (Object.is(value, -0)) return ['n', '-0'];
      return value;
    case 'undefined':
      return ['u'];
    case 'bigint':
      return ['b', value.toString()];
    case 'object':
      break;
    default:
      throw new NotStorableError(`cannot keep a ${typeof value}`);
  }
  if (Array.isArray(value)) return ['a', value.map(encodeStored)];
  if (value instanceof Date) {
    const ms = value.getTime();
    return ['d', Number.isNaN(ms) ? 'NaN' : ms];
  }
  if (value instanceof Map)
    return ['m', [...value].map(([key, item]) => [encodeStored(key), encodeStored(item)])];
  if (value instanceof Set) return ['s', [...value].map(encodeStored)];
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null)
    throw new NotStorableError(`cannot keep a ${proto?.constructor?.name || 'object'}`);
  const object = {};
  for (const key of Object.keys(value)) object[key] = encodeStored(value[key]);
  return [proto === null ? 'O' : 'o', object];
}

export function decodeStored(value) {
  if (!Array.isArray(value)) return value;
  const [tag, payload] = value;
  switch (tag) {
    case 'a':
      return payload.map(decodeStored);
    case 'o':
    case 'O': {
      const object = tag === 'O' ? Object.create(null) : {};
      for (const key of Object.keys(payload)) object[key] = decodeStored(payload[key]);
      return object;
    }
    case 'm':
      return new Map(payload.map(([key, item]) => [decodeStored(key), decodeStored(item)]));
    case 's':
      return new Set(payload.map(decodeStored));
    case 'd':
      return new Date(payload === 'NaN' ? NaN : payload);
    case 'u':
      return undefined;
    case 'b':
      return BigInt(payload);
    case 'n':
      return { NaN, Infinity, '-Infinity': -Infinity, '-0': -0 }[payload];
    default:
      throw new Error(`unknown kept tag ${tag}`);
  }
}

export async function packStored(value) {
  return gzip(Buffer.from(JSON.stringify(encodeStored(value)), 'utf8'));
}

export async function unpackStored(buffer) {
  return decodeStored(JSON.parse((await gunzip(buffer)).toString('utf8')));
}

// The code that produced the inputs: the loaders' own source plus the revision.
export function storeLogicOf(...functions) {
  const hash = crypto.createHash('sha1');
  hash.update(`revision:${HISTORICAL_STORE_REVISION}`);
  for (const fn of functions) hash.update(String(fn));
  return hash.digest('hex');
}

let storeReady = null;
export function ensureHistoricalStore() {
  if (!storeReady) {
    storeReady = (async () => {
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS ${NIGHTS} (
          op_date date NOT NULL,
          logic text NOT NULL,
          from_ts timestamptz NOT NULL,
          to_ts timestamptz NOT NULL,
          built_at timestamptz NOT NULL,
          bytes integer NOT NULL,
          payload bytea NOT NULL,
          PRIMARY KEY (op_date, logic)
        )`);
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS ${HOURS} (
          hour_start timestamptz NOT NULL,
          snapshot_at timestamptz NOT NULL,
          logic text NOT NULL,
          built_at timestamptz NOT NULL,
          bytes integer NOT NULL,
          payload bytea NOT NULL,
          PRIMARY KEY (hour_start, snapshot_at, logic)
        )`);
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS ${CHANGES} (
          id bigserial PRIMARY KEY,
          from_ts timestamptz NOT NULL,
          to_ts timestamptz NOT NULL,
          reason text,
          at timestamptz NOT NULL DEFAULT now()
        )`);
      return true;
    })().catch((error) => {
      console.warn('[historical-store] unavailable:', error.message);
      storeReady = null;
      return false;
    });
  }
  return storeReady;
}

// "No change marker overlapping [from, to) newer than the build".
const STILL_VALID = (alias) => `NOT EXISTS (
  SELECT 1 FROM ${CHANGES} c
  WHERE c.from_ts < ${alias}.to_ts AND c.to_ts > ${alias}.from_ts AND c.at >= ${alias}.built_at
)`;

export async function readStoredNight({ opDate, logic }) {
  if (!(await ensureHistoricalStore())) return null;
  const [row] = await sequelize.query(
    `SELECT n.payload FROM ${NIGHTS} n
     WHERE n.op_date = :opDate AND n.logic = :logic AND ${STILL_VALID('n')}`,
    { replacements: { opDate, logic }, type: QueryTypes.SELECT },
  );
  if (!row?.payload) return null;
  return unpackStored(row.payload);
}

export async function saveStoredNight({ opDate, logic, fromMs, toMs, builtAt, inputs }) {
  if (!(await ensureHistoricalStore())) return false;
  let payload;
  try {
    payload = await packStored(inputs);
  } catch (error) {
    if (error instanceof NotStorableError) {
      console.warn(`[historical-store] night ${opDate} not kept:`, error.message);
      return false;
    }
    throw error;
  }
  await sequelize.query(
    `INSERT INTO ${NIGHTS} (op_date, logic, from_ts, to_ts, built_at, bytes, payload)
     VALUES (:opDate, :logic, :fromTs, :toTs, :builtAt, :bytes, :payload)
     ON CONFLICT (op_date, logic) DO UPDATE
       SET from_ts = excluded.from_ts, to_ts = excluded.to_ts, built_at = excluded.built_at,
           bytes = excluded.bytes, payload = excluded.payload`,
    {
      replacements: {
        opDate,
        logic,
        fromTs: new Date(fromMs),
        toTs: new Date(toMs),
        builtAt,
        bytes: payload.length,
        payload,
      },
    },
  );
  // A night kept by older code is never read again.
  await sequelize.query(`DELETE FROM ${NIGHTS} WHERE op_date = :opDate AND logic <> :logic`, {
    replacements: { opDate, logic },
  });
  return true;
}

export async function readStoredHourRows({ hourStart, snapshotAt, logic }) {
  if (!(await ensureHistoricalStore())) return null;
  const [row] = await sequelize.query(
    `SELECT h.payload FROM (
       SELECT payload, built_at, hour_start AS from_ts, snapshot_at AS to_ts
       FROM ${HOURS} WHERE hour_start = :hourStart AND snapshot_at = :snapshotAt AND logic = :logic
     ) h
     WHERE ${STILL_VALID('h')}`,
    { replacements: { hourStart, snapshotAt, logic }, type: QueryTypes.SELECT },
  );
  if (!row?.payload) return null;
  return unpackStored(row.payload);
}

export async function saveStoredHourRows({ hourStart, snapshotAt, logic, builtAt, rows }) {
  if (!(await ensureHistoricalStore())) return false;
  let payload;
  try {
    payload = await packStored(rows);
  } catch (error) {
    if (error instanceof NotStorableError) return false;
    throw error;
  }
  await sequelize.query(
    `INSERT INTO ${HOURS} (hour_start, snapshot_at, logic, built_at, bytes, payload)
     VALUES (:hourStart, :snapshotAt, :logic, :builtAt, :bytes, :payload)
     ON CONFLICT (hour_start, snapshot_at, logic) DO UPDATE
       SET built_at = excluded.built_at, bytes = excluded.bytes, payload = excluded.payload`,
    {
      replacements: { hourStart, snapshotAt, logic, builtAt, bytes: payload.length, payload },
    },
  );
  await sequelize.query(
    `DELETE FROM ${HOURS} WHERE hour_start = :hourStart AND snapshot_at = :snapshotAt AND logic <> :logic`,
    { replacements: { hourStart, snapshotAt, logic } },
  );
  return true;
}

// Op dates (YYYY-MM-DD) whose kept night is current, for the background fill.
export async function storedNightDates({ logic }) {
  if (!(await ensureHistoricalStore())) return new Set();
  const rows = await sequelize.query(
    `SELECT n.op_date::text AS op_date FROM ${NIGHTS} n
     WHERE n.logic = :logic AND ${STILL_VALID('n')}`,
    { replacements: { logic }, type: QueryTypes.SELECT },
  );
  return new Set(rows.map((row) => row.op_date));
}

// Hour starts (ms) of [fromMs, toMs) whose kept rows are current.
export async function storedHourStarts({ fromMs, toMs, logic }) {
  if (!(await ensureHistoricalStore())) return new Set();
  const rows = await sequelize.query(
    `SELECT h.hour_start FROM (
       SELECT hour_start, built_at, hour_start AS from_ts, snapshot_at AS to_ts
       FROM ${HOURS} WHERE logic = :logic AND hour_start >= :fromTs AND hour_start < :toTs
     ) h WHERE ${STILL_VALID('h')}`,
    {
      replacements: { logic, fromTs: new Date(fromMs), toTs: new Date(toMs) },
      type: QueryTypes.SELECT,
    },
  );
  return new Set(rows.map((row) => new Date(row.hour_start).getTime()));
}

/*
 * Marks [from, to) as rewritten: every kept night or hour overlapping it is
 * rebuilt on its next use. Called by anything that rewrites a past window's
 * events or readings (rejudgeHistoricalRuleEvents.js).
 */
export async function invalidateHistoricalStore(from, to, reason = null) {
  if (!(await ensureHistoricalStore())) return false;
  await sequelize.query(
    `INSERT INTO ${CHANGES} (from_ts, to_ts, reason) VALUES (:fromTs, :toTs, :reason)`,
    { replacements: { fromTs: new Date(from), toTs: new Date(to), reason } },
  );
  return true;
}

/*
 * The rewrites recorded since a moment: what a Historical night's rebuild must
 * not carry a judged window across (historicalResultCarry.js). Null when the
 * store is unavailable, so the rebuild carries nothing.
 */
export async function historicalStoreRewritesSince(sinceMs) {
  if (!(await ensureHistoricalStore())) return null;
  const rows = await sequelize.query(
    `SELECT from_ts, to_ts, at FROM ${CHANGES} WHERE at >= :since`,
    { replacements: { since: new Date(sinceMs) }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({
    fromMs: new Date(row.from_ts).getTime(),
    toMs: new Date(row.to_ts).getTime(),
    atMs: new Date(row.at).getTime(),
  }));
}

/*
 * Whether the background fill may do heavy work now: the same quiet windows
 * the operators' heavy-job rule allows (10:30-13:20 and 14:30-17:00 MYT), no
 * backup (pg_dump) running, load under the core count and the disk under 50%.
 */
const MYT_OFFSET_MS = 8 * 60 * 60_000;
const FILL_WINDOWS = [
  [10 * 60 + 30, 13 * 60 + 20],
  [14 * 60 + 30, 17 * 60],
];

export const isFillHour = (nowMs = Date.now()) => {
  const local = new Date(nowMs + MYT_OFFSET_MS);
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
  return FILL_WINDOWS.some(([from, to]) => minute >= from && minute < to);
};

const diskTicks = () => {
  try {
    const text = fs.readFileSync('/proc/diskstats', 'utf8');
    let busiest = 0;
    for (const line of text.split('\n')) {
      const parts = line.trim().split(/\s+/);
      if (!/^(sd[a-z]|nvme\d+n\d+|vd[a-z])$/.test(parts[2] || '')) continue;
      busiest = Math.max(busiest, Number(parts[12]) || 0); // ms spent doing I/O
    }
    return busiest;
  } catch {
    return null;
  }
};

export async function diskBusyPercent(sampleMs = 2000) {
  const first = diskTicks();
  if (first === null) return null;
  await new Promise((resolve) => setTimeout(resolve, sampleMs));
  const second = diskTicks();
  if (second === null) return null;
  return Math.min(100, Math.round(((second - first) / sampleMs) * 100));
}

export async function isQuietForFill(nowMs = Date.now()) {
  if (!isFillHour(nowMs)) return { quiet: false, why: 'outside the quiet windows' };
  const [load] = os.loadavg();
  if (load > os.cpus().length) return { quiet: false, why: `load ${load.toFixed(1)}` };
  const [backup] = await sequelize.query(
    `SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name = 'pg_dump'`,
    { type: QueryTypes.SELECT },
  );
  if (backup?.n > 0) return { quiet: false, why: 'backup running' };
  const disk = await diskBusyPercent();
  if (disk !== null && disk > 50) return { quiet: false, why: `disk ${disk}%` };
  return { quiet: true };
}
