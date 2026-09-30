// src/routes/deviceEventRoutes.js
import { Router } from 'express';
import { getDeviceEvent, listDeviceEvents } from '../controllers/deviceEventController.js';

const router = Router();

router.get('/', listDeviceEvents);
router.get('/:id', getDeviceEvent);

export default router;
