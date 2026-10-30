import { Op, fn, col, where as sqlWhere } from 'sequelize';
import crypto from 'crypto';
import { z } from 'zod';
import {
  Device,
  InventoryAsset,
  InventoryItem,
  InventoryPole,
  LanternModel,
  LatestHeartbeat,
  OTBR,
} from '../models/index.js';
import { bindLanternToFtd } from '../services/lanternService.js';

const STALE_HEARTBEAT_MS = 30 * 60 * 1000;
const OTBR_OFFLINE_TIMEOUT_MS = Number(process.env.OTBR_OFFLINE_TIMEOUT_MS || 60 * 60 * 1000);

const poleStatusValues = ['planned', 'active', 'maintenance', 'retired'];
const poleArmValues = [1, 2, 3, 4];
const assetTypeValues = ['pole', 'lantern', 'node', 'driver', 'sensor', 'otbr', 'spare_part'];
const assetStatusValues = ['spare', 'installed', 'faulty', 'retired'];

const poleCreateSchema = z.object({
  pole_id: z.string().trim().min(1, 'pole_id is required'),
  parlimen: z.string().trim().optional().nullable(),
  site: z.string().trim().optional().nullable(),
  area: z.string().trim().optional().nullable(),
  lat: z.coerce.number().optional().nullable(),
  lon: z.coerce.number().optional().nullable(),
  arm_count: z.coerce
    .number()
    .int()
    .refine((value) => poleArmValues.includes(value), {
      message: 'arm_count must be 1, 2, 3, or 4',
    })
    .optional(),
  status: z.enum(poleStatusValues).optional(),
  notes: z.string().trim().optional().nullable(),
});

const poleUpdateSchema = poleCreateSchema.omit({ pole_id: true }).partial();

const assetCreateSchema = z.object({
  asset_type: z.enum(assetTypeValues),
  lantern_model_id: z.coerce.number().int().positive().optional().nullable(),
  model: z.string().trim().optional().nullable(),
  brand: z.string().trim().optional().nullable(),
  serial_number: z.string().trim().optional().nullable(),
  rated_power_w: z.coerce
    .number()
    .positive('rated_power_w must be greater than 0')
    .optional()
    .nullable(),
  status: z.enum(assetStatusValues).optional(),
  pole_id: z.string().trim().optional().nullable(),
  arm_slot: z.coerce
    .number()
    .int()
    .refine((value) => poleArmValues.includes(value), {
      message: 'arm_slot must be 1, 2, 3, or 4',
    })
    .optional()
    .nullable(),
  lantern_id: z.string().trim().optional().nullable(),
  eui64: z.string().trim().optional().nullable(),
  cost: z.coerce.number().optional().nullable(),
  installed_at: z.coerce.date().optional().nullable(),
  notes: z.string().trim().optional().nullable(),
});

const assetUpdateSchema = assetCreateSchema.partial();

const bindLanternSchema = z.object({
  lantern_id: z.string().trim().min(1, 'lantern_id is required'),
  arm_slot: z.coerce
    .number()
    .int()
    .refine((value) => poleArmValues.includes(value), {
      message: 'arm_slot must be 1, 2, 3, or 4',
    }),
  lantern_model_id: z.coerce.number().int().positive().optional().nullable(),
  model: z.string().trim().optional().nullable(),
  brand: z.string().trim().optional().nullable(),
  serial_number: z.string().trim().optional().nullable(),
  rated_power_w: z.coerce
    .number()
    .positive('rated_power_w must be greater than 0')
    .optional()
    .nullable(),
  installed_at: z.coerce.date().optional().nullable(),
  notes: z.string().trim().optional().nullable(),
});

const lanternModelSchema = z.object({
  model_code: z.string().trim().min(1, 'model_code is required'),
  brand: z.string().trim().optional().nullable(),
  model_name: z.string().trim().optional().nullable(),
  rated_power_w: z.coerce.number().positive('rated_power_w must be greater than 0'),
  notes: z.string().trim().optional().nullable(),
});

const lanternModelUpdateSchema = lanternModelSchema.partial();

const bindNodeSchema = z.object({
  eui64: z.string().trim().min(1, 'eui64 is required'),
  node_class: z.string().trim().optional().nullable(),
  otbr_id: z.string().trim().optional().nullable(),
  group_id: z.string().trim().optional().nullable(),
});

const norm = (value) => String(value || '').trim();
const normUpper = (value) => norm(value).toUpperCase();
const normHex = (value) =>
  norm(value)
    .replace(/^0x/i, '')
    .replace(/[^0-9a-fA-F]/g, '')
    .toUpperCase();
const compactId = (value) =>
  norm(value)
    .replace(/^0x/i, '')
    .replace(/[^0-9a-zA-Z]/g, '')
    .toUpperCase();

function plain(record) {
  return typeof record?.toJSON === 'function' ? record.toJSON() : record;
}

function ciEquals(columnName, value) {
  return sqlWhere(fn('upper', col(columnName)), normUpper(value));
}

function requestBaseUrl(req) {
  return (
    process.env.QR_BASE_URL ||
    process.env.PUBLIC_BASE_URL ||
    process.env.BACKEND_URL ||
    `${req.protocol}://${req.get('host')}`
  ).replace(/\/+$/, '');
}

function frontendBaseUrl() {
  return (process.env.FRONTEND_URL || '').replace(/\/+$/, '');
}

function qrPayloadUrl(req, qrCodeId) {
  return `${requestBaseUrl(req)}/qr/${encodeURIComponent(qrCodeId)}`;
}

function randomQrSuffix() {
  return crypto.randomBytes(4).toString('hex').toUpperCase();
}

function assetQrPrefix(assetType) {
  const type = norm(assetType).toLowerCase();
  if (type === 'lantern') return 'LAN';
  if (type === 'node') return 'NOD';
  if (type === 'otbr') return 'OTB';
  if (type === 'driver') return 'DRV';
  if (type === 'sensor') return 'SNS';
  if (type === 'spare_part') return 'SPR';
  return 'AST';
}

function desiredPoleQrId(poleId) {
  return `POL-${compactId(poleId) || randomQrSuffix()}`;
}

function desiredAssetQrId(payload = {}) {
  const identity = compactId(
    payload.lantern_id || payload.eui64 || payload.serial_number || randomQrSuffix(),
  );
  return `${assetQrPrefix(payload.asset_type)}-${identity}`;
}

async function qrIdExists(qrCodeId) {
  const [pole, asset] = await Promise.all([
    InventoryPole.findOne({ where: ciEquals('qr_code_id', qrCodeId) }),
    InventoryAsset.findOne({ where: ciEquals('qr_code_id', qrCodeId) }),
  ]);
  return Boolean(pole || asset);
}

