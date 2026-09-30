import { Router } from 'express';
import {
  redirectQrToInventory,
  resolveQrApi,
} from '../controllers/inventoryController.js';

export const apiQrRoutes = Router();
export const browserQrRoutes = Router();

apiQrRoutes.get('/:qr_code_id', resolveQrApi);
browserQrRoutes.get('/:qr_code_id', redirectQrToInventory);

export default apiQrRoutes;
