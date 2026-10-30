// src/controllers/deviceController.js
import { Device, InventoryAsset, LatestHeartbeat } from '../models/index.js';
import Otbr from '../models/OTBR.js';
import { z } from 'zod';
//import { Op } from 'sequelize';
import fs from 'fs';
import path from 'path';
import sequelize from '../config/db.js';
import {
  publishFTDRegistration,
  requestFTDDeletion,
  publishFtdHeartbeatPoll,
  publishFtdHeartbeatPollAll,
} from '../services/mqttHandler.js';
import { getActiveProfileForLantern } from '../services/timeProfileService.js';
import {
  getAllNodeStatusSummaries,
  getStatusSummaryForAliases,
} from '../services/heartbeatStatusSummaryService.js';
import { getFtdFilterOptionsFor, searchFtdDevices } from '../services/ftdSelectionService.js';
import { Op, fn, col, where as sqlWhere, QueryTypes } from 'sequelize';

// -------------------- Zod Schemas (local, single source) --------------------
// const deviceCreateSchema = z.object({
//   eui64: z.string(),
//   node_id: z.string(),
//   otbr_id: z.string(),
//   group_id: z.string().optional().nullable(),
//   lat: z.number().nullable().optional(),
//   lon: z.number().nullable().optional(),
// });

const normalizeEui64 = (v) =>
  String(v || '')
    .trim()
    .replace(/[^0-9a-fA-F]/g, '')
    .toUpperCase();

const NODE_OTBR_OFFLINE_TIMEOUT_MS = Number(process.env.OTBR_OFFLINE_TIMEOUT_MS || 60 * 60 * 1000);

function isFreshOtbrLastSeen(value) {
  if (!value) return false;

  const ts = new Date(value).getTime();
  return Number.isFinite(ts) && Date.now() - ts <= NODE_OTBR_OFFLINE_TIMEOUT_MS;
}

const deviceCreateSchema = z.object({
  eui64: z.string().min(1, 'EUI64 is required'),
  otbr_id: z.string().min(1, 'OTBR ID is required'),
  node_id: z.string().optional().nullable(),
  group_id: z.string().optional().nullable(),
  lat: z.number().nullable().optional(),
  lon: z.number().nullable().optional(),
});

const deviceUpdateSchema = z.object({
  node_id: z.string().optional(),
  group_id: z.string().optional().nullable(),
  otbr_id: z.string().optional(),
  status: z.enum(['commissioned', 'registered']).optional(),
  fw_version: z.string().optional(),
  lat: z.number().nullable().optional(),
  lon: z.number().nullable().optional(),
});

// -------------------- Controller Functions --------------------

export async function searchFtd(req, res, next) {
  try {
    res.json(await searchFtdDevices(req.query));
  } catch (err) {
    next(err);
  }
}

export async function getFtdFilterOptionsHandler(req, res, next) {
  try {
    res.json(await getFtdFilterOptionsFor(req.query));
  } catch (err) {
    next(err);
  }
}

// List all devices with optional filters
export async function listDevices(req, res, next) {
  try {
    const { q, group, status, lantern_id } = req.query;
    const filter = {};

    if (q) filter.node_id = { [Op.iLike]: `%${q}%` };
    if (group) filter.group_id = group;
    if (status) filter.status = status;

    // ✅ ADD THIS (optional)
    const lanternId = lantern_id ? String(lantern_id).trim().toUpperCase() : null;
    if (lanternId) filter.lantern_id = lanternId;

    const devices = await Device.findAll({
      where: filter,
      order: [['node_id', 'ASC']], // keep existing behavior
      limit: 1000,
    });

    res.json(devices);
  } catch (err) {
    next(err);
  }
}

// export async function listDevices(req, res, next) {
//   try {
//     const { q, group, status } = req.query;
//     const filter = {};

//     if (q) filter.node_id = { [Op.iLike]: `%${q}%` };
//     if (group) filter.group_id = group;
//     if (status) filter.status = status;

//     const devices = await Device.findAll({
//       where: filter,
//       order: [['node_id', 'ASC']],
//       limit: 1000,
//     });

//     res.json(devices);
//   } catch (err) {
//     next(err);
//   }
// }

// Get a single device by node_id
export async function getDevice(req, res, next) {
  try {
    const device = await Device.findOne({ where: { node_id: req.params.id } });
    if (!device) return res.status(404).json({ error: 'Not found' });
    res.json(device);
  } catch (err) {
    next(err);
  }
}

// Create a device (validates & publishes MQTT registration)
export async function createDevice(req, res, next) {
  try {
    const bodyRaw = req.body.device || req.body;
    const body = deviceCreateSchema.parse(bodyRaw);
    const { eui64, node_id, group_id, otbr_id, lat, lon } = body;

    const formattedEui64 = eui64.toUpperCase();

    const exists = await Device.findOne({ where: { eui64: formattedEui64 } });
    if (exists) {
      return res
        .status(409)
        .json({ status: 'skipped', message: `EUI64 ${formattedEui64} already registered.` });
    }

    // Save device to DB first
    const device = await Device.create({
      eui64: formattedEui64,
      node_id: node_id ?? null,
      group_id: group_id ?? null,
      otbr_id,
      lat: typeof lat === 'number' ? lat : null,
      lon: typeof lon === 'number' ? lon : null,
      status: 'registered',
    });

    console.log(`[createDevice] Device ${formattedEui64} saved`);

    // Publish MQTT registration and return immediately
    try {
      const ftdResponse = await publishFTDRegistration({
        eui64: formattedEui64,
        node_id,
        group_id,
        otbr_id,
      });

      res.status(201).json({
        status: 'success',
        message: `Registered EUI64 ${formattedEui64}`,
        device,
        ftdResponse,
      });
    } catch (err) {
      console.warn('[createDevice] MQTT registration failed/timed out:', err.message);
      res.status(201).json({
        status: 'success',
        message: 'Device saved, but registration response not received yet',
        device,
      });
    }
  } catch (err) {
    console.error('[createDevice] Error:', err);
    if (err instanceof z.ZodError) {
      return res
        .status(400)
        .json({ status: 'error', message: 'Validation failed', issues: err.issues });
    }
    res.status(500).json({ status: 'error', message: 'Internal server error', error: err.message });
  }
}

