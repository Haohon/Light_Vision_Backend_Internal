import { DEVICE_CLOCK_AHEAD_TOLERANCE_MS } from '../utils/deviceClock.js';

const finite = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const bit = (value) => {
  const parsed = finite(value);
  return parsed === 0 || parsed === 1 ? parsed : null;
};

// lamp_ctrl is tri-state (0=OFF, 1=ON, 2=DIM) per the workbook's lamp_ctrl
// column, distinct from the single-bit fields above.
export const lampCtrlState = (value) => {
  const parsed = finite(value);
  return parsed === 0 || parsed === 1 || parsed === 2 ? parsed : null;
};

const iso = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

const envNumber = (name, fallback) => {
  const parsed = finite(process.env[name]);
  return parsed === null ? fallback : parsed;
};

export const RULE_ENGINE_VERSION = 'SL_ENGINE_V2_REVISED_2026-09_HB9';
export const NORMALIZER_VERSION = 'SL_CANONICAL_V2_1';

export const DEFAULT_V2_CONFIG = Object.freeze({
  version: RULE_ENGINE_VERSION,
  voltageLossMaxExclusive: 120,
  // Below this a voltage reading with current flowing is the sensor, not the
  // supply: no lamp draws 0.1 A from under 10 V (isVoltageSensorBlind).
  voltageSensorBlindMaxExclusive: envNumber('SL_V2_VOLTAGE_SENSOR_BLIND_MAX', 10),
  voltageLowMaxExclusive: 206,
  voltageHighMaxInclusive: 260,
  powerOffMaxInclusive: 10,
  // Lamp fault with a dead band, the operators' rule since 2026-10-02:
  //   below 15 W  -> R08 (or R18), raised on the first such reading
  //   15-20 W     -> no change: raises nothing and clears nothing
  //   above 20 W  -> the only reading that clears an active R08/R18
  // The workbook's "Pwr < 12 W" raised and cleared on one boundary, so a lamp
  // drawing about 12 W flipped between fault and normal from one reading to
  // the next. Power alone decides: the old "or Irms < 0.1 A" term was a second,
  // higher cutoff in disguise (0.1 A at 230 V is about 21 W), which would have
  // raised faults inside the 15-20 W band.
  r08PowerMaxExclusive: envNumber('SL_V2_R08_POWER_MAX_EXCLUSIVE', 15),
  lanternClearPowerMinExclusive: envNumber('SL_V2_LANTERN_CLEAR_POWER_MIN_EXCLUSIVE', 20),
  currentOffMaxInclusive: 0.01,
  currentOnMinInclusive: 0.1,
  /*
   * Node Fault Matrix (user, 19 Oct): the current sensor tells a relay that
   * did not close from a lamp that does not light. Measured 19 Oct, commanded
   * ON at a healthy voltage: lit lanterns 0.23-0.92 A (p1-p99, median 0.75 A);
   * dark ones whose driver is powered 0.08-0.22 A; nothing connected at all
   * (relay open, or the sensor dead) under 0.02 A.
   */
  currentNoLoadMaxExclusive: envNumber('SL_V2_CURRENT_NO_LOAD_MAX', 0.02),
  // How long a current sensor may go without reading a lit lamp before one
  // reading nothing is "cannot be verified" rather than a relay failed OFF.
  currentSensorAliveWindowMs: envNumber('SL_V2_CURRENT_SENSOR_ALIVE_DAYS', 7) * 24 * 60 * 60 * 1000,
  // Power from the current when the voltage sensor is faulty (matrix 4 and 5):
  // a supply voltage injected for it, and a lit LED driver's power factor.
  nominalSupplyVolts: envNumber('SL_V2_NOMINAL_SUPPLY_VOLTS', 240),
  derivedPowerFactor: envNumber('SL_V2_DERIVED_POWER_FACTOR', 0.97),
  // V_LOW_CLEAR / V_HIGH_CLEAR from the parameter registry. These add 5 V of
  // hysteresis so R10/R11 cannot clear the instant Vrms touches the assert
  // boundary again, which the registry calls out as chatter prevention.
  voltageLowClear: envNumber('SL_V2_VOLTAGE_LOW_CLEAR', 211),
  voltageHighClear: envNumber('SL_V2_VOLTAGE_HIGH_CLEAR', 255),
  malaysiaUtcOffsetMinutes: 480,
  dayBurnerDetectionStartHour: 9,
  operationWindowStartHour: 18,
  /*
   * How many CONSECUTIVE valid heartbeats must name a rule before it is
   * accepted; one normal heartbeat clears it (clearCount, lanternClearCount).
   * 1: the first fault reading raises the fault. It was 3 for a few hours on
   * 2026-10-02, then the operators chose 1 again and widened the lamp-fault
   * threshold instead (15 W to raise, above 20 W to clear -- see
   * r08PowerMaxExclusive). Every detector follows this one setting: the
   * power-cut alarm and group blackout (blackoutClassifier.js), the nightly
   * E2 override, and the SELMOS lifecycles.
   *
   * Above 1, "consecutive" is what reduceRuleLifecycle enforces: a normal or
   * unmatched reading, or a reading naming a different fault, restarts the
   * count; an unusable one (stale, unparseable, incomplete) neither counts nor
   * restarts it.
   */
  confirmCount: Math.max(1, envNumber('SL_V2_CONFIRM_COUNT', 1)),
  clearCount: Math.max(1, envNumber('SL_V2_CLEAR_COUNT', 1)),
  lanternClearCount: Math.max(1, envNumber('SL_V2_LANTERN_CLEAR_COUNT', 1)),
  staleSeconds: Math.max(1, envNumber('SL_V2_STALE_SECONDS', 300)),
  /*
   * How far ahead of our clock a reading's own stamp may be and still be
   * judged: the shared device-clock figure (src/utils/deviceClock.js), the
   * same one the normalizer below uses to decide whether to trust a device
   * clock at all. Not configurable on purpose -- the gate and the normalizer
   * disagreeing is what held D1A8's 19:27:30 power-up on 21 Oct.
   */
  clockAheadToleranceSeconds: DEVICE_CLOCK_AHEAD_TOLERANCE_MS / 1000,
  /*
   * SELMOS is POLLED, so a reading is already minutes old when it reaches us
   * and this ceiling decides how old is too old to classify at all. It was one
   * hour, and one hour silently lost every power cut.
   *
   * A lantern that loses power stops reporting, so its E2 is the LAST thing
   * SELMOS holds for it and it surfaces on a later sweep rather than the next
   * poll. On the night of 2026-09-17 only 166 of 82,505 SELMOS readings (0.2%)
   * were older than an hour on arrival -- but that 0.2% was 4 of the night's 4
   * E2 power cuts, at 75-95 minutes old. Each was held
   * `{status: STALE, reason: heartbeat_stale, classifiable: false}`, so no rule
   * fired, no event was written, and the historical review showed 0 critical
   * faults for hours in which three lanterns had confirmably lost power.
   *
   * Three hours covers the observed late sweeps with margin while still
   * refusing a genuinely ancient reading. Note this gate is only about whether
   * the reading is classified: how FRESH a lantern is stays a separate axis
   * that the map reports on its own, so classifying an older reading does not
   * make the UI claim it is current.
   */
  selmosStaleSeconds: Math.max(1, envNumber('SL_V2_SELMOS_STALE_SECONDS', 10800)),
  r13MinAffected: Math.max(1, envNumber('SL_V2_R13_MIN_AFFECTED', 3)),
  r13MinRatio: Math.max(0, Math.min(1, envNumber('SL_V2_R13_MIN_RATIO', 0.7))),
  r13CorrelationSeconds: Math.max(1, envNumber('SL_V2_R13_CORRELATION_SECONDS', 30)),
  // 0: an area blackout clears on the first evaluation that no longer
  // qualifies, as every fault clears on one normal reading (was 120 s). R13
  // has no confirmation count of its own because it is built only from
  // CONFIRMED R12s, each already confirmCount readings in a row.
  r13RecoverySeconds: Math.max(0, envNumber('SL_V2_R13_RECOVERY_SECONDS', 0)),
  r13RequireFeederEvidence: process.env.SL_V2_R13_REQUIRE_FEEDER_EVIDENCE === 'true',
  gpsFaultEnabled: process.env.SL_V2_R06_ENABLED !== 'false',
  gpsFaultRequiresDim: process.env.SL_V2_R06_REQUIRES_DIM !== 'false',
  r14Enabled: true,
  r15Enabled: false,
  // Unchanged. sortCandidates orders by `priority` first and only uses this
  // for ties, and R10's own priority (60, see RULE_CATALOG) already places
  // under-voltage behind every fault row and ahead of the normal ones. This
  // list stays as it was so no other pair's tie-break moves.
  equalPriorityOrder: Object.freeze([
    'R05',
    'R07',
    'R11',
    'R08',
    'R09',
    'R17',
    'R18',
    'R10',
    'R14',
    'R15',
    'R04',
    'R06',
    'R01',
    'R02',
    'R03',
  ]),
});

export function streetlightConfigForSource(dataSource, suppliedConfig = {}) {
  const source = String(dataSource || '')
    .trim()
    .toUpperCase();
  const isSelmos = source === 'SELMOS' || source === 'SELMOS_DB';
  const sourceStaleSeconds = isSelmos
    ? DEFAULT_V2_CONFIG.selmosStaleSeconds
    : DEFAULT_V2_CONFIG.staleSeconds;
  return {
    ...suppliedConfig,
    staleSeconds: suppliedConfig.staleSeconds ?? sourceStaleSeconds,
  };
}

// The ONLY explicit power-cut evidence the engine accepts is the controller's
// own acknowledgement code E2 ("Power Cut", compact byte 0x31 — see
// COMPACT_ACK). Everything else that reads like a power cut is a *derived*
// verdict produced upstream, not an observation:
//
//   selmos_node_statuses.status      -> on | off | offline | faulty | power_loss | supply_fault
//   selmos_node_statuses.final_status-> on | off | cut | fault | new
//
// Those columns are SELMOS's own legacy classification vocabulary. Accepting
// 'POWER_LOSS' / 'CUT' / 'AC_LOSS' as power-cut acks let that legacy verdict
// override the whole V2 rule table: node 6426 reported Vrms 16.99 V, ZCD 1,
// ack H2 — no R12 term in the workbook matches — yet SELMOS status
// 'power_loss' forced R12 CRITICAL onto the live map. The workbook defines
// POWER_LOSS as Vrms < 120 V AND ZCD = 0 (case T01), or an explicit E2.
export const EXPLICIT_POWER_CUT_CODES = new Set(['E2']);

export function isExplicitPowerCutAck(value) {
  if (!value) return false;
  const token = String(value)
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  return EXPLICIT_POWER_CUT_CODES.has(token);
}

export const RULE_CATALOG = Object.freeze({
  // Severity follows the Node Fault Matrix (user, 19 Oct): critical = the node
  // needs urgent replacement (R18: control failed OFF, or lighting that cannot
  // be verified); warning = the lantern still works (R04/R17 day burner, R05
  // voltage sensor, R07 zero-cross). R05/R07 rank below the lamp and relay
  // faults (35), so a sensor fault no longer hides one.
  R01: {
    label: 'NORMAL_OFF',
    category: 'NORMAL',
    health: 'NORMAL',
    domain: null,
    severity: 'info',
    priority: 100,
  },
  R02: {
    label: 'NORMAL_ON',
    category: 'NORMAL',
    health: 'NORMAL',
    domain: null,
    severity: 'info',
    priority: 100,
  },
  R03: {
    label: 'NORMAL_DIM',
    category: 'NORMAL',
    health: 'NORMAL',
    domain: null,
    severity: 'info',
    priority: 100,
  },
  R04: {
    label: 'DAY_BURNER',
    category: 'LANTERN_FAULT',
    health: 'NODE_FAULT',
    domain: 'node_controller',
    severity: 'warning',
    priority: 30,
  },
  R05: {
    label: 'AC_VOLTAGE_SENSOR_FAULT',
    category: 'NODE_FAULT',
    health: 'SENSOR_FAULT',
    domain: 'sensor',
    severity: 'warning',
    priority: 35,
  },
  R06: {
    label: 'GPS_TIME_FAILED',
    category: 'NODE_FAULT',
    health: 'NODE_FAULT',
    domain: 'timing',
    severity: 'minor',
    priority: 40,
  },
  R07: {
    label: 'ZCD_SENSOR_FAULT',
    category: 'NODE_FAULT',
    health: 'SENSOR_FAULT',
    domain: 'sensor',
    severity: 'warning',
    priority: 35,
  },
  R08: {
    label: 'LANTERN_FAULT_ON',
    category: 'LANTERN_FAULT',
    health: 'FAULTY',
    domain: 'lantern_or_controller',
    severity: 'major',
    priority: 20,
  },
  R09: {
    label: 'LANTERN_FAULT_DIM',
    category: 'LANTERN_FAULT',
    health: 'FAULTY',
    domain: 'lantern_or_driver',
    severity: 'major',
    priority: 20,
  },
  // Under-voltage is a WARNING, not a fault: a lantern on a sagging supply is
  // still lit and still doing its job, so it keeps its ON/OFF state, stays out
  // of the red on the map and out of the Active Issues count, and is reported
  // as a warning instead. Detection is untouched -- same thresholds, same
  // hysteresis, same latch and clear behaviour.
  //
  // `health` must stay something other than 'NORMAL': the lifecycle reducer
  // reads NORMAL as "nothing to latch" (and as a clearing signal), so putting
  // NORMAL here stopped the engine detecting under-voltage at all rather than
  // reclassifying it. UNDER_VOLTAGE is its own token, which every fault
  // rollup simply does not match, and `isWarning` is what surfaces it.
  //
  // Over-voltage (R11) is deliberately NOT included: it damages hardware.
  R10: {
    label: 'LOW_VOLTAGE',
    category: 'POWER_WARNING',
    health: 'UNDER_VOLTAGE',
    domain: 'supply',
    severity: 'warning',
    priority: 60,
    isWarning: true,
  },
  R11: {
    label: 'HIGH_VOLTAGE',
    category: 'POWER_FAULT',
    health: 'SUPPLY_FAULT',
    domain: 'supply',
    severity: 'critical',
    priority: 10,
  },
  R12: {
    label: 'POWER_LOSS',
    category: 'POWER_FAULT',
    health: 'SUPPLY_FAULT',
    domain: 'supply',
    severity: 'critical',
    priority: 5,
  },
  R13: {
    label: 'BLACKOUT',
    category: 'AREA_FAULT',
    health: 'CRITICAL',
    domain: 'supply',
    severity: 'critical',
    priority: 1,
  },
  R14: {
    label: 'POLE_LEANING_IMPACT',
    category: 'ASSET_FAULT',
    health: 'ASSET_FAULT',
    domain: 'asset',
    severity: 'major',
    priority: 20,
  },
  R15: {
    label: 'AC_UNSTABLE_FLICKER',
    category: 'POWER_FAULT',
    health: 'SUPPLY_FAULT',
    domain: 'power_quality',
    severity: 'major',
    priority: 20,
  },
  R17: {
    label: 'RELAY_STUCK_CLOSED',
    category: 'LANTERN_FAULT',
    health: 'FAULTY',
    domain: 'lantern_or_controller',
    severity: 'warning',
    priority: 20,
  },
  // R08's symptom with the controller's own output bits saying it never
  // switched the lamp on -- see the R08 branch in classifyStreetlightV2.
  R18: {
    label: 'NODE_NOT_SWITCHING_ON',
    category: 'NODE_FAULT',
    health: 'NODE_FAULT',
    domain: 'node_controller',
    severity: 'critical',
    priority: 20,
  },
});

function parseHexByte(value) {
  const token = String(value ?? '')
    .trim()
    .replace(/^0x/i, '');
  if (!/^[0-9a-f]{1,2}$/i.test(token)) return null;
  return Number.parseInt(token, 16);
}

function compactStatus(byte) {
  if (byte === null) return {};
  return {
    gps_timefix: (byte >> 6) & 0b11,
    ac_status: (byte >> 5) & 1,
    zcd: (byte >> 4) & 1,
    vsensor: (byte >> 3) & 1,
    off_ctrl: (byte >> 2) & 1,
    on_ctrl: (byte >> 1) & 1,
    dim_ctrl: byte & 1,
  };
}

function compactProfile(byte) {
  if (byte === null) return {};
  return {
    auto_profile: (byte >> 4) & 0b1111,
    ctrl_mode: (byte >> 2) & 0b11,
    lamp_ctrl: byte & 0b11,
  };
}

const COMPACT_ACK = Object.freeze({
  20: ['H1', 'Server polling'],
  21: ['H2', 'Node push heartbeat'],
  30: ['E1', 'Power Up'],
  31: ['E2', 'Power Cut'],
  32: ['E3', 'Fault'],
  33: ['E4', 'Manual override'],
  40: ['H3', 'Profile Override'],
  41: ['H4', 'Timetable Override'],
});

function decodeCompactAck(value) {
  const source = String(value || '')
    .trim()
    .replace(/^0x/i, '')
    .toUpperCase();
  const valid = /^[0-9A-F]{1,2}$/.test(source);
  const token = valid ? source.padStart(2, '0') : null;
  const mapped = COMPACT_ACK[token];
  return {
    ack_code_raw: token || null,
    ack_code_label: mapped?.[0] || 'UNKNOWN',
    ack_code_meaning: mapped?.[1] || 'Unknown or legacy acknowledgement code',
    ack_code_valid: valid,
  };
}

function canonicalBase({ source, raw, sourceTimestamp, receivedAt, parseOk, parseErrors = [] }) {
  return {
    schema_version: NORMALIZER_VERSION,
    data_source: source,
    raw_input: raw,
    source_timestamp: sourceTimestamp,
    received_at: iso(receivedAt) || new Date().toISOString(),
    parse_ok: Boolean(parseOk),
    parse_errors: parseErrors,
  };
}

export function normalizeCompactHeartbeat(payload, options = {}) {
  const raw = String(payload ?? '');
  const fields = raw
    .trim()
    .split('|')
    .map((value) => value.trim());
  if (fields.length !== 14) {
    return canonicalBase({
      source: 'COMPACT_HEARTBEAT',
      raw,
      sourceTimestamp: null,
      receivedAt: options.receivedAt,
      parseOk: false,
      parseErrors: [`invalid_field_count:${fields.length}:expected_14`],
    });
  }

  const numberFields = fields.slice(7, 14).map(finite);
  const errors = [];
  numberFields.forEach((value, index) => {
    if (value === null) errors.push(`invalid_numeric_field:${index + 7}`);
  });
  const nodeByte = parseHexByte(fields[5]);
  const profileByte = parseHexByte(fields[6]);
  if (nodeByte === null) errors.push('invalid_node_status');
  if (profileByte === null) errors.push('invalid_control_profile');
  const ack = decodeCompactAck(fields[0]);
  if (!ack.ack_code_valid) errors.push('invalid_ack_code');
  const status = compactStatus(nodeByte);
  const profile = compactProfile(profileByte);
  const sourceTimestamp = iso(options.parseTimestamp?.(fields[3]) ?? fields[3]);
  if (!sourceTimestamp) errors.push('invalid_source_timestamp');

  return {
    ...canonicalBase({
      source: 'COMPACT_HEARTBEAT',
      raw,
      sourceTimestamp,
      receivedAt: options.receivedAt,
      parseOk: errors.length === 0,
      parseErrors: errors,
    }),
    node_id: fields[1] || null,
    ...ack,
    message_id: fields[2] || null,
    gps_status_raw: fields[4] || null,
    node_status_raw: fields[5] || null,
    control_profile_raw: fields[6] || null,
    queue_message: numberFields[0],
    dc_v: numberFields[1] === null ? null : numberFields[1] / 1000,
    vrms: numberFields[2] === null ? null : numberFields[2] / 100,
    irms: numberFields[3] === null ? null : numberFields[3] / 1000,
    power_w: numberFields[4] === null ? null : numberFields[4] / 100,
    pf: numberFields[5] === null ? null : numberFields[5] / 1000,
    brightness_raw: numberFields[6],
    brightness_percent: numberFields[6] === null ? null : (numberFields[6] * 100) / 255,
    ...status,
    ...profile,
    source_context: { compact_field_count: fields.length },
  };
}

function parseTimestampWithOffset(value, offset) {
  if (!value) return null;
  const normalized = String(value).trim().replace(' ', 'T');
  const explicit = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized);
  if (!explicit && !/^[+-]\d{2}:?\d{2}$/.test(String(offset || ''))) return null;
  return iso(explicit ? normalized : `${normalized}${offset}`);
}

