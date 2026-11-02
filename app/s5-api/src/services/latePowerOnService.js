/*
 * Late power ON (user rule 2026-10-14): the supply reached a lantern after the
 * switch-on time in its own timetable, so it could not light when the
 * timetable said. It is judged against the timetable, never against other
 * lanterns: it is a site issue of its own, not a supply loss, and one lantern
 * late on an otherwise punctual street is late too.
 *
 * The evidence is the node's first message of the evening. S3 nodes are
 * powered from the switched supply, so they are dead all day and boot when it
 * comes on, sending E1 (Power Up). A power-up is only taken as the moment the
 * supply arrived when:
 *
 *   * it is the first message after the day's silence -- the one before it is
 *     at least MIN_SILENCE_MS older (a mid-night cut and restore, like ADA5's
 *     22:14 cut and 22:18 power-up, is a supply loss, not late power);
 *   * the message counter carried on from that message: up by at most
 *     MAX_COUNTER_JUMP, or reset. A node that was powered but not heard keeps
 *     counting -- on 10 Oct B5ED jumped 37 across a network gap -- while one
 *     that was off has nothing to count. On 12 Oct, 1,165 of 1,201 punctual
 *     power-ups were +1 to +10 (messages lost around the morning switch-off);
 *   * the node's clock agrees with when the gateway received it, within
 *     MAX_CLOCK_SKEW_MS (median 1-10 s, max 99 s on 12 Oct);
 *   * mains is present on it: 120 V or more with zero-cross.
 *
 * The timetable is the lantern's own (nodeSwitchWindowService: the profile
 * last sent to its node, else its lantern's or street's, else config; its
 * first lit stage). It is late when it powered up more than GRACE minutes
 * after that. 15 minutes falls in a gap the data leaves: on 11 and 12 Oct the
 * power-ups ran 18:35-19:10, then 1-2 between 19:15 and 19:24, then whole
 * streets at 19:25, 20:15 and 22:35.
 *
 * Evening E's cycle runs from E 12:00 to E+1 12:00 (Malaysia time). The live
 * map shows tonight's cycle from 19:15 (the default switch-on plus the grace)
 * and last night's before that, so last night's late streets stay visible
 * through the working day. A lantern's count of late nights over the last
 * seven says whether a street's supply timer is simply set late.
 *
 * SELMOS lanterns send no power-up message and no counter; they are not judged.
 *
 * Late lanterns whose supply came together -- one late supply timer or feeder
 * -- are grouped the way blackout groups are (user, 2 Nov): power-ups within a
 * minute of each other, each lantern within 100 m of another, at least 3
 * lanterns (blackoutClusterService CLUSTER_RULE and clusterAround). On 1 Nov
 * that put 250 of the 260 late lanterns in 18 groups, each group's power-ups
 * within 5-60 s. A lantern late on its own stays late, in no group.
 */
import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import {
  CLUSTER_RULE,
  clusterAround,
  clusterName,
  majorityParlimen,
  streetCounts,
} from './blackoutClusterService.js';
import { DEFAULT_SWITCH_ON_MINUTE, resolveSwitchWindow } from './nodeSwitchWindowService.js';

const envMinutes = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};

export const LATE_POWER_ON_GRACE_MINUTES = envMinutes('LATE_POWER_ON_GRACE_MINUTES', 15);
export const MIN_SILENCE_MS = 4 * 60 * 60 * 1000;
export const MAX_COUNTER_JUMP = 10;
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
export const MAINS_MIN_VRMS = 120;
export const REPEAT_WINDOW_EVENINGS = 7;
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
// switch-on plus the grace, last night until then.
export function displayEvening(
  nowMs = Date.now(),
  { onMinute = DEFAULT_SWITCH_ON_MINUTE, graceMinutes = LATE_POWER_ON_GRACE_MINUTES } = {},
) {
  const today = mytDate(nowMs);
  const shownFrom = Date.parse(`${today}T00:00:00+08:00`) + (onMinute + graceMinutes) * 60 * 1000;
  return nowMs >= shownFrom ? today : addDays(today, -1);
}

