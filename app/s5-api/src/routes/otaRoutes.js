import { Router } from 'express';
import { getOta, listOta, startOta } from '../controllers/otaController.js';
const r = Router();

r.get('/jobs', listOta);
r.get('/jobs/:id', getOta);
r.get('/', listOta);
r.post('/start', startOta);
export default r;
