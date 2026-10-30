// src/services/heartbeatSimulationService.js
//
// Heartbeat simulator for SELMOS lanterns (the F-key window in the web app).
//
// A simulated heartbeat is a canonical s3-gateway message (see
// heartbeatSimulationEvent.js), and it is judged by the same code a real one
// off s5.telemetry.heartbeat.v1 is:
//
// - TEST runs normalizeCanonicalHeartbeatV1 -> prepareStreetlightEvaluation ->
//   classifyStreetlightV2 -> reduceRuleLifecycle against the lantern's real
//   current state, and writes NOTHING.
// - SEND hands the message to processCanonicalHeartbeatEvent, the Kafka
//   consumer's own handler, so the lantern's rule state, alerts and the map
//   change exactly as they would for a real heartbeat.
//
// The message is never published to Kafka. That broker belongs to the
// light-vision-iot-ingestion team and we only read from it
// (config/ingestionKafka.js); other consumers would receive a fake reading.
//
// Before a send first touches a lantern, the rows it can change are saved
// (heartbeat_simulation_snapshots), so UNDO can put the lantern and its street
// group back as they were and delete every simulated reading.
import { Op, QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import { isCanonicalOwnedNode } from '../config/canonicalOwnedNodes.js';
import BlackoutState from '../models/BlackoutState.js';
import CanonicalNodeObservation from '../models/CanonicalNodeObservation.js';
import { findDeviceByNodeId } from '../models/Device.js';
import DeviceAlert from '../models/DeviceAlert.js';
import HeartbeatSimulation from '../models/HeartbeatSimulation.js';
import HeartbeatSimulationSnapshot from '../models/HeartbeatSimulationSnapshot.js';
import LanternPowerLossState from '../models/LanternPowerLossState.js';
import SelmosNodeStatus from '../models/SelmosNodeStatus.js';
import StreetlightAreaRuleState from '../models/StreetlightAreaRuleState.js';
import StreetlightRuleEvent from '../models/StreetlightRuleEvent.js';
import StreetlightRuleState from '../models/StreetlightRuleState.js';
import { usableLanternId } from '../utils/selmosLanternIdentity.js';
import { classifyPowerLoss, nextPowerLossLifecycle } from './blackoutClassifier.js';
import {
  legacyTelemetryFields,
  processCanonicalHeartbeatEvent,
} from './canonicalHeartbeatConsumer.js';
import { deviceAlertToNotification } from './deviceAlertService.js';
import {
  buildSimulatedCanonicalEvent,
  markSimulatedEvent,
  normalizeSimulationNodeId,
  restampSimulatedEvent,
  SIMULATION_MAX_AGE_SECONDS,
  SIMULATION_TOPIC_FAMILY,
  validateSimulatedEvent,
} from './heartbeatSimulationEvent.js';
import { invalidateLanternOverviewSnapshots } from './lanternOverviewRevisionService.js';
import { isSelmosIngestEnabled } from './selmosService.js';
import {
  prepareStreetlightEvaluation,
  summarizeStreetlightEvaluation,
} from './streetlightLiveEvaluationService.js';
import {
  activeDecision,
  describeStreetlightClassificationChange,
} from './streetlightRulePersistenceService.js';
import { DEFAULT_V2_CONFIG, normalizeCanonicalHeartbeatV1 } from './streetlightRuleEngineV2.js';
import {
  RULE_CATALOG,
  classifyStreetlight,
  reduceStreetlightLifecycle,
} from './streetlightRuleEngine.js';

const CANONICAL_TOPIC = process.env.KAFKA_CANONICAL_HEARTBEAT_TOPIC || 's5.telemetry.heartbeat.v1';
const DATA_SOURCE = 'CANONICAL_HEARTBEAT_V1';
const CATALOG_TTL_MS = 5 * 60_000;
// A lantern whose rule state was fed by Kafka this recently reports through a
// gateway, not SELMOS, and a simulated reading would fight its real ones.
const KAFKA_ACTIVE_WINDOW_MS = 48 * 60 * 60_000;

export class SimulationError extends Error {
  constructor(message, status = 400, details = undefined) {
    super(message);
    this.name = 'SimulationError';
    this.status = status;
    this.details = details;
  }
}

const upper = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase();
const isoOrNull = (value) => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};
const finiteOrNull = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

