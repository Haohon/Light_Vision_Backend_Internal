import { Op } from 'sequelize';
import MaintenanceCrew from '../models/MaintenanceCrew.js';
import MaintenanceCrewMember from '../models/MaintenanceCrewMember.js';
import MaintenanceTicket from '../models/MaintenanceTicket.js';
import MaintenanceTicketEvent from '../models/MaintenanceTicketEvent.js';
import {
  OPEN_STATUSES,
  addTicketEvent,
  lookupLanternPlaces,
  runMaintenanceTicketSync,
} from '../services/maintenanceTicketService.js';
import { faultCheckSummary, loadLanternStates } from '../services/lanternStateService.js';

/*
 * Maintenance tickets and field crews (see MaintenanceTicket for what the
 * board is). Reading needs maintenance.view; every change needs
 * maintenance.manage, and the signed-in account is recorded as the actor.
 */

const PRIORITIES = new Set(['P1', 'P2', 'P3']);
const RESOLVE_OUTCOMES = new Set(['repaired', 'no_fault_found', 'duplicate', 'cancelled']);
const HOLD_REASONS = new Set([
  'ACCESS_RESTRICTED',
  'UTILITY_COORDINATION',
  'PARTS_AWAITING',
  'SAFETY_HAZARD',
  'WEATHER_DELAY',
  'APPROVAL_PENDING',
  'OTHER',
]);
const CREW_COLORS = new Set([
  'sky',
  'violet',
  'emerald',
  'amber',
  'rose',
  'teal',
  'indigo',
  'orange',
]);
const DEFAULT_RESOLVED_DAYS = 7;
const MAX_RESOLVED_DAYS = 90;

const text = (value, maxLength = 255) => {
  const trimmed = String(value ?? '').trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
};
const actorName = (user) => user?.display_name || user?.username || 'Unknown user';
const actor = (req) => ({
  actorName: actorName(req.accountUser),
  actorId: req.accountUser?.id ? String(req.accountUser.id) : null,
});
const idParam = (value) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}
function sendError(res, next, error) {
  if (error?.status) return res.status(error.status).json({ error: error.message });
  return next(error);
}

async function loadCrewIndex() {
  const [crews, members] = await Promise.all([
    MaintenanceCrew.findAll({ raw: true }),
    MaintenanceCrewMember.findAll({ raw: true }),
  ]);
  // Each lantern's stored state, for its fault's check record. A ticket is
  // still served without it.
  const states = await loadLanternStates().catch(() => new Map());
  return {
    crews: new Map(crews.map((crew) => [crew.id, crew])),
    members: new Map(members.map((member) => [member.id, member])),
    states,
  };
}

// The lantern's open fault as last tested (lanternStateService): its
// freshness, last confirmation, and nights gone unchecked.
const faultCheckOf = (row, index) => {
  if (row.scope === 'street' || !row.identity_key || !index.states) return null;
  return faultCheckSummary(index.states.get(String(row.identity_key).trim().toUpperCase()) || null);
};

const memberJson = (member) => ({
  id: member.id,
  crew_id: member.crew_id,
  name: member.name,
  role: member.role,
  phone: member.phone,
  active: member.active,
});

export function serializeTicket(ticket, index) {
  const row = typeof ticket.toJSON === 'function' ? ticket.toJSON() : ticket;
  const crew = row.crew_id ? index.crews.get(row.crew_id) : null;
  const memberIds = Array.isArray(row.member_ids) ? row.member_ids : [];
  return {
    id: row.id,
    ticket_no: `MT-${String(row.id).padStart(5, '0')}`,
    status: row.status,
    source: row.source,
    scope: row.scope,
    category: row.category,
    rule_id: row.rule_id,
    title: row.title,
    description: row.description,
    priority: row.priority,
    identity_key: row.identity_key,
    node_id: row.node_id,
    lantern_id: row.lantern_id,
    group_id: row.group_id,
    parlimen: row.parlimen,
    lat: row.lat,
    lng: row.lng,
    lanterns: Array.isArray(row.lanterns) ? row.lanterns : [],
    crew: crew ? { id: crew.id, name: crew.name, color: crew.color, active: crew.active } : null,
    members: memberIds
      .map((id) => index.members.get(id))
      .filter(Boolean)
      .map(memberJson),
    hold_reason: row.hold_reason,
    hold_note: row.hold_note,
    resolution: row.resolution,
    resolution_note: row.resolution_note,
    opened_at: row.opened_at,
    fault_last_seen_at: row.fault_last_seen_at,
    fault_check: faultCheckOf(row, index),
    last_reading_at: row.last_reading_at,
    started_at: row.started_at,
    held_at: row.held_at,
    resolved_at: row.resolved_at,
    resolved_by_name: row.resolved_by_name,
    created_by_name: row.created_by_name,
    incident_ref: row.incident_ref,
    created_at: row.created_at || row.createdAt,
    updated_at: row.updated_at || row.updatedAt,
  };
}

