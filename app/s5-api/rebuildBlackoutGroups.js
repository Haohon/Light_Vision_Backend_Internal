/*
 * One-off: record the blackout groups that the live path missed or recorded
 * wrongly on a night whose Kafka messages were handled hours late.
 *
 * On 19 Oct the consumer ran up to 4 h behind, and the grouping dated each
 * power cut (E2) by our handling time once it was over 30 min late. This
 * morning's cuts (05:59-06:54) were handled around 10:00, inside the day, so
 * they read as expected switch-offs and six groups never formed. The evening's
 * 22:45 group kept 7 of its 15 E2s, the 23:08 cut was dated 23:57, and both
 * were re-created once after they ended.
 *
 * This replays one window's E2s by their arrival in Kafka, with the live
 * rules (cutTimeMs, isUnexpectedCut, clusterAround, formsGroup), and ends each
 * group as the live path would: power back on half its E2 members, or the
 * timetable switch-off. Groups are created through the live path
 * (rebuildPastGroup). Silent neighbours are not added: they are judged from
 * the legacy heartbeats table, whose times were our handling times that
 * night. A recorded group that already matches is left alone; recorded ones
 * for the same event that do not are retired by pointing merged_into_id at the
 * rebuilt group (every reader skips merged groups; nothing is deleted).
 *
 *   node rebuildBlackoutGroups.js --from 2026-10-18T18:00:00+08:00 --to 2026-10-19T07:30:00+08:00
 *   node rebuildBlackoutGroups.js --from ... --to ... --apply
 */
import { Op, QueryTypes } from 'sequelize';
import sequelize from './src/config/db.js';
import DeviceAlert from './src/models/DeviceAlert.js';
import {
  CLUSTER_RULE,
  clusterAround,
  cutTimeMs,
  formsGroup,
  isUnexpectedCut,
  rebuildPastGroup,
  standTogether,
  streetCounts,
  switchOffAfter,
} from './src/services/blackoutClusterService.js';
import { resolveSwitchWindow } from './src/services/nodeSwitchWindowService.js';

const argument = (name) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
};
const apply = process.argv.includes('--apply');
const FROM = argument('from');
const TO = argument('to');
if (!FROM || !TO) throw new Error('--from and --to are required');

const MAINS_MIN_VOLTS = 120;
const upper = (value) => String(value ?? '').trim().toUpperCase();
const myt = (ms) => new Date(ms + 8 * 3600e3).toISOString().replace('T', ' ').slice(5, 19);
const arrivalMs = (row) => Math.min(
  new Date(row.in_kafka || row.received_at).getTime(),
  new Date(row.received_at).getTime(),
);

async function loadCuts() {
  const rows = await sequelize.query(`
    SELECT o.identity_key, o.source_timestamp, o.received_at,
           (o.canonical_payload->>'transport_timestamp')::timestamptz AS in_kafka,
           o.canonical_payload->>'gateway_id' AS gateway,
           d.lat, d.lon, d.lantern_id, d.node_id, d.eui64,
           coalesce(d.group_id, s.group_id) AS group_id
    FROM canonical_node_observations o
    LEFT JOIN LATERAL (
      SELECT lat, lon, group_id, lantern_id, node_id, eui64 FROM devices dd
      WHERE upper(dd.node_id) = upper(o.identity_key) OR upper(dd.eui64) = upper(o.identity_key)
      LIMIT 1
    ) d ON true
    LEFT JOIN streetlight_rule_states s ON s.identity_key = o.identity_key
    WHERE o.data_source = 'CANONICAL_HEARTBEAT_V1'
      AND o.canonical_payload->>'ack_code_label' = 'E2'
      AND o.source_timestamp BETWEEN :from AND :to
  `, { replacements: { from: FROM, to: TO }, type: QueryTypes.SELECT });

  const windows = new Map();
  const cuts = [];
  for (const row of rows.sort((a, b) => arrivalMs(a) - arrivalMs(b))) {
    const key = upper(row.lantern_id || row.eui64 || row.node_id || row.identity_key);
    const profileInput = { eui64: row.eui64 || null, lantern_id: row.lantern_id || null, node_id: row.node_id || upper(row.identity_key), group_id: row.group_id || null };
    if (!windows.has(key)) windows.set(key, await resolveSwitchWindow(key, profileInput));
    const window = windows.get(key);
    const arrived = arrivalMs(row);
    const cutMs = cutTimeMs({ sourceTimestamp: row.source_timestamp.toISOString(), receivedAt: new Date(arrived) });
    if (!isUnexpectedCut(cutMs, window, CLUSTER_RULE)) continue;
    cuts.push({
      identityKey: key,
      observationKey: upper(row.identity_key),
      nodeId: row.node_id || upper(row.identity_key),
      lanternId: row.lantern_id || null,
      groupId: row.group_id || null,
      gateway: row.gateway || null,
      lat: row.lat == null ? null : Number(row.lat),
      lon: row.lon == null ? null : Number(row.lon),
      cutMs,
      receivedMs: arrived,
      offMinute: window.offMinute,
      evidence: 'e2',
    });
  }
  return cuts;
}

