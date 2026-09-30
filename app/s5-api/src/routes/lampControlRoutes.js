
// File: src/routes/lampRoutes.js
import { Router } from 'express';
import { sendLampControl } from '../controllers/lampControlController.js';

const r = Router();
r.post('/send', sendLampControl);
export default r;
