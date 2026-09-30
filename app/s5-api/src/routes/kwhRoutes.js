import { Router } from 'express';
import {
  getKwh,
  getNodeKwhReports,
} from '../controllers/kwhController.js';

const r = Router();

// All kWh reports
// GET /api/kwh
// GET /api/kwh?limit=20
// GET /api/kwh?days=30
// GET /api/kwh?node_id=9888E0FFFE7A1DFC
r.get('/', getKwh);

// One node kWh reports
// GET /api/kwh/9888E0FFFE7A1DFC
// GET /api/kwh/9888E0FFFE7A1DFC?days=30
// GET /api/kwh/9888E0FFFE7A1DFC?from=2026-06-09T19:00:00&to=2026-06-10T07:00:00
r.get('/:nodeId', getNodeKwhReports);

export default r;