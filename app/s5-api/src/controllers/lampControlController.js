// File: src/controllers/lampControlController.js

import fs from 'fs';
import Device, { findDeviceByNodeId, findDeviceByEui64 } from '../models/Device.js';
import Otbr from '../models/OTBR.js';
import {
  publishSetActiveProfile,
  publishToOtbr,
  publishTimeProfile
} from '../services/mqttHandler.js';
import { persistManualLanternExpectation } from '../services/lanternFaultService.js';

/**
 * GET /api/time_profile/node_ids
 */
export async function getAllNodeIds(req, res) {
  try {
    const devices = await Device.findAll({
      attributes: ['node_id'],
      raw: true
    });

    const nodeIds = [...new Set(devices.map(d => d.node_id).filter(Boolean))];
    return res.json(nodeIds);
  } catch (err) {
    console.error('[TimeProfileController] Failed to fetch node IDs:', err);
    return res.status(500).json({ error: 'Failed to fetch node IDs' });
  }
}

/**
 * GET /api/time_profile/otbr_ids
 */
export async function getAllOtbrIds(req, res) {
  try {
    const otbrs = await Otbr.findAll({
      attributes: ['otbr_id'],
      raw: true
    });

    const otbrIds = otbrs.map(o => o.otbr_id).filter(Boolean);
    return res.json(otbrIds);
  } catch (err) {
    console.error('[TimeProfileController] Failed to fetch OTBR IDs:', err);
    return res.status(500).json({ error: 'Failed to fetch OTBR IDs' });
  }
}

/**
 * GET /api/time_profile/profiles
 */
export function getProfiles(req, res) {
  try {
    const data = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
    return res.json(data.p || []);
  } catch (err) {
    console.error('[TimeProfileController] Failed to load profiles:', err.message);
    return res.status(500).json({ error: 'Failed to load profiles' });
  }
}

function normalizeText(value, { upper = false } = {}) {
  if (value === undefined || value === null) return '';
  const out = String(value).trim();
  return upper ? out.toUpperCase() : out;
}

function pickFirstValue(obj, keys) {
  if (!obj || typeof obj !== 'object') return '';

  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      return String(value).trim();
    }
  }

  return '';
}

function buildFtdTarget(device) {
  const eui64 = normalizeText(pickFirstValue(device, [
    'eui64',
    'EUI64',
    'ftd_eui64',
    'extaddr',
    'extended_address'
  ]), { upper: true });

  const ipv6 = pickFirstValue(device, [
    'target_ipv6',
    'ftd_ipv6',
    'thread_ipv6',
    'mesh_local_ipv6',
    'ipv6',
    'ip6',
    'ip_address',
    'last_ipv6'
  ]);

  const nodeId = normalizeText(pickFirstValue(device, [
    'node_id',
    'nodeId',
    'snode_id'
  ]), { upper: true });

  const groupId = normalizeText(pickFirstValue(device, [
    'group_id',
    'groupId'
  ]), { upper: true });

  const target = { eui64 };

  if (ipv6) {
    target.target_ipv6 = ipv6;
    target.ipv6 = ipv6;
  }
  if (nodeId) target.node_id = nodeId;
  if (groupId) target.group_id = groupId;

  return target;
}

function getDeviceOtbrId(device) {
  return normalizeText(pickFirstValue(device, [
    'otbr_id',
    'otbrId',
    'gateway_id',
    'gatewayId'
  ]));
}

async function verifyOtbrExists(otbrId) {
  const otbrInstance = await Otbr.findOne({ where: { otbr_id: otbrId } });
  return Boolean(otbrInstance);
}