// When the timetable switches the lantern on for evening E. A switch-on before
// noon belongs to the morning after.
export function expectedOnMs(evening, onMinute) {
  const minute = Number(onMinute);
  if (onMinute === null || onMinute === undefined || !Number.isFinite(minute)) return NaN;
  const date = minute >= 12 * 60 ? evening : addDays(evening, 1);
  return Date.parse(`${date}T00:00:00+08:00`) + minute * 60 * 1000;
}

const toCounter = (value) => {
  const digits = String(value ?? '').replace(/\D/g, '');
  if (!digits) return null;
  const number = Number(digits);
  return Number.isFinite(number) ? number : null;
};

/*
 * One lantern's verdict for one evening. `powerUp` is its first E1 of the
 * cycle, `previous` the message before it.
 */
export function judgePowerUp({
  powerUp,
  previous,
  expectedOnAt,
  graceMinutes = LATE_POWER_ON_GRACE_MINUTES,
}) {
  const powerUpMs = Date.parse(powerUp?.source_timestamp || '');
  if (!Number.isFinite(powerUpMs)) return { status: 'invalid', reason: 'no_power_up' };
  const previousMs = Date.parse(previous?.source_timestamp || '');
  if (!Number.isFinite(previousMs)) return { status: 'invalid', reason: 'no_previous_message' };
  if (powerUpMs - previousMs < MIN_SILENCE_MS)
    return { status: 'invalid', reason: 'not_first_of_evening' };
  const counter = toCounter(powerUp.msg_id);
  const previousCounter = toCounter(previous.msg_id);
  if (
    counter !== null &&
    previousCounter !== null &&
    counter > previousCounter &&
    counter - previousCounter > MAX_COUNTER_JUMP
  ) {
    return { status: 'invalid', reason: 'messages_lost' };
  }
  const receivedMs = Date.parse(powerUp.received_at || '');
  if (Number.isFinite(receivedMs) && Math.abs(receivedMs - powerUpMs) > MAX_CLOCK_SKEW_MS) {
    return { status: 'invalid', reason: 'clock_disagrees' };
  }
  const vrms = Number(powerUp.vrms);
  if (!Number.isFinite(vrms) || vrms < MAINS_MIN_VRMS || Number(powerUp.zcd) !== 1) {
    return { status: 'invalid', reason: 'no_mains' };
  }
  if (!Number.isFinite(expectedOnAt)) return { status: 'invalid', reason: 'no_timetable' };
  const delayMinutes = (powerUpMs - expectedOnAt) / 60000;
  return delayMinutes > graceMinutes
    ? { status: 'late', delayMinutes, powerUpAt: new Date(powerUpMs).toISOString() }
    : { status: 'on_time', delayMinutes, powerUpAt: new Date(powerUpMs).toISOString() };
}

// Each node's first E1 of the cycle and the message before it. Uses the
// (data_source, source_timestamp) index for the window and the
// (identity_key, source_timestamp) index for each previous message: ~1 s for
// an evening of ~1,300 power-ups.
async function queryPowerUps({ from, to }) {
  return sequelize.query(
    `
    WITH firsts AS (
      SELECT DISTINCT ON (identity_key)
        identity_key, node_id, source_timestamp, received_at,
        coalesce(canonical_payload -> 'raw_input' ->> 'msg_id', canonical_payload ->> 'message_id') AS msg_id,
        canonical_payload ->> 'vrms' AS vrms,
        canonical_payload ->> 'zcd' AS zcd,
        nullif(btrim(coalesce(canonical_payload -> 'raw_input' ->> 'gateway_id', canonical_payload ->> 'gateway_id')), '') AS gateway_id
      FROM canonical_node_observations
      WHERE data_source = 'CANONICAL_HEARTBEAT_V1'
        AND source_timestamp >= :from AND source_timestamp < :to
        AND canonical_payload -> 'raw_input' ->> 'ack_code' = 'E1'
      ORDER BY identity_key, source_timestamp
    )
    SELECT f.*, p.source_timestamp AS previous_timestamp, p.msg_id AS previous_msg_id
    FROM firsts f
    LEFT JOIN LATERAL (
      SELECT o.source_timestamp,
        coalesce(o.canonical_payload -> 'raw_input' ->> 'msg_id', o.canonical_payload ->> 'message_id') AS msg_id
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
  return { onMinute: window?.onMinute ?? null, source: window?.source || null };
};

/*
 * Every judged lantern of evening E: Map<identity, verdict>, where a verdict
 * is { status, reason, delayMinutes, powerUpAt, expectedOnAt, onMinute,
 * timetableSource, gatewayId }.
 */
export async function detectLatePowerOn(
  evening,
  {
    query = queryPowerUps,
    onMinuteOf = timetableOnMinute,
    graceMinutes = LATE_POWER_ON_GRACE_MINUTES,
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
    const { onMinute, source } =
      previous && previous.onMinute !== undefined
        ? { onMinute: previous.onMinute, source: previous.timetableSource }
        : await onMinuteOf(row);
    const expectedOnAt = expectedOnMs(evening, onMinute);
    const verdict = judgePowerUp({
      powerUp: row,
      previous: { source_timestamp: row.previous_timestamp, msg_id: row.previous_msg_id },
      expectedOnAt,
      graceMinutes,
    });
    verdicts.set(identity, {
      ...verdict,
      expectedOnAt: Number.isFinite(expectedOnAt) ? new Date(expectedOnAt).toISOString() : null,
      onMinute,
      timetableSource: source,
      gatewayId: row.gateway_id || null,
    });
  }
  return verdicts;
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
        const verdicts = await detect(evening, { known: evenings.get(evening)?.verdicts || null });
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

export async function latePowerOnVerdictsFor(
  evening,
  { nowMs = Date.now(), detect = detectLatePowerOn } = {},
) {
  const live = evenings.get(evening);
  if (live?.verdicts) return live.verdicts;
  if (reportEvenings.has(evening)) return reportEvenings.get(evening);
  if (reportInFlight.has(evening)) return reportInFlight.get(evening);
  const build = detect(evening)
    .then((verdicts) => {
      if (nowMs >= cycleWindow(evening).to) {
        reportEvenings.set(evening, verdicts);
        while (reportEvenings.size > REPORT_EVENINGS_MAX)
          reportEvenings.delete(reportEvenings.keys().next().value);
      }
      return verdicts;
    })
    .finally(() => reportInFlight.delete(evening));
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
 * groupId (its street), parlimen }. Seeded from the earliest lantern not yet
 * in a group, as the blackout minute tick seeds from each pending cut.
 */
export function groupLatePowerUps(late = [], evening = null, rule = CLUSTER_RULE) {
  const pending = late
    .filter((entry) => entry?.identityKey && Number.isFinite(entry.powerUpMs))
    .map((entry) => ({ ...entry, cutMs: entry.powerUpMs }))
    .sort((a, b) => a.cutMs - b.cutMs || a.identityKey.localeCompare(b.identityKey));
  const grouped = new Set();
  const groups = [];
  for (const seed of pending) {
    if (grouped.has(seed.identityKey)) continue;
    const members = clusterAround(
      seed,
      pending.filter((entry) => !grouped.has(entry.identityKey)),
      rule,
    );
    if (!members) continue;
    members.forEach((member) => grouped.add(member.identityKey));
    const streets = streetCounts(members);
    const delays = members.map((member) => member.delayMinutes).filter(Number.isFinite);
    groups.push({
      id: `late:${evening || 'evening'}:${members[0].identityKey}`,
      name: clusterName(streets),
      streets,
      member_count: members.length,
      member_ids: members.map((member) => member.identityKey),
      power_up_at: new Date(members[0].cutMs).toISOString(),
      late_minutes: delays.length ? Math.round(Math.min(...delays)) : null,
      parlimen: majorityParlimen(members.map((member) => member.parlimen)),
      parliaments: [...new Set(members.map((member) => member.parlimen).filter(Boolean))],
      // [lng, lat] of each member the map can place, for the outline.
      positions: members
        .filter((member) => member.lat !== null && member.lon !== null)
        .map((member) => [Number(member.lon.toFixed(6)), Number(member.lat.toFixed(6))]),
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
      parlimen: point.parlimen || null,
    });
  }
  summary.streets = streets.size;
  summary.groups = groupLatePowerUps(matched, shown);
  return summary;
}
