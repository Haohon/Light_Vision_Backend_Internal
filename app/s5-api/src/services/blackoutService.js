import { Op } from 'sequelize';
import sequelize from '../config/db.js';
import BlackoutState from '../models/BlackoutState.js';
import Device from '../models/Device.js';
import DeviceAlert from '../models/DeviceAlert.js';
import LanternPowerLossState from '../models/LanternPowerLossState.js';
import LatestHeartbeat from '../models/LatestHeartbeat.js';
import Otbr from '../models/OTBR.js';
import { deviceAlertToNotification, unlinkFromEndedGroup } from './deviceAlertService.js';
import { canonicalLanternIdentity, resolveExpectedLanternState } from './lanternFaultService.js';
import {
  BLACKOUT_CONFIG,
  classifyPowerLoss,
  isWithinBlackoutActiveWindow,
  nextBlackoutLifecycle,
  nextPowerLossLifecycle,
} from './blackoutClassifier.js';

const finite = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

function alertPayload({
  type,
  code,
  name,
  severity,
  active,
  identity = {},
  groupId = null,
  latestPayload,
  now,
  observedAt = now,
}) {
  return {
    type,
    event: type,
    event_code: code,
    event_name: name,
    severity,
    status: active ? 'active' : 'resolved',
    state: active ? 'active' : 'cleared',
    alarm: active,
    eui64: identity.eui64 || null,
    ftd_eui64: identity.eui64 || null,
    node_id: identity.node_id || null,
    group_id: groupId || identity.group_id || null,
    last_seen_at: observedAt,
    latest_payload: latestPayload,
  };
}

const scopePart = (value, fallback = 'UNKNOWN') =>
  String(value || fallback)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || fallback;

const blackoutScopeKey = (parlimen, groupId) =>
  `native:${scopePart(parlimen)}:${scopePart(groupId)}`;

// A column condition matching rows whose value is not `value`, NULL included
// (SQL's IS DISTINCT FROM): `col <> 'x'` alone never matches a NULL column.
export const differsFrom = (value) =>
  value === null || value === undefined
    ? { [Op.ne]: null }
    : { [Op.or]: [{ [Op.ne]: value }, { [Op.is]: null }] };

async function upsertAlert({
  alertKey,
  payload,
  active,
  now,
  io,
  transaction = null,
  scopeKey = null,
}) {
  let alert =
    scopeKey && active
      ? await DeviceAlert.findOne({
          where: {
            scope_key: scopeKey,
            status: { [Op.in]: ['active', 'acknowledged'] },
            merged_into_id: null,
          },
          transaction,
          lock: transaction?.LOCK?.UPDATE,
        })
      : null;
  if (!alert) {
    [alert] = await DeviceAlert.findOrCreate({
      where: { alert_key: alertKey },
      defaults: {
        alert_key: alertKey,
        first_seen_at: now,
        count: 0,
        scope_key: scopeKey,
        source: scopeKey ? 'native' : null,
        ...payload,
      },
      transaction,
    });
  }
  if (scopeKey && !alert.scope_key) {
    await alert.update({ scope_key: scopeKey, source: 'native' }, { transaction });
  }
  const previousPayload = alert.latest_payload || {};
  const nextPayload = payload.latest_payload || {};
  const peakAffectedCount = Math.max(
    Number(previousPayload.peak_affected_count || previousPayload.affected_count || 0),
    Number(nextPayload.affected_count || 0),
  );
  const effectivePayload = {
    ...payload,
    latest_payload: {
      ...previousPayload,
      ...nextPayload,
      peak_affected_count: peakAffectedCount,
      affected_lantern_ids:
        nextPayload.affected_lantern_ids || previousPayload.affected_lantern_ids || [],
    },
  };
  if (active) {
    const reopening = alert.status === 'resolved';
    await alert.update(
      {
        ...effectivePayload,
        ...(reopening ? await unlinkFromEndedGroup(alert) : {}),
        status: reopening ? 'active' : alert.status,
        first_seen_at: reopening ? now : alert.first_seen_at,
        resolved_at: null,
        resolved_by: null,
        acknowledged_at: reopening ? null : alert.acknowledged_at,
        acknowledged_by: reopening ? null : alert.acknowledged_by,
        count: Number(alert.count || 0) + 1,
      },
      { transaction },
    );
    io?.emit?.('device_alert_update', deviceAlertToNotification(alert));
  } else if (alert.status !== 'resolved') {
    await alert.update(
      { ...effectivePayload, status: 'resolved', resolved_at: now, resolved_by: 'system' },
      { transaction },
    );
    io?.emit?.('device_alert_resolved', deviceAlertToNotification(alert));
  }
}

