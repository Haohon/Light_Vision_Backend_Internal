import { Router } from 'express';
import {
  postRegisterLantern,
  getLanternById,
  getLanternByEui64,
  getLanternList,
  getLanternGPSByEui64, 
} from '../controllers/lanternController.js';

const router = Router();

// List all lantern bindings
router.get('/', getLanternList);

// Get by eui64
router.get('/by-eui64/:eui64', getLanternByEui64);

// Get GPS by eui64
router.get('/:eui64/gps', getLanternGPSByEui64); // <-- NEW ROUTE

// Get by lantern_id (eg. JRB3-01-A)
router.get('/:lantern_id', getLanternById);

// Bind lantern_id → existing FTD (by eui64)
router.post('/register', postRegisterLantern);

export default router;