// Update device by eui64 (case-insensitive)
export async function updateDevice(req, res, next) {
  try {
    const body = deviceUpdateSchema.parse(req.body);

    if (!Object.keys(body).length) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    // ✅ normalize param (works whether FE sends lower/upper/with separators)
    const euiNorm = normalizeEui64(req.params.eui64 || req.params.id);
    if (!euiNorm) {
      return res.status(400).json({ error: 'Invalid EUI64' });
    }

    const [updatedCount, updatedRows] = await Device.update(body, {
      // ✅ do case-insensitive match using UPPER(eui64) = UPPER(value)
      where: sqlWhere(fn('upper', col('eui64')), euiNorm),
      returning: true,
    });

    if (updatedCount === 0) {
      return res.status(404).json({ error: `Device ${euiNorm} not found` });
    }

    return res.json({
      message: 'Device updated successfully',
      device: updatedRows[0],
    });
  } catch (err) {
    console.error('[updateDevice] Error:', err);
    if (err instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation failed', issues: err.issues });
    }
    return res.status(500).json({ error: err.message });
  }
}

// export async function updateDevice(req, res, next) {
//   try {
//     const body = deviceUpdateSchema.parse(req.body);

//     if (!Object.keys(body).length) {
//       return res.status(400).json({ error: 'No fields to update' });
//     }

//     const [updatedCount, updatedRows] = await Device.update(body, {
//       where: sequelize.where(
//         sequelize.fn('LOWER', sequelize.col('eui64')),
//         req.params.eui64.toLowerCase()
//       ),
//       returning: true,
//     });

//     if (updatedCount === 0) {
//       return res.status(404).json({ error: `Device ${req.params.eui64} not found` });
//     }

//     res.json({ message: 'Device updated successfully', device: updatedRows[0] });
//   } catch (err) {
//     console.error('[updateDevice] Error:', err);
//     if (err instanceof z.ZodError) {
//       return res.status(400).json({ error: 'Validation failed', issues: err.issues });
//     }
//     res.status(500).json({ error: err.message });
//   }
// }

// Delete device by eui64
// export async function deleteDevice(req, res, next) {
//   try {
//     const deletedCount = await Device.destroy({
//       where: { eui64: req.params.id },
//     });

//     if (deletedCount === 0) {
//       return res.status(404).json({ error: `Device ${req.params.id} not found` });
//     }

//     res.json({ message: `Device ${req.params.id} deleted successfully` });
//   } catch (err) {
//     next(err);
//   }
// }

// Send a command to a device (stub for MQTT)
export async function sendCommand(req, res, next) {
  try {
    const { cmd, value } = req.body;
    // TODO: Implement MQTT publish here
    res.json({ ok: true, node_id: req.params.id, cmd, value });
  } catch (err) {
    next(err);
  }
}

// Fetch node locations from DB
// export async function getNodeLocations(req, res) {
//   try {
//     const devices = await Device.findAll({
//       attributes: ['node_id', 'eui64', 'status', 'lat', 'lon'],
//     });
//     res.json(devices);
//   } catch (err) {
//     console.error('Failed to fetch node locations from DB:', err);
//     res.status(500).json({ error: 'Failed to fetch node locations' });
//   }
// }

// helper: convert stage {h,m,d,en} -> { time: "HH:MM", dim: d }
// - If en === false → hide (time = null, dim = null)
const stageToTimeDim = (stage) => {
  if (!stage) return { time: null, dim: null };

  // Explicitly disabled → do not show
  if (stage.en === false) {
    return { time: null, dim: null };
  }

  const h = Number.isFinite(Number(stage.h)) ? Number(stage.h) : 0;
  const m = Number.isFinite(Number(stage.m)) ? Number(stage.m) : 0;

  const hh = String(h).padStart(2, '0');
  const mm = String(m).padStart(2, '0');

  return {
    time: `${hh}:${mm}`,
    dim: stage.d ?? null,
  };
};

// Fetch node locations from DB + lantern_id + active time profile
export async function getNodeLocations(req, res) {
  try {
    const devices = await Device.findAll({
      attributes: ['node_id', 'eui64', 'status', 'lat', 'lon', 'group_id', 'otbr_id', 'lantern_id'],
    });
    const inventoryAssets = await InventoryAsset.findAll({
      where: {
        asset_type: { [Op.in]: ['lantern', 'node'] },
        status: 'installed',
      },
      raw: true,
    });
    const poleByLantern = new Map();
    const poleByEui64 = new Map();

    inventoryAssets.forEach((asset) => {
      const lanternKey = asset.lantern_id ? String(asset.lantern_id).trim().toUpperCase() : '';
      const euiKey = asset.eui64 ? normalizeEui64(asset.eui64) : '';
      const value = {
        pole_id: asset.pole_id || null,
        arm_slot: asset.arm_slot ?? null,
      };

      if (lanternKey && asset.pole_id && !poleByLantern.has(lanternKey)) {
        poleByLantern.set(lanternKey, value);
      }
      if (euiKey && asset.pole_id && !poleByEui64.has(euiKey)) {
        poleByEui64.set(euiKey, value);
      }
    });

    const result = [];

    for (const dev of devices) {
      const j = dev.toJSON();
      if (j.lat == null || j.lon == null) continue;

      const euiNorm = (j.eui64 || '').toString().replace(/^0x/i, '').toUpperCase();

      const lantern_id = (j.lantern_id || '').toUpperCase();
      const inventoryBinding =
        (lantern_id && poleByLantern.get(lantern_id)) ||
        (euiNorm && poleByEui64.get(euiNorm)) ||
        {};

      let activeProfileId = null;
      let profile = null;

      // 🔍 Pull active profile from lantern_profiles if lantern_id is set
      if (lantern_id) {
        try {
          const ap = await getActiveProfileForLantern(lantern_id);
          if (ap) {
            activeProfileId = ap.active_profile;
            profile = ap.profile;
          }
        } catch (err) {
          console.warn(
            '[getNodeLocations] getActiveProfileForLantern failed for',
            lantern_id,
            err.message,
          );
        }
      }

      const s_on = stageToTimeDim(profile?.t_on);
      const s1 = stageToTimeDim(profile?.t1);
      const s2 = stageToTimeDim(profile?.t2);
      const s3 = stageToTimeDim(profile?.t3);
      const s4 = stageToTimeDim(profile?.t4);
      const s5 = stageToTimeDim(profile?.t5);
      const s_off = stageToTimeDim(profile?.t_off);

      result.push({
        node_id: j.node_id,
        eui64: euiNorm,
        status: j.status,
        lat: j.lat,
        lon: j.lon,

        group: j.group_id ?? null,
        otbr_id: j.otbr_id ?? null,
        lantern_id,
        pole_id: inventoryBinding.pole_id || null,
        arm_slot: inventoryBinding.arm_slot ?? null,

        // 🔥 active profile index from LanternProfile
        active_profile: activeProfileId,

        // time stages (string "HH:MM")
        t_on: s_on.time,
        t1: s1.time,
        t2: s2.time,
        t3: s3.time,
        t4: s4.time,
        t5: s5.time,
        t_off: s_off.time,

        // brightness (dim)
        d_on: s_on.dim,
        d1: s1.dim,
        d2: s2.dim,
        d3: s3.dim,
        d4: s4.dim,
        d5: s5.dim,
        d_off: s_off.dim,
      });
    }

    res.json(result);
  } catch (err) {
    console.error('Failed to fetch node locations from DB:', err);
    res.status(500).json({ error: 'Failed to fetch node locations' });
  }
}

