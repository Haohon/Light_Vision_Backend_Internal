import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import { controllerOutputsSnapshot, restoreControllerOutputs } from './lampFaultNodeOutputs.js';

/*
 * In-memory caches kept across an API restart (27 Oct). The VM's one hard
 * disk does about 200 reads a second; every restart emptied the controller-
 * outputs cache, and rebuilding it cold kept the disk 90% busy for minutes
 * (Kafka lost its partition leaders, the ingestion services restarted
 * themselves). Saved as one row every 10 min and on shutdown, read back at
 * start-up before the warm-ups run. ~2 MB.
 */
const TABLE = 'api_cache_snapshots';
const SAVE_EVERY_MS = 10 * 60_000;
const SNAPSHOTS = [
  {
    name: 'controller_outputs_v1',
    take: () => controllerOutputsSnapshot(),
    put: (data) => restoreControllerOutputs(data),
  },
];

async function ensureTable() {
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      name text PRIMARY KEY,
      saved_at timestamptz NOT NULL DEFAULT now(),
      payload text NOT NULL
    )
  `);
}

export async function saveCacheSnapshots() {
  for (const snapshot of SNAPSHOTS) {
    const data = snapshot.take();
    if (!data.length) continue;
    await sequelize.query(
      `
      INSERT INTO ${TABLE} (name, saved_at, payload) VALUES (:name, now(), :payload)
      ON CONFLICT (name) DO UPDATE SET saved_at = excluded.saved_at, payload = excluded.payload
    `,
      { replacements: { name: snapshot.name, payload: JSON.stringify(data) } },
    );
  }
}

export async function restoreCacheSnapshots() {
  await ensureTable();
  const rows = await sequelize.query(`SELECT name, payload FROM ${TABLE}`, {
    type: QueryTypes.SELECT,
  });
  const byName = new Map(rows.map((row) => [row.name, row.payload]));
  const restored = {};
  for (const snapshot of SNAPSHOTS) {
    if (!byName.has(snapshot.name)) continue;
    try {
      restored[snapshot.name] = snapshot.put(JSON.parse(byName.get(snapshot.name)));
    } catch (error) {
      console.warn(`[cache-snapshot] ${snapshot.name} unreadable:`, error.message);
    }
  }
  return restored;
}

export async function startCacheSnapshots({ everyMs = SAVE_EVERY_MS } = {}) {
  try {
    const restored = await restoreCacheSnapshots();
    console.log('[cache-snapshot] restored', JSON.stringify(restored));
  } catch (error) {
    console.warn('[cache-snapshot] restore failed:', error.message);
  }
  const save = () =>
    saveCacheSnapshots().catch((error) =>
      console.warn('[cache-snapshot] save failed:', error.message),
    );
  const timer = setInterval(save, everyMs);
  timer.unref?.();
  // A stop (docker compose up/stop sends SIGTERM) saves first, within 5 s.
  const onStop = (signal) => {
    clearInterval(timer);
    const deadline = new Promise((resolve) => setTimeout(resolve, 5000));
    Promise.race([saveCacheSnapshots(), deadline])
      .catch((error) => console.warn('[cache-snapshot] save on stop failed:', error.message))
      .finally(() => process.exit(signal === 'SIGINT' ? 130 : 0));
  };
  process.once('SIGTERM', () => onStop('SIGTERM'));
  process.once('SIGINT', () => onStop('SIGINT'));
}
