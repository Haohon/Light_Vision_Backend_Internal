// s5-api/src/controllers/commissioningController.js
import { col, fn, Op, where } from 'sequelize';
import Device from '../models/Device.js';
import Otbr from '../models/OTBR.js';
import { saveCommissionLog, getCommissionHistory } from '../services/commissionLogService.js';
import {
  normalizeOtbrType,
  sendCommissioningToOtbr,
} from '../services/otbrCommissioningAdapter.js';

function normalizeString(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text.length ? text : null;
}

function normalizeEui64(value) {
  const raw = normalizeString(value);
  if (!raw) return null;

  const cleaned = raw.replace(/[^a-fA-F0-9]/g, '').toUpperCase();
  return cleaned.length ? cleaned : null;
}

function isValidEui64(value) {
  return /^[A-F0-9]{16}$/.test(String(value || '').trim());
}

function generateRequestId(otbr_id) {
  const now = new Date();
  const compact = now.toISOString()
    .replace(/[-:TZ.]/g, '')
    .slice(0, 14);

  const rand = Math.random().toString(16).slice(2, 8).toUpperCase();
  return `comm-${otbr_id}-${compact}-${rand}`;
}

function modelHasAttribute(modelClassOrInstance, attrName) {
  if (!modelClassOrInstance) return false;

  if (modelClassOrInstance.rawAttributes?.[attrName]) {
    return true;
  }

  if (modelClassOrInstance.constructor?.rawAttributes?.[attrName]) {
    return true;
  }

  return false;
}

function getDeviceStatusEnumValues() {
  const attr = Device.rawAttributes?.status;

  if (Array.isArray(attr?.values)) {
    return attr.values;
  }

  if (Array.isArray(attr?.type?.values)) {
    return attr.type.values;
  }

  return null;
}

function canSetDeviceStatus(status) {
  if (!modelHasAttribute(Device, 'status')) return false;

  const values = getDeviceStatusEnumValues();

  /**
   * If status is STRING, not ENUM, values may be null.
   * In that case, allow update.
   */
  if (!values) return true;

  return values.includes(status);
}

async function safeUpdateDeviceStatus(device, status) {
  if (!device || !status) return false;
  if (!canSetDeviceStatus(status)) return false;

  try {
    await device.update({ status });
    return true;
  } catch (err) {
    console.warn(
      `[Commissioning] skipped Device.status update eui64=${device.eui64 || '-'} status=${status}: ${err.message}`
    );
    return false;
  }
}

function buildDeviceWhereForEui64(eui64) {
  return where(fn('upper', col('eui64')), eui64);
}

async function findDeviceByEui64(eui64) {
  const normalized = normalizeEui64(eui64);
  if (!normalized) return null;

  return Device.findOne({
    where: buildDeviceWhereForEui64(normalized),
  });
}

function getDeviceTimestamp(device) {
  return (
    device?.createdAt ||
    device?.created_at ||
    device?.registered_at ||
    device?.updatedAt ||
    device?.updated_at ||
    null
  );
}

function toCandidateRow(device) {
  return {
    id: device.id,
    node_id: device.node_id || device.eui64,
    eui64: normalizeEui64(device.eui64) || device.eui64,
    group_id: device.group_id || null,
    otbr_id: device.otbr_id || null,
    status: device.status || 'pending',
    lantern_id: device.lantern_id || null,
    lat: device.lat ?? null,
    lon: device.lon ?? null,
    created_at: getDeviceTimestamp(device),
    updated_at: device.updatedAt || device.updated_at || null,
  };
}

function getDeviceOrder() {
  if (modelHasAttribute(Device, 'created_at')) {
    return [['created_at', 'DESC']];
  }

  if (modelHasAttribute(Device, 'createdAt')) {
    return [['createdAt', 'DESC']];
  }

  if (modelHasAttribute(Device, 'updated_at')) {
    return [['updated_at', 'DESC']];
  }

  if (modelHasAttribute(Device, 'updatedAt')) {
    return [['updatedAt', 'DESC']];
  }

  return [['id', 'DESC']];
}

export async function pingCommissioning(req, res) {
  return res.json({
    ok: true,
    route: '/api/commissioning/ping',
  });
}

/**
 * GET /api/commissioning/candidates?otbr_id=xxx
 */
