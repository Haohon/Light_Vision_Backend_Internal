/*
 * Search for Historical's "Select Area" box (user, 10 Nov 2026): areas are
 * matched in the browser; groups and lanterns here, over the lantern register
 * Historical classifies (loadAreaLanterns -- every SELMOS node and device with
 * a position, ~45k rows).
 *
 * The register is read once and kept for 30 minutes; a search is a filter in
 * memory, never a query on the readings tables, so typing costs nothing on
 * the disk. Which lantern is where does not change from hour to hour; its
 * state in the reviewed hour is read when it is opened.
 */
import { loadAreaLanterns } from '../../services/historicalAreaStateService.js';
import { withoutReplacedEntries } from '../../services/replacedRegisterEntries.js';

const REGISTER_TTL_MS = 30 * 60 * 1000;
const MAX_GROUPS = 8;
const MAX_LANTERNS = 10;

let register = null; // { at, promise }

async function lanternRegister() {
  const now = Date.now();
  if (register && now - register.at < REGISTER_TTL_MS) return register.promise;
  const entry = {
    at: now,
    promise: loadAreaLanterns({})
      .then(withoutReplacedEntries)
      .then((rows) =>
        rows.map((row) => ({
          identity_key: row.identity_key,
          lantern_id: row.lantern_id || row.identity_key,
          node_id: row.node_id || null,
          group_id: row.group_id || '',
          parlimen: row.parlimen || '',
          lat: Number(row.lat),
          lng: Number(row.lon),
          search: [row.lantern_id, row.node_id, row.identity_key, row.eui64]
            .filter(Boolean)
            .join(' ')
            .toLowerCase(),
          group: String(row.group_id || '').toLowerCase(),
        })),
      ),
  };
  register = entry;
  entry.promise.catch(() => {
    if (register === entry) register = null;
  });
  return entry.promise;
}

export function searchLanternRegister(rows = [], rawQuery = '') {
  const query = String(rawQuery || '')
    .trim()
    .toLowerCase();
  if (query.length < 2) return { groups: [], lanterns: [] };
  const groups = new Map();
  const lanterns = [];
  for (const row of rows) {
    const groupHit = row.group && row.group.includes(query);
    const lanternHit = row.search.includes(query);
    if (groupHit && row.group_id) {
      const key = `${row.parlimen}|${row.group_id}`;
      const group = groups.get(key) || {
        group_id: row.group_id,
        parlimen: row.parlimen,
        lanterns: 0,
        bounds: [Infinity, Infinity, -Infinity, -Infinity],
        exact: row.group === query,
      };
      group.lanterns += 1;
      group.bounds = [
        Math.min(group.bounds[0], row.lng),
        Math.min(group.bounds[1], row.lat),
        Math.max(group.bounds[2], row.lng),
        Math.max(group.bounds[3], row.lat),
      ];
      groups.set(key, group);
    }
    if (lanternHit) lanterns.push(row);
  }
  const startsWith = (value) =>
    String(value || '')
      .toLowerCase()
      .startsWith(query)
      ? 0
      : 1;
  return {
    groups: [...groups.values()]
      .sort(
        (a, b) =>
          Number(b.exact) - Number(a.exact) ||
          startsWith(a.group_id) - startsWith(b.group_id) ||
          a.group_id.localeCompare(b.group_id),
      )
      .slice(0, MAX_GROUPS)
      .map(({ exact, ...group }) => group),
    lanterns: lanterns
      .sort(
        (a, b) =>
          startsWith(a.lantern_id) - startsWith(b.lantern_id) ||
          String(a.lantern_id).localeCompare(String(b.lantern_id)),
      )
      .slice(0, MAX_LANTERNS)
      .map(({ search, group, ...lantern }) => lantern),
  };
}

export async function historicalLanternSearch(req, res, next) {
  try {
    const rows = await lanternRegister();
    res.set('Cache-Control', 'private, max-age=60');
    return res.json(searchLanternRegister(rows, req.query?.q));
  } catch (error) {
    return next(error);
  }
}