async function publishGroupControlByUnicastTargets({ otbr_id, group_id, command, dim }) {
  const devices = await Device.findAll({
    where: { group_id },
    raw: true
  });

  if (!devices || devices.length === 0) {
    return {
      statusCode: 404,
      body: { error: `No devices found for group_id=${group_id}` }
    };
  }

  const filteredDevices = otbr_id
    ? devices.filter(d => getDeviceOtbrId(d) === otbr_id)
    : devices;

  if (filteredDevices.length === 0) {
    return {
      statusCode: 404,
      body: {
        error: otbr_id
          ? `No devices found for group_id=${group_id} under otbr_id=${otbr_id}`
          : `No valid devices found for group_id=${group_id}`
      }
    };
  }

  const groupedByOtbr = new Map();
  const skipped = [];

  for (const device of filteredDevices) {
    const deviceOtbrId = getDeviceOtbrId(device);
    const target = buildFtdTarget(device);

    if (!deviceOtbrId) {
      skipped.push({ reason: 'missing_otbr_id', device });
      continue;
    }

    if (!target.eui64) {
      skipped.push({ reason: 'missing_eui64', device });
      continue;
    }

    if (!groupedByOtbr.has(deviceOtbrId)) {
      groupedByOtbr.set(deviceOtbrId, []);
    }

    groupedByOtbr.get(deviceOtbrId).push(target);
  }

  if (groupedByOtbr.size === 0) {
    return {
      statusCode: 400,
      body: {
        error: `No publishable devices found for group_id=${group_id}`,
        skipped_count: skipped.length
      }
    };
  }

  const published = [];

  for (const [deviceOtbrId, targets] of groupedByOtbr.entries()) {
    const otbrExists = await verifyOtbrExists(deviceOtbrId);
    if (!otbrExists) {
      skipped.push({ reason: 'otbr_not_found', otbr_id: deviceOtbrId, target_count: targets.length });
      continue;
    }

    const payload = {
      target_type: 'group_id',
      target_value: group_id,
      command,
      targets,
      target_count: targets.length
    };

    if (dim !== undefined) {
      payload.dim = Number(dim);
    }

    publishToOtbr(deviceOtbrId, 'lamp_control', payload);

    published.push({
      otbr_id: deviceOtbrId,
      target_count: targets.length,
      targets
    });
  }

  if (published.length === 0) {
    return {
      statusCode: 400,
      body: {
        error: `No valid OTBR found for group_id=${group_id}`,
        skipped_count: skipped.length,
        skipped
      }
    };
  }

  const totalTargets = published.reduce((sum, item) => sum + item.target_count, 0);
  await Promise.all(filteredDevices.map((device) => persistManualLanternExpectation(device, command, dim)));

  return {
    statusCode: 200,
    body: {
      message: `Group lamp control command '${command}' published to ${published.length} OTBR(s) for ${totalTargets} FTD target(s)`,
      target_type: 'group_id',
      target_value: group_id,
      command,
      otbr_count: published.length,
      target_count: totalTargets,
      published,
      skipped_count: skipped.length,
      skipped
    }
  };
}

/**
 * POST /api/lamp_control/send
 * Body examples:
 *
 * Single FTD / Node-OTBR target:
 * {
 *   "otbr_id": "otbr-876164",        // optional for node_id/eui64; backend resolves if missing
 *   "target_type": "eui64",          // node_id | eui64 | group_id
 *   "target_value": "E4B323FFFE876190",
 *   "command": "turn_on",            // turn_on | turn_off | dim | auto | reset | find_me
 *   "dim": 50
 * }
 *
 * Group target:
 * {
 *   "target_type": "group_id",
 *   "target_value": "A1",
 *   "command": "dim",
 *   "dim": 50
 * }
 *
 * For group_id, the server expands group_id -> devices[] -> eui64/ipv6 targets,
 * groups targets by otbr_id, then publishes one MQTT message per affected OTBR.
 */
