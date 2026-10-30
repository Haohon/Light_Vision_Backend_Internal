import {
  getSimulationHistory,
  getSimulationLantern,
  getSimulationStatus,
  listSimulationHistory,
  listSimulationGroups,
  listSimulationLanterns,
  listSimulationParliaments,
  sendSimulatedHeartbeat,
  SimulationError,
  testSimulatedHeartbeat,
  undoSimulation,
} from '../services/heartbeatSimulationService.js';

function sendError(res, error, fallback) {
  if (error instanceof SimulationError) {
    return res.status(error.status).json({ error: error.message, details: error.details });
  }
  console.error(`[heartbeat-simulation] ${fallback}:`, error);
  return res.status(500).json({ error: fallback });
}

const handle = (fallback, run) => async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    return res.json(await run(req));
  } catch (error) {
    return sendError(res, error, fallback);
  }
};

export const simulationStatus = handle(
  'Could not read the simulator status',
  () => getSimulationStatus(),
);

export const simulationParliaments = handle(
  'Could not list parliaments',
  async () => ({ parliaments: await listSimulationParliaments() }),
);

export const simulationGroups = handle(
  'Could not list groups',
  async (req) => ({ groups: await listSimulationGroups(req.query.parliament_id) }),
);

export const simulationLanterns = handle(
  'Could not list lanterns',
  async (req) => ({
    lanterns: await listSimulationLanterns(req.query.parliament_id, req.query.group_id),
  }),
);

export const simulationLantern = handle(
  'Could not read the lantern',
  (req) => getSimulationLantern(req.params.nodeId),
);

export const simulationTest = handle(
  'The test run failed',
  (req) => testSimulatedHeartbeat(req.body || {}, { user: req.accountUser }),
);

export const simulationSend = handle(
  'The simulated heartbeat could not be sent',
  (req) => sendSimulatedHeartbeat(req.body || {}, { user: req.accountUser }),
);

export const simulationUndo = handle(
  'The simulation could not be undone',
  (req) => undoSimulation({
    nodeId: req.body?.node_id || null,
    all: req.body?.all === true,
  }, { io: req.app.get('io') }),
);

export const simulationHistory = handle(
  'Could not read the simulation history',
  async (req) => ({
    lanterns: await listSimulationHistory({ mode: req.query.mode, limit: req.query.limit }),
  }),
);

export const simulationHistoryEntries = handle(
  "Could not read this lantern's simulation history",
  (req) => getSimulationHistory(req.query.node_id, { mode: req.query.mode, limit: req.query.limit }),
);
