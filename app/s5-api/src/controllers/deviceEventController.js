// src/controllers/deviceEventController.js
import { Op } from 'sequelize';
import DeviceEvent from '../models/DeviceEvent.js';
import { deviceEventToNotification } from '../services/deviceEventService.js';

function clampInt(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

function validDate(value) {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function buildWhere(query = {}) {
  const where = {};

  for (const field of [
    'type',
    'event_code',
    'event_name',
    'severity',
    'state',
    'source',
    'eui64',
    'otbr_id',
  ]) {
    if (query[field]) where[field] = String(query[field]).trim();
  }

  const from = validDate(query.date_from || query.from);
  const to = validDate(query.date_to || query.to);
  if (from || to) {
    where.createdAt = {};
    if (from) where.createdAt[Op.gte] = from;
    if (to) where.createdAt[Op.lte] = to;
  }

  return where;
}

export async function listDeviceEvents(req, res, next) {
  try {
    const limit = clampInt(req.query.limit, 100, 1, 500);
    const page = clampInt(req.query.page, 1, 1, 1000000);
    const offset =
      req.query.offset !== undefined
        ? clampInt(req.query.offset, 0, 0, 1000000)
        : (page - 1) * limit;
    const where = buildWhere(req.query);

    const { rows, count } = await DeviceEvent.findAndCountAll({
      where,
      order: [['createdAt', 'DESC']],
      limit,
      offset,
    });

    res.json({
      success: true,
      items: rows.map(deviceEventToNotification),
      total: count,
    });
  } catch (err) {
    next(err);
  }
}

export async function getDeviceEvent(req, res, next) {
  try {
    const row = await DeviceEvent.findByPk(req.params.id);
    if (!row) return res.status(404).json({ error: 'Event not found' });
    return res.json(deviceEventToNotification(row));
  } catch (err) {
    return next(err);
  }
}