export async function sendLampControl(req, res) {
  try {
    let {
      otbr_id,
      target_type,
      target_value,
      command,
      dim,
    } = req.body || {};

    if (!target_type) {
      return res.status(400).json({ error: 'target_type is required' });
    }
    if (!target_value) {
      return res.status(400).json({ error: 'target_value is required' });
    }
    if (!command) {
      return res.status(400).json({ error: 'command is required' });
    }

    otbr_id = normalizeText(otbr_id);
    target_type = normalizeText(target_type);
    target_value = normalizeText(target_value, { upper: true });
    command = normalizeText(command).toLowerCase();

    if (!['node_id', 'group_id', 'eui64'].includes(target_type)) {
      return res.status(400).json({
        error: 'target_type must be "node_id", "group_id", or "eui64"',
      });
    }

    const ALLOWED_COMMANDS = ['turn_on', 'turn_off', 'dim', 'auto', 'reset', 'find_me'];
    if (!ALLOWED_COMMANDS.includes(command)) {
      return res.status(400).json({
        error: `command must be one of: ${ALLOWED_COMMANDS.join(', ')}`,
      });
    }

    if (dim !== undefined) {
      const dimNumber = Number(dim);

      if (!Number.isFinite(dimNumber) || dimNumber < 0 || dimNumber > 100) {
        return res.status(400).json({ error: 'dim must be a number between 0 and 100' });
      }

      dim = dimNumber;
    }

    if (command === 'dim' && dim === undefined) {
      return res.status(400).json({ error: 'dim is required for dim command' });
    }

    if (command === 'turn_on' && dim === undefined) {
      dim = 100;
    }

    if (command === 'turn_off' && dim === undefined) {
      dim = 0;
    }

    // -------- Group control: server expands group_id into eui64/IPv6 target list --------
    if (target_type === 'group_id') {
      const result = await publishGroupControlByUnicastTargets({
        otbr_id,
        group_id: target_value,
        command,
        dim,
      });

      return res.status(result.statusCode).json(result.body);
    }

    // -------- Resolve otbr_id from DB if missing for single-node command --------
    let resolvedDevice = null;

    if (target_type === 'node_id') {
      resolvedDevice = await findDeviceByNodeId(target_value);

      if (!resolvedDevice) {
        return res.status(404).json({ error: `No device found for node_id=${target_value}` });
      }

      if (!resolvedDevice.otbr_id) {
        return res.status(400).json({ error: `Device ${target_value} has no otbr_id mapped in DB` });
      }

      if (!resolvedDevice.eui64) {
        return res.status(400).json({ error: `Device ${target_value} has no eui64 mapped in DB` });
      }

      otbr_id = otbr_id || resolvedDevice.otbr_id;

      // R5-OTBR lamp_control only accepts eui64/group_id.
      target_type = 'eui64';
      target_value = normalizeText(resolvedDevice.eui64, { upper: true });

      console.log(
        `[LampControl] Resolved node_id to eui64=${target_value}, otbr_id=${otbr_id}`
      );
    }

    if (!otbr_id && target_type === 'eui64') {
      const device = await findDeviceByEui64(target_value);

      if (!device) {
        return res.status(404).json({ error: `No device found for eui64=${target_value}` });
      }

      if (!device.otbr_id) {
        return res.status(400).json({ error: `Device with eui64=${target_value} has no otbr_id mapped in DB` });
      }

      otbr_id = device.otbr_id;
      resolvedDevice = device;
      console.log(`[LampControl] Resolved otbr_id=${otbr_id} for eui64=${target_value}`);
    }

    if (!resolvedDevice && target_type === 'eui64') {
      resolvedDevice = await findDeviceByEui64(target_value);
    }

    if (!otbr_id) {
      return res.status(400).json({ error: 'otbr_id is required and could not be resolved' });
    }

    const otbrExists = await verifyOtbrExists(otbr_id);
    if (!otbrExists) {
      return res.status(404).json({ error: `OTBR ${otbr_id} not found` });
    }

    const payload = {
      target_type,
      target_value,
      command,
    };

    if (dim !== undefined) {
      payload.dim = Number(dim);
    }

    await publishToOtbr(otbr_id, 'lamp_control', payload);
    if (resolvedDevice) await persistManualLanternExpectation(resolvedDevice, command, dim);

    return res.json({
      message: `Lamp control command '${command}' published`,
      otbr_id,
      payload,
    });
  } catch (err) {
    console.error('[LampControl] sendLampControl error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
