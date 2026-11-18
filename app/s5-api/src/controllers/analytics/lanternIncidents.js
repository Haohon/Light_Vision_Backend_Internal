/*
 * GET /analytics/lantern-incidents -- the Historical lantern drawer's
 * Incidents tab (user, 11 Nov 2026; mock-ups 24 h / 30 d / 180 d).
 *
 * Everything that happened to ONE lantern in a window, from what is already
 * stored, each source read by this lantern's keys only:
 *
 *   faults / warnings   the rule engine's own intervals (streetlight_rule_events,
 *                       identity index) -- the same query and taxonomy as
 *                       lanternRuleTimeline, so the tab and the Status Timeline
 *                       can never disagree; R10 under-voltage is included here
 *                       as a warning
 *   group power loss    the blackout groups it was a member of
 *                       (loadBlackoutGroupsBetween, cached group history)
 *   late power ON       the nights the morning summary judged it late
 *                       (night_late_power_on) -- never re-judged here: that is
 *                       minutes of disk per evening (10 Nov)
 *   tickets             maintenance tickets for it, or a street ticket listing it
 *   field reports       its lantern_field_reports
 *   nights              one stored outcome per night (night_operation_lantern_daily),
 *                       for the calendar of the longer ranges
 *
 * Query: identities (comma-separated aliases of one lantern), from, to (ISO).
 * The window may be up to MAX_DAYS; exact start/end times exist from
 * EVENTS_FROM, the per-night outcome from NIGHTS_FROM.
 */
import sequelize from '../../config/db.js';
import { QueryTypes } from 'sequelize';
import {
  HISTORICAL_V2_FAULT_RULES,
  HISTORICAL_V2_OBSERVED_AT,
  historicalV2StatusForRow,
} from './historical.js';
import { loadBlackoutGroupsBetween } from '../../services/blackoutClusterService.js';
import { readLatePowerOnNights } from '../../services/nightTrendCache.js';

export const MAX_DAYS = 181;
const DAY_MS = 24 * 60 * 60 * 1000;
// What the store holds (measured 11 Nov 2026): rule events from 27 Aug, night
// rows from 17 May. The browser labels older ranges with these.
export const EVENTS_FROM = '2026-08-27';
export const NIGHTS_FROM = '2026-05-17';
// Rule changes a long range crosses, marked on its strip.
export const RULE_CHANGES = Object.freeze([
  { date: '2026-10-21', label: 'Rule engine (workbook) went live' },
  { date: '2026-11-06', label: 'Node faults counted as lantern faults; R17 off' },
]);

const INCIDENT_RULES = [...HISTORICAL_V2_FAULT_RULES, 'R10'];
const SITE_RULES = new Set(['R12', 'R13']);
const VOLTAGE_RULES = new Set(['R10', 'R11', 'R15']);
const NODE_DEGRADED_RULES = new Set(['R05', 'R21', 'R22']);

const upper = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase();

// The section and row a rule's interval is shown under, as on the live map's
// right panel (stateDimensions): device faults, site issues, voltage warnings.
export function incidentKindOf(ruleId) {
  const rule = upper(ruleId);
  if (rule === 'R12') return { kind: 'site', row: 'POWER_LOSS' };
  if (rule === 'R13') return { kind: 'site', row: 'GROUP_POWER_LOSS' };
  if (rule === 'R10') return { kind: 'warning', row: 'UNDER_VOLTAGE' };
  if (VOLTAGE_RULES.has(rule)) return { kind: 'warning', row: 'OVER_VOLTAGE' };
  if (NODE_DEGRADED_RULES.has(rule)) return { kind: 'device', row: 'NODE_DEGRADED' };
  return { kind: 'device', row: 'LANTERN' };
}

const projectEvidence = (evidence) => {
  if (!evidence || typeof evidence !== 'object') return null;
  const registers =
    evidence.evidence && typeof evidence.evidence === 'object' ? evidence.evidence : {};
  const projected = {
    effective_command: registers.effective_command ?? evidence.effective_command ?? null,
    vrms: registers.vrms ?? null,
    irms: registers.irms ?? null,
    power_w: registers.power_w ?? null,
    affected_count: evidence.affected_count ?? null,
  };
  return Object.values(projected).some((value) => value !== null) ? projected : null;
};

// The evening a night's switch-on falls on, 19:00 MYT before the operation
// date's morning (an approximate start for a late power ON card).
const eveningOf = (operationDate) =>
  new Date(Date.parse(`${operationDate}T19:00:00+08:00`) - DAY_MS).toISOString();

const dateKeyMyt = (ms) => new Date(ms + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);

