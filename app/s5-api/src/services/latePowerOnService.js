/*
 * Late power ON (user rule 2026-10-14): the supply reached a lantern after the
 * switch-on time in its own timetable, so it could not light when the
 * timetable said. It is judged against the timetable, never against other
 * lanterns: it is a site issue of its own, not a supply loss, and one lantern
 * late on an otherwise punctual street is late too.
 *
 * The evidence is the node's first heartbeat of the evening, whatever its
 * ack code (user rule 2 Nov: E1, H1, H2, E2 or E4 alike). S3 nodes are
 * powered from the switched supply, so they are dead all day and report once
 * it comes on; a lantern first heard at 00:35 (90C0, s3-gw-266, 2 Nov) is
 * late by 5 h 35 min even when its first message is an H1 and its message
 * counter shows messages that never reached us. The first heartbeat is taken
 * as the moment the supply arrived when:
 *
 *   * it is the first message after the day's silence -- the one before it is
 *     at least MIN_SILENCE_MS older, or there is none in the 36 h before
 *     (a node that reports all day is not on the switched supply);
 *   * the node's clock agrees with when the gateway received it, within
 *     MAX_CLOCK_SKEW_MS (median 1-10 s, max 99 s on 12 Oct): a wrong clock
 *     cannot say when it was first heard.
 *
 * The timetable is the lantern's own (nodeSwitchWindowService: the profile
 * last sent to its node, else its lantern's or street's, else config; its
 * first lit stage). It is late when it powered up more than GRACE minutes
 * after that. 15 minutes falls in a gap the data leaves: on 11 and 12 Oct the
 * power-ups ran 18:35-19:10, then 1-2 between 19:15 and 19:24, then whole
 * streets at 19:25, 20:15 and 22:35.
 *
 * Evening E's cycle runs from E 12:00 to E+1 12:00 (Malaysia time). The live
 * map shows tonight's cycle from 19:00 (the default switch-on) and last
 * night's before that, so last night's late streets stay visible through the
 * working day, and at 19:00 the count starts again from 0 for the new night
 * (user, 12 Nov 2026: "at 7pm, we count that from start as a new day"; it
 * was 19:15, the switch-on plus the grace, before). A lantern's count of late nights over the last
 * seven says whether a street's supply timer is simply set late.
 *
 * SELMOS lanterns are not in the canonical heartbeat stream; they are not judged.
 *
 * Counted from 20:00 (user rule 18 Nov 2026, replacing the 4 Nov 9 pm clear:
 * "for late power on, only count and show on map after 8 for both live and
 * historical map view; 9PM clearance can disable"): a lantern whose FIRST
 * heartbeat of the cycle comes at or after 20:00 is late from then on and
 * stays until the next evening is shown. One first heard before 20:00 is never
 * late power ON ('not_counted'), however far past its grace -- not on the map,
 * not in the count, not in its nights-late-of-seven. Nothing is cleared any
 * more. Only that first heartbeat is ever judged (queryPowerUps): a lantern
 * heard at 19:15 is never judged again on its 21:44 message, however long it
 * was silent in between. A power-up at or after the timetable's switch-off
 * (07:00) is not late power ON: the lantern was not due to light. Verdicts
 * kept before 18 Nov say 'cleared' for 19:15-21:00 power-ups; countsAsLate
 * reads every verdict, old or new, by its power-up time alone.
 *
 * Late lanterns whose supply came together -- one late supply timer, feeder
 * or gateway -- are one group (LATE_POWER_ON_CLUSTER_RULE, user 5 Nov: "group
 * as a whole group, since they are all almost together"). Two late lanterns
 * are linked when their power-ups are within 15 minutes of each other AND
 * they stand near -- the same cell of the map's hex grid (utils/mapHexGrid.js,
 * 45 m, the cells of the 3D issue columns) or a cell at most two cells away,
 * a gap of up to two empty cells -- or they were first heard through the same
 * gateway. A group is every lantern linked to it, link by link, so a stream
 * of lanterns rejoining over two hours stays one group as long as no quarter
 * of an hour passes without one; at least 3 lanterns. A lantern the map
 * cannot place joins by its street. A lantern late on its own stays late, in
 * no group.
 *
 * Why: on the night of 4 Nov the 15-minute window counted from each group's
 * first lantern cut s3-gw-108's lanterns in Bandar Tun Razak -- first heard
 * one after another from 01:09 to 02:49, 182 of 191 on that one gateway --
 * into 20 groups standing over each other on the same streets. The rule
 * before 5 Nov: touching cells only, the window counted from the earliest
 * member (blackoutClusterService.clusterAround, which blackout groups still
 * use); until 4 Nov, 60 s and 100 m.
 */
