// src/routes/deviceRoutes.js
import { Router } from 'express';
import {
  listDevices,
  getDevice,
  createDevice,
  updateDevice,
  deleteDevice,
  sendCommand,
  getNodeLocations,
  getLatestHeartbeats,
  setLanternId,
  pollNodeFtdHeartbeat,
  pollAllNodeFtdHeartbeats,
  searchFtd,
  getFtdFilterOptionsHandler,
  getNetworkHeatmapReplay,
} from '../controllers/deviceController.js';
import { listHeartbeats, listNodeHeartbeats } from '../controllers/heartbeatController.js';
import { sharedJsonResponse } from '../utils/sharedJsonResponse.js';

const r = Router();

r.get('/nodes_locations', getNodeLocations);
// Every open map polls this list each minute and the socket keeps it current
// in between: callers within 10 s of each other share one build.
r.get('/latest-heartbeats', sharedJsonResponse(getLatestHeartbeats, { ttlMs: 10_000 }));
r.get('/heatmap-replay', getNetworkHeatmapReplay);
r.get('/ftd-search', searchFtd);
r.get('/ftd-filter-options', getFtdFilterOptionsHandler);
r.post('/poll-heartbeat', pollNodeFtdHeartbeat);
r.post('/poll-all-heartbeats', pollAllNodeFtdHeartbeats);
r.get('/heartbeats', listHeartbeats);
r.get('/:nodeId/heartbeats', listNodeHeartbeats);
r.post('/:id/poll-heartbeat', pollNodeFtdHeartbeat);
r.get('/', listDevices);
r.get('/:id', getDevice);
r.post('/', createDevice);
//r.patch('/:eui64', updateDevice);
r.post('/:id/command', sendCommand);
//r.delete('/:id', deleteDevice);
r.patch('/:id', updateDevice);
r.delete('/:id', deleteDevice);
r.post('/set-lantern-id', setLanternId);

export default r;
