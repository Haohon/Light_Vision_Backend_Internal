import { Router } from 'express';
import {
  listMaintenanceReports,
  updateMaintenanceActionNote,
} from '../controllers/maintenanceController.js';
import {
  addCrewMember,
  addTicketNote,
  assignTicket,
  createCrew,
  createTicket,
  getTicket,
  holdTicket,
  listCrews,
  listTickets,
  removeCrew,
  removeCrewMember,
  reopenTicket,
  resolveTicket,
  resumeTicket,
  returnTicketToTodo,
  runSyncNow,
  startTicket,
  updateCrew,
  updateCrewMember,
  updateTicket,
} from '../controllers/maintenanceTicketController.js';
import { requireAccountPermission, resolveAccountUser } from '../middleware/accountAccess.js';

const r = Router();

// Legacy v1 maintenance reports (the old `tickets` table).
r.get('/reports', listMaintenanceReports);
r.patch('/reports/:id/action-note', updateMaintenanceActionNote);

// Maintenance tickets and field crews. Reading needs maintenance.view; every
// change needs maintenance.manage (administrators, managers, operators).
const view = requireAccountPermission('maintenance.view');
const manage = requireAccountPermission('maintenance.manage');

r.use(['/tickets', '/crews', '/sync'], resolveAccountUser);

r.get('/tickets', view, listTickets);
r.get('/tickets/:id', view, getTicket);
r.post('/tickets', manage, createTicket);
r.patch('/tickets/:id', manage, updateTicket);
r.patch('/tickets/:id/assign', manage, assignTicket);
r.post('/tickets/:id/start', manage, startTicket);
r.post('/tickets/:id/todo', manage, returnTicketToTodo);
r.post('/tickets/:id/hold', manage, holdTicket);
r.post('/tickets/:id/resume', manage, resumeTicket);
r.post('/tickets/:id/resolve', manage, resolveTicket);
r.post('/tickets/:id/reopen', manage, reopenTicket);
r.post('/tickets/:id/notes', manage, addTicketNote);
r.post('/sync', manage, runSyncNow);

r.get('/crews', view, listCrews);
r.post('/crews', manage, createCrew);
r.patch('/crews/:id', manage, updateCrew);
r.delete('/crews/:id', manage, removeCrew);
r.post('/crews/:id/members', manage, addCrewMember);
r.patch('/crews/:id/members/:memberId', manage, updateCrewMember);
r.delete('/crews/:id/members/:memberId', manage, removeCrewMember);

export default r;