const countStatuses = (tickets) =>
  tickets.reduce(
    (counts, ticket) => {
      counts[ticket.status] = (counts[ticket.status] || 0) + 1;
      return counts;
    },
    { todo: 0, in_progress: 0, on_hold: 0, resolved: 0 },
  );

// GET /api/maintenance/tickets?resolved_days=7
// Every open ticket, plus the ones resolved in the last N days. Nothing drops
// off the board while it is open.
export async function listTickets(req, res, next) {
  try {
    const days = Math.min(
      MAX_RESOLVED_DAYS,
      Math.max(1, Number.parseInt(req.query.resolved_days, 10) || DEFAULT_RESOLVED_DAYS),
    );
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    const [rows, index] = await Promise.all([
      MaintenanceTicket.findAll({
        where: {
          [Op.or]: [
            { status: { [Op.in]: OPEN_STATUSES } },
            { status: 'resolved', resolved_at: { [Op.gte]: since } },
          ],
        },
        order: [['opened_at', 'ASC']],
      }),
      loadCrewIndex(),
    ]);
    const tickets = rows.map((row) => serializeTicket(row, index));
    return res.json({
      tickets,
      counts: countStatuses(tickets),
      resolved_days: days,
      generated_at: new Date().toISOString(),
    });
  } catch (error) {
    return next(error);
  }
}

async function findTicket(id) {
  const ticket = id ? await MaintenanceTicket.findByPk(id) : null;
  if (!ticket) throw httpError(404, 'Ticket not found');
  return ticket;
}

async function ticketWithHistory(ticket) {
  const [index, events] = await Promise.all([
    loadCrewIndex(),
    MaintenanceTicketEvent.findAll({
      where: { ticket_id: ticket.id },
      order: [
        ['created_at', 'ASC'],
        ['id', 'ASC'],
      ],
      raw: true,
    }),
  ]);
  return {
    ticket: serializeTicket(ticket, index),
    events: events.map((event) => ({
      id: event.id,
      type: event.type,
      actor_name: event.actor_name,
      note: event.note,
      data: event.data,
      created_at: event.created_at || event.createdAt,
    })),
  };
}

// GET /api/maintenance/tickets/:id
export async function getTicket(req, res, next) {
  try {
    return res.json(await ticketWithHistory(await findTicket(idParam(req.params.id))));
  } catch (error) {
    return sendError(res, next, error);
  }
}

async function validateAssignment(crewId, memberIds) {
  if (crewId === null || crewId === undefined || crewId === '')
    return { crew: null, memberIds: [] };
  const crew = await MaintenanceCrew.findByPk(Number(crewId));
  if (!crew || !crew.active) throw httpError(400, 'That crew does not exist or has been removed');
  const ids = [
    ...new Set((Array.isArray(memberIds) ? memberIds : []).map(Number).filter(Number.isInteger)),
  ];
  if (!ids.length) return { crew, memberIds: [] };
  const members = await MaintenanceCrewMember.findAll({
    where: { id: { [Op.in]: ids }, crew_id: crew.id, active: true },
    raw: true,
  });
  if (members.length !== ids.length)
    throw httpError(400, 'Every assigned person must be an active member of the crew');
  return { crew, memberIds: ids, members };
}