export function normalizeSelmosObservation(row = {}, options = {}) {
  const raw = row.raw_payload && typeof row.raw_payload === 'object' ? row.raw_payload : row;
  const timestampRaw =
    raw.time_stamp ?? row.raw_reported_at ?? row.refresh_time ?? row.generate_time;
  const sourceTimestamp = parseTimestampWithOffset(timestampRaw, options.sourceTimezoneOffset);
  const errors = [];
  if (!sourceTimestamp) errors.push('invalid_or_unconfigured_source_timestamp');
  // Only a real ack_code column carries a controller acknowledgement. The
  // status / final_status columns are SELMOS's derived verdict and are kept as
  // source_context evidence, never promoted into the ack field.
  const ackSource = raw.ack_code ?? row.ack_code ?? null;
  const ackLabel = ackSource == null ? null : String(ackSource).trim().toUpperCase() || null;
  const required = {
    vrms: finite(raw.vrms ?? row.vrms ?? row.voltage),
    irms: finite(raw.irms ?? row.irms ?? row.current),
    power_w: finite(raw.pwr ?? row.pwr ?? row.active_power),
    zcd: bit(raw.zcd ?? row.zcd),
  };
  Object.entries(required).forEach(([key, value]) => {
    if (key === 'zcd') return;
    if (value === null) errors.push(`missing_or_invalid:${key}`);
  });
  return {
    ...canonicalBase({
      source: 'SELMOS_DB',
      raw: { ...raw },
      sourceTimestamp,
      receivedAt: options.receivedAt ?? row.raw_synced_at ?? row.last_synced_at,
      parseOk: errors.length === 0,
      parseErrors: errors,
    }),
    node_id: String(raw.node_id ?? row.node_id ?? '').trim() || null,
    ack_code_raw: null,
    ack_code_label: ackLabel,
    ack_code_meaning: null,
    message_id: raw.msg_id == null ? null : String(raw.msg_id),
    vrms: required.vrms,
    irms: required.irms,
    power_w: required.power_w,
    pf: finite(raw.pf ?? row.pf),
    zcd: required.zcd,
    gps_timefix: finite(raw.gps_timefix ?? row.gps_timefix),
    off_ctrl: finite(raw.off_ctrl ?? row.off_ctrl),
    on_ctrl: finite(raw.on_ctrl ?? row.on_ctrl),
    dim_ctrl: finite(raw.dim_ctrl ?? row.dim_ctrl),
    vsensor: finite(raw.vsensor ?? row.vsensor),
    ac_status: finite(raw.ac_status ?? row.ac_status),
    dc_status_raw: raw.dc_status ?? row.dc_status ?? null,
    // Validated tri-state reading of the device's own command register (0
    // OFF / 1 ON / 2 DIM), for callers that want the lantern's actual
    // reported command instead of an externally expected/scheduled one.
    lamp_ctrl: lampCtrlState(raw.lamp_ctrl ?? row.lamp_ctrl),
    lamp_ctrl_raw: raw.lamp_ctrl ?? row.lamp_ctrl ?? null,
    dim_ctrl_raw: raw.dim_ctrl ?? row.dim_ctrl ?? row.dim ?? null,
    brightness_percent:
      options.dimCtrlIsPercent === true ? finite(raw.dim_ctrl ?? row.dim_ctrl ?? row.dim) : null,
    source_context: {
      selmos_status: row.status ?? null,
      selmos_final_status: row.final_status ?? null,
      command_semantics_confirmed: options.commandSemanticsConfirmed === true,
    },
  };
}

/**
 * Normalize the engineering-unit JSON heartbeat published to Kafka.
 *
 * Unlike the compact adapter, this adapter never applies wire scaling. It is
 * intentionally source-specific so a transport change cannot silently alter
 * voltage/current/power semantics before the shared evaluator runs.
 */
export function normalizeKafkaHeartbeat(row = {}, options = {}) {
  const raw = row && typeof row === 'object' ? row : {};
  const timestampRaw = raw.ts_ms ?? raw.ts ?? raw.timestamp ?? raw.time_stamp ?? raw.created_at;
  const numericTimestamp = finite(timestampRaw);
  const sourceTimestamp =
    numericTimestamp !== null
      ? iso(numericTimestamp < 1e12 ? numericTimestamp * 1000 : numericTimestamp)
      : iso(timestampRaw);
  const errors = [];
  if (!sourceTimestamp) errors.push('invalid_or_missing_source_timestamp');
  const ackLabel =
    String(raw.ack_code ?? raw.status ?? '')
      .trim()
      .toUpperCase() || null;
  const isPowerCut = isExplicitPowerCutAck(ackLabel);
  const required = {
    vrms: finite(raw.vrms ?? raw.voltage),
    irms: finite(raw.irms ?? raw.current),
    power_w: finite(raw.pwr ?? raw.power_w ?? raw.powerW ?? raw.active_power),
    zcd: bit(raw.zcd),
  };
  Object.entries(required).forEach(([key, value]) => {
    if (key === 'zcd' && isPowerCut && value === null) return;
    if (value === null) errors.push(`missing_or_invalid:${key}`);
  });
  return {
    ...canonicalBase({
      source: 'KAFKA_HEARTBEAT',
      raw: { ...raw },
      sourceTimestamp,
      receivedAt: options.receivedAt,
      parseOk: errors.length === 0,
      parseErrors: errors,
    }),
    node_id: String(raw.node_id ?? raw.eui64 ?? raw.EUI64 ?? '').trim() || null,
    ack_code_raw: ackLabel,
    ack_code_label: ackLabel,
    ack_code_meaning: null,
    message_id: raw.msg_id == null ? null : String(raw.msg_id),
    vrms: required.vrms,
    irms: required.irms,
    power_w: required.power_w,
    pf: finite(raw.pf),
    zcd: required.zcd,
    gps_timefix: finite(raw.gps_timefix),
    off_ctrl: finite(raw.off_ctrl),
    on_ctrl: finite(raw.on_ctrl),
    dim_ctrl: finite(raw.dim_ctrl ?? raw.dim),
    lamp_ctrl: lampCtrlState(raw.lamp_ctrl),
    vsensor: finite(raw.vsensor),
    ac_status: finite(raw.ac_status),
    dc_status_raw: raw.dc_status ?? null,
    lamp_ctrl_raw: raw.lamp_ctrl ?? null,
    dim_ctrl_raw: raw.dim_ctrl ?? raw.dim ?? null,
    brightness_percent: finite(raw.brightness_percent ?? raw.brightness),
    source_context: { kafka_topic: options.topic || 'heartbeat' },
  };
}

// Reverse of COMPACT_ACK: the canonical stream already publishes the decoded
// label ("H1", "E2", ...) rather than the compact byte, so meaning is looked
// up by label instead of by wire code.
const CANONICAL_ACK_MEANING = Object.freeze(
  Object.fromEntries(Object.values(COMPACT_ACK).map(([label, meaning]) => [label, meaning])),
);

/**
 * Rebuild a full instant from the canonical "DD-HH:MM:SS" device clock.
 *
 * The device reports day-of-month and time only -- no month, year or zone --
 * and the fleet is not consistent about which zone it means. Measured against
 * Kafka CreateTime on the live stream: node-zigbee reports UTC, while node-ftd
 * and node-otbr report Malaysia local time, exactly 8h ahead. Assuming either
 * one convention for everybody leaves the other transport permanently STALE
 * (qualityFor rejects any future-dated reading outright), so the convention is
 * detected per message instead of configured per class.
 *
 * Both unknowns are resolved the same way: build every plausible candidate --
 * each supported zone offset, in the previous, current and next month -- and
 * keep whichever lands closest to the transport timestamp. Relay lag is tens
 * of seconds while the conventions are 8h apart, so the right one wins by a
 * wide margin, and month/year rollover falls out of the same comparison.
 */
