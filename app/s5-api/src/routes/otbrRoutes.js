// src/routes/otbrRoutes.js
import { Router } from 'express';
import {
  listOTBR,
  getOTBRById,
  registerOTBR,
  updateOTBR,
  updateDataset,
  updateRuntimeStatus,
  deleteOTBR,
  pingOTBR,
  getLocations,
  pollOtbrHeartbeat,
  pollAllFtdHeartbeatsForOtbr,
} from '../controllers/otbrController.js';

const r = Router();

// Specific routes must stay before "/:id".
r.get('/ping/:ip', pingOTBR);
r.get('/locations', getLocations);

// List all OTBRs.
r.get('/', listOTBR);

// Register / upsert OTBR.
r.post('/', registerOTBR);

// Runtime status update from internal service or manual API.
r.post('/:id/status', updateRuntimeStatus);

// Ask one Node-OTBR to publish its own compact heartbeat.
r.post('/:id/poll-heartbeat', pollOtbrHeartbeat);

// Ask one Node-OTBR to poll all commissioned Node-FTDs in its local registry.
r.post('/:id/poll-ftd-all', pollAllFtdHeartbeatsForOtbr);

// Get single OTBR by otbr_id.
r.get('/:id', getOTBRById);

// Update core fields.
r.patch('/:id', updateOTBR);

// Merge/update dataset blob.
r.post('/:id/dataset', updateDataset);

// Delete by otbr_id.
r.delete(
  '/:id',
  (req, res, next) => {
    console.log('[OTBR ROUTE] DELETE route hit for:', req.params.id);
    next();
  },
  deleteOTBR,
);

export default r;
