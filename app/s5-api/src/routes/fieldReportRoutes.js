import { Router } from 'express';
import {
  addFieldReportPhoto,
  closeFieldReport,
  createFieldReport,
  getFieldReport,
  getFieldReportPhoto,
  listFieldReports,
} from '../controllers/fieldReportController.js';
import { requireAccountPermission, resolveAccountUser } from '../middleware/accountAccess.js';

// Reading needs a signed-in account that can see the map; changing a report
// needs incidents.manage (operators, managers, admins -- not viewers or the
// control-room display). The signed-in account is also who the report
// records as its author.
const r = Router();

r.use(resolveAccountUser);

r.get('/', requireAccountPermission('map.view'), listFieldReports);
r.get('/:id', requireAccountPermission('map.view'), getFieldReport);
r.get('/:id/photos/:photoId', requireAccountPermission('map.view'), getFieldReportPhoto);
r.post('/', requireAccountPermission('incidents.manage'), createFieldReport);
r.patch('/:id/close', requireAccountPermission('incidents.manage'), closeFieldReport);
r.post('/:id/photos', requireAccountPermission('incidents.manage'), addFieldReportPhoto);

export default r;
