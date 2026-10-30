import Ticket from '../models/Ticket.js';
import InventoryAsset from '../models/InventoryAsset.js';
import InventoryPole from '../models/InventoryPole.js';
import Device from '../models/Device.js';
import OTBR from '../models/OTBR.js';

const actionStatuses = new Set(['in_progress', 'on_hold', 'resolved']);

function norm(value) {
  return String(value || '')
    .trim()
    .replace(/^0x/i, '')
    .toUpperCase();
}

function firstPresent(...values) {
  return values.find((value) => value !== null && value !== undefined && value !== '') ?? null;
}

function latLonFrom(...sources) {
  for (const source of sources) {
    const lat = source?.lat;
    const lon = source?.lon;
    if (lat !== null && lat !== undefined && lon !== null && lon !== undefined) {
      return { lat, lon };
    }
  }
  return { lat: null, lon: null };
}

function formatLocation(location, fallback = '-') {
  if (location.lat === null || location.lon === null) return fallback || '-';
  return `${location.lat}, ${location.lon}`;
}

async function buildInventoryLookups() {
  const [assets, poles, devices, otbrs] = await Promise.all([
    InventoryAsset.findAll(),
    InventoryPole.findAll(),
    Device.findAll(),
    OTBR.findAll(),
  ]);

  const poleById = new Map(poles.map((pole) => [norm(pole.pole_id), pole]));
  const deviceByNode = new Map(
    devices.filter((device) => device.node_id).map((device) => [norm(device.node_id), device]),
  );
  const deviceByEui = new Map(
    devices.filter((device) => device.eui64).map((device) => [norm(device.eui64), device]),
  );
  const otbrById = new Map(
    otbrs.filter((otbr) => otbr.otbr_id).map((otbr) => [norm(otbr.otbr_id), otbr]),
  );
  const otbrByEui = new Map(
    otbrs.filter((otbr) => otbr.eui64).map((otbr) => [norm(otbr.eui64), otbr]),
  );

  const assetsByIdentity = new Map();
  assets.forEach((asset) => {
    [asset.pole_id, asset.lantern_id, asset.eui64, asset.serial_number]
      .map(norm)
      .filter(Boolean)
      .forEach((key) => {
        if (!assetsByIdentity.has(key)) assetsByIdentity.set(key, asset);
      });
  });

  return { assetsByIdentity, poleById, deviceByNode, deviceByEui, otbrById, otbrByEui };
}

function resolveInventoryContext(ticket, lookups) {
  const row = typeof ticket.toJSON === 'function' ? ticket.toJSON() : ticket;
  const identities = [row.device_id, row.site].map(norm).filter(Boolean);

  let asset = null;
  let pole = null;
  let device = null;
  let otbr = null;

  for (const identity of identities) {
    asset ||= lookups.assetsByIdentity.get(identity) || null;
    pole ||= lookups.poleById.get(identity) || null;
    device ||= lookups.deviceByNode.get(identity) || lookups.deviceByEui.get(identity) || null;
    otbr ||= lookups.otbrById.get(identity) || lookups.otbrByEui.get(identity) || null;
  }

  if (!asset && device?.lantern_id)
    asset = lookups.assetsByIdentity.get(norm(device.lantern_id)) || null;
  if (!asset && device?.eui64) asset = lookups.assetsByIdentity.get(norm(device.eui64)) || null;
  if (!asset && otbr?.lantern_id)
    asset = lookups.assetsByIdentity.get(norm(otbr.lantern_id)) || null;
  if (!asset && otbr?.eui64) asset = lookups.assetsByIdentity.get(norm(otbr.eui64)) || null;

  if (!pole && asset?.pole_id) pole = lookups.poleById.get(norm(asset.pole_id)) || null;

  const location = latLonFrom(pole, device, otbr);
  const assetId = firstPresent(
    asset?.asset_type === 'pole' ? asset.pole_id : null,
    asset?.lantern_id,
    pole?.pole_id,
    device?.lantern_id,
    otbr?.lantern_id,
    row.device_id,
  );

  return { asset, pole, device, otbr, location, assetId };
}

function mapTicketToMaintenanceReport(ticket, lookups) {
  const row = typeof ticket.toJSON === 'function' ? ticket.toJSON() : ticket;
  const context = lookups ? resolveInventoryContext(row, lookups) : null;
  const location = context?.location || { lat: null, lon: null };

  return {
    id: row.id,
    status: row.status || 'open',
    issueType: row.title || 'Maintenance issue',
    location: formatLocation(location, row.site || '-'),
    lat: location.lat,
    lon: location.lon,
    assetId: context?.assetId || row.device_id || '-',
    poleId: context?.pole?.pole_id || context?.asset?.pole_id || null,
    lanternId:
      context?.asset?.lantern_id ||
      context?.device?.lantern_id ||
      context?.otbr?.lantern_id ||
      null,
    actionNote: row.action_note || '',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listMaintenanceReports(req, res, next) {
  try {
    const [rows, lookups] = await Promise.all([
      Ticket.findAll({ order: [['updatedAt', 'DESC']] }),
      buildInventoryLookups(),
    ]);
    res.json({ rows: rows.map((row) => mapTicketToMaintenanceReport(row, lookups)) });
  } catch (err) {
    next(err);
  }
}

export async function updateMaintenanceActionNote(req, res, next) {
  try {
    const actionNote = String(req.body?.action_note || '').trim();
    const status = String(req.body?.status || '')
      .trim()
      .toLowerCase();

    if (!actionNote) {
      return res.status(400).json({ error: 'Action note is required' });
    }
    if (!actionStatuses.has(status)) {
      return res.status(400).json({ error: 'Invalid maintenance status' });
    }

    const ticket = await Ticket.findByPk(req.params.id);
    if (!ticket) return res.status(404).json({ error: 'Maintenance report not found' });

    await ticket.update({
      action_note: actionNote,
      status,
    });

    const lookups = await buildInventoryLookups();
    return res.json(mapTicketToMaintenanceReport(ticket, lookups));
  } catch (err) {
    return next(err);
  }
}