// ---------------------------------------------------------------------------
// One at a time. Snapshots must be taken before the first write and undo must
// not interleave with a send, so live work is serialised in this process.
let queue = Promise.resolve();
function serialised(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

// ---------------------------------------------------------------------------
// Picker: parliament -> street group -> lantern, SELMOS lanterns only.

let catalogCache = null;

async function loadCatalogRows() {
  if (catalogCache && Date.now() - catalogCache.at < CATALOG_TTL_MS) return catalogCache.rows;
  // ~40k narrow rows, ~80 ms from cache; held for five minutes so opening and
  // browsing the window costs nothing after the first look.
  const rows = await SelmosNodeStatus.findAll({
    attributes: ['node_id', 'lantern_id', 'parliament_id', 'parliament', 'street_code'],
    raw: true,
  });
  const selmosOnly = rows.filter(
    (row) => row.node_id && !isCanonicalOwnedNode(row.node_id, row.lantern_id),
  );
  catalogCache = { at: Date.now(), rows: selmosOnly };
  return selmosOnly;
}

export async function listSimulationParliaments() {
  const rows = await loadCatalogRows();
  const byId = new Map();
  for (const row of rows) {
    const id = upper(row.parliament_id) || upper(row.parliament) || 'UNKNOWN';
    const entry = byId.get(id) || {
      parliament_id: id,
      parliament: row.parliament || id,
      lantern_count: 0,
      groups: new Set(),
    };
    entry.lantern_count += 1;
    if (row.street_code) entry.groups.add(row.street_code);
    byId.set(id, entry);
  }
  return [...byId.values()]
    .map(({ groups, ...entry }) => ({ ...entry, group_count: groups.size }))
    .sort((a, b) => a.parliament.localeCompare(b.parliament));
}

export async function listSimulationGroups(parliamentId) {
  if (!parliamentId) throw new SimulationError('Choose an area first.');
  const target = upper(parliamentId);
  const rows = await loadCatalogRows();
  const byGroup = new Map();
  for (const row of rows) {
    const id = upper(row.parliament_id) || upper(row.parliament) || 'UNKNOWN';
    if (id !== target) continue;
    const group = row.street_code || '(no group)';
    byGroup.set(group, (byGroup.get(group) || 0) + 1);
  }
  return [...byGroup.entries()]
    .map(([group_id, lantern_count]) => ({ group_id, lantern_count }))
    .sort((a, b) => a.group_id.localeCompare(b.group_id));
}

async function ruleStatesFor(identities) {
  const keys = [...new Set(identities.map(upper).filter(Boolean))];
  if (!keys.length) return new Map();
  const states = await StreetlightRuleState.findAll({
    where: {
      [Op.or]: [{ identity_key: { [Op.in]: keys } }, { node_id: { [Op.in]: keys } }],
    },
    attributes: [
      'identity_key',
      'node_id',
      'status',
      'active_rule_id',
      'candidate_rule_id',
      'data_source',
      'last_source_timestamp',
      'latest_decision',
    ],
    raw: true,
  });
  const byKey = new Map();
  for (const state of states) {
    for (const key of [state.identity_key, state.node_id]) {
      if (key) byKey.set(upper(key), state);
    }
  }
  return byKey;
}

async function openSimulationIdentities(identities = null) {
  const where = { mode: 'live', undone_at: null };
  if (identities) where.identity_key = { [Op.in]: identities.map(upper) };
  const rows = await HeartbeatSimulation.findAll({
    where,
    attributes: ['identity_key', [sequelize.fn('count', sequelize.col('id')), 'count']],
    group: ['identity_key'],
    raw: true,
  });
  return new Map(rows.map((row) => [upper(row.identity_key), Number(row.count)]));
}

function kafkaActive(state, hasOpenSimulation, nowMs = Date.now()) {
  if (!state || hasOpenSimulation) return false;
  if (state.data_source !== DATA_SOURCE) return false;
  const lastMs = new Date(state.last_source_timestamp || 0).getTime();
  return Number.isFinite(lastMs) && nowMs - lastMs < KAFKA_ACTIVE_WINDOW_MS;
}

function ruleStateSummary(state) {
  if (!state) return null;
  const decision = state.latest_decision || {};
  const ruleId = state.active_rule_id || decision.primary_rule_id || null;
  return {
    identity_key: state.identity_key,
    lifecycle_status: state.status,
    active_rule_id: state.active_rule_id || null,
    candidate_rule_id: state.candidate_rule_id || null,
    rule_id: ruleId,
    health_status: ruleId ? RULE_CATALOG[ruleId]?.health || null : null,
    quality: decision.quality?.status || null,
    data_source: state.data_source,
    last_source_timestamp: isoOrNull(state.last_source_timestamp),
  };
}

export async function listSimulationLanterns(parliamentId, groupId) {
  if (!parliamentId || !groupId)
    throw new SimulationError('Choose an area and a street group first.');
  const target = upper(parliamentId);
  const group = String(groupId || '');
  const rows = (await loadCatalogRows()).filter(
    (row) =>
      (upper(row.parliament_id) || upper(row.parliament) || 'UNKNOWN') === target &&
      (row.street_code || '(no group)') === group,
  );
  const identityOf = (row) => upper(usableLanternId(row.lantern_id, row.node_id));
  const [states, open] = await Promise.all([
    ruleStatesFor(rows.flatMap((row) => [identityOf(row), row.node_id])),
    openSimulationIdentities(rows.map(identityOf)),
  ]);
  const nowMs = Date.now();
  return rows
    .map((row) => {
      const identityKey = identityOf(row);
      const state = states.get(identityKey) || states.get(upper(row.node_id)) || null;
      const openCount = open.get(identityKey) || 0;
      return {
        node_id: row.node_id,
        lantern_id: usableLanternId(row.lantern_id, row.node_id),
        identity_key: identityKey,
        group_id: row.street_code || null,
        rule_state: ruleStateSummary(state),
        simulated_readings: openCount,
        kafka_active: kafkaActive(state, openCount > 0, nowMs),
      };
    })
    .sort((a, b) => a.lantern_id.localeCompare(b.lantern_id, undefined, { numeric: true }));
}

// ---------------------------------------------------------------------------
// One lantern: where it is, what it last reported, and whether it may be
// simulated.

async function resolveSimulationLantern(nodeId) {
  const node = normalizeSimulationNodeId(nodeId);
  if (!node || !/^[0-9A-Z_-]{1,64}$/.test(node)) {
    throw new SimulationError('Choose a lantern first.');
  }
  const row =
    (await SelmosNodeStatus.findByPk(node, { raw: true })) ||
    (await SelmosNodeStatus.findOne({
      where: sequelize.where(sequelize.fn('upper', sequelize.col('node_id')), node),
      raw: true,
    }));
  // 422, not 404: the web client treats a 404 as "route missing" and stops
  // calling that path for a minute.
  if (!row) throw new SimulationError(`Lantern ${node} is not a SELMOS lantern.`, 422);
  // The identity the SELMOS sync and the map key this lantern's rule state
  // on: its lantern_id, or its node_id when the lantern_id is a placeholder
  // shared by thousands (see utils/selmosLanternIdentity.js). The simulator
  // must drive that same row (identityHint in the consumer).
  const lanternId = usableLanternId(row.lantern_id, row.node_id);
  return {
    node_id: upper(row.node_id),
    lantern_id: lanternId,
    display_lantern_id: row.lantern_id || row.node_id,
    identity_key: upper(lanternId),
    group_id: row.street_code || null,
    parliament: row.parliament || null,
    parliament_id: row.parliament_id || null,
    pole_id: row.pole_id || null,
    row,
  };
}

async function assertSelmosOwned(lantern) {
  if (isCanonicalOwnedNode(lantern.node_id, lantern.lantern_id)) {
    throw new SimulationError(
      `Lantern ${lantern.lantern_id} now reports through a Kafka gateway, not SELMOS, so it cannot be simulated.`,
      409,
    );
  }
  const device = await findDeviceByNodeId(lantern.node_id);
  if (device) {
    throw new SimulationError(
      `Lantern ${lantern.lantern_id} is a commissioned gateway lantern, not a SELMOS one, so it cannot be simulated.`,
      409,
    );
  }
}

async function assertNotKafkaActive(lantern) {
  const [states, open] = await Promise.all([
    ruleStatesFor([lantern.identity_key, lantern.node_id]),
    openSimulationIdentities([lantern.identity_key]),
  ]);
  const state = states.get(lantern.identity_key) || states.get(lantern.node_id) || null;
  if (kafkaActive(state, (open.get(lantern.identity_key) || 0) > 0)) {
    throw new SimulationError(
      `Lantern ${lantern.lantern_id} received real Kafka heartbeats in the last 48 hours. ` +
        'Sending would mix fake and real readings, so only Test is allowed for it.',
      409,
    );
  }
}

// The last real reading, used to fill the form so a test starts from what the
// lantern actually reported.
function lastReadingFields(row = {}) {
  const raw = row.raw_payload && typeof row.raw_payload === 'object' ? row.raw_payload : {};
  const pick = (...values) =>
    values.find((value) => value !== null && value !== undefined && value !== '');
  const vrms = finiteOrNull(pick(row.vrms, row.voltage));
  const irms = finiteOrNull(pick(row.irms, row.current));
  const pwr = finiteOrNull(pick(row.pwr, row.active_power));
  const derivedPf =
    vrms && irms && pwr !== null ? Math.min(1, Math.max(0, pwr / (vrms * irms))) : null;
  const dcRaw = finiteOrNull(row.dc_status);
  return {
    ack_code: String(pick(raw.ack_code, row.ack_code, 'H1')).toUpperCase(),
    voltage_v: vrms,
    current_a: irms,
    power_w: pwr,
    // SELMOS bulk carries no pf; derive it as selmosService does.
    power_factor:
      finiteOrNull(row.pf) ?? (derivedPf === null ? null : Number(derivedPf.toFixed(3))),
    // SELMOS stores the logic rail in millivolts.
    dc_voltage_v: dcRaw === null ? null : dcRaw > 100 ? Number((dcRaw / 1000).toFixed(3)) : dcRaw,
    brightness_pct: null,
    siv: row.siv ?? null,
    hdop: row.hdop ?? null,
    gps_timefix: finiteOrNull(row.gps_timefix),
    ac_status: finiteOrNull(row.ac_status),
    zcd: finiteOrNull(row.zcd),
    vsensor: finiteOrNull(row.vsensor),
    off_ctrl: finiteOrNull(row.off_ctrl),
    on_ctrl: finiteOrNull(row.on_ctrl),
    // SELMOS reports the dim output as a level (100); the gateway message
    // carries it as a bit. Any non-zero level means the output is driven.
    dim_ctrl: finiteOrNull(row.dim_ctrl) === null ? null : Number(row.dim_ctrl) > 0 ? 1 : 0,
    auto_profile: finiteOrNull(row.auto_profile),
    ctrl_mode: finiteOrNull(row.ctrl_mode),
    lamp_ctrl: finiteOrNull(row.lamp_ctrl),
    queue_msg: finiteOrNull(row.queue_msg),
  };
}

export async function getSimulationLantern(nodeId) {
  const lantern = await resolveSimulationLantern(nodeId);
  const [states, open] = await Promise.all([
    ruleStatesFor([lantern.identity_key, lantern.node_id]),
    openSimulationIdentities([lantern.identity_key]),
  ]);
  const state = states.get(lantern.identity_key) || states.get(lantern.node_id) || null;
  const openCount = open.get(lantern.identity_key) || 0;
  const { row, ...rest } = lantern;
  return {
    ...rest,
    selmos_reported_at: isoOrNull(row.raw_reported_at || row.refresh_time),
    selmos_status: row.status || null,
    last_reading: lastReadingFields(row),
    rule_state: ruleStateSummary(state),
    simulated_readings: openCount,
    kafka_active: kafkaActive(state, openCount > 0),
    canonical_owned: isCanonicalOwnedNode(lantern.node_id, lantern.lantern_id),
  };
}

// ---------------------------------------------------------------------------
// The message and its clock.

function resolveTiming({ ageSeconds = 0, evaluateAt = null, allowClockOverride = false } = {}) {
  const age = finiteOrNull(ageSeconds) ?? 0;
  if (age < 0 || age > SIMULATION_MAX_AGE_SECONDS) {
    throw new SimulationError(
      `Reading age must be between 0 and ${SIMULATION_MAX_AGE_SECONDS} seconds.`,
    );
  }
  let nowMs = Date.now();
  if (evaluateAt) {
    if (!allowClockOverride) {
      throw new SimulationError('A different clock can only be used for Test, never for Send.');
    }
    const parsed = new Date(evaluateAt).getTime();
    if (!Number.isFinite(parsed)) throw new SimulationError('The test time is not a valid date.');
    if (Math.abs(parsed - nowMs) > 400 * 24 * 60 * 60_000) {
      throw new SimulationError('The test time must be within about a year of today.');
    }
    nowMs = parsed;
  }
  return { nowMs, readingMs: nowMs - Math.round(age * 1000) };
}

function buildEvent(lantern, body, readingMs) {
  if (body.event !== undefined && body.event !== null) {
    const event = typeof body.event === 'string' ? safeParse(body.event) : body.event;
    const problems = validateSimulatedEvent(event, lantern.node_id);
    if (problems.length) throw new SimulationError(problems.join(' '), 400, { problems });
    const marked = markSimulatedEvent(event);
    return body.keep_message_time === true ? marked : restampSimulatedEvent(marked, readingMs);
  }
  return buildSimulatedCanonicalEvent({
    nodeId: lantern.node_id,
    fields: body.fields || {},
    readingMs,
    gatewayId: body.gateway_id,
    clockLost: body.clock_lost === true,
  });
}

function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new SimulationError(`The message is not valid JSON: ${error.message}`);
  }
}

