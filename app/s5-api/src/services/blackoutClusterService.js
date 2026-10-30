/*
 * Blackout groups from unexpected power cuts (operators' rules, 2026-10-02,
 * revised 2026-10-05).
 *
 * This stands in for lantern-phase grouping, which we do not have: the group is
 * inferred from lanterns losing power together, nearby, while they should have
 * been ON. Two limitations of that inference are handled here:
 *   - a node can lose power without sending its E2 (it has a moment of stored
 *     energy, or the message is lost): at the 07:00 switch-off, when every
 *     lantern certainly loses power, 35-42% of s3-gw-01 lanterns and 72-79% of
 *     s3-gw-55 lanterns went silent with no E2 (28 Sep - 5 Oct);
 *   - one phase can feed lanterns on different gateways: the gateway is only
 *     the radio link. SP_JMSILU, SP_SJ149B and SP_JRT each span s3-gw-01 and
 *     s3-gw-55.
 *
 * Lanterns form one blackout group when all of these hold:
 *   1. Unexpected: the cut came while the lantern's own timetable said ON --
 *      after its switch-on and more than 5 minutes before its switch-off.
 *      From the switch-off a power cut is the feeder being switched off.
 *   2. It starts with power-cut messages: at least 2 lanterns sent E2 within
 *      60 seconds of each other (by the node's own send time; E2 bursts can
 *      arrive minutes late), each within 100 m of another. Silence alone never
 *      starts a group: a quiet radio is not a lost supply.
 *   3. Any gateway: lanterns on different gateways count together.
 *   4. Silent neighbours join: a lantern within 100 m of an E2 member that was
 *      reporting with mains just before the cut, has sent nothing since for
 *      longer than its own usual gap between readings (2x, 30-120 min), and
 *      whose gateway is still delivering other lanterns' readings. A reading
 *      with no mains (below 120 V) after the cut confirms it outright.
 *   5. At least 3 lanterns in total.
 * The group is exactly those lanterns, across streets and gateways.
 *
 * A group ends when half of its confirmed members report mains again (anyone
 * still dark is shown on their own again), or at the scheduled switch-off,
 * whichever comes first -- the latter closes it with the dark time recorded. A
 * silent member that reports mains was never cut and leaves the group. It is
 * marked as repeating when at least half of the same confirmed lanterns cut out
 * within 15 minutes of the same clock time on the days before.
 *
 * It is one DeviceAlert (type 'blackout', code R13, source streetlight_v2,
 * latest_payload.kind 'power_cut_cluster'), so the Incidents page, the bell
 * and the overview read it like any blackout. The members' own No power
 * alerts are merged into it (merged_into_id).
 */
import { Op, QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import DeviceAlert from '../models/DeviceAlert.js';
import OTBR from '../models/OTBR.js';
import { deviceAlertToNotification } from './deviceAlertService.js';
import { resolveSwitchWindow } from './nodeSwitchWindowService.js';
import { DEFAULT_V2_CONFIG } from './streetlightRuleEngineV2.js';

export const CLUSTER_KIND = 'power_cut_cluster';
export const CLUSTER_ALERT_PREFIX = 'blackout:cluster:';
export const CLUSTER_RULE = Object.freeze({
  minLanterns: 3,
  minConfirmed: 2,
  windowMs: 60 * 1000,
  linkMeters: 100,
  switchOffGraceMinutes: 5,
  restoredShare: 0.5,
  recurrenceToleranceMinutes: 15,
  recurrenceLookbackDays: 14,
  // Silent members: their own usual gap, times this, within these bounds.
  silentGapMultiplier: 2,
  silentMinMinutes: 30,
  silentMaxMinutes: 120,
  silentDefaultMinutes: 45,
  // How far back a lantern's readings are read to learn its usual gap.
  silentHistoryMs: 3 * 60 * 60 * 1000,
  // Silent members are looked for until this long after the group started.
  silentSearchMs: 3 * 60 * 60 * 1000,
});

export const MEMBER_EVIDENCE = Object.freeze({
  E2: 'e2', // sent a power-cut message
  NO_MAINS: 'no_mains', // reported no mains after the cut
  SILENT: 'silent', // went silent at the cut, presumed dark
});
const CONFIRMED_EVIDENCE = new Set([MEMBER_EVIDENCE.E2, MEMBER_EVIDENCE.NO_MAINS]);
export const isConfirmedMember = (member = {}) =>
  CONFIRMED_EVIDENCE.has(member.evidence || MEMBER_EVIDENCE.E2);

const MYT_OFFSET_MS = 8 * 60 * 60 * 1000; // Malaysia keeps no daylight saving.
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// How long E2s stay available for grouping: a pair of them can wait for silent
// neighbours up to the longest silence threshold.
const RECENT_CUT_KEEP_MS = 3 * 60 * MINUTE_MS;
// A node's own timestamp is used when it is within this of the arrival.
const CLOCK_TRUST_MS = 30 * MINUTE_MS;
const MAINS_MIN_VOLTS = DEFAULT_V2_CONFIG.voltageLossMaxExclusive; // 120 V

const mytDate = (ms) => new Date(ms + MYT_OFFSET_MS).toISOString().slice(0, 10);
const mytMidnightMs = (ms) => Date.parse(`${mytDate(ms)}T00:00:00+08:00`);
const mytMinute = (ms) => {
  const date = new Date(ms + MYT_OFFSET_MS);
  return date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
};
const mytClock = (ms) => new Date(ms + MYT_OFFSET_MS).toISOString().slice(11, 16);
const upper = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase();
const scopePart = (value, fallback = 'UNKNOWN') =>
  upper(value || fallback)
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || fallback;
const finiteNumber = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

/* ---------------------------------------------------------------- rules -- */

// When the node sent it: its own timestamp when believable, else arrival.
export function cutTimeMs({ sourceTimestamp, receivedAt } = {}) {
  const received = Date.parse(
    receivedAt instanceof Date ? receivedAt.toISOString() : receivedAt || '',
  );
  const source = Date.parse(sourceTimestamp || '');
  if (
    Number.isFinite(source) &&
    Number.isFinite(received) &&
    source <= received + MINUTE_MS &&
    received - source <= CLOCK_TRUST_MS
  ) {
    return source;
  }
  if (Number.isFinite(received)) return received;
  return Number.isFinite(source) ? source : null;
}

// Rule 1: inside the node's lit window, more than the grace before its switch-off.
export function isUnexpectedCut(cutMs, window = {}, rule = CLUSTER_RULE) {
  const on = finiteNumber(window.onMinute);
  const off = finiteNumber(window.offMinute);
  if (on === null || off === null || on === off) return false;
  const minute = mytMinute(cutMs);
  const wraps = on > off;
  const lit = wraps ? minute >= on || minute < off : minute >= on && minute < off;
  if (!lit) return false;
  const untilOff = wraps ? (minute < off ? off - minute : off + 1440 - minute) : off - minute;
  return untilOff > rule.switchOffGraceMinutes;
}

// The scheduled switch-off that ends the lit window a cut fell in.
export function switchOffAfter(cutMs, offMinute) {
  let at = mytMidnightMs(cutMs) + Number(offMinute) * MINUTE_MS;
  if (at <= cutMs) at += DAY_MS;
  return at;
}

const hasCoordinates = (cut) => finiteNumber(cut.lat) !== null && finiteNumber(cut.lon) !== null;

// Metres between two lanterns (equirectangular: exact enough at street scale).
export function distanceMeters(a, b) {
  const lat1 = (Number(a.lat) * Math.PI) / 180;
  const lat2 = (Number(b.lat) * Math.PI) / 180;
  const dLat = lat2 - lat1;
  const dLon = (((Number(b.lon) - Number(a.lon)) * Math.PI) / 180) * Math.cos((lat1 + lat2) / 2);
  return 6371000 * Math.sqrt(dLat * dLat + dLon * dLon);
}

// Two lanterns stand together: within linkMeters, or on the same street when
// either has no coordinates.
export function standTogether(a, b, rule = CLUSTER_RULE) {
  if (hasCoordinates(a) && hasCoordinates(b)) return distanceMeters(a, b) <= rule.linkMeters;
  return Boolean(a.groupId) && upper(a.groupId) === upper(b.groupId);
}

/*
 * Rule 2 over the recent E2s of every gateway: the cuts linked to `seed` --
 * within the window of each other and standing together -- or null when there
 * are fewer than `minimum` (default minLanterns).
 */
export function clusterAround(seed, cuts = [], rule = CLUSTER_RULE, minimum = rule.minLanterns) {
  const pool = cuts.filter((cut) => Math.abs(cut.cutMs - seed.cutMs) <= rule.windowMs);
  const linked = (a, b) =>
    Math.abs(a.cutMs - b.cutMs) <= rule.windowMs && standTogether(a, b, rule);
  const members = [seed];
  const seen = new Set([seed.identityKey]);
  for (let index = 0; index < members.length; index += 1) {
    for (const cut of pool) {
      if (!seen.has(cut.identityKey) && linked(members[index], cut)) {
        seen.add(cut.identityKey);
        members.push(cut);
      }
    }
  }
  const earliest = Math.min(...members.map((member) => member.cutMs));
  const together = members.filter((member) => member.cutMs - earliest <= rule.windowMs);
  if (together.length < minimum) return null;
  return together.sort((a, b) => a.cutMs - b.cutMs || a.identityKey.localeCompare(b.identityKey));
}

// A lantern's silence threshold: twice its usual gap between readings
// (median), within bounds; a default when it has too few readings to tell.
export function silenceThresholdMs(readingTimesMs = [], rule = CLUSTER_RULE) {
  const times = [...readingTimesMs].filter(Number.isFinite).sort((a, b) => a - b);
  const gaps = [];
  for (let index = 1; index < times.length; index += 1) {
    const gap = times[index] - times[index - 1];
    if (gap > 0) gaps.push(gap);
  }
  if (gaps.length < 2) return rule.silentDefaultMinutes * MINUTE_MS;
  gaps.sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)];
  const bounded = Math.min(
    rule.silentMaxMinutes * MINUTE_MS,
    Math.max(rule.silentMinMinutes * MINUTE_MS, median * rule.silentGapMultiplier),
  );
  return bounded;
}

/*
 * Rule 4, for one neighbour of the group: whether it lost power with the
 * group. `readings` are its readings around the cut: { atMs, vrms, ack }.
 * Returns { evidence } to join, { wait: true } to look again later, or
 * { reason } when it does not join.
 */
export function judgeSilentNeighbour({
  readings = [],
  startMs,
  nowMs,
  timetableOn,
  gatewayHeardMs,
  rule = CLUSTER_RULE,
} = {}) {
  if (!timetableOn) return { reason: 'timetable_off' };
  const before = readings.filter((reading) => reading.atMs < startMs);
  const after = readings.filter((reading) => reading.atMs >= startMs);
  if (after.some((reading) => upper(reading.ack) === 'E2')) return { reason: 'sent_e2' }; // joins as E2
  if (
    after.some((reading) => finiteNumber(reading.vrms) !== null && reading.vrms >= MAINS_MIN_VOLTS)
  ) {
    return { reason: 'still_has_mains' };
  }
  const thresholdMs = silenceThresholdMs(
    before.map((reading) => reading.atMs),
    rule,
  );
  const last = before.length
    ? before.reduce((latest, reading) => (reading.atMs > latest.atMs ? reading : latest))
    : null;
  const wasReporting =
    last &&
    startMs - last.atMs <= thresholdMs &&
    finiteNumber(last.vrms) !== null &&
    last.vrms >= MAINS_MIN_VOLTS;
  if (!wasReporting) return { reason: 'not_reporting_before' };
  if (after.length) return { evidence: MEMBER_EVIDENCE.NO_MAINS, thresholdMs };
  if (nowMs - startMs < thresholdMs) return { wait: true, thresholdMs };
  // The gateway must still have been delivering after this lantern's reading
  // was due; otherwise the silence is the radio link, not the supply.
  if (!Number.isFinite(gatewayHeardMs) || gatewayHeardMs < startMs + thresholdMs) {
    return { reason: 'gateway_quiet', thresholdMs };
  }
  return { evidence: MEMBER_EVIDENCE.SILENT, thresholdMs };
}

// Rules 2 and 5: enough E2s to start, enough lanterns in all.
export function formsGroup(members = [], rule = CLUSTER_RULE) {
  const confirmed = members.filter(isConfirmedMember).length;
  const e2 = members.filter(
    (member) => (member.evidence || MEMBER_EVIDENCE.E2) === MEMBER_EVIDENCE.E2,
  ).length;
  return e2 >= rule.minConfirmed && confirmed >= 1 && members.length >= rule.minLanterns;
}

