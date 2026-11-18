import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';

/*
 * Statistics' 7- and 30-day charts, one finished row per night and area
 * (28 Oct).
 *
 * /night-operation-trend rebuilt every night it covered on every request:
 * several aggregates over that night's ~38,000 stored lanterns (a 7 GB table)
 * plus the controller lookup over raw readings. Without the 13:30 backup that
 * was ~9 s for 7 days; beside it, 30 days took 271 s, and the browser gave up
 * at 60 s and drew empty charts. A finished night does not change, so each
 * night's row is built once and kept here.
 *
 * A stored night does change when the 07:05 / 09:20 passes or a repair
 * rewrite it. Checking for that by reading the night back costs 13 s cold, so
 * the table tells us instead: a trigger on night_operation_lantern_daily adds
 * one row to night_trend_changes per writing transaction and night. A kept row
 * remembers how many changes its night had when it was built, and is used only
 * while that count still stands. (One marker row per transaction, never an
 * update of a shared row: two transactions writing the same night must not
 * wait on each other here.)
 *
 * A kept row is also tied to `logic`, a fingerprint of the code that built it
 * (analyticsController), so a change to how a night is summed rebuilds them.
 */
const ROWS = 'night_trend_row_cache';
const CHANGES = 'night_trend_changes';
// Each night's live-map section counts per area (10 Nov), kept by the night
// summary that computes them and read back by the 7/30-day trend.
const SECTIONS = 'night_section_counts';
// Each night's late power ON lanterns (11 Nov): the Incidents tab's late
// power ON card, read per lantern without re-judging the evening.
const LATE = 'night_late_power_on';
const RETRY_SETUP_MS = 5 * 60_000;

let setup = null;
let setupFailedAt = 0;

