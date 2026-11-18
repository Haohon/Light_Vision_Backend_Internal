import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import { controllerOutputsSnapshot, restoreControllerOutputs } from './lampFaultNodeOutputs.js';
import { holdsLead } from '../runtime/leadership.js';
import { onStop } from '../runtime/shutdown.js';

/*
 * In-memory caches kept across an API restart (27 Oct). The VM's one hard
 * disk does about 200 reads a second; every restart emptied the controller-
 * outputs cache, and rebuilding it cold kept the disk 90% busy for minutes
 * (Kafka lost its partition leaders, the ingestion services restarted
 * themselves). Saved as one row every 10 min and on shutdown, read back at
 * start-up before the warm-ups run. ~2 MB. Since 16 Nov also read back by a
 * copy taking over from a running one (zero-downtime deploys).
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

export async function restoreCacheSnapshotsLogged(when = 'start-up') {
  try {
    const restored = await restoreCacheSnapshots();
    console.log(`[cache-snapshot] restored at ${when}`, JSON.stringify(restored));
  } catch (error) {
    console.warn(`[cache-snapshot] restore at ${when} failed:`, error.message);
  }
}

/*
 * Restore, then save every 10 min and on a stop. Only the copy holding the
 * lead saves (runtime/leadership.js): a stand-in copy waiting to take over
 * reads these rows and must never overwrite the running copy's state with
 * its own older one. The save on a stop is a step of the ordered stop
 * (runtime/shutdown.js), before the lead is let go of, so the copy taking
 * over reads it back the moment it gets the lead.
 */
export async function startCacheSnapshots({ everyMs = SAVE_EVERY_MS, restore = true } = {}) {
  if (restore) await restoreCacheSnapshotsLogged();
  const save = () => {
    if (!holdsLead()) return;
    saveCacheSnapshots().catch((error) =>
      console.warn('[cache-snapshot] save failed:', error.message),
    );
  };
  const timer = setInterval(save, everyMs);
  timer.unref?.();
  onStop(
    20,
    'save caches',
    async (context) => {
      clearInterval(timer);
      if (!context.wasLead) return;
      await saveCacheSnapshots();
    },
    { timeoutMs: 5_000 },
  );
}
