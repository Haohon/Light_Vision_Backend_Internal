// s5-api/src/controllers/lanternController.js
import {
  bindLanternToFtd,
  getLanternBinding,
  getBindingByEui64,
  listLanternBindings,
} from '../services/lanternService.js';

function normalizeLanternPayload(body = {}) {
  return {
    ...body,

    lantern_id:
      body.lantern_id ??
      body.lanternId ??
      body.lanternID ??
      '',

    eui64:
      body.eui64 ??
      body.EUI64 ??
      body.target_value ??
      '',

    node_class:
      body.node_class ??
      body.nodeClass ??
      body.node_type ??
      body.nodeType ??
      'NODE_FTD',

    otbr_id:
      body.otbr_id ??
      body.otbrId ??
      '',

    lat:
      body.lat ??
      body.location_lat ??
      null,

    lon:
      body.lon ??
      body.location_lon ??
      null,
  };
}

export async function postRegisterLantern(req, res) {
  try {
    const payload = normalizeLanternPayload(req.body);

    console.log('[postRegisterLantern] payload:', payload);

    const result = await bindLanternToFtd(payload);

    return res.status(200).json({
      ok: true,
      message: 'Lantern ID saved successfully',
      data: result,
    });
  } catch (err) {
    console.error('[postRegisterLantern] failed:', err);
    const status = err.statusCode || 500;
    return res.status(status).json({
      ok: false,
      error: err.message || 'Internal server error',
    });
  }
}

export async function getLanternById(req, res) {
  try {
    const { lantern_id } = req.params;
    const device = await getLanternBinding(lantern_id);

    if (!device) {
      return res.status(404).json({ error: 'Lantern not found' });
    }

    return res.json(device);
  } catch (err) {
    console.error('[getLanternById] failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function getLanternByEui64(req, res) {
  try {
    const { eui64 } = req.params;
    const device = await getBindingByEui64(eui64);

    if (!device) {
      return res.status(404).json({ error: 'Lantern not found' });
    }

    return res.json(device);
  } catch (err) {
    console.error('[getLanternByEui64] failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function getLanternList(req, res) {
  try {
    const includeUnbound = String(req.query.include_unbound || '') === '1';
    const list = await listLanternBindings({ includeUnbound });
    return res.json(list);
  } catch (err) {
    console.error('[getLanternList] failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export async function getLanternGPSByEui64(req, res) {
  try {
    const { eui64 } = req.params;
    const device = await getBindingByEui64(eui64);

    if (!device) {
      return res.status(404).json({ error: 'Lantern not found' });
    }

    return res.json({
      lat: device.lat ?? null,
      lon: device.lon ?? null,
    });
  } catch (err) {
    console.error('[getLanternGPSByEui64] failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}