import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import {
  CLUSTER_RULE,
  clusterName,
  majorityParlimen,
  streetCounts,
} from './blackoutClusterService.js';
import { mapHexCoordinates, mapHexDistance } from '../utils/mapHexGrid.js';
import { DEFAULT_SWITCH_ON_MINUTE, resolveSwitchWindow } from './nodeSwitchWindowService.js';

const envMinutes = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};

export const LATE_POWER_ON_GRACE_MINUTES = envMinutes('LATE_POWER_ON_GRACE_MINUTES', 15);
export const MIN_SILENCE_MS = 4 * 60 * 60 * 1000;
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
export const REPEAT_WINDOW_EVENINGS = 7;
export const LATE_POWER_ON_COUNT_FROM_MINUTE = envMinutes(
  'LATE_POWER_ON_COUNT_FROM_MINUTE',
  20 * 60,
);
const MYT_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
// Tonight's cycle is refreshed this often while it is the one shown.
const LIVE_REFRESH_MS = 5 * 60 * 1000;

export const mytDate = (ms) => new Date(ms + MYT_OFFSET_MS).toISOString().slice(0, 10);
const addDays = (date, days) => mytDate(Date.parse(`${date}T12:00:00+08:00`) + days * DAY_MS);
export const cycleWindow = (evening) => {
  const from = Date.parse(`${evening}T12:00:00+08:00`);
  return { from, to: from + DAY_MS };
};

// The evening the live map shows at `nowMs`: tonight from the default
// switch-on (19:00), last night until then. The grace still decides who is
// late; it no longer delays the new night's count (user, 12 Nov 2026).
export function displayEvening(nowMs = Date.now(), { onMinute = DEFAULT_SWITCH_ON_MINUTE } = {}) {
  const today = mytDate(nowMs);
  const shownFrom = Date.parse(`${today}T00:00:00+08:00`) + onMinute * 60 * 1000;
  return nowMs >= shownFrom ? today : addDays(today, -1);
}

// When the timetable switches the lantern on (or off) for evening E. A minute
// before noon belongs to the morning after.
export function expectedOnMs(evening, onMinute) {
  const minute = Number(onMinute);
  if (onMinute === null || onMinute === undefined || !Number.isFinite(minute)) return NaN;
  const date = minute >= 12 * 60 ? evening : addDays(evening, 1);
  return Date.parse(`${date}T00:00:00+08:00`) + minute * 60 * 1000;
}

// 20:00 of evening E: only a power-up at or after it counts as late.
export const countFromMs = (evening, fromMinute = LATE_POWER_ON_COUNT_FROM_MINUTE) =>
  expectedOnMs(evening, fromMinute);

// Whether a verdict of evening E is late power ON under the 20:00 rule. Reads
// the kept verdicts of before 18 Nov too, whose 19:15-21:00 power-ups say
// 'cleared': late past the grace AND first heard at or after 20:00.
export function countsAsLate(verdict, evening) {
  if (verdict?.status !== 'late' && verdict?.status !== 'cleared') return false;
  const powerUpMs = Date.parse(verdict.powerUpAt || '');
  const fromMs = countFromMs(evening);
  if (!Number.isFinite(powerUpMs) || !Number.isFinite(fromMs)) return verdict.status === 'late';
  return powerUpMs >= fromMs;
}

