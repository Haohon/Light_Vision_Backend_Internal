import { Router } from 'express';
import {
  createAsset,
  createLanternModel,
  createPole,
  bindLanternToPole,
  bindNodeToLantern,
  getInventoryDashboard,
  listInventory,
  listLanternModels,
  listPoles,
  listSelmosInventory,
  updateLanternModel,
  updateAsset,
  updatePole,
} from '../controllers/inventoryController.js';
const r = Router();

r.get('/dashboard', getInventoryDashboard);
r.get('/selmos', listSelmosInventory);
r.get('/lantern-models', listLanternModels);
r.post('/lantern-models', createLanternModel);
r.patch('/lantern-models/:id', updateLanternModel);
r.get('/poles', listPoles);
r.post('/poles', createPole);
r.patch('/poles/:pole_id', updatePole);
r.post('/poles/:pole_id/lanterns', bindLanternToPole);
r.post('/lanterns/:lantern_id/node', bindNodeToLantern);
r.post('/assets', createAsset);
r.patch('/assets/:id', updateAsset);
r.get('/', listInventory);
export default r;