function reconstructDeviceTimestamp(deviceTimestamp, anchorMs, config = DEFAULT_V2_CONFIG) {
  const match = /^(\d{1,2})-(\d{1,2}):(\d{2}):(\d{2})$/.exec(String(deviceTimestamp ?? '').trim());
  if (!match) return null;
  const [, dayRaw, hourRaw, minuteRaw, secondRaw] = match;
  const day = Number(dayRaw);
  const hour = Number(hourRaw);
  const minute = Number(minuteRaw);
  const second = Number(secondRaw);
  // Day 0 is not a date. Power-cut (E2) heartbeats ship "00-00:00:00" because
  // the controller lost its clock with the mains; that is a real reading with
  // an unusable timestamp, not a malformed one.
  if (day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  if (!Number.isFinite(anchorMs)) return null;

  const anchor = new Date(anchorMs);
  const offsets = [0, config.malaysiaUtcOffsetMinutes ?? 480];
  let best = null;
  for (const offsetMinutes of offsets) {
    for (const monthOffset of [-1, 0, 1]) {
      const wallClockMs = Date.UTC(
        anchor.getUTCFullYear(),
        anchor.getUTCMonth() + monthOffset,
        day,
        hour,
        minute,
        second,
      );
      // Date.UTC rolls a day past the month's end into the next month (Feb 31
      // -> Mar 3). Such a candidate is not the day the device reported, so it
      // must be discarded rather than silently retimed onto another date.
      if (new Date(wallClockMs).getUTCDate() !== day) continue;
      // A wall clock reading offsetMinutes ahead of UTC names an instant that
      // many minutes earlier.
      const candidateMs = wallClockMs - offsetMinutes * 60_000;
      const distance = Math.abs(candidateMs - anchorMs);
      if (best === null || distance < best.distance) {
        best = { ms: candidateMs, distance, offsetMinutes, ahead: candidateMs - anchorMs };
      }
    }
  }
  return best;
}

/**
 * Normalize a canonical `node.heartbeat` v1 event from the
 * light-vision-iot-ingestion stream (topic s5.telemetry.heartbeat.v1).
 *
 * Like normalizeKafkaHeartbeat this adapter applies no wire scaling -- the
 * ingestion normalizer already publishes engineering units. Its job is to map
 * the nested canonical envelope (telemetry{} / status{} / source{}) onto the
 * flat observation vocabulary the shared evaluator reads, and to resolve the
 * device clock into a real instant.
 */
export function normalizeCanonicalHeartbeatV1(event = {}, options = {}) {
  const raw = event && typeof event === 'object' ? event : {};
  const telemetry = raw.telemetry && typeof raw.telemetry === 'object' ? raw.telemetry : {};
  const status = raw.status && typeof raw.status === 'object' ? raw.status : {};
  const source = raw.source && typeof raw.source === 'object' ? raw.source : {};

  const receivedAt = options.receivedAt ?? new Date();
  const transportMs = finite(options.kafkaTimestampMs) ?? new Date(receivedAt).getTime();
  // When our MQTT ingestion received the message (source.received_at): the
  // earliest of our clocks. The Kafka CreateTime is when the normalizer passed
  // it on, which behind a normalizer outage is hours later: on 5 Nov it
  // replayed 22 h of readings (from 4 Nov 11:05) all stamped 08:57, and every
  // one was taken for a reading of that morning. Ignored when absent or later
  // than the CreateTime, which a real one never is.
  const ingestedMs = new Date(source.received_at || NaN).getTime();
  const referenceMs =
    Number.isFinite(ingestedMs) && ingestedMs <= transportMs ? ingestedMs : transportMs;
  // Received = when the reading reached us, not when our consumer got round to
  // it. Behind a backlog those were hours apart (19 Oct: 6AE8's 07:14:28
  // reading stored as received 10:36:41), and every reader of this field --
  // Last Seen, ONLINE, Fresh telemetry, history -- took the lantern for one
  // heard minutes ago. All three clocks are ours, so this trusts no device.
  const arrivedAt = Math.min(referenceMs, new Date(receivedAt).getTime());
  const deviceTimestampRaw = raw.device_timestamp ?? null;
  const reconstructed = reconstructDeviceTimestamp(deviceTimestampRaw, referenceMs);

  // A device clock that stays far from the transport timestamp after both zone
  // conventions have been tried is simply wrong, not a rollover we mis-guessed.
  // Fall back to transport time rather than feeding the evaluator a reading
  // that would be held as stale -- or as future-dated, which qualityFor rejects
  // outright, so a fast clock would silently mute the node entirely.
  const deviceClockUsable =
    reconstructed !== null &&
    reconstructed.distance <= 36 * 60 * 60 * 1000 &&
    reconstructed.ahead <= DEVICE_CLOCK_AHEAD_TOLERANCE_MS;
  const sourceTimestamp = iso(deviceClockUsable ? reconstructed.ms : referenceMs);
  const timestampSource = deviceClockUsable ? 'device' : 'transport';

  // The ingestion normalizer publishes its own readiness verdict. Trust it: if
  // upstream says a field set is not ready, classifying on it anyway means the
  // engine is guessing from a payload its own producer disowned.
  // Compared with `=== false` rather than falsiness because the older
  // pre-ingestion_state messages omit the block entirely (154 of 51,835 on the
  // live topic), and absent must not read as not-ready.
  const ingestionState =
    raw.ingestion_state && typeof raw.ingestion_state === 'object' ? raw.ingestion_state : {};

  const ackLabel =
    String(raw.ack_code ?? '')
      .trim()
      .toUpperCase() || null;
  const isPowerCut = isExplicitPowerCutAck(ackLabel);

  const errors = [];
  if (ingestionState.telemetry_ready === false) errors.push('ingestion_telemetry_not_ready');
  if (ingestionState.timestamp_ready === false) errors.push('ingestion_timestamp_not_ready');
  const required = {
    vrms: finite(telemetry.voltage_v),
    irms: finite(telemetry.current_a),
    power_w: finite(telemetry.power_w),
    zcd: bit(status.zcd),
  };
  Object.entries(required).forEach(([key, value]) => {
    // Same carve-out as the Kafka adapter: a controller that has explicitly
    // acknowledged a power cut is not expected to still report zero-crossing.
    if (key === 'zcd' && isPowerCut && value === null) return;
    if (value === null) errors.push(`missing_or_invalid:${key}`);
  });
  if (!sourceTimestamp) errors.push('invalid_or_missing_source_timestamp');

  // node_id is null on the openthread classes and eui64 is null on zigbee, so
  // neither field alone is the identity. device_identity carries whichever one
  // the class actually uses.
  const identity =
    String(raw.node_id ?? raw.eui64 ?? raw.device_identity?.value ?? '')
      .trim()
      .replace(/^0x/i, '')
      .toUpperCase() || null;

  return {
    ...canonicalBase({
      source: 'CANONICAL_HEARTBEAT_V1',
      raw: { ...raw },
      sourceTimestamp,
      receivedAt: Number.isFinite(arrivedAt) ? new Date(arrivedAt) : receivedAt,
      parseOk: errors.length === 0,
      parseErrors: errors,
    }),
    node_id: identity,
    eui64:
      String(raw.eui64 ?? '')
        .trim()
        .replace(/^0x/i, '')
        .toUpperCase() || null,
    gateway_id: raw.gateway_id ?? null,
    node_class: raw.node_class ?? null,
    transport: raw.transport ?? null,
    ack_code_raw: ackLabel,
    ack_code_label: ackLabel,
    ack_code_meaning: ackLabel ? (CANONICAL_ACK_MEANING[ackLabel] ?? null) : null,
    message_id: raw.msg_id == null ? null : String(raw.msg_id),
    vrms: required.vrms,
    irms: required.irms,
    power_w: required.power_w,
    pf: finite(telemetry.power_factor),
    dc_v: finite(telemetry.dc_voltage_v),
    brightness_percent: finite(telemetry.brightness_pct),
    zcd: required.zcd,
    gps_timefix: finite(status.gps_timefix),
    off_ctrl: finite(status.off_ctrl),
    on_ctrl: finite(status.on_ctrl),
    dim_ctrl: finite(status.dim_ctrl),
    lamp_ctrl: lampCtrlState(status.lamp_ctrl),
    lamp_ctrl_raw: status.lamp_ctrl ?? null,
    dim_ctrl_raw: status.dim_ctrl ?? null,
    vsensor: finite(status.vsensor),
    ac_status: finite(status.ac_status),
    ac_present: finite(status.ac_present),
    dc_status_raw: telemetry.dc_voltage_v ?? null,
    ctrl_mode: finite(status.ctrl_mode),
    auto_profile: finite(status.auto_profile),
    queue_msg: finite(status.queue_msg),
    siv: status.siv == null ? null : String(status.siv),
    hdop: status.hdop == null ? null : String(status.hdop),
    device_timestamp_raw: deviceTimestampRaw,
    transport_timestamp: iso(transportMs),
    ingested_at: Number.isFinite(ingestedMs) ? iso(ingestedMs) : null,
    source_context: {
      canonical_topic: options.topic || null,
      canonical_event_id: raw.event_id ?? null,
      topic_family: source.topic_family ?? null,
      protocol_variant: source.protocol_variant ?? null,
      legacy_topic: source.legacy_topic ?? null,
      timestamp_source: timestampSource,
      timestamp_offset_minutes: deviceClockUsable ? reconstructed.offsetMinutes : null,
      data_quality: raw.data_quality ?? null,
      ingestion_state: raw.ingestion_state ?? null,
      firmware: raw.firmware ?? null,
    },
  };
}

export function resolveEffectiveCommand(evidence = {}) {
  const approved = String(evidence.approved_command ?? '')
    .trim()
    .toUpperCase();
  const scheduled = String(evidence.schedule_command ?? '')
    .trim()
    .toUpperCase();
  const allowed = new Set(['OFF', 'ON', 'DIM']);
  if (approved && allowed.has(approved)) {
    return {
      effective_command: approved,
      source: 'approved_command',
      deterministic: true,
      evidence,
    };
  }
  if (scheduled && allowed.has(scheduled) && evidence.schedule_time_valid === true) {
    return {
      effective_command: scheduled,
      source: 'schedule_profile',
      deterministic: true,
      evidence,
    };
  }
  if (evidence.compact_lamp_ctrl_confirmed === true) {
    const value = finite(evidence.lamp_ctrl);
    const command = value === 0 ? 'OFF' : value === 1 ? 'ON' : value === 2 ? 'DIM' : null;
    if (command)
      return {
        effective_command: command,
        source: 'compact_lamp_ctrl',
        deterministic: true,
        evidence,
      };
  }
  return { effective_command: 'UNKNOWN', source: 'unresolved', deterministic: false, evidence };
}

// Only the controller acknowledgement is authoritative. The SELMOS status /
// final_status labels stay available on source_context for diagnostics, but
// they are upstream conclusions and must never short-circuit the rule table.
function isExplicitPowerCutObservation(observation = {}) {
  return (
    isExplicitPowerCutAck(observation.ack_code_label) ||
    isExplicitPowerCutAck(observation.ack_code_raw)
  );
}

/*
 * The moment a reading is judged at: when it reached our Kafka broker
 * (`transport_timestamp`, the message's CreateTime), never later than `now`.
 * Only canonical readings carry one; every other source is judged at `now`,
 * as before.
 *
 * The time our own consumer then takes to get to the message says nothing
 * about the lantern. From 18 Oct the consumer ran hours behind at night
 * (median lag 3.5 h by 04:00), so judged at processing time almost every
 * reading was held `heartbeat_stale` and never classified: 6A33's 19:02:30 E2
 * reached Kafka at 19:02:35 and us at 19:14:42, raised no R12, and the lantern
 * never showed as a supply loss. Judged at processing time, a backlog would
 * also be read against the wrong timetable (a 06:50 lit reading handled at
 * 09:00 is not a day burner) and stamped in the wrong hour.
 */
export function evaluationClock(observation = {}, now = new Date()) {
  const nowMs = new Date(now).getTime();
  // The earliest of our receive times: the MQTT ingestion's (ingested_at)
  // when the normalizer forwarded the reading late (5 Nov replay), else the
  // Kafka CreateTime.
  const deliveredMs = Math.min(
    ...[observation?.ingested_at, observation?.transport_timestamp]
      .map((value) => new Date(value || NaN).getTime())
      .filter(Number.isFinite),
  );
  if (Number.isFinite(deliveredMs) && Number.isFinite(nowMs) && deliveredMs <= nowMs) {
    return new Date(deliveredMs);
  }
  return new Date(now);
}

/*
 * E1 (power up) and E2 (power cut) are sent while the supply comes or goes:
 * their registers are a moment's, and latched (an E2 reads 0 V with ZCD still
 * 1). They say nothing about the node's sensors, so no sensor or relay verdict
 * is drawn from them. On 19 Oct 155 of 162 active R05 voltage-sensor faults
 * were E2 messages.
 */
export function isSupplyTransientAck(observation = {}) {
  const ack = String(observation.ack_code_label ?? observation.ack_code_raw ?? '')
    .trim()
    .toUpperCase();
  return ack === 'E1' || ack === 'E2';
}

// The node's own AC detection says there is no mains. Measured 19 Oct: never
// 0 at a healthy voltage (2,038 readings, 60 lanterns, 30 h).
export function nodeSeesNoMains(observation = {}) {
  return finite(observation.ac_status) === 0 || finite(observation.ac_present) === 0;
}

/*
 * Whether this lantern's current sensor is known to work: it read a lit lamp
 * within the window, or there is not yet a full window of history to say it
 * has not ('ALIVE'). 'UNVERIFIED' only after a full window with none: a sensor
 * that always reads 0 and a relay that never closes look the same reading by
 * reading, and only that history tells them apart (matrix 2 against 7/8).
 */
export function currentSensorVerdict(history = null, atMs = Date.now(), suppliedConfig = {}) {
  const config = { ...DEFAULT_V2_CONFIG, ...suppliedConfig };
  if (!history) return 'ALIVE';
  const window = config.currentSensorAliveWindowMs;
  const watchMs = new Date(history.watch_since || NaN).getTime();
  if (!Number.isFinite(watchMs) || !Number.isFinite(atMs) || atMs - watchMs < window)
    return 'ALIVE';
  const aliveMs = new Date(history.alive_at || NaN).getTime();
  return Number.isFinite(aliveMs) && atMs - aliveMs <= window ? 'ALIVE' : 'UNVERIFIED';
}

// Power from the current alone, for a node whose voltage sensor is faulty.
function derivedPowerFor(irms, config) {
  if (irms === null) return null;
  return Math.round(irms * config.nominalSupplyVolts * config.derivedPowerFactor * 10) / 10;
}

function qualityFor(observation, config, now) {
  const parseErrors = Array.isArray(observation?.parse_errors) ? observation.parse_errors : [];
  const missingZcdOnly =
    parseErrors.length > 0 && parseErrors.every((error) => error === 'missing_or_invalid:zcd');
  if (!observation?.parse_ok && !missingZcdOnly) {
    return { status: 'INVALID', reason: 'parse_error', classifiable: false };
  }
  const required = ['vrms', 'irms', 'power_w'];
  if (required.some((key) => finite(observation[key]) === null)) {
    return { status: 'INVALID', reason: 'data_incomplete', classifiable: false };
  }
  const observedMs = new Date(observation.source_timestamp || 0).getTime();
  const nowMs = new Date(now).getTime();
  // Stale = already old when it reached us, not old by the time we got to it.
  // A future stamp is still measured against the real clock, allowing for a
  // node clock that runs a little ahead of ours.
  const deliveredMs = evaluationClock(observation, now).getTime();
  const aheadMs = config.clockAheadToleranceSeconds * 1000;
  if (
    !Number.isFinite(observedMs) ||
    observedMs > nowMs + aheadMs ||
    deliveredMs - observedMs > config.staleSeconds * 1000
  ) {
    return { status: 'STALE', reason: 'heartbeat_stale', classifiable: false };
  }
  return { status: 'VALID', reason: 'valid', classifiable: true };
}

function candidate(ruleId, evidence = {}) {
  const rule = RULE_CATALOG[ruleId];
  return {
    rule_id: ruleId,
    rule_label: rule.label,
    rule_category: rule.category,
    health_status: rule.health,
    fault_code: rule.health === 'NORMAL' ? null : rule.label,
    fault_domain: rule.domain,
    severity: rule.severity,
    priority: rule.priority,
    lantern_faulty_eligible: ruleId === 'R08' || ruleId === 'R09' || ruleId === 'R17',
    evidence,
  };
}

function insideEnvelope(observation, envelope) {
  if (!envelope || envelope.approved !== true) return null;
  const power = finite(observation.power_w);
  const current = finite(observation.irms);
  if (power === null || current === null) return null;
  const powerOk =
    (envelope.power_min_w == null || power >= envelope.power_min_w) &&
    (envelope.power_max_w == null || power <= envelope.power_max_w);
  const currentOk =
    (envelope.current_min_a == null || current >= envelope.current_min_a) &&
    (envelope.current_max_a == null || current <= envelope.current_max_a);
  return powerOk && currentOk;
}

function isTrueEvidence(value) {
  return (
    value === true ||
    value === 1 ||
    ['true', '1', 'yes', 'active', 'detected'].includes(
      String(value ?? '')
        .trim()
        .toLowerCase(),
    )
  );
}

function hasCriticalAssetEvidence(evidence = {}) {
  return (
    evidence?.approved === true &&
    (isTrueEvidence(evidence.impact) ||
      isTrueEvidence(evidence.free_fall) ||
      isTrueEvidence(evidence.pole_leaning))
  );
}

function hasCriticalAssetCombination(evidence = {}) {
  return (
    evidence?.approved === true &&
    isTrueEvidence(evidence.impact) &&
    isTrueEvidence(evidence.free_fall) &&
    isTrueEvidence(evidence.pole_leaning)
  );
}

function hasFeederFaultEvidence(evidence = {}) {
  return (
    evidence?.approved === true &&
    (isTrueEvidence(evidence.feeder_fault) ||
      isTrueEvidence(evidence.pillar_power_loss) ||
      isTrueEvidence(evidence.area_grid_loss) ||
      isTrueEvidence(evidence.confirmed_power_loss))
  );
}

function sortCandidates(candidates, config) {
  const order = new Map(config.equalPriorityOrder.map((id, index) => [id, index]));
  return [...candidates].sort(
    (left, right) =>
      left.priority - right.priority ||
      (order.get(left.rule_id) ?? 999) - (order.get(right.rule_id) ?? 999) ||
      left.rule_id.localeCompare(right.rule_id),
  );
}

function localHourForRuleWindow(value, config) {
  const timestamp = new Date(value).getTime();
  if (!Number.isFinite(timestamp)) return null;
  const shifted = new Date(timestamp + config.malaysiaUtcOffsetMinutes * 60 * 1000);
  return shifted.getUTCHours() + shifted.getUTCMinutes() / 60 + shifted.getUTCSeconds() / 3600;
}

function isDayBurnerDetectionWindow(value, config) {
  const hour = localHourForRuleWindow(value, config);
  return (
    hour !== null &&
    hour > config.dayBurnerDetectionStartHour &&
    hour < config.operationWindowStartHour
  );
}

function isOperationWindow(value, config) {
  const hour = localHourForRuleWindow(value, config);
  return (
    hour !== null &&
    (hour >= config.operationWindowStartHour || hour <= config.dayBurnerDetectionStartHour)
  );
}

export function classifyStreetlightV2(observation = {}, context = {}, suppliedConfig = {}) {
  const config = { ...DEFAULT_V2_CONFIG, ...suppliedConfig };
  const now = context.now ?? new Date();
  const asOf = evaluationClock(observation, now);
  const quality = qualityFor(observation, config, now);
  const commandResult = context.command_result ?? resolveEffectiveCommand(context.command_evidence);
  const effectiveCommand = commandResult.effective_command;
  const base = {
    engine_version: RULE_ENGINE_VERSION,
    config_version: config.version,
    normalizer_version: observation.schema_version ?? null,
    evaluated_at: iso(now),
    // When the reading reached us (see evaluationClock): the time windows are
    // judged at it, and a fault it raises is stamped with it.
    as_of: iso(asOf),
    source_timestamp: observation.source_timestamp ?? null,
    // Distinct from source_timestamp (the device-reported clock, which two
    // separate heartbeats can legitimately share). Lets the lifecycle
    // reducer tell a genuine later arrival apart from an actual duplicate
    // when both carry the same source_timestamp.
    received_at: observation.received_at ?? null,
    node_id: observation.node_id ?? null,
    data_source: observation.data_source ?? null,
    telemetry_22_verified: observation.telemetry_22_verified ?? null,
    parse_errors: Array.isArray(observation.parse_errors) ? observation.parse_errors : [],
    source_context: observation.source_context ?? null,
    quality,
    effective_command: effectiveCommand,
    command_evidence: commandResult,
    // Reported, not used by any rule: the map's OFF breakdown needs it to
    // tell a lamp held off by hand (ctrl_mode 1) from one switched off by its
    // schedule, and the rule state is where a new reading reaches the map.
    ctrl_mode: finite(observation.ctrl_mode),
    // Reported, not used by any rule: the map copies a newer reading onto its
    // cached point from here, and without it the point kept the power factor
    // of an older reading (applyNewerReadingTelemetry).
    pf: finite(observation.pf),
    // Reported, not used by any rule: the 19:00 carry-over recognises an S3
    // node's evening E1/H1/H2 by it (powerUpCarryOverService.js).
    ack_code: observation.ack_code_label ?? null,
    thresholds: {
      voltage_loss_max_exclusive: config.voltageLossMaxExclusive,
      voltage_low_max_exclusive: config.voltageLowMaxExclusive,
      voltage_high_max_inclusive: config.voltageHighMaxInclusive,
      power_off_max_inclusive: config.powerOffMaxInclusive,
      r08_power_max_exclusive: config.r08PowerMaxExclusive,
      lantern_clear_power_min_exclusive: config.lanternClearPowerMinExclusive,
      current_off_max_inclusive: config.currentOffMaxInclusive,
      current_on_min_inclusive: config.currentOnMinInclusive,
    },
  };
  if (!quality.classifiable) {
    return {
      ...base,
      status: 'HELD',
      primary_rule_id: null,
      candidate_rule_id: null,
      health_status: 'UNKNOWN',
      fault_code: quality.reason.toUpperCase(),
      fault_domain: 'meter',
      severity: 'warning',
      lantern_faulty: false,
      candidates: [],
      secondary_faults: [],
    };
  }

  const vrms = finite(observation.vrms);
  const irms = finite(observation.irms);
  const power = finite(observation.power_w);
  const zcd = bit(observation.zcd);
  const candidates = [];
  const secondary = [];
  const electricalEvidence = {
    vrms,
    irms,
    power_w: power,
    zcd,
    effective_command: effectiveCommand,
  };

  const isPowerCut = isExplicitPowerCutObservation(observation);
  // Node Fault Matrix: no sensor verdict from a supply transient, nor against
  // the node's own "no mains".
  const sensorsJudgeable = !isSupplyTransientAck(observation) && !nodeSeesNoMains(observation);
  // A lamp drawing current proves the supply is there, whatever the voltage
  // and zero-cross registers say (matrix 5).
  const loadProvesMains = sensorsJudgeable && irms !== null && irms >= config.currentOnMinInclusive;

  if (
    sensorsJudgeable &&
    vrms >= 0 &&
    vrms < config.voltageLossMaxExclusive &&
    zcd === 1 &&
    irms < config.currentOffMaxInclusive &&
    effectiveCommand === 'OFF'
  ) {
    candidates.push(candidate('R05', electricalEvidence));
  } else if (!isPowerCut && sensorsJudgeable && isVoltageSensorBlind(observation, config)) {
    /*
     * The voltage sensor is wrong while the lamp draws current
     * (isVoltageSensorBlind), whatever the lamp was commanded. 6B80 on 14 Oct:
     * 0 V, 0.93 A, ZCD 1, vsensor 0, commanded ON, then 245 V / 191 W from
     * 19:30. Before, this matched no rule, and an unmatched reading counts
     * towards clearing: it cleared 6B80's open R05 and left its rule state
     * UNKNOWN. With no current the lamp may be dark, so the vsensor flag alone
     * does not raise R05 (priority 10) over a real lamp fault.
     */
    // Matrix 4: the current carries on; power is derived from it with an
    // injected supply voltage.
    candidates.push(
      candidate('R05', {
        ...electricalEvidence,
        vsensor: bit(observation.vsensor),
        derived_power_w: derivedPowerFor(irms, config),
        nominal_supply_v: config.nominalSupplyVolts,
      }),
    );
  }
  // Spec section 4 assigns 206 V and 260 V to the normal-voltage region, so R07
  // must own both boundaries inclusively. Using strict inequalities left a
  // lantern at exactly 206.0 V or 260.0 V with ZCD=0 unclassified, because the
  // lamp-state branch below also excludes zcd === 0.
  if (
    sensorsJudgeable &&
    vrms >= config.voltageLowMaxExclusive &&
    vrms <= config.voltageHighMaxInclusive &&
    zcd === 0
  ) {
    candidates.push(candidate('R07', electricalEvidence));
  }
  // Workbook R12 / acceptance case T01: Vrms < 120 V AND ZCD = 0. The only
  // other admissible trigger is an explicit E2 power-cut ack from the
  // controller, which stands on its own because the node is reporting the cut
  // directly. ZCD = 1 below 120 V is NOT a power loss — the zero-cross
  // detector is still seeing mains, so it is either R05 (sensor fault, when
  // the lantern is also drawing no current) or, as with node 6426, telemetry
  // that matches no rule and must stay unclassified rather than be promoted to
  // CRITICAL.
  if (
    !isPowerCut &&
    vrms !== null &&
    vrms < config.voltageLossMaxExclusive &&
    zcd === 0 &&
    loadProvesMains
  ) {
    // Matrix 5: voltage sensor and zero-cross both degraded, the lamp still
    // drawing current. Not a power loss (the supply is there) -- the R12 below
    // used to take it as one.
    candidates.push(
      candidate('R05', {
        ...electricalEvidence,
        zcd_degraded: true,
        derived_power_w: derivedPowerFor(irms, config),
        nominal_supply_v: config.nominalSupplyVolts,
      }),
    );
  } else if ((vrms < config.voltageLossMaxExclusive && zcd === 0) || isPowerCut) {
    // Outside the lit window the feeder is de-energised on schedule, so this
    // exact reading -- no volts, no zero-cross, often an explicit E2 ack -- is
    // the switch-off, not an outage. Measured over 7 days, 126 of 187 R12
    // activations landed in the 07:00 hour alone and 153 in 07:00-08:00: the
    // scheduled cut, reported as CRITICAL every morning.
    //
    // The lantern's own timetable decides, not the clock, so a group on a
    // different profile is handled correctly. Only an explicit `false`
    // suppresses: a caller that cannot say what was expected (context without
    // expected_on) still gets R12, because failing closed on a possible
    // outage is the safer default.
    //
    // R01 rather than no candidate at all: the lantern IS normally off, and
    // saying so clears any R12 latched from the night before instead of
    // leaving the record unclassified.
    if (context.expected_on === false) {
      candidates.push(candidate('R01', { ...electricalEvidence, scheduled_supply_off: true }));
    } else {
      candidates.push(candidate('R12', electricalEvidence));
    }
  } else if (
    vrms < config.voltageLossMaxExclusive &&
    zcd === null &&
    context.expected_on === false
  ) {
    /*
     * The same scheduled switch-off, on a feed that does not report ZCD.
     *
     * The branch above needs `zcd === 0` -- a positive measurement that the
     * zero-cross detector sees no mains. SELMOS's bulk status feed carries no
     * ZCD register at all, so its lanterns arrive here with `zcd === null` and
     * matched NO rule in the whole ladder: not R05 (needs zcd === 1), not R07
     * or the healthy-voltage branch (need vrms >= 206), not R10 (needs
     * vrms >= 120), not R11. Measured 2026-09-17: 6,104 lanterns held VALID,
     * classifiable telemetry and no rule, 5,901 of them reading exactly
     * 0 V / 0 A / 0 W commanded OFF -- the daytime feeder cut. They surfaced as
     * "Unclassified Telemetry" on the statistics page and, because the nightly
     * replay folds unclassified readings into `warning`, inflated that bucket
     * too.
     *
     * Absent is not the same as contradicting, the distinction R04 had to
     * learn twice. This deliberately stays on the R01 side only: it requires
     * an explicit `expected_on === false`, so it can never manufacture a
     * fault. A lantern reading no volts while it IS expected lit keeps falling
     * through to the branch above, where only a measured `zcd === 0` or an
     * explicit E2 ack may raise R12 -- a feed that cannot say must not start
     * reporting outages on the strength of a missing register.
     *
     * `zcd === 1` below 120 V still matches nothing, which remains correct:
     * that is the node 6426 case named above, telemetry that genuinely
     * contradicts itself.
     */
    candidates.push(
      candidate('R01', {
        ...electricalEvidence,
        scheduled_supply_off: true,
        zcd_absent: true,
      }),
    );
  }
  if (
    !isPowerCut &&
    vrms >= config.voltageLossMaxExclusive &&
    vrms < config.voltageLowMaxExclusive
  ) {
    candidates.push(candidate('R10', electricalEvidence));
  } else if (
    !isPowerCut &&
    vrms >= 0 &&
    vrms < config.voltageLossMaxExclusive &&
    zcd === 1 &&
    irms >= config.currentOnMinInclusive &&
    !isVoltageSensorBlind(observation, config)
  ) {
    // A real supply below 120 V: the zero-cross sees mains, the lamp draws
    // current and the sensor agrees with the power (C81E, 108 V / 30.9 W).
    // Under-voltage, not a power cut (the supply is there) and not the sensor.
    // It used to match no rule, which counts towards clearing a fault.
    candidates.push(candidate('R10', { ...electricalEvidence, below_loss_band: true }));
  }
  if (!isPowerCut && vrms > config.voltageHighMaxInclusive) {
    candidates.push(candidate('R11', electricalEvidence));
  }

  const gpsTimefix = finite(observation.gps_timefix);
  const offCtrl = finite(observation.off_ctrl);
  if (
    config.gpsFaultEnabled &&
    gpsTimefix === 0 &&
    (!config.gpsFaultRequiresDim || effectiveCommand === 'DIM')
  ) {
    const r06 = candidate('R06', {
      gps_timefix: gpsTimefix,
      gps_time_valid: false,
      effective_command: effectiveCommand,
    });
    candidates.push(r06);
    // R06 may coexist with the primary electrical result, so it is also emitted
    // as a secondary fault. Previously secondary_faults was always empty and the
    // timing evidence was lost whenever any electrical rule outranked R06.
    secondary.push(r06);
  }

  if (config.r14Enabled && hasCriticalAssetEvidence(context.asset_evidence)) {
    const r14 = candidate('R14', {
      ...context.asset_evidence,
      reason: 'approved_asset_indicator_confirmed',
    });
    // "Impact + Free Fall + Pole Leaning together is Critical" (workbook R14
    // note). The base asset event stays ASSET_FAULT / priority 20.
    if (hasCriticalAssetCombination(context.asset_evidence)) {
      r14.health_status = 'CRITICAL';
      r14.severity = 'critical';
      r14.priority = 2;
      r14.evidence = { ...r14.evidence, critical_combination: true };
    }
    candidates.push(r14);
  }
  if (
    config.r15Enabled &&
    context.flicker_evidence?.approved === true &&
    context.flicker_evidence?.triggered === true
  ) {
    candidates.push(candidate('R15', context.flicker_evidence));
  }

  // The lamp is judged on voltage and current. A zero-cross reading 0 at a
  // healthy voltage is R07 above, but the lamp is still lit or not (matrix 6:
  // normal lighting maintained), so it no longer hides the lamp's state.
  const healthyVoltage =
    vrms >= config.voltageLowMaxExclusive && vrms <= config.voltageHighMaxInclusive;
  if (healthyVoltage && effectiveCommand === 'OFF') {
    const r04Voltage =
      vrms >= config.voltageLowMaxExclusive && vrms <= config.voltageHighMaxInclusive;
    // Workbook rules table, R04 row: 206 <= Vrms <= 260, Pwr > 10 W,
    // Irms > 0.100 A, lamp_ctrl = 0 (OFF), ZCD = 1, asserted > 9AM and cleared
    // < 6PM. Off_Ctrl is not a column of that table, so it is recorded as
    // evidence only and never gates the trigger.
    //
    // DELIBERATE DEVIATION from that table's GPS Fix = 0 column, agreed with the
    // spec owner on 2026-08-27. GPS Fix = 0 describes one *cause* of a day
    // burner: a controller with no time fix cannot know it is daytime. Requiring
    // it made R04 miss every other cause -- above all a relay that failed to
    // open, which burns just as much energy. On the day it was measured, 6 of
    // the 7 lanterns matching every other R04 term held a valid GPS lock
    // (666F at 172 W, 94D6 at 173 W) and so displayed as plain ON. R04 therefore
    // matches the symptom: commanded OFF, drawing lamp load, in daylight.
    // gps_timefix stays in the evidence payload for diagnosis.
    //
    // SECOND DEVIATION, 2026-09-03: ZCD is likewise not required to be exactly
    // 1. The entire R04/R17 branch is only reached once `healthyVoltage`
    // above has already accepted zcd === null as healthy -- so requiring
    // zcd === 1 again here just reintroduced the exact gap the GPS deviation
    // was written to close. SELMOS's bulk feed (the only feed most lanterns
    // ever get evaluated from -- see buildSelmosCanonicalStatusInput) never
    // reports ZCD at all, so this requirement silently zeroed out R04/R17 for
    // virtually the whole fleet: node 94D6 itself was caught still doing this
    // on 2026-09-03 at 245.45 V / 0.727 A / 172.8 W, commanded OFF, displaying
    // as a plain healthy ON lantern because zcd was null rather than exactly 1.
    const relayFailureConfirmed = offCtrl === 0;
    if (
      isDayBurnerDetectionWindow(asOf, config) &&
      r04Voltage &&
      (zcd === 1 || zcd === null) &&
      power > config.powerOffMaxInclusive &&
      irms > config.currentOnMinInclusive
    ) {
      candidates.push(
        candidate('R04', {
          ...electricalEvidence,
          gps_timefix: gpsTimefix,
          off_ctrl: offCtrl,
          relay_failure_confirmed: relayFailureConfirmed,
        }),
      );
    }
    // R17 covers the same commanded-OFF-but-drawing-load symptom described in
    // the 2026-08-27 deviation note above, for observations taken outside R04's
    // 9AM-6PM daytime detection window (e.g. 94D6 at 08:02, power_w=173.5).
    else if (
      r04Voltage &&
      (zcd === 1 || zcd === null) &&
      power > config.powerOffMaxInclusive &&
      irms > config.currentOnMinInclusive
    ) {
      candidates.push(
        candidate('R17', {
          ...electricalEvidence,
          gps_timefix: gpsTimefix,
          off_ctrl: offCtrl,
          relay_failure_confirmed: relayFailureConfirmed,
        }),
      );
    } else if (power <= config.powerOffMaxInclusive) {
      candidates.push(candidate('R01', electricalEvidence));
    }
  }
  if (healthyVoltage && effectiveCommand === 'ON') {
    const envelope = insideEnvelope(observation, context.on_envelope);
    // Power alone, below r08PowerMaxExclusive (15 W): see DEFAULT_V2_CONFIG.
    const drawsNoLampLoad = power < config.r08PowerMaxExclusive;
    // R18: commanded ON and dark, but the node's own status byte says it is
    // holding the lamp OFF -- OFF output asserted, neither the ON nor the DIM
    // output. The lamp was never switched, so nothing about it has been tested
    // and calling it a lantern fault sends the wrong repair. Node 984B
    // (s3-gw-55), every heartbeat of 27-29 Sept: lamp_ctrl 1, on_ctrl 0,
    // dim_ctrl 0, off_ctrl 1, 230 V, ZCD 1, 0.06 A, 4-7 W.
    //
    // OFF = 1 is required, not only ON = DIM = 0. Measured 28 Sept at healthy
    // voltage, commanded ON: with ON = 0 and OFF = 1 the lamp was dark on 797
    // of 832 readings, but with ON = 0 and OFF = 0 it was lit at ~160 W on 366
    // of 443 -- those bits do not keep a lamp off, so a dark one there is still
    // the lamp's problem. Each bit must be reported: a feed that does not send
    // them (SELMOS's bulk status) cannot say, and keeps R08.
    //
    // dim_ctrl is a bit on the S3 status byte but a 0/100 level on SELMOS; 0
    // means "not dimming" in both, which is the only value tested here.
    const nodeHoldsLampOff =
      finite(observation.on_ctrl) === 0 &&
      finite(observation.dim_ctrl) === 0 &&
      finite(observation.off_ctrl) === 1;
    const nodeOutputsReported = ['on_ctrl', 'dim_ctrl', 'off_ctrl'].every(
      (key) => finite(observation[key]) !== null,
    );
    // Nothing connected at all: under 0.02 A the driver is not powered, so the
    // relay did not close (matrix 2) -- or the current sensor is dead and
    // nothing can be told (7/8). Its history decides which.
    const noLoad = irms !== null && irms < config.currentNoLoadMaxExclusive;
    if (drawsNoLampLoad && nodeHoldsLampOff) {
      candidates.push(
        candidate('R18', {
          ...electricalEvidence,
          on_ctrl: 0,
          dim_ctrl: 0,
          off_ctrl: 1,
          // The driver is powered: the relay closed, and the output holds the
          // lamp dark (58 of 112 on 19 Oct).
          relay_closed: irms !== null && irms >= config.currentNoLoadMaxExclusive,
        }),
      );
    } else if (
      drawsNoLampLoad &&
      noLoad &&
      nodeOutputsReported &&
      !isSupplyTransientAck(observation)
    ) {
      const readingMs = new Date(observation.source_timestamp || now).getTime();
      const sensor = currentSensorVerdict(context.current_sensor, readingMs, config);
      candidates.push(
        candidate('R18', {
          ...electricalEvidence,
          on_ctrl: finite(observation.on_ctrl),
          dim_ctrl: finite(observation.dim_ctrl),
          off_ctrl: finite(observation.off_ctrl),
          no_load: true,
          relay_failed_off: sensor === 'ALIVE',
          current_unverified: sensor === 'UNVERIFIED',
        }),
      );
    } else if (drawsNoLampLoad || envelope === false) {
      // Recorded so an R08 that could not see the node's outputs can be told
      // apart from one that did (see isUninformedR08Decision).
      candidates.push(
        candidate('R08', {
          ...electricalEvidence,
          node_outputs_reported: nodeOutputsReported,
        }),
      );
    } else if (envelope === true || (envelope === null && power >= config.r08PowerMaxExclusive)) {
      // From 15 W the lamp is lit as far as raising a fault goes. Whether this
      // reading also CLEARS an active R08/R18 is the lifecycle's call, which
      // needs more than 20 W (lanternClearPowerMinExclusive).
      candidates.push(candidate('R02', electricalEvidence));
    }
  }
  if (healthyVoltage && effectiveCommand === 'DIM') {
    const envelope = insideEnvelope(observation, context.dim_envelope);
    if (envelope === false) candidates.push(candidate('R09', electricalEvidence));
    else if (envelope === true) candidates.push(candidate('R03', electricalEvidence));
  }

  const ordered = sortCandidates(candidates, config);
  const primary = ordered[0] ?? null;
  return {
    ...base,
    status: primary ? 'CANDIDATE' : 'HELD',
    primary_rule_id: primary?.rule_id ?? null,
    candidate_rule_id: primary?.rule_id ?? null,
    rule_label: primary?.rule_label ?? null,
    rule_category: primary?.rule_category ?? null,
    health_status: primary?.health_status ?? 'UNKNOWN',
    // A NORMAL rule deliberately carries fault_code null. Coalescing with ??
    // treated that as "absent" and stamped UNCLASSIFIED on every healthy
    // lantern, which the output contract forbids.
    fault_code: primary
      ? primary.fault_code
      : effectiveCommand === 'UNKNOWN'
        ? 'COMMAND_UNKNOWN'
        : 'UNCLASSIFIED',
    fault_domain: primary?.fault_domain ?? null,
    severity: primary?.severity ?? 'minor',
    priority: primary?.priority ?? null,
    // R08/R09 only become replacement-grade lantern faults after lifecycle
    // confirmation. A stateless rule match is evidence/candidate, not an event.
    lantern_faulty: false,
    lantern_faulty_eligible: primary?.lantern_faulty_eligible === true,
    evidence: primary?.evidence ?? electricalEvidence,
    candidates: ordered,
    secondary_faults: secondary,
  };
}

// R08 and R18 share one symptom -- commanded ON, dark -- and R18 is the more
// specific reading of it: the node's own outputs say it never switched. An R08
// from a reading that does not carry those outputs (SELMOS's bulk status, which
// arrives between its full status rows) says nothing against R18, so it must
// not displace it. Node 735D, 28 Sept: bulk rows at 19:46, 20:18 and 20:41
// (R08, no bits), full rows at 21:05 and 23:42 (R18) -- without this the
// lantern flipped between the two on every reading.
export function isUninformedR08Decision(decision = {}) {
  return decision.primary_rule_id === 'R08' && decision.evidence?.node_outputs_reported === false;
}

// The same pair seen from the confirmation count: one symptom, two possible
// causes, so a run of "commanded ON, dark" readings is one run whichever of the
// two each reading names. With confirmCount above 1, counting R08 and R18
// separately would restart the confirmation every time a SELMOS lantern
// alternated bulk and full rows, and would make an already-confirmed dark
// lantern wait for more readings just to be relabelled.
const SAME_SYMPTOM_RULES = new Set(['R08', 'R18']);
const sameSymptom = (left, right) =>
  Boolean(left) &&
  (left === right || (SAME_SYMPTOM_RULES.has(left) && SAME_SYMPTOM_RULES.has(right)));

/*
 * A low voltage reading (under 120 V) while mains is seen (zero-cross 1) and
 * the lamp draws current is one of two things:
 *
 *   the voltage sensor is wrong -- the node flags its own sensor (vsensor 0),
 *     the reading is near 0 V (6B80: 0 V, 0.93 A), or the power the meter
 *     measured needs far more voltage than the sensor reads (node 6426:
 *     48.3 W at 0.362 A, pf 0.754, means ~177 V; the sensor read 17 V);
 *   the supply really is low -- the sensor works and the power agrees with it
 *     (C81E on 14 Oct: 108 V, 0.471 A, 30.9 W, vsensor 1, a brown-out all
 *     evening at 101-125 V).
 *
 * The first is R05, the controller's sensor (a node fault); the second R10,
 * under-voltage (a site issue). Shared with lanternStateService, so the map's
 * ON/OFF and the fault rules read the same reading the same way.
 */
export function isVoltageSensorBlind(reading = {}, suppliedConfig = {}) {
  const config = { ...DEFAULT_V2_CONFIG, ...suppliedConfig };
  const vrms = finite(reading.vrms);
  const irms = finite(reading.irms);
  if (vrms === null || irms === null || vrms < 0 || vrms >= config.voltageLossMaxExclusive)
    return false;
  if (bit(reading.zcd) !== 1 || irms < config.currentOnMinInclusive) return false;
  if (bit(reading.vsensor) === 0 || vrms < config.voltageSensorBlindMaxExclusive) return true;
  const power = finite(reading.power_w ?? reading.power);
  const pf = finite(reading.pf);
  const impliedVoltage =
    power !== null && power > 5
      ? power / (irms * (pf !== null && pf > 0.2 && pf <= 1 ? pf : 1))
      : null;
  return (
    impliedVoltage !== null &&
    impliedVoltage >= config.voltageLossMaxExclusive &&
    vrms < impliedVoltage / 2
  );
}

export function reduceRuleLifecycle(current = {}, decision = {}, suppliedConfig = {}) {
  const config = { ...DEFAULT_V2_CONFIG, ...suppliedConfig };
  const observedMs = new Date(decision.source_timestamp || 0).getTime();
  const previousMs = new Date(current.last_source_timestamp || 0).getTime();
  if (Number.isFinite(previousMs) && Number.isFinite(observedMs) && observedMs < previousMs) {
    return { ...current, action: 'out_of_order_held' };
  }
  if (Number.isFinite(previousMs) && Number.isFinite(observedMs) && observedMs === previousMs) {
    // Two distinct heartbeats can share the same device-reported
    // source_timestamp (node 9194 sent an all-zero sample, then ~24 minutes
    // later by received_at, its real 238 V recovery reading -- both stamped
    // source_timestamp 00:19:13). Treating every same-timestamp observation
    // as an unconditional duplicate discarded the second one before it could
    // ever clear the fault the first one had latched. Only hold it when the
    // new observation does not actually look like a later arrival.
    const observedReceivedMs = new Date(decision.received_at || 0).getTime();
    const previousReceivedMs = new Date(current.last_received_at || 0).getTime();
    const isNewerArrival =
      Number.isFinite(observedReceivedMs) &&
      Number.isFinite(previousReceivedMs) &&
      observedReceivedMs > previousReceivedMs;
    if (!isNewerArrival) {
      return { ...current, action: 'duplicate_held' };
    }
  }
  // Unusable telemetry (parse error, incomplete fields, stale heartbeat) says
  // nothing about the lantern, so the latched verdict is held untouched.
  if (!decision.quality?.classifiable) {
    return { ...current, action: 'quality_held', last_evaluated_at: decision.evaluated_at };
  }

  // A VALID observation that matches no rule is a different thing entirely:
  // the engine could read the lantern and found no fault term satisfied. That
  // must not keep a CRITICAL latch alive on evidence that no longer supports
  // it — which is how node 6426 kept reporting R12 ACTIVE from a decision
  // whose own evidence (Vrms 16.99, ZCD 1) matches no R12 term. An unmatched
  // observation therefore runs through the ordinary clear path below: it
  // counts towards clearing, while the R08/R09 recovery requirement and the
  // R10/R11 voltage hysteresis still get the last word.
  const unmatched = decision.status === 'HELD';

  const ruleId = decision.primary_rule_id;
  const activeRuleId = current.active_rule_id ?? null;
  // R18 is R08's symptom (commanded ON, dark), so it needs the same proof.
  const requiredLanternRecoveryRule = ['R08', 'R18'].includes(activeRuleId)
    ? 'R02'
    : activeRuleId === 'R09'
      ? 'R03'
      : null;
  let candidateRuleId = current.candidate_rule_id ?? null;
  let candidateCount = Number(current.candidate_count || 0);
  let clearCount = Number(current.clear_count || 0);
  let nextActive = activeRuleId;
  let status = current.status || 'NORMAL';
  let action = 'counted';

  if (ruleId && RULE_CATALOG[ruleId]?.health !== 'NORMAL') {
    clearCount = 0;
    if (ruleId === activeRuleId || (activeRuleId === 'R18' && isUninformedR08Decision(decision))) {
      candidateRuleId = null;
      candidateCount = 0;
      status = 'ACTIVE';
      action = 'updated';
    } else if (activeRuleId && sameSymptom(ruleId, activeRuleId)) {
      // The symptom is already confirmed; this reading only names its cause
      // more precisely, so it relabels the fault at once.
      nextActive = ruleId;
      candidateRuleId = null;
      candidateCount = 0;
      status = 'ACTIVE';
      action = 'replaced';
    } else {
      const continuesRun = sameSymptom(candidateRuleId, ruleId);
      candidateCount = continuesRun ? candidateCount + 1 : 1;
      // An R08 that could not see the node's outputs continues an R18 run
      // without relabelling it, as it would not displace an active R18.
      candidateRuleId =
        continuesRun && candidateRuleId === 'R18' && isUninformedR08Decision(decision)
          ? 'R18'
          : ruleId;
      status = activeRuleId ? 'ACTIVE' : 'CANDIDATE';
      if (candidateCount >= config.confirmCount) {
        nextActive = candidateRuleId;
        candidateRuleId = null;
        candidateCount = 0;
        status = 'ACTIVE';
        action = activeRuleId ? 'replaced' : 'activated';
      }
    }
  } else if (activeRuleId && (unmatched || (ruleId && RULE_CATALOG[ruleId]?.health === 'NORMAL'))) {
    candidateRuleId = null;
    candidateCount = 0;
    status = 'ACTIVE';
    // A lamp fault clears only on a reading that shows the lamp lit: R02
    // drawing more than lanternClearPowerMinExclusive (20 W) for R08/R18, R03
    // for R09. Operators' rule, 2026-10-02. A reading at 15-20 W is R02 for
    // raising purposes but proves nothing about the repair, so it holds.
    //
    // A scheduled OFF (R01) no longer clears either. It used to, so that a
    // lantern found dark at night was not left latched until the next
    // evening -- which in practice wiped nearly every lamp fault at the 07:00
    // switch-off, before a day crew could see it. The fault now stands until
    // the lamp is seen lit.
    const recoveryPower = finite(decision.evidence?.power_w);
    const lampSeenLit =
      ruleId === requiredLanternRecoveryRule &&
      (requiredLanternRecoveryRule !== 'R02' ||
        (recoveryPower !== null && recoveryPower > config.lanternClearPowerMinExclusive));
    if (requiredLanternRecoveryRule && !lampSeenLit) {
      clearCount = 0;
      action = 'recovery_mismatch_held';
    } else {
      // Registry hysteresis: R10 may only clear once Vrms has recovered past
      // V_LOW_CLEAR (211 V) and R11 once it has fallen below V_HIGH_CLEAR
      // (255 V). Without this a supply sitting on the 206/260 boundary flapped
      // between SUPPLY_FAULT and NORMAL on every heartbeat.
      //
      // R10's own assert condition only ever fires for Vrms in
      // [voltageLossMaxExclusive, voltageLowMaxExclusive) -- i.e. it never
      // means "0 V". A supply that has since collapsed below that band (full
      // outage, latest reading ambiguous against R05/R12) is no longer the
      // 206 V-boundary chatter this hysteresis exists to suppress, so it must
      // not keep re-latching a stale "R10 Low Voltage ACTIVE" label at 0 V.
      // Gate the low-side hold to the band R10 can actually still apply to.
      const recoveryVrms = finite(decision.evidence?.vrms);
      const hysteresisBlocked =
        recoveryVrms !== null &&
        ((activeRuleId === 'R10' &&
          recoveryVrms >= config.voltageLossMaxExclusive &&
          recoveryVrms <= config.voltageLowClear) ||
          (activeRuleId === 'R11' && recoveryVrms >= config.voltageHighClear));
      if (hysteresisBlocked) {
        return {
          ...current,
          candidate_rule_id: null,
          candidate_count: 0,
          clear_count: 0,
          status: 'ACTIVE',
          last_source_timestamp: decision.source_timestamp,
          last_received_at: decision.received_at ?? current.last_received_at ?? null,
          last_evaluated_at: decision.evaluated_at,
          latest_decision: decision,
          action: 'hysteresis_held',
        };
      }
      clearCount += 1;
      const clearThreshold = requiredLanternRecoveryRule
        ? config.lanternClearCount
        : activeRuleId === 'R04' &&
            isOperationWindow(decision.as_of ?? decision.evaluated_at, config)
          ? 1
          : config.clearCount;
      if (clearCount >= clearThreshold) {
        nextActive = null;
        clearCount = 0;
        status = 'RESOLVED';
        action = 'resolved';
      }
    }
  } else if (!activeRuleId) {
    nextActive = null;
    candidateRuleId = null;
    candidateCount = 0;
    clearCount = 0;
    // An unmatched observation is not evidence of health. Reporting it as
    // NORMAL would claim the engine verified the lantern when it did not.
    status = unmatched ? 'UNKNOWN' : 'NORMAL';
    action = unmatched ? 'unclassified' : 'normal';
  }

  return {
    active_rule_id: nextActive,
    status,
    candidate_rule_id: candidateRuleId,
    candidate_count: candidateCount,
    clear_count: clearCount,
    last_source_timestamp: decision.source_timestamp,
    last_received_at: decision.received_at ?? current.last_received_at ?? null,
    last_evaluated_at: decision.evaluated_at,
    rule_version: decision.engine_version,
    config_version: decision.config_version,
    latest_decision: decision,
    action,
  };
}

export function correlateAreaBlackoutV2(nodes = [], context = {}, suppliedConfig = {}) {
  const config = { ...DEFAULT_V2_CONFIG, ...suppliedConfig };
  const nowMs = new Date(context.now ?? Date.now()).getTime();
  const eligible = nodes.filter(
    (node) => node.expected_on === true && node.topology_member !== false,
  );
  const r12 = eligible.filter((node) => {
    const observedMs = new Date(node.source_timestamp || 0).getTime();
    return (
      node.confirmed === true &&
      node.rule_id === 'R12' &&
      node.quality_status === 'VALID' &&
      Number.isFinite(observedMs) &&
      observedMs <= nowMs &&
      nowMs - observedMs <= config.r13CorrelationSeconds * 1000
    );
  });
  const denominator = eligible.length;
  const ratio = denominator > 0 ? r12.length / denominator : 0;
  const topologyValid = context.topology_valid === true && denominator > 0;
  const feederEvidence = hasFeederFaultEvidence(context.feeder_evidence);
  const confirmed =
    topologyValid &&
    r12.length >= config.r13MinAffected &&
    ratio >= config.r13MinRatio &&
    (!config.r13RequireFeederEvidence || feederEvidence);
  const otbrOfflineOnly = context.otbr_online === false && r12.length === 0;
  return {
    rule_id: confirmed ? 'R13' : null,
    fault_code: confirmed ? RULE_CATALOG.R13.label : null,
    status: confirmed ? 'CONFIRMED' : topologyValid ? 'NOT_CONFIRMED' : 'INSUFFICIENT_DATA',
    root_cause: confirmed ? 'supply' : otbrOfflineOnly ? 'communication' : null,
    lantern_faulty: false,
    affected_count: r12.length,
    denominator_count: denominator,
    affected_ratio: ratio,
    affected_node_ids: r12.map((node) => node.node_id).filter(Boolean),
    excluded_count: nodes.length - r12.length,
    topology_version: context.topology_version ?? null,
    config_version: config.version,
    thresholds: {
      minimum_affected_nodes: config.r13MinAffected,
      minimum_affected_ratio: config.r13MinRatio,
      correlation_window_seconds: config.r13CorrelationSeconds,
      recovery_seconds: config.r13RecoverySeconds,
      feeder_evidence_required: config.r13RequireFeederEvidence,
    },
    evidence: {
      confirmed_r12_count: r12.length,
      otbr_online: context.otbr_online ?? null,
      offline_only_blocked: otbrOfflineOnly,
      feeder_evidence_confirmed: feederEvidence,
      feeder_evidence_blocked: !feederEvidence,
    },
  };
}

export function reduceAreaLifecycleV2(
  current = {},
  evaluation = {},
  suppliedConfig = {},
  now = new Date(),
) {
  const config = { ...DEFAULT_V2_CONFIG, ...suppliedConfig };
  const nowDate = new Date(now);
  if (evaluation.status === 'INSUFFICIENT_DATA') return { ...current, action: 'quality_held' };
  if (evaluation.rule_id === 'R13') {
    return {
      status: 'ACTIVE',
      recovery_started_at: null,
      first_active_at:
        current.status === 'ACTIVE' ? current.first_active_at : nowDate.toISOString(),
      action: current.status === 'ACTIVE' ? 'updated' : 'activated',
    };
  }
  if (current.status !== 'ACTIVE') {
    return {
      status: current.status === 'RESOLVED' ? 'RESOLVED' : 'NORMAL',
      recovery_started_at: null,
      action: 'normal',
    };
  }
  const recoveryStarted = current.recovery_started_at
    ? new Date(current.recovery_started_at)
    : nowDate;
  if (nowDate.getTime() - recoveryStarted.getTime() >= config.r13RecoverySeconds * 1000) {
    return { status: 'RESOLVED', recovery_started_at: null, action: 'resolved' };
  }
  return {
    status: 'ACTIVE',
    recovery_started_at: recoveryStarted.toISOString(),
    action: 'recovery_pending',
  };
}
