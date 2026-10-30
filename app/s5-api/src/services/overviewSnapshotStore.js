import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';

/*
 * The live map's overview snapshots kept across an API restart (user, 29 Oct:
 * "when select a parliament can directly see every data"). Every restart
 * emptied the cache, so for the first minute each area's first request waited
 * on a 6-10 s cold rebuild while the warm-up worked through the city and the
 * eleven areas one by one -- the "Loading live status" seen after each deploy.
 *
 * One row per city or area snapshot, saved as gzipped lines: the response and
 * density first, then the points 1,000 to a line. Both ways a line at a time,
 * yielding between lines, because a snapshot is 14 MB of JSON an area and
 * ~120 MB for the city: one JSON.stringify or JSON.parse of that holds every
 * request for a second or more. ~0.5 MB an area, ~4 MB the city compressed.
 */
const TABLE = 'overview_snapshot_store';
const POINTS_PER_LINE = 1000;
const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);
const yieldToRequests = () => new Promise((resolve) => setImmediate(resolve));

async function ensureTable() {
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      cache_key text PRIMARY KEY,
      built_at timestamptz NOT NULL,
      saved_at timestamptz NOT NULL DEFAULT now(),
      point_count integer NOT NULL,
      body bytea NOT NULL
    )
  `);
}

export async function encodeOverviewSnapshot(snapshot = {}) {
  const points = Array.isArray(snapshot.points) ? snapshot.points : [];
  const members = [
    await gzipAsync(
      `${JSON.stringify({ response: snapshot.response ?? null, density: snapshot.density ?? null })}\n`,
    ),
  ];
  for (let index = 0; index < points.length; index += POINTS_PER_LINE) {
    await yieldToRequests();
    members.push(
      await gzipAsync(`${JSON.stringify(points.slice(index, index + POINTS_PER_LINE))}\n`),
    );
  }
  // Concatenated gzip members read back as one stream.
  return Buffer.concat(members);
}

export async function decodeOverviewSnapshot(body) {
  const text = await gunzipAsync(body);
  let start = 0;
  let head = null;
  const points = [];
  while (start < text.length) {
    let end = text.indexOf(10, start);
    if (end < 0) end = text.length;
    const line = text.toString('utf8', start, end);
    start = end + 1;
    if (!line) continue;
    if (head === null) head = JSON.parse(line);
    else {
      for (const point of JSON.parse(line)) points.push(point);
      await yieldToRequests();
    }
  }
  return { response: head?.response ?? null, density: head?.density ?? null, points };
}

export async function saveOverviewSnapshot(cacheKey, builtAtMs, snapshot) {
  const body = await encodeOverviewSnapshot(snapshot);
  await sequelize.query(
    `
    INSERT INTO ${TABLE} (cache_key, built_at, saved_at, point_count, body)
    VALUES (:cacheKey, :builtAt, now(), :pointCount, :body)
    ON CONFLICT (cache_key) DO UPDATE SET
      built_at = excluded.built_at, saved_at = excluded.saved_at,
      point_count = excluded.point_count, body = excluded.body
  `,
    {
      replacements: {
        cacheKey,
        builtAt: new Date(builtAtMs),
        pointCount: snapshot.points?.length || 0,
        body,
      },
    },
  );
  return body.length;
}

// The snapshots saved within maxAgeMs, newest first, each decoded in turn.
export async function loadOverviewSnapshots({ maxAgeMs }) {
  await ensureTable();
  const rows = await sequelize.query(
    `
    SELECT cache_key, built_at, body FROM ${TABLE}
    WHERE saved_at > now() - make_interval(secs => :seconds)
    ORDER BY saved_at DESC
  `,
    { replacements: { seconds: Math.round(maxAgeMs / 1000) }, type: QueryTypes.SELECT },
  );
  const snapshots = [];
  for (const row of rows) {
    try {
      snapshots.push({
        cacheKey: row.cache_key,
        builtAt: new Date(row.built_at).getTime(),
        snapshot: await decodeOverviewSnapshot(row.body),
      });
    } catch (error) {
      console.warn(`[overview-store] ${row.cache_key} unreadable:`, error.message);
    }
  }
  return snapshots;
}

export { ensureTable as ensureOverviewSnapshotTable };