// POST /api/maintenance/tickets  -- a ticket raised by an operator
export async function createTicket(req, res, next) {
  try {
    const body = req.body || {};
    const title = text(body.title, 200);
    if (!title) throw httpError(400, 'A short description of the problem is required');
    const priority = PRIORITIES.has(body.priority) ? body.priority : 'P2';
    const lanternRef = text(body.lantern ?? body.node_id ?? body.asset_id, 120);
    const places = lanternRef ? await lookupLanternPlaces([lanternRef]) : new Map();
    const place = lanternRef ? places.get(lanternRef.toUpperCase()) || null : null;
    const { crew, memberIds } = await validateAssignment(body.crew_id, body.member_ids);
    const now = new Date();
    const ticket = await MaintenanceTicket.create({
      status: 'todo',
      source: 'manual',
      scope: lanternRef ? 'lantern' : 'street',
      category: 'other',
      title,
      description: text(body.description ?? body.notes, 4000),
      priority,
      identity_key: lanternRef ? lanternRef.toUpperCase() : null,
      node_id: place?.node_id || lanternRef || null,
      lantern_id: place?.lantern_id || null,
      group_id: text(body.group_id, 120) || place?.group_id || null,
      parlimen: text(body.parlimen, 120) || place?.parlimen || null,
      lat: Number.isFinite(Number(place?.lat)) ? Number(place.lat) : null,
      lng: Number.isFinite(Number(place?.lng)) ? Number(place.lng) : null,
      crew_id: crew?.id || null,
      member_ids: memberIds,
      opened_at: now,
      created_by_name: actorName(req.accountUser),
      incident_ref: text(body.incident_ref ?? body.incident_id, 120),
    });
    await addTicketEvent(ticket.id, 'created', {
      ...actor(req),
      note: `Raised by ${actorName(req.accountUser)}${crew ? `, assigned to ${crew.name}` : ''}.`,
    });
    return res.status(201).json(await ticketWithHistory(ticket));
  } catch (error) {
    return sendError(res, next, error);
  }
}

// PATCH /api/maintenance/tickets/:id  -- title, description, priority
export async function updateTicket(req, res, next) {
  try {
    const ticket = await findTicket(idParam(req.params.id));
    const body = req.body || {};
    const changes = {};
    const notes = [];
    if (body.priority !== undefined) {
      if (!PRIORITIES.has(body.priority)) throw httpError(400, 'Priority must be P1, P2 or P3');
      if (body.priority !== ticket.priority) {
        changes.priority = body.priority;
        notes.push(`priority ${ticket.priority} → ${body.priority}`);
      }
    }
    if (body.title !== undefined && ticket.source === 'manual') {
      const title = text(body.title, 200);
      if (!title) throw httpError(400, 'The title cannot be empty');
      if (title !== ticket.title) {
        changes.title = title;
        notes.push('title');
      }
    }
    if (body.description !== undefined) {
      const description = text(body.description, 4000);
      if (description !== ticket.description) {
        changes.description = description;
        notes.push('description');
      }
    }
    if (Object.keys(changes).length) {
      await ticket.update(changes);
      await addTicketEvent(ticket.id, 'edited', {
        ...actor(req),
        note: `Changed ${notes.join(', ')}.`,
      });
    }
    return res.json(await ticketWithHistory(ticket));
  } catch (error) {
    return sendError(res, next, error);
  }
}

// PATCH /api/maintenance/tickets/:id/assign  { crew_id, member_ids }
export async function assignTicket(req, res, next) {
  try {
    const ticket = await findTicket(idParam(req.params.id));
    const {
      crew,
      memberIds,
      members = [],
    } = await validateAssignment(req.body?.crew_id, req.body?.member_ids);
    await ticket.update({ crew_id: crew?.id || null, member_ids: memberIds });
    const people = members.map((member) => member.name).join(', ');
    await addTicketEvent(ticket.id, 'assigned', {
      ...actor(req),
      note: crew
        ? `Assigned to ${crew.name}${people ? ` (${people})` : ''}.`
        : 'Crew assignment removed.',
      data: { crew_id: crew?.id || null, member_ids: memberIds },
    });
    return res.json(await ticketWithHistory(ticket));
  } catch (error) {
    return sendError(res, next, error);
  }
}

const STATUS_WORDS = {
  todo: 'in To-do',
  in_progress: 'in progress',
  on_hold: 'on hold',
  resolved: 'resolved',
};

function requireStatus(ticket, allowed, action) {
  if (!allowed.includes(ticket.status)) {
    throw httpError(
      409,
      `This ticket is ${STATUS_WORDS[ticket.status] || ticket.status}, so it cannot be ${action}`,
    );
  }
}

