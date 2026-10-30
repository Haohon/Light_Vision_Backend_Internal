import { Op } from 'sequelize';
import DeviceAlert from '../models/DeviceAlert.js';
import Device from '../models/Device.js';
import OTBR from '../models/OTBR.js';
import StreetlightAreaRuleState from '../models/StreetlightAreaRuleState.js';
import StreetlightRuleEvent from '../models/StreetlightRuleEvent.js';
import StreetlightRuleState from '../models/StreetlightRuleState.js';
import { deviceAlertToNotification, unlinkFromEndedGroup } from './deviceAlertService.js';
import { resolveExpectedLanternState, resolveRatedPower } from './lanternFaultService.js';
import {
  DEFAULT_V2_CONFIG,
  correlateAreaBlackoutV2,
  evaluationClock,
  lampCtrlState,
  reduceAreaLifecycleV2,
  streetlightConfigForSource,
} from './streetlightRuleEngineV2.js';
import { LANTERN_FAULT_RULE_IDS, RULE_CATALOG } from './streetlightRuleEngine.js';
import { evaluateAndPersistStreetlightV2 } from './streetlightRulePersistenceService.js';
import { invalidateLanternOverviewSnapshots } from './lanternOverviewRevisionService.js';
import { currentSensorHistory, recordHeartbeatState } from './lanternStateService.js';

const finite = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const identityFor = (values = {}) =>
  String(values.lantern_id || values.eui64 || values.node_id || values.otbr_id || '')
    .trim()
    .toUpperCase();

const scopePart = (value, fallback) =>
  String(value || fallback)
    .trim()
    .toUpperCase()
    .replace(/^PARLIMEN\s+/, '')
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '') || fallback;

function commandFromExpected(expected = {}) {
  const pwm = finite(expected.expected_pwm);
  const effectiveCommand = pwm === null ? 'UNKNOWN' : pwm === 0 ? 'OFF' : pwm >= 100 ? 'ON' : 'DIM';
  return {
    effective_command: effectiveCommand,
    source: expected.source || 'unknown',
    deterministic: effectiveCommand !== 'UNKNOWN',
    evidence: expected,
  };
}

export function buildStreetlightClassificationUpdate(values = {}, persisted = {}) {
  if (!persisted.classification_changed) return null;
  const decision = persisted.decision || {};
  const state = persisted.state || {};
  return {
    identity_key: state.identity_key || identityFor(values),
    lantern_id: values.lantern_id || null,
    node_id: values.node_id || decision.node_id || null,
    group_id: values.group_id || null,
    parlimen: values.parlimen || null,
    data_source: decision.data_source || values.data_source || null,
    rule_id: decision.active_rule_id || decision.primary_rule_id || null,
    active_rule_id: decision.active_rule_id || null,
    candidate_rule_id: state.candidate_rule_id || null,
    lifecycle_status: decision.lifecycle_status || state.status || null,
    lifecycle_action: decision.lifecycle_action || state.action || null,
    source_timestamp: decision.source_timestamp || null,
    evaluated_at: decision.evaluated_at || null,
    classification_change: persisted.classification_change || null,
  };
}

export const v2AlertTypeFor = (rule = {}) => v2AlertType(rule);
function v2AlertType(rule = {}) {
  if (rule.rule_id === 'R12') return 'power_loss';
  if (rule.rule_id === 'R13') return 'blackout';
  if (rule.category === 'LANTERN_FAULT') return 'lantern_fault';
  if (rule.domain === 'sensor') return 'sensor_fault';
  if (rule.domain === 'supply' || rule.domain === 'power_quality') return 'supply_fault';
  if (rule.domain === 'asset') return 'asset_fault';
  return 'node_fault';
}