// The live grouping, replayed in arrival order: a cut joins the group of its
// event (members in common, or started within the window and standing
// together), else starts one once clusterAround finds its partners.
function groupCuts(cuts) {
  const groups = [];
  let pool = [];
  for (const cut of cuts) {
    pool = pool.filter((entry) => cut.receivedMs - entry.receivedMs <= 3 * 3600e3 && entry.identityKey !== cut.identityKey);
    pool.push(cut);
    const confirmed = clusterAround(cut, pool, CLUSTER_RULE, CLUSTER_RULE.minConfirmed);
    if (!confirmed) continue;
    const earliest = confirmed[0].cutMs;
    const existing = groups.find((group) => (
      confirmed.some((member) => group.ids.has(member.identityKey))
      || (Math.abs(group.startMs - earliest) <= CLUSTER_RULE.windowMs
        && group.members.some((a) => confirmed.some((b) => standTogether(a, b, CLUSTER_RULE))))
    ));
    if (existing) {
      for (const member of confirmed) {
        if (!existing.ids.has(member.identityKey)) { existing.ids.add(member.identityKey); existing.members.push(member); }
      }
      existing.startMs = Math.min(existing.startMs, earliest);
    } else {
      groups.push({ startMs: earliest, ids: new Set(confirmed.map((m) => m.identityKey)), members: [...confirmed] });
    }
  }
  return groups.filter((group) => formsGroup(group.members, CLUSTER_RULE))
    .map((group) => ({ ...group, members: group.members.sort((a, b) => a.cutMs - b.cutMs) }));
}

// As afterMainsReading: the group ends when half its E2 members have mains
// again (a reading of 120 V or more after their cut), else at the switch-off.
async function endOf(group) {
  const offMinute = group.members.map((m) => m.offMinute).find((v) => Number.isFinite(Number(v))) ?? 7 * 60;
  const switchOffMs = switchOffAfter(group.startMs, offMinute);
  const keys = group.members.map((m) => m.observationKey);
  const readings = await sequelize.query(`
    SELECT upper(identity_key) AS key, source_timestamp, received_at,
           (canonical_payload->>'transport_timestamp')::timestamptz AS in_kafka,
           (canonical_payload->>'vrms')::double precision AS vrms
    FROM canonical_node_observations
    WHERE data_source = 'CANONICAL_HEARTBEAT_V1' AND identity_key IN (:keys)
      AND source_timestamp > :start AND source_timestamp < :end
  `, { replacements: { keys, start: new Date(group.startMs), end: new Date(switchOffMs) }, type: QueryTypes.SELECT });
  const cutOf = new Map(group.members.map((m) => [m.observationKey, m]));
  const backOn = readings
    .filter((r) => Number(r.vrms) >= MAINS_MIN_VOLTS && new Date(r.source_timestamp).getTime() > cutOf.get(r.key).cutMs)
    .map((r) => ({ key: r.key, atMs: arrivalMs(r) }))
    .sort((a, b) => a.atMs - b.atMs);
  const restored = [];
  const needed = Math.ceil(group.members.length * CLUSTER_RULE.restoredShare);
  for (const reading of backOn) {
    const member = cutOf.get(reading.key);
    if (restored.includes(member.identityKey)) continue;
    restored.push(member.identityKey);
    if (restored.length >= needed && reading.atMs < switchOffMs) {
      return { endedMs: reading.atMs, reason: 'power_restored', restoredIds: [...restored] };
    }
  }
  return { endedMs: switchOffMs, reason: 'scheduled_switch_off', restoredIds: restored.filter(Boolean) };
}