// Every verdict of evening E brought under the 20:00 rule: late or not
// counted, never cleared.
function countFromEight(verdicts, evening) {
  for (const [identity, verdict] of verdicts) {
    if (verdict?.status !== 'late' && verdict?.status !== 'cleared') continue;
    const { clearedAt: _cleared, ...rest } = verdict;
    verdicts.set(
      identity,
      countsAsLate(verdict, evening)
        ? { ...rest, status: 'late' }
        : { ...rest, status: 'not_counted', reason: 'before_count_from' },
    );
  }
  return verdicts;
}

/*
 * One lantern's verdict for one evening. `powerUp` is its first heartbeat of
 * the cycle (any ack code), `previous` the message before it.
 */
export function judgePowerUp({
  powerUp,
  previous,
  expectedOnAt,
  expectedOffAt = NaN,
  graceMinutes = LATE_POWER_ON_GRACE_MINUTES,
}) {
  const powerUpMs = Date.parse(powerUp?.source_timestamp || '');
  if (!Number.isFinite(powerUpMs)) return { status: 'invalid', reason: 'no_power_up' };
  const previousMs = Date.parse(previous?.source_timestamp || '');
  if (Number.isFinite(previousMs) && powerUpMs - previousMs < MIN_SILENCE_MS)
    return { status: 'invalid', reason: 'not_first_of_evening' };
  const receivedMs = Date.parse(powerUp.received_at || '');
  if (Number.isFinite(receivedMs) && Math.abs(receivedMs - powerUpMs) > MAX_CLOCK_SKEW_MS) {
    return { status: 'invalid', reason: 'clock_disagrees' };
  }
  if (!Number.isFinite(expectedOnAt)) return { status: 'invalid', reason: 'no_timetable' };
  if (Number.isFinite(expectedOffAt) && powerUpMs >= expectedOffAt)
    return { status: 'invalid', reason: 'after_switch_off' };
  const delayMinutes = (powerUpMs - expectedOnAt) / 60000;
  return delayMinutes > graceMinutes
    ? { status: 'late', delayMinutes, powerUpAt: new Date(powerUpMs).toISOString() }
    : { status: 'on_time', delayMinutes, powerUpAt: new Date(powerUpMs).toISOString() };
}

// Each node's first heartbeat of the cycle, any ack code, and the message
// before it. One (identity_key, source_timestamp) index probe per lantern
// (lantern_states holds every canonical identity, written on its first
// reading) reads ~4,100 rows; the DISTINCT ON over the cycle's window it
// replaced (5 Nov) read every heartbeat of the cycle (~160,000 rows, each
// with its payload) and took 33-83 s on the HDD, the heaviest regular query.
// Two readings in the same second: the one received first.
async function queryPowerUps({ from, to }) {
  return sequelize.query(
    `
    SELECT f.*, p.source_timestamp AS previous_timestamp
    FROM lantern_states l
    CROSS JOIN LATERAL (
      SELECT o.identity_key, o.node_id, o.source_timestamp, o.received_at,
        o.canonical_payload -> 'raw_input' ->> 'ack_code' AS ack_code,
        nullif(btrim(coalesce(o.canonical_payload -> 'raw_input' ->> 'gateway_id', o.canonical_payload ->> 'gateway_id')), '') AS gateway_id
      FROM canonical_node_observations o
      WHERE o.identity_key = l.identity_key
        AND o.data_source = 'CANONICAL_HEARTBEAT_V1'
        AND o.source_timestamp >= :from AND o.source_timestamp < :to
      ORDER BY o.source_timestamp, o.received_at, o.id
      LIMIT 1
    ) f
    LEFT JOIN LATERAL (
      SELECT o.source_timestamp
      FROM canonical_node_observations o
      WHERE o.identity_key = f.identity_key
        AND o.data_source = 'CANONICAL_HEARTBEAT_V1'
        AND o.source_timestamp < f.source_timestamp
        AND o.source_timestamp > f.source_timestamp - interval '36 hours'
      ORDER BY o.source_timestamp DESC
      LIMIT 1
    ) p ON true
  `,
    {
      replacements: { from: new Date(from).toISOString(), to: new Date(to).toISOString() },
      type: QueryTypes.SELECT,
    },
  );
}