// POST /api/maintenance/tickets/:id/start
export async function startTicket(req, res, next) {
  try {
    const ticket = await findTicket(idParam(req.params.id));
    requireStatus(ticket, ['todo', 'on_hold'], 'started');
    await ticket.update({
      status: 'in_progress',
      started_at: ticket.started_at || new Date(),
      held_at: null,
      hold_reason: null,
      hold_note: null,
    });
    await addTicketEvent(ticket.id, 'started', {
      ...actor(req),
      note: text(req.body?.note, 2000) || 'Work started.',
    });
    return res.json(await ticketWithHistory(ticket));
  } catch (error) {
    return sendError(res, next, error);
  }
}

// POST /api/maintenance/tickets/:id/todo  -- back to the To-do column
export async function returnTicketToTodo(req, res, next) {
  try {
    const ticket = await findTicket(idParam(req.params.id));
    requireStatus(ticket, ['in_progress', 'on_hold'], 'moved back to To-do');
    await ticket.update({ status: 'todo', held_at: null, hold_reason: null, hold_note: null });
    await addTicketEvent(ticket.id, 'returned', {
      ...actor(req),
      note: text(req.body?.note, 2000) || 'Moved back to To-do.',
    });
    return res.json(await ticketWithHistory(ticket));
  } catch (error) {
    return sendError(res, next, error);
  }
}

// POST /api/maintenance/tickets/:id/hold  { reason, note }
export async function holdTicket(req, res, next) {
  try {
    const ticket = await findTicket(idParam(req.params.id));
    requireStatus(ticket, ['todo', 'in_progress'], 'put on hold');
    const reason = HOLD_REASONS.has(req.body?.reason) ? req.body.reason : null;
    if (!reason) throw httpError(400, 'Choose why the work is on hold');
    const note = text(req.body?.note, 2000);
    await ticket.update({
      status: 'on_hold',
      held_at: new Date(),
      hold_reason: reason,
      hold_note: note,
    });
    await addTicketEvent(ticket.id, 'held', {
      ...actor(req),
      note: note || null,
      data: { reason },
    });
    return res.json(await ticketWithHistory(ticket));
  } catch (error) {
    return sendError(res, next, error);
  }
}

// POST /api/maintenance/tickets/:id/resume
export async function resumeTicket(req, res, next) {
  try {
    const ticket = await findTicket(idParam(req.params.id));
    requireStatus(ticket, ['on_hold'], 'resumed');
    await ticket.update({
      status: 'in_progress',
      started_at: ticket.started_at || new Date(),
      held_at: null,
      hold_reason: null,
      hold_note: null,
    });
    await addTicketEvent(ticket.id, 'resumed', {
      ...actor(req),
      note: text(req.body?.note, 2000) || 'Work resumed.',
    });
    return res.json(await ticketWithHistory(ticket));
  } catch (error) {
    return sendError(res, next, error);
  }
}

// POST /api/maintenance/tickets/:id/resolve  { outcome, note }
export async function resolveTicket(req, res, next) {
  try {
    const ticket = await findTicket(idParam(req.params.id));
    requireStatus(ticket, OPEN_STATUSES, 'resolved');
    const outcome = RESOLVE_OUTCOMES.has(req.body?.outcome) ? req.body.outcome : null;
    if (!outcome) throw httpError(400, 'Choose how the work ended');
    const note = text(req.body?.note, 4000);
    await ticket.update({
      status: 'resolved',
      resolution: outcome,
      resolution_note: note,
      resolved_at: new Date(),
      resolved_by_name: actorName(req.accountUser),
      held_at: null,
    });
    const watch =
      ticket.source === 'auto' && (outcome === 'repaired' || outcome === 'no_fault_found')
        ? ' If a later reading still shows the fault, the ticket reopens by itself.'
        : '';
    await addTicketEvent(ticket.id, 'resolved', {
      ...actor(req),
      note: `${note || 'Closed.'}${watch}`,
      data: { outcome },
    });
    return res.json(await ticketWithHistory(ticket));
  } catch (error) {
    return sendError(res, next, error);
  }
}