function lanternView(lantern) {
  return {
    node_id: lantern.node_id,
    lantern_id: lantern.lantern_id,
    identity_key: lantern.identity_key,
    group_id: lantern.group_id,
    parliament: lantern.parliament,
    parliament_id: lantern.parliament_id,
  };
}

function lifecycleView(state = {}) {
  return {
    status: state.status || 'NORMAL',
    active_rule_id: state.active_rule_id || null,
    candidate_rule_id: state.candidate_rule_id || null,
    candidate_count: Number(state.candidate_count || 0),
    clear_count: Number(state.clear_count || 0),
  };
}

function verdictView({
  summary,
  decision,
  previous,
  transition,
  expected,
  commandResult,
  change,
  powerLoss,
}) {
  const ruleId = decision.active_rule_id || decision.primary_rule_id || null;
  const rule = ruleId ? RULE_CATALOG[ruleId] : null;
  return {
    rule_id: ruleId,
    active_rule_id: decision.active_rule_id || null,
    primary_rule_id: decision.primary_rule_id || null,
    rule_label: rule?.label || decision.rule_label || null,
    category: rule?.category || null,
    health_status: summary.health_status,
    severity: summary.severity,
    is_warning: rule?.isWarning === true,
    quality: decision.quality || null,
    lifecycle_before: lifecycleView(previous),
    lifecycle_after: { ...lifecycleView(transition), action: transition.action || null },
    // How many fault readings in a row raise a fault, so the simulator can say
    // "1 of 3" for a reading that was counted but not confirmed.
    confirm_count: DEFAULT_V2_CONFIG.confirmCount,
    classification_changed: Boolean(change),
    expected: {
      expected_on: expected.expected_on ?? null,
      expected_pwm: expected.expected_pwm ?? null,
      source: expected.source || null,
    },
    command: {
      effective_command: commandResult.effective_command,
      source: commandResult.source,
    },
    lamp_actual_state: summary.lantern_actual_state,
    mains_status: summary.mains_status,
    power_loss: powerLoss,
    candidates: (decision.candidates || []).map((entry) => ({
      rule_id: entry.rule_id,
      rule_label: entry.rule_label,
      health_status: entry.health_status,
      severity: entry.severity,
      priority: entry.priority,
    })),
    secondary_faults: decision.secondary_faults || [],
    evidence: decision.evidence || null,
  };
}