const timetableOnMinute = async (row) => {
  const key = String(row.identity_key || row.node_id || '')
    .trim()
    .toUpperCase();
  const window = await resolveSwitchWindow(key, { node_id: row.node_id || key });
  return {
    onMinute: window?.onMinute ?? null,
    offMinute: window?.offMinute ?? null,
    source: window?.source || null,
  };
};

/*
 * Every judged lantern of evening E: Map<identity, verdict>, where a verdict
 * is { status, reason, delayMinutes, powerUpAt, expectedOnAt, onMinute,
 * offMinute, timetableSource, gatewayId }. A lantern late past its grace but
 * first heard before 20:00 is 'not_counted' (countFromEight).
 */
export async function detectLatePowerOn(
  evening,
  {
    query = queryPowerUps,
    onMinuteOf = timetableOnMinute,
    graceMinutes = LATE_POWER_ON_GRACE_MINUTES,
    // No longer read (nothing clears with the hour); callers still pass it.
    nowMs: _nowMs = Date.now(),
    // Timetables already looked up for this evening (the last pass's
    // verdicts): a profile is read once per evening, not on every refresh.
    known = null,
  } = {},
) {
  const rows = await query(cycleWindow(evening));
  const verdicts = new Map();
  for (const row of rows || []) {
    const identity = String(row.identity_key || '')
      .trim()
      .toUpperCase();
    if (!identity) continue;
    const previous = known?.get(identity);
    const { onMinute, offMinute, source } =
      previous && previous.onMinute !== undefined && previous.offMinute !== undefined
        ? {
            onMinute: previous.onMinute,
            offMinute: previous.offMinute,
            source: previous.timetableSource,
          }
        : await onMinuteOf(row);
    const expectedOnAt = expectedOnMs(evening, onMinute);
    const verdict = judgePowerUp({
      powerUp: row,
      previous: { source_timestamp: row.previous_timestamp },
      expectedOnAt,
      expectedOffAt: expectedOnMs(evening, offMinute ?? null),
      graceMinutes,
    });
    verdicts.set(identity, {
      ...verdict,
      identityKey: row.identity_key,
      firstAck: row.ack_code || null,
      expectedOnAt: Number.isFinite(expectedOnAt) ? new Date(expectedOnAt).toISOString() : null,
      onMinute,
      offMinute: offMinute ?? null,
      timetableSource: source,
      gatewayId: row.gateway_id || null,
    });
  }
  return countFromEight(verdicts, evening);
}

/*
 * Cache, one entry per evening. The overview never waits on it: it reads what
 * is there and asks for a refresh, so the first map request after a restart
 * carries no flags and the next one does. `revision` moves whenever an entry
 * lands, which the overview's overlay cache keys on.
 */
const evenings = new Map(); // evening -> { at, verdicts, loading }
let revision = 0;
let running = null;

export const latePowerOnRevision = () => revision;
export function resetLatePowerOnCache() {
  evenings.clear();
  reportEvenings.clear();
  running = null;
}

const needsRefresh = (evening, nowMs, shownEvening) => {
  const entry = evenings.get(evening);
  if (!entry) return true;
  if (evening !== shownEvening) return false; // a past evening does not change
  const { to } = cycleWindow(evening);
  return nowMs < to + LIVE_REFRESH_MS && nowMs - entry.at >= LIVE_REFRESH_MS;
};

