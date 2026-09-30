import { Router } from 'express';
import { listTickets } from '../controllers/ticketController.js';
const r = Router();

r.get('/', listTickets);
export default r;