function normalizedView(normalized) {
  return {
    parse_ok: normalized.parse_ok,
    parse_errors: normalized.parse_errors || [],
    source_timestamp: normalized.source_timestamp,
    received_at: normalized.received_at,
    timestamp_source: normalized.source_context?.timestamp_source || null,
    timestamp_offset_minutes: normalized.source_context?.timestamp_offset_minutes ?? null,
    ack_code: normalized.ack_code_label,
    ack_meaning: normalized.ack_code_meaning,
  };
}

function kafkaView(event, transportMs) {
  return {
    topic: CANONICAL_TOPIC,
    key: `${event.node_class || 'node-zigbee'}:${normalizeSimulationNodeId(event.node_id ?? event.device_identity?.value)}`,
    timestamp: new Date(transportMs).toISOString(),
    published: false,
  };
}

// What the History tab shows for one run: the verdict and timing, without
// repeating the message (stored beside it). Field names match a live
// response so the window renders both the same way. rule_id and
// lifecycle_status stay at the top level for listOpenSimulations.
function historyResult(response) {
  const verdict = response.verdict || {};
  return {
    rule_id: verdict.rule_id || null,
    lifecycle_status: verdict.lifecycle_after?.status || null,
    source_timestamp: response.normalized?.source_timestamp || null,
    message_id: response.event?.msg_id || null,
    outcome: response.outcome || null,
    observation_id: response.observation_id ?? null,
    evaluated_at: response.evaluated_at || null,
    clock_overridden: response.clock_overridden === true,
    ignored_current_state: response.ignored_current_state === true,
    normalized: response.normalized || null,
    verdict: {
      rule_id: verdict.rule_id || null,
      active_rule_id: verdict.active_rule_id || null,
      primary_rule_id: verdict.primary_rule_id || null,
      health_status: verdict.health_status || null,
      severity: verdict.severity || null,
      is_warning: verdict.is_warning === true,
      quality: verdict.quality || null,
      lifecycle_before: verdict.lifecycle_before || null,
      lifecycle_after: verdict.lifecycle_after || null,
      classification_changed: verdict.classification_changed === true,
      expected: verdict.expected || null,
      command: verdict.command || null,
      lamp_actual_state: verdict.lamp_actual_state || null,
      mains_status: verdict.mains_status || null,
      power_loss: verdict.power_loss || null,
    },
  };
}

const actorName = (user) => user?.display_name || user?.username || user?.email || null;

// ---------------------------------------------------------------------------
// TEST: the whole decision; the lantern and the map are not touched. The run
// is logged for the History tab, and a failure to log never fails the test.

