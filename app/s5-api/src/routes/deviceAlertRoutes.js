// src/routes/deviceAlertRoutes.js
import { Router } from 'express';
import {
  acknowledgeDeviceAlert,
  createIssueFromDerivedBlackout,
  createIssueFromDeviceAlert,
  getDeviceAlert,
  listBlackoutIncidentEpisodes,
  listBlackoutIncidentGroups,
  listDeviceFaultEpisodes,
  listDeviceFaultHistory,
  listActiveDeviceAlerts,
  listDeviceAlerts,
  resolveDeviceAlert,
} from '../controllers/deviceAlertController.js';

const router = Router();

router.get('/', listDeviceAlerts);
router.get('/active', listActiveDeviceAlerts);
router.get('/blackout-groups', listBlackoutIncidentGroups);
router.get('/blackout-groups/:scopeKey/episodes', listBlackoutIncidentEpisodes);
router.get('/fault-history', listDeviceFaultHistory);
router.get('/fault-history/:identityKey/episodes', listDeviceFaultEpisodes);
router.post('/derived/create-issue', createIssueFromDerivedBlackout);
router.get('/:id', getDeviceAlert);
router.post('/:id/create-issue', createIssueFromDeviceAlert);
router.patch('/:id/ack', acknowledgeDeviceAlert);
router.patch('/:id/resolve', resolveDeviceAlert);

export default router;