// Fallback: read node locations from JSON file
export async function getNodeLocationsFromFile(req, res) {
  try {
    const filePath = path.resolve('./node_locations.json');
    const data = fs.readFileSync(filePath, 'utf-8');
    const nodes = JSON.parse(data);
    res.json(nodes);
  } catch (err) {
    console.error('Failed to fetch node locations from JSON:', err);
    res.status(500).json({ error: 'Failed to fetch node locations' });
  }
}

// Helper to mirror FE normalizeId
function normalizeId(raw) {
  if (!raw) return null;
  return String(raw).trim().replace(/^0x/i, '').toUpperCase();
}

function safeJsonObject(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeAckStatus(raw, fallback = 'H1') {
  if (raw === null || raw === undefined || raw === '') return fallback;

  const text = String(raw).trim().toUpperCase();
  if (!text) return fallback;

  if (
    ['H1', 'H2', 'H3', 'H4', 'E1', 'E2', 'E3', 'E4', 'NO1', 'NO2', 'NO3', 'OFFLINE'].includes(text)
  ) {
    return text === 'OFFLINE' ? 'Offline' : text;
  }

  const map = {
    '0X10': 'H1',
    10: 'H1',
    '0X11': 'H2',
    11: 'H2',
    '0X12': 'H3',
    12: 'H3',
    '0X13': 'H4',
    13: 'H4',

    '0X30': 'E1',
    30: 'E1',
    48: 'E1',
    '0X31': 'E2',
    31: 'E2',
    49: 'E2',
    '0X32': 'E3',
    32: 'E3',
    '0X33': 'E4',
    33: 'E4',

    '0X50': 'NO1',
    50: 'NO1',
    80: 'NO1',
    '0X51': 'NO2',
    51: 'NO2',
    81: 'NO2',
    '0X52': 'NO3',
    52: 'NO3',
    82: 'NO3',
  };

  return map[text] || fallback;
}

function toFiniteNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeTsMs(raw) {
  if (raw === null || raw === undefined || raw === '') return null;

  if (typeof raw === 'number') {
    return raw > 1e12 ? raw : Math.round(raw * 1000);
  }

  const text = String(raw).trim();
  if (!text) return null;

  if (/^\d+$/.test(text)) {
    const n = Number(text);
    return n > 1e12 ? n : Math.round(n * 1000);
  }

  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

// The newest stored heartbeat per id, in one round trip. This used to be one
// query per lantern, awaited in turn (52 on 26 Oct), which was most of the
// 2.3-3.4 s every map spent on this list.
async function findLatestStoredHeartbeatProfiles(ids) {
  const aliases = [...new Set(ids.map((id) => normalizeId(id)).filter(Boolean))];
  if (!aliases.length) return new Map();

  const rows = await sequelize.query(
    `SELECT a.id AS node_id, h.auto_profile, h.created_at
       FROM unnest(ARRAY[:aliases]::text[]) AS a(id)
       CROSS JOIN LATERAL (
         SELECT auto_profile, created_at FROM heartbeats
          WHERE node_id = a.id ORDER BY created_at DESC LIMIT 1
       ) h`,
    { replacements: { aliases }, type: QueryTypes.SELECT },
  );

  return new Map(rows.map((row) => [row.node_id, row]));
}

// Of one lantern's aliases, the newest stored heartbeat any of them has.
function newestStoredProfile(profiles, ...ids) {
  let newest = null;
  for (const id of new Set(ids.map((value) => normalizeId(value)).filter(Boolean))) {
    const row = profiles.get(id);
    if (row && (!newest || new Date(row.created_at) > new Date(newest.created_at))) newest = row;
  }
  return newest || {};
}

export async function getLatestHeartbeats(req, res) {
  try {
    // ?status_counts=0 (the v2 map) leaves out each row's 24-hour status
    // counts: nothing there reads them, they were 0.86 MB of the 4.9 MB list,
    // and their scan of the night's heartbeats was the slow part of a cold call.
    const withStatusCounts = String(req.query?.status_counts ?? '') !== '0';
    let statusSummaryAggregate = null;
    if (withStatusCounts) {
      try {
        statusSummaryAggregate = await getAllNodeStatusSummaries();
      } catch (error) {
        console.error('[API] heartbeat status summary query failed:', error.message);
      }
    }

    // 1) Load minimal Device info into lookup maps for FTD/LTE nodes.
    const devices = await Device.findAll({
      attributes: ['eui64', 'node_id', 'group_id', 'otbr_id'],
      raw: true,
    });

    const devicesByNode = new Map();
    const devicesByEui = new Map();

    for (const dev of devices) {
      const nNode = normalizeId(dev.node_id);
      const nEui = normalizeId(dev.eui64);

      if (nNode) devicesByNode.set(nNode, dev);
      if (nEui) devicesByEui.set(nEui, dev);
    }

    // 2) Load LatestHeartbeat rows for normal FTD/LTE devices.
    const rows = await LatestHeartbeat.findAll({
      attributes: [
        'node_id',
        'status',
        'ack_code',
        'brightness',
        'vrms',
        'irms',
        'pwr',
        'pf',
        'lat',
        'lon',
        'reported_time',
        'ts_ms',
        'lantern_status',
        'lantern_fault',
        'lantern_fault_code',
        'lantern_fault_label',
        'lantern_fault_status',
        'lantern_expected_pwm',
        'lantern_expected_state',
        'lantern_actual_state',
        'availability_status',
        'lantern_fault_reason',
        'mains_status',
        'power_loss_status',
        'power_loss_reason',
        'blackout_status',
        'blackout_group_id',
        'blackout_incident_id',
        'gps_timefix',
        'auto_profile',
        'control_profile',
      ],
      raw: true,
    });

    const out = {};
    // Rows with no auto_profile of their own, filled from their newest stored
    // heartbeat after the loop in one query.
    const profileFallbacks = [];

    for (const j of rows) {
      if (j.ts_ms != null) j.ts_ms = Number(j.ts_ms);
      const hbKey = normalizeId(j.node_id);

      let dev = null;
      if (hbKey) {
        dev = devicesByNode.get(hbKey) || devicesByEui.get(hbKey) || null;
      }

      const devEui = dev ? normalizeId(dev.eui64) : null;
      const devNode = dev ? normalizeId(dev.node_id) : null;

      const finalEui64 = devEui || hbKey || null;
      const finalNodeId = hbKey || devNode || null;
      const canonicalKey = finalEui64 || finalNodeId;

      if (!canonicalKey) continue;

      const existing = out[canonicalKey];
      const newTs = j.ts_ms != null ? Number(j.ts_ms) : null;
      const oldTs = existing && existing.ts_ms != null ? Number(existing.ts_ms) : null;

      if (existing && oldTs != null && newTs != null && oldTs >= newTs) {
        continue;
      }

      const lanternStatus = j.lantern_status || null;
      const lanternFault =
        typeof j.lantern_fault === 'number'
          ? j.lantern_fault
          : j.lantern_fault != null
            ? Number(j.lantern_fault)
            : null;

      const isFaultyLantern = lanternFault === 1 || lanternStatus === 'FAULTY';

      const rawGroup = dev ? dev.group_id : null;
      const rawOtbr = dev ? dev.otbr_id : null;

      const finalGroup =
        typeof rawGroup === 'string' && rawGroup.trim() !== '' ? rawGroup.trim() : null;

      const finalOtbr =
        typeof rawOtbr === 'string' && rawOtbr.trim() !== '' ? rawOtbr.trim() : null;

      const statusCode = normalizeAckStatus(j.status || j.ack_code || 'H1', 'H1');
      const ackCode = normalizeAckStatus(j.ack_code || statusCode, statusCode);

      const status_counts_24h = withStatusCounts
        ? getStatusSummaryForAliases(
            statusSummaryAggregate,
            canonicalKey,
            finalEui64,
            finalNodeId,
            hbKey,
          )
        : undefined;

      out[canonicalKey] = {
        node_id: finalNodeId,
        eui64: finalEui64,
        status: statusCode,
        ack_code: ackCode,
        brightness: j.brightness ?? null,
        vrms: j.vrms ?? null,
        irms: j.irms ?? null,
        pwr: j.pwr ?? null,
        pf: j.pf ?? null,
        gps_timefix: j.gps_timefix != null ? Number(j.gps_timefix) : null,
        auto_profile: j.auto_profile != null ? Number(j.auto_profile) : null,
        control_profile: j.control_profile ?? null,
        lat: j.lat ?? null,
        lon: j.lon ?? null,
        reported_time: j.reported_time ?? null,
        ts_ms: j.ts_ms ?? null,
        lantern_status: lanternStatus,
        lantern_fault: lanternFault,
        lantern_fault_code: j.lantern_fault_code ?? null,
        lantern_fault_label: j.lantern_fault_label ?? null,
        lantern_fault_status: j.lantern_fault_status ?? null,
        lantern_expected_pwm: j.lantern_expected_pwm ?? null,
        lantern_expected_state: j.lantern_expected_state ?? null,
        lantern_actual_state: j.lantern_actual_state ?? null,
        availability_status: j.availability_status ?? null,
        lantern_fault_reason: j.lantern_fault_reason ?? null,
        mains_status: j.mains_status ?? null,
        power_loss_status: j.power_loss_status ?? null,
        power_loss_reason: j.power_loss_reason ?? null,
        blackout_status: j.blackout_status ?? null,
        blackout_group_id: j.blackout_group_id ?? null,
        blackout_incident_id: j.blackout_incident_id ?? null,
        isFaultyLantern,
        group: finalGroup,
        otbr_id: finalOtbr,
        node_class: 'node-ftd',
        is_node_otbr: false,
        aliases: [canonicalKey, finalEui64, finalNodeId, hbKey].filter(Boolean),
        status_counts_24h,
      };
      if (j.auto_profile == null)
        profileFallbacks.push([canonicalKey, [finalEui64, finalNodeId, hbKey]]);
    }

    if (profileFallbacks.length) {
      const profiles = await findLatestStoredHeartbeatProfiles(
        profileFallbacks.flatMap(([, ids]) => ids),
      );
      for (const [key, ids] of profileFallbacks) {
        const stored = newestStoredProfile(profiles, ...ids);
        if (out[key] && out[key].auto_profile == null && stored.auto_profile != null) {
          out[key].auto_profile = Number(stored.auto_profile);
        }
      }
    }

    // 3) Add NODE_OTBR self heartbeat rows from the OTBR table.
    // NODE_OTBR does not live in LatestHeartbeat because it is not an FTD Device.
    const otbrRows = await Otbr.findAll({ raw: true });

    for (const otbr of otbrRows) {
      const otbrId = typeof otbr.otbr_id === 'string' ? otbr.otbr_id.trim() : null;
      const eui64 = normalizeId(otbr.eui64);

      if (!eui64) continue;

      const dataset = safeJsonObject(otbr.dataset) || {};
      const selfHb =
        safeJsonObject(dataset.last_self_heartbeat) ||
        safeJsonObject(otbr.last_self_heartbeat) ||
        dataset.last_self_heartbeat ||
        otbr.last_self_heartbeat ||
        {};

      const isOnline =
        (otbr.online === true ||
          otbr.isOnline === true ||
          otbr.is_online === true ||
          String(otbr.status || '').toLowerCase() === 'online') &&
        isFreshOtbrLastSeen(otbr.last_seen_at);

      const statusCode = isOnline
        ? normalizeAckStatus(selfHb.ack_code || selfHb.status || otbr.status || 'H1', 'H1')
        : 'Offline';

      const tsMs = normalizeTsMs(
        selfHb.ts_ms ||
          selfHb.timestamp_ms ||
          dataset.last_self_heartbeat_at ||
          otbr.last_seen_at ||
          otbr.updatedAt ||
          otbr.updated_at,
      );

      const vrms =
        selfHb.vrms != null
          ? toFiniteNumber(selfHb.vrms)
          : selfHb.vrms_x100 != null
            ? toFiniteNumber(selfHb.vrms_x100) / 100
            : null;

      const irms =
        selfHb.irms != null
          ? toFiniteNumber(selfHb.irms)
          : selfHb.irms_x100 != null
            ? toFiniteNumber(selfHb.irms_x100) / 100
            : null;

      const pwr =
        selfHb.pwr != null
          ? toFiniteNumber(selfHb.pwr)
          : selfHb.pwr_x10 != null
            ? toFiniteNumber(selfHb.pwr_x10) / 10
            : null;

      const pf =
        selfHb.pf != null
          ? toFiniteNumber(selfHb.pf)
          : selfHb.pf_x100 != null
            ? toFiniteNumber(selfHb.pf_x100) / 100
            : null;

      const brightness = selfHb.brightness != null ? toFiniteNumber(selfHb.brightness) : null;

      const status_counts_24h = withStatusCounts
        ? getStatusSummaryForAliases(statusSummaryAggregate, eui64, otbrId)
        : undefined;

      const locationPayload = safeJsonObject(dataset.last_location_register) || {};
      const lat = toFiniteNumber(
        otbr.lat ?? otbr.latitude ?? locationPayload.lat ?? locationPayload.latitude,
      );
      const lon = toFiniteNumber(
        otbr.lon ?? otbr.longitude ?? locationPayload.lon ?? locationPayload.longitude,
      );
      const persistedHb = out[eui64] || (otbrId ? out[normalizeId(otbrId)] : null) || {};
      const classifiedValue = (field, fallback = null) =>
        persistedHb[field] ?? selfHb[field] ?? fallback;
      const availabilityStatus = isOnline
        ? classifiedValue('availability_status', 'ONLINE')
        : 'OFFLINE';
      const lanternFaultStatus = classifiedValue('lantern_fault_status', 'NORMAL');
      const lanternFault =
        lanternFaultStatus === 'ACTIVE' || Number(classifiedValue('lantern_fault', 0)) === 1
          ? 1
          : 0;

      out[eui64] = {
        node_id: eui64,
        eui64,
        status: statusCode,
        ack_code: statusCode,
        brightness,
        vrms,
        irms,
        pwr,
        pf,
        gps_timefix: null,
        auto_profile: selfHb.auto_profile != null ? Number(selfHb.auto_profile) : null,
        control_profile: selfHb.control_profile ?? selfHb.ctrl_profile ?? null,
        lat,
        lon,
        reported_time: selfHb.timestamp ?? selfHb.reported_time ?? null,
        ts_ms: tsMs,
        lantern_status: classifiedValue(
          'lantern_status',
          lanternFault ? 'FAULTY' : isOnline ? 'HEALTHY' : 'UNKNOWN',
        ),
        lantern_fault: lanternFault,
        lantern_warning: classifiedValue('lantern_warning'),
        lantern_fault_code: classifiedValue('lantern_fault_code'),
        lantern_fault_label: classifiedValue('lantern_fault_label'),
        lantern_fault_status: lanternFaultStatus,
        lantern_expected_pwm: classifiedValue('lantern_expected_pwm'),
        lantern_expected_state: classifiedValue('lantern_expected_state'),
        lantern_actual_state: classifiedValue('lantern_actual_state'),
        availability_status: availabilityStatus,
        lantern_fault_reason: classifiedValue('lantern_fault_reason'),
        mains_status: classifiedValue('mains_status'),
        power_loss_status: classifiedValue('power_loss_status', 'NORMAL'),
        power_loss_reason: classifiedValue('power_loss_reason'),
        blackout_status: classifiedValue('blackout_status', 'NORMAL'),
        blackout_group_id: classifiedValue('blackout_group_id', otbr.group_id ?? null),
        blackout_incident_id: classifiedValue('blackout_incident_id'),
        isFaultyLantern: lanternFault === 1,
        group: otbr.group_id || null,
        group_id: otbr.group_id || null,
        otbr_id: otbrId,
        otbr_type: otbr.otbr_type || 'NODE_OTBR',
        node_class: 'node-otbr',
        node_class_code: '0x01',
        node_class_id: 1,
        is_node_otbr: true,
        online: isOnline,
        aliases: [eui64, otbrId].filter(Boolean),
        status_counts_24h,
      };
    }

    return res.json(out);
  } catch (e) {
    console.error('[API] getLatestHeartbeats failed:', e);
    return res.status(500).json({ error: 'failed_to_fetch_latest_heartbeats' });
  }
}

const HEATMAP_REPLAY_STATUSES = new Set(['H1', 'H2', 'H3', 'H4', 'E1', 'E2', 'E3', 'E4']);
const HEATMAP_REPLAY_MAX_WINDOW_MS = 24 * 60 * 60 * 1000;
// A city-wide replay scans every heartbeat in its window (2-4 minutes on
// 16 Oct). Identical requests share one build and its answer for a minute,
// and at most this many different builds run at once: about 30 piled up that
// afternoon (the lantern card re-sent one on every Kafka heartbeat), filled
// the database pool, and sign-in timed out.
const HEATMAP_REPLAY_MAX_CONCURRENT = 2;
const HEATMAP_REPLAY_CACHE_MS = 60 * 1000;
const heatmapReplayInFlight = new Map();
const heatmapReplayCache = new Map();
// One lantern asked for by its node id or EUI: only its own heartbeats.
const replayNodeFilter = (query = {}) => [
  ...new Set(
    [query.node_id, query.eui64]
      .map((value) =>
        String(value ?? '')
          .trim()
          .replace(/^0x/i, '')
          .toUpperCase(),
      )
      .filter((value) => value && !['DEFAULT', 'NULL', '-'].includes(value)),
  ),
];
const KL_OFFSET_MS = 8 * 60 * 60 * 1000;

function getKualaLumpurDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kuala_Lumpur',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const out = {};
  parts.forEach((part) => {
    if (part.type !== 'literal') out[part.type] = Number(part.value);
  });
  return out;
}

function klWallTimeToUtcMs({ year, month, day, hour, minute = 0, second = 0 }) {
  return Date.UTC(year, month - 1, day, hour, minute, second) - KL_OFFSET_MS;
}

function defaultLastNightReplayRange() {
  const { year, month, day } = getKualaLumpurDateParts();
  const todayKlMidnightUtcMs = klWallTimeToUtcMs({ year, month, day, hour: 0 });
  const yesterday = new Date(todayKlMidnightUtcMs - 24 * 60 * 60 * 1000 + KL_OFFSET_MS);

  const y = {
    year: yesterday.getUTCFullYear(),
    month: yesterday.getUTCMonth() + 1,
    day: yesterday.getUTCDate(),
  };

  return {
    startMs: klWallTimeToUtcMs({ ...y, hour: 18 }),
    endMs: klWallTimeToUtcMs({ year, month, day, hour: 7 }),
  };
}

function parseReplayRange(query) {
  const defaults = defaultLastNightReplayRange();
  const startMs = query.start ? Date.parse(String(query.start)) : defaults.startMs;
  const endMs = query.end ? Date.parse(String(query.end)) : defaults.endMs;
  const bucketMinutes = Number(query.bucket_minutes || 15);

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { error: 'Invalid start or end timestamp' };
  }

  if (endMs <= startMs) {
    return { error: 'Replay end must be after start' };
  }

  if (endMs - startMs > HEATMAP_REPLAY_MAX_WINDOW_MS) {
    return { error: 'Replay range must be 24 hours or less' };
  }

  if (!Number.isInteger(bucketMinutes) || bucketMinutes < 1 || bucketMinutes > 60) {
    return { error: 'bucket_minutes must be an integer between 1 and 60' };
  }

  return { startMs, endMs, bucketMinutes };
}

