import { Router } from 'express';
import {
  getNodeStatus,
  getNodeStatusHistory,
  isSelmosIngestEnabled,
  listNodes,
  listParliamentNodes,
  listParliamentNodeStatuses,
  listParliaments,
} from '../services/selmosService.js';
import {
  getSelmosSyncStatus,
  getStoredSelmosOverviewPoints,
  getStoredSelmosRawTelemetry,
  getStoredSelmosRawTelemetryBulk,
  persistSelmosRawTelemetry,
  persistSelmosStatusRows,
  syncSelmosRawTelemetryBatch,
  syncSelmosStatuses,
} from '../services/selmosSyncService.js';
import { requireAccountPermission, resolveAccountUser } from '../middleware/accountAccess.js';

const r = Router();
const SELMOS_LIVE_OVERVIEW_MIN_INTERVAL_MS = 25_000;
// The map only needs normalized render/classification fields. Extended raw
// telemetry stays on the authenticated per-node endpoint so a 40k-node poll
// does not repeatedly transfer tens of megabytes of duplicated field names.
const SELMOS_LIVE_POINT_FIELDS = [
  'lantern_id',
  'eui64',
  'node_id',
  'node_class',
  'group_id',
  'lat',
  'lng',
  'status',
  'current_state',
  'lamp_state',
  'controller_status',
  'supply_status',
  'health_status',
  'fault_code',
  'fault_domain',
  'severity',
  'brightness',
  'dim_level',
  'expected_on',
  'last_seen',
  'heartbeat_age_seconds',
  'parlimen',
  'jalan',
  'vrms',
  'irms',
  'pwr',
  'pf',
  'actual_state',
  'selmos_reported_state',
  'availability_status',
  'mains_status',
  'power_loss_status',
  'lantern_fault_code',
  'lantern_fault_status',
  'is_day_burning',
  'source',
  'data_source',
];
let liveOverviewRefresh = null;
let liveOverviewRefreshedAt = 0;

async function refreshLiveOverview(io) {
  // Switched off: the stored snapshot is all there is, and saying so beats
  // a failed sync attempt on every poll.
  if (!isSelmosIngestEnabled()) return { ok: false, reused: false, disabled: true };
  const now = Date.now();
  if (now - liveOverviewRefreshedAt < SELMOS_LIVE_OVERVIEW_MIN_INTERVAL_MS) {
    return { ok: true, reused: true };
  }
  if (liveOverviewRefresh) return liveOverviewRefresh;

  liveOverviewRefresh = syncSelmosStatuses({ source: 'live-overview', io })
    .then((result) => ({ ok: true, reused: false, result }))
    .catch((error) => ({
      ok: false,
      reused: false,
      error: error?.message || 'SELMOS live refresh failed',
    }))
    .finally(() => {
      liveOverviewRefreshedAt = Date.now();
      liveOverviewRefresh = null;
    });
  return liveOverviewRefresh;
}

function sendSelmosError(res, err) {
  return res.status(err.status || 500).json({
    error: err.message || 'SELMOS request failed',
    body: err.body,
  });
}

function sendRawTelemetryError(res, err) {
  if (err.code === 'invalid_selmos_node_id') {
    return res.status(400).json({ error: err.message });
  }
  if (err.status === 404) {
    return res.status(404).json({ error: 'SELMOS node telemetry not found' });
  }
  if (err.status === 504) {
    return res.status(504).json({ error: 'SELMOS raw telemetry request timed out' });
  }
  return res.status(502).json({ error: 'SELMOS raw telemetry is unavailable' });
}

r.get('/parliaments', async (req, res) => {
  try {
    return res.json(await listParliaments());
  } catch (err) {
    return sendSelmosError(res, err);
  }
});

r.get('/nodes', async (req, res) => {
  try {
    return res.json(
      await listNodes({
        parliamentId: req.query.parliament_id,
        parliament: req.query.parliament,
      }),
    );
  } catch (err) {
    return sendSelmosError(res, err);
  }
});

r.get('/nodes/:nodeId/status', async (req, res) => {
  try {
    const payload = await getNodeStatus(req.params.nodeId);
    await persistSelmosStatusRows([payload], {
      source: 'node-status-api',
      io: req.app.get('io'),
    });
    return res.json(payload);
  } catch (err) {
    return sendSelmosError(res, err);
  }
});