export async function syncNodeAlert(values, decision, now, io) {
  const identityKey = identityFor(values);
  const identityConditions = [
    values.eui64 ? { eui64: values.eui64 } : null,
    values.node_id ? { node_id: values.node_id } : null,
    { alert_key: { [Op.like]: `lantern_fault:${identityKey}:%` } },
    { alert_key: `power_loss:${identityKey}` },
  ].filter(Boolean);
  const open = await DeviceAlert.findAll({
    where: {
      status: { [Op.in]: ['active', 'acknowledged'] },
      [Op.or]: [
        { alert_key: { [Op.like]: `streetlight:v2:${identityKey}:%` } },
        ...(identityConditions.length
          ? [
              {
                [Op.and]: [
                  { type: { [Op.in]: ['lantern_fault', 'power_loss', 'supply_fault'] } },
                  { [Op.or]: identityConditions },
                ],
              },
            ]
          : []),
      ],
    },
  });
  const activeRuleId = decision.active_rule_id;
  for (const alert of open) {
    if (alert.alert_key.startsWith('streetlight:v2:') && alert.event_code === activeRuleId)
      continue;
    await alert.update({
      status: 'resolved',
      state: 'cleared',
      alarm: false,
      resolved_at: now,
      resolved_by: 'system',
      latest_payload: {
        ...(alert.latest_payload || {}),
        resolved_by_rule_engine_v2_at: now.toISOString(),
        resolution_reason: 'superseded_by_streetlight_rule_engine_v2',
      },
    });
    io?.emit?.('device_alert_resolved', deviceAlertToNotification(alert));
  }
  if (!activeRuleId || RULE_CATALOG[activeRuleId]?.health === 'NORMAL') return;
  const catalog = { rule_id: activeRuleId, ...RULE_CATALOG[activeRuleId] };
  const alertKey = `streetlight:v2:${identityKey}:${activeRuleId}`;
  const [alert] = await DeviceAlert.findOrCreate({
    where: { alert_key: alertKey },
    defaults: {
      alert_key: alertKey,
      type: v2AlertType(catalog),
      event: v2AlertType(catalog),
      event_code: activeRuleId,
      event_name: catalog.label,
      severity: catalog.severity,
      status: 'active',
      state: 'active',
      alarm: true,
      eui64: values.eui64 || null,
      node_id: values.node_id || null,
      group_id: values.group_id || null,
      source: decision.data_source,
      first_seen_at: now,
      last_seen_at: now,
      count: 0,
      latest_payload: decision,
    },
  });
  const reopening = alert.status === 'resolved';
  await alert.update({
    ...(reopening ? await unlinkFromEndedGroup(alert) : {}),
    // The rule as it is now -- its type, name and severity -- not as it was
    // when the alert row was first created (one meaning per rule, 22 Oct:
    // 1,696 alerts still carried an older engine's lantern_fault type).
    type: v2AlertType(catalog),
    event: v2AlertType(catalog),
    event_name: catalog.label,
    severity: catalog.severity,
    source: decision.data_source || alert.source,
    status: reopening ? 'active' : alert.status,
    state: 'active',
    alarm: true,
    resolved_at: null,
    resolved_by: null,
    first_seen_at: reopening ? now : alert.first_seen_at,
    last_seen_at: decision.source_timestamp || now,
    count: Number(alert.count || 0) + (decision.lifecycle_action === 'updated' ? 0 : 1),
    latest_payload: decision,
  });
  io?.emit?.('device_alert_update', deviceAlertToNotification(alert));
}

async function evaluateArea(groupId, now, io, context = {}) {
  if (!groupId) return null;
  const [states, topologyMembers] = await Promise.all([
    StreetlightRuleState.findAll({ where: { group_id: groupId }, raw: true }),
    Device.findAll({
      where: { group_id: groupId },
      attributes: ['node_id', 'eui64', 'otbr_id', 'parlimen'],
      raw: true,
    }),
  ]);
  const otbrId =
    context.otbr_id || topologyMembers.map((member) => member.otbr_id).find(Boolean) || null;
  // The street's own parliament (its lanterns' devices rows) before the
  // gateway's: a gateway can serve streets across a parliament boundary.
  const memberParlimen =
    topologyMembers.map((member) => String(member.parlimen || '').trim()).find(Boolean) || null;
  const otbr =
    !context.parlimen && !memberParlimen && otbrId
      ? await OTBR.findOne({ where: { otbr_id: otbrId }, attributes: ['parlimen'], raw: true })
      : null;
  const parlimen = context.parlimen || memberParlimen || otbr?.parlimen || null;
  const stateByIdentity = new Map();
  states.forEach((state) => {
    [state.identity_key, state.node_id].forEach((identity) => {
      const key = String(identity || '')
        .trim()
        .replace(/^0x/i, '')
        .toUpperCase();
      if (key) stateByIdentity.set(key, state);
    });
  });
  const topologyStates = topologyMembers.map((member) => {
    const keys = [member.eui64, member.node_id]
      .map((identity) =>
        String(identity || '')
          .trim()
          .replace(/^0x/i, '')
          .toUpperCase(),
      )
      .filter(Boolean);
    return keys.map((key) => stateByIdentity.get(key)).find(Boolean) || null;
  });
  const topologyComplete =
    topologyMembers.length > 0 &&
    topologyStates.every(
      (state) => state && state.expected_on !== null && state.expected_on !== undefined,
    );
  const evaluation = correlateAreaBlackoutV2(
    topologyStates.filter(Boolean).map((state) => ({
      node_id: state.node_id || state.identity_key,
      rule_id: state.active_rule_id,
      confirmed: state.status === 'ACTIVE',
      quality_status: state.latest_decision?.quality?.status,
      source_timestamp: state.last_source_timestamp,
      expected_on: state.expected_on,
      topology_member: true,
    })),
    {
      now,
      topology_valid: topologyComplete,
      topology_version: context.topology_version || 'device_group_membership',
      otbr_online: context.otbr_online ?? null,
      feeder_evidence: context.feeder_evidence || null,
    },
  );
  const scopeKey = `v2:group:${String(groupId).trim().toUpperCase()}`;
  const [state] = await StreetlightAreaRuleState.findOrCreate({
    where: { scope_key: scopeKey },
    defaults: { scope_key: scopeKey, group_id: groupId },
  });
  const transition = reduceAreaLifecycleV2(state.get({ plain: true }), evaluation, {}, now);
  const nextStatus = transition.status;
  const recoveryStartedAt = transition.recovery_started_at;
  let incidentId = state.incident_id;
  if (evaluation.rule_id === 'R13') {
    if (transition.action === 'activated' || !incidentId) {
      incidentId = `R13-${String(groupId)
        .replace(/[^A-Z0-9]+/gi, '-')
        .toUpperCase()}-${now.getTime()}`;
    }
  }
  await state.update({
    status: nextStatus,
    incident_id: incidentId,
    first_active_at: transition.first_active_at || state.first_active_at,
    recovery_started_at: recoveryStartedAt,
    last_evaluated_at: now,
    topology_version: evaluation.topology_version,
    config_version: evaluation.config_version,
    latest_evaluation: evaluation,
  });
  if (transition.action === 'activated' || transition.action === 'resolved') {
    await StreetlightRuleEvent.create({
      identity_key: scopeKey,
      node_id: null,
      data_source: 'AREA_CORRELATOR',
      rule_id: 'R13',
      transition: transition.action.toUpperCase(),
      occurred_at: now,
      source_timestamp: now,
      rule_version: DEFAULT_V2_CONFIG.version,
      config_version: evaluation.config_version,
      evidence: evaluation,
      observation_id: null,
    });
  }

  const alertKey = `streetlight:v2:area:${scopeKey}:${incidentId || 'pending'}`;
  const alertScopeKey = `streetlight_v2:${scopePart(parlimen, 'UNKNOWN')}:${scopePart(groupId, 'UNKNOWN')}`;
  let alert = await DeviceAlert.findOne({ where: { alert_key: alertKey } });
  if (nextStatus === 'ACTIVE') {
    const payload = {
      ...evaluation,
      incident_id: incidentId,
      group_id: groupId,
      parlimen,
      active_rule_id: 'R13',
      confirmed: true,
      lifecycle_status: 'ACTIVE',
    };
    if (!alert) {
      alert = await DeviceAlert.create({
        alert_key: alertKey,
        type: 'blackout',
        event: 'blackout',
        event_code: 'R13',
        event_name: RULE_CATALOG.R13.label,
        severity: 'critical',
        status: 'active',
        state: 'active',
        alarm: true,
        group_id: groupId,
        scope_key: alertScopeKey,
        source: 'streetlight_v2',
        first_seen_at: now,
        last_seen_at: now,
        count: 1,
        latest_payload: payload,
      });
    } else {
      await alert.update({
        status: alert.status === 'resolved' ? 'active' : alert.status,
        state: 'active',
        alarm: true,
        resolved_at: null,
        resolved_by: null,
        scope_key: alertScopeKey,
        last_seen_at: now,
        count: Number(alert.count || 0) + 1,
        latest_payload: payload,
      });
    }
    io?.emit?.('device_alert_update', deviceAlertToNotification(alert));
  } else if (nextStatus === 'RESOLVED' && alert && alert.status !== 'resolved') {
    await alert.update({
      status: 'resolved',
      state: 'cleared',
      alarm: false,
      resolved_at: now,
      resolved_by: 'system',
      latest_payload: { ...(alert.latest_payload || {}), ...evaluation },
    });
    io?.emit?.('device_alert_resolved', deviceAlertToNotification(alert));
  }
  return { ...evaluation, lifecycle_status: nextStatus, incident_id: incidentId };
}

function canonicalFallback(values, now) {
  return {
    schema_version: 'SL_CANONICAL_V2_COMPAT',
    data_source: values.data_source || values.source || 'UNKNOWN',
    raw_input: values.raw || values,
    source_timestamp: new Date(values.ts_ms ?? values.timestamp ?? now).toISOString(),
    received_at: now.toISOString(),
    parse_ok: values.parse_ok !== false,
    parse_errors: values.parse_errors || [],
    node_id: values.node_id || values.eui64 || null,
    message_id: values.msg_id == null ? null : String(values.msg_id),
    vrms: finite(values.vrms ?? values.voltage),
    irms: finite(values.irms ?? values.current),
    power_w: finite(values.pwr ?? values.powerW ?? values.active_power),
    pf: finite(values.pf),
    zcd: finite(values.zcd),
    gps_timefix: finite(values.gps_timefix),
    off_ctrl: finite(values.off_ctrl),
    on_ctrl: finite(values.on_ctrl),
    dim_ctrl: finite(values.dim_ctrl ?? values.dim),
    lamp_ctrl: lampCtrlState(values.lamp_ctrl),
  };
}

// The device's own reported command register (0 OFF / 1 ON / 2 DIM) is
// ground truth for "what is this lantern currently commanded to do" -- the
// schedule/manual-override "expected" state below only says what it SHOULD
// be commanded, which can lag or disagree with what was actually applied
// (a later schedule change, a manual override since reverted, clock drift).
// Node 9B31 latched R08 (LANTERN_FAULT_ON) from a stale expected_pwm=100
// while its own lamp_ctrl had already read back 0 (OFF) for days -- prefer
// the raw telemetry whenever the device reports one.
export function commandFromRawLampCtrl(observation = {}) {
  const value = lampCtrlState(observation.lamp_ctrl);
  if (value === null) return null;
  const effectiveCommand = value === 0 ? 'OFF' : value === 1 ? 'ON' : 'DIM';
  return {
    effective_command: effectiveCommand,
    source: 'raw_lamp_ctrl',
    deterministic: true,
    evidence: { lamp_ctrl: value },
  };
}

// Everything evaluateAndPersistStreetlightHeartbeat decides before it writes
// anything: the timetable's expectation, the rated power, the command source
// and the classifier context. Read-only. The heartbeat simulator's dry run
// calls it too, so a test reading is judged on exactly the inputs a live one
// would be.
export async function prepareStreetlightEvaluation(values = {}, now = new Date()) {
  const identityKey = identityFor(values);
  if (!identityKey) throw new Error('Street-light identity is required');
  const canonicalInput = values.canonical_v2 || canonicalFallback(values, now);
  // The timetable as it stood when the reading reached us, not when our
  // consumer got round to it (evaluationClock): behind a backlog those are
  // hours apart.
  const expected = await resolveExpectedLanternState(values, evaluationClock(canonicalInput, now));
  const suppliedRatedPower = finite(values.rated_power_w);
  const ratedPower =
    suppliedRatedPower ??
    (await resolveRatedPower({
      lantern_id: values.lantern_id || null,
      eui64: values.eui64 || null,
    }));
  const canonical =
    values.on_envelope || values.dim_envelope
      ? {
          ...canonicalInput,
          source_context: {
            ...(canonicalInput.source_context || {}),
            ...(values.on_envelope ? { on_envelope: values.on_envelope } : {}),
            ...(values.dim_envelope ? { dim_envelope: values.dim_envelope } : {}),
          },
        }
      : canonicalInput;
  const commandResult = commandFromRawLampCtrl(canonical) ?? commandFromExpected(expected);
  const evaluationConfig = streetlightConfigForSource(canonical.data_source || values.data_source);
  // The current sensor's history (Node Fault Matrix 2 against 7/8). Never at
  // the cost of the evaluation: without it the sensor counts as working.
  const currentSensor = await currentSensorHistory(identityKey).catch(() => null);
  const context = {
    identity_key: identityKey,
    current_sensor: currentSensor,
    lantern_id: values.lantern_id || null,
    group_id: values.group_id || null,
    expected_on: expected.expected_on,
    command_result: commandResult,
    gps_time_valid: finite(canonical.gps_timefix) > 0,
    on_envelope: values.on_envelope,
    dim_envelope: values.dim_envelope,
    rated_power_w: ratedPower,
    asset_evidence: values.asset_evidence,
    now,
  };
  return { identityKey, expected, canonical, commandResult, evaluationConfig, context };
}

// The flat lantern fields every caller reads off an evaluation. Pure; shared
// by the live path below and the simulator's dry run.
export function summarizeStreetlightEvaluation({
  decision = {},
  canonical = {},
  expected = {},
  commandResult = {},
  area = null,
  values = {},
} = {}) {
  const activeRuleId = decision.active_rule_id;
  const activeRule = activeRuleId ? RULE_CATALOG[activeRuleId] : null;
  const candidateRule = decision.primary_rule_id ? RULE_CATALOG[decision.primary_rule_id] : null;
  const lifecycleHealth =
    activeRule?.health ||
    (decision.lifecycle_status === 'CANDIDATE'
      ? 'SUSPECT'
      : candidateRule?.health === 'NORMAL'
        ? 'NORMAL'
        : 'UNKNOWN');
  // The lamp as the engine read it on this reading (observedLampState: under
  // 15 W dark, from 15 W lit; by the current when the power is not trusted;
  // neither when it cannot tell). Until 23 Oct this label drew its own line
  // at the retired V2 engine's 10 W, so 6AA9 at 13 W all night was stored
  // "lamp ON" while the engine judged it dark.
  const observed = String(decision.evidence?.observed_lamp_state || '').toUpperCase();
  const actualState =
    observed === 'ON'
      ? commandResult.effective_command === 'DIM'
        ? 'DIM'
        : 'ON'
      : observed === 'OFF'
        ? 'OFF'
        : 'UNKNOWN';
  // The engine's own operating_state (the workbook's: what the lamp draws,
  // R18 -> ON) is not the lantern's operating state. That is
  // lanternStateService's alone -- switched by its command, an open fault
  // overriding, nothing ON before its switch-on (user rules) -- and the map
  // reads it from the overview. This summary is spread onto every live
  // heartbeat, and the client spreads that onto its lantern rows: on 22 Oct
  // the engine's 'ON' replaced the stored OFF and 24 Seputeh lanterns showed
  // ON at 18:59 from their power-up flicker. Kept, renamed, for diagnosis.
  const { operating_state: engineOperatingState = null, ...verdict } = decision;
  return {
    ...verdict,
    engine_operating_state: engineOperatingState,
    rule_id: activeRuleId || decision.primary_rule_id,
    rule_label: activeRule?.label || decision.rule_label,
    health_status: lifecycleHealth,
    fault_code: activeRule?.label || null,
    fault_domain: activeRule?.domain || null,
    severity: activeRule?.severity || 'normal',
    lantern_faulty: LANTERN_FAULT_RULE_IDS.includes(activeRuleId),
    lantern_status: LANTERN_FAULT_RULE_IDS.includes(activeRuleId) ? 'FAULTY' : 'HEALTHY',
    lantern_fault: LANTERN_FAULT_RULE_IDS.includes(activeRuleId) ? 1 : 0,
    lantern_fault_code: LANTERN_FAULT_RULE_IDS.includes(activeRuleId) ? activeRuleId : null,
    lantern_fault_label: LANTERN_FAULT_RULE_IDS.includes(activeRuleId)
      ? activeRule?.label || null
      : null,
    lantern_fault_status: LANTERN_FAULT_RULE_IDS.includes(activeRuleId) ? 'ACTIVE' : 'NORMAL',
    lantern_expected_pwm: expected.expected_pwm,
    lantern_expected_state: commandResult.effective_command,
    lantern_actual_state: actualState,
    availability_status: canonical.parse_ok ? 'ONLINE' : 'INVALID',
    lantern_fault_reason: LANTERN_FAULT_RULE_IDS.includes(activeRuleId)
      ? activeRule?.label || null
      : null,
    lantern_warning:
      activeRuleId && !LANTERN_FAULT_RULE_IDS.includes(activeRuleId)
        ? activeRule?.label || null
        : null,
    lamp_state: actualState.toLowerCase(),
    isFaultyLantern: LANTERN_FAULT_RULE_IDS.includes(activeRuleId),
    is_lamp_on: actualState === 'ON' || actualState === 'DIM',
    expected_lamp_on: expected.expected_on,
    mains_available: activeRuleId === 'R12' ? false : canonical.vrms >= 120,
    measurement_valid_for_fault: decision.quality?.status === 'VALID',
    is_daylight_burner: activeRuleId === 'R04',
    mains_status: activeRuleId === 'R12' ? 'UNAVAILABLE' : 'AVAILABLE',
    power_loss_status: activeRuleId === 'R12' ? 'ACTIVE' : 'NORMAL',
    power_loss_reason: activeRuleId === 'R12' ? activeRule?.label || null : null,
    blackout_status: area?.lifecycle_status || 'NORMAL',
    blackout_group_id: area?.lifecycle_status === 'ACTIVE' ? values.group_id || null : null,
    blackout_incident_id: area?.lifecycle_status === 'ACTIVE' ? area.incident_id : null,
    expected_source: expected.source,
  };
}