async function ruleIntervals(identities, from, to) {
  const rows = await sequelize.query(
    `
      WITH ordered AS (
        SELECT
          e.id, e.rule_id, e.transition, e.evidence,
          ${HISTORICAL_V2_OBSERVED_AT} AS observed_at,
          -- One active rule per lantern: whatever comes next closes this.
          lead(${HISTORICAL_V2_OBSERVED_AT}) OVER (
            PARTITION BY e.identity_key ORDER BY ${HISTORICAL_V2_OBSERVED_AT}, e.id
          ) AS superseded_at
        FROM streetlight_rule_events e
        WHERE e.identity_key IN (:identities)
          AND ${HISTORICAL_V2_OBSERVED_AT} <= :to
      )
      SELECT * FROM ordered
      WHERE transition = 'ACTIVATED'
        AND rule_id IN (:rules)
        AND coalesce(superseded_at, 'infinity'::timestamptz) > :from
      ORDER BY observed_at ASC
    `,
    { replacements: { identities, from, to, rules: INCIDENT_RULES }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => {
    const { kind, row: section } = incidentKindOf(row.rule_id);
    return {
      id: `rule-${row.id}`,
      source: 'rule',
      kind,
      row: section,
      rule_id: row.rule_id,
      // The Historical map's own label for the pin (LANTERN_FAULT, ...).
      status: historicalV2StatusForRow({ rule_id: row.rule_id }),
      started_at: new Date(row.observed_at).toISOString(),
      ended_at: row.superseded_at ? new Date(row.superseded_at).toISOString() : null,
      evidence: projectEvidence(row.evidence),
    };
  });
}

async function groupIncidents(identities, from, to) {
  const keys = new Set(identities);
  const groups = await loadBlackoutGroupsBetween(from, to);
  const out = [];
  for (const group of groups) {
    const member = (group.members || []).find((entry) => entry.keys.some((key) => keys.has(key)));
    if (!member) continue;
    out.push({
      id: `group-${group.id}`,
      source: 'group',
      kind: 'site',
      row: 'GROUP_POWER_LOSS',
      started_at: new Date(member.cutMs).toISOString(),
      ended_at: group.ended_at || null,
      group: {
        id: group.id,
        name: group.name || null,
        member_count: Number(group.member_count) || group.members.length,
        parlimen: group.parlimen || null,
        streets: group.streets || null,
        started_at: group.started_at,
        ended_at: group.ended_at,
      },
    });
  }
  return out;
}

async function lateIncidents(identities, from, to) {
  const nights = await readLatePowerOnNights({
    identities,
    fromDate: dateKeyMyt(from.getTime()),
    toDate: dateKeyMyt(to.getTime() + DAY_MS),
  });
  return nights
    .map((night) => {
      const startMs = Date.parse(eveningOf(night.date));
      return {
        id: `late-${night.date}`,
        source: 'late',
        kind: 'site',
        row: 'LATE_POWER_ON',
        night: night.date,
        started_at: new Date(startMs).toISOString(),
        // The minutes it came on after its switch-on: the card's own figure.
        late_minutes: Number(night.minutes) || 0,
        ended_at: new Date(startMs + (Number(night.minutes) || 0) * 60 * 1000).toISOString(),
        approximate_start: true,
      };
    })
    .filter(
      (entry) =>
        Date.parse(entry.started_at) <= to.getTime() &&
        Date.parse(entry.ended_at) >= from.getTime(),
    );
}

async function tickets(identities, from, to) {
  const rows = await sequelize.query(
    `
      SELECT t.id, t.status, t.scope, t.rule_id, t.title, t.priority, t.opened_at, t.resolved_at,
             t.resolution, t.resolution_note, t.group_id, c.name AS crew_name
      FROM maintenance_tickets t
      LEFT JOIN maintenance_crews c ON c.id = t.crew_id
      WHERE (upper(t.identity_key) IN (:identities) OR upper(t.lantern_id) IN (:identities)
             OR upper(t.node_id) IN (:identities)
             OR EXISTS (
               SELECT 1 FROM jsonb_array_elements(t.lanterns) AS l(entry)
               WHERE upper(l.entry->>'identity_key') IN (:identities)
                  OR upper(l.entry->>'lantern_id') IN (:identities)
                  OR upper(l.entry->>'node_id') IN (:identities)))
        AND t.opened_at <= :to
        AND (t.resolved_at IS NULL OR t.resolved_at >= :from)
      ORDER BY t.opened_at
    `,
    { replacements: { identities, from, to }, type: QueryTypes.SELECT },
  );
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    scope: row.scope,
    rule_id: row.rule_id,
    title: row.title,
    priority: row.priority,
    crew: row.crew_name || null,
    opened_at: row.opened_at,
    resolved_at: row.resolved_at,
    resolution: row.resolution || null,
    resolution_note: row.resolution_note || null,
    group_id: row.group_id || null,
  }));
}

async function fieldReports(identities, from, to) {
  return sequelize.query(
    `
      SELECT id, problem_type, status, note, reported_by_name,
             coalesce(found_at, created_at) AS opened_at, closed_at, closed_by_name, close_note
      FROM lantern_field_reports
      WHERE upper(identity_key) IN (:identities)
        AND coalesce(found_at, created_at) <= :to
        AND (closed_at IS NULL OR closed_at >= :from)
      ORDER BY coalesce(found_at, created_at)
    `,
    { replacements: { identities, from, to }, type: QueryTypes.SELECT },
  );
}