// "SP_JRB + SP_SJRB": the streets, most lanterns first.
export function streetCounts(members = []) {
  const counts = new Map();
  for (const member of members) {
    const street = String(member.groupId || 'Unknown street').trim();
    counts.set(street, (counts.get(street) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([group_id, count]) => ({ group_id, count }))
    .sort((a, b) => b.count - a.count || a.group_id.localeCompare(b.group_id));
}

export const clusterName = (streets = []) =>
  streets.map((street) => street.group_id).join(' + ') || 'Blackout';

const clockDistance = (a, b) => {
  const diff = Math.abs(a - b) % 1440;
  return Math.min(diff, 1440 - diff);
};

/*
 * How many days in a row, back from the day before, at least half of these
 * lanterns cut out within the tolerance of the same clock time.
 * `previousCuts` are { identityKey, cutMs } from the earlier days.
 */
export function recurringStreak({ cutMs, memberIds = [], previousCuts = [], rule = CLUSTER_RULE }) {
  const memberSet = new Set(memberIds.map(upper));
  const needed = Math.max(1, Math.ceil(memberSet.size * 0.5));
  const clock = mytMinute(cutMs);
  const today = mytMidnightMs(cutMs);
  let days = 0;
  let since = null;
  for (let back = 1; back <= rule.recurrenceLookbackDays; back += 1) {
    const dayStart = today - back * DAY_MS;
    const hits = new Set(
      previousCuts
        .filter(
          (cut) =>
            memberSet.has(upper(cut.identityKey)) &&
            cut.cutMs >= dayStart &&
            cut.cutMs < dayStart + DAY_MS &&
            clockDistance(mytMinute(cut.cutMs), clock) <= rule.recurrenceToleranceMinutes,
        )
        .map((cut) => upper(cut.identityKey)),
    );
    if (hits.size < needed) break;
    days += 1;
    since = mytDate(dayStart);
  }
  return { days, since };
}

/*
 * A reading with mains from one of the group's lanterns. Returns what to do:
 *   { action: 'leave' }   a silent member was never cut: it leaves the group
 *   { action: 'restore' } a confirmed member has power back
 *   { action: 'resolve', reason } the group ends
 *   { action: 'none' }
 * with the updated payload.
 */
export function afterMainsReading(payload = {}, identityKey, rule = CLUSTER_RULE) {
  const id = upper(identityKey);
  const members = (payload.members || []).map((member) => ({
    ...member,
    evidence: member.evidence || MEMBER_EVIDENCE.E2,
  }));
  const member = members.find((entry) => upper(entry.identity_key) === id);
  if (!member) return { action: 'none', payload };
  const restored = new Set((payload.restored_ids || []).map(upper));
  if (member.evidence === MEMBER_EVIDENCE.SILENT) {
    const remaining = members.filter((entry) => upper(entry.identity_key) !== id);
    const next = { ...payloadFromMembers(payload, remaining), restored_ids: [...restored] };
    if (remaining.length < rule.minLanterns) {
      return {
        action: 'resolve',
        reason: restored.size ? 'power_restored' : 'not_confirmed',
        payload: next,
      };
    }
    return { action: 'leave', payload: next };
  }
  if (restored.has(id)) return { action: 'none', payload };
  restored.add(id);
  const next = { ...payload, restored_ids: [...restored] };
  const confirmed = members.filter(isConfirmedMember).length || members.length;
  if (restored.size >= Math.ceil(confirmed * rule.restoredShare)) {
    return { action: 'resolve', reason: 'power_restored', payload: next };
  }
  return { action: 'restore', payload: next };
}

/* ---------------------------------------------------------- payloads -- */

const memberView = (cut) => ({
  identity_key: cut.identityKey,
  node_id: cut.nodeId || null,
  lantern_id: cut.lanternId || null,
  group_id: cut.groupId || null,
  gateway: cut.gateway || null,
  evidence: cut.evidence || MEMBER_EVIDENCE.E2,
  cut_at: new Date(cut.cutMs).toISOString(),
  lat: finiteNumber(cut.lat),
  lon: finiteNumber(cut.lon),
});

const cutFromMember = (member) => ({
  identityKey: upper(member.identity_key),
  nodeId: member.node_id,
  lanternId: member.lantern_id,
  groupId: member.group_id,
  gateway: member.gateway || null,
  evidence: member.evidence || MEMBER_EVIDENCE.E2,
  cutMs: Date.parse(member.cut_at),
  lat: member.lat,
  lon: member.lon,
});

function centerOf(members) {
  const located = members.filter(hasCoordinates);
  if (!located.length) return null;
  return {
    lat: located.reduce((sum, member) => sum + Number(member.lat), 0) / located.length,
    lon: located.reduce((sum, member) => sum + Number(member.lon), 0) / located.length,
  };
}

function payloadFor(base, members) {
  const streets = streetCounts(members);
  const memberIds = members.map((member) => member.identityKey);
  const gateways = [...new Set(members.map((member) => member.gateway).filter(Boolean))].sort();
  const confirmed = members.filter(isConfirmedMember).length;
  return {
    ...base,
    name: clusterName(streets),
    group_id: clusterName(streets),
    streets,
    gateways,
    gateway: gateways[0] || base.gateway || null,
    member_ids: memberIds,
    member_count: memberIds.length,
    confirmed_count: confirmed,
    silent_count: memberIds.length - confirmed,
    affected_count: memberIds.length,
    denominator_count: memberIds.length,
    members: members.map(memberView),
    center: centerOf(members),
  };
}

// Rebuild a stored payload around a new member list (stored member views).
function payloadFromMembers(payload, memberViews) {
  return payloadFor(
    payload,
    memberViews.map(cutFromMember).sort((a, b) => a.cutMs - b.cutMs),
  );
}

/* ------------------------------------------------------------ state -- */

let recentCuts = []; // unexpected E2s from every gateway, newest last
const locks = new Map();
const gatewayHeard = new Map(); // gateway -> last reading received (ms)
let revision = 0;
let memberIndex = null; // identityKey -> active cluster alert id
let memberIndexAt = 0;
const MEMBER_INDEX_TTL_MS = 60 * 1000;
const CLUSTER_LOCK = 'clusters';

// Bumped on every change, so the overview's overlay cache can tell.
export const blackoutClusterRevision = () => revision;

function withLock(key, task) {
  const previous = locks.get(key) || Promise.resolve();
  const next = previous.then(task, task);
  locks.set(
    key,
    next.catch(() => {}),
  );
  return next;
}

function rememberCut(cut, nowMs) {
  recentCuts = recentCuts.filter(
    (entry) =>
      nowMs - entry.receivedMs <= RECENT_CUT_KEEP_MS && entry.identityKey !== cut.identityKey,
  );
  recentCuts.push(cut);
  return recentCuts;
}

function noteGateway(gateway, nowMs) {
  const key = String(gateway || '').trim();
  if (!key) return;
  if (!(gatewayHeard.get(key) >= nowMs)) gatewayHeard.set(key, nowMs);
}

export function resetBlackoutClusterState() {
  recentCuts = [];
  locks.clear();
  gatewayHeard.clear();
  memberIndex = null;
  memberIndexAt = 0;
  devicesCache = null;
}

const isClusterAlertWhere = () => ({ alert_key: { [Op.like]: `${CLUSTER_ALERT_PREFIX}%` } });
const OPEN = ['active', 'acknowledged'];

async function activeClusterAlerts() {
  return DeviceAlert.findAll({
    where: { ...isClusterAlertWhere(), status: { [Op.in]: OPEN }, merged_into_id: null },
  });
}

async function refreshMemberIndex() {
  const alerts = await activeClusterAlerts();
  const index = new Map();
  for (const alert of alerts) {
    for (const id of alert.latest_payload?.member_ids || []) index.set(upper(id), alert.id);
  }
  memberIndex = index;
  memberIndexAt = Date.now();
  return index;
}

async function memberIndexNow() {
  if (!memberIndex || Date.now() - memberIndexAt >= MEMBER_INDEX_TTL_MS)
    return refreshMemberIndex();
  return memberIndex;
}

async function gatewayParlimen(gateway) {
  if (!gateway) return null;
  const row = await OTBR.findOne({
    where: { otbr_id: gateway },
    attributes: ['parlimen'],
    raw: true,
  }).catch(() => null);
  return row?.parlimen || null;
}

// The parliament most members stand in: a member's own (devices row), else
// where SELMOS files it, else its gateway's. The first member's gateway alone
// would file a Lembah Pantai group under Seputeh: s3-gw-53 and s3-gw-56 are
// Seputeh rows serving Lembah Pantai streets. Ties go to the alphabetically
// first, so a group is filed the same way every time.
export function majorityParlimen(values = []) {
  const tally = new Map();
  for (const value of values) {
    const name = String(value || '').trim();
    if (name) tally.set(name, (tally.get(name) || 0) + 1);
  }
  return [...tally].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || null;
}

async function membersParlimen(members) {
  const ids = [
    ...new Set(members.map((member) => upper(member.nodeId || member.identityKey)).filter(Boolean)),
  ];
  if (!ids.length) return null;
  const rows = await sequelize
    .query(
      `
    SELECT coalesce(
      nullif(btrim(d.parlimen), ''),
      nullif(btrim(s.parliament), ''),
      nullif(btrim(o.parlimen), '')
    ) AS parlimen
    FROM unnest(ARRAY[:ids]::text[]) AS i(k)
    LEFT JOIN LATERAL (
      SELECT parlimen, otbr_id FROM devices
      WHERE upper(node_id) = i.k OR upper(eui64) = i.k
      ORDER BY id LIMIT 1
    ) d ON true
    LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
    LEFT JOIN selmos_node_statuses s ON s.node_id = i.k
  `,
      { replacements: { ids }, type: QueryTypes.SELECT },
    )
    .catch((error) => {
      console.warn('[blackout-cluster] member parliaments unavailable:', error.message);
      return [];
    });
  return majorityParlimen(rows.map((row) => row.parlimen));
}

// Lanterns with a position, for finding silent neighbours (refreshed 10 min).
const DEVICES_CACHE_MS = 10 * MINUTE_MS;
let devicesCache = null;
async function locatedDevices(nowMs) {
  if (devicesCache && nowMs - devicesCache.at < DEVICES_CACHE_MS) return devicesCache.rows;
  const rows = await sequelize.query(
    `
    SELECT node_id, eui64, lantern_id, group_id, otbr_id, lat, lon
    FROM devices
    WHERE lat IS NOT NULL AND lon IS NOT NULL AND node_id IS NOT NULL
  `,
    { type: QueryTypes.SELECT },
  );
  const located = rows
    .map((row) => ({
      identityKey: upper(row.lantern_id || row.eui64 || row.node_id),
      nodeId: upper(row.node_id),
      lanternId: row.lantern_id || null,
      eui64: row.eui64 || null,
      groupId: row.group_id || null,
      gateway: row.otbr_id || null,
      lat: finiteNumber(row.lat),
      lon: finiteNumber(row.lon),
    }))
    .filter(hasCoordinates);
  devicesCache = { at: nowMs, rows: located };
  return located;
}

// When a gateway last delivered a reading: from the live feed, or from the
// heartbeat history for its lanterns (after a restart).
async function gatewayLastHeardMs(gateway, sinceMs, devices) {
  const known = gatewayHeard.get(gateway);
  if (Number.isFinite(known) && known >= sinceMs) return known;
  const nodeIds = devices
    .filter((device) => device.gateway === gateway)
    .map((device) => device.nodeId);
  if (!nodeIds.length) return known ?? null;
  const [row] = await sequelize.query(
    `
    SELECT max(created_at) AS last_at FROM heartbeats
    WHERE upper(node_id) IN (:nodeIds) AND created_at >= :since
  `,
    { replacements: { nodeIds, since: new Date(sinceMs) }, type: QueryTypes.SELECT },
  );
  const last = row?.last_at ? new Date(row.last_at).getTime() : null;
  if (Number.isFinite(last)) noteGateway(gateway, last);
  return Number.isFinite(last) ? last : (known ?? null);
}

/*
 * Rule 4 for a group or a pair of E2s: the neighbours that went dark with it.
 * Reads the neighbours' readings from 3 hours before the cut (indexed by node).
 */
async function findSilentMembers({
  confirmed,
  startMs,
  nowMs,
  excludeIds = new Set(),
  rule = CLUSTER_RULE,
  resolveWindow = resolveSwitchWindow,
}) {
  const devices = await locatedDevices(nowMs);
  const anchors = confirmed.filter(hasCoordinates);
  if (!anchors.length) return [];
  const taken = new Set(
    [...excludeIds, ...confirmed.map((member) => member.identityKey)].map(upper),
  );
  const neighbours = devices.filter(
    (device) =>
      !taken.has(device.identityKey) &&
      anchors.some((anchor) => distanceMeters(anchor, device) <= rule.linkMeters),
  );
  if (!neighbours.length) return [];
  const rows = await sequelize.query(
    `
    SELECT upper(node_id) AS node_id, created_at, vrms, ack_code
    FROM heartbeats
    WHERE upper(node_id) IN (:nodeIds) AND created_at >= :from
  `,
    {
      replacements: {
        nodeIds: [...new Set(neighbours.map((device) => device.nodeId))],
        from: new Date(startMs - rule.silentHistoryMs),
      },
      type: QueryTypes.SELECT,
    },
  );
  const byNode = new Map();
  for (const row of rows) {
    const list = byNode.get(row.node_id) || [];
    list.push({
      atMs: new Date(row.created_at).getTime(),
      vrms: finiteNumber(row.vrms),
      ack: row.ack_code,
    });
    byNode.set(row.node_id, list);
  }
  const joined = [];
  const gatewayTimes = new Map();
  for (const device of neighbours) {
    const window = await resolveWindow(device.identityKey, {
      eui64: device.eui64,
      lantern_id: device.lanternId,
      node_id: device.nodeId,
      group_id: device.groupId,
    });
    if (!gatewayTimes.has(device.gateway)) {
      gatewayTimes.set(
        device.gateway,
        device.gateway ? await gatewayLastHeardMs(device.gateway, startMs, devices) : null,
      );
    }
    const verdict = judgeSilentNeighbour({
      readings: byNode.get(device.nodeId) || [],
      startMs,
      nowMs,
      timetableOn: isUnexpectedCut(startMs, window, rule),
      gatewayHeardMs: gatewayTimes.get(device.gateway),
      rule,
    });
    if (!verdict.evidence) continue;
    joined.push({
      ...device,
      cutMs: startMs,
      receivedMs: nowMs,
      offMinute: window.offMinute,
      evidence: verdict.evidence,
    });
  }
  return joined;
}

// The confirmed members' earlier power-cut messages, for "repeats daily".
async function previousCutsFor(members, beforeMs, rule = CLUSTER_RULE) {
  const nodeIds = [...new Set(members.map((member) => upper(member.nodeId || member.identityKey)))];
  if (!nodeIds.length) return [];
  const rows = await sequelize.query(
    `
    SELECT upper(node_id) AS node_id, created_at
    FROM heartbeats
    WHERE upper(node_id) IN (:nodeIds)
      AND ack_code = 'E2'
      AND created_at >= :from AND created_at < :to
  `,
    {
      replacements: {
        nodeIds,
        from: new Date(mytMidnightMs(beforeMs) - (rule.recurrenceLookbackDays + 1) * DAY_MS),
        to: new Date(mytMidnightMs(beforeMs)),
      },
      type: QueryTypes.SELECT,
    },
  );
  const identityByNode = new Map(
    members.map((member) => [upper(member.nodeId || member.identityKey), member.identityKey]),
  );
  return rows.map((row) => ({
    identityKey: identityByNode.get(upper(row.node_id)) || upper(row.node_id),
    cutMs: new Date(row.created_at).getTime(),
  }));
}

// The members' own No power alerts, so they are not listed nine more times.
async function mergeMemberAlerts(identities, clusterAlertId) {
  if (!identities.length) return;
  await DeviceAlert.update(
    { merged_into_id: clusterAlertId },
    {
      where: {
        id: { [Op.ne]: clusterAlertId },
        status: { [Op.in]: OPEN },
        merged_into_id: null,
        [Op.or]: identities.flatMap((id) => [
          { alert_key: `streetlight:v2:${upper(id)}:R12` },
          { alert_key: `power_loss:${upper(id)}` },
        ]),
      },
    },
  );
}

async function unmergeMemberAlerts(identities, clusterAlertId) {
  if (!identities.length) return;
  await DeviceAlert.update(
    { merged_into_id: null },
    {
      where: {
        merged_into_id: clusterAlertId,
        status: { [Op.in]: OPEN },
        [Op.or]: identities.flatMap((id) => [
          { alert_key: `streetlight:v2:${upper(id)}:R12` },
          { alert_key: `power_loss:${upper(id)}` },
        ]),
      },
    },
  );
}

// The open group these lanterns belong to: shares a member, or started in the
// same minute with lanterns standing together.
function findExistingGroup(open, members, rule) {
  const ids = new Set(members.map((member) => member.identityKey));
  const earliest = Math.min(...members.map((member) => member.cutMs));
  return open.find((alert) => {
    const payload = alert.latest_payload || {};
    if ((payload.member_ids || []).some((id) => ids.has(upper(id)))) return true;
    const started = Date.parse(payload.started_at || '');
    if (!Number.isFinite(started) || Math.abs(started - earliest) > rule.windowMs) return false;
    const stored = (payload.members || []).map(cutFromMember);
    return stored.some((a) => members.some((b) => standTogether(a, b, rule)));
  });
}

/*
 * An ended group that already recorded this cut: some of the same lanterns,
 * started within the window. Its E2s stayed in the pool after it ended (and a
 * restart replays Kafka), so without this the minute check re-created the same
 * group for a few minutes after the real one closed (22:45 and 23:08 on 18 Oct,
 * 06:52 on 13 Oct, 23:30 on 15 Oct). A new cut by the same lanterns starts
 * later than the window and is a group of its own.
 */
export function resolvedGroupCovers(alert = {}, members = [], rule = CLUSTER_RULE) {
  const payload = alert.latest_payload || {};
  const started = Date.parse(payload.started_at || '');
  if (!Number.isFinite(started) || !members.length) return false;
  const earliest = Math.min(...members.map((member) => member.cutMs));
  if (Math.abs(started - earliest) > rule.windowMs) return false;
  const ids = new Set((payload.member_ids || []).map(upper));
  return members.some((member) => ids.has(upper(member.identityKey)));
}

async function recentlyResolvedCovering(members, rule) {
  const earliest = Math.min(...members.map((member) => member.cutMs));
  const resolved = await DeviceAlert.findAll({
    where: {
      ...isClusterAlertWhere(),
      status: 'resolved',
      merged_into_id: null,
      first_seen_at: {
        [Op.between]: [new Date(earliest - rule.windowMs), new Date(earliest + rule.windowMs)],
      },
    },
  });
  return resolved.find((alert) => resolvedGroupCovers(alert, members, rule)) || null;
}

async function addMembers(existing, members, { nowMs, io }) {
  const payload = existing.latest_payload || {};
  const known = new Map(
    (payload.members || []).map((member) => [upper(member.identity_key), cutFromMember(member)]),
  );
  const added = [];
  for (const member of members) {
    const current = known.get(member.identityKey);
    // A silent member that later turns out to have sent E2 is upgraded.
    if (!current || (!isConfirmedMember(current) && isConfirmedMember(member))) {
      known.set(
        member.identityKey,
        current ? { ...member, cutMs: Math.min(current.cutMs, member.cutMs) } : member,
      );
      added.push(member);
    }
  }
  if (!added.length) return existing;
  const all = [...known.values()].sort((a, b) => a.cutMs - b.cutMs);
  const next = payloadFor(payload, all);
  await existing.update({
    group_id: next.name,
    otbr_id: next.gateway,
    count: all.length,
    last_seen_at: new Date(nowMs),
    latest_payload: next,
  });
  await mergeMemberAlerts(
    added.map((member) => member.identityKey),
    existing.id,
  );
  io?.emit?.('device_alert_update', deviceAlertToNotification(existing));
  return existing;
}

async function createGroup(members, { nowMs, io, rule }) {
  const sorted = [...members].sort(
    (a, b) => a.cutMs - b.cutMs || a.identityKey.localeCompare(b.identityKey),
  );
  const earliest = sorted[0].cutMs;
  const confirmed = sorted.filter(isConfirmedMember);
  const parlimen =
    (await membersParlimen(sorted)) ||
    (await gatewayParlimen(sorted.map((member) => member.gateway).find(Boolean)));
  const offMinute =
    sorted.map((member) => member.offMinute).find((value) => finiteNumber(value) !== null) ??
    7 * 60;
  const switchOffMs = switchOffAfter(earliest, offMinute);
  let recurrence = { days: 0, since: null };
  try {
    recurrence = recurringStreak({
      cutMs: earliest,
      memberIds: confirmed.map((member) => member.identityKey),
      previousCuts: await previousCutsFor(confirmed, earliest, rule),
      rule,
    });
  } catch (error) {
    console.warn('[blackout-cluster] recurrence lookup failed:', error.message);
  }
  const incidentId = `BG-${mytDate(earliest).replaceAll('-', '')}-${mytClock(earliest).replace(':', '')}-${scopePart(sorted[0].identityKey)}`;
  const base = {
    kind: CLUSTER_KIND,
    rule_id: 'R13',
    incident_id: incidentId,
    parlimen,
    started_at: new Date(earliest).toISOString(),
    started_clock: mytClock(earliest),
    switch_off_at: new Date(switchOffMs).toISOString(),
    restored_ids: [],
    recurring_days: recurrence.days,
    recurring_since: recurrence.since,
    status: 'ACTIVE',
    thresholds: {
      minimum_lanterns: rule.minLanterns,
      minimum_power_cut_messages: rule.minConfirmed,
      window_seconds: rule.windowMs / 1000,
      link_meters: rule.linkMeters,
      switch_off_grace_minutes: rule.switchOffGraceMinutes,
      silent_minutes: [rule.silentMinMinutes, rule.silentMaxMinutes],
    },
  };
  const payload = payloadFor(base, sorted);
  const alert = await DeviceAlert.create({
    alert_key: `${CLUSTER_ALERT_PREFIX}${scopePart(parlimen)}:${earliest}`,
    type: 'blackout',
    event: 'blackout',
    event_code: 'R13',
    event_name: 'Blackout',
    severity: 'critical',
    status: 'active',
    state: 'active',
    alarm: true,
    otbr_id: payload.gateway,
    group_id: payload.name,
    scope_key: `${CLUSTER_KIND}:${scopePart(parlimen)}:${scopePart(payload.name)}`,
    source: 'streetlight_v2',
    first_seen_at: new Date(earliest),
    last_seen_at: new Date(nowMs),
    count: sorted.length,
    latest_payload: payload,
  });
  await mergeMemberAlerts(
    sorted.map((member) => member.identityKey),
    alert.id,
  );
  io?.emit?.('device_alert_update', deviceAlertToNotification(alert));
  return alert;
}

async function upsertCluster(members, { nowMs, io, rule }) {
  const open = await activeClusterAlerts();
  const existing = findExistingGroup(open, members, rule);
  // Already recorded and ended: not a group again (resolvedGroupCovers).
  if (!existing && (await recentlyResolvedCovering(members, rule))) return null;
  const alert = existing
    ? await addMembers(existing, members, { nowMs, io })
    : await createGroup(members, { nowMs, io, rule });
  revision += 1;
  memberIndex = null;
  return alert;
}

async function resolveCluster(alert, { reason, endedMs, io }) {
  const payload = alert.latest_payload || {};
  const startedMs = Date.parse(payload.started_at || '') || endedMs;
  const restored = new Set((payload.restored_ids || []).map(upper));
  await alert.update({
    status: 'resolved',
    state: 'cleared',
    alarm: false,
    resolved_at: new Date(endedMs),
    resolved_by: 'system',
    latest_payload: {
      ...payload,
      status: 'RESOLVED',
      ended_reason: reason,
      ended_at: new Date(endedMs).toISOString(),
      dark_minutes: Math.max(0, Math.round((endedMs - startedMs) / MINUTE_MS)),
    },
  });
  const members = (payload.member_ids || []).map(upper);
  // Its cuts are recorded now: out of the pool, so they cannot form it again.
  const memberSet = new Set(members);
  recentCuts = recentCuts.filter(
    (cut) => !(memberSet.has(upper(cut.identityKey)) && cut.cutMs <= endedMs),
  );
  // Anyone still dark is a lantern problem of its own and is listed again --
  // at the switch-off too: its No power alert stays open until the rule engine
  // sees mains, as the map shows it (user rules 2026-10-08 and 19 Oct).
  await unmergeMemberAlerts(
    members.filter((id) => !restored.has(id)),
    alert.id,
  );
  io?.emit?.('device_alert_resolved', deviceAlertToNotification(alert));
  revision += 1;
  memberIndex = null;
}

/*
 * One-off: record a group the live path missed (rebuildBlackoutGroups.js),
 * through the same creation and ending as a live one. `members` are cuts as
 * recordPowerCut builds them; it ends at `endedMs` for `reason`, with
 * `restoredIds` the members whose mains came back first.
 */
export async function rebuildPastGroup(
  members,
  { endedMs, reason, restoredIds = [], rule = CLUSTER_RULE } = {},
) {
  const alert = await createGroup(members, { nowMs: endedMs, io: null, rule });
  if (restoredIds.length) {
    await alert.update({
      latest_payload: { ...alert.latest_payload, restored_ids: restoredIds.map(upper) },
    });
  }
  await resolveCluster(alert, { reason, endedMs, io: null });
  return alert;
}

/* ------------------------------------------------------ entry points -- */

/*
 * A power-cut message (E2) from an S3 node. `event`:
 *   identityKey, nodeId, lanternId, groupId, gateway, lat, lon,
 *   sourceTimestamp (the node's), receivedAt, profileInput.
 */
export async function recordPowerCut(
  event = {},
  { now = new Date(), io = null, rule = CLUSTER_RULE, resolveWindow = resolveSwitchWindow } = {},
) {
  const identityKey = upper(event.identityKey);
  if (!identityKey) return { outcome: 'skipped' };
  const nowMs = new Date(now).getTime();
  noteGateway(event.gateway, nowMs);
  const cutMs = cutTimeMs({
    sourceTimestamp: event.sourceTimestamp,
    receivedAt: event.receivedAt || now,
  });
  if (!Number.isFinite(cutMs)) return { outcome: 'skipped' };
  const window = await resolveWindow(
    identityKey,
    event.profileInput || {
      lantern_id: event.lanternId || null,
      node_id: event.nodeId || identityKey,
      group_id: event.groupId || null,
    },
  );
  if (!isUnexpectedCut(cutMs, window, rule)) return { outcome: 'expected' };

  const cut = {
    identityKey,
    nodeId: event.nodeId || identityKey,
    lanternId: event.lanternId || null,
    groupId: event.groupId || null,
    gateway: String(event.gateway || '').trim() || null,
    lat: finiteNumber(event.lat),
    lon: finiteNumber(event.lon),
    cutMs,
    receivedMs: nowMs,
    offMinute: window.offMinute,
    evidence: MEMBER_EVIDENCE.E2,
  };
  return withLock(CLUSTER_LOCK, async () => {
    const cuts = rememberCut(cut, nowMs);
    const confirmed = clusterAround(cut, cuts, rule, rule.minConfirmed);
    if (!confirmed) return { outcome: 'unexpected' };
    // An E2 joining a group that already exists joins at once.
    const open = await activeClusterAlerts();
    const existing = findExistingGroup(open, confirmed, rule);
    if (existing) {
      await addMembers(existing, confirmed, { nowMs, io });
      revision += 1;
      memberIndex = null;
      return {
        outcome: 'grouped',
        alertId: existing.id,
        members: existing.latest_payload?.member_count,
      };
    }
    // Enough E2s on their own; otherwise the minute check looks for silent
    // neighbours once their silence can be judged.
    if (!formsGroup(confirmed, rule)) return { outcome: 'pending', confirmed: confirmed.length };
    const alert = await upsertCluster(confirmed, { nowMs, io, rule });
    if (!alert) return { outcome: 'already_recorded' };
    return { outcome: 'grouped', alertId: alert.id, members: alert.latest_payload?.member_count };
  });
}

/*
 * Any other reading. Keeps the gateway's "still delivering" time, and for a
 * group's lantern with mains: a silent member leaves (it was never cut), a
 * confirmed one counts towards the group's end.
 */
export async function recordMainsReading(
  event = {},
  { now = new Date(), io = null, rule = CLUSTER_RULE } = {},
) {
  const nowMs = new Date(now).getTime();
  noteGateway(event.gateway, nowMs);
  const identityKey = upper(event.identityKey);
  const vrms = finiteNumber(event.vrms);
  if (!identityKey || vrms === null || vrms < MAINS_MIN_VOLTS) return null;
  const index = await memberIndexNow();
  const alertId = index.get(identityKey);
  if (!alertId) return null;
  return withLock(`alert:${alertId}`, async () => {
    const alert = await DeviceAlert.findByPk(alertId);
    if (!alert || !OPEN.includes(alert.status)) return null;
    const result = afterMainsReading(alert.latest_payload || {}, identityKey, rule);
    if (result.action === 'none') return null;
    await alert.update({
      group_id: result.payload.name || alert.group_id,
      count: Number(result.payload.member_count || alert.count),
      latest_payload: result.payload,
    });
    if (result.action === 'leave') await unmergeMemberAlerts([identityKey], alert.id);
    if (result.action === 'resolve') {
      await resolveCluster(alert, { reason: result.reason, endedMs: nowMs, io });
    } else {
      revision += 1;
      memberIndex = null;
      io?.emit?.('device_alert_update', deviceAlertToNotification(alert));
    }
    return { outcome: result.action };
  });
}

/*
 * Every minute:
 *   - close groups whose scheduled switch-off has come, and keep the rest
 *     current (every blackout list only shows a blackout seen within the last
 *     hour, and a group's lanterns are silent because they have no power);
 *   - add silent neighbours to open groups, once their silence can be judged;
 *   - start a group from a pair of E2s that silent neighbours bring to 3.
 */
export async function tickBlackoutClusters({
  now = new Date(),
  io = null,
  rule = CLUSTER_RULE,
} = {}) {
  const nowMs = new Date(now).getTime();
  const open = await activeClusterAlerts();
  let closed = 0;
  let grown = 0;
  let formed = 0;
  const stillOpen = [];
  for (const alert of open) {
    const switchOffMs = Date.parse(alert.latest_payload?.switch_off_at || '');
    if (Number.isFinite(switchOffMs) && nowMs >= switchOffMs) {
      await withLock(`alert:${alert.id}`, () =>
        resolveCluster(alert, {
          reason: 'scheduled_switch_off',
          endedMs: switchOffMs,
          io,
        }),
      );
      closed += 1;
    } else {
      await alert.update({ last_seen_at: new Date(nowMs) });
      stillOpen.push(alert);
    }
  }

  await withLock(CLUSTER_LOCK, async () => {
    const inGroups = new Set(
      stillOpen.flatMap((alert) => (alert.latest_payload?.member_ids || []).map(upper)),
    );
    // Open groups: look for silent neighbours while it can still matter.
    for (const alert of stillOpen) {
      const payload = alert.latest_payload || {};
      const startedMs = Date.parse(payload.started_at || '');
      if (!Number.isFinite(startedMs) || nowMs - startedMs > rule.silentSearchMs) continue;
      const confirmed = (payload.members || []).map(cutFromMember).filter(isConfirmedMember);
      try {
        const silent = await findSilentMembers({
          confirmed,
          startMs: startedMs,
          nowMs,
          excludeIds: inGroups,
          rule,
        });
        if (silent.length) {
          await withLock(`alert:${alert.id}`, () => addMembers(alert, silent, { nowMs, io }));
          silent.forEach((member) => inGroups.add(member.identityKey));
          grown += silent.length;
        }
      } catch (error) {
        console.warn('[blackout-cluster] silent neighbour check failed:', error.message);
      }
    }
    // Pairs of E2s not yet in a group.
    recentCuts = recentCuts.filter((cut) => nowMs - cut.receivedMs <= RECENT_CUT_KEEP_MS);
    const seen = new Set();
    for (const cut of recentCuts) {
      if (seen.has(cut.identityKey) || inGroups.has(cut.identityKey)) continue;
      const confirmed = clusterAround(
        cut,
        recentCuts.filter((entry) => !inGroups.has(entry.identityKey)),
        rule,
        rule.minConfirmed,
      );
      if (!confirmed) continue;
      confirmed.forEach((member) => seen.add(member.identityKey));
      const startMs = confirmed[0].cutMs;
      if (nowMs >= switchOffAfter(startMs, confirmed[0].offMinute ?? 7 * 60)) continue;
      try {
        const silent = await findSilentMembers({
          confirmed,
          startMs,
          nowMs,
          excludeIds: inGroups,
          rule,
        });
        const members = [...confirmed, ...silent];
        if (!formsGroup(members, rule)) continue;
        const alert = await upsertCluster(members, { nowMs, io, rule });
        members.forEach((member) => inGroups.add(member.identityKey));
        if (alert) formed += 1;
      } catch (error) {
        console.warn('[blackout-cluster] pending pair check failed:', error.message);
      }
    }
  });

  if (closed || grown || formed) {
    memberIndex = null;
    revision += 1;
  }
  return { open: open.length, closed, grown, formed };
}

/* ---------------------------------------------------- the live map -- */

export function groupView(alert = {}) {
  const payload = alert.latest_payload || {};
  const members = payload.members || [];
  const confirmed = Number.isFinite(Number(payload.confirmed_count))
    ? Number(payload.confirmed_count)
    : members.filter(isConfirmedMember).length;
  return {
    id: payload.incident_id || alert.alert_key,
    alert_id: alert.id,
    name: payload.name || alert.group_id || 'Blackout',
    parlimen: payload.parlimen || null,
    gateway: payload.gateway || alert.otbr_id || null,
    gateways: payload.gateways || [payload.gateway || alert.otbr_id].filter(Boolean),
    member_count: Number(payload.member_count || 0),
    confirmed_count: confirmed,
    silent_count: Math.max(0, Number(payload.member_count || 0) - confirmed),
    member_ids: payload.member_ids || [],
    restored_ids: payload.restored_ids || [],
    streets: payload.streets || [],
    started_at: payload.started_at || null,
    switch_off_at: payload.switch_off_at || null,
    center: payload.center || null,
    recurring_days: Number(payload.recurring_days || 0),
    recurring_since: payload.recurring_since || null,
    // The look-back stops here, so a streak this long may be longer.
    recurring_lookback_days: CLUSTER_RULE.recurrenceLookbackDays,
    restored_count: (payload.restored_ids || []).length,
    status: String(alert.status || '').toLowerCase() === 'resolved' ? 'resolved' : 'active',
    ended_reason: payload.ended_reason || null,
    ended_at: payload.ended_at || null,
    dark_minutes: payload.dark_minutes ?? null,
  };
}

const OVERLAY_CACHE_MS = 15 * 1000;
let overlayCache = null;

/*
 * For the overview: the active groups, plus today's groups that closed at the
 * scheduled switch-off (their lanterns are shown as switched off, not as No
 * power, until they report again).
 */
export async function loadBlackoutClusterOverlay(nowMs = Date.now()) {
  if (
    overlayCache &&
    overlayCache.revision === revision &&
    nowMs - overlayCache.at < OVERLAY_CACHE_MS
  ) {
    return overlayCache.value;
  }
  const rows = await DeviceAlert.findAll({
    where: {
      ...isClusterAlertWhere(),
      merged_into_id: null,
      [Op.or]: [
        { status: { [Op.in]: OPEN } },
        { status: 'resolved', resolved_at: { [Op.gte]: new Date(nowMs - DAY_MS) } },
      ],
    },
    raw: true,
  });
  const active = [];
  const memberToActive = new Map();
  for (const row of rows) {
    const view = groupView(row);
    if (view.status !== 'active') continue;
    active.push(view);
    for (const id of view.member_ids) memberToActive.set(upper(id), view);
  }
  active.sort(
    (a, b) =>
      b.member_count - a.member_count || String(a.started_at).localeCompare(String(b.started_at)),
  );
  const value = { active, memberToActive };
  overlayCache = { at: nowMs, revision, value };
  return value;
}

/* ------------------------------- the night review and the historical map -- */

const msOf = (value) => {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  return Date.parse(value || '');
};
const isoOf = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

/*
 * A group as the interval it stood, for recording it after the fact. The live
 * map shows a group's lanterns as Blackout only while it is open; the night
 * review and the historical map file them the same way afterwards, so a
 * group that closed at the 07:00 switch-off is not lost (8 Oct: three groups,
 * 34 lanterns, and both screens read Blackout 0). An open group has no end.
 * Each member counts from its own cut: a lantern joins when it loses power.
 */
export function groupInterval(alert = {}) {
  const view = groupView(alert);
  const createdMs = msOf(alert.created_at);
  const startedMs = Number.isFinite(msOf(view.started_at)) ? msOf(view.started_at) : createdMs;
  const endedMs =
    view.status === 'active'
      ? Infinity
      : ([msOf(view.ended_at), msOf(alert.resolved_at)].find(Number.isFinite) ?? Infinity);
  const details = new Map(
    (alert.latest_payload?.members || []).map((member) => [
      upper(member.identity_key || member.lantern_id || member.node_id),
      member,
    ]),
  );
  const ids = view.member_ids.length ? view.member_ids : [...details.keys()].filter(Boolean);
  const members = ids.map((id) => {
    const member = details.get(upper(id)) || {};
    const cutMs = msOf(member.cut_at);
    return {
      keys: [
        ...new Set(
          [id, member.identity_key, member.lantern_id, member.node_id].map(upper).filter(Boolean),
        ),
      ],
      cutMs: Number.isFinite(cutMs) ? cutMs : startedMs,
      evidence: member.evidence || MEMBER_EVIDENCE.E2,
    };
  });
  return {
    id: view.id,
    alert_id: view.alert_id,
    name: view.name,
    parlimen: view.parlimen,
    gateway: view.gateway,
    gateways: view.gateways,
    streets: view.streets,
    member_count: view.member_count,
    confirmed_count: view.confirmed_count,
    silent_count: view.silent_count,
    started_at: isoOf(startedMs),
    ended_at: Number.isFinite(endedMs) ? isoOf(endedMs) : null,
    ended_reason: view.ended_reason,
    dark_minutes: view.dark_minutes,
    status: view.status,
    startedMs,
    endedMs,
    members,
  };
}

const standsWithin = (group, fromMs, toMs) => group.startedMs <= toMs && group.endedMs > fromMs;

/*
 * Lanterns of the groups that stood at some point in [fromMs, toMs], each key
 * (identity, lantern and node id, upper-cased) -> { group, member }. A member
 * whose own cut came after toMs had not joined yet.
 */
export function blackoutMembersBetween(groups = [], fromMs, toMs) {
  const result = new Map();
  for (const group of groups) {
    if (!standsWithin(group, fromMs, toMs)) continue;
    for (const member of group.members) {
      if (member.cutMs > toMs) continue;
      for (const key of member.keys) {
        if (!result.has(key)) result.set(key, { group, member });
      }
    }
  }
  return result;
}

// Groups are a few a day. The historical map asks for them on every hour it
// shows, and finding them is a ~100 ms scan of device_alerts (alert_key LIKE
// cannot use its index), so the recent ones are held and re-read when a group
// forms or closes, or after a minute.
const GROUP_HISTORY_CACHE_MS = 60 * 1000;
const GROUP_HISTORY_DAYS = 90;
let groupHistoryCache = null;

async function queryGroupIntervals(fromMs, toMs, { transaction = null } = {}) {
  const rows = await DeviceAlert.findAll({
    where: {
      ...isClusterAlertWhere(),
      merged_into_id: null,
      // Detection follows the first cut by seconds, never by a day.
      created_at: { [Op.lte]: new Date(toMs + DAY_MS) },
      [Op.or]: [{ resolved_at: null }, { resolved_at: { [Op.gte]: new Date(fromMs) } }],
    },
    raw: true,
    transaction,
  });
  return rows.map(groupInterval).filter((group) => Number.isFinite(group.startedMs));
}

// The groups that stood at some point in [from, to], earliest first.
export async function loadBlackoutGroupsBetween(
  from,
  to,
  { transaction = null, nowMs = Date.now() } = {},
) {
  const fromMs = msOf(from);
  const toMs = msOf(to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs < fromMs) return [];
  const horizonMs = nowMs - GROUP_HISTORY_DAYS * DAY_MS;
  let groups;
  if (fromMs >= horizonMs && !transaction) {
    if (
      !groupHistoryCache ||
      groupHistoryCache.revision !== revision ||
      nowMs - groupHistoryCache.at > GROUP_HISTORY_CACHE_MS
    ) {
      groupHistoryCache = {
        at: nowMs,
        revision,
        groups: await queryGroupIntervals(horizonMs, nowMs),
      };
    }
    groups = groupHistoryCache.groups;
  } else {
    groups = await queryGroupIntervals(fromMs, toMs, { transaction });
  }
  return groups
    .filter((group) => standsWithin(group, fromMs, toMs))
    .sort((a, b) => a.startedMs - b.startedMs);
}

// A group as an API row, without the lookup fields.
export function groupRecord(group = {}) {
  const { startedMs, endedMs, members, ...record } = group;
  return record;
}

const pointKeys = (point) =>
  [point.lantern_id, point.identity_key, point.node_id, point.eui64].map(upper).filter(Boolean);

/*
 * Marks overview points. A lantern in an active group carries its group id
 * (blackout_cluster_id), which the browser matches like a group name, and --
 * until it reports mains again -- blackout_cluster_dark, which the overview
 * status resolver turns into 'blackout': a silent member's last reading was
 * lit, but it is dark.
 *
 * A lantern of a group that has ended is left to its own state. Members stay
 * one critical fault each on every screen (user rule 2026-10-08), and an E2
 * lantern is an Individual supply loss with its fault badge (user, 19 Oct).
 * The switch-off close used to judge it against the switched-off timetable
 * for a day, which hid an active R12 (B62B, 19 Oct) and brought it back the
 * next morning.
 */
export function applyBlackoutClusterOverlay(points = [], overlay = null) {
  if (!overlay) return points;
  for (const point of points) {
    const keys = pointKeys(point);
    const active = keys.map((key) => overlay.memberToActive.get(key)).find(Boolean);
    if (!active) continue;
    point.blackout_cluster_id = active.id;
    const restored = new Set((active.restored_ids || []).map(upper));
    point.blackout_cluster_dark = !keys.some((key) => restored.has(key));
  }
  return points;
}