function makeEmptyReplayFrame(startMs, bucketMs) {
  const endMs = startMs + bucketMs;
  return {
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    feature_count: 0,
    data: {
      type: 'FeatureCollection',
      features: [],
    },
  };
}

/**
 * GET /api/devices/heatmap-replay
 * Returns historical heartbeat heatmap frames for replay mode.
 */
export async function getNetworkHeatmapReplay(req, res) {
  try {
    const parsed = parseReplayRange(req.query || {});
    if (parsed.error) {
      return res.status(400).json({ error: parsed.error });
    }

    const { startMs, endMs, bucketMinutes } = parsed;
    const parlimen = String(req.query?.parlimen || '').trim();
    const nodes = replayNodeFilter(req.query || {});
    const key = JSON.stringify([startMs, endMs, bucketMinutes, parlimen.toUpperCase(), nodes]);

    const cached = heatmapReplayCache.get(key);
    if (cached && Date.now() - cached.at < HEATMAP_REPLAY_CACHE_MS) return res.json(cached.body);
    let build = heatmapReplayInFlight.get(key);
    if (!build) {
      if (!nodes.length && heatmapReplayInFlight.size >= HEATMAP_REPLAY_MAX_CONCURRENT) {
        res.set('Retry-After', '30');
        return res.status(503).json({
          error: 'heatmap_replay_busy',
          message: 'The heatmap replay is busy. Try again shortly.',
        });
      }
      build = buildNetworkHeatmapReplay({ startMs, endMs, bucketMinutes, parlimen, nodes });
      heatmapReplayInFlight.set(key, build);
      build
        .then((body) => {
          heatmapReplayCache.set(key, { at: Date.now(), body });
          for (const [cachedKey, entry] of heatmapReplayCache) {
            if (Date.now() - entry.at >= HEATMAP_REPLAY_CACHE_MS)
              heatmapReplayCache.delete(cachedKey);
          }
        })
        .catch(() => {})
        .finally(() => heatmapReplayInFlight.delete(key));
    }
    return res.json(await build);
  } catch (err) {
    console.error('[API] getNetworkHeatmapReplay failed:', err);
    return res.status(500).json({ error: 'failed_to_fetch_heatmap_replay' });
  }
}

