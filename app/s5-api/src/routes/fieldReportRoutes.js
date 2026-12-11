import { Router } from 'express';
import {
  addFieldReportPhoto,
  closeFieldReport,
  createFieldReport,
  getFieldReport,
  getFieldReportPhoto,
  listFieldReports,
  setFieldReportMapVisibility,
  updateFieldReportLifecycle,
} from '../controllers/fieldReportController.js';
import {
  requireAccountPermission,
  requireAnyAccountPermission,
  resolveAccountUser,
} from '../middleware/accountAccess.js';

// Reading needs a signed-in account that can see the map. Adding a report,
// with its photos, needs fieldreports.create (DBKL since 1 Dec 2026) or
// incidents.manage; closing, reviewing or hiding one needs incidents.manage
// (operators, managers, admins -- not viewers or the control-room display).
// The signed-in account is also who the report records as its author.
const canAddReport = requireAnyAccountPermission('incidents.manage', 'fieldreports.create');
const r = Router();

r.use(resolveAccountUser);

r.get('/', requireAccountPermission('map.view'), listFieldReports);
r.get('/:id', requireAccountPermission('map.view'), getFieldReport);
r.get('/:id/photos/:photoId', requireAccountPermission('map.view'), getFieldReportPhoto);
r.post('/', canAddReport, createFieldReport);
r.patch('/:id/close', requireAccountPermission('incidents.manage'), closeFieldReport);
r.patch('/:id/lifecycle', requireAccountPermission('incidents.manage'), updateFieldReportLifecycle);
r.patch(
  '/:id/visibility',
  requireAccountPermission('incidents.manage'),
  setFieldReportMapVisibility,
);
r.post('/:id/photos', canAddReport, addFieldReportPhoto);

export default r;