// POST /api/maintenance/tickets/:id/reopen  { note }
export async function reopenTicket(req, res, next) {
  try {
    const ticket = await findTicket(idParam(req.params.id));
    requireStatus(ticket, ['resolved'], 'reopened');
    if (ticket.dedupe_key) {
      const other = await MaintenanceTicket.findOne({
        where: {
          dedupe_key: ticket.dedupe_key,
          status: { [Op.in]: OPEN_STATUSES },
          id: { [Op.ne]: ticket.id },
        },
      });
      if (other)
        throw httpError(
          409,
          `MT-${String(other.id).padStart(5, '0')} is already open for this problem`,
        );
    }
    await ticket.update({
      status: 'todo',
      resolution: null,
      resolution_note: null,
      resolved_at: null,
      resolved_by_name: null,
    });
    await addTicketEvent(ticket.id, 'reopened', {
      ...actor(req),
      note: text(req.body?.note, 2000) || 'Reopened.',
    });
    return res.json(await ticketWithHistory(ticket));
  } catch (error) {
    return sendError(res, next, error);
  }
}

// POST /api/maintenance/tickets/:id/notes  { note }
export async function addTicketNote(req, res, next) {
  try {
    const ticket = await findTicket(idParam(req.params.id));
    const note = text(req.body?.note, 4000);
    if (!note) throw httpError(400, 'The note is empty');
    await addTicketEvent(ticket.id, 'note', { ...actor(req), note });
    return res.json(await ticketWithHistory(ticket));
  } catch (error) {
    return sendError(res, next, error);
  }
}

// POST /api/maintenance/sync  -- run the automatic ticket job now
export async function runSyncNow(req, res, next) {
  try {
    return res.json(await runMaintenanceTicketSync());
  } catch (error) {
    return next(error);
  }
}

/* ---------- Crews ---------- */

async function crewsWithMembers() {
  const [crews, members, openCounts] = await Promise.all([
    MaintenanceCrew.findAll({ where: { active: true }, order: [['name', 'ASC']], raw: true }),
    MaintenanceCrewMember.findAll({ where: { active: true }, order: [['name', 'ASC']], raw: true }),
    MaintenanceTicket.findAll({
      attributes: ['crew_id', [MaintenanceTicket.sequelize.fn('count', '*'), 'open']],
      where: { status: { [Op.in]: OPEN_STATUSES }, crew_id: { [Op.ne]: null } },
      group: ['crew_id'],
      raw: true,
    }),
  ]);
  const open = new Map(openCounts.map((row) => [row.crew_id, Number(row.open) || 0]));
  return crews.map((crew) => ({
    id: crew.id,
    name: crew.name,
    description: crew.description,
    color: crew.color,
    created_by_name: crew.created_by_name,
    created_at: crew.createdAt || crew.created_at,
    open_tickets: open.get(crew.id) || 0,
    members: members.filter((member) => member.crew_id === crew.id).map(memberJson),
  }));
}

// GET /api/maintenance/crews
export async function listCrews(req, res, next) {
  try {
    return res.json({ crews: await crewsWithMembers() });
  } catch (error) {
    return next(error);
  }
}

async function assertUniqueCrewName(name, exceptId = null) {
  const clash = await MaintenanceCrew.findOne({
    where: {
      active: true,
      ...(exceptId ? { id: { [Op.ne]: exceptId } } : {}),
      [Op.and]: [
        MaintenanceCrew.sequelize.where(
          MaintenanceCrew.sequelize.fn('lower', MaintenanceCrew.sequelize.col('name')),
          name.toLowerCase(),
        ),
      ],
    },
  });
  if (clash) throw httpError(409, `A crew called "${clash.name}" already exists`);
}

const crewColor = (value) => (CREW_COLORS.has(value) ? value : null);

// POST /api/maintenance/crews  { name, description, color }
export async function createCrew(req, res, next) {
  try {
    const name = text(req.body?.name, 80);
    if (!name) throw httpError(400, 'The crew needs a name');
    await assertUniqueCrewName(name);
    const crew = await MaintenanceCrew.create({
      name,
      description: text(req.body?.description, 1000),
      color: crewColor(req.body?.color) || 'sky',
      created_by_name: actorName(req.accountUser),
    });
    const crews = await crewsWithMembers();
    return res.status(201).json({ crew: crews.find((c) => c.id === crew.id), crews });
  } catch (error) {
    return sendError(res, next, error);
  }
}