async function buildNetworkHeatmapReplay({ startMs, endMs, bucketMinutes, parlimen, nodes }) {
  const bucketMs = bucketMinutes * 60 * 1000;
  const frameCount = Math.max(1, Math.ceil((endMs - startMs) / bucketMs));

  const whereParlimen = parlimen
    ? "AND upper(coalesce(nullif(btrim(d.parlimen), ''), o.parlimen, '')) = upper(:parlimen)"
    : '';
  // heartbeats_upper_node_created_idx: one lantern is an index range.
  const whereNodes = nodes.length ? 'AND upper(h.node_id::text) IN (:nodes)' : '';

  const rows = await sequelize.query(
    `
      SELECT
        h.node_id AS heartbeat_node_id,
        h.otbr_id AS heartbeat_otbr_id,
        h.ack_code,
        h.created_at,
        d.eui64,
        d.node_id AS device_node_id,
        d.otbr_id AS device_otbr_id,
        d.lat,
        d.lon,
        coalesce(nullif(btrim(d.parlimen), ''), o.parlimen) AS parlimen
      FROM heartbeats h
      LEFT JOIN devices d
        ON upper(d.node_id) = upper(h.node_id)
        OR upper(d.eui64) = upper(h.node_id)
      LEFT JOIN otbrs o
        ON o.otbr_id = coalesce(h.otbr_id, d.otbr_id)
      WHERE h.created_at >= :start
        AND h.created_at < :end
        ${whereParlimen}
        ${whereNodes}
      ORDER BY h.created_at ASC
    `,
    {
      type: QueryTypes.SELECT,
      replacements: {
        start: new Date(startMs),
        end: new Date(endMs),
        parlimen,
        nodes,
      },
    },
  );

  const frames = Array.from({ length: frameCount }, (_, index) =>
    makeEmptyReplayFrame(startMs + index * bucketMs, bucketMs),
  );

  let skippedNoLocation = 0;
  let skippedStatus = 0;

  for (const row of rows) {
    const createdMs = new Date(row.created_at).getTime();
    if (!Number.isFinite(createdMs) || createdMs < startMs || createdMs >= endMs) continue;

    const lat = Number(row.lat);
    const lon = Number(row.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      skippedNoLocation += 1;
      continue;
    }

    const status = normalizeAckStatus(row.ack_code, null);
    if (!status || !HEATMAP_REPLAY_STATUSES.has(status)) {
      skippedStatus += 1;
      continue;
    }

    const frameIndex = Math.min(
      frames.length - 1,
      Math.max(0, Math.floor((createdMs - startMs) / bucketMs)),
    );

    const eui64 = normalizeId(row.eui64);
    const nodeId = normalizeId(row.device_node_id || row.heartbeat_node_id);
    const otbrId = String(row.heartbeat_otbr_id || row.device_otbr_id || '').trim();
    const id = eui64 || nodeId || `${row.heartbeat_node_id || 'node'}-${createdMs}`;

    frames[frameIndex].data.features.push({
      type: 'Feature',
      id: `${id}-${createdMs}`,
      geometry: {
        type: 'Point',
        coordinates: [lon, lat],
      },
      properties: {
        id,
        eui64,
        node_id: nodeId,
        otbr_id: otbrId,
        parlimen: row.parlimen || null,
        ack_code: status,
        status,
        heatmap_status: status,
        derived_status: status,
        is_online: true,
        replay_ts_ms: createdMs,
        replay_time: new Date(createdMs).toISOString(),
      },
    });
    frames[frameIndex].feature_count += 1;
  }

  return {
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString(),
    bucket_minutes: bucketMinutes,
    parlimen: parlimen || null,
    ...(nodes.length ? { nodes } : {}),
    frame_count: frames.length,
    total_features: frames.reduce((sum, frame) => sum + frame.feature_count, 0),
    skipped: {
      no_location: skippedNoLocation,
      unsupported_status: skippedStatus,
    },
    frames,
  };
}