async function generateUniqueQrId(desired) {
  let qrCodeId = desired;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (!(await qrIdExists(qrCodeId))) return qrCodeId;
    qrCodeId = `${desired}-${attempt + 2}`;
  }
  return `${desired}-${randomQrSuffix()}`;
}

async function withPoleQrIdentity(payload, req) {
  if (payload.qr_code_id) return payload;
  const qr_code_id = await generateUniqueQrId(desiredPoleQrId(payload.pole_id));
  return {
    ...payload,
    qr_code_id,
    qr_payload_url: qrPayloadUrl(req, qr_code_id),
  };
}

async function withAssetQrIdentity(payload, req) {
  if (payload.qr_code_id) return payload;
  const qr_code_id = await generateUniqueQrId(desiredAssetQrId(payload));
  return {
    ...payload,
    qr_code_id,
    qr_payload_url: qrPayloadUrl(req, qr_code_id),
  };
}

function heartbeatAgeMs(heartbeat) {
  const ts = Number(heartbeat?.ts_ms || 0);
  if (!ts) return null;
  return Date.now() - ts;
}

function ftdHealth(device, heartbeat) {
  if (!device?.node_id) return 'unbound';
  if (!heartbeat) return 'offline';
  const age = heartbeatAgeMs(heartbeat);
  if (age !== null && age > STALE_HEARTBEAT_MS) return 'stale';
  const hbStatus = norm(heartbeat.status).toLowerCase();
  if (hbStatus.includes('offline') || hbStatus.includes('fail')) return 'offline';
  return 'online';
}

function otbrHealth(otbr) {
  const lastSeenAgeMs = otbr?.last_seen_at
    ? heartbeatAgeMs({ ts_ms: new Date(otbr.last_seen_at).getTime() })
    : null;

  if (otbr?.online === true && lastSeenAgeMs !== null && lastSeenAgeMs <= OTBR_OFFLINE_TIMEOUT_MS) {
    return 'online';
  }
  if (otbr?.last_seen_at) return 'offline';
  return 'unbound';
}

function bestLocation({ pole, device, otbr, heartbeat }) {
  const lat = pole?.lat ?? device?.lat ?? otbr?.lat ?? heartbeat?.lat ?? null;
  const lon = pole?.lon ?? device?.lon ?? otbr?.lon ?? heartbeat?.lon ?? null;
  return {
    lat,
    lon,
    missing: lat === null || lat === undefined || lon === null || lon === undefined,
  };
}

function latestSeenFor({ heartbeat, otbr, device }) {
  if (heartbeat?.ts_ms) return new Date(Number(heartbeat.ts_ms)).toISOString();
  if (otbr?.last_seen_at) return otbr.last_seen_at;
  if (device?.updatedAt) return device.updatedAt;
  return null;
}

function makeDeviceRow({ pole = null, asset = null, device, heartbeat, gateway = null }) {
  const loc = bestLocation({ pole, device, heartbeat });
  const health = ftdHealth(device, heartbeat);
  // The device's own parliament, else its gateway's (models/Device.js).
  const parlimen = pole?.parlimen || device.parlimen || gateway?.parlimen || null;
  return {
    row_id: `device:${device.eui64}`,
    source: pole ? 'inventory' : 'device',
    parlimen,
    pole_id: pole?.pole_id || asset?.pole_id || null,
    pole_status: pole?.status || null,
    arm_count: pole?.arm_count || null,
    arm_slot: asset?.arm_slot || null,
    site: pole?.site || null,
    area: pole?.area || null,
    asset_id: asset?.id || null,
    asset_type: asset?.asset_type || 'node',
    asset_status: asset?.status || device.status || 'registered',
    lantern_id: asset?.lantern_id || device.lantern_id || null,
    node_id: device.node_id || null,
    eui64: device.eui64 || asset?.eui64 || null,
    node_class: 'NODE_FTD',
    otbr_id: device.otbr_id || null,
    group_id: device.group_id || null,
    lat: loc.lat,
    lon: loc.lon,
    missing_location: loc.missing,
    health,
    last_seen_at: latestSeenFor({ heartbeat, device }),
    heartbeat: heartbeat || null,
    live: device,
    pole,
    asset,
  };
}

function makeOtbrRow({ pole = null, asset = null, otbr }) {
  const loc = bestLocation({ pole, otbr });
  const parlimen = pole?.parlimen || otbr.parlimen || null;
  return {
    row_id: `otbr:${otbr.otbr_id}`,
    source: pole ? 'inventory' : 'otbr',
    parlimen,
    pole_id: pole?.pole_id || asset?.pole_id || null,
    pole_status: pole?.status || null,
    arm_count: pole?.arm_count || null,
    arm_slot: asset?.arm_slot || null,
    site: pole?.site || null,
    area: pole?.area || null,
    asset_id: asset?.id || null,
    asset_type: asset?.asset_type || 'otbr',
    asset_status: asset?.status || otbr.status || 'registered',
    lantern_id: asset?.lantern_id || otbr.lantern_id || null,
    node_id: otbr.otbr_id || null,
    eui64: otbr.eui64 || asset?.eui64 || null,
    node_class: otbr.otbr_type || 'NODE_OTBR',
    otbr_id: otbr.otbr_id || null,
    group_id: otbr.group_id || null,
    lat: loc.lat,
    lon: loc.lon,
    missing_location: loc.missing,
    health: otbrHealth(otbr),
    last_seen_at: latestSeenFor({ otbr }),
    heartbeat: null,
    live: otbr,
    pole,
    asset,
  };
}

function makeAssetOnlyRow({ pole = null, asset }) {
  const loc = bestLocation({ pole });
  return {
    row_id: `asset:${asset.id}`,
    source: 'inventory',
    parlimen: pole?.parlimen || null,
    pole_id: pole?.pole_id || asset.pole_id || null,
    pole_status: pole?.status || null,
    arm_count: pole?.arm_count || null,
    arm_slot: asset.arm_slot || null,
    site: pole?.site || null,
    area: pole?.area || null,
    asset_id: asset.id,
    asset_type: asset.asset_type,
    asset_status: asset.status,
    lantern_id: asset.lantern_id || null,
    node_id: null,
    eui64: asset.eui64 || null,
    node_class: asset.asset_type === 'otbr' ? 'NODE_OTBR' : null,
    otbr_id: null,
    group_id: null,
    lat: loc.lat,
    lon: loc.lon,
    missing_location: loc.missing,
    health: asset.status === 'installed' ? 'unbound' : asset.status,
    last_seen_at: asset.updatedAt || null,
    heartbeat: null,
    live: null,
    pole,
    asset,
  };
}

function applyDashboardFilters(rows, query = {}) {
  const q = normUpper(query.q);
  const assetType = norm(query.asset_type);
  const status = norm(query.status);
  const group = normUpper(query.group);
  const otbr = norm(query.otbr);
  const parlimen = normUpper(query.parlimen);
  const pole = normUpper(query.pole || query.pole_id);
  const quality = norm(query.quality);

  return rows.filter((row) => {
    if (assetType && row.asset_type !== assetType && row.node_class !== assetType) return false;
    if (
      status &&
      row.asset_status !== status &&
      row.health !== status &&
      row.pole_status !== status
    )
      return false;
    if (group && normUpper(row.group_id) !== group) return false;
    if (otbr && row.otbr_id !== otbr) return false;
    if (parlimen && normUpper(row.parlimen) !== parlimen) return false;
    if (pole && normUpper(row.pole_id) !== pole) return false;
    if (quality && !(row.quality_flags || []).includes(quality)) return false;

    if (!q) return true;
    const haystack = [
      row.parlimen,
      row.pole_id,
      row.lantern_id,
      row.node_id,
      row.eui64,
      row.otbr_id,
      row.group_id,
      row.site,
      row.area,
    ]
      .map(normUpper)
      .join(' ');

    return haystack.includes(q);
  });
}

function summarize(rows, poles, assets, devices, nodeOtbrs) {
  const unique = (values) => new Set(values.filter(Boolean)).size;
  return {
    total_poles: poles.length,
    installed_lanterns: unique([
      ...assets
        .filter((a) => a.asset_type === 'lantern' && a.status === 'installed')
        .map((a) => a.lantern_id || a.serial_number),
      ...devices.map((d) => d.lantern_id),
      ...nodeOtbrs.map((o) => o.lantern_id),
    ]),
    installed_nodes: unique([
      ...assets
        .filter((a) => ['node', 'otbr'].includes(a.asset_type) && a.status === 'installed')
        .map((a) => a.eui64 || a.serial_number),
      ...devices.map((d) => d.eui64),
      ...nodeOtbrs.map((o) => o.eui64 || o.otbr_id),
    ]),
    spare_assets: assets.filter((a) => a.status === 'spare').length,
    faulty_assets: assets.filter((a) => a.status === 'faulty').length,
    retired_assets: assets.filter((a) => a.status === 'retired').length,
    online: rows.filter((r) => r.health === 'online').length,
    stale: rows.filter((r) => r.health === 'stale').length,
    offline: rows.filter((r) => r.health === 'offline').length,
    unbound: rows.filter((r) => r.health === 'unbound').length,
    missing_location: rows.filter((r) => r.missing_location).length,
    quality_warnings: rows.filter((r) => (r.quality_flags || []).length).length,
  };
}

function buildArmSlots(pole, assets, devices, nodeOtbrs) {
  const armCount = Number(pole?.arm_count || 1);
  const lanternAssets = assets.filter(
    (asset) =>
      asset.asset_type === 'lantern' &&
      asset.status === 'installed' &&
      normUpper(asset.pole_id) === normUpper(pole.pole_id),
  );
  const deviceByLantern = new Map(
    devices
      .filter((device) => device.lantern_id)
      .map((device) => [normUpper(device.lantern_id), device]),
  );
  const otbrByLantern = new Map(
    nodeOtbrs.filter((otbr) => otbr.lantern_id).map((otbr) => [normUpper(otbr.lantern_id), otbr]),
  );
  const slots = [];

  for (let slot = 1; slot <= armCount; slot += 1) {
    const lantern = lanternAssets.find((asset) => Number(asset.arm_slot) === slot) || null;
    const lanternKey = normUpper(lantern?.lantern_id);
    const device = lanternKey ? deviceByLantern.get(lanternKey) || null : null;
    const otbr = lanternKey ? otbrByLantern.get(lanternKey) || null : null;
    const node = device || otbr || null;

    slots.push({
      arm_slot: slot,
      lantern: lantern || null,
      lantern_id: lantern?.lantern_id || null,
      node: node || null,
      node_id: device?.node_id || otbr?.otbr_id || null,
      eui64: device?.eui64 || otbr?.eui64 || null,
      node_class: device ? 'NODE_FTD' : otbr?.otbr_type || null,
      otbr_id: device?.otbr_id || otbr?.otbr_id || null,
      group_id: device?.group_id || otbr?.group_id || null,
      occupied: Boolean(lantern),
    });
  }

  return slots;
}

function filterOptions(rows, assets) {
  return {
    asset_types: [
      ...new Set([...assetTypeValues, ...rows.map((r) => r.asset_type).filter(Boolean)]),
    ],
    statuses: [...new Set([...assetStatusValues, ...rows.map((r) => r.health).filter(Boolean)])],
    parlimens: [...new Set(rows.map((r) => r.parlimen).filter(Boolean))].sort(),
    poles: [...new Set(rows.map((r) => r.pole_id).filter(Boolean))].sort(),
    groups: [...new Set(rows.map((r) => r.group_id).filter(Boolean))].sort(),
    otbrs: [...new Set(rows.map((r) => r.otbr_id).filter(Boolean))].sort(),
    asset_statuses: [...new Set(assets.map((a) => a.status).filter(Boolean))].sort(),
    quality_flags: [...new Set(rows.flatMap((r) => r.quality_flags || []))].sort(),
  };
}

function qrPayloadsForRow(row) {
  const payloads = {};

  if (row.pole?.qr_payload_url) payloads.pole = row.pole.qr_payload_url;
  else if (row.pole_id) payloads.pole = `#/inventory?pole_id=${encodeURIComponent(row.pole_id)}`;

  if (row.asset?.qr_payload_url) payloads.asset = row.asset.qr_payload_url;
  if (row.asset_type === 'lantern' && row.asset?.qr_payload_url)
    payloads.lantern = row.asset.qr_payload_url;
  if (['node', 'otbr'].includes(row.asset_type) && row.asset?.qr_payload_url)
    payloads.node = row.asset.qr_payload_url;

  if (!payloads.lantern && row.lantern_id)
    payloads.lantern = `#/inventory?lantern_id=${encodeURIComponent(row.lantern_id)}`;
  if (!payloads.node && row.eui64)
    payloads.node = `#/inventory?eui64=${encodeURIComponent(row.eui64)}`;
  return payloads;
}