export async function testSimulatedHeartbeat(body = {}, { user = null } = {}) {
  const lantern = await resolveSimulationLantern(body.node_id);
  await assertSelmosOwned(lantern);
  const { nowMs, readingMs } = resolveTiming({
    ageSeconds: body.age_seconds,
    evaluateAt: body.evaluate_at,
    allowClockOverride: true,
  });
  const now = new Date(nowMs);
  const event = buildEvent(lantern, body, readingMs);
  // Published now: the reading age is how old it already was when it reached
  // Kafka, which is what the engine's stale gate measures (evaluationClock).
  const transportMs = nowMs;
  const normalized = normalizeCanonicalHeartbeatV1(event, {
    kafkaTimestampMs: transportMs,
    receivedAt: now,
    topic: CANONICAL_TOPIC,
  });
  const legacy = legacyTelemetryFields(normalized);
  const ackCode = normalized.ack_code_label || 'H1';
  const values = {
    ...legacy,
    canonical_v2: normalized,
    data_source: DATA_SOURCE,
    lantern_id: lantern.lantern_id,
    group_id: lantern.group_id,
    parlimen: lantern.parliament,
    eui64: null,
    node_id: lantern.node_id,
    ack_code: ackCode,
    isOnline: true,
    ts_ms: nowMs,
  };
  const prepared = await prepareStreetlightEvaluation(values, now);
  const decision = classifyStreetlight(
    prepared.canonical,
    prepared.context,
    prepared.evaluationConfig,
  );

  const ignoreState = body.ignore_current_state === true;
  const stored = ignoreState
    ? null
    : await StreetlightRuleState.findByPk(prepared.identityKey, { raw: true });
  const previous = stored || {
    identity_key: prepared.identityKey,
    node_id: lantern.node_id,
    data_source: DATA_SOURCE,
    status: 'NORMAL',
    candidate_count: 0,
    clear_count: 0,
  };
  const transition = reduceStreetlightLifecycle(previous, decision, prepared.evaluationConfig);
  const finalDecision = activeDecision(decision, transition);
  const change = describeStreetlightClassificationChange(previous, transition, decision);
  const summary = summarizeStreetlightEvaluation({
    decision: finalDecision,
    canonical: prepared.canonical,
    expected: prepared.expected,
    commandResult: prepared.commandResult,
    values,
  });

  const powerClassification = classifyPowerLoss({
    ...legacy,
    raw_status: ackCode,
    ack_code: ackCode,
    availability_status: summary.availability_status,
  });
  const powerState = ignoreState
    ? null
    : await LanternPowerLossState.findByPk(prepared.identityKey, { raw: true });
  const powerTransition = nextPowerLossLifecycle(powerState || {}, powerClassification);

  const response = {
    mode: 'test',
    written: false,
    lantern: lanternView(lantern),
    evaluated_at: now.toISOString(),
    clock_overridden: Boolean(body.evaluate_at),
    ignored_current_state: ignoreState,
    event,
    kafka: kafkaView(event, transportMs),
    normalized: normalizedView(normalized),
    verdict: verdictView({
      summary,
      decision: finalDecision,
      previous,
      transition,
      expected: prepared.expected,
      commandResult: prepared.commandResult,
      change,
      powerLoss: {
        status_before: powerState?.status || 'NORMAL',
        status_after: powerTransition.status || powerState?.status || 'NORMAL',
        action: powerTransition.action,
        mains_status: powerClassification.mains_status,
        reason: powerClassification.reason,
      },
    }),
  };
  try {
    const logged = await HeartbeatSimulation.create({
      mode: 'test',
      identity_key: lantern.identity_key,
      node_id: lantern.node_id,
      lantern_id: lantern.lantern_id,
      group_id: lantern.group_id,
      parliament: lantern.parliament,
      event,
      result: historyResult(response),
      created_by: actorName(user),
    });
    response.history_id = logged.id;
  } catch (error) {
    console.warn('[heartbeat-simulation] could not log a test run:', error.message);
  }
  return response;
}

// ---------------------------------------------------------------------------
// Snapshots for undo.

const lanternAlertWhere = (identityKey, nodeId) => ({
  [Op.or]: [
    { alert_key: { [Op.like]: `streetlight:v2:${identityKey}:%` } },
    { alert_key: { [Op.like]: `lantern_fault:${identityKey}:%` } },
    { alert_key: `power_loss:${identityKey}` },
    {
      [Op.and]: [
        { type: { [Op.in]: ['lantern_fault', 'power_loss', 'supply_fault'] } },
        { node_id: { [Op.in]: [...new Set([nodeId, identityKey].filter(Boolean))] } },
      ],
    },
  ],
});

const groupAlertWhere = (groupKey) => ({
  [Op.or]: [
    { alert_key: { [Op.like]: `blackout:group:${groupKey}:%` } },
    { alert_key: { [Op.like]: `streetlight:v2:area:v2:group:${groupKey}:%` } },
  ],
});

const areaScopeKey = (groupId) => `v2:group:${upper(groupId)}`;

function snapshotPlans(lantern) {
  const plans = [
    {
      entity_type: 'rule_state',
      entity_key: lantern.identity_key,
      read: (t) =>
        StreetlightRuleState.findByPk(lantern.identity_key, { raw: true, transaction: t }),
    },
    {
      entity_type: 'power_loss_state',
      entity_key: lantern.identity_key,
      read: (t) =>
        LanternPowerLossState.findByPk(lantern.identity_key, { raw: true, transaction: t }),
    },
    {
      entity_type: 'lantern_alerts',
      entity_key: lantern.identity_key,
      list: true,
      read: (t) =>
        DeviceAlert.findAll({
          where: lanternAlertWhere(lantern.identity_key, lantern.node_id),
          raw: true,
          transaction: t,
        }),
    },
  ];
  if (lantern.group_id) {
    const groupKey = upper(lantern.group_id);
    plans.push(
      {
        entity_type: 'area_rule_state',
        entity_key: areaScopeKey(lantern.group_id),
        group: true,
        read: (t) =>
          StreetlightAreaRuleState.findByPk(areaScopeKey(lantern.group_id), {
            raw: true,
            transaction: t,
          }),
      },
      {
        entity_type: 'blackout_state',
        entity_key: lantern.group_id,
        group: true,
        read: (t) => BlackoutState.findByPk(lantern.group_id, { raw: true, transaction: t }),
      },
      {
        entity_type: 'group_alerts',
        entity_key: groupKey,
        group: true,
        list: true,
        read: (t) =>
          DeviceAlert.findAll({ where: groupAlertWhere(groupKey), raw: true, transaction: t }),
      },
    );
  }
  return plans;
}