r.get(
  '/nodes/:nodeId/status-history',
  resolveAccountUser,
  requireAccountPermission('map.view'),
  async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      const telemetry = await getNodeStatusHistory(req.params.nodeId);
      const persisted = await persistSelmosRawTelemetry(telemetry, {
        nodeId: req.params.nodeId,
        io: req.app.get('io'),
      });
      return res.json({
        ...persisted,
        live_refresh_ok: true,
      });
    } catch (err) {
      const storedTelemetry = await getStoredSelmosRawTelemetry(req.params.nodeId);
      if (storedTelemetry) {
        return res.json({
          ...storedTelemetry,
          live_refresh_ok: false,
        });
      }
      return sendRawTelemetryError(res, err);
    }
  },
);

// Serves the continuously-synced 22-field raw telemetry for every node (or a
// parliament-filtered subset) straight from the DB -- no live SELMOS upstream
// call, so this can be polled map-wide without fanning requests out to the
// vendor API the way the per-node status-history endpoint above does.
r.get(
  '/stored-raw-telemetry',
  resolveAccountUser,
  requireAccountPermission('map.view'),
  async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      return res.json({
        telemetry: await getStoredSelmosRawTelemetryBulk(req.query || {}),
      });
    } catch (err) {
      return sendSelmosError(res, err);
    }
  },
);

r.get('/parliaments/:parliamentId/nodes', async (req, res) => {
  try {
    return res.json(await listParliamentNodes(req.params.parliamentId));
  } catch (err) {
    return sendSelmosError(res, err);
  }
});

r.get('/parliaments/:parliamentId/nodes/status', async (req, res) => {
  try {
    const payload = await listParliamentNodeStatuses(req.params.parliamentId);
    await persistSelmosStatusRows(Array.isArray(payload) ? payload : [payload], {
      source: 'parliament-status-api',
      parliamentId: req.params.parliamentId,
      io: req.app.get('io'),
    });
    return res.json(payload);
  } catch (err) {
    return sendSelmosError(res, err);
  }
});

r.get('/overview-points', async (req, res) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    const refreshWasRecent =
      Date.now() - liveOverviewRefreshedAt < SELMOS_LIVE_OVERVIEW_MIN_INTERVAL_MS;
    const refreshWasRunning = Boolean(liveOverviewRefresh);
    const refreshPromise = refreshLiveOverview(req.app.get('io'));
    // Page loads should never wait on the vendor API. The stored snapshot is
    // returned immediately while one shared background refresh prepares the
    // next 30-second poll. Diagnostics can explicitly request a blocking read.
    const waitForRefresh = String(req.query.wait_for_refresh || '').toLowerCase() === 'true';
    const refresh = !isSelmosIngestEnabled()
      ? await refreshPromise
      : waitForRefresh
        ? await refreshPromise
        : {
            ok: true,
            reused: refreshWasRecent || refreshWasRunning,
            pending: !refreshWasRecent,
          };
    const points = await getStoredSelmosOverviewPoints(req.query || {});
    const compactMode = String(req.query.compact || '').toLowerCase();
    if (compactMode === 'packed') {
      return res.json({
        point_fields: SELMOS_LIVE_POINT_FIELDS,
        points: points.map((point) =>
          SELMOS_LIVE_POINT_FIELDS.map((field) =>
            point[field] === undefined ? null : point[field],
          ),
        ),
        live_refresh: {
          ok: refresh.ok,
          reused: refresh.reused,
          pending: Boolean(refresh.pending),
          ...(refresh.disabled ? { disabled: true } : {}),
        },
      });
    }
    const compact = compactMode === 'true';
    return res.json({
      points: compact
        ? points.map(({ selmos_node, selmos_latest_status, ...point }) => point)
        : points,
      live_refresh: {
        ok: refresh.ok,
        reused: refresh.reused,
        pending: Boolean(refresh.pending),
        ...(refresh.disabled ? { disabled: true } : {}),
      },
    });
  } catch (err) {
    return sendSelmosError(res, err);
  }
});

r.get('/stored-overview-points', async (req, res) => {
  try {
    return res.json({
      points: await getStoredSelmosOverviewPoints(req.query || {}),
    });
  } catch (err) {
    return sendSelmosError(res, err);
  }
});

r.get('/sync/status', async (req, res) => {
  try {
    return res.json(await getSelmosSyncStatus());
  } catch (err) {
    return sendSelmosError(res, err);
  }
});

r.post('/sync', async (req, res) => {
  try {
    return res.json(await syncSelmosStatuses({ source: 'api', io: req.app.get('io') }));
  } catch (err) {
    return sendSelmosError(res, err);
  }
});

r.post('/sync/raw-telemetry', async (req, res) => {
  try {
    return res.json(
      await syncSelmosRawTelemetryBatch({
        source: 'api',
        batchSize: req.body?.batch_size ?? req.query?.batch_size,
        io: req.app.get('io'),
      }),
    );
  } catch (err) {
    return sendSelmosError(res, err);
  }
});

export default r;
