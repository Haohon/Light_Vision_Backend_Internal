import { Router } from 'express';
import { lanternOverview } from '../controllers/analyticsController.js';

const r = Router();

/*
|--------------------------------------------------------------------------
| Legacy Lantern Light Overview API
|--------------------------------------------------------------------------
| Legacy endpoint:
|   GET /api/lantern-light-overview
|
| This endpoint is kept for the old / standalone Lantern Light page.
| The canonical Analytics endpoint is:
|   GET /api/analytics/lantern-overview
|--------------------------------------------------------------------------
*/
r.get('/lantern-light-overview', lanternOverview);

export default r;