async function ensureSnapshots(lantern) {
  const created = [];
  await sequelize.transaction(async (transaction) => {
    for (const plan of snapshotPlans(lantern)) {
      const open = await HeartbeatSimulationSnapshot.findOne({
        where: { entity_type: plan.entity_type, entity_key: plan.entity_key, restored_at: null },
        attributes: ['id'],
        transaction,
      });
      if (open) continue;
      const value = await plan.read(transaction);
      const existed = plan.list ? true : Boolean(value);
      await HeartbeatSimulationSnapshot.create(
        {
          entity_type: plan.entity_type,
          entity_key: plan.entity_key,
          identity_key: plan.group ? null : lantern.identity_key,
          group_id: lantern.group_id,
          existed,
          snapshot: plan.list ? value || [] : value || null,
        },
        { transaction },
      );
      created.push(plan.entity_type);
    }
  });
  return created;
}

// ---------------------------------------------------------------------------
// SEND: through the Kafka consumer's own handler.

export function sendSimulatedHeartbeat(body = {}, { user = null } = {}) {
  return serialised(async () => {
    const lantern = await resolveSimulationLantern(body.node_id);
    await assertSelmosOwned(lantern);
    await assertNotKafkaActive(lantern);
    if (body.evaluate_at) {
      throw new SimulationError('A different clock can only be used for Test, never for Send.');
    }
    const { nowMs, readingMs } = resolveTiming({ ageSeconds: body.age_seconds });
    const receivedAt = new Date(nowMs);
    const event = buildEvent(lantern, body, readingMs);

    await ensureSnapshots(lantern);
    const previous = await StreetlightRuleState.findByPk(lantern.identity_key, { raw: true });
    const previousPower = await LanternPowerLossState.findByPk(lantern.identity_key, { raw: true });

    // Recorded before the handler runs, so a send that fails half-way is
    // still found and cleaned up by undo.
    const simulation = await HeartbeatSimulation.create({
      mode: 'live',
      identity_key: lantern.identity_key,
      node_id: lantern.node_id,
      lantern_id: lantern.lantern_id,
      group_id: lantern.group_id,
      parliament: lantern.parliament,
      event,
      created_by: actorName(user),
    });

    let processed;
    try {
      processed = await processCanonicalHeartbeatEvent(event, {
        kafkaTimestampMs: nowMs,
        receivedAt,
        topic: CANONICAL_TOPIC,
        identityHint: {
          lantern_id: lantern.lantern_id,
          group_id: lantern.group_id,
          parlimen: lantern.parliament,
        },
      });
    } catch (error) {
      await simulation.update({ result: { failed: true, error: error.message } });
      throw new SimulationError(
        `The rule engine could not process this reading: ${error.message}`,
        500,
      );
    }

    const evaluated = processed.evaluated || {};
    const persisted = evaluated.streetlight_v2 || {};
    const decision = persisted.decision || {};
    const transition = persisted.state || {};
    const powerState = processed.powerState || {};
    const summary = {
      health_status: evaluated.health_status,
      severity: evaluated.severity,
      lantern_actual_state: evaluated.lantern_actual_state,
      mains_status: evaluated.mains_status,
    };
    const response = {
      mode: 'live',
      written: true,
      outcome: processed.outcome,
      simulation_id: simulation.id,
      observation_id: persisted.observation_id ?? null,
      duplicate_observation: persisted.duplicate_observation === true,
      lantern: lanternView(lantern),
      evaluated_at: receivedAt.toISOString(),
      event,
      kafka: kafkaView(event, nowMs),
      normalized: normalizedView(processed.normalized),
      verdict: verdictView({
        summary,
        decision,
        previous: previous || {},
        transition,
        expected: {
          expected_on: evaluated.expected_lamp_on,
          expected_pwm: evaluated.lantern_expected_pwm,
          source: evaluated.expected_source,
        },
        commandResult: decision.command_evidence || {
          effective_command: evaluated.lantern_expected_state,
          source: null,
        },
        change: persisted.classification_changed ? persisted.classification_change : null,
        powerLoss: {
          status_before: previousPower?.status || 'NORMAL',
          status_after: powerState.power_loss_status || 'NORMAL',
          action: null,
          mains_status: powerState.mains_status || null,
          reason: powerState.power_loss_reason || null,
        },
      }),
      blackout_status: powerState.blackout_status || evaluated.blackout_status || 'NORMAL',
    };
    await simulation.update({
      observation_id: persisted.observation_id ?? null,
      result: historyResult(response),
    });
    response.history_id = simulation.id;
    return response;
  });
}

// ---------------------------------------------------------------------------
// UNDO: the lantern (and, when nothing else there is still simulated, its
// street group) back to how it was before the first send.

function stripTimestamps(row = {}) {
  const { createdAt, updatedAt, created_at, updated_at, ...fields } = row;
  return fields;
}

async function restoreRow(Model, where, snapshot, transaction) {
  if (!snapshot.existed || !snapshot.snapshot) {
    await Model.destroy({ where, transaction });
    return;
  }
  const row = await Model.findOne({ where, transaction });
  if (row) await row.update(stripTimestamps(snapshot.snapshot), { transaction });
  else await Model.create(stripTimestamps(snapshot.snapshot), { transaction });
}

async function restoreAlertSet(snapshot, where, transaction, notices) {
  const before = new Map((snapshot.snapshot || []).map((row) => [Number(row.id), row]));
  const current = await DeviceAlert.findAll({ where, transaction });
  // Deletions first: an alert the simulation opened can hold the one-open-
  // blackout-per-scope slot that a restored alert needs back.
  for (const alert of current) {
    if (before.has(Number(alert.id))) continue;
    notices.resolved.push(deviceAlertToNotification(alert));
    await alert.destroy({ transaction });
  }
  for (const alert of current) {
    const original = before.get(Number(alert.id));
    if (!original) continue;
    const { id, ...fields } = stripTimestamps(original);
    alert.set(fields);
    // Only an alert the simulation actually changed is written back and
    // announced: re-announcing an untouched one would pop a notification for
    // an old alert in every open browser.
    if (!alert.changed()) continue;
    await alert.save({ transaction });
    notices.restored.push(alert);
  }
}

