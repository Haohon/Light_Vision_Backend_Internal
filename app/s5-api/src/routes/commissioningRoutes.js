// s5-api/src/routes/commissioningRoutes.js
import express from 'express';
import {
  getCommissioningCandidates,
  sendCommissioningCommand,
  getCommissionHistoryController,
  pingCommissioning,
} from '../controllers/commissioningController.js';

const router = express.Router();

/**
 * GET /api/commissioning/candidates?otbr_id=xxx
 * Returns Node-FTD devices that are not commissioned yet.
 */
router.get('/candidates', getCommissioningCandidates);

/**
 * POST /api/commissioning/send
 * Body:
 * {
 *   "otbr_id": "otbr-876164",
 *   "list": ["E4B323FFFE876190"]
 * }
 */
router.post('/send', sendCommissioningCommand);

/**
 * GET /api/commissioning/history?otbr_id=&target_id=&status=&limit=&offset=
 */
router.get('/history', getCommissionHistoryController);

/**
 * GET /api/commissioning/ping
 */
router.get('/ping', pingCommissioning);

export default router;