async function nights(identities, from, to) {
  return sequelize.query(
    `
      SELECT operation_date::text AS date, worst_state,
             coalesce(night_outcome_rule_id, active_rule_id) AS rule_id,
             heartbeat_count
      FROM night_operation_lantern_daily
      WHERE operation_date BETWEEN :fromDate AND :toDate
        AND identity_key IN (:identities)
      ORDER BY operation_date
    `,
    {
      replacements: {
        identities,
        fromDate: dateKeyMyt(from.getTime()),
        toDate: dateKeyMyt(to.getTime()),
      },
      type: QueryTypes.SELECT,
    },
  );
}

/*
 * Fault periods of one kind less than MERGE_GAP_MS (60 min) apart are one incident: a
 * lamp hovering on the lit line raises and clears every few minutes (77C1:
 * 30 periods in one night of 10 Nov), and thirty cards for one bad night say
 * nothing. The merged incident keeps the first start, the last end, how many
 * periods it took (`episodes`) and the latest reading.
 */
export const MERGE_GAP_MS = 60 * 60 * 1000;
export function mergeRulePeriods(periods = []) {
  const byRow = new Map();
  for (const period of [...periods].sort(
    (a, b) => Date.parse(a.started_at) - Date.parse(b.started_at),
  )) {
    const list = byRow.get(period.row) || [];
    const last = list[list.length - 1];
    const lastEnd = last ? (last.ended_at ? Date.parse(last.ended_at) : Infinity) : -Infinity;
    if (last && Date.parse(period.started_at) - lastEnd <= MERGE_GAP_MS) {
      last.episodes += 1;
      if (!last.rule_ids.includes(period.rule_id)) last.rule_ids.push(period.rule_id);
      const end = period.ended_at ? Date.parse(period.ended_at) : Infinity;
      if (end > lastEnd) last.ended_at = period.ended_at;
      last.evidence = period.evidence || last.evidence;
    } else {
      list.push({ ...period, episodes: 1, rule_ids: [period.rule_id] });
    }
    byRow.set(period.row, list);
  }
  return [...byRow.values()].flat();
}

// Each source on its own: one failing leaves the others, and says which.
const settled = (promise, label, unavailable) =>
  promise.catch((error) => {
    console.warn(`[lantern-incidents] ${label} unavailable:`, error.message);
    unavailable.push(label);
    return [];
  });

export async function buildLanternIncidents({ identities, from, to }) {
  const unavailable = [];
  const [rules, groups, late, ticketRows, reports, nightRows] = await Promise.all([
    settled(ruleIntervals(identities, from, to), 'faults', unavailable),
    settled(groupIncidents(identities, from, to), 'groups', unavailable),
    settled(lateIncidents(identities, from, to), 'late power ON', unavailable),
    settled(tickets(identities, from, to), 'tickets', unavailable),
    settled(fieldReports(identities, from, to), 'field reports', unavailable),
    settled(nights(identities, from, to), 'nights', unavailable),
  ]);
  // A ticket names the rule it was opened for: hang it on that rule's
  // incident whose span it overlaps.
  const incidents = [...mergeRulePeriods(rules), ...groups, ...late].sort(
    (a, b) => Date.parse(b.started_at) - Date.parse(a.started_at),
  );
  for (const incident of incidents) {
    if (incident.source !== 'rule') continue;
    const startMs = Date.parse(incident.started_at);
    const endMs = incident.ended_at ? Date.parse(incident.ended_at) : Infinity;
    const ticket = ticketRows.find(
      (row) =>
        incident.rule_ids.map(upper).includes(upper(row.rule_id)) &&
        Date.parse(row.opened_at) <= endMs &&
        (!row.resolved_at || Date.parse(row.resolved_at) >= startMs),
    );
    if (ticket) incident.ticket_id = ticket.id;
  }
  return {
    identities,
    window: { from: from.toISOString(), to: to.toISOString() },
    data_from: { events: EVENTS_FROM, nights: NIGHTS_FROM },
    rule_changes: RULE_CHANGES,
    incidents,
    tickets: ticketRows,
    field_reports: reports,
    nights: nightRows,
    unavailable,
  };
}

export async function lanternIncidents(req, res, next) {
  try {
    const query = req.query || {};
    const identities = [
      ...new Set(
        String(query.identities || query.identity || '')
          .split(',')
          .map(upper)
          .filter(Boolean),
      ),
    ];
    if (!identities.length) {
      return res.status(400).json({ error: 'identities (comma-separated) is required' });
    }
    const from = new Date(Date.parse(String(query.from ?? '')));
    const to = new Date(Date.parse(String(query.to ?? '')));
    if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || to <= from) {
      return res.status(400).json({ error: 'from and to must be ISO instants with to after from' });
    }
    if (to.getTime() - from.getTime() > MAX_DAYS * DAY_MS) {
      return res.status(400).json({ error: `window must be at most ${MAX_DAYS} days` });
    }
    res.set('Cache-Control', 'private, max-age=60');
    return res.json(await buildLanternIncidents({ identities, from, to }));
  } catch (error) {
    return next(error);
  }
}