async function main() {
  const cuts = await loadCuts();
  const groups = groupCuts(cuts);
  const recorded = await DeviceAlert.findAll({
    where: {
      alert_key: { [Op.like]: 'blackout:cluster:%' },
      merged_into_id: null,
      first_seen_at: { [Op.between]: [new Date(FROM), new Date(TO)] },
    },
    order: [['first_seen_at', 'ASC']],
  });
  const plan = [];
  for (const group of groups) {
    const end = await endOf(group);
    const keep = recorded.find((alert) => {
      const payload = alert.latest_payload || {};
      const ids = new Set((payload.member_ids || []).map(upper));
      return Math.abs(Date.parse(payload.started_at) - group.startMs) <= CLUSTER_RULE.windowMs
        && Number(payload.confirmed_count || 0) >= group.members.length
        && group.members.some((m) => ids.has(m.identityKey));
    }) || null;
    plan.push({ group, end, keep, retire: [] });
  }
  // Every other recorded group goes to the rebuilt group of its lanterns: the
  // latest one started before it. Its own start cannot be trusted (23:08 was
  // recorded as 23:57), so the lanterns decide. One sharing no lantern with any
  // rebuilt group is left as it is.
  const kept = new Set(plan.filter((p) => p.keep).map((p) => p.keep.id));
  const unmatched = [];
  for (const alert of recorded) {
    if (kept.has(alert.id)) continue;
    const payload = alert.latest_payload || {};
    const ids = new Set((payload.member_ids || []).map(upper));
    const started = Date.parse(payload.started_at || '');
    const owner = plan
      .filter((p) => p.group.members.some((m) => ids.has(m.identityKey)) && p.group.startMs - CLUSTER_RULE.windowMs <= started)
      .sort((a, b) => b.group.startMs - a.group.startMs)[0];
    if (owner) owner.retire.push(alert);
    else unmatched.push(alert);
  }
  for (const alert of unmatched) {
    console.log(`left as is: #${alert.id} (${myt(Date.parse(alert.latest_payload?.started_at))}, no lantern in common with a rebuilt group)`);
  }

  for (const { group, end, keep, retire } of plan) {
    const streets = streetCounts(group.members).map((s) => `${s.group_id} (${s.count})`).join(' + ');
    console.log(`${myt(group.startMs)}  ${group.members.length} E2  ${streets}  ends ${myt(end.endedMs)} ${end.reason}`
      + `  -> ${keep ? `already recorded as #${keep.id}` : 'create'}`
      + `${retire.length ? `; retire ${retire.map((a) => `#${a.id} (${myt(Date.parse(a.latest_payload?.started_at))}, ${a.latest_payload?.confirmed_count} E2)`).join(', ')}` : ''}`);
  }
  if (!apply) {
    console.log(`\nDRY RUN: ${plan.filter((p) => !p.keep).length} groups to create, ${plan.reduce((n, p) => n + p.retire.length, 0)} recorded groups to retire.`);
    return;
  }
  const done = [];
  for (const { group, end, keep, retire } of plan) {
    if (keep) {
      if (retire.length) await DeviceAlert.update({ merged_into_id: keep.id }, { where: { id: retire.map((a) => a.id) } });
      done.push({ kept: keep.id, retired: retire.map((a) => a.id) });
      continue;
    }
    const alert = await rebuildPastGroup(group.members, end);
    if (retire.length) await DeviceAlert.update({ merged_into_id: alert.id }, { where: { id: retire.map((a) => a.id) } });
    done.push({ created: alert.id, key: alert.alert_key, retired: retire.map((a) => a.id) });
  }
  console.log(JSON.stringify({ applied: done }, null, 2));
}

main()
  .catch((error) => {
    console.error(error.stack || error.message || error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await sequelize.close();
    process.exit(process.exitCode ?? 0);
  });