function normalizeHexId(value) {
  return String(value || '')
    .trim()
    .replace(/[^0-9a-fA-F]/g, '')
    .toUpperCase();
}

async function findDeviceForPoll({ targetType, targetValue, paramId }) {
  const rawValue = targetValue || paramId;
  const normalizedValue = normalizeHexId(rawValue);

  if (!normalizedValue) return null;

  if (targetType === 'eui64') {
    return Device.findOne({
      where: sqlWhere(fn('upper', col('eui64')), normalizedValue),
    });
  }

  if (targetType === 'node_id') {
    return Device.findOne({
      where: sqlWhere(fn('upper', col('node_id')), normalizedValue),
    });
  }

  return Device.findOne({
    where: {
      [Op.or]: [
        sqlWhere(fn('upper', col('eui64')), normalizedValue),
        sqlWhere(fn('upper', col('node_id')), normalizedValue),
      ],
    },
  });
}

/**
 * POST /api/devices/poll-heartbeat
 * POST /api/devices/:id/poll-heartbeat
 *
 * Body examples:
 *   { "target_type":"eui64", "target_value":"E4B323FFFE876190" }
 *   { "target_type":"node_id", "target_value":"0001" }
 *   { "otbr_id":"otbr-876164", "target_eui64":"E4B323FFFE876190" }
 *
 * This does not directly create a heartbeat. It asks the registered parent
 * Node-OTBR to poll the Node-FTD over Thread CoAP. The normal MQTT heartbeat
 * path updates the DB/UI when the FTD responds.
 */
