// file: s5-api/src/routes/profileRoutes.js
import { Router } from 'express';
import { listProfiles, upsertProfile, distributeProfile } from '../controllers/profileController.js';
const r = Router();

r.get('/', listProfiles);
r.post('/', upsertProfile);           // upsert by index
r.post('/:id/distribute', distributeProfile);

export default r;
