import { Router } from 'express';
import {
  simulationGroups,
  simulationHistory,
  simulationHistoryEntries,
  simulationLantern,
  simulationLanterns,
  simulationParliaments,
  simulationSend,
  simulationStatus,
  simulationTest,
  simulationUndo,
} from '../controllers/heartbeatSimulationController.js';
import { requireAccountPermission, resolveAccountUser } from '../middleware/accountAccess.js';

// The heartbeat simulator (services/heartbeatSimulationService.js). Sending
// changes what the control room sees, so every route needs simulation.run,
// which today only the administrator role holds (through '*').
//
// Area and street group travel as QUERY parameters, never path segments:
// 375 of the 1,707 SELMOS street codes contain a slash ("BT_10/ 2"), and the
// Nginx in front of the API decodes %2F back into "/" before proxying, so a
// path-segment group silently became an unmatched route.
//
// The guard sits on each route rather than on the router, so an unknown
// path answers 404 (JSON) and a known one 403 even without a session --
// which is what makes route matching checkable through the proxy.
const r = Router();
const guard = [resolveAccountUser, requireAccountPermission('simulation.run')];

r.get('/status', guard, simulationStatus);
r.get('/parliaments', guard, simulationParliaments);
r.get('/groups', guard, simulationGroups);
r.get('/group-lanterns', guard, simulationLanterns);
r.get('/lanterns/:nodeId', guard, simulationLantern);
r.post('/heartbeat/test', guard, simulationTest);
r.post('/heartbeat/send', guard, simulationSend);
r.post('/undo', guard, simulationUndo);
r.get('/history', guard, simulationHistory);
r.get('/history/entries', guard, simulationHistoryEntries);

r.use((req, res) =>
  res.status(404).json({ error: `Unknown simulator request: ${req.method} ${req.path}` }),
);

export default r;