export async function getCommissioningCandidates(req, res) {
  try {
    const otbr_id = normalizeString(req.query.otbr_id);

    const whereClause = {};

    if (otbr_id) {
      whereClause.otbr_id = otbr_id;
    }

    if (modelHasAttribute(Device, 'status')) {
      whereClause[Op.or] = [
        { status: { [Op.ne]: 'commissioned' } },
        { status: null },
      ];
    }

    const devices = await Device.findAll({
      where: whereClause,
      order: getDeviceOrder(),
      limit: 1000,
    });

    return res.json({
      ok: true,
      count: devices.length,
      rows: devices.map(toCandidateRow),
    });
  } catch (err) {
    console.error('[Commissioning] getCommissioningCandidates error:', err);
    return res.status(500).json({
      ok: false,
      error: 'Internal Server Error',
      detail: err.message,
    });
  }
}

/**
 * POST /api/commissioning/send
 *
 * Body:
 * {
 *   "otbr_id": "otbr-876164",
 *   "list": ["E4B323FFFE876190"]
 * }
 */
export async function sendCommissioningCommand(req, res) {
  const startedAt = new Date();

  try {
    const otbr_id = normalizeString(req.body?.otbr_id);
    const rawList = Array.isArray(req.body?.list) ? req.body.list : [];

    if (!otbr_id) {
      return res.status(400).json({
        ok: false,
        error: 'Missing otbr_id',
      });
    }

    if (rawList.length === 0) {
      return res.status(400).json({
        ok: false,
        error: 'Missing device list',
      });
    }

    const normalizedList = [
      ...new Set(
        rawList
          .map(normalizeEui64)
          .filter(Boolean)
      ),
    ];

    if (normalizedList.length === 0) {
      return res.status(400).json({
        ok: false,
        error: 'Device list has no valid EUI64 values',
      });
    }

    const invalid = normalizedList.filter((eui64) => !isValidEui64(eui64));

    if (invalid.length > 0) {
      return res.status(400).json({
        ok: false,
        error: 'Invalid EUI64 value',
        invalid,
      });
    }

    const otbr = await Otbr.findOne({
      where: { otbr_id },
    });

    if (!otbr) {
      return res.status(404).json({
        ok: false,
        error: `OTBR not found: ${otbr_id}`,
      });
    }

    const otbrType = normalizeOtbrType(otbr);
    const request_id = generateRequestId(otbr_id);

    const results = [];
    const targets = [];

    for (const eui64 of normalizedList) {
      const device = await findDeviceByEui64(eui64);

      if (!device) {
        results.push({
          eui64,
          status: 'not_found',
          reason: 'device_not_found',
        });

        await saveCommissionLog({
          otbr_id,
          target_id: eui64,
          status: 'NOT_FOUND',
          step: 'validate_device',
          message: 'Device not found in Device table',
          payload: {
            request_id,
            eui64,
            otbr_id,
          },
          created_at: startedAt,
        });

        continue;
      }

      const deviceOtbrId = normalizeString(device.otbr_id);

      if (deviceOtbrId && deviceOtbrId !== otbr_id) {
        results.push({
          eui64,
          status: 'skipped',
          reason: 'device_bound_to_different_otbr',
          registered_otbr_id: deviceOtbrId,
        });

        await saveCommissionLog({
          otbr_id,
          target_id: eui64,
          status: 'SKIPPED',
          step: 'validate_otbr_binding',
          message: `Device is bound to different OTBR: ${deviceOtbrId}`,
          payload: {
            request_id,
            eui64,
            selected_otbr_id: otbr_id,
            registered_otbr_id: deviceOtbrId,
          },
          created_at: startedAt,
        });

        continue;
      }

      if (device.status === 'commissioned') {
        results.push({
          eui64,
          status: 'skipped',
          reason: 'already_commissioned',
        });

        await saveCommissionLog({
          otbr_id,
          target_id: eui64,
          status: 'SKIPPED',
          step: 'validate_device_status',
          message: 'Device already commissioned; command not sent',
          payload: {
            request_id,
            eui64,
            otbr_id,
            current_status: device.status,
          },
          created_at: startedAt,
        });

        continue;
      }

      await safeUpdateDeviceStatus(device, 'queued');

      targets.push({
        eui64,
        node_id: device.node_id || eui64,
        group_id: device.group_id || null,
        otbr_id,
      });

      results.push({
        eui64,
        node_id: device.node_id || eui64,
        group_id: device.group_id || null,
        status: 'queued',
      });

      await saveCommissionLog({
        otbr_id,
        target_id: eui64,
        status: 'QUEUED',
        step: 'queue_commissioning',
        message: 'Device queued for commissioning command',
        payload: {
          request_id,
          eui64,
          node_id: device.node_id || eui64,
          group_id: device.group_id || null,
          otbr_id,
          otbr_type: otbrType,
        },
        created_at: startedAt,
      });
    }

    if (targets.length === 0) {
      return res.json({
        ok: true,
        request_id,
        otbr_id,
        otbr_type: otbrType,
        published: false,
        message: 'No devices eligible for commissioning',
        summary: {
          requested: normalizedList.length,
          queued: 0,
          sent: 0,
          skipped: results.filter((r) => r.status === 'skipped').length,
          not_found: results.filter((r) => r.status === 'not_found').length,
          error: 0,
        },
        results,
      });
    }

    let publishResult;

    try {
      publishResult = await sendCommissioningToOtbr({
        otbr,
        request_id,
        targets,
      });

      for (const target of targets) {
        const device = await findDeviceByEui64(target.eui64);
        await safeUpdateDeviceStatus(device, 'sent');

        const row = results.find((r) => r.eui64 === target.eui64);
        if (row) {
          row.status = 'sent';
          row.publish_mode = publishResult.publish_mode;
        }

        await saveCommissionLog({
          otbr_id,
          target_id: target.eui64,
          status: 'SENT',
          step: 'publish_mqtt',
          message: `Commissioning command published to ${otbrType}`,
          payload: {
            request_id,
            otbr_id,
            otbr_type: otbrType,
            target,
            publish_result: publishResult,
          },
          created_at: new Date(),
        });
      }
    } catch (err) {
      console.error('[Commissioning] MQTT publish failed:', err);

      for (const target of targets) {
        const device = await findDeviceByEui64(target.eui64);
        await safeUpdateDeviceStatus(device, 'failed');

        const row = results.find((r) => r.eui64 === target.eui64);
        if (row) {
          row.status = 'error';
          row.reason = 'mqtt_publish_failed';
          row.error = err.message;
        }

        await saveCommissionLog({
          otbr_id,
          target_id: target.eui64,
          status: 'ERROR',
          step: 'publish_mqtt',
          message: err.message,
          payload: {
            request_id,
            otbr_id,
            otbr_type: otbrType,
            target,
          },
          created_at: new Date(),
        });
      }

      return res.status(500).json({
        ok: false,
        request_id,
        otbr_id,
        otbr_type: otbrType,
        error: 'MQTT publish failed',
        detail: err.message,
        results,
      });
    }

    return res.json({
      ok: true,
      request_id,
      otbr_id,
      otbr_type: otbrType,
      published: true,
      publish_result: publishResult,
      summary: {
        requested: normalizedList.length,
        queued: targets.length,
        sent: results.filter((r) => r.status === 'sent').length,
        skipped: results.filter((r) => r.status === 'skipped').length,
        not_found: results.filter((r) => r.status === 'not_found').length,
        error: results.filter((r) => r.status === 'error').length,
      },
      results,
    });
  } catch (err) {
    console.error('[Commissioning] sendCommissioningCommand error:', err);

    return res.status(500).json({
      ok: false,
      error: 'Internal Server Error',
      detail: err.message,
    });
  }
}

/**
 * GET /api/commissioning/history?otbr_id=&target_id=&status=&limit=&offset=
 */
export async function getCommissionHistoryController(req, res) {
  try {
    const { otbr_id, target_id, status, limit, offset } = req.query;

    const result = await getCommissionHistory({
      otbr_id,
      target_id,
      status,
      limit,
      offset,
    });

    return res.json({
      ok: true,
      count: result.count,
      limit: result.limit,
      offset: result.offset,
      rows: result.rows,
    });
  } catch (err) {
    console.error('[Commissioning] getCommissionHistoryController error:', err);

    return res.status(500).json({
      ok: false,
      error: 'Internal Server Error',
      detail: err.message,
    });
  }
}