export async function evaluateGroupBlackout(groupId, now = new Date(), io = null) {
  if (!groupId) return null;
  // The street's own parliament, from its lanterns' devices rows, before the
  // gateway registered on the street (models/Device.js).
  const [streetDevice, groupOtbr] = await Promise.all([
    Device.findOne({
      where: { group_id: groupId, parlimen: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }] } },
      attributes: ['parlimen'],
      raw: true,
    }),
    Otbr.findOne({
      where: { group_id: groupId },
      attributes: ['parlimen'],
      order: [['updatedAt', 'DESC']],
      raw: true,
    }),
  ]);
  const parlimen = streetDevice?.parlimen || groupOtbr?.parlimen || null;
  const members = await LanternPowerLossState.findAll({
    where: { group_id: groupId },
    raw: true,
  });
  const affected = members.filter(
    (member) =>
      member.status === 'ACTIVE' &&
      member.availability_status === 'ONLINE' &&
      isWithinBlackoutActiveWindow(member.last_seen_at, now),
  );
  const latestSupportingObservation = affected.reduce((latest, member) => {
    const observedMs = new Date(member.last_seen_at || 0).getTime();
    return Number.isFinite(observedMs) && observedMs > latest ? observedMs : latest;
  }, 0);
  const supportingObservedAt = latestSupportingObservation
    ? new Date(latestSupportingObservation)
    : now;
  const affectedIds = affected.map((member) => member.lantern_id || member.identity_key);
  const scopeKey = blackoutScopeKey(parlimen, groupId);
  const stateResult = await sequelize.transaction(async (transaction) => {
    const [state] = await BlackoutState.findOrCreate({
      where: { group_id: groupId },
      defaults: { group_id: groupId },
      transaction,
    });
    await state.reload({ transaction, lock: transaction.LOCK.UPDATE });
    const transition = nextBlackoutLifecycle(state.get({ plain: true }), {
      affected_count: affected.length,
      denominator_count: members.length,
    });
    let incidentId = state.incident_id;
    let incidentAlertKey = `blackout:group:${String(groupId).toUpperCase()}:${incidentId || 'LEGACY'}`;
    if (transition.action === 'activated') {
      const reusable = await DeviceAlert.findOne({
        where: {
          scope_key: scopeKey,
          status: 'resolved',
          resolved_at: { [Op.gte]: new Date(now.getTime() - 30 * 60 * 1000) },
          merged_into_id: null,
        },
        order: [['resolved_at', 'DESC']],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (reusable) {
        incidentId = reusable.latest_payload?.incident_id || state.incident_id;
        incidentAlertKey = reusable.alert_key;
      } else {
        incidentId = `BO-${String(groupId)
          .replace(/[^A-Z0-9]+/gi, '-')
          .toUpperCase()}-${now.getTime()}`;
        incidentAlertKey = `blackout:group:${String(groupId).toUpperCase()}:${incidentId}`;
      }
    }
    await state.update(
      {
        ...transition,
        incident_id: transition.status === 'ACTIVE' ? incidentId : state.incident_id,
        affected_lantern_ids: affectedIds,
        first_seen_at: transition.action === 'activated' ? now : state.first_seen_at,
        last_seen_at: now,
        resolved_at: transition.action === 'resolved' ? now : null,
      },
      { transaction },
    );

    if (transition.action === 'activated' || transition.action === 'updated') {
      await upsertAlert({
        alertKey: incidentAlertKey,
        active: true,
        now,
        io,
        transaction,
        scopeKey,
        payload: alertPayload({
          type: 'blackout',
          code: 'BO-01',
          name: 'Group Blackout',
          severity: 'critical',
          active: true,
          groupId,
          now,
          observedAt: supportingObservedAt,
          latestPayload: {
            incident_id: incidentId,
            parlimen,
            group_id: groupId,
            affected_count: affected.length,
            denominator_count: members.length,
            affected_ratio: transition.affected_ratio,
            affected_lantern_ids: affectedIds,
            latest_supporting_observation_at: supportingObservedAt.toISOString(),
            scope_key: scopeKey,
            source: 'native',
          },
        }),
      });
    } else if (transition.action === 'resolved') {
      await upsertAlert({
        alertKey: incidentAlertKey,
        active: false,
        now,
        io,
        transaction,
        scopeKey,
        payload: alertPayload({
          type: 'blackout',
          code: 'BO-01',
          name: 'Group Blackout',
          severity: 'critical',
          active: false,
          groupId,
          now,
          latestPayload: {
            incident_id: state.incident_id,
            parlimen,
            group_id: groupId,
            affected_count: affected.length,
            denominator_count: members.length,
            scope_key: scopeKey,
            source: 'native',
          },
        }),
      });
    }
    return state.get({ plain: true });
  });

  const devices = await Device.findAll({
    where: { group_id: groupId },
    attributes: ['node_id', 'eui64'],
    raw: true,
  });
  const nodeOtbrs = await Otbr.findAll({
    where: { group_id: groupId, otbr_type: 'NODE_OTBR' },
    attributes: ['eui64', 'otbr_id'],
    raw: true,
  });
  const nodeIds = [
    ...devices.flatMap((device) => [device.node_id, device.eui64]),
    ...nodeOtbrs.flatMap((otbr) => [otbr.eui64, otbr.otbr_id]),
  ].filter(Boolean);
  if (nodeIds.length) {
    const blackout = {
      blackout_status: stateResult.status,
      blackout_group_id: groupId,
      blackout_incident_id: stateResult.status === 'ACTIVE' ? stateResult.incident_id : null,
    };
    // Only the rows that do not already hold these values. This runs on every
    // heartbeat and rewrote the whole street each time (~170 rows a message,
    // ~45% of the database's write log on 19 Oct) to the values it already had.
    await LatestHeartbeat.update(blackout, {
      where: {
        node_id: { [Op.in]: nodeIds },
        [Op.or]: Object.entries(blackout).map(([column, value]) => ({
          [column]: differsFrom(value),
        })),
      },
    });
  }
  return stateResult;
}

export async function expireStaleBlackoutIncidents({ now = new Date(), io = null } = {}) {
  const cutoff = new Date(now.getTime() - BLACKOUT_CONFIG.blackoutActiveWindowSeconds * 1000);
  const staleAlerts = await DeviceAlert.findAll({
    where: {
      type: 'blackout',
      status: { [Op.in]: ['active', 'acknowledged'] },
      merged_into_id: null,
      [Op.or]: [
        { last_seen_at: null },
        { last_seen_at: { [Op.lt]: cutoff } },
        { last_seen_at: { [Op.gt]: now } },
      ],
    },
  });

  for (const alert of staleAlerts) {
    const latestPayload = {
      ...(alert.latest_payload || {}),
      active_window_seconds: BLACKOUT_CONFIG.blackoutActiveWindowSeconds,
      expired_at: now.toISOString(),
      expiration_reason: 'no_supporting_telemetry_within_active_window',
    };
    await alert.update({
      status: 'resolved',
      state: 'cleared',
      alarm: false,
      resolved_at: now,
      resolved_by: 'system',
      latest_payload: latestPayload,
    });

    const incidentId = latestPayload.incident_id;
    if (incidentId) {
      await BlackoutState.update(
        {
          status: 'RESOLVED',
          affected_count: 0,
          affected_ratio: 0,
          activation_count: 0,
          restoration_count: 0,
          resolved_at: now,
        },
        { where: { incident_id: incidentId } },
      );
    }
    io?.emit?.('device_alert_resolved', deviceAlertToNotification(alert));
  }

  return { resolved: staleAlerts.length, cutoff: cutoff.toISOString() };
}

export async function reconcileFreshNativeBlackoutGroups({ now = new Date(), io = null } = {}) {
  const cutoff = new Date(now.getTime() - BLACKOUT_CONFIG.blackoutActiveWindowSeconds * 1000);
  const candidates = await LanternPowerLossState.findAll({
    attributes: ['group_id'],
    where: {
      group_id: { [Op.ne]: null },
      status: 'ACTIVE',
      availability_status: 'ONLINE',
      last_seen_at: { [Op.gte]: cutoff },
    },
    group: ['group_id'],
    raw: true,
  });

  for (const candidate of candidates) {
    if (candidate.group_id) {
      await evaluateGroupBlackout(candidate.group_id, now, io);
    }
  }

  return { evaluated: candidates.length, cutoff: cutoff.toISOString() };
}

export async function evaluateAndPersistPowerLoss(
  values = {},
  { io = null, now = new Date() } = {},
) {
  const identityKey = canonicalLanternIdentity(values);
  if (!identityKey) throw new Error('Lantern identity is required for power-loss evaluation');
  const identity = {
    identity_key: identityKey,
    lantern_id: values.lantern_id || null,
    eui64: values.eui64 || null,
    node_id: values.node_id || null,
    group_id: values.group_id || null,
  };
  const expected = await resolveExpectedLanternState(identity, now);
  const classification = classifyPowerLoss(values);
  const heartbeatTsMs = finite(values.ts_ms ?? values.ts ?? values.timestamp ?? values.time_stamp);
  const [state] = await LanternPowerLossState.findOrCreate({
    where: { identity_key: identityKey },
    defaults: {
      ...identity,
      expected_on: expected.expected_on,
      availability_status: values.availability_status || 'ONLINE',
    },
  });
  const duplicate = heartbeatTsMs !== null && Number(state.last_heartbeat_ts_ms) === heartbeatTsMs;
  const transition = duplicate
    ? { ...state.get({ plain: true }), action: 'held' }
    : nextPowerLossLifecycle(state.get({ plain: true }), classification);

  if (transition.action === 'activated' || transition.action === 'updated') {
    await upsertAlert({
      alertKey: `power_loss:${identityKey}`,
      active: true,
      now,
      io,
      payload: alertPayload({
        type: 'power_loss',
        code: 'PL-01',
        name: 'Electrical Power Loss',
        severity: 'critical',
        active: true,
        identity,
        groupId: identity.group_id,
        now,
        latestPayload: { ...classification, expected_on: expected.expected_on },
      }),
    });
  } else if (transition.action === 'resolved') {
    await upsertAlert({
      alertKey: `power_loss:${identityKey}`,
      active: false,
      now,
      io,
      payload: alertPayload({
        type: 'power_loss',
        code: 'PL-01',
        name: 'Electrical Power Loss',
        severity: 'critical',
        active: false,
        identity,
        groupId: identity.group_id,
        now,
        latestPayload: { ...classification, expected_on: expected.expected_on },
      }),
    });
  }

  await state.update({
    ...identity,
    status: transition.status,
    mains_status: classification.hold ? state.mains_status : classification.mains_status,
    reason: classification.hold ? state.reason : classification.reason,
    evidence_count: transition.evidence_count,
    restored_count: transition.restored_count,
    expected_on: expected.expected_on,
    availability_status: values.availability_status || 'ONLINE',
    vrms: classification.vrms,
    ac_status: classification.ac_status,
    first_seen_at:
      transition.action === 'activated'
        ? now
        : transition.action === 'resolved'
          ? null
          : state.first_seen_at,
    last_seen_at: now,
    last_heartbeat_ts_ms: heartbeatTsMs,
  });

  const blackout = await evaluateGroupBlackout(identity.group_id, now, io);
  return {
    mains_status: state.mains_status,
    power_loss_status: state.status,
    power_loss_reason: state.reason,
    blackout_status: blackout?.status || 'NORMAL',
    blackout_group_id: identity.group_id || null,
    blackout_incident_id: blackout?.status === 'ACTIVE' ? blackout.incident_id : null,
    expected_on: expected.expected_on,
  };
}

export {
  BLACKOUT_CONFIG,
  classifyPowerLoss,
  nextBlackoutLifecycle,
  nextPowerLossLifecycle,
} from './blackoutClassifier.js';