export async function pollNodeFtdHeartbeat(req, res, next) {
  try {
    const body = req.body || {};
    const targetType = String(body.target_type || (body.target_eui64 || body.eui64 ? 'eui64' : ''))
      .trim()
      .toLowerCase();
    const targetValue =
      body.target_value || body.target_eui64 || body.eui64 || body.node_id || req.params.id;
    const requestId = body.request_id || null;
    const reason = body.reason || 'manual_poll';
    const targetIpv6 = body.target_ipv6 || body.ftd_ipv6 || null;

    if (!targetValue) {
      return res.status(400).json({
        error: 'target_value, target_eui64, eui64, node_id, or URL id is required',
      });
    }

    if (targetType && !['eui64', 'node_id'].includes(targetType)) {
      return res.status(400).json({
        error: 'target_type must be eui64 or node_id',
      });
    }

    let device = await findDeviceForPoll({
      targetType: targetType || null,
      targetValue,
      paramId: req.params.id,
    });

    /* If the caller directly sends target_eui64 but the Device row is not found,
       reject. The Node-OTBR path intentionally requires DB ownership binding. */
    if (!device) {
      return res.status(404).json({
        error: 'device_not_found',
        target_type: targetType || 'auto',
        target_value: String(targetValue),
      });
    }

    const otbrId = body.otbr_id || device.otbr_id;
    if (!otbrId) {
      return res.status(400).json({
        error: 'device_not_bound_to_otbr',
        eui64: device.eui64,
        node_id: device.node_id,
      });
    }

    const otbr = await Otbr.findOne({ where: { otbr_id: otbrId } });
    if (!otbr) {
      return res.status(404).json({
        error: 'otbr_not_found',
        otbr_id: otbrId,
      });
    }

    if (body.otbr_id && device.otbr_id && body.otbr_id !== device.otbr_id) {
      return res.status(409).json({
        error: 'device_bound_to_different_otbr',
        requested_otbr_id: body.otbr_id,
        registered_otbr_id: device.otbr_id,
        eui64: device.eui64,
      });
    }

    const publishResult = await publishFtdHeartbeatPoll({
      otbrId,
      targetEui64: device.eui64,
      targetNodeId: device.node_id,
      targetIpv6,
      requestId,
      reason,
    });

    return res.status(202).json({
      status: 'queued',
      message: 'Node-FTD heartbeat poll request published to Node-OTBR',
      otbr_id: otbrId,
      eui64: device.eui64,
      node_id: device.node_id,
      topic: publishResult.topic,
      request_id: publishResult.payload.request_id,
      payload: publishResult.payload,
    });
  } catch (err) {
    console.error('[DevicePoll] pollNodeFtdHeartbeat error:', err);
    return next(err);
  }
}

/**
 * POST /api/devices/poll-all-heartbeats
 *
 * Body examples:
 *   { "otbr_id":"otbr-876164" }
 *   { "otbr_id":"all", "reason":"manual_poll_all" }
 *
 * The server does not poll each FTD directly. It asks each selected Node-OTBR
 * to poll its local commissioned FTD registry sequentially over Thread CoAP.
 */
export async function pollAllNodeFtdHeartbeats(req, res, next) {
  try {
    const body = req.body || {};
    const requestedOtbrId = String(body.otbr_id || body.otbrId || 'all').trim();
    const reason = body.reason || 'manual_poll_all';
    const intervalMs = body.interval_ms || body.intervalMs || 1000;
    const timeoutMs = body.timeout_ms || body.timeoutMs || 3000;

    let otbrs = [];

    if (!requestedOtbrId || requestedOtbrId.toLowerCase() === 'all') {
      otbrs = await Otbr.findAll();
    } else {
      const otbr = await Otbr.findOne({ where: { otbr_id: requestedOtbrId } });
      if (otbr) otbrs = [otbr];
    }

    if (!otbrs.length) {
      return res.status(404).json({
        error: 'otbr_not_found',
        otbr_id: requestedOtbrId || 'all',
      });
    }

    const results = [];

    for (const otbr of otbrs) {
      const otbrId = otbr.otbr_id;
      if (!otbrId) continue;

      const publishResult = await publishFtdHeartbeatPollAll({
        otbrId,
        reason,
        intervalMs,
        timeoutMs,
        requestId: body.request_id || null,
      });

      results.push({
        otbr_id: otbrId,
        topic: publishResult.topic,
        request_id: publishResult.payload.request_id,
        payload: publishResult.payload,
      });
    }

    return res.status(202).json({
      status: 'queued',
      message: 'Poll-all heartbeat request published to Node-OTBR gateway(s)',
      count: results.length,
      results,
    });
  } catch (err) {
    console.error('[DevicePoll] pollAllNodeFtdHeartbeats error:', err);
    return next(err);
  }
}

