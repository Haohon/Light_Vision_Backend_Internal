import { Router } from 'express';
import {
  listMaintenanceReports,
  updateMaintenanceActionNote,
} from '../controllers/maintenanceController.js';

const r = Router();

r.get('/reports', listMaintenanceReports);
r.patch('/reports/:id/action-note', updateMaintenanceActionNote);

export default r;