export function refreshLatePowerOn({ nowMs = Date.now(), detect = detectLatePowerOn } = {}) {
  if (running) return running;
  const shown = displayEvening(nowMs);
  const wanted = [];
  for (let back = 0; back < REPEAT_WINDOW_EVENINGS; back += 1) {
    const evening = addDays(shown, -back);
    if (needsRefresh(evening, nowMs, shown)) wanted.push(evening);
  }
  if (!wanted.length) return Promise.resolve(false);
  running = (async () => {
    // The evening shown first; one past evening per pass after it, so the
    // backfill never puts a week of queries on the disk at once.
    for (const evening of wanted.slice(0, wanted[0] === shown ? 2 : 1)) {
      try {
        const verdicts = await detect(evening, {
          known: evenings.get(evening)?.verdicts || null,
          nowMs: Date.now(),
        });
        evenings.set(evening, { at: Date.now(), verdicts });
        revision += 1;
      } catch (error) {
        console.warn(`[late-power-on] ${evening} not judged:`, error.message);
      }
    }
    return true;
  })().finally(() => {
    running = null;
  });
  return running;
}

/*
 * One evening's verdicts for a report -- the Statistics night view, which can
 * open any stored night. From the live cache when the map has judged that
 * evening; otherwise judged now (0.35 s for a cold evening's power-ups on
 * 2026-10-13, plus each lantern's timetable) and kept, since a finished
 * evening never changes. One still running is not kept.
 */
const REPORT_EVENINGS_MAX = 40;
const reportEvenings = new Map(); // evening -> verdicts
const reportInFlight = new Map();

/*
 * A finished evening's verdicts kept in the database too (user, 11 Nov 2026:
 * "Go to 5 Nov" hung the system). The in-memory cache above is empty after
 * every restart, so opening an old night in Historical judged its evening
 * again: one lantern_states x readings probe per lantern, minutes of disk on
 * a cold night. Kept here, any later reader -- Historical, the night summary,
 * the 7/30-day fill -- reads ~400 rows back instead.
 *
 * Only what the readers use is kept: the late and cleared lanterns with their
 * delay. An evening that was judged is marked even when nobody was late, so it
 * is never judged twice. A failure here never fails the verdicts: the evening
 * is judged as before.
 */
const STORED_EVENINGS = 'late_power_on_evenings';
const STORED_VERDICTS = 'late_power_on_verdicts';
const KEPT_STATUSES = new Set(['late', 'cleared']);
let storeReady = null;

