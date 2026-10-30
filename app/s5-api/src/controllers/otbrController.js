// src/controllers/otbrController.js
import OTBR from '../models/OTBR.js';
import InventoryAsset from '../models/InventoryAsset.js';
import ping from 'ping';
import { Op } from 'sequelize';
import net from 'net';
import { publishFtdHeartbeatPollAll, publishOtbrHeartbeatPoll } from '../services/mqttHandler.js';

const VALID_OTBR_TYPES = new Set(['NODE_OTBR', 'R5_OTBR']);
const OFFLINE_TIMEOUT_MS = Number(process.env.OTBR_OFFLINE_TIMEOUT_MS || 60 * 60 * 1000);

function setNoCache(res) {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  res.set('Surrogate-Control', 'no-store');
}

function normalizeString(value) {
  if (typeof value !== 'string') return null;

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeOtbrType(value) {
  const normalized = normalizeString(value);

  if (!normalized) return 'NODE_OTBR';

  const upper = normalized.toUpperCase();

  if (upper === 'NODE-OTBR') return 'NODE_OTBR';
  if (upper === 'R5-OTBR') return 'R5_OTBR';

  return VALID_OTBR_TYPES.has(upper) ? upper : null;
}

function normalizeEui64(value) {
  const normalized = normalizeString(value);

  if (!normalized) return null;

  return normalized.replace(/[^a-fA-F0-9]/g, '').toUpperCase();
}

function isValidEui64(value) {
  return /^[A-F0-9]{16}$/.test(value);
}

function isValidIPv4(value) {
  if (!value) return true;

  const parts = String(value).split('.');
  if (parts.length !== 4) return false;

  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

function parseNullableFloat(value) {
  if (value === undefined || value === null || value === '') return null;

  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function compactObject(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined));
}

function resolveStatus(row) {
  if (!row) return 'pending';

  const plain = typeof row.toJSON === 'function' ? row.toJSON() : row;

  if (plain.online === true && isFreshLastSeen(plain.last_seen_at)) return 'online';
  if (plain.last_seen_at) return 'offline';

  return 'pending';
}

function isFreshLastSeen(value) {
  if (!value) return false;

  const lastSeenMs = new Date(value).getTime();
  return Number.isFinite(lastSeenMs) && Date.now() - lastSeenMs <= OFFLINE_TIMEOUT_MS;
}

function withStatus(row) {
  if (!row) return row;

  const plain = typeof row.toJSON === 'function' ? row.toJSON() : row;

  return {
    ...plain,
    status: resolveStatus(plain),
  };
}

async function enrichOtbrRowsWithInventory(rows = []) {
  const plainRows = rows.map(withStatus);
  const assets = await InventoryAsset.findAll({
    where: {
      asset_type: { [Op.in]: ['lantern', 'otbr', 'node'] },
      status: 'installed',
    },
    raw: true,
  });
  const byLantern = new Map();
  const byEui64 = new Map();

  assets.forEach((asset) => {
    const binding = {
      pole_id: asset.pole_id || null,
      arm_slot: asset.arm_slot ?? null,
    };
    const lanternKey = asset.lantern_id ? String(asset.lantern_id).trim().toUpperCase() : '';
    const euiKey = asset.eui64 ? normalizeEui64(asset.eui64) : '';
    if (lanternKey && asset.pole_id && !byLantern.has(lanternKey))
      byLantern.set(lanternKey, binding);
    if (euiKey && asset.pole_id && !byEui64.has(euiKey)) byEui64.set(euiKey, binding);
  });

  return plainRows.map((row) => {
    const lanternKey = row.lantern_id ? String(row.lantern_id).trim().toUpperCase() : '';
    const euiKey = row.eui64 ? normalizeEui64(row.eui64) : '';
    const binding = byLantern.get(lanternKey) || byEui64.get(euiKey) || {};
    return {
      ...row,
      pole_id: binding.pole_id || row.pole_id || null,
      arm_slot: binding.arm_slot ?? row.arm_slot ?? null,
    };
  });
}

function validateRegisterPayload(body) {
  const otbr_type = normalizeOtbrType(body.otbr_type);
  const otbr_id = normalizeString(body.otbr_id);
  const eui64 = normalizeEui64(body.eui64);
  const ip = normalizeString(body.ip);
  const hostname = normalizeString(body.hostname);
  const parlimen = normalizeString(body.parlimen);
  const group_id = normalizeString(body.group_id);
  const lat = parseNullableFloat(body.lat);
  const lon = parseNullableFloat(body.lon);

  if (!otbr_type) {
    return { error: 'Invalid otbr_type. Use NODE_OTBR or R5_OTBR.' };
  }

  if (!otbr_id) {
    return { error: 'otbr_id is required' };
  }

  if (!parlimen) {
    return { error: 'parlimen is required' };
  }

  if (otbr_type === 'NODE_OTBR') {
    if (!eui64) {
      return { error: 'eui64 is required for Node-OTBR' };
    }

    if (!isValidEui64(eui64)) {
      return { error: 'eui64 must be 16 hexadecimal characters' };
    }
  }

  if (eui64 && !isValidEui64(eui64)) {
    return { error: 'eui64 must be 16 hexadecimal characters' };
  }

  if (ip && !isValidIPv4(ip)) {
    return { error: 'Invalid IPv4 address format' };
  }

  if (
    (body.lat !== undefined && body.lat !== null && body.lat !== '' && lat === null) ||
    (body.lon !== undefined && body.lon !== null && body.lon !== '' && lon === null)
  ) {
    return { error: 'lat and lon must be valid numbers' };
  }

  return {
    value: {
      otbr_type,
      otbr_id,
      eui64: otbr_type === 'NODE_OTBR' ? eui64 : eui64 || null,
      ip,
      hostname,
      lat,
      lon,
      parlimen,
      group_id,
    },
  };
}

async function refreshOnlineStateForRows(rows) {
  const now = Date.now();

  await Promise.all(
    rows.map(async (row) => {
      if (!row.last_seen_at || row.online !== true) return;

      const lastSeenMs = new Date(row.last_seen_at).getTime();

      if (!Number.isFinite(lastSeenMs)) return;

      if (now - lastSeenMs > OFFLINE_TIMEOUT_MS) {
        await row.update({ online: false });
      }
    }),
  );
}

export async function listOTBR(req, res) {
  try {
    setNoCache(res);

    const otbrs = await OTBR.findAll({
      order: [['updatedAt', 'DESC']],
    });

    await refreshOnlineStateForRows(otbrs);

    const fresh = await OTBR.findAll({
      order: [['updatedAt', 'DESC']],
    });

    return res.json(await enrichOtbrRowsWithInventory(fresh));
  } catch (err) {
    console.error('[OTBR] listOTBR failed:', err);
    return res.status(500).json({ error: err.message });
  }
}

export async function getOTBRById(req, res) {
  try {
    setNoCache(res);

    const { id } = req.params;

    const otbr = await OTBR.findOne({
      where: { otbr_id: id },
    });

    if (!otbr) {
      return res.status(404).json({ error: 'OTBR not found' });
    }

    if (otbr.online === true && otbr.last_seen_at) {
      const ageMs = Date.now() - new Date(otbr.last_seen_at).getTime();

      if (ageMs > OFFLINE_TIMEOUT_MS) {
        await otbr.update({ online: false });
        await otbr.reload();
      }
    }

    return res.json(withStatus(otbr));
  } catch (err) {
    console.error('[OTBR] getOTBRById failed:', err);
    return res.status(500).json({ error: err.message });
  }
}

export async function registerOTBR(req, res) {
  try {
    const validation = validateRegisterPayload(req.body || {});

    if (validation.error) {
      return res.status(400).json({ error: validation.error });
    }

    const payload = validation.value;

    const [row, created] = await OTBR.upsert(
      {
        ...payload,
        dataset: {
          ...(req.body?.dataset || {}),
          otbr_type: payload.otbr_type,
          eui64: payload.eui64,
          parlimen: payload.parlimen,
          group_id: payload.group_id,
          lat: payload.lat,
          lon: payload.lon,
        },
      },
      { returning: true },
    );

    return res.json({
      message: created ? 'OTBR registered successfully' : 'OTBR updated successfully',
      data: withStatus(row),
    });
  } catch (err) {
    console.error('[OTBR] registerOTBR failed:', err);
    return res.status(500).json({ error: err.message });
  }
}

export async function updateOTBR(req, res) {
  try {
    const { id } = req.params;

    const existing = await OTBR.findOne({
      where: { otbr_id: id },
    });

    if (!existing) {
      return res.status(404).json({ error: 'OTBR not found' });
    }

    const mergedBody = {
      otbr_type: req.body?.otbr_type ?? existing.otbr_type,
      otbr_id: req.body?.otbr_id ?? existing.otbr_id,
      eui64: req.body?.eui64 ?? existing.eui64,
      ip: req.body?.ip ?? existing.ip,
      hostname: req.body?.hostname ?? existing.hostname,
      lat: req.body?.lat ?? existing.lat,
      lon: req.body?.lon ?? existing.lon,
      parlimen: req.body?.parlimen ?? existing.parlimen,
      group_id: req.body?.group_id ?? existing.group_id,
      dataset: req.body?.dataset ?? existing.dataset,
    };

    const validation = validateRegisterPayload(mergedBody);

    if (validation.error) {
      return res.status(400).json({ error: validation.error });
    }

    const payload = validation.value;

    await existing.update(
      compactObject({
        otbr_type: payload.otbr_type,
        otbr_id: payload.otbr_id,
        eui64: payload.eui64,
        ip: payload.ip,
        hostname: payload.hostname,
        lat: payload.lat,
        lon: payload.lon,
        parlimen: payload.parlimen,
        group_id: payload.group_id,
        dataset: {
          ...(existing.dataset || {}),
          ...(req.body?.dataset || {}),
          otbr_type: payload.otbr_type,
          eui64: payload.eui64,
          parlimen: payload.parlimen,
          group_id: payload.group_id,
          lat: payload.lat,
          lon: payload.lon,
        },
      }),
    );

    await existing.reload();

    return res.json({
      message: 'OTBR updated successfully',
      data: withStatus(existing),
    });
  } catch (err) {
    console.error('[OTBR] updateOTBR failed:', err);
    return res.status(500).json({ error: err.message });
  }
}

export async function updateDataset(req, res) {
  try {
    const { id } = req.params;
    const incoming = req.body || {};

    const otbr = await OTBR.findOne({
      where: { otbr_id: id },
    });

    if (!otbr) {
      return res.status(404).json({ error: 'OTBR not found' });
    }

    const currentDataset = otbr.dataset || {};
    const nextDataset = {
      ...currentDataset,
      ...incoming,
    };

    const updatePayload = {
      dataset: nextDataset,
    };

    if (incoming.lat !== undefined) {
      updatePayload.lat = parseNullableFloat(incoming.lat);
    }

    if (incoming.lon !== undefined) {
      updatePayload.lon = parseNullableFloat(incoming.lon);
    }

    if (incoming.parlimen !== undefined) {
      updatePayload.parlimen = normalizeString(incoming.parlimen);
    }

    if (incoming.group_id !== undefined) {
      updatePayload.group_id = normalizeString(incoming.group_id);
    }

    if (incoming.eui64 !== undefined) {
      const eui64 = normalizeEui64(incoming.eui64);

      if (eui64 && !isValidEui64(eui64)) {
        return res.status(400).json({ error: 'eui64 must be 16 hexadecimal characters' });
      }

      updatePayload.eui64 = eui64;
    }

    if (incoming.otbr_type !== undefined) {
      const otbrType = normalizeOtbrType(incoming.otbr_type);

      if (!otbrType) {
        return res.status(400).json({ error: 'Invalid otbr_type. Use NODE_OTBR or R5_OTBR.' });
      }

      updatePayload.otbr_type = otbrType;
    }

    if (incoming.nat64_prefix !== undefined) {
      updatePayload.nat64_prefix = normalizeString(incoming.nat64_prefix);
    }

    if (incoming.uptime_s !== undefined) {
      updatePayload.uptime_s = Number.isFinite(Number(incoming.uptime_s))
        ? Number(incoming.uptime_s)
        : null;
    }

    await otbr.update(updatePayload);
    await otbr.reload();

    return res.json({
      message: 'Dataset updated successfully',
      data: withStatus(otbr),
    });
  } catch (err) {
    console.error('[OTBR] updateDataset failed:', err);
    return res.status(500).json({ error: err.message });
  }
}

export async function updateRuntimeStatus(req, res) {
  try {
    const { id } = req.params;
    const body = req.body || {};

    const otbr = await OTBR.findOne({
      where: { otbr_id: id },
    });

    if (!otbr) {
      return res.status(404).json({ error: 'OTBR not found' });
    }

    const status = normalizeString(body.status)?.toLowerCase();
    const online = body.online !== undefined ? Boolean(body.online) : status === 'online';

    const dataset = {
      ...(otbr.dataset || {}),
      ...(body.dataset || {}),
      last_status_payload: body,
      last_status_at: new Date().toISOString(),
    };

    const updatePayload = compactObject({
      online,
      last_seen_at: new Date(),
      nat64_prefix:
        body.nat64_prefix !== undefined ? normalizeString(body.nat64_prefix) : undefined,
      uptime_s: body.uptime_s !== undefined ? Number(body.uptime_s) : undefined,
      dataset,
    });

    if (body.lat !== undefined) {
      updatePayload.lat = parseNullableFloat(body.lat);
      dataset.lat = updatePayload.lat;
    }

    if (body.lon !== undefined) {
      updatePayload.lon = parseNullableFloat(body.lon);
      dataset.lon = updatePayload.lon;
    }

    if (body.parlimen !== undefined) {
      updatePayload.parlimen = normalizeString(body.parlimen);
      dataset.parlimen = updatePayload.parlimen;
    }

    if (body.group_id !== undefined) {
      updatePayload.group_id = normalizeString(body.group_id);
      dataset.group_id = updatePayload.group_id;
    }

    if (body.eui64 !== undefined) {
      const eui64 = normalizeEui64(body.eui64);

      if (eui64 && isValidEui64(eui64)) {
        updatePayload.eui64 = eui64;
        dataset.eui64 = eui64;
      }
    }

    await otbr.update(updatePayload);
    await otbr.reload();

    return res.json({
      message: 'OTBR runtime status updated successfully',
      data: withStatus(otbr),
    });
  } catch (err) {
    console.error('[OTBR] updateRuntimeStatus failed:', err);
    return res.status(500).json({ error: err.message });
  }
}

export async function pollOtbrHeartbeat(req, res, next) {
  try {
    const otbrId = normalizeString(req.params.id || req.body?.otbr_id);

    if (!otbrId) {
      return res.status(400).json({ error: 'otbr_id is required' });
    }

    const otbr = await OTBR.findOne({ where: { otbr_id: otbrId } });
    if (!otbr) {
      return res.status(404).json({ error: 'otbr_not_found', otbr_id: otbrId });
    }

    const publishResult = await publishOtbrHeartbeatPoll({
      otbrId,
      reason: req.body?.reason || 'manual_otbr_poll',
      requestId: req.body?.request_id || null,
    });

    return res.status(202).json({
      status: 'queued',
      message: 'Node-OTBR heartbeat poll request published',
      otbr_id: otbrId,
      topic: publishResult.topic,
      request_id: publishResult.payload.request_id,
      payload: publishResult.payload,
    });
  } catch (err) {
    return next(err);
  }
}

export async function pollAllFtdHeartbeatsForOtbr(req, res, next) {
  try {
    const otbrId = normalizeString(req.params.id || req.body?.otbr_id);

    if (!otbrId) {
      return res.status(400).json({ error: 'otbr_id is required' });
    }

    const otbr = await OTBR.findOne({ where: { otbr_id: otbrId } });
    if (!otbr) {
      return res.status(404).json({ error: 'otbr_not_found', otbr_id: otbrId });
    }

    const publishResult = await publishFtdHeartbeatPollAll({
      otbrId,
      reason: req.body?.reason || 'manual_otbr_poll_all',
      intervalMs: req.body?.interval_ms || req.body?.intervalMs || 1000,
      timeoutMs: req.body?.timeout_ms || req.body?.timeoutMs || 3000,
      requestId: req.body?.request_id || null,
    });

    return res.status(202).json({
      status: 'queued',
      message: 'Poll-all heartbeat request published to Node-OTBR',
      otbr_id: otbrId,
      topic: publishResult.topic,
      request_id: publishResult.payload.request_id,
      payload: publishResult.payload,
    });
  } catch (err) {
    return next(err);
  }
}

export async function deleteOTBR(req, res) {
  try {
    const { id } = req.params;

    const deleted = await OTBR.destroy({
      where: { otbr_id: id },
    });

    if (!deleted) {
      return res.status(404).json({ error: 'OTBR not found' });
    }

    return res.json({
      message: 'OTBR deleted successfully',
    });
  } catch (err) {
    console.error('[OTBR] deleteOTBR failed:', err);
    return res.status(500).json({ error: err.message });
  }
}

function tcpProbe(host, port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;

    const finish = (ok, err = null) => {
      if (done) return;
      done = true;

      try {
        socket.destroy();
      } catch {
        // Ignore.
      }

      resolve({ ok, err });
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false, new Error('timeout')));
    socket.once('error', (err) => finish(false, err));

    socket.connect(port, host);
  });
}

