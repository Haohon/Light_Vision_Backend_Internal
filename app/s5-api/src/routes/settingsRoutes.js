import { Router } from 'express';
import {
  getAssetLifecycleSettings,
  updateAssetLifecycleSettings,
} from '../controllers/assetLifecycleSettingsController.js';
import { requireAccountPermission, resolveAccountUser } from '../middleware/accountAccess.js';

// Anyone who can see the map can read the periods (the panel and the card
// name them); changing one needs assets.manage (administrators, managers).
const r = Router();

r.use(resolveAccountUser);

r.get('/asset-lifecycle', requireAccountPermission('map.view'), getAssetLifecycleSettings);
r.put('/asset-lifecycle', requireAccountPermission('assets.manage'), updateAssetLifecycleSettings);

export default r;