// `reevaluateStored` re-classifies a reading already on file under the current
// rules instead of holding it as a duplicate -- for one-off corrections after a
// rule change, where `now` is the reading's own time. The area lifecycle is
// left alone then: R13 correlates live states against the clock, and a past
// `now` would replay it out of order.
export async function evaluateAndPersistStreetlightHeartbeat(
  values = {},
  { io = null, now = new Date(), reevaluateStored = false } = {},
) {
  const { expected, canonical, commandResult, evaluationConfig, context } =
    await prepareStreetlightEvaluation(values, now);
  const persisted = await evaluateAndPersistStreetlightV2(
    canonical,
    {
      ...context,
      reevaluate_stored: reevaluateStored,
    },
    evaluationConfig,
  );
  // Heartbeat-driven state transition (lanternStateService): health from the
  // verdict just persisted, operating state from the reading. Never at the
  // cost of the evaluation itself.
  if (!reevaluateStored) {
    await recordHeartbeatState({
      identityKey: persisted.state?.identity_key,
      nodeId: canonical.node_id || values.node_id || null,
      canonical,
      decision: persisted.decision,
      ruleState: persisted.state,
      firstEverReading: persisted.rule_state_created === true,
    }).catch((error) => console.warn('[lantern-state] heartbeat not recorded:', error.message));
  }
  const classificationUpdate = buildStreetlightClassificationUpdate(values, persisted);
  if (classificationUpdate) {
    invalidateLanternOverviewSnapshots();
    io?.emit?.('streetlight:classification-update', classificationUpdate);
  }
  await syncNodeAlert(values, persisted.decision, now, io);
  const area = reevaluateStored ? null : await evaluateArea(values.group_id, now, io, values);
  return {
    ...summarizeStreetlightEvaluation({
      decision: persisted.decision,
      canonical,
      expected,
      commandResult,
      area,
      values,
    }),
    streetlight_v2: persisted,
  };
}
