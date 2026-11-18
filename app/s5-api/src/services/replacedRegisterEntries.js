/*
 * Register entries replaced on their pole (user, 10 Nov 2026: "this make user
 * don't know which to believe").
 *
 * The lantern register is two lists, SELMOS nodes and our `devices` rows, and
 * a pole whose node was swapped can carry both: JRB7 - 1 (OpenThread node
 * 404CCAFFFE56BF10, silent since 4 Aug) sits on the same spot as 8EA6, the
 * zigbee node that reports from that pole today. Both were drawn, one on top
 * of the other. With no filter a click opened the silent entry (UNKNOWN, no
 * heartbeat); with the group power loss filter it opened 8EA6 (OFF, R12), so
 * the same pole told two stories. About 74 poles in the city were doubled.
 *
 * Rule: an entry with no reading for SILENT_DAYS that shares its pole (within
 * SAME_POLE_DEG, ~3 m) with an entry that reported within LIVE_DAYS has been
 * replaced; it is neither drawn nor counted, on the Live map or in Historical.
 * Two entries that both report (a double-arm pole) both stay, and so do two
 * silent ones: there is no evidence which one is real.
 *
 * Cost: the register is already in memory; poles with two entries are found
 * with a grid in JS, and only those few hundred entries are looked up, by
 * primary key / index. The answer is kept for 30 minutes. A failure hides
 * nothing.
 */
import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import { loadAreaLanterns } from './historicalAreaStateService.js';

export const SAME_POLE_DEG = 0.00003;
export const SILENT_DAYS = 30;
export const LIVE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const TTL_MS = 30 * 60 * 1000;

const upper = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase();

export const registerKeyOf = (row = {}) =>
  upper(row.identity_key || row.lantern_id || row.node_id || row.eui64);

// Entries (`{ key, lat, lng }`) that share a pole with at least one other
// entry, as groups of keys. A grid of SAME_POLE_DEG cells, each entry compared
// with its own and the eight touching cells.
export function sharedPoleGroups(entries = []) {
  const cells = new Map();
  const cellOf = (value) => Math.floor(value / SAME_POLE_DEG);
  const valid = entries.filter(
    (entry) =>
      entry.key &&
      Number.isFinite(entry.lat) &&
      Number.isFinite(entry.lng) &&
      !(entry.lat === 0 && entry.lng === 0),
  );
  for (const entry of valid) {
    const id = `${cellOf(entry.lat)}:${cellOf(entry.lng)}`;
    if (!cells.has(id)) cells.set(id, []);
    cells.get(id).push(entry);
  }
  const groups = new Map(); // key -> Set of keys on its pole (itself included)
  for (const entry of valid) {
    const cy = cellOf(entry.lat);
    const cx = cellOf(entry.lng);
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        for (const other of cells.get(`${cy + dy}:${cx + dx}`) || []) {
          if (other.key === entry.key) continue;
          if (Math.abs(other.lat - entry.lat) >= SAME_POLE_DEG) continue;
          if (Math.abs(other.lng - entry.lng) >= SAME_POLE_DEG) continue;
          if (!groups.has(entry.key)) groups.set(entry.key, new Set([entry.key]));
          groups.get(entry.key).add(other.key);
        }
      }
    }
  }
  return groups;
}

// The keys to hide, given each key's newest reading (ms, or absent).
export function pickReplaced(groups, lastHeardMs = new Map(), nowMs = Date.now()) {
  const silentBefore = nowMs - SILENT_DAYS * DAY_MS;
  const liveSince = nowMs - LIVE_DAYS * DAY_MS;
  const replaced = new Set();
  for (const [key, pole] of groups) {
    const own = lastHeardMs.get(key);
    if (Number.isFinite(own) && own >= silentBefore) continue;
    for (const other of pole) {
      if (other === key) continue;
      const heard = lastHeardMs.get(other);
      if (Number.isFinite(heard) && heard >= liveSince) {
        replaced.add(key);
        break;
      }
    }
  }
  return replaced;
}

async function lastHeardFor(rows) {
  const aliasToKey = new Map();
  for (const row of rows) {
    const key = registerKeyOf(row);
    for (const alias of [row.identity_key, row.lantern_id, row.node_id, row.eui64]) {
      const text = String(alias ?? '').trim();
      if (!text) continue;
      aliasToKey.set(text, key);
      aliasToKey.set(text.toUpperCase(), key);
    }
  }
  const aliases = [...aliasToKey.keys()];
  if (!aliases.length) return new Map();
  const found = await sequelize.query(
    `
    SELECT identity_key AS alias, reading_at AS at FROM lantern_states
    WHERE identity_key IN (:aliases) AND reading_at IS NOT NULL
    UNION ALL
    SELECT node_id, to_timestamp(ts_ms / 1000.0) FROM latest_heartbeats
    WHERE node_id IN (:aliases)
  `,
    { replacements: { aliases }, type: QueryTypes.SELECT },
  );
  const lastHeard = new Map();
  for (const { alias, at } of found) {
    const key = aliasToKey.get(alias) || aliasToKey.get(upper(alias));
    const ms = at ? new Date(at).getTime() : NaN;
    if (!key || !Number.isFinite(ms)) continue;
    if (!(lastHeard.get(key) >= ms)) lastHeard.set(key, ms);
  }
  return lastHeard;
}

export async function computeReplacedRegister(register) {
  const rows = register || (await loadAreaLanterns({}));
  const byKey = new Map(rows.map((row) => [registerKeyOf(row), row]));
  const groups = sharedPoleGroups(
    rows.map((row) => ({
      key: registerKeyOf(row),
      lat: Number(row.lat),
      lng: Number(row.lon ?? row.lng),
    })),
  );
  if (!groups.size) return { replaced: new Set(), lastHeard: new Map() };
  const lastHeard = await lastHeardFor([...groups.keys()].map((key) => byKey.get(key)));
  return { replaced: pickReplaced(groups, lastHeard), lastHeard };
}

export async function computeReplacedRegisterKeys(register) {
  return (await computeReplacedRegister(register)).replaced;
}

let cache = null; // { at, promise -> { replaced, lastHeard } }

function replacedRegister() {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS) return cache.promise;
  const entry = {
    at: now,
    promise: computeReplacedRegister().catch((error) => {
      console.warn('[register] replaced-entry lookup failed:', error.message);
      if (cache === entry) cache = null;
      return { replaced: new Set(), lastHeard: new Map() };
    }),
  };
  cache = entry;
  return entry.promise;
}

// The replaced keys (upper case), refreshed every 30 minutes. Never throws: a
// failed lookup hides nothing.
export async function replacedRegisterKeys() {
  return (await replacedRegister()).replaced;
}

// For a past night (Statistics): only the entries already silent when the
// night began. One still reporting then was a lantern that night and counts.
export function silentWhenNightBegan(replaced, lastHeard, nightStart) {
  const startMs = new Date(nightStart).getTime();
  return [...replaced].filter((key) => !(lastHeard.get(key) >= startMs));
}

export async function replacedKeysForNight(nightStart) {
  const { replaced, lastHeard } = await replacedRegister();
  return silentWhenNightBegan(replaced, lastHeard, nightStart);
}

export async function withoutReplacedEntries(rows = []) {
  const replaced = await replacedRegisterKeys();
  if (!replaced.size) return rows;
  // The Live map keys a device by lantern_id, eui64, node_id; the register by
  // lantern_id, node_id, eui64. Either spelling of the same entry matches.
  return rows.filter(
    (row) =>
      !replaced.has(registerKeyOf(row)) &&
      !replaced.has(upper(row.lantern_id || row.node_id || row.eui64)),
  );
}
