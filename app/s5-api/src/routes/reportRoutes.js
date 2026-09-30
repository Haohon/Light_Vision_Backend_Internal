import { Router } from 'express';
import { generateReport } from '../controllers/reportController.js';
const r = Router();

r.get('/generate', generateReport);
export default r;
