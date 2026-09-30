// s5-api/src/services/lanternService.js
import { Op, fn, col, where as sequelizeWhere } from 'sequelize';
import Device from '../models/Device.js';
import OTBR from '../models/OTBR.js';

const normHex = (s) =>
  String(s || '').trim().replace(/^0x/i, '').toUpperCase();

const normString = (s) =>
  String(s || '').trim();

const normLanternId = (s) =>
  normString(s).toUpperCase();

const normNodeClass = (s) => {
  const v = String(s || '').trim().toUpperCase();

  if (
    v === 'NODE_OTBR' ||
    v === 'NODE-OTBR' ||
    v === 'NODE OTBR'
  ) {
    return 'NODE_OTBR';
  }

  if (
    v === 'R5_OTBR' ||
    v === 'R5-OTBR' ||
    v === 'R5 OTBR'
  ) {
    return 'R5_OTBR';
  }

  return 'NODE_FTD';
};

function ciEquals(columnName, value) {
  return sequelizeWhere(fn('upper', col(columnName)), String(value || '').toUpperCase());
}

async function findDeviceByEui64Insensitive(eui64) {
  const v = normHex(eui64);
  if (!v) return null;

  return Device.findOne({
    where: ciEquals('eui64', v),
  });
}

async function findOtbrByEui64Insensitive(eui64) {
  const v = normHex(eui64);
  if (!v) return null;

  return OTBR.findOne({
    where: ciEquals('eui64', v),
  });
}

async function findOtbrByOtbrId(otbrId) {
  const v = normString(otbrId);
  if (!v) return null;

  return OTBR.findOne({
    where: { otbr_id: v },
  });
}

async function findLanternClash({ lantern_id, excludeDeviceId = null, excludeOtbrId = null }) {
  const normalizedLanternId = normLanternId(lantern_id);
  if (!normalizedLanternId) return null;

  const deviceConditions = [
    ciEquals('lantern_id', normalizedLanternId),
  ];

  if (excludeDeviceId !== null) {
    deviceConditions.push({
      id: { [Op.ne]: excludeDeviceId },
    });
  }

  const deviceClash = await Device.findOne({
    where: {
      [Op.and]: deviceConditions,
    },
  });

  if (deviceClash) {
    return {
      source: 'devices',
      record: deviceClash,
    };
  }

  const otbrConditions = [
    ciEquals('lantern_id', normalizedLanternId),
  ];

  if (excludeOtbrId !== null) {
    otbrConditions.push({
      id: { [Op.ne]: excludeOtbrId },
    });
  }

  const otbrClash = await OTBR.findOne({
    where: {
      [Op.and]: otbrConditions,
    },
  });

  if (otbrClash) {
    return {
      source: 'otbrs',
      record: otbrClash,
    };
  }

  return null;
}

function toPlainWithMeta(record, source, nodeClass) {
  const plain = typeof record?.toJSON === 'function'
    ? record.toJSON()
    : record;

  return {
    ...plain,
    source,
    node_class: nodeClass,
  };
}

/**
 * Binds lantern_id to:
 * - Device table for normal Node-FTD
 * - OTBR table for Node-OTBR
 *
 * This function name is preserved because controller already imports bindLanternToFtd().
 */