async function undoIdentities(identityKeys, io) {
  const keys = [...new Set(identityKeys.map(upper).filter(Boolean))];
  if (!keys.length) return { undone_lanterns: 0, deleted_readings: 0 };

  const simulations = await HeartbeatSimulation.findAll({
    where: { mode: 'live', identity_key: { [Op.in]: keys }, undone_at: null },
    raw: true,
  });
  const lanternSnapshots = await HeartbeatSimulationSnapshot.findAll({
    where: { identity_key: { [Op.in]: keys }, restored_at: null },
  });
  const groups = [...new Set(simulations.map((row) => row.group_id).filter(Boolean))];
  // A group goes back only when no lantern outside this undo is still
  // simulated in it -- otherwise its rows still carry that lantern's effect.
  const stillSimulatedGroups = new Set(
    (
      await HeartbeatSimulation.findAll({
        where: {
          mode: 'live',
          undone_at: null,
          group_id: { [Op.in]: groups },
          identity_key: { [Op.notIn]: keys },
        },
        attributes: ['group_id'],
        raw: true,
      })
    ).map((row) => row.group_id),
  );
  const restorableGroups = groups.filter((group) => !stillSimulatedGroups.has(group));
  const groupSnapshots = restorableGroups.length
    ? await HeartbeatSimulationSnapshot.findAll({
        where: { identity_key: null, group_id: { [Op.in]: restorableGroups }, restored_at: null },
      })
    : [];

  const firstSnapshotAt = new Map();
  for (const snap of lanternSnapshots) {
    const at = new Date(snap.createdAt).getTime();
    const prev = firstSnapshotAt.get(snap.identity_key);
    if (prev === undefined || at < prev) firstSnapshotAt.set(snap.identity_key, at);
  }

  const notices = { resolved: [], restored: [] };
  let deletedReadings = 0;
  const now = new Date();
  await sequelize.transaction(async (transaction) => {
    for (const key of keys) {
      const sinceMs =
        firstSnapshotAt.get(key) ??
        Math.min(
          ...simulations
            .filter((row) => row.identity_key === key)
            .map((row) => new Date(row.createdAt || row.created_at).getTime()),
        );
      if (!Number.isFinite(sinceMs)) continue;
      // Every simulated reading for this lantern: the recorded ids, plus any a
      // half-finished send stored without recording one. Bounded by the
      // (identity_key, source_timestamp) index.
      const recordedIds = simulations
        .filter((row) => row.identity_key === key && row.observation_id)
        .map((row) => row.observation_id);
      const found = await CanonicalNodeObservation.findAll({
        where: {
          identity_key: key,
          data_source: DATA_SOURCE,
          source_timestamp: {
            [Op.gte]: new Date(sinceMs - (SIMULATION_MAX_AGE_SECONDS + 300) * 1000),
          },
          [Op.and]: [
            sequelize.where(
              sequelize.literal("raw_payload->'source'->>'topic_family'"),
              SIMULATION_TOPIC_FAMILY,
            ),
          ],
        },
        attributes: ['id'],
        raw: true,
        transaction,
      });
      const ids = [...new Set([...recordedIds, ...found.map((row) => row.id)].map(String))];
      if (ids.length) {
        await StreetlightRuleEvent.destroy({
          where: {
            identity_key: key,
            occurred_at: { [Op.gte]: new Date(sinceMs - 5_000) },
            observation_id: { [Op.in]: ids },
          },
          transaction,
        });
        deletedReadings += await CanonicalNodeObservation.destroy({
          where: { id: { [Op.in]: ids } },
          transaction,
        });
      }
    }

    for (const snap of lanternSnapshots) {
      if (snap.entity_type === 'rule_state') {
        await restoreRow(
          StreetlightRuleState,
          { identity_key: snap.entity_key },
          snap,
          transaction,
        );
      } else if (snap.entity_type === 'power_loss_state') {
        await restoreRow(
          LanternPowerLossState,
          { identity_key: snap.entity_key },
          snap,
          transaction,
        );
      } else if (snap.entity_type === 'lantern_alerts') {
        const node = simulations.find((row) => row.identity_key === snap.entity_key)?.node_id;
        await restoreAlertSet(snap, lanternAlertWhere(snap.entity_key, node), transaction, notices);
      }
      await snap.update({ restored_at: now }, { transaction });
    }

    for (const snap of groupSnapshots) {
      if (snap.entity_type === 'area_rule_state') {
        await restoreRow(
          StreetlightAreaRuleState,
          { scope_key: snap.entity_key },
          snap,
          transaction,
        );
        await StreetlightRuleEvent.destroy({
          where: {
            identity_key: snap.entity_key,
            data_source: 'AREA_CORRELATOR',
            occurred_at: { [Op.gte]: new Date(new Date(snap.createdAt).getTime() - 5_000) },
          },
          transaction,
        });
      } else if (snap.entity_type === 'blackout_state') {
        await restoreRow(BlackoutState, { group_id: snap.entity_key }, snap, transaction);
      } else if (snap.entity_type === 'group_alerts') {
        await restoreAlertSet(snap, groupAlertWhere(snap.entity_key), transaction, notices);
      }
      await snap.update({ restored_at: now }, { transaction });
    }

    await HeartbeatSimulation.update(
      { undone_at: now },
      { where: { mode: 'live', identity_key: { [Op.in]: keys }, undone_at: null }, transaction },
    );
  });

  // Same signals a real reading sends, so open maps and alert lists refresh.
  invalidateLanternOverviewSnapshots();
  const restoredStates = await ruleStatesFor(keys);
  for (const key of keys) {
    const sim = simulations.find((row) => row.identity_key === key);
    const state = restoredStates.get(key) || null;
    io?.emit?.('streetlight:classification-update', {
      identity_key: key,
      lantern_id: sim?.lantern_id || key,
      node_id: sim?.node_id || null,
      group_id: sim?.group_id || null,
      parlimen: sim?.parliament || null,
      data_source: state?.data_source || null,
      rule_id: state?.active_rule_id || state?.latest_decision?.primary_rule_id || null,
      active_rule_id: state?.active_rule_id || null,
      candidate_rule_id: state?.candidate_rule_id || null,
      lifecycle_status: state?.status || null,
      lifecycle_action: 'simulation_undone',
      source_timestamp: isoOrNull(state?.last_source_timestamp),
      evaluated_at: now.toISOString(),
      classification_change: { simulation_undone: true },
    });
  }
  notices.resolved.forEach((notice) => io?.emit?.('device_alert_resolved', notice));
  notices.restored.forEach((alert) =>
    io?.emit?.('device_alert_update', deviceAlertToNotification(alert)),
  );

  return {
    undone_lanterns: keys.length,
    deleted_readings: deletedReadings,
    restored_groups: restorableGroups,
    groups_left_simulated: [...stillSimulatedGroups],
    alerts_removed: notices.resolved.length,
    alerts_restored: notices.restored.length,
  };
}