async function createCache() {
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS ${CHANGES} (
      operation_date date NOT NULL,
      xid bigint NOT NULL,
      changed_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (operation_date, xid)
    )
  `);
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS ${ROWS} (
      scope text NOT NULL,
      logic text NOT NULL,
      operation_date date NOT NULL,
      changes integer NOT NULL,
      built_at timestamptz NOT NULL DEFAULT now(),
      row jsonb,
      PRIMARY KEY (scope, logic, operation_date)
    )
  `);
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS ${SECTIONS} (
      scope text NOT NULL,
      logic text NOT NULL,
      operation_date date NOT NULL,
      changes integer NOT NULL,
      built_at timestamptz NOT NULL DEFAULT now(),
      dimensions jsonb NOT NULL,
      PRIMARY KEY (scope, logic, operation_date)
    )
  `);
  await sequelize.query(`
    CREATE TABLE IF NOT EXISTS ${LATE} (
      operation_date date NOT NULL,
      identity_key text NOT NULL,
      late_minutes integer NOT NULL,
      PRIMARY KEY (operation_date, identity_key)
    )
  `);
  await sequelize.query(
    `CREATE INDEX IF NOT EXISTS ${LATE}_identity ON ${LATE} (identity_key, operation_date)`,
  );
  await sequelize.query(`
    CREATE OR REPLACE FUNCTION night_trend_mark_changed() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP <> 'INSERT' THEN
        INSERT INTO ${CHANGES} (operation_date, xid) VALUES (OLD.operation_date, txid_current()) ON CONFLICT DO NOTHING;
      END IF;
      IF TG_OP <> 'DELETE' THEN
        INSERT INTO ${CHANGES} (operation_date, xid) VALUES (NEW.operation_date, txid_current()) ON CONFLICT DO NOTHING;
      END IF;
      RETURN NULL;
    END $$
  `);
  await sequelize.query(`
    CREATE OR REPLACE FUNCTION night_trend_forget_all() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      DELETE FROM ${ROWS};
      DELETE FROM ${SECTIONS};
      RETURN NULL;
    END $$
  `);
  const [{ present }] = await sequelize.query(
    `
    SELECT count(*)::int AS present FROM pg_trigger
    WHERE tgrelid = 'night_operation_lantern_daily'::regclass
      AND tgname IN ('night_trend_mark_changed', 'night_trend_forget_all')
  `,
    { type: QueryTypes.SELECT },
  );
  if (present === 2) return;
  // Never hold up the night job (or start-up) for this: without the lock in
  // 3 s, try again later and serve uncached meanwhile.
  await sequelize.transaction(async (transaction) => {
    await sequelize.query("SET LOCAL lock_timeout = '3s'", { transaction });
    await sequelize.query(
      'DROP TRIGGER IF EXISTS night_trend_mark_changed ON night_operation_lantern_daily',
      { transaction },
    );
    await sequelize.query(
      'DROP TRIGGER IF EXISTS night_trend_forget_all ON night_operation_lantern_daily',
      { transaction },
    );
    await sequelize.query(
      `
      CREATE TRIGGER night_trend_mark_changed
      AFTER INSERT OR UPDATE OR DELETE ON night_operation_lantern_daily
      FOR EACH ROW EXECUTE FUNCTION night_trend_mark_changed()
    `,
      { transaction },
    );
    await sequelize.query(
      `
      CREATE TRIGGER night_trend_forget_all
      AFTER TRUNCATE ON night_operation_lantern_daily
      FOR EACH STATEMENT EXECUTE FUNCTION night_trend_forget_all()
    `,
      { transaction },
    );
    // Rows kept before the trigger stood cannot be vouched for.
    await sequelize.query(`DELETE FROM ${ROWS}`, { transaction });
  });
}

// True once the tables and the trigger stand. A failure is retried after
// RETRY_SETUP_MS; until then the trend is built as before, uncached.
export async function nightTrendCacheReady() {
  if (!setup && Date.now() - setupFailedAt >= RETRY_SETUP_MS) {
    setup = createCache().then(
      () => true,
      (error) => {
        console.warn('[night-trend-cache] not available:', error.message);
        setupFailedAt = Date.now();
        setup = null;
        return false;
      },
    );
  }
  return setup ? setup : false;
}

// date -> kept row (null: no stored night that date), for the nights whose
// row is still good.
export async function readNightTrendRows({ scope, logic, dates }) {
  if (!dates.length || !(await nightTrendCacheReady())) return new Map();
  const rows = await sequelize.query(
    `
    SELECT c.operation_date::text AS operation_date, c.row
    FROM ${ROWS} c
    WHERE c.scope = :scope
      AND c.logic = :logic
      AND c.operation_date IN (:dates)
      AND c.changes = (SELECT count(*) FROM ${CHANGES} x WHERE x.operation_date = c.operation_date)
  `,
    { replacements: { scope, logic, dates }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.operation_date, row.row]));
}

// date -> changes so far. Read BEFORE the night is summed: a rewrite that
// lands in between then leaves the new row already out of date (rebuilt next
// time), never a stale row passing as current.
export async function nightChangeCounts(dates) {
  if (!dates.length || !(await nightTrendCacheReady())) return null;
  const rows = await sequelize.query(
    `
    SELECT d::date::text AS operation_date,
      (SELECT count(*) FROM ${CHANGES} x WHERE x.operation_date = d::date)::int AS changes
    FROM unnest(CAST(:dates AS date[])) AS d
  `,
    { replacements: { dates: `{${dates.join(',')}}` }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.operation_date, row.changes]));
}

export async function storeNightTrendRow({ scope, logic, date, changes, row }) {
  await sequelize.query(
    `
    INSERT INTO ${ROWS} (scope, logic, operation_date, changes, built_at, row)
    VALUES (:scope, :logic, :date, :changes, now(), CAST(:row AS jsonb))
    ON CONFLICT (scope, logic, operation_date) DO UPDATE
      SET changes = excluded.changes, built_at = excluded.built_at, row = excluded.row
  `,
    { replacements: { scope, logic, date, changes, row: row ? JSON.stringify(row) : null } },
  );
}

// Rows built by code that is no longer running, kept for a day in case of a
// roll-back.
export async function forgetOtherLogic(logic) {
  if (!(await nightTrendCacheReady())) return;
  await sequelize.query(
    `DELETE FROM ${ROWS} WHERE logic <> :logic AND built_at < now() - interval '1 day'`,
    { replacements: { logic } },
  );
}

/*
 * A night's live-map section counts (nightStateDimensions) for one area, kept
 * when the night summary has computed them -- the morning warm-up does every
 * area -- so the 7/30-day trend only reads them. Computing them for a past
 * night re-judges that evening's late power ON, minutes of disk reads each:
 * done per night inside the trend on 10 Nov it saturated the disk.
 */
export async function keepNightSections({ scope, logic, date, changes, dimensions }) {
  if (!dimensions || !(await nightTrendCacheReady())) return;
  await sequelize.query(
    `
    INSERT INTO ${SECTIONS} (scope, logic, operation_date, changes, built_at, dimensions)
    VALUES (:scope, :logic, :date, :changes, now(), CAST(:dimensions AS jsonb))
    ON CONFLICT (scope, logic, operation_date) DO UPDATE
      SET changes = excluded.changes, built_at = excluded.built_at, dimensions = excluded.dimensions
  `,
    { replacements: { scope, logic, date, changes, dimensions: JSON.stringify(dimensions) } },
  );
}

// date -> section counts, for the nights whose kept counts are still good.
export async function readNightSections({ scope, logic, dates }) {
  if (!dates.length || !(await nightTrendCacheReady())) return new Map();
  const rows = await sequelize.query(
    `
    SELECT c.operation_date::text AS operation_date, c.dimensions
    FROM ${SECTIONS} c
    WHERE c.scope = :scope
      AND c.logic = :logic
      AND c.operation_date IN (:dates)
      AND c.changes = (SELECT count(*) FROM ${CHANGES} x WHERE x.operation_date = c.operation_date)
  `,
    { replacements: { scope, logic, dates }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((row) => [row.operation_date, row.dimensions]));
}

/*
 * A night's late power ON lanterns (identity -> minutes after the timetable
 * switch-on), kept when the night summary has judged that evening
 * (nightClassificationContext.lateMinutes). The verdicts are city-wide, so
 * whichever scope computes them first writes the whole list; later writes
 * replace it.
 */
export async function keepNightLatePowerOn({ date, lateMinutes }) {
  if (!date || !(lateMinutes instanceof Map) || !(await nightTrendCacheReady())) return;
  const keys = [...lateMinutes.keys()];
  await sequelize.transaction(async (transaction) => {
    await sequelize.query(`DELETE FROM ${LATE} WHERE operation_date = :date`, {
      replacements: { date },
      transaction,
    });
    if (!keys.length) return;
    await sequelize.query(
      `
      INSERT INTO ${LATE} (operation_date, identity_key, late_minutes)
      SELECT :date, k, m FROM unnest(CAST(:keys AS text[]), CAST(:minutes AS int[])) AS t(k, m)
      ON CONFLICT (operation_date, identity_key) DO UPDATE SET late_minutes = excluded.late_minutes
    `,
      {
        replacements: {
          date,
          keys: `{${keys.map((key) => `"${String(key).replace(/["\\]/g, '')}"`).join(',')}}`,
          minutes: `{${keys.map((key) => Math.round(Number(lateMinutes.get(key)) || 0)).join(',')}}`,
        },
        transaction,
      },
    );
  });
}

// One lantern's late power ON nights in [fromDate, toDate]: [{ date, minutes }].
export async function readLatePowerOnNights({ identities, fromDate, toDate }) {
  if (!identities?.length || !(await nightTrendCacheReady())) return [];
  return sequelize.query(
    `
    SELECT operation_date::text AS date, max(late_minutes)::int AS minutes
    FROM ${LATE}
    WHERE identity_key IN (:identities) AND operation_date BETWEEN :fromDate AND :toDate
    GROUP BY operation_date
    ORDER BY operation_date
  `,
    { replacements: { identities, fromDate, toDate }, type: QueryTypes.SELECT },
  );
}