export async function bindLanternToFtd(payload = {}) {
  const lantern_id = normLanternId(payload.lantern_id ?? payload.lanternId);
  const eui64 = normHex(payload.eui64);
  const node_class = normNodeClass(payload.node_class ?? payload.nodeClass);
  const group_id = normString(payload.group_id);

  const otbr_id = normString(payload.otbr_id ?? payload.otbrId);

  const lat =
    payload.lat ??
    payload.location_lat ??
    null;

  const lon =
    payload.lon ??
    payload.location_lon ??
    null;

  if (!lantern_id || !eui64) {
    const err = new Error('lantern_id and eui64 are required');
    err.statusCode = 400;
    throw err;
  }

  /*
   * First: try devices table.
   * This handles normal FTDs.
   * It also handles Node-OTBR if you already inserted Node-OTBR into devices.
   */
  const device = await findDeviceByEui64Insensitive(eui64);

  if (device) {
    const clash = await findLanternClash({
      lantern_id,
      excludeDeviceId: device.id,
      excludeOtbrId: null,
    });

    if (clash) {
      const err = new Error(`lantern_id already bound to another record in ${clash.source}`);
      err.statusCode = 409;
      throw err;
    }

    await device.update({
      lantern_id,
      group_id: group_id || device.group_id,
      lat: lat !== null ? lat : device.lat,
      lon: lon !== null ? lon : device.lon,
    });

    return toPlainWithMeta(device, 'devices', node_class);
  }

  /*
   * Second: if this is Node-OTBR, bind inside otbrs table.
   */
  if (node_class === 'NODE_OTBR') {
    let otbr = await findOtbrByEui64Insensitive(eui64);

    if (!otbr && otbr_id) {
      otbr = await findOtbrByOtbrId(otbr_id);
    }

    if (!otbr) {
      const err = new Error('Node-OTBR with this eui64/otbr_id is not registered in otbrs table');
      err.statusCode = 404;
      throw err;
    }

    if (otbr.otbr_type !== 'NODE_OTBR') {
      const err = new Error(`Only NODE_OTBR can be bound as lantern. Current otbr_type=${otbr.otbr_type}`);
      err.statusCode = 400;
      throw err;
    }

    const clash = await findLanternClash({
      lantern_id,
      excludeDeviceId: null,
      excludeOtbrId: otbr.id,
    });

    if (clash) {
      const err = new Error(`lantern_id already bound to another record in ${clash.source}`);
      err.statusCode = 409;
      throw err;
    }

    await otbr.update({
      lantern_id,
      group_id: group_id || otbr.group_id,
      lat: lat !== null ? lat : otbr.lat,
      lon: lon !== null ? lon : otbr.lon,
    });

    return toPlainWithMeta(otbr, 'otbrs', 'NODE_OTBR');
  }

  const err = new Error('Device with this eui64 is not registered');
  err.statusCode = 404;
  throw err;
}

export async function getLanternBinding(lanternId) {
  const lantern_id = normLanternId(lanternId);
  if (!lantern_id) return null;

  const device = await Device.findOne({
    where: ciEquals('lantern_id', lantern_id),
  });

  if (device) {
    return toPlainWithMeta(device, 'devices', 'NODE_FTD');
  }

  const otbr = await OTBR.findOne({
    where: {
      [Op.and]: [
        ciEquals('lantern_id', lantern_id),
        { otbr_type: 'NODE_OTBR' },
      ],
    },
  });

  if (otbr) {
    return toPlainWithMeta(otbr, 'otbrs', 'NODE_OTBR');
  }

  return null;
}

export async function getBindingByEui64(eui) {
  const eui64 = normHex(eui);
  if (!eui64) return null;

  const device = await findDeviceByEui64Insensitive(eui64);

  if (device) {
    return toPlainWithMeta(device, 'devices', 'NODE_FTD');
  }

  const otbr = await findOtbrByEui64Insensitive(eui64);

  if (otbr && otbr.otbr_type === 'NODE_OTBR') {
    return toPlainWithMeta(otbr, 'otbrs', 'NODE_OTBR');
  }

  return null;
}

export async function listLanternBindings({ includeUnbound = false } = {}) {
  const boundWhere = includeUnbound
    ? {}
    : {
        [Op.and]: [
          { lantern_id: { [Op.ne]: null } },
          { lantern_id: { [Op.ne]: '' } },
        ],
      };

  const devices = await Device.findAll({
    where: boundWhere,
    attributes: [
      'id',
      'lantern_id',
      'eui64',
      'node_id',
      'group_id',
      'otbr_id',
      'lat',
      'lon',
      'status',
      'updatedAt',
    ],
    raw: true,
  });

  const otbrWhere = includeUnbound
    ? { otbr_type: 'NODE_OTBR' }
    : {
        [Op.and]: [
          { otbr_type: 'NODE_OTBR' },
          { lantern_id: { [Op.ne]: null } },
          { lantern_id: { [Op.ne]: '' } },
        ],
      };

  const otbrs = await OTBR.findAll({
    where: otbrWhere,
    attributes: [
      'id',
      'lantern_id',
      'group_id',
      'eui64',
      'otbr_id',
      'lat',
      'lon',
      'parlimen',
      'online',
      'updatedAt',
    ],
    raw: true,
  });

  const deviceRows = devices.map((d) => ({
    ...d,
    source: 'devices',
    node_class: 'NODE_FTD',
  }));

  const otbrRows = otbrs.map((o) => ({
    ...o,
    source: 'otbrs',
    node_class: 'NODE_OTBR',
    node_id: o.eui64,
    group_id: o.group_id || null,
    status: o.online ? 'online' : 'offline',
  }));

  return [...deviceRows, ...otbrRows].sort((a, b) => {
    const aa = String(a.lantern_id || '').toUpperCase();
    const bb = String(b.lantern_id || '').toUpperCase();
    return aa.localeCompare(bb);
  });
}
