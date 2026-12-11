import { Op } from 'sequelize';
import LanternFieldReportEvent from '../models/LanternFieldReportEvent.js';

/*
 * A field report's history, one row per write (models/LanternFieldReportEvent).
 * The controller builds each row with fieldReportEventRow and saves it in the
 * same transaction as the report, so the history never misses a step the
 * report took.
 */

export const FIELD_REPORT_EVENT_ACTIONS = Object.freeze([
  'reported',
  'installed',
  'extended',
  'decommissioned',
  'updated',
  'restored',
  'replaced',
  'repaired',
  'cancelled',
  'hidden',
  'shown',
]);

const isoOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

// Only what the action changed; null fields are dropped so a row says no more
// than happened.
const compact = (data) => {
  if (!data || typeof data !== 'object') return null;
  const entries = Object.entries(data)
    .map(([key, value]) => [key, value instanceof Date ? isoOrNull(value) : value])
    .filter(([, value]) => value !== null && value !== undefined && value !== '');
  return entries.length ? Object.fromEntries(entries) : null;
};

export function fieldReportEventRow({
  reportId,
  action,
  at = new Date(),
  user = null,
  note = null,
  data = null,
}) {
  if (!FIELD_REPORT_EVENT_ACTIONS.includes(action)) {
    throw new Error(`Unknown field report action: ${action}`);
  }
  return {
    report_id: reportId,
    action,
    at: at instanceof Date ? at : new Date(at),
    by_id: user?.id != null ? String(user.id) : null,
    by_name: user?.display_name || user?.username || null,
    note: note || null,
    data: compact(data),
  };
}

export const recordFieldReportEvent = (row, options = {}) =>
  LanternFieldReportEvent.create(row, options);

export function serializeFieldReportEvent(event) {
  const row = typeof event?.toJSON === 'function' ? event.toJSON() : event;
  return {
    id: row.id,
    action: row.action,
    at: isoOrNull(row.at),
    by_name: row.by_name ?? null,
    note: row.note ?? null,
    data: row.data ?? null,
  };
}

export async function eventsByReport(reportIds) {
  if (!reportIds.length) return new Map();
  const events = await LanternFieldReportEvent.findAll({
    where: { report_id: { [Op.in]: reportIds } },
    order: [
      ['at', 'ASC'],
      ['id', 'ASC'],
    ],
    raw: true,
  });
  const grouped = new Map();
  for (const event of events) {
    if (!grouped.has(event.report_id)) grouped.set(event.report_id, []);
    grouped.get(event.report_id).push(serializeFieldReportEvent(event));
  }
  return grouped;
}
