import { isDeepStrictEqual } from 'node:util';
import { Op, QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import MaintenanceTicket from '../models/MaintenanceTicket.js';
import MaintenanceTicketEvent from '../models/MaintenanceTicketEvent.js';
import { getRuleStatesByIdentity } from '../controllers/analyticsController.js';
import { holdsLead } from '../runtime/leadership.js';

/*
 * Automatic maintenance tickets, driven by the rule engine.
 *
 * Every two minutes this compares the engine's current faults with the open
 * tickets and:
 *   - opens a ticket for a fault a crew can fix, confirmed on a reading from
 *     the last 48 h (the same window the live map keeps a state for). Lantern
 *     faults get one ticket per lantern; power and supply faults get one per
 *     street, listing its lanterns.
 *   - resolves a ticket when the engine sees its lantern(s) working again
 *     (resolution fault_cleared).
 *   - reopens a ticket the crew closed as repaired or no fault found when a
 *     reading taken after the close still shows the same fault. A ticket
 *     closed as a duplicate or cancelled stays closed for that fault.
 *   - adds and removes lanterns on an open street ticket.
 *
 * Sensor and clock diagnostics (R05, R06, R07, R19) and the under-voltage
 * warning (R10) never open a ticket: nobody is sent out for them, which is
 * also why the live map keeps them out of its issue list.
 *
 * One ticket per rule meaning (user, 22 Oct, the Rule Matrix): a controller
 * that will not switch the lamp on (R17), and the current-sensor faults
 * (R16, R20), are "urgent node replacement" and open tickets of their own.
 * Until then R17 opened none and lamp-not-lighting (R08) tickets were renamed
 * to it, so 421 R08 tickets meant "controller" and 128 R17 lanterns had none.
 * "Lantern" here is the ticket's scope (one per lantern), not the fault.
 */

export const SITE_RULES = Object.freeze(['R11', 'R12', 'R13', 'R15']);
export const LANTERN_RULES = Object.freeze([
  'R04',
  'R08',
  'R09',
  'R14',
  'R16',
  'R17',
  'R18',
  'R20',
]);
const SITE_RULE_SET = new Set(SITE_RULES);
const LANTERN_RULE_SET = new Set(LANTERN_RULES);

// The same plain words as the browser's PROBLEM_NAMES.
export const PROBLEM_TITLES = Object.freeze({
  R04: 'Light on during the day',
  R08: 'Lamp not lighting',
  R09: 'Lamp not lighting when dimmed',
  R11: 'Voltage too high',
  R12: 'No power',
  R13: 'Area blackout',
  R14: 'Pole or equipment problem',
  R15: 'Unstable power (flickering)',
  R16: 'Current sensor problem',
  R17: "Controller won't switch lamp on",
  R18: "Light won't switch off",
  R20: 'Controller and current sensor problem',
});

// The Rule Matrix's Critical faults, and the pole (a safety matter).
const URGENT_RULES = new Set(['R11', 'R12', 'R13', 'R14', 'R16', 'R17', 'R20']);
export const OPEN_STATUSES = Object.freeze(['todo', 'in_progress', 'on_hold']);
const REOPENING_RESOLUTIONS = new Set(['repaired', 'no_fault_found']);
const FINAL_RESOLUTIONS = new Set(['duplicate', 'cancelled']);
const CLEARED_ENGINE_STATUSES = new Set(['NORMAL', 'RESOLVED']);

const EVIDENCE_WINDOW_MS = 48 * 60 * 60 * 1000;
// A first run, or the engine catching up after an outage, must not flood the
// board in one go; the rest follow on the next runs.
const MAX_CREATES_PER_RUN = Math.max(1, Number(process.env.MAINTENANCE_MAX_CREATES_PER_RUN || 150));
const RUN_INTERVAL_MS = Math.max(
  30_000,
  Number(process.env.MAINTENANCE_SYNC_INTERVAL_MS || 120_000),
);
const FIRST_RUN_DELAY_MS = 75_000;
const AUTO_SYNC_ENABLED = !['0', 'false', 'no', 'off'].includes(
  String(process.env.MAINTENANCE_AUTO_TICKETS || 'true')
    .trim()
    .toLowerCase(),
);

export const SYSTEM_ACTOR = 'System';

export function ruleCategory(ruleId) {
  const rule = String(ruleId || '').toUpperCase();
  if (SITE_RULE_SET.has(rule)) return 'site';
  if (LANTERN_RULE_SET.has(rule)) return 'lantern';
  return null;
}

export const problemTitle = (ruleId) =>
  PROBLEM_TITLES[String(ruleId || '').toUpperCase()] || 'Fault reported';

// The ticket's title: its rule's one name. `currentTitle` is unused since the
// R08 relabel went (22 Oct); kept so callers need not change.
export const CONTROLLER_HELD_OFF_TITLE = PROBLEM_TITLES.R17;
// eslint-disable-next-line no-unused-vars
export function problemTitleFor(fault = {}, currentTitle = null) {
  return problemTitle(fault.active_rule_id);
}
export const priorityForRule = (ruleId) =>
  URGENT_RULES.has(String(ruleId || '').toUpperCase()) ? 'P1' : 'P2';

// Epoch ms from a Date, an ISO string or a number (the plan's own times).
const ms = (value) => {
  if (value === null || value === undefined || value === '') return NaN;
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  const parsed = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(parsed) ? parsed : NaN;
};
// A ticket field already holding its new value: times compared as instants,
// lists and objects by content (jsonb keeps keys in an order of its own).
const sameTicketValue = (current, next) => {
  if (current instanceof Date || next instanceof Date) return ms(current) === ms(next);
  if ((current && typeof current === 'object') || (next && typeof next === 'object')) {
    const plain = (value) => JSON.parse(JSON.stringify(value ?? null));
    return isDeepStrictEqual(plain(current), plain(next));
  }
  return (current ?? null) === (next ?? null);
};

// Only the fields of `changes` that differ from the ticket as stored.
export const changedTicketFields = (ticket, changes) =>
  Object.fromEntries(
    Object.entries(changes).filter(
      ([field, value]) =>
        !sameTicketValue(
          typeof ticket?.get === 'function' ? ticket.get(field) : ticket?.[field],
          value,
        ),
    ),
  );

const key = (value) =>
  String(value || '')
    .trim()
    .toUpperCase();

export const lanternTicketKey = (identity) => `lantern:${key(identity)}`;
export const streetTicketKey = (groupId, category = 'site') => `street:${key(groupId)}:${category}`;

// A lamp that would not light (R08/R09 lamp or driver, R17 controller, R20
// current sensor) is repaired only when it is seen lit as told: the Rule
// Matrix's R17 recovery is a verified ON with valid current, and R08 clears
// only above 20 W. A dark daytime reading, a power cut or a night the rules
// could not judge proves nothing. On 22 Oct 13 such tickets closed as "reports
// normally again" on lamps dark all night at 2-19 W, once the fault an older
// ruleset had latched was rebuilt away.
const NOT_LIGHTING_RULES = new Set(['R08', 'R09', 'R17', 'R20']);
const LIT_AS_TOLD_RULES = new Set(['R02', 'R03']);

// Whether the engine says this lantern no longer has the ticket's kind of
// fault. A lantern fault clears only on a normal reading: a power cut hides a
// broken lamp, it does not fix it. A power fault clears as soon as the
// lantern's active fault is anything but a power fault.
// Node degraded (R21 / R22, user 27 Oct): the lamp was seen doing what it was
// told -- lit when told ON, off when told OFF -- and only the node's result
// bit reports a failure, a warning that opens no ticket. That answers a
// ticket for a lamp that would not light, or would not switch off.
const ANSWERED_BY_NODE_DEGRADED = Object.freeze({
  R21: new Set(['R08', 'R09', 'R17', 'R20']),
  R22: new Set(['R04', 'R18']),
});

export function isClearedFor(state, category, ruleId = null) {
  if (!state) return false;
  if (
    state.status === 'ACTIVE' &&
    ANSWERED_BY_NODE_DEGRADED[key(state.active_rule_id)]?.has(key(ruleId))
  )
    return true;
  if (CLEARED_ENGINE_STATUSES.has(String(state.status || '').toUpperCase())) {
    if (NOT_LIGHTING_RULES.has(String(ruleId || '').toUpperCase())) {
      return LIT_AS_TOLD_RULES.has(
        String(state.latest_decision?.primary_rule_id || '').toUpperCase(),
      );
    }
    return true;
  }
  if (category === 'site' && state.status === 'ACTIVE')
    return ruleCategory(state.active_rule_id) !== 'site';
  return false;
}

/*
 * What to do this run. Pure, so the decisions can be tested without a
 * database.
 *
 *   faults:       [{ identity_key, node_id, group_id, active_rule_id, status,
 *                    first_active_at, last_source_timestamp }] -- fresh
 *                 dispatchable faults only (see collectFreshFaults)
 *   openTickets:  open auto tickets
 *   lastClosed:   Map dedupe_key -> that key's newest resolved auto ticket
 *   stateOf:      identity -> rule state (any status), for clearing checks
 */
export function planMaintenanceSync({
  faults = [],
  openTickets = [],
  lastClosed = new Map(),
  stateOf = () => null,
}) {
  const plan = { create: [], update: [], resolve: [], reopen: [] };
  const openByKey = new Map(openTickets.filter((t) => t.dedupe_key).map((t) => [t.dedupe_key, t]));

  // Group this run's faults by ticket key.
  const byKey = new Map();
  for (const fault of faults) {
    const category = ruleCategory(fault.active_rule_id);
    if (!category) continue;
    const identity = key(fault.identity_key);
    const street = key(fault.group_id);
    const ticketKey =
      category === 'site' && street ? streetTicketKey(street) : lanternTicketKey(identity);
    const scope = category === 'site' && street ? 'street' : 'lantern';
    const entry = byKey.get(ticketKey) || {
      key: ticketKey,
      scope,
      category,
      group_id: fault.group_id || null,
      faults: [],
    };
    entry.faults.push({ ...fault, identity_key: identity });
    byKey.set(ticketKey, entry);
  }

  for (const entry of byKey.values()) {
    const lastSeen = Math.max(
      ...entry.faults.map((f) => ms(f.last_source_timestamp)).filter(Number.isFinite),
    );
    const starts = entry.faults
      .map((f) =>
        Number.isFinite(ms(f.first_active_at))
          ? ms(f.first_active_at)
          : ms(f.last_source_timestamp),
      )
      .filter(Number.isFinite);
    const episodeStart = starts.length ? Math.min(...starts) : lastSeen;
    // The most urgent rule names the ticket.
    const lead = [...entry.faults].sort(
      (a, b) =>
        (priorityForRule(a.active_rule_id) === 'P1' ? 0 : 1) -
          (priorityForRule(b.active_rule_id) === 'P1' ? 0 : 1) ||
        ms(a.first_active_at) - ms(b.first_active_at),
    )[0];
    const summary = { ...entry, lead, lastSeen, episodeStart };

    const open = openByKey.get(entry.key);
    if (open) {
      plan.update.push({ ticket: open, ...summary });
      continue;
    }
    const closed = lastClosed.get(entry.key);
    if (!closed) {
      plan.create.push(summary);
      continue;
    }
    const closedAt = ms(closed.resolved_at);
    // Nothing read since the ticket was closed: the engine still shows the
    // fault it latched before, which says nothing about the repair.
    if (Number.isFinite(closedAt) && lastSeen <= closedAt) continue;
    const sameFault = Number.isFinite(closedAt) && episodeStart <= closedAt;
    if (sameFault && REOPENING_RESOLUTIONS.has(closed.resolution)) {
      plan.reopen.push({ ticket: closed, ...summary });
    } else if (sameFault && FINAL_RESOLUTIONS.has(closed.resolution)) {
      // Closed on purpose for this fault; a new fault later opens a new ticket.
    } else {
      plan.create.push(summary);
    }
  }

  // Open tickets with no fresh fault this run: resolve the ones whose
  // lantern(s) the engine now reads as working. A lantern that has gone
  // quiet keeps its ticket open; silence is not a repair.
  for (const ticket of openTickets) {
    if (byKey.has(ticket.dedupe_key)) continue;
    const identities =
      ticket.scope === 'street'
        ? (ticket.lanterns || []).map((l) => key(l.identity_key))
        : [key(ticket.identity_key)];
    const states = identities.map((identity) => stateOf(identity));
    if (
      states.length &&
      states.every((state) => isClearedFor(state, ticket.category, ticket.rule_id))
    ) {
      const clearedAt = Math.max(
        ...states.map((s) => ms(s.last_source_timestamp)).filter(Number.isFinite),
      );
      plan.resolve.push({ ticket, clearedAt: Number.isFinite(clearedAt) ? clearedAt : null });
    }
  }
  return plan;
}

// Fresh dispatchable faults from the engine's rule states.
export function collectFreshFaults(statesByIdentity, nowMs = Date.now()) {
  const faults = [];
  for (const state of statesByIdentity.values()) {
    if (state?.status !== 'ACTIVE' || !ruleCategory(state.active_rule_id)) continue;
    const lastSeen = ms(state.last_source_timestamp);
    if (
      !Number.isFinite(lastSeen) ||
      nowMs - lastSeen > EVIDENCE_WINDOW_MS ||
      lastSeen > nowMs + 10 * 60_000
    )
      continue;
    faults.push(state);
  }
  return faults;
}

// Street, parliament and position for new tickets. SELMOS knows every
// lantern's place; a lantern only the gateway feed knows falls back to its
// devices row: its own parliament, else its gateway's.
export async function lookupLanternPlaces(identities = []) {
  const ids = [...new Set(identities.map(key).filter(Boolean))];
  const places = new Map();
  if (!ids.length) return places;
  const selmosRows = await sequelize.query(
    `
    SELECT upper(node_id) AS k, node_id, lantern_id, street_code AS group_id, parliament AS parlimen, lat, lon AS lng
    FROM selmos_node_statuses
    WHERE node_id IN (:ids)
  `,
    { replacements: { ids }, type: QueryTypes.SELECT },
  );
  for (const row of selmosRows) places.set(row.k, row);
  const missing = ids.filter((id) => !places.has(id));
  if (missing.length) {
    const deviceRows = await sequelize.query(
      `
      SELECT upper(coalesce(nullif(d.node_id, ''), d.eui64)) AS k, d.node_id, d.lantern_id, d.group_id,
        coalesce(nullif(btrim(d.parlimen), ''), o.parlimen) AS parlimen, d.lat, d.lon AS lng
      FROM devices d
      LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
      WHERE upper(d.node_id) IN (:ids) OR upper(d.eui64) IN (:ids)
    `,
      { replacements: { ids: missing }, type: QueryTypes.SELECT },
    );
    for (const row of deviceRows) if (!places.has(row.k)) places.set(row.k, row);
  }
  return places;
}

const toDate = (value) => (Number.isFinite(ms(value)) ? new Date(ms(value)) : null);

function lanternEntries(faults, places) {
  return faults
    .map((fault) => {
      const place = places.get(key(fault.identity_key)) || {};
      return {
        identity_key: key(fault.identity_key),
        node_id: fault.node_id || place.node_id || fault.identity_key,
        lantern_id: place.lantern_id || null,
        rule_id: fault.active_rule_id,
        active: true,
      };
    })
    .sort((a, b) => a.identity_key.localeCompare(b.identity_key));
}

export async function addTicketEvent(
  ticketId,
  type,
  { actorName = SYSTEM_ACTOR, actorId = null, note = null, data = null } = {},
  options = {},
) {
  return MaintenanceTicketEvent.create(
    {
      ticket_id: ticketId,
      type,
      actor_name: actorName,
      actor_id: actorId,
      note,
      data,
    },
    options,
  );
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
const time = (value) => {
  const date = toDate(value);
  return date
    ? date.toLocaleString('en-GB', {
        timeZone: 'Asia/Kuala_Lumpur',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : 'unknown time';
};

let running = false;

export async function runMaintenanceTicketSync({ now = new Date() } = {}) {
  if (running) return { skipped: 'already running' };
  running = true;
  const result = { created: 0, updated: 0, resolved: 0, reopened: 0, deferred: 0 };
  try {
    const statesByIdentity = await getRuleStatesByIdentity();
    const stateOf = (identity) => statesByIdentity.get(key(identity)) || null;
    const faults = collectFreshFaults(statesByIdentity, now.getTime());

    const openTickets = await MaintenanceTicket.findAll({
      where: { source: 'auto', status: { [Op.in]: OPEN_STATUSES } },
    });
    const keys = [
      ...new Set(
        faults.map((fault) => {
          const category = ruleCategory(fault.active_rule_id);
          return category === 'site' && fault.group_id
            ? streetTicketKey(fault.group_id)
            : lanternTicketKey(fault.identity_key);
        }),
      ),
    ];
    const closedRows = keys.length
      ? await sequelize.query(
          `
      SELECT DISTINCT ON (dedupe_key) id, dedupe_key, resolution, resolved_at
      FROM maintenance_tickets
      WHERE source = 'auto' AND status = 'resolved' AND dedupe_key IN (:keys)
      ORDER BY dedupe_key, resolved_at DESC
    `,
          { replacements: { keys }, type: QueryTypes.SELECT },
        )
      : [];
    const lastClosed = new Map(closedRows.map((row) => [row.dedupe_key, row]));

    const plan = planMaintenanceSync({ faults, openTickets, lastClosed, stateOf });

    // Open tickets: refresh evidence, lanterns and the leading fault.
    for (const item of plan.update) {
      const { ticket } = item;
      const changes = {
        fault_last_seen_at: new Date(item.lastSeen),
        last_reading_at: new Date(item.lastSeen),
      };
      if (ticket.scope === 'street') {
        const places = await lookupLanternPlaces(item.faults.map((f) => f.identity_key));
        const current = new Map((ticket.lanterns || []).map((l) => [key(l.identity_key), l]));
        const fresh = lanternEntries(item.faults, places);
        const freshKeys = new Set(fresh.map((l) => l.identity_key));
        const added = fresh.filter((l) => !current.has(l.identity_key));
        // Lanterns stay on the ticket once listed; one that has its power back
        // is marked inactive rather than dropped, so the crew sees the whole job.
        const merged = [
          ...[...current.values()].map((l) => ({
            ...l,
            active:
              freshKeys.has(key(l.identity_key)) || !isClearedFor(stateOf(l.identity_key), 'site'),
          })),
          ...added,
        ].sort((a, b) => key(a.identity_key).localeCompare(key(b.identity_key)));
        changes.lanterns = merged;
        if (added.length) {
          await addTicketEvent(ticket.id, 'lanterns_changed', {
            note: `${plural(added.length, 'more lantern')} on this street now report the same problem: ${added.map((l) => l.node_id).join(', ')}.`,
          });
        }
      } else {
        const title = problemTitleFor(item.lead, ticket.title);
        if (item.lead.active_rule_id !== ticket.rule_id || title !== ticket.title) {
          const toController = item.lead.active_rule_id === 'R17' && ticket.rule_id === 'R08';
          const why = toController
            ? ' The lantern is told to switch on, but its controller does not switch the lamp on. Check the controller, not the lamp.'
            : '';
          await addTicketEvent(ticket.id, 'fault_changed', {
            // Only the rule changed (an R08 ticket already titled as the
            // controller's before 22 Oct): say so, not "X changed to X".
            note:
              title === ticket.title
                ? `Filed under ${item.lead.active_rule_id} "${title}" (was ${ticket.rule_id}): one rule per problem.${why}`
                : `The problem changed from "${ticket.title}" to "${title}".${why}`,
            data: {
              from: ticket.rule_id,
              to: item.lead.active_rule_id,
              from_title: ticket.title,
              to_title: title,
            },
          });
          changes.rule_id = item.lead.active_rule_id;
          changes.title = title;
          changes.priority =
            ticket.priority === 'P1' ? 'P1' : priorityForRule(item.lead.active_rule_id);
        }
      }
      // Only what actually changed (13 Nov). This runs every minute for every
      // open ticket and rewrote each one -- a street's whole lantern list
      // included -- with the values it already had: 11 million rewrites of
      // ~4,800 tickets since 25 Sep, for nothing.
      const update = changedTicketFields(ticket, changes);
      if (Object.keys(update).length) {
        await MaintenanceTicket.update(update, { where: { id: ticket.id } });
        result.updated += 1;
      }
    }

    // New tickets, capped per run.
    const creates = plan.create.slice(0, MAX_CREATES_PER_RUN);
    result.deferred = plan.create.length - creates.length;
    if (creates.length) {
      const places = await lookupLanternPlaces(
        creates.flatMap((item) => item.faults.map((f) => f.identity_key)),
      );
      for (const item of creates) {
        const lead = item.lead;
        const leadPlace = places.get(key(lead.identity_key)) || {};
        const street = item.group_id || lead.group_id || leadPlace.group_id || null;
        const isStreet = item.scope === 'street';
        const lanterns = isStreet ? lanternEntries(item.faults, places) : [];
        try {
          const ticket = await MaintenanceTicket.create({
            status: 'todo',
            source: 'auto',
            scope: item.scope,
            category: item.category,
            rule_id: lead.active_rule_id,
            title: isStreet
              ? `${problemTitle(lead.active_rule_id)} on ${street}`
              : problemTitleFor(lead),
            priority: priorityForRule(lead.active_rule_id),
            dedupe_key: item.key,
            identity_key: isStreet ? null : key(lead.identity_key),
            node_id: isStreet ? null : lead.node_id || leadPlace.node_id || lead.identity_key,
            lantern_id: isStreet ? null : leadPlace.lantern_id || null,
            group_id: street,
            parlimen: leadPlace.parlimen || null,
            lat: Number.isFinite(Number(leadPlace.lat)) ? Number(leadPlace.lat) : null,
            lng: Number.isFinite(Number(leadPlace.lng)) ? Number(leadPlace.lng) : null,
            lanterns,
            opened_at: new Date(item.episodeStart),
            fault_episode_start: new Date(item.episodeStart),
            fault_last_seen_at: new Date(item.lastSeen),
            last_reading_at: new Date(item.lastSeen),
            created_by_name: SYSTEM_ACTOR,
          });
          await addTicketEvent(ticket.id, 'created', {
            note: isStreet
              ? `Opened automatically: ${plural(lanterns.length, 'lantern')} on ${street} report "${problemTitle(lead.active_rule_id)}" (first at ${time(item.episodeStart)}).`
              : `Opened automatically: the rule engine reported "${problemTitleFor(lead)}" at ${time(item.episodeStart)}.`,
            data: { rule_id: lead.active_rule_id },
          });
          result.created += 1;
        } catch (error) {
          // Another run or a manual action opened the same key first.
          if (error?.name !== 'SequelizeUniqueConstraintError') throw error;
        }
      }
    }

    for (const item of plan.reopen) {
      const [count] = await MaintenanceTicket.update(
        {
          status: 'todo',
          resolution: null,
          resolution_note: null,
          resolved_at: null,
          resolved_by_name: null,
          started_at: null,
          held_at: null,
          hold_reason: null,
          hold_note: null,
          fault_last_seen_at: new Date(item.lastSeen),
          last_reading_at: new Date(item.lastSeen),
        },
        { where: { id: item.ticket.id, status: 'resolved' } },
      );
      if (count) {
        await addTicketEvent(item.ticket.id, 'reopened', {
          note: `Reopened automatically: a reading at ${time(item.lastSeen)}, after the ticket was closed, still shows "${problemTitleFor(item.lead, item.ticket.title)}".`,
        });
        result.reopened += 1;
      }
    }

    for (const item of plan.resolve) {
      const [count] = await MaintenanceTicket.update(
        {
          status: 'resolved',
          resolution: 'fault_cleared',
          resolved_at: now,
          resolved_by_name: SYSTEM_ACTOR,
          ...(item.clearedAt ? { last_reading_at: new Date(item.clearedAt) } : {}),
        },
        { where: { id: item.ticket.id, status: { [Op.in]: OPEN_STATUSES } } },
      );
      if (count) {
        await addTicketEvent(item.ticket.id, 'auto_resolved', {
          note:
            item.ticket.scope === 'street'
              ? `Resolved automatically: every lantern on the street reports normally again${item.clearedAt ? ` (latest reading ${time(item.clearedAt)})` : ''}.`
              : `Resolved automatically: the lantern reports normally again${item.clearedAt ? ` (reading at ${time(item.clearedAt)})` : ''}.`,
        });
        result.resolved += 1;
      }
    }

    // Lanterns that went quiet: keep the board's "last reading" current for
    // open tickets that had no fresh fault this run.
    const touched = new Set([...plan.update, ...plan.resolve].map((item) => item.ticket.id));
    for (const ticket of openTickets) {
      if (touched.has(ticket.id) || ticket.scope === 'street') continue;
      const state = stateOf(ticket.identity_key);
      const readingMs = ms(state?.last_source_timestamp);
      if (Number.isFinite(readingMs) && readingMs !== ms(ticket.last_reading_at)) {
        await MaintenanceTicket.update(
          { last_reading_at: new Date(readingMs) },
          { where: { id: ticket.id } },
        );
      }
    }

    if (result.created || result.resolved || result.reopened || result.deferred) {
      console.log(
        `[maintenance-sync] created=${result.created} resolved=${result.resolved} reopened=${result.reopened} ` +
          `updated=${result.updated}${result.deferred ? ` deferred=${result.deferred}` : ''} (fresh faults ${faults.length})`,
      );
    }
    return result;
  } finally {
    running = false;
  }
}

export function startMaintenanceTicketCron() {
  if (!AUTO_SYNC_ENABLED) {
    console.log('[maintenance-sync] automatic tickets disabled by MAINTENANCE_AUTO_TICKETS');
    return;
  }
  // Only the copy holding the lead (runtime/leadership.js): during a handover
  // the stopping copy must not run it beside the one taking over.
  const run = () =>
    (holdsLead() ? runMaintenanceTicketSync() : Promise.resolve()).catch((error) =>
      console.warn('[maintenance-sync] run failed:', error.message),
    );
  setTimeout(() => {
    void run();
    setInterval(() => {
      void run();
    }, RUN_INTERVAL_MS).unref?.();
  }, FIRST_RUN_DELAY_MS).unref?.();
  console.log(
    `[maintenance-sync] automatic tickets every ${Math.round(RUN_INTERVAL_MS / 1000)} s, first run in ${FIRST_RUN_DELAY_MS / 1000} s`,
  );
}