async function deleteRowsByNormalizedIdentity({ transaction, eui64, node_id, lantern_id }) {
  const euiUp = normalizeEui64(eui64);
  const nodeUp = normalizeEui64(node_id || eui64);
  const lanternUp = lantern_id ? String(lantern_id).trim().toUpperCase() : null;

  const identityValues = Array.from(new Set([euiUp, nodeUp].filter(Boolean)));

  const summary = [];

  /*
   * Safety:
   * - Do not delete from otbr table.
   * - Delete devices table last manually.
   * - Only target known identity columns.
   */
  const targetColumns = [
    'eui64',
    'node_id',
    'target_id',
    'target_eui64',
    'ftd_eui64',
    'identity_key',
  ];

  const [columns] = await sequelize.query(
    `
    SELECT table_schema, table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND column_name IN (:targetColumns)
      AND table_name NOT IN ('otbrs', 'otbr', 'devices')
    ORDER BY table_name, column_name
    `,
    {
      replacements: { targetColumns },
      transaction,
    },
  );

  for (const colInfo of columns) {
    const { table_schema, table_name, column_name } = colInfo;

    const sql = `
      DELETE FROM "${table_schema}"."${table_name}"
      WHERE UPPER(
        REPLACE(
          REPLACE(
            REPLACE(CAST("${column_name}" AS TEXT), ':', ''),
          '-', ''),
        ' ', '')
      ) IN (:identityValues)
    `;

    const [, metadata] = await sequelize.query(sql, {
      replacements: { identityValues },
      transaction,
    });

    const count = Number(metadata?.rowCount || 0);

    if (count > 0) {
      summary.push({
        table: table_name,
        column: column_name,
        deleted: count,
      });
    }
  }

  /*
   * Optional lantern cleanup.
   * Only deletes rows that directly reference this device lantern_id.
   */
  if (lanternUp) {
    const [lanternColumns] = await sequelize.query(
      `
      SELECT table_schema, table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND column_name = 'lantern_id'
        AND table_name NOT IN ('devices')
      ORDER BY table_name
      `,
      { transaction },
    );

    for (const colInfo of lanternColumns) {
      const { table_schema, table_name, column_name } = colInfo;

      const sql = `
        DELETE FROM "${table_schema}"."${table_name}"
        WHERE UPPER(CAST("${column_name}" AS TEXT)) = :lanternUp
      `;

      const [, metadata] = await sequelize.query(sql, {
        replacements: { lanternUp },
        transaction,
      });

      const count = Number(metadata?.rowCount || 0);

      if (count > 0) {
        summary.push({
          table: table_name,
          column: column_name,
          deleted: count,
        });
      }
    }
  }

  return summary;
}

// Delete device by eui64
// Flow:
// 1. Find device case-insensitively.
// 2. Send delete/decommission command to the bound OTBR.
// 3. Wait for OTBR ack.
// 4. Delete from DB only after ack.
//
// R5_OTBR:
//   Existing behavior is preserved.
//
// NODE_OTBR:
//   mqttHandler.requestFTDDeletion() sends action=ftd_leave_network
//   to otbr/{otbr_id}/delete_ftd.
// Delete device by eui64
// Flow:
// 1. Find device.
// 2. Ask OTBR to delete/decommission first.
// 3. If OTBR confirms, clean all DB rows related to the EUI64/node_id.
// 4. Delete devices row last.
export async function deleteDevice(req, res, next) {
  try {
    const euiUp = normalizeEui64(req.params.id || req.params.eui64);

    if (!euiUp || euiUp.length !== 16) {
      return res.status(400).json({
        error: 'invalid_eui64',
        message: 'Invalid EUI64',
      });
    }

    const device = await Device.findOne({
      where: sqlWhere(fn('upper', col('eui64')), euiUp),
    });

    if (!device) {
      return res.status(404).json({
        error: 'device_not_found',
        message: `Device ${euiUp} not found`,
      });
    }

    const deviceJson = device.toJSON();
    const otbr_id = deviceJson.otbr_id;
    const node_id = deviceJson.node_id || euiUp;
    const lantern_id = deviceJson.lantern_id || null;

    if (!otbr_id) {
      return res.status(400).json({
        error: 'missing_otbr_id',
        message: `Device ${euiUp} has no OTBR binding`,
      });
    }

    const ack = await requestFTDDeletion({
      eui64: euiUp,
      node_id,
      otbr_id,
      timeoutMs: Number(process.env.FTD_DELETE_ACK_TIMEOUT_MS || 6000),
    });

    if (!ack.ok) {
      return res.status(502).json({
        error: 'otbr_delete_failed',
        message: `OTBR did not confirm deletion for ${euiUp} (reason: ${ack.reason || 'unknown'})`,
        ack,
      });
    }

    const cleanupSummary = await sequelize.transaction(async (transaction) => {
      const relatedDeleted = await deleteRowsByNormalizedIdentity({
        transaction,
        eui64: euiUp,
        node_id,
        lantern_id,
      });

      const deletedDeviceCount = await Device.destroy({
        where: sqlWhere(fn('upper', col('eui64')), euiUp),
        transaction,
      });

      return {
        relatedDeleted,
        deviceDeleted: deletedDeviceCount,
      };
    });

    return res.json({
      ok: true,
      message: `Device ${euiUp} and related records deleted successfully`,
      eui64: euiUp,
      node_id,
      lantern_id,
      otbr_id,
      ack,
      cleanup: cleanupSummary,
    });
  } catch (err) {
    console.error('[deleteDevice] Error:', err);
    return next(err);
  }
}
// Delete device by eui64 (MQTT -> OTBR first, then DB)
// export async function deleteDevice(req, res, next) {
//   try {
//     const euiUp = req.params.id.toUpperCase();

//     const device = await Device.findOne({ where: { eui64: euiUp } });
//     if (!device) return res.status(404).json({ error: `Device ${euiUp} not found` });

//     const { otbr_id, node_id } = device;

//     // ask OTBR first, wait for ack (timeout -> 502)
//     const ack = await requestFTDDeletion({ eui64: euiUp, node_id, otbr_id, timeoutMs: 6000 });
//     if (!ack.ok) {
//       return res.status(502).json({
//         error: 'otbr_delete_failed',
//         message: `OTBR did not confirm deletion for ${euiUp} (reason: ${ack.reason || 'unknown'})`,
//       });
//     }

//     // then delete from DB
//     const deletedCount = await Device.destroy({ where: { eui64: euiUp } });
//     if (deletedCount === 0) {
//       return res.json({ message: `Device ${euiUp} already removed (DB)` });
//     }
//     return res.json({ message: `Device ${euiUp} deleted successfully` });
//   } catch (err) { next(err); }
// }

//Set Lantern ID for device by EUI64 modal
// POST /api/devices/set-lantern-id
export async function setLanternId(req, res, next) {
  try {
    const { eui64, lanternId } = req.body;

    if (!eui64 || !lanternId) {
      return res.status(400).json({ error: 'EUI64 and Lantern ID are required' });
    }

    const euiNorm = normalizeEui64(eui64);

    const device = await Device.findOne({
      where: sqlWhere(fn('upper', col('eui64')), euiNorm),
    });

    if (!device) {
      return res.status(404).json({ error: `Device ${euiNorm} not found` });
    }

    device.lantern_id = lanternId.trim().toUpperCase();
    await device.save();

    console.log(`[setLanternId] Lantern ID ${lanternId} saved for ${euiNorm}`);

    return res.json({
      message: 'Lantern ID saved successfully',
      eui64: euiNorm,
      lantern_id: device.lantern_id,
    });
  } catch (err) {
    console.error('[setLanternId] Error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