function ensureVerdictStore() {
  if (!storeReady) {
    storeReady = (async () => {
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS ${STORED_EVENINGS} (
          evening date PRIMARY KEY,
          judged_at timestamptz NOT NULL DEFAULT now(),
          kept integer NOT NULL
        )
      `);
      await sequelize.query(`
        CREATE TABLE IF NOT EXISTS ${STORED_VERDICTS} (
          evening date NOT NULL,
          identity_key text NOT NULL,
          status text NOT NULL,
          delay_minutes integer,
          power_up_at timestamptz,
          cleared_at timestamptz,
          PRIMARY KEY (evening, identity_key)
        )
      `);
      return true;
    })().catch((error) => {
      console.warn('[late-power-on] verdict store unavailable:', error.message);
      storeReady = null;
      return false;
    });
  }
  return storeReady;
}

export async function readStoredVerdicts(evening) {
  if (!(await ensureVerdictStore())) return null;
  const [marker] = await sequelize.query(
    `SELECT kept FROM ${STORED_EVENINGS} WHERE evening = :evening`,
    { replacements: { evening }, type: QueryTypes.SELECT },
  );
  if (!marker) return null;
  const rows = await sequelize.query(
    `SELECT identity_key, status, delay_minutes, power_up_at, cleared_at
       FROM ${STORED_VERDICTS} WHERE evening = :evening`,
    { replacements: { evening }, type: QueryTypes.SELECT },
  );
  return countFromEight(
    new Map(
      rows.map((row) => [
        row.identity_key,
        {
          status: row.status,
          delayMinutes: row.delay_minutes,
          ...(row.power_up_at ? { powerUpAt: new Date(row.power_up_at).toISOString() } : {}),
          ...(row.cleared_at ? { clearedAt: new Date(row.cleared_at).toISOString() } : {}),
        },
      ]),
    ),
    evening,
  );
}

export async function storeVerdicts(evening, verdicts) {
  if (!(verdicts instanceof Map) || !(await ensureVerdictStore())) return;
  const kept = [...verdicts].filter(([, verdict]) => KEPT_STATUSES.has(verdict?.status));
  const isoOrNull = (value) => {
    const ms = Date.parse(value ?? '');
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  };
  await sequelize.transaction(async (transaction) => {
    await sequelize.query(`DELETE FROM ${STORED_VERDICTS} WHERE evening = :evening`, {
      replacements: { evening },
      transaction,
    });
    if (kept.length) {
      await sequelize.query(
        `
        INSERT INTO ${STORED_VERDICTS} (evening, identity_key, status, delay_minutes, power_up_at, cleared_at)
        SELECT :evening, r.identity_key, r.status, r.delay_minutes, r.power_up_at, r.cleared_at
        FROM jsonb_to_recordset(CAST(:rows AS jsonb)) AS r(
          identity_key text, status text, delay_minutes int, power_up_at timestamptz, cleared_at timestamptz)
        ON CONFLICT (evening, identity_key) DO NOTHING
      `,
        {
          replacements: {
            evening,
            rows: JSON.stringify(
              kept.map(([identity, verdict]) => ({
                identity_key: String(identity),
                status: verdict.status,
                delay_minutes: Number.isFinite(Number(verdict.delayMinutes))
                  ? Math.round(Number(verdict.delayMinutes))
                  : null,
                power_up_at: isoOrNull(verdict.powerUpAt),
                cleared_at: isoOrNull(verdict.clearedAt),
              })),
            ),
          },
          transaction,
        },
      );
    }
    await sequelize.query(
      `INSERT INTO ${STORED_EVENINGS} (evening, judged_at, kept) VALUES (:evening, now(), :kept)
       ON CONFLICT (evening) DO UPDATE SET judged_at = excluded.judged_at, kept = excluded.kept`,
      { replacements: { evening, kept: kept.length }, transaction },
    );
  });
}

export async function latePowerOnVerdictsFor(
  evening,
  {
    nowMs = Date.now(),
    detect = detectLatePowerOn,
    readStored = readStoredVerdicts,
    store = storeVerdicts,
  } = {},
) {
  const live = evenings.get(evening);
  if (live?.verdicts) return live.verdicts;
  if (reportEvenings.has(evening)) return reportEvenings.get(evening);
  if (reportInFlight.has(evening)) return reportInFlight.get(evening);
  const finished = nowMs >= cycleWindow(evening).to;
  const keep = (verdicts) => {
    reportEvenings.set(evening, verdicts);
    while (reportEvenings.size > REPORT_EVENINGS_MAX)
      reportEvenings.delete(reportEvenings.keys().next().value);
    return verdicts;
  };
  const build = (async () => {
    if (finished) {
      const stored = await readStored(evening).catch((error) => {
        console.warn('[late-power-on] stored verdicts unreadable:', error.message);
        return null;
      });
      if (stored) return keep(stored);
    }
    const verdicts = await detect(evening);
    if (!finished) return verdicts;
    store(evening, verdicts).catch((error) =>
      console.warn('[late-power-on] verdicts not kept:', error.message),
    );
    return keep(verdicts);
  })().finally(() => reportInFlight.delete(evening));
  reportInFlight.set(evening, build);
  return build;
}

const KEY_FIELDS = ['identity_key', 'node_id', 'eui64', 'lantern_id'];
const PLACEHOLDER_KEYS = new Set(['DEFAULT', 'NULL', '-', '1', '2']);

// The late lanterns of an evening's verdicts, by identity: a handful, so the
// overlay below looks each of ~40k points up in a small map and touches only
// the ones that match (a property added to every city point costs real time).
const lateIndex = (verdicts) => {
  const index = new Map();
  for (const [identity, verdict] of verdicts || []) {
    if (verdict?.status === 'late') index.set(identity, verdict);
  }
  return index;
};

const lookup = (index, point) => {
  for (const field of KEY_FIELDS) {
    const value = point?.[field];
    if (value === null || value === undefined || value === '') continue;
    const key = String(value).trim().toUpperCase();
    if (PLACEHOLDER_KEYS.has(key)) continue;
    const found = index.get(key);
    if (found) return { key, found };
  }
  return null;
};

const finiteNumber = (value) =>
  value === null || value === undefined || value === '' || !Number.isFinite(Number(value))
    ? null
    : Number(value);

/*
 * The groups among an evening's late lanterns, largest first. `late` is one
 * entry per late lantern: { identityKey, powerUpMs, delayMinutes, lat, lon,
 * groupId (its street), gatewayId, parlimen }. Each group is a connected set
 * of links (see the head of this file); every lantern is in at most one.
 */
export const LATE_POWER_ON_CLUSTER_RULE = Object.freeze({
  ...CLUSTER_RULE,
  windowMs: 15 * 60 * 1000,
  // Cells apart that still stand near: 2 = up to two empty cells between.
  maxCellGap: 2,
  sameGatewayLinks: true,
});

// The streets a group's name lists before "+ N more".
const GROUP_NAME_STREETS = 3;

const upperKey = (value) =>
  value === null || value === undefined || value === '' ? null : String(value).trim().toUpperCase();

const placed = (entry) => finiteNumber(entry.lat) !== null && finiteNumber(entry.lon) !== null;

function lateLinked(a, b, rule) {
  if (a.cell && b.cell && mapHexDistance(a.cell, b.cell) <= rule.maxCellGap + 1) return true;
  if ((!a.cell || !b.cell) && a.street && a.street === b.street) return true;
  return Boolean(rule.sameGatewayLinks && a.gateway && a.gateway === b.gateway);
}

export function groupLatePowerUps(late = [], evening = null, rule = LATE_POWER_ON_CLUSTER_RULE) {
  const entries = late
    .filter((entry) => entry?.identityKey && Number.isFinite(entry.powerUpMs))
    .sort((a, b) => a.powerUpMs - b.powerUpMs || a.identityKey.localeCompare(b.identityKey))
    .map((entry) => ({
      entry,
      cell: placed(entry) ? mapHexCoordinates(Number(entry.lon), Number(entry.lat)) : null,
      street: upperKey(entry.groupId),
      gateway: upperKey(entry.gatewayId),
    }));
  // Union-find over the links; sorted by power-up, so each lantern is only
  // compared with the ones up to a window after it.
  const parent = entries.map((_, index) => index);
  const root = (index) => {
    let at = index;
    while (parent[at] !== at) {
      parent[at] = parent[parent[at]];
      at = parent[at];
    }
    return at;
  };
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      if (entries[j].entry.powerUpMs - entries[i].entry.powerUpMs > rule.windowMs) break;
      if (lateLinked(entries[i], entries[j], rule)) parent[root(j)] = root(i);
    }
  }
  const sets = new Map();
  entries.forEach(({ entry }, index) => {
    const key = root(index);
    if (!sets.has(key)) sets.set(key, []);
    sets.get(key).push(entry);
  });

  const groups = [];
  for (const members of sets.values()) {
    if (members.length < rule.minLanterns) continue;
    const streets = streetCounts(members);
    const delays = members.map((member) => member.delayMinutes).filter(Number.isFinite);
    const gateways = [...new Set(members.map((member) => member.gatewayId).filter(Boolean))].sort();
    const named = clusterName(streets.slice(0, GROUP_NAME_STREETS));
    groups.push({
      id: `late:${evening || 'evening'}:${members[0].identityKey}`,
      name:
        streets.length > GROUP_NAME_STREETS
          ? `${named} + ${streets.length - GROUP_NAME_STREETS} more`
          : named,
      streets,
      member_count: members.length,
      member_ids: members.map((member) => member.identityKey),
      power_up_at: new Date(members[0].powerUpMs).toISOString(),
      last_power_up_at: new Date(members[members.length - 1].powerUpMs).toISOString(),
      late_minutes: delays.length ? Math.round(Math.min(...delays)) : null,
      late_minutes_max: delays.length ? Math.round(Math.max(...delays)) : null,
      gateways,
      parlimen: majorityParlimen(members.map((member) => member.parlimen)),
      parliaments: [...new Set(members.map((member) => member.parlimen).filter(Boolean))],
      // [lng, lat] of each member the map can place, for the outline.
      positions: members
        .filter(placed)
        .map((member) => [
          Number(Number(member.lon).toFixed(6)),
          Number(Number(member.lat).toFixed(6)),
        ]),
    });
  }
  return groups.sort(
    (a, b) => b.member_count - a.member_count || a.power_up_at.localeCompare(b.power_up_at),
  );
}

/*
 * Stamps the shown evening's verdict on its late lanterns:
 * `late_power_on_min` (how many minutes after its timetable switch-on the
 * supply arrived) and `late_power_on_nights` (of the last seven evenings
 * judged, how many it was late). Every other point is left without them.
 * Returns the summary the panel counts from; `ready` is false until the shown
 * evening is judged, so the row shows a dash rather than a zero. Its `groups`
 * are the late lanterns among these points that came on together
 * (groupLatePowerUps): city-wide on the unscoped overview, which the map
 * draws them from.
 */
export function applyLatePowerOnOverlay(
  points = [],
  { nowMs = Date.now(), refresh = refreshLatePowerOn } = {},
) {
  const shown = displayEvening(nowMs);
  try {
    refresh({ nowMs });
  } catch {
    /* the next request asks again */
  }
  const entry = evenings.get(shown);
  const summary = {
    evening: shown,
    ready: Boolean(entry),
    grace_minutes: LATE_POWER_ON_GRACE_MINUTES,
    lanterns: 0,
    streets: 0,
    groups: [],
  };
  if (!entry) return summary;
  const late = lateIndex(entry.verdicts);
  if (!late.size) return summary;
  const matched = [];
  const pastLate = [];
  for (let back = 1; back < REPEAT_WINDOW_EVENINGS; back += 1) {
    const judged = evenings.get(addDays(shown, -back));
    if (judged) pastLate.push(lateIndex(judged.verdicts));
  }
  const streets = new Set();
  for (const point of points) {
    const match = lookup(late, point);
    if (!match) continue;
    point.late_power_on_min = Math.round(match.found.delayMinutes);
    point.late_power_on_nights =
      1 + pastLate.reduce((count, index) => count + (index.has(match.key) ? 1 : 0), 0);
    summary.lanterns += 1;
    streets.add(
      String(point.group_id || point.jalan || 'Unassigned')
        .trim()
        .toUpperCase(),
    );
    const lat = finiteNumber(point.lat);
    const lon = finiteNumber(point.lng ?? point.lon);
    matched.push({
      identityKey: match.key,
      powerUpMs: Date.parse(match.found.powerUpAt || ''),
      delayMinutes: Number(match.found.delayMinutes),
      lat: lat !== null && lon !== null ? lat : null,
      lon: lat !== null && lon !== null ? lon : null,
      groupId: point.group_id || point.jalan || null,
      // The gateway that heard its first heartbeat; else the one it is on.
      gatewayId: match.found.gatewayId || point.otbr_id || null,
      parlimen: point.parlimen || null,
    });
  }
  summary.streets = streets.size;
  summary.groups = groupLatePowerUps(matched, shown);
  return summary;
}
