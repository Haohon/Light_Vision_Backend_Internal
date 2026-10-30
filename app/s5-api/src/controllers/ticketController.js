import Ticket from '../models/Ticket.js';

export async function listTickets(req, res, next) {
  try {
    const rows = await Ticket.findAll({ order: [['updatedAt', 'DESC']] });
    res.json(rows);
  } catch (e) {
    next(e);
  }
}