export async function pingOTBR(req, res) {
  setNoCache(res);

  const { ip } = req.params;
  const { otbr_id } = req.query || {};

  if (!ip) {
    return res.status(400).json({
      alive: false,
      error: 'ip is required',
    });
  }

  if (!isValidIPv4(ip)) {
    return res.status(400).json({
      ip,
      alive: false,
      error: 'Invalid IPv4 address format',
    });
  }

  let alive = false;
  let method = 'none';

  try {
    const result = await ping.promise.probe(ip, {
      timeout: 2,
    });

    if (result && result.alive) {
      alive = true;
      method = 'icmp';
    }
  } catch {
    // ICMP may fail inside Docker/firewall. Continue TCP fallback.
  }

  if (!alive) {
    const ports = [22, 80, 443, 8080, 1883, 5683];

    for (const port of ports) {
      // eslint-disable-next-line no-await-in-loop
      const result = await tcpProbe(ip, port, 1000);

      if (result.ok) {
        alive = true;
        method = `tcp:${port}`;
        break;
      }
    }
  }

  if (otbr_id) {
    try {
      const otbr = await OTBR.findOne({
        where: { otbr_id },
      });

      if (otbr) {
        await otbr.update({
          online: alive,
          last_seen_at: new Date(),
          last_ping_at: new Date(),
          last_ping_ok: alive,
        });
      }
    } catch (err) {
      console.warn('[OTBR] Failed to persist ping result:', err.message);
    }
  }

  return res.json({
    ip,
    alive,
    method,
  });
}

export async function getLocations(req, res, next) {
  try {
    setNoCache(res);

    const otbrs = await OTBR.findAll({
      where: {
        lat: { [Op.ne]: null },
        lon: { [Op.ne]: null },
      },
      order: [['updatedAt', 'DESC']],
    });

    await refreshOnlineStateForRows(otbrs);

    const fresh = await OTBR.findAll({
      where: {
        lat: { [Op.ne]: null },
        lon: { [Op.ne]: null },
      },
      order: [['updatedAt', 'DESC']],
    });

    return res.json(await enrichOtbrRowsWithInventory(fresh));
  } catch (err) {
    return next(err);
  }
}
