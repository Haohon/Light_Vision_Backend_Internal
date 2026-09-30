import { Router } from 'express';
import {
  getStreetlightHealth,
  listStreetlightHealth,
  listStreetlightAreaEpisodes,
  listStreetlightRuleEvents,
  replayStreetlightDecision,
  streetlightHealthSummary,
} from '../controllers/streetlightHealthController.js';

const router = Router();

router.get('/', listStreetlightHealth);
router.get('/summary', streetlightHealthSummary);
router.get('/events', listStreetlightRuleEvents);
router.get('/areas/:groupId/episodes', listStreetlightAreaEpisodes);
router.post('/replay', replayStreetlightDecision);
router.get('/:identityKey/events', listStreetlightRuleEvents);
router.get('/:identityKey', getStreetlightHealth);

export default router;