function assetChainForRow(row) {
  return [
    row.parlimen || 'Unknown Parlimen',
    row.pole_id || 'Unassigned Pole',
    row.arm_slot ? `Arm ${row.arm_slot}` : 'No Arm',
    row.lantern_id || 'No Lantern',
    row.eui64 || row.node_id || row.otbr_id || 'No Node',
  ];
}

function countBy(values) {
  const counts = new Map();
  values.filter(Boolean).forEach((value) => {
    const key = normUpper(value);
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  return counts;
}

function annotateInventoryRows(rows) {
  const lanternCounts = countBy(rows.map((row) => row.lantern_id));
  const euiCounts = countBy(rows.map((row) => row.eui64));
  const serialCounts = countBy(rows.map((row) => row.asset?.serial_number));
  const armCounts = countBy(
    rows
      .filter((row) => row.asset_type === 'lantern' && row.asset_status === 'installed')
      .map((row) => (row.pole_id && row.arm_slot ? `${row.pole_id}:${row.arm_slot}` : null)),
  );

  rows.forEach((row) => {
    const flags = new Set();

    if (row.pole_id && row.missing_location) flags.add('pole_missing_location');
    if (
      row.asset_type === 'lantern' &&
      row.asset_status === 'installed' &&
      (!row.pole_id || !row.arm_slot)
    ) {
      flags.add('lantern_missing_pole_arm');
    }
    if (
      ['node', 'otbr'].includes(row.asset_type) &&
      row.asset_status === 'installed' &&
      !row.lantern_id
    ) {
      flags.add('node_missing_lantern');
    }
    if (row.lantern_id && (lanternCounts.get(normUpper(row.lantern_id)) || 0) > 1)
      flags.add('duplicate_lantern');
    if (row.eui64 && (euiCounts.get(normUpper(row.eui64)) || 0) > 1) flags.add('duplicate_eui64');
    if (row.asset?.serial_number && (serialCounts.get(normUpper(row.asset.serial_number)) || 0) > 1)
      flags.add('duplicate_serial');
    if (
      row.pole_id &&
      row.arm_slot &&
      (armCounts.get(normUpper(`${row.pole_id}:${row.arm_slot}`)) || 0) > 1
    ) {
      flags.add('pole_arm_conflict');
    }

    row.asset_chain = assetChainForRow(row);
    row.quality_flags = Array.from(flags);
    row.qr_payloads = qrPayloadsForRow(row);
  });

  return rows;
}

async function assertPoleExists(poleId) {
  const value = normUpper(poleId);
  if (!value) return null;
  const pole = await InventoryPole.findOne({ where: ciEquals('pole_id', value) });
  if (!pole) {
    const err = new Error(`Pole ${value} not found`);
    err.statusCode = 400;
    throw err;
  }
  return value;
}

function normalizePolePayload(payload) {
  const out = { ...payload };
  if ('pole_id' in out) out.pole_id = out.pole_id ? normUpper(out.pole_id) : undefined;
  if ('parlimen' in out) out.parlimen = out.parlimen ? normUpper(out.parlimen) : null;
  if ('site' in out) out.site = norm(out.site) || null;
  if ('area' in out) out.area = norm(out.area) || null;
  if ('notes' in out) out.notes = norm(out.notes) || null;
  return out;
}

function normalizeAssetPayload(payload) {
  const out = { ...payload };
  if ('lantern_model_id' in out)
    out.lantern_model_id = out.lantern_model_id == null ? null : Number(out.lantern_model_id);
  if ('pole_id' in out) out.pole_id = out.pole_id ? normUpper(out.pole_id) : null;
  if ('arm_slot' in out) out.arm_slot = out.arm_slot == null ? null : Number(out.arm_slot);
  if ('lantern_id' in out) out.lantern_id = out.lantern_id ? normUpper(out.lantern_id) : null;
  if ('eui64' in out) out.eui64 = out.eui64 ? normHex(out.eui64) : null;
  if ('model' in out) out.model = norm(out.model) || null;
  if ('brand' in out) out.brand = norm(out.brand) || null;
  if ('serial_number' in out) out.serial_number = norm(out.serial_number) || null;
  if ('rated_power_w' in out)
    out.rated_power_w = out.rated_power_w == null ? null : Number(out.rated_power_w);
  if ('notes' in out) out.notes = norm(out.notes) || null;
  return out;
}

function normalizeLanternModelPayload(payload = {}) {
  const out = { ...payload };
  if ('model_code' in out) out.model_code = normUpper(out.model_code);
  if ('brand' in out) out.brand = norm(out.brand) || null;
  if ('model_name' in out) out.model_name = norm(out.model_name) || null;
  if ('rated_power_w' in out) out.rated_power_w = Number(out.rated_power_w);
  if ('notes' in out) out.notes = norm(out.notes) || null;
  return out;
}

async function applyLanternModelCatalog(payload = {}) {
  const out = { ...payload };
  if (!out.lantern_model_id) return out;

  const model = await LanternModel.findByPk(out.lantern_model_id);
  if (!model) {
    const err = new Error(`Lantern model ${out.lantern_model_id} not found`);
    err.statusCode = 400;
    throw err;
  }

  const modelPlain = plain(model);
  return {
    ...out,
    model: modelPlain.model_code || modelPlain.model_name || out.model || null,
    brand: modelPlain.brand || out.brand || null,
    rated_power_w: modelPlain.rated_power_w,
  };
}

async function findPoleById(poleId) {
  return InventoryPole.findOne({ where: ciEquals('pole_id', normUpper(poleId)) });
}

async function validateLanternPlacement({ pole, lantern_id, arm_slot, excludeAssetId = null }) {
  const slot = Number(arm_slot);
  if (!norm(lantern_id)) {
    const err = new Error('lantern_id is required for installed lantern assets');
    err.statusCode = 400;
    throw err;
  }
  if (!pole) {
    const err = new Error('Pole not found');
    err.statusCode = 404;
    throw err;
  }
  if (!poleArmValues.includes(slot)) {
    const err = new Error('arm_slot must be 1, 2, 3, or 4');
    err.statusCode = 400;
    throw err;
  }
  if (slot > Number(pole.arm_count || 1)) {
    const err = new Error(`Arm slot ${slot} exceeds pole arm count ${pole.arm_count || 1}`);
    err.statusCode = 400;
    throw err;
  }

  const slotConditions = [
    { asset_type: 'lantern' },
    { status: 'installed' },
    ciEquals('pole_id', pole.pole_id),
    { arm_slot: slot },
  ];
  if (excludeAssetId) slotConditions.push({ id: { [Op.ne]: excludeAssetId } });

  const slotClash = await InventoryAsset.findOne({ where: { [Op.and]: slotConditions } });
  if (slotClash) {
    const err = new Error(`Pole ${pole.pole_id} arm ${slot} already has a lantern`);
    err.statusCode = 409;
    throw err;
  }

  const lanternConditions = [
    { asset_type: 'lantern' },
    { status: 'installed' },
    ciEquals('lantern_id', lantern_id),
  ];
  if (excludeAssetId) lanternConditions.push({ id: { [Op.ne]: excludeAssetId } });

  const lanternClash = await InventoryAsset.findOne({ where: { [Op.and]: lanternConditions } });
  if (lanternClash && normUpper(lanternClash.pole_id) !== normUpper(pole.pole_id)) {
    const err = new Error(
      `Lantern ${lantern_id} is already installed on pole ${lanternClash.pole_id}`,
    );
    err.statusCode = 409;
    throw err;
  }

  return slot;
}

export async function listInventory(req, res, next) {
  try {
    res.json(await InventoryItem.findAll({ order: [['createdAt', 'DESC']] }));
  } catch (e) {
    next(e);
  }
}

export async function listLanternModels(req, res, next) {
  try {
    const q = norm(req.query.q);
    const where = q
      ? {
          [Op.or]: [
            { model_code: { [Op.iLike]: `%${q}%` } },
            { brand: { [Op.iLike]: `%${q}%` } },
            { model_name: { [Op.iLike]: `%${q}%` } },
          ],
        }
      : {};

    res.json(
      await LanternModel.findAll({
        where,
        order: [
          ['brand', 'ASC'],
          ['model_code', 'ASC'],
        ],
      }),
    );
  } catch (e) {
    next(e);
  }
}

export async function createLanternModel(req, res, next) {
  try {
    const payload = normalizeLanternModelPayload(lanternModelSchema.parse(req.body));
    const [model, created] = await LanternModel.findOrCreate({
      where: ciEquals('model_code', payload.model_code),
      defaults: payload,
    });

    if (!created) {
      await model.update(payload);
      return res.json(model);
    }

    res.status(201).json(model);
  } catch (e) {
    if (e instanceof z.ZodError)
      return res.status(400).json({ error: 'Validation failed', issues: e.issues });
    if (e.name === 'SequelizeUniqueConstraintError')
      return res.status(409).json({ error: 'Lantern model already exists' });
    next(e);
  }
}

export async function updateLanternModel(req, res, next) {
  try {
    const model = await LanternModel.findByPk(req.params.id);
    if (!model) return res.status(404).json({ error: `Lantern model ${req.params.id} not found` });
    const payload = normalizeLanternModelPayload(lanternModelUpdateSchema.parse(req.body));
    await model.update(payload);
    res.json(model);
  } catch (e) {
    if (e instanceof z.ZodError)
      return res.status(400).json({ error: 'Validation failed', issues: e.issues });
    if (e.name === 'SequelizeUniqueConstraintError')
      return res.status(409).json({ error: 'Lantern model already exists' });
    next(e);
  }
}

export async function getInventoryDashboard(req, res, next) {
  try {
    const [polesRaw, assetsRaw, devicesRaw, heartbeatsRaw, otbrsRaw] = await Promise.all([
      InventoryPole.findAll({ order: [['pole_id', 'ASC']] }),
      InventoryAsset.findAll({ order: [['updatedAt', 'DESC']] }),
      Device.findAll({ order: [['node_id', 'ASC']] }),
      LatestHeartbeat.findAll(),
      OTBR.findAll({ order: [['otbr_id', 'ASC']] }),
    ]);

    const poles = polesRaw.map(plain);
    const assets = assetsRaw.map(plain);
    const devices = devicesRaw.map(plain);
    const heartbeats = heartbeatsRaw.map(plain);
    const otbrs = otbrsRaw.map(plain);
    const nodeOtbrs = otbrs.filter((o) => (o.otbr_type || 'NODE_OTBR') === 'NODE_OTBR');

    const poleById = new Map(poles.map((p) => [normUpper(p.pole_id), p]));
    const hbByNode = new Map(heartbeats.map((h) => [normUpper(h.node_id), h]));
    const deviceByEui = new Map(devices.map((d) => [normHex(d.eui64), d]));
    const deviceByLantern = new Map(
      devices.filter((d) => d.lantern_id).map((d) => [normUpper(d.lantern_id), d]),
    );
    const otbrByEui = new Map(nodeOtbrs.filter((o) => o.eui64).map((o) => [normHex(o.eui64), o]));
    const otbrByLantern = new Map(
      nodeOtbrs.filter((o) => o.lantern_id).map((o) => [normUpper(o.lantern_id), o]),
    );
    const otbrById = new Map(otbrs.map((o) => [o.otbr_id, o]));
    const usedDevices = new Set();
    const usedOtbrs = new Set();
    const rows = [];

    assets.forEach((asset) => {
      const pole = asset.pole_id ? poleById.get(normUpper(asset.pole_id)) || null : null;
      const device =
        (asset.eui64 && deviceByEui.get(normHex(asset.eui64))) ||
        (asset.lantern_id && deviceByLantern.get(normUpper(asset.lantern_id))) ||
        null;
      if (device) {
        usedDevices.add(normHex(device.eui64));
        rows.push(
          makeDeviceRow({
            pole,
            asset,
            device,
            heartbeat: hbByNode.get(normUpper(device.node_id)) || null,
            gateway: otbrById.get(device.otbr_id),
          }),
        );
        return;
      }

      const otbr =
        (asset.eui64 && otbrByEui.get(normHex(asset.eui64))) ||
        (asset.lantern_id && otbrByLantern.get(normUpper(asset.lantern_id))) ||
        null;
      if (otbr) {
        usedOtbrs.add(otbr.otbr_id);
        rows.push(makeOtbrRow({ pole, asset, otbr }));
        return;
      }

      rows.push(makeAssetOnlyRow({ pole, asset }));
    });

    devices.forEach((device) => {
      const key = normHex(device.eui64);
      if (usedDevices.has(key)) return;
      rows.push(
        makeDeviceRow({
          device,
          heartbeat: hbByNode.get(normUpper(device.node_id)) || null,
          gateway: otbrById.get(device.otbr_id),
        }),
      );
    });

    nodeOtbrs.forEach((otbr) => {
      if (usedOtbrs.has(otbr.otbr_id)) return;
      rows.push(makeOtbrRow({ otbr }));
    });

    poles.forEach((pole) => {
      const arm_slots = buildArmSlots(pole, assets, devices, nodeOtbrs);
      if (rows.some((row) => normUpper(row.pole_id) === normUpper(pole.pole_id))) return;
      rows.push({
        row_id: `pole:${pole.pole_id}`,
        source: 'inventory',
        parlimen: pole.parlimen || null,
        pole_id: pole.pole_id,
        pole_status: pole.status,
        arm_count: pole.arm_count || 1,
        arm_slots,
        site: pole.site || null,
        area: pole.area || null,
        asset_id: null,
        asset_type: 'pole',
        asset_status: pole.status,
        lantern_id: null,
        node_id: null,
        eui64: null,
        node_class: null,
        otbr_id: null,
        group_id: null,
        lat: pole.lat ?? null,
        lon: pole.lon ?? null,
        missing_location: pole.lat == null || pole.lon == null,
        health: 'unbound',
        last_seen_at: pole.updatedAt || null,
        heartbeat: null,
        live: null,
        pole,
        asset: null,
      });
    });

    rows.forEach((row) => {
      if (row.pole_id && !row.arm_slots) {
        const pole = poleById.get(normUpper(row.pole_id));
        if (pole) row.arm_slots = buildArmSlots(pole, assets, devices, nodeOtbrs);
      }
    });

    const sortedRows = rows.sort((a, b) =>
      norm(a.pole_id || a.lantern_id || a.node_id || a.eui64).localeCompare(
        norm(b.pole_id || b.lantern_id || b.node_id || b.eui64),
      ),
    );
    annotateInventoryRows(sortedRows);
    const filteredRows = applyDashboardFilters(sortedRows, req.query);

    res.json({
      kpis: summarize(sortedRows, poles, assets, devices, nodeOtbrs),
      rows: filteredRows,
      total_rows: sortedRows.length,
      filtered_rows: filteredRows.length,
      filters: filterOptions(sortedRows, assets),
      generated_at: new Date().toISOString(),
    });
  } catch (e) {
    next(e);
  }
}

export async function listPoles(req, res, next) {
  try {
    const q = norm(req.query.q);
    const where = q
      ? {
          [Op.or]: [
            { pole_id: { [Op.iLike]: `%${q}%` } },
            { parlimen: { [Op.iLike]: `%${q}%` } },
            { site: { [Op.iLike]: `%${q}%` } },
            { area: { [Op.iLike]: `%${q}%` } },
          ],
        }
      : {};

    res.json(await InventoryPole.findAll({ where, order: [['pole_id', 'ASC']] }));
  } catch (e) {
    next(e);
  }
}

export async function createPole(req, res, next) {
  try {
    let payload = normalizePolePayload(poleCreateSchema.parse(req.body));
    const existing = await InventoryPole.findOne({ where: ciEquals('pole_id', payload.pole_id) });
    if (existing) return res.status(409).json({ error: `Pole ${payload.pole_id} already exists` });
    payload = await withPoleQrIdentity(payload, req);
    const pole = await InventoryPole.create(payload);
    res.status(201).json(pole);
  } catch (e) {
    if (e instanceof z.ZodError)
      return res.status(400).json({ error: 'Validation failed', issues: e.issues });
    next(e);
  }
}

export async function updatePole(req, res, next) {
  try {
    const poleId = normUpper(req.params.pole_id);
    const pole = await InventoryPole.findOne({ where: ciEquals('pole_id', poleId) });
    if (!pole) return res.status(404).json({ error: `Pole ${poleId} not found` });
    const payload = normalizePolePayload({ ...poleUpdateSchema.parse(req.body), pole_id: poleId });
    delete payload.pole_id;
    await pole.update(payload);
    res.json(pole);
  } catch (e) {
    if (e instanceof z.ZodError)
      return res.status(400).json({ error: 'Validation failed', issues: e.issues });
    next(e);
  }
}

export async function createAsset(req, res, next) {
  try {
    let payload = normalizeAssetPayload(assetCreateSchema.parse(req.body));
    if (payload.asset_type === 'lantern') payload = await applyLanternModelCatalog(payload);
    if (payload.asset_type === 'lantern' && payload.status === 'installed' && !payload.pole_id) {
      return res.status(400).json({ error: 'pole_id is required for installed lantern assets' });
    }
    if (payload.pole_id) {
      const pole = await assertPoleExists(payload.pole_id);
      if (payload.asset_type === 'lantern' && payload.status === 'installed') {
        await validateLanternPlacement({
          pole: await findPoleById(pole),
          lantern_id: payload.lantern_id,
          arm_slot: payload.arm_slot,
        });
      }
    }
    payload = await withAssetQrIdentity(payload, req);
    const asset = await InventoryAsset.create(payload);
    res.status(201).json(asset);
  } catch (e) {
    if (e instanceof z.ZodError)
      return res.status(400).json({ error: 'Validation failed', issues: e.issues });
    if (e.name === 'SequelizeUniqueConstraintError')
      return res.status(409).json({ error: 'Asset serial_number already exists' });
    if (e.statusCode) return res.status(e.statusCode).json({ error: e.message });
    next(e);
  }
}

export async function updateAsset(req, res, next) {
  try {
    const asset = await InventoryAsset.findByPk(req.params.id);
    if (!asset) return res.status(404).json({ error: `Asset ${req.params.id} not found` });
    let payload = normalizeAssetPayload(assetUpdateSchema.parse(req.body));
    if ((payload.asset_type || asset.asset_type) === 'lantern')
      payload = await applyLanternModelCatalog(payload);
    const nextAsset = { ...plain(asset), ...payload };
    if (
      nextAsset.asset_type === 'lantern' &&
      nextAsset.status === 'installed' &&
      !nextAsset.pole_id
    ) {
      return res.status(400).json({ error: 'pole_id is required for installed lantern assets' });
    }
    if (nextAsset.pole_id) {
      const pole = await assertPoleExists(nextAsset.pole_id);
      if (nextAsset.asset_type === 'lantern' && nextAsset.status === 'installed') {
        await validateLanternPlacement({
          pole: await findPoleById(pole),
          lantern_id: nextAsset.lantern_id,
          arm_slot: nextAsset.arm_slot,
          excludeAssetId: asset.id,
        });
      }
    }
    await asset.update(payload);
    res.json(asset);
  } catch (e) {
    if (e instanceof z.ZodError)
      return res.status(400).json({ error: 'Validation failed', issues: e.issues });
    if (e.name === 'SequelizeUniqueConstraintError')
      return res.status(409).json({ error: 'Asset serial_number already exists' });
    if (e.statusCode) return res.status(e.statusCode).json({ error: e.message });
    next(e);
  }
}

export async function bindLanternToPole(req, res, next) {
  try {
    const poleId = normUpper(req.params.pole_id);
    const pole = await findPoleById(poleId);
    if (!pole) return res.status(404).json({ error: `Pole ${poleId} not found` });

    const payload = bindLanternSchema.parse(req.body);
    const lantern_id = normUpper(payload.lantern_id);
    const existing = await InventoryAsset.findOne({
      where: {
        [Op.and]: [{ asset_type: 'lantern' }, ciEquals('lantern_id', lantern_id)],
      },
    });
    if (
      existing &&
      existing.status === 'installed' &&
      existing.pole_id &&
      normUpper(existing.pole_id) !== normUpper(pole.pole_id)
    ) {
      return res
        .status(409)
        .json({ error: `Lantern ${lantern_id} is already installed on pole ${existing.pole_id}` });
    }

    const arm_slot = await validateLanternPlacement({
      pole,
      lantern_id,
      arm_slot: payload.arm_slot,
      excludeAssetId: existing?.id || null,
    });

    let assetPayload = normalizeAssetPayload({
      asset_type: 'lantern',
      status: 'installed',
      pole_id: pole.pole_id,
      arm_slot,
      lantern_id,
      lantern_model_id: payload.lantern_model_id,
      model: payload.model,
      brand: payload.brand,
      serial_number: payload.serial_number,
      rated_power_w: payload.rated_power_w,
      installed_at: payload.installed_at,
      notes: payload.notes,
    });
    assetPayload = await applyLanternModelCatalog(assetPayload);
    if (!existing?.qr_code_id) assetPayload = await withAssetQrIdentity(assetPayload, req);

    const asset = existing
      ? await existing.update(assetPayload)
      : await InventoryAsset.create(assetPayload);

    res.status(existing ? 200 : 201).json({ ok: true, pole, asset });
  } catch (e) {
    if (e instanceof z.ZodError)
      return res.status(400).json({ error: 'Validation failed', issues: e.issues });
    if (e.name === 'SequelizeUniqueConstraintError')
      return res.status(409).json({ error: 'Asset serial_number already exists' });
    if (e.statusCode) return res.status(e.statusCode).json({ error: e.message });
    next(e);
  }
}

export async function bindNodeToLantern(req, res, next) {
  try {
    const lantern_id = normUpper(req.params.lantern_id);
    const payload = bindNodeSchema.parse(req.body);
    const eui64 = normHex(payload.eui64);
    const node_class = normUpper(payload.node_class || 'NODE_FTD');
    const lanternAsset = await InventoryAsset.findOne({
      where: {
        [Op.and]: [
          { asset_type: 'lantern' },
          { status: 'installed' },
          ciEquals('lantern_id', lantern_id),
        ],
      },
    });

    if (!lanternAsset) {
      return res.status(404).json({ error: `Lantern ${lantern_id} is not installed on a pole` });
    }

    const liveBinding = await bindLanternToFtd({
      lantern_id,
      eui64,
      node_class,
      otbr_id: payload.otbr_id,
      group_id: payload.group_id,
    });

    const asset_type = liveBinding.node_class === 'NODE_OTBR' ? 'otbr' : 'node';
    const existing = await InventoryAsset.findOne({
      where: {
        [Op.and]: [{ asset_type }, ciEquals('eui64', eui64)],
      },
    });

    let assetPayload = normalizeAssetPayload({
      asset_type,
      status: 'installed',
      pole_id: lanternAsset.pole_id,
      arm_slot: lanternAsset.arm_slot,
      lantern_id,
      eui64,
      model: liveBinding.node_class,
      notes: `Bound to lantern ${lantern_id}`,
    });
    if (!existing?.qr_code_id) assetPayload = await withAssetQrIdentity(assetPayload, req);

    const asset = existing
      ? await existing.update(assetPayload)
      : await InventoryAsset.create(assetPayload);

    res.status(existing ? 200 : 201).json({ ok: true, live: liveBinding, asset });
  } catch (e) {
    if (e instanceof z.ZodError)
      return res.status(400).json({ error: 'Validation failed', issues: e.issues });
    if (e.name === 'SequelizeUniqueConstraintError')
      return res.status(409).json({ error: 'Asset serial_number already exists' });
    if (e.statusCode) return res.status(e.statusCode).json({ error: e.message });
    next(e);
  }
}

async function resolveQrRecord(qrCodeId) {
  const qr = normUpper(qrCodeId);
  if (!qr) return null;

  const pole = await InventoryPole.findOne({ where: ciEquals('qr_code_id', qr) });
  if (pole) return { kind: 'pole', pole: plain(pole), asset: null };

  const asset = await InventoryAsset.findOne({ where: ciEquals('qr_code_id', qr) });
  if (!asset) return null;

  const assetPlain = plain(asset);
  const polePlain = assetPlain.pole_id ? plain(await findPoleById(assetPlain.pole_id)) : null;
  return { kind: 'asset', pole: polePlain, asset: assetPlain };
}

function browserInventoryUrl(record) {
  const base = frontendBaseUrl();
  let query = '';

  if (record.kind === 'pole' && record.pole?.pole_id) {
    query = `pole_id=${encodeURIComponent(record.pole.pole_id)}`;
  } else if (record.asset?.asset_type === 'lantern' && record.asset?.lantern_id) {
    query = `lantern_id=${encodeURIComponent(record.asset.lantern_id)}`;
  } else if (record.asset?.eui64) {
    query = `eui64=${encodeURIComponent(record.asset.eui64)}`;
  } else if (record.asset?.pole_id) {
    query = `pole_id=${encodeURIComponent(record.asset.pole_id)}`;
  } else if (record.asset?.lantern_id) {
    query = `lantern_id=${encodeURIComponent(record.asset.lantern_id)}`;
  }

  return `${base || ''}/#/inventory${query ? `?${query}` : ''}`;
}

function identityForQr(record) {
  if (record.kind === 'pole') return { pole_id: record.pole?.pole_id || null };
  const asset = record.asset || {};
  if (asset.asset_type === 'lantern') return { lantern_id: asset.lantern_id || null };
  if (asset.asset_type === 'node' || asset.asset_type === 'otbr')
    return { eui64: asset.eui64 || null };
  return {
    pole_id: asset.pole_id || null,
    lantern_id: asset.lantern_id || null,
    eui64: asset.eui64 || null,
    serial_number: asset.serial_number || null,
  };
}

function availableQrActions(record, armSlots = []) {
  if (record.kind === 'pole') {
    return ['view_inventory', 'bind_lantern_to_arm'];
  }

  const asset = record.asset || {};
  const actions = ['view_inventory'];

  if (asset.asset_type === 'lantern') {
    if (!asset.pole_id || !asset.arm_slot) actions.push('bind_lantern_to_pole');
    actions.push('bind_node_to_lantern');
  }

  if (asset.asset_type === 'node' || asset.asset_type === 'otbr') {
    if (!asset.lantern_id) actions.push('bind_node_to_lantern');
    actions.push('commission_node');
  }

  if (record.pole?.pole_id && armSlots.some((slot) => !slot.occupied)) {
    actions.push('bind_to_empty_arm');
  }

  return [...new Set(actions)];
}

async function buildQrResolutionPayload(record, req) {
  const [assetsRaw, devicesRaw, otbrsRaw] = await Promise.all([
    InventoryAsset.findAll({ order: [['updatedAt', 'DESC']] }),
    Device.findAll({ order: [['node_id', 'ASC']] }),
    OTBR.findAll({ order: [['otbr_id', 'ASC']] }),
  ]);

  const assets = assetsRaw.map(plain);
  const devices = devicesRaw.map(plain);
  const otbrs = otbrsRaw.map(plain);
  const nodeOtbrs = otbrs.filter((o) => (o.otbr_type || 'NODE_OTBR') === 'NODE_OTBR');
  const pole = record.pole || null;
  const armSlots = pole ? buildArmSlots(pole, assets, devices, nodeOtbrs) : [];

  const row =
    record.kind === 'pole'
      ? {
          parlimen: pole?.parlimen || null,
          pole_id: pole?.pole_id || null,
          arm_slot: null,
          lantern_id: null,
          eui64: null,
          node_id: null,
          otbr_id: null,
        }
      : makeAssetOnlyRow({ pole, asset: record.asset });

  row.asset_chain = assetChainForRow(row);

  const qr_code_id = record.kind === 'pole' ? record.pole.qr_code_id : record.asset.qr_code_id;

  return {
    ok: true,
    qr_code_id,
    qr_payload_url: qrPayloadUrl(req, qr_code_id),
    browser_url: browserInventoryUrl(record),
    asset_type: record.kind === 'pole' ? 'pole' : record.asset.asset_type,
    identity: identityForQr(record),
    status: record.kind === 'pole' ? record.pole.status : record.asset.status,
    asset_chain: row.asset_chain,
    pole,
    asset: record.asset,
    arm_slots: armSlots,
    available_actions: availableQrActions(record, armSlots),
  };
}

async function markQrScanned(record, req) {
  const scannedBy = norm(req.query.scanned_by || req.get('x-s5-scanned-by')) || null;
  const payload = {
    last_scanned_at: new Date(),
    ...(scannedBy ? { last_scanned_by: scannedBy } : {}),
  };

  if (record.kind === 'pole') {
    const pole = await InventoryPole.findByPk(record.pole.id);
    if (pole) await pole.update(payload);
    return;
  }

  const asset = await InventoryAsset.findByPk(record.asset.id);
  if (asset) await asset.update(payload);
}

export async function resolveQrApi(req, res, next) {
  try {
    const record = await resolveQrRecord(req.params.qr_code_id);
    if (!record) return res.status(404).json({ ok: false, error: 'QR code not found' });

    await markQrScanned(record, req);
    const payload = await buildQrResolutionPayload(record, req);
    res.json(payload);
  } catch (e) {
    next(e);
  }
}

export async function redirectQrToInventory(req, res, next) {
  try {
    const record = await resolveQrRecord(req.params.qr_code_id);
    if (!record) return res.status(404).send('QR code not found');

    await markQrScanned(record, req);
    res.redirect(302, browserInventoryUrl(record));
  } catch (e) {
    next(e);
  }
}

export async function listSelmosInventory(req, res, next) {
  try {
    const page = Math.max(1, parseInt(req.query.page || '1', 10));
    const limit = Math.max(1, Math.min(500, parseInt(req.query.limit || '100', 10)));
    const offset = (page - 1) * limit;

    const where = {};
    const parlimen = String(req.query.parlimen || req.query.parliament || '').trim();
    if (parlimen && parlimen !== 'all') {
      where[Op.or] = [
        { parliament: { [Op.iLike]: parlimen } },
        { parliament: { [Op.iLike]: `Parlimen ${parlimen}` } },
        { parliament_id: { [Op.iLike]: parlimen } },
      ];
    }

    const status = String(req.query.status || '')
      .trim()
      .toLowerCase();
    if (status && status !== 'all') {
      where.status = status;
    }

    const q = String(req.query.q || '').trim();
    if (q) {
      where[Op.and] = where[Op.and] || [];
      where[Op.and].push({
        [Op.or]: [
          { node_id: { [Op.iLike]: `%${q}%` } },
          { lantern_id: { [Op.iLike]: `%${q}%` } },
          { pole_id: { [Op.iLike]: `%${q}%` } },
          { street_code: { [Op.iLike]: `%${q}%` } },
          { parliament: { [Op.iLike]: `%${q}%` } },
        ],
      });
    }

    const { SelmosNodeStatus } = await import('../models/index.js');

    // Only the last sync time is shown here. This used to call
    // getSelmosSyncStatus(), whose exact count of the 14 GB selmos_heartbeats
    // history read ~5.4 GB of pages on every page load -- the page timed out
    // at 30 s whenever the disk was busy, and slowed everything else while it
    // ran -- to produce numbers this response never sent.
    const [{ count: total, rows }, totalAll, latestSyncedAt, parlimensRaw, statusesRaw] =
      await Promise.all([
        SelmosNodeStatus.findAndCountAll({
          where,
          limit,
          offset,
          order: [
            ['parliament', 'ASC'],
            ['lantern_id', 'ASC'],
            ['node_id', 'ASC'],
          ],
          raw: true,
        }),
        SelmosNodeStatus.count(),
        SelmosNodeStatus.max('last_synced_at').catch(() => null),
        SelmosNodeStatus.findAll({
          attributes: [[fn('DISTINCT', col('parliament')), 'parliament']],
          raw: true,
        }),
        SelmosNodeStatus.findAll({
          attributes: [[fn('DISTINCT', col('status')), 'status']],
          raw: true,
        }),
      ]);

    const parlimens = parlimensRaw
      .map((r) => r.parliament)
      .filter(Boolean)
      .sort();
    const statuses = statusesRaw
      .map((r) => r.status)
      .filter(Boolean)
      .sort();

    res.json({
      rows,
      total_rows: total,
      total_pages: Math.ceil(total / limit) || 1,
      page,
      limit,
      kpis: {
        total: totalAll,
        filtered: total,
        page_size: limit,
        latest_synced_at: latestSyncedAt ? new Date(latestSyncedAt).toISOString() : null,
      },
      filters: {
        parlimens,
        statuses,
      },
    });
  } catch (err) {
    next(err);
  }
}