async function findCrew(id) {
  const crew = id ? await MaintenanceCrew.findByPk(id) : null;
  if (!crew || !crew.active) throw httpError(404, 'Crew not found');
  return crew;
}

// PATCH /api/maintenance/crews/:id  { name, description, color }
export async function updateCrew(req, res, next) {
  try {
    const crew = await findCrew(idParam(req.params.id));
    const changes = {};
    if (req.body?.name !== undefined) {
      const name = text(req.body.name, 80);
      if (!name) throw httpError(400, 'The crew needs a name');
      await assertUniqueCrewName(name, crew.id);
      changes.name = name;
    }
    if (req.body?.description !== undefined) changes.description = text(req.body.description, 1000);
    if (req.body?.color !== undefined && crewColor(req.body.color)) changes.color = req.body.color;
    await crew.update(changes);
    return res.json({ crews: await crewsWithMembers() });
  } catch (error) {
    return sendError(res, next, error);
  }
}

// DELETE /api/maintenance/crews/:id  -- deactivates; open tickets are unassigned
export async function removeCrew(req, res, next) {
  try {
    const crew = await findCrew(idParam(req.params.id));
    await crew.update({ active: false });
    await MaintenanceCrewMember.update({ active: false }, { where: { crew_id: crew.id } });
    const open = await MaintenanceTicket.findAll({
      where: { crew_id: crew.id, status: { [Op.in]: OPEN_STATUSES } },
    });
    for (const ticket of open) {
      await ticket.update({ crew_id: null, member_ids: [] });
      await addTicketEvent(ticket.id, 'assigned', {
        ...actor(req),
        note: `Unassigned: the crew ${crew.name} was removed.`,
      });
    }
    return res.json({ crews: await crewsWithMembers(), unassigned: open.length });
  } catch (error) {
    return sendError(res, next, error);
  }
}

// POST /api/maintenance/crews/:id/members  { name, role, phone }
export async function addCrewMember(req, res, next) {
  try {
    const crew = await findCrew(idParam(req.params.id));
    const name = text(req.body?.name, 120);
    if (!name) throw httpError(400, 'The member needs a name');
    await MaintenanceCrewMember.create({
      crew_id: crew.id,
      name,
      role: text(req.body?.role, 60),
      phone: text(req.body?.phone, 40),
    });
    return res.status(201).json({ crews: await crewsWithMembers() });
  } catch (error) {
    return sendError(res, next, error);
  }
}

async function findMember(crewId, memberId) {
  const member = memberId ? await MaintenanceCrewMember.findByPk(memberId) : null;
  if (!member || !member.active || member.crew_id !== crewId)
    throw httpError(404, 'Crew member not found');
  return member;
}

// PATCH /api/maintenance/crews/:id/members/:memberId  { name, role, phone }
export async function updateCrewMember(req, res, next) {
  try {
    const crew = await findCrew(idParam(req.params.id));
    const member = await findMember(crew.id, idParam(req.params.memberId));
    const changes = {};
    if (req.body?.name !== undefined) {
      const name = text(req.body.name, 120);
      if (!name) throw httpError(400, 'The member needs a name');
      changes.name = name;
    }
    if (req.body?.role !== undefined) changes.role = text(req.body.role, 60);
    if (req.body?.phone !== undefined) changes.phone = text(req.body.phone, 40);
    await member.update(changes);
    return res.json({ crews: await crewsWithMembers() });
  } catch (error) {
    return sendError(res, next, error);
  }
}

// DELETE /api/maintenance/crews/:id/members/:memberId  -- deactivates, and
// takes them off open tickets
export async function removeCrewMember(req, res, next) {
  try {
    const crew = await findCrew(idParam(req.params.id));
    const member = await findMember(crew.id, idParam(req.params.memberId));
    await member.update({ active: false });
    const open = await MaintenanceTicket.findAll({
      where: { crew_id: crew.id, status: { [Op.in]: OPEN_STATUSES } },
    });
    for (const ticket of open) {
      const ids = Array.isArray(ticket.member_ids) ? ticket.member_ids : [];
      if (ids.includes(member.id))
        await ticket.update({ member_ids: ids.filter((id) => id !== member.id) });
    }
    return res.json({ crews: await crewsWithMembers() });
  } catch (error) {
    return sendError(res, next, error);
  }
}