export function undoSimulation({ nodeId = null, all = false } = {}, { io = null } = {}) {
  return serialised(async () => {
    if (all) {
      const open = await openSimulationIdentities();
      return undoIdentities([...open.keys()], io);
    }
    const lantern = await resolveSimulationLantern(nodeId);
    return undoIdentities([lantern.identity_key], io);
  });
}

// ---------------------------------------------------------------------------

export async function listOpenSimulations() {
  const rows = await HeartbeatSimulation.findAll({
    where: { mode: 'live', undone_at: null },
    attributes: [
      'identity_key',
      'node_id',
      'lantern_id',
      'group_id',
      'parliament',
      'created_at',
      'result',
    ],
    order: [['created_at', 'DESC']],
    limit: 500,
    raw: true,
  });
  const byIdentity = new Map();
  for (const row of rows) {
    const entry = byIdentity.get(row.identity_key) || {
      identity_key: row.identity_key,
      node_id: row.node_id,
      lantern_id: row.lantern_id,
      group_id: row.group_id,
      parliament: row.parliament,
      readings: 0,
      last_sent_at: isoOrNull(row.createdAt || row.created_at),
      last_rule_id: row.result?.rule_id || null,
    };
    entry.readings += 1;
    byIdentity.set(row.identity_key, entry);
  }
  return [...byIdentity.values()];
}

// History tab: every lantern ever simulated, newest first.
const HISTORY_MODES = new Set(['live', 'test']);

export async function listSimulationHistory({ mode = 'all', limit = 200 } = {}) {
  const modeFilter = HISTORY_MODES.has(mode) ? mode : null;
  const cap = Math.max(1, Math.min(500, Number(limit) || 200));
  const replacements = { cap, mode: modeFilter };
  const where = modeFilter ? 'WHERE mode = :mode' : '';
  const [rows, latest] = await Promise.all([
    sequelize.query(
      `
      SELECT node_id,
             max(lantern_id) AS lantern_id,
             max(identity_key) AS identity_key,
             max(group_id) AS group_id,
             max(parliament) AS parliament,
             count(*) FILTER (WHERE mode = 'live')::int AS live_count,
             count(*) FILTER (WHERE mode = 'test')::int AS test_count,
             count(*) FILTER (WHERE mode = 'live' AND undone_at IS NULL)::int AS open_count,
             max(created_at) AS last_at
      FROM heartbeat_simulations
      ${where}
      GROUP BY node_id
      ORDER BY max(created_at) DESC
      LIMIT :cap
    `,
      { replacements, type: QueryTypes.SELECT },
    ),
    sequelize.query(
      `
      SELECT DISTINCT ON (node_id)
             node_id, mode, undone_at,
             coalesce(result->'verdict'->>'rule_id', result->>'rule_id') AS rule_id,
             result->'verdict'->'lifecycle_after'->>'status' AS lifecycle_status
      FROM heartbeat_simulations
      ${where}
      ORDER BY node_id, created_at DESC
    `,
      { replacements, type: QueryTypes.SELECT },
    ),
  ]);
  const lastByNode = new Map(latest.map((row) => [row.node_id, row]));
  return rows.map((row) => {
    const last = lastByNode.get(row.node_id) || {};
    return {
      node_id: row.node_id,
      lantern_id: row.lantern_id,
      identity_key: row.identity_key,
      group_id: row.group_id,
      parliament: row.parliament,
      live_count: row.live_count,
      test_count: row.test_count,
      open_count: row.open_count,
      last_at: isoOrNull(row.last_at),
      last_mode: last.mode || null,
      last_rule_id: last.rule_id || null,
      last_lifecycle_status: last.lifecycle_status || null,
    };
  });
}

// One lantern's runs, newest first, with the message each one used.
export async function getSimulationHistory(nodeId, { mode = 'all', limit = 100 } = {}) {
  const node = normalizeSimulationNodeId(nodeId);
  if (!node) throw new SimulationError('Choose a lantern first.');
  const where = { node_id: node };
  if (HISTORY_MODES.has(mode)) where.mode = mode;
  const rows = await HeartbeatSimulation.findAll({
    where,
    order: [
      ['created_at', 'DESC'],
      ['id', 'DESC'],
    ],
    limit: Math.max(1, Math.min(300, Number(limit) || 100)),
    raw: true,
  });
  const first = rows[0] || null;
  return {
    lantern: first
      ? {
          node_id: first.node_id,
          lantern_id: first.lantern_id,
          identity_key: first.identity_key,
          group_id: first.group_id,
          parliament: first.parliament,
        }
      : { node_id: node },
    open_count: rows.filter((row) => row.mode === 'live' && !row.undone_at).length,
    entries: rows.map((row) => ({
      id: row.id,
      mode: row.mode,
      created_at: isoOrNull(row.createdAt || row.created_at),
      created_by: row.created_by,
      undone_at: isoOrNull(row.undone_at),
      observation_id: row.observation_id,
      event: row.event,
      result: row.result,
    })),
  };
}

export async function getSimulationStatus() {
  const open = await listOpenSimulations();
  return {
    selmos_ingest_enabled: isSelmosIngestEnabled(),
    kafka_topic: CANONICAL_TOPIC,
    publishes_to_kafka: false,
    max_age_seconds: SIMULATION_MAX_AGE_SECONDS,
    open_simulations: open,
  };
}
