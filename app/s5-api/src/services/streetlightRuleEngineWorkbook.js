/*
 * The street-light rule engine as the user's workbook defines it (21 Oct 2026):
 * the Node Fault Matrix, the SL Engine Rule Matrix, the Parameters Baseline,
 * the Command vs Observed State Model, the Signal Contract and the
 * deterministic Decision Flow (steps 00-15). The workbook's own acceptance
 * cases (T01-T17, NM01-NM26) are test/streetlight-rule-engine-workbook.test.js.
 *
 * The workbook decides every fault from independent health flags -- current
 * sensor, voltage sensor, zero-cross detector, relay/triac, 5 V rail -- that
 * the node firmware does not send yet. The user chose (21 Oct) to follow the
 * workbook with stand-in checks until it does: a flag the reading carries is
 * used as sent; one it lacks is worked out from the reading by the check named
 * in its `source`, and a fault resting on one is marked `inferred`. Each
 * stand-in stops on its own once the firmware sends the real flag.
 *
 * Runs beside streetlightRuleEngineV2 (shadow) until the user switches it on.
 * Rule numbers are the workbook's: R17 is control stuck OFF and R18 control
 * stuck ON, the reverse of V2.
 */
import {
  DEFAULT_V2_CONFIG,
  correlateAreaBlackoutV2,
  currentSensorVerdict,
  evaluationClock,
  isExplicitPowerCutAck,
  isSupplyTransientAck,
  lampCtrlState,
} from './streetlightRuleEngineV2.js';

export const WORKBOOK_ENGINE_VERSION = 'SL_ENGINE_WORKBOOK_2026-10-21';

const finite = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const bit = (value) => {
  const parsed = finite(value);
  return parsed === 0 || parsed === 1 ? parsed : null;
};
const iso = (value) => {
  const ms = value instanceof Date ? value.getTime() : new Date(value ?? NaN).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

export const WORKBOOK_CONFIG = Object.freeze({
  version: WORKBOOK_ENGINE_VERSION,
  // Parameters Baseline.
  vPowerLossMax: 120, // V_POWER_LOSS_MAX, exclusive
  vNormalMin: 206, // V_NORMAL_MIN, inclusive (T05)
  vNormalMax: 260, // V_NORMAL_MAX, inclusive (T06)
  vLowClear: 211, // V_LOW_CLEAR
  vHighClear: 255, // V_HIGH_CLEAR
  pOffMax: 10, // P_OFF_MAX
  iOffMax: 0.01, // I_OFF_MAX
  iOnMin: 0.1, // I_ON_MIN
  dc5vMin: 4.5, // DC5V_VALID_MIN
  dc5vMax: 5.5, // DC5V_VALID_MAX
  // DAY_BURNER_CANDIDATE 08:00-08:59, DAY_BURNER_WINDOW 09:00-17:59 MYT.
  dayBurnerCandidateHour: 8,
  dayBurnerStartHour: 9,
  dayBurnerEndHour: 18,
  malaysiaUtcOffsetMinutes: 480,
  staleSeconds: DEFAULT_V2_CONFIG.staleSeconds,
  // Node clocks run a second or two ahead of ours (see the V2 config).
  clockAheadToleranceSeconds: DEFAULT_V2_CONFIG.clockAheadToleranceSeconds,
  gpsFaultRequiresDim: true, // R06: "source rule currently restricts to DIM command"
  currentSensorAliveWindowMs: DEFAULT_V2_CONFIG.currentSensorAliveWindowMs,
  /*
   * Stand-ins (user, 21 Oct). Each keeps an alarm the workbook would lose
   * only for want of a flag the firmware does not send yet.
   *
   * powerCutAckIsMainsLoss: the node's own E2 "Power Cut" acknowledgement is
   * its diagnosis that mains is absent. An E2 reads 0 V with ZCD still 1, so
   * without this no power cut would raise R12.
   *
   * v5dcGateSkipsSupplyTransients: the 5 V rail sags while mains comes and
   * goes; on 20-21 Oct 1,287 lanterns read under 4.5 V on an E2. Step 01
   * runs before step 03, so judging the rail on E1/E2 would turn those power
   * cuts into UNMAPPED_REVIEW.
   */
  powerCutAckIsMainsLoss: true,
  v5dcGateSkipsSupplyTransients: true,
  /*
   * Field thresholds (user, 21 Oct: "switch on with field thresholds"), the
   * two places the workbook's numbers do not fit this fleet, measured on the
   * 7-day replay of 14-21 Oct:
   *
   * fieldThresholds: lit / dark is the measured power, below 15 W dark and
   * above 20 W to clear a lamp fault (the operators' rule of 2 Oct). The
   * workbook's rows -- dark under 10 W AND under 0.100 A, stuck OFF only at
   * 0.010 A or less -- left about 400 dark lamps a night unflagged: a dark
   * lamp on these drivers draws 10-15 W, or 0.08-0.22 A with its driver
   * powered, and a healthy OFF lantern draws 0.010-0.100 A at about 4 W.
   *
   * scheduledSupplyOffIsPowerLoss: T01 raises POWER_LOSS on 119.9 V / ZCD 0
   * with lamp_ctrl 0, whatever the timetable says, so feeders de-energised by
   * day raised R12 on about 1,400 lanterns every afternoon (84 with V2's
   * reading: outside the lantern's own lit window that reading is its
   * scheduled switch-off, a normal OFF).
   *
   * WORKBOOK_EXACT_CONFIG turns both back to the workbook as written.
   */
  fieldThresholds: true,
  // Lit from 21 W since 11 Nov 2026 (user: "maximum threshold is 20, now we
  // made it 21"); from 20 W on 6 Nov (D14A told ON at 15.9-16.9 W shown ON),
  // 15 W before. Under 21 W is a lantern fault or a normal OFF, never
  // lit, so the lit line meets the lamp-fault clear line.
  lampDarkMaxExclusive: 21,
  lampClearMinExclusive: 21,
  /*
   * The same band in current, for a reading whose power is not trusted (a
   * failed voltage sensor or zero-cross). Measured 20-22 Oct at a healthy
   * voltage: dark lamps (under 15 W) median 0.109 A, 99th percentile 0.216 A
   * -- a powered driver's standby; lit lamps (over 20 W) 1st percentile
   * 0.234 A, median 0.742 A. The rows' 0.100 A ON line called half of all
   * dark lamps lit. Under 0.22 A is dark, over 0.25 A is lit, between is
   * neither.
   */
  currentDarkMaxExclusive: 0.22,
  currentLitMinExclusive: 0.25,
  scheduledSupplyOffIsPowerLoss: false,
  /*
   * Device faults in three layers (user, 29 Oct), each judged on the
   * reading's own numbers, the first that matches wins; the control path
   * (the ON / OFF / DIM result bits) is not checked for now:
   *   1 Lantern fault (R08 told ON, R09 told DIM)
   *       206-260 V, 0.04-0.2 A, 5 W to under 20 W, ZCD not 0, lamp_ctrl not 0
   *   2 Node fault, the lamp failed to turn on (R17) -- DISABLED 6 Nov 2026
   *       (user: "We disable R17, since Isen also can't provide a reliable
   *       status for node fault"; a node fault is reported by hand from the
   *       Field report tab). Under 5 W is judged by layer 1's current rule.
   *   3 Node degraded, the voltage sensor failed (R05, a warning)
   *       0 V, 0 W, ZCD not 0 (mains is there), any lamp_ctrl
   * Layer 1 since 5 Nov (user): 0.04-0.2 A (was the power alone from 4 Nov,
   * 0.1-0.2 A before that) and up to under 20 W (was 15 W inclusive); 20 W
   * and over clears a lantern fault. A told-ON reading at 5-20 W outside
   * 0.04-0.2 A is a normal OFF, not a fault (user, 5 Nov: "if irms < 0.04,
   * it will make it as normal off, not lantern fault"; over 0.2 A "normal
   * off, since ... follow the threshold strictly, only those value within the
   * threshold only we set it as the specific fault"). Layer 2 is still the
   * power alone.
   *
   * The newest reading decides (user, 4 Nov): a told-ON reading that can
   * judge the lamp (lampJudgedBy) keeps a lamp fault only if it is in that
   * fault's layer itself, and ends it otherwise. Before, it ended only on a
   * reading above 20 W or in the other layer, and anything else held the
   * fault an older reading had raised: 855B's 4.5 W reading at 19:30 stood
   * through 7.9 W at 19:47 (3 Nov). Layer 3 clears on a voltage read again.
   */
  /*
   * 6 Nov 2026 (user): R17 is disabled. A lantern fault is a told-ON / DIM
   * reading inside the power band AND at 0.04-0.2 A; every other reading under
   * the band's top -- below its bottom at any current, or inside it outside
   * 0.04-0.2 A -- is a normal OFF, never a fault. The band was 5 to under 20 W
   * ("lantern fault is power between 5 to 20"); 6 to under 21 W on 11 Nov
   * 2026 (user: "from 5 for minimum to 6", maximum "20 ... to 21"); back to
   * 5 to under 21 W since 12 Nov 2026 (user: "change back to 5 to 21");
   * 2 to under 21 W since 23 Nov 2026 (tester, approved by the user: "if <2W
   * then clear the fault. Only apply for lantern fault"). A dead lamp on a
   * closed relay draws 3-11 W and dipped under 5 W a few times a night, which
   * ended its fault and raised it again on the next reading (A0A4, 22 Nov: 6
   * breaks; 412 of that night's 435 lantern fault ends were 2-5 W readings).
   * A node with its relay open draws about 1.4 W, so only under 2 W is off.
   */
  deviceFaultLayers: true,
  lanternFaultPowerMin: 2, // min_lantern_fault_threshold, inclusive
  // max_lantern_fault_threshold, exclusive: a fault is raised under 21 W.
  lanternFaultPowerMaxExclusive: 21,
  /*
   * 18 Nov 2026 (user): "for lantern fault clearance, set the threshold from
   * 21 to 50 for power ... in between we put on monitor state". A lantern
   * fault (R08 / R09) clears only on a reading of 50 W or more. A judging
   * reading at 21 to under 50 W holds it, marked monitoring (evidence
   * `lamp_monitoring`): still a Lantern fault in every count, with a
   * Monitoring tag where it is shown. A lantern with no fault at 21-50 W is a
   * normal ON (user, the same day); the lit line stays at 21 W.
   */
  lanternFaultClearPowerMin: 50,
  /*
   * 12 Nov 2026 (user): "for lantern fault detection, we ignore current value
   * for checking". A told-ON / DIM reading at 206-260 V inside the power band
   * is a lantern fault whatever its current. The 0.04-0.2 A window (user,
   * 5 Nov) is kept here, unused, should it be wanted back.
   */
  lanternFaultChecksCurrent: false,
  lanternFaultIrmsMin: 0.04, // inclusive, only when lanternFaultChecksCurrent
  lanternFaultIrmsMax: 0.2, // inclusive, only when lanternFaultChecksCurrent
  /*
   * Readings to raise and to clear every fault (user, 21 Oct: "still one ...
   * other issue just 1 sequence"), the operators' rule since 2 Oct: the first
   * fault reading raises it and the first reading proving recovery clears
   * it, the lamp fault's proof being a reading above 20 W. null: the
   * workbook's Rule Matrix Assert / Clear columns (WORKBOOK_LIFECYCLE).
   */
  readingsToRaiseAndClear: 1,
});

// The workbook exactly as written: its acceptance cases run against this.
export const WORKBOOK_EXACT_CONFIG = Object.freeze({
  fieldThresholds: false,
  scheduledSupplyOffIsPowerLoss: true,
  readingsToRaiseAndClear: null,
  deviceFaultLayers: false,
});

/*
 * SL Engine Rule Matrix: display name, severity, priority (lower wins), Node
 * Fault Matrix device health, and the operating state the rule fixes (null:
 * the observed one). `health` / `category` / `domain` are the tokens the rest
 * of the system reads. Each rule has ONE meaning, the Rule Matrix's Device
 * Health (user, 22 Oct): only R08/R09 are lantern faults; R04 and R18 are the
 * controller's (Node Degraded), so they no longer carry V2's lantern-fault
 * tokens. R10 stays a site-issue warning on the map (`isWarning`) while its
 * severity is the workbook's Major.
 */
const entry = (
  label,
  name,
  severity,
  priority,
  deviceHealth,
  health,
  category,
  domain,
  operating = null,
  extra = {},
) => ({
  label,
  name,
  severity,
  priority,
  device_health: deviceHealth,
  health,
  category,
  domain,
  operating_state: operating,
  ...extra,
});
export const WORKBOOK_RULE_CATALOG = Object.freeze({
  R01: entry('NORMAL_OFF', 'Lamp OFF', 'normal', 100, 'Normal', 'NORMAL', 'NORMAL', null),
  R02: entry('NORMAL_ON', 'Lamp ON', 'normal', 100, 'Normal', 'NORMAL', 'NORMAL', null),
  R03: entry('NORMAL_DIM', 'Lamp DIM', 'normal', 100, 'Normal', 'NORMAL', 'NORMAL', null),
  R04: entry(
    'DAY_BURNER',
    'Day Burner',
    'warning',
    30,
    'Node Degraded',
    'NODE_FAULT',
    'NODE_FAULT',
    'node_controller',
    'ON',
  ),
  R05: entry(
    'AC_VOLTAGE_SENSOR_FAULT',
    'AC Voltage Sensor Fault',
    'warning',
    19,
    'Node Degraded',
    'SENSOR_FAULT',
    'NODE_FAULT',
    'sensor',
  ),
  R06: entry(
    'GPS_TIME_FAILED',
    'GPS Time Failed',
    'warning',
    40,
    'Node Fault (time)',
    'NODE_FAULT',
    'NODE_FAULT',
    'timing',
  ),
  R07: entry(
    'ZCD_SENSOR_FAULT',
    'ZCD Sensor Fault',
    'warning',
    21,
    'Node Degraded',
    'SENSOR_FAULT',
    'NODE_FAULT',
    'sensor',
  ),
  R08: entry(
    'LANTERN_FAULT_ON',
    'Lantern Fault - ON',
    'major',
    20,
    'Lantern Fault',
    'FAULTY',
    'LANTERN_FAULT',
    'lantern_or_driver',
    'OFF',
  ),
  R09: entry(
    'LANTERN_FAULT_DIM',
    'Lantern Fault - DIM',
    'major',
    20,
    'Lantern Fault',
    'FAULTY',
    'LANTERN_FAULT',
    'lantern_or_driver',
  ),
  R10: entry(
    'LOW_VOLTAGE',
    'Low Voltage',
    'major',
    20,
    'Power Fault',
    'UNDER_VOLTAGE',
    'POWER_WARNING',
    'supply',
    null,
    { isWarning: true },
  ),
  R11: entry(
    'HIGH_VOLTAGE',
    'High Voltage',
    'critical',
    10,
    'Power Fault',
    'SUPPLY_FAULT',
    'POWER_FAULT',
    'supply',
  ),
  R12: entry(
    'POWER_LOSS',
    'Power Loss',
    'critical',
    5,
    'Power Fault',
    'SUPPLY_FAULT',
    'POWER_FAULT',
    'supply',
    'UNKNOWN',
  ),
  R13: entry(
    'BLACKOUT',
    'Area / Feeder Blackout',
    'critical',
    1,
    'Site Fault',
    'CRITICAL',
    'AREA_FAULT',
    'supply',
    'UNKNOWN',
  ),
  R14: entry(
    'POLE_LEANING_IMPACT',
    'Pole / Tilt Asset Event',
    'major',
    20,
    'Asset Fault',
    'ASSET_FAULT',
    'ASSET_FAULT',
    'asset',
  ),
  R15: entry(
    'AC_UNSTABLE_FLICKER',
    'Flickering / Neutral Problem',
    'major',
    20,
    'Power Quality Fault',
    'SUPPLY_FAULT',
    'POWER_FAULT',
    'power_quality',
  ),
  R16: entry(
    'ISEN_SENSOR_FAULT',
    'ISEN Sensor Fault',
    'critical',
    8,
    'Node Fault',
    'NODE_FAULT',
    'NODE_FAULT',
    'sensor',
    'UNKNOWN',
  ),
  // A warning since 29 Oct (user: the node fault "shows warning state").
  R17: entry(
    'CONTROL_STUCK_OFF',
    'Node Fault - lamp failed to turn on',
    'warning',
    7,
    'Node Fault',
    'NODE_FAULT',
    'NODE_FAULT',
    'node_controller',
    'OFF',
  ),
  R18: entry(
    'CONTROL_STUCK_ON',
    'Control Stuck ON (OFF failed)',
    'warning',
    16,
    'Node Degraded',
    'NODE_FAULT',
    'NODE_FAULT',
    'node_controller',
    'ON',
  ),
  R19: entry(
    'VSEN_ZCD_DEGRADED',
    'VSEN and ZCD Degraded',
    'warning',
    18,
    'Node Degraded',
    'SENSOR_FAULT',
    'NODE_FAULT',
    'sensor',
  ),
  R20: entry(
    'CONTROL_AND_ISEN_UNVERIFIABLE',
    'Control Path + ISEN Fault',
    'critical',
    6,
    'Node Fault',
    'NODE_FAULT',
    'NODE_FAULT',
    'node_controller',
    'UNKNOWN',
  ),
  /*
   * Node Degraded (user, 27 Oct): the node's own result bit reports the
   * command failed, but the lamp did what it was told -- told ON and lit
   * (R21), told OFF and dark (R22). Under the control-path-first rule these
   * were R17 / R18, a fault on lamps that worked (472 on 26 Oct, mostly at
   * 100-200 W). A warning: no ticket, a "Node degraded" row of its own; the
   * health stays NODE_FAULT so the map draws it as the node problem it is.
   */
  R21: entry(
    'CONTROL_BIT_ON_FAILED',
    'Node Degraded - ON reported failed, lamp lit',
    'warning',
    15,
    'Node Degraded',
    'NODE_FAULT',
    'NODE_FAULT',
    'node_controller',
  ),
  R22: entry(
    'CONTROL_BIT_OFF_FAILED',
    'Node Degraded - OFF reported failed, lamp off',
    'warning',
    17,
    'Node Degraded',
    'NODE_FAULT',
    'NODE_FAULT',
    'node_controller',
  ),
});

/*
 * Rule Matrix Assert / Clear columns, in readings: how many in a row raise a
 * fault, and how many readings proving recovery clear it (recoveryProven).
 * R12 is asserted on 1 heartbeat as the Rule Matrix says (the Parameters tab
 * proposes 3; the Rule Matrix row is the specific one). R13 is the area
 * correlation's own (correlateAreaBlackoutWorkbook).
 */
export const WORKBOOK_LIFECYCLE = Object.freeze({
  R04: { assert: 2, clear: 1 },
  R05: { assert: 3, clear: 3 },
  R06: { assert: 1, clear: 1 },
  R07: { assert: 3, clear: 3 },
  R08: { assert: 3, clear: 3 },
  R09: { assert: 3, clear: 3 },
  R10: { assert: 3, clear: 1 },
  R11: { assert: 3, clear: 1 },
  R12: { assert: 1, clear: 1 },
  R14: { assert: 1, clear: 1 },
  R15: { assert: 3, clear: 3 },
  R16: { assert: 3, clear: 3 },
  R17: { assert: 2, clear: 1 },
  R18: { assert: 2, clear: 1 },
  R19: { assert: 3, clear: 3 },
  R20: { assert: 2, clear: 1 },
  R21: { assert: 2, clear: 1 },
  R22: { assert: 2, clear: 1 },
});

/*
 * "Primary / Coexisting Rule Policy": a rule that becomes active ends the ones
 * it supersedes, and a reading that names it drops them from its candidates.
 * Everything else coexists as a secondary fault (Decision Flow step 15).
 */
export const WORKBOOK_SUPERSEDES = Object.freeze({
  R12: ['R04', 'R08', 'R09', 'R10', 'R11', 'R17', 'R18', 'R21', 'R22'], // step 03: no control diagnosis without power
  R20: ['R08', 'R09', 'R17', 'R18', 'R21', 'R22'], // step 04: no stuck ON/OFF without load feedback
  R16: ['R08', 'R09'], // step 05
  R17: ['R08'], // step 06: "R08 suppressed"
  R19: ['R05', 'R07', 'R10', 'R11'], // step 08: cause flags, not primaries
  R05: ['R10', 'R11'], // step 09: no low/high voltage from Vrms
});

const HEALTH_STATES = new Set(['OK', 'FAIL', 'UNKNOWN']);
// A health flag as the firmware may one day send it: OK / FAIL / UNKNOWN, or
// a boolean. Anything else is "not sent".
function firmwareFlag(value) {
  if (value === true) return 'OK';
  if (value === false) return 'FAIL';
  const token = String(value ?? '')
    .trim()
    .toUpperCase();
  return HEALTH_STATES.has(token) ? token : null;
}
const signal = (state, source, inferred) => ({ state, source, inferred });
const fromFirmware = (state) => signal(state, 'firmware', false);

/*
 * Signal Contract: each input's health, judged independently (Decision Flow
 * step 02). PF is never read here or anywhere in this module.
 */
export function deriveSignalHealth(observation = {}, context = {}, suppliedConfig = {}) {
  const config = { ...WORKBOOK_CONFIG, ...suppliedConfig };
  const asOfMs = new Date(context.as_of ?? context.now ?? Date.now()).getTime();
  const quality = observation.source_context?.data_quality || {};
  const transient = isSupplyTransientAck(observation);
  const vrms = quality.voltage_valid === false ? null : finite(observation.vrms);
  const irms = quality.current_valid === false ? null : finite(observation.irms);
  const power = quality.power_valid === false ? null : finite(observation.power_w);
  const zcd = bit(observation.zcd);

  // isen_health. Stand-in: the sensor read a lit load within 7 days, or has
  // not been watched that long -- the contract's "independent known-load
  // proof". A sensor that has read nothing for 7 days is UNKNOWN, never
  // FAIL: zero current alone is not proof (NM17, NM25), so R16 and R20 wait
  // for the firmware's flag.
  const isenFlag = firmwareFlag(observation.isen_health);
  const isen = isenFlag
    ? fromFirmware(isenFlag)
    : irms === null
      ? signal('UNKNOWN', 'not_reported', true)
      : currentSensorVerdict(context.current_sensor, asOfMs, config) === 'ALIVE'
        ? signal('OK', 'lit_load_seen_within_7_days', true)
        : signal('UNKNOWN', 'no_lit_load_for_7_days', true);
  const loadProvesMains = isen.state === 'OK' && irms !== null && irms >= config.iOnMin;

  // vsen_health. Stand-in: the node's own vsensor bit when another channel
  // shows mains (it also reads 0 with the supply really gone), or the
  // reading's own physics -- "validated plausibility". A bare Vrms / ZCD
  // contradiction is only SUSPECT (contract: "suspect pending diagnosis").
  const vsenFlag = firmwareFlag(observation.vsen_health);
  let vsen;
  if (vsenFlag) vsen = fromFirmware(vsenFlag);
  else if (vrms === null) vsen = signal('UNKNOWN', 'not_reported', true);
  else if (transient) vsen = signal('UNKNOWN', 'supply_transient', true);
  // Device fault layer 3 (user, 29 Oct): 0 V and 0 W while the zero-cross
  // still sees mains is the voltage sensor's fault -- unless the node's own
  // vsensor bit reads 1 (OK): "the voltage sensor says ok, so no way u put it
  // failed". The zero-cross reads 1 for a few seconds into a power cut.
  else if (
    config.deviceFaultLayers &&
    vrms === 0 &&
    power === 0 &&
    zcd !== null &&
    zcd !== 0 &&
    bit(observation.vsensor) !== 1
  ) {
    vsen = signal('FAIL', 'zero_volts_with_zero_cross', true);
  } else {
    const mainsSeen = zcd === 1 || finite(observation.ac_status) === 1 || loadProvesMains;
    // P <= V x I for any load, so P / I is a floor under the true voltage.
    const voltageFloor =
      power !== null && power > 5 && irms !== null && irms >= config.iOnMin ? power / irms : null;
    if (bit(observation.vsensor) === 0 && mainsSeen)
      vsen = signal('FAIL', 'node_vsensor_flag', true);
    else if (loadProvesMains && vrms < 10) vsen = signal('FAIL', 'load_at_near_zero_volts', true);
    else if (
      vrms < config.vPowerLossMax &&
      voltageFloor !== null &&
      voltageFloor >= config.vPowerLossMax &&
      vrms < voltageFloor / 2
    ) {
      vsen = signal('FAIL', 'power_and_current_prove_mains', true);
    } else if (vrms < config.vPowerLossMax && zcd === 1 && !loadProvesMains) {
      vsen = signal('UNKNOWN', 'suspect_vrms_zcd_contradiction', true);
    } else vsen = signal('OK', 'plausible', true);
  }

  // zcd_health. Stand-in: a zero-cross reading 0 while mains is measured by a
  // healthy voltage sensor, or proven by a lamp drawing current, is the
  // detector's fault; a 0 with no mains evidence is what a healthy detector
  // shows in a real outage (NM26).
  const zcdFlag = firmwareFlag(observation.zcd_health);
  let zcdHealth;
  if (zcdFlag) zcdHealth = fromFirmware(zcdFlag);
  else if (zcd === null) zcdHealth = signal('UNKNOWN', 'not_reported', true);
  else if (transient) zcdHealth = signal('UNKNOWN', 'supply_transient', true);
  else if (
    zcd === 0 &&
    vsen.state === 'OK' &&
    vrms >= config.vNormalMin &&
    vrms <= config.vNormalMax
  ) {
    zcdHealth = signal('FAIL', 'mains_measured_no_crossing', true);
  } else if (zcd === 0 && loadProvesMains) zcdHealth = signal('FAIL', 'load_proves_mains', true);
  else zcdHealth = signal('OK', 'consistent', true);

  // v5dc_health: the measured rail against DC5V_VALID_MIN/MAX.
  const v5Flag = firmwareFlag(observation.v5dc_health);
  const dc = quality.dc_voltage_valid === false ? null : finite(observation.dc_v);
  const v5dc = v5Flag
    ? fromFirmware(v5Flag)
    : dc === null
      ? signal('UNKNOWN', 'not_reported', true)
      : transient && config.v5dcGateSkipsSupplyTransients
        ? signal('UNKNOWN', 'supply_transient', true)
        : signal(dc >= config.dc5vMin && dc <= config.dc5vMax ? 'OK' : 'FAIL', 'measured', false);

  // Measured active W is valid only with both sensors and a zero-cross the
  // metering may lean on (PWR_ON_ZCD_FAULT: method unverified).
  const powerValid =
    power !== null && vsen.state === 'OK' && isen.state === 'OK' && zcdHealth.state === 'OK';
  return {
    vsen,
    isen,
    zcd: zcdHealth,
    v5dc,
    power_valid: powerValid,
    vrms,
    irms,
    power,
    zcd_signal: zcd,
  };
}

/*
 * relay_triac_health for the applied command. The Signal Contract: ON_CTRL /
 * OFF_CTRL / DIM_CTRL are latched result bits, "a failed command sets the
 * corresponding result bit 0". An all-zero tuple can mean unpopulated bits,
 * so treat it as a provisional failure and require the measured load below
 * to confirm or clear that verdict before raising a node fault.
 *
 * Switching the lamp on (an ON or a DIM command) is the ON bit's alone.
 * Measured 19-22 Oct, commanded ON at night: ON bit 1 lit 99.5-99.8% whatever
 * the DIM / OFF bits (1/1/1 on 3,012 lanterns, 1/0/1 on 244); ON bit 0 lit
 * 2-6% (0/1/1 on 392 lanterns, 0/0/1 on 397); commanded DIM the same. Until
 * 22 Oct only 0/0/1 counted, so 0/1/1 lanterns such as 90C3 (dark every
 * night, 0.14 A: the Node Fault Matrix row 2 "Isen not return 0 value") were
 * graded a lamp fault (R08) rather than a failed switch-on (R17).
 */
export function relayHealthFor(observation = {}, command) {
  const flag = firmwareFlag(observation.relay_triac_health);
  if (flag) return fromFirmware(flag);
  const on = bit(observation.on_ctrl);
  const dim = bit(observation.dim_ctrl);
  const off = bit(observation.off_ctrl);
  if (on === null || dim === null || off === null) {
    return signal('UNKNOWN', 'control_bits_not_reported', true);
  }
  if (command === 'ON' || command === 'DIM') {
    if (on === 0) return signal('FAIL', 'control_bits_on_failed', true);
    return signal('OK', 'control_bits', true);
  }
  if (command === 'OFF') {
    return off === 0
      ? signal('FAIL', 'control_bits_off_failed', true)
      : signal('OK', 'control_bits', true);
  }
  return signal('UNKNOWN', 'no_applied_command', true);
}

/*
 * observed_lamp_state, for the operating state shown: by measured power when it
 * is valid, else by a trusted current with the 0.010-0.100 A deadband (the
 * State Model leaves the deadband indeterminate only with "no other
 * independent evidence"). The rules do not use it: each rule tests its own
 * Rule Matrix row (loadConditions). Measured 20-21 Oct: 1,065 healthy OFF
 * lanterns draw 0.010-0.100 A at about 4 W, so they show OFF but are not R01.
 */
export function observedLampState(signals, suppliedConfig = {}) {
  const config = { ...WORKBOOK_CONFIG, ...suppliedConfig };
  if (signals.power_valid) {
    const dark = config.fieldThresholds
      ? signals.power < config.lampDarkMaxExclusive
      : signals.power <= config.pOffMax;
    return { state: dark ? 'OFF' : 'ON', source: 'power' };
  }
  if (signals.isen.state === 'OK' && signals.irms !== null) {
    // Field: the current band (a dark lamp's driver draws up to ~0.22 A).
    const offMax = config.fieldThresholds ? config.currentDarkMaxExclusive : config.iOffMax;
    const onMin = config.fieldThresholds ? config.currentLitMinExclusive : config.iOnMin;
    if (config.fieldThresholds ? signals.irms < offMax : signals.irms <= offMax)
      return { state: 'OFF', source: 'current' };
    if (signals.irms > onMin) return { state: 'ON', source: 'current' };
    return { state: 'INDETERMINATE', source: 'current_deadband' };
  }
  return { state: 'UNKNOWN', source: 'no_trusted_measurement' };
}

/*
 * Whether a reading can judge the lamp for layers 1-2: told ON or DIM, at a
 * normal voltage, with the zero-cross seeing mains and the voltage, current
 * and power all read. (A power-up or power-cut message cannot either; the
 * caller checks that.) Such a reading is in layer 1, in layer 2, or shows
 * the lamp lit from 20 W.
 */
export function lampJudgedBy(signals = {}, command = null, suppliedConfig = {}) {
  const config = { ...WORKBOOK_CONFIG, ...suppliedConfig };
  const v = signals.vrms ?? null;
  const zeroCross =
    signals.zcd_signal !== null && signals.zcd_signal !== undefined && signals.zcd_signal !== 0;
  return (
    zeroCross &&
    v !== null &&
    (signals.irms ?? null) !== null &&
    (signals.power ?? null) !== null &&
    (command === 'ON' || command === 'DIM') &&
    v >= config.vNormalMin &&
    v <= config.vNormalMax
  );
}

/*
 * The device fault layer a reading falls in (user, 29 Oct), first match wins:
 * 'LANTERN' (lantern fault), 'NODE' (the lamp failed to turn on), 'VSEN' (the
 * voltage sensor failed), or null. `command` is the applied lamp_ctrl
 * (OFF / ON / DIM), null when the reading carries none. Bounds are inclusive.
 */
export function deviceFaultLayerOf(signals = {}, command = null, suppliedConfig = {}) {
  const config = { ...WORKBOOK_CONFIG, ...suppliedConfig };
  const v = signals.vrms ?? null;
  const i = signals.irms ?? null;
  const p = signals.power ?? null;
  const zeroCross =
    signals.zcd_signal !== null && signals.zcd_signal !== undefined && signals.zcd_signal !== 0;
  if (!zeroCross || v === null || i === null || p === null) return null;
  if (lampJudgedBy(signals, command, config)) {
    const currentInWindow =
      !config.lanternFaultChecksCurrent ||
      (i >= config.lanternFaultIrmsMin && i <= config.lanternFaultIrmsMax);
    if (
      p >= config.lanternFaultPowerMin &&
      p < config.lanternFaultPowerMaxExclusive &&
      currentInWindow
    )
      return 'LANTERN';
    // Under the band's bottom (2 W) at any current is a normal OFF -- and, only
    // while lanternFaultChecksCurrent is on, the band's power at a current
    // outside 0.04-0.2 A too (user, 5 Nov; the current is ignored since
    // 12 Nov). No 'NODE' layer since 6 Nov: R17 is not raised.
    if (p >= 0 && p < config.lanternFaultPowerMaxExclusive) return 'OFF';
  }
  if (v === 0 && i >= 0 && p === 0) return 'VSEN';
  return null;
}

function localHour(value, config) {
  const ms = new Date(value).getTime();
  if (!Number.isFinite(ms)) return null;
  const shifted = new Date(ms + config.malaysiaUtcOffsetMinutes * 60_000);
  return shifted.getUTCHours() + shifted.getUTCMinutes() / 60 + shifted.getUTCSeconds() / 3600;
}

function qualityFor(observation, config, now) {
  const errors = Array.isArray(observation?.parse_errors) ? observation.parse_errors : [];
  const missingZcdOnly =
    errors.length > 0 && errors.every((error) => error === 'missing_or_invalid:zcd');
  if (!observation?.parse_ok && !missingZcdOnly)
    return { status: 'INVALID', reason: 'parse_error', classifiable: false };
  // A failed voltage sensor leaves Vrms and W blank (NM06-NM08): only a
  // reading with no measurement at all is incomplete.
  if (['vrms', 'irms', 'power_w'].every((key) => finite(observation[key]) === null)) {
    return { status: 'INVALID', reason: 'data_incomplete', classifiable: false };
  }
  const observedMs = new Date(observation.source_timestamp || 0).getTime();
  const nowMs = new Date(now).getTime();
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

function insideEnvelope(signals, envelope) {
  if (!envelope || envelope.approved !== true || signals.power === null || signals.irms === null)
    return null;
  const powerOk =
    (envelope.power_min_w == null || signals.power >= envelope.power_min_w) &&
    (envelope.power_max_w == null || signals.power <= envelope.power_max_w);
  const currentOk =
    (envelope.current_min_a == null || signals.irms >= envelope.current_min_a) &&
    (envelope.current_max_a == null || signals.irms <= envelope.current_max_a);
  return powerOk && currentOk;
}

const isTrue = (value) =>
  value === true ||
  value === 1 ||
  ['true', '1', 'yes', 'active', 'detected'].includes(
    String(value ?? '')
      .trim()
      .toLowerCase(),
  );

/*
 * One reading through the Decision Flow. Returns V2's decision shape --
 * primary_rule_id, candidates, secondary_faults, quality, evidence -- plus
 * the workbook's own: outcome, operating_state, device_health, the signal
 * map and whether the primary rests on a stand-in (`inferred`).
 */
export function classifyStreetlightWorkbook(observation = {}, context = {}, suppliedConfig = {}) {
  const config = { ...WORKBOOK_CONFIG, ...suppliedConfig };
  const now = context.now ?? new Date();
  const asOf = evaluationClock(observation, now);
  const quality = qualityFor(observation, config, now);
  const commandResult = context.command_result || {};
  // Step 00 / Signal Contract lamp_ctrl: the command "actually delivered /
  // applied" is the node's own lamp_ctrl register, whatever the caller
  // expected; a timetable expectation alone is not an applied command.
  const reported = lampCtrlState(observation.lamp_ctrl);
  const command =
    reported !== null
      ? ['OFF', 'ON', 'DIM'][reported]
      : String(commandResult.effective_command || 'UNKNOWN').toUpperCase();
  const commandApplied =
    reported !== null ||
    ['raw_lamp_ctrl', 'compact_lamp_ctrl'].includes(commandResult.source) ||
    context.command_applied === true;
  const base = {
    engine_version: WORKBOOK_ENGINE_VERSION,
    config_version: config.version,
    evaluated_at: iso(now),
    as_of: iso(asOf),
    source_timestamp: observation.source_timestamp ?? null,
    received_at: observation.received_at ?? null,
    node_id: observation.node_id ?? null,
    data_source: observation.data_source ?? null,
    quality,
    effective_command: command,
    command_applied: commandApplied,
    command_evidence:
      reported !== null
        ? {
            effective_command: command,
            source: 'raw_lamp_ctrl',
            deterministic: true,
            evidence: { lamp_ctrl: reported },
          }
        : commandResult,
    ack_code: observation.ack_code_label ?? null,
    gps_timefix: finite(observation.gps_timefix),
    // Carried for the rest of the system as V2 carried them, never read by a
    // rule: ctrl_mode for the map's OFF breakdown, pf as telemetry only
    // (Signal Contract), and the reading's provenance.
    ctrl_mode: finite(observation.ctrl_mode),
    pf: finite(observation.pf),
    normalizer_version: observation.schema_version ?? null,
    telemetry_22_verified: observation.telemetry_22_verified ?? null,
    parse_errors: Array.isArray(observation.parse_errors) ? observation.parse_errors : [],
    source_context: observation.source_context ?? null,
    thresholds: {
      voltage_loss_max_exclusive: config.vPowerLossMax,
      voltage_normal_min: config.vNormalMin,
      voltage_normal_max: config.vNormalMax,
      power_off_max: config.pOffMax,
      current_off_max: config.iOffMax,
      current_on_min: config.iOnMin,
      field_thresholds: config.fieldThresholds === true,
      lamp_dark_max_exclusive: config.fieldThresholds ? config.lampDarkMaxExclusive : null,
    },
  };
  const held = (outcome, extra = {}) => ({
    ...base,
    status: 'HELD',
    outcome,
    primary_rule_id: null,
    candidate_rule_id: null,
    operating_state: 'UNKNOWN',
    device_health: null,
    severity: null,
    priority: null,
    candidates: [],
    secondary_faults: [],
    inferred: false,
    ...extra,
  });

  // Step 00: stale or unreadable -- a command ACK or a stale heartbeat is not
  // a load observation.
  if (!quality.classifiable) return held('NO_CONFIRMED_LAMP_STATE');

  const signals = deriveSignalHealth(observation, { ...context, as_of: asOf }, config);
  // Parameters CTRL_SETTLE_S: "wait for output settle before comparing
  // command and physical feedback". A power-up (E1) or power-cut (E2) message
  // is sent while the supply comes or goes, the node just booted or dying: no
  // control verdict is drawn from it (V2 never did; the workbook port lost it).
  // 22 Oct: 81 of 112 R18s in 7 days were raised on such messages, mostly at
  // the feeder's 18:57-19:00 switch-on (6AA9: 13 W of standby read as lit).
  const supplyTransient = isSupplyTransientAck(observation);
  // Device fault layers (user, 29 Oct): "don't check for control path" -- the
  // result bits judge nothing, so R17 / R18 / R20 / R21 / R22 never rest on them.
  const layered = config.deviceFaultLayers === true;
  let relay = layered
    ? signal('UNKNOWN', 'control_path_not_checked', true)
    : supplyTransient
      ? signal('UNKNOWN', 'supply_transient', true)
      : relayHealthFor(observation, commandApplied ? command : null);
  const observed = observedLampState(signals, config);
  const evidence = {
    vrms: signals.vrms,
    irms: signals.irms,
    power_w: signals.power,
    zcd: signals.zcd_signal,
    effective_command: command,
    observed_lamp_state: observed.state,
    observed_by: observed.source,
  };
  const loadEvidence = (flags) => Object.assign(evidence, flags);
  const signalMap = {
    vsen: signals.vsen,
    isen: signals.isen,
    zcd: signals.zcd,
    v5dc: signals.v5dc,
    relay,
    power_valid: signals.power_valid,
  };

  // Step 01: a 5 V rail outside its envelope is outside every matrix row.
  if (signals.v5dc.state === 'FAIL') {
    return held('UNMAPPED_REVIEW', {
      signals: signalMap,
      evidence: { ...evidence, dc_v: finite(observation.dc_v) },
    });
  }

  const candidates = [];
  const add = (ruleId, extra = {}, uses = []) => {
    const rule = WORKBOOK_RULE_CATALOG[ruleId];
    const inferred = uses.some((name) => signalMap[name]?.inferred);
    candidates.push({
      rule_id: ruleId,
      rule_label: rule.label,
      rule_category: rule.category,
      health_status: rule.health,
      device_health: rule.device_health,
      fault_code: rule.health === 'NORMAL' ? null : rule.label,
      fault_domain: rule.domain,
      severity: rule.severity,
      priority: rule.priority,
      inferred,
      evidence: {
        ...evidence,
        ...extra,
        signals_used: uses.map(
          (name) => `${name}:${signalMap[name]?.state}:${signalMap[name]?.source}`,
        ),
      },
    });
  };
  const { vsen, isen, zcd } = signals;
  const vrms = signals.vrms;
  /*
   * The Rule Matrix's electrical columns, row by row: a trusted current always,
   * and the power as well "only when measurement valid".
   *   R01 / R17  Irms <= 0.010 A, Pwr <= 10 W
   *   R02 / R04 / R18  Irms > 0.100 A, Pwr > 10 W
   *   R08  Irms below the 0.100 A ON threshold, Pwr < 10 W  (T10: 0.02 A, 2 W)
   */
  const currentTrusted = isen.state === 'OK' && signals.irms !== null;
  const powerOr = (test) => !signals.power_valid || test(signals.power);
  const field = config.fieldThresholds === true;
  const watts = signals.power;
  // Field thresholds (user, 21-22 Oct: "15-20 W for fault, 1 to raise 1 to
  // clear"): ONE band for every lamp-state test -- under 15 W is dark, over
  // 20 W is lit, 15-20 W is neither. A powered driver with its lamp dark draws
  // 0.08-0.22 A at 10-14 W, which the rows' 10 W / 0.100 A call lit: in the 3
  // days to 22 Oct, 31 of 81 R18s were raised on such a dark reading.
  // Lit while commanded OFF (R04, R18): rows over 0.100 A and 10 W; field over 20 W.
  // By the current, when the power is not trusted: the field band in amps.
  const currentLit = currentTrusted && signals.irms > config.currentLitMinExclusive;
  const currentDark = currentTrusted && signals.irms < config.currentDarkMaxExclusive;
  const loadOn = field
    ? signals.power_valid
      ? watts > config.lampClearMinExclusive
      : currentLit
    : currentTrusted && signals.irms > config.iOnMin && powerOr((w) => w > config.pOffMax);
  // Dark while commanded OFF (R01, and what clears R04 / R18): the rows' 0.010 A,
  // or with field thresholds under 15 W.
  const loadOff = field
    ? signals.power_valid
      ? watts < config.lampDarkMaxExclusive
      : currentDark
    : currentTrusted && signals.irms <= config.iOffMax && powerOr((w) => w <= config.pOffMax);
  // Dark while commanded ON: R08 (rows: under 0.100 A and 10 W) and R17
  // (rows: the R01 bounds); field: under 15 W, by the current when power is
  // not valid.
  const darkField = signals.power_valid ? watts < config.lampDarkMaxExclusive : currentDark;
  const loadLow = field
    ? darkField
    : currentTrusted && signals.irms < config.iOnMin && powerOr((w) => w < config.pOffMax);
  const loadStuckOff = field ? darkField : loadOff;
  // Lit while commanded ON (R02): rows over 0.100 A and 10 W; field from 15 W.
  const loadLit = field
    ? signals.power_valid
      ? watts >= config.lampDarkMaxExclusive
      : currentTrusted && signals.irms >= config.currentDarkMaxExclusive
    : loadOn;
  // What clears a lamp or stuck-OFF fault: the R02 row, or above 20 W.
  const litForRecovery = field
    ? signals.power_valid && watts > config.lampClearMinExclusive
    : loadOn;
  loadEvidence({ load_on: loadOn, load_off: loadOff, lit_for_recovery: litForRecovery });
  // The device fault layers judge and clear on the reading's own numbers,
  // without the sensor-health gates above.
  // The node's vsensor bit reading 1 (OK) overrules layer 3 (user, 29 Oct),
  // and layer 3 is judged in lit hours only (user, 29 Oct): at the morning
  // switch-off a node reports 0 V with the zero-cross still 1 and the bit 0
  // for seconds to minutes (9710, 29 Oct 07:06 E4, then E2), which raised 169
  // voltage sensor faults outside lit hours from 21 to 29 Oct. The same test
  // as a scheduled supply off (step 03): the lantern's timetable says OFF.
  const vsensorBit = bit(observation.vsensor);
  const layerFound = layered
    ? deviceFaultLayerOf(signals, commandApplied ? command : null, config)
    : null;
  const faultLayer =
    layerFound === 'VSEN' && (vsensorBit === 1 || context.expected_on === false)
      ? null
      : layerFound;
  if (layered) {
    loadEvidence({
      device_fault_layer: faultLayer,
      vsensor: vsensorBit,
      // This reading decides the lamp faults (recoveryProven): told ON or DIM,
      // judgeable, and not a power-up / power-cut message.
      lamp_judged:
        !supplyTransient && lampJudgedBy(signals, commandApplied ? command : null, config),
      // From 50 W the lamp is lit enough for its fault to clear (user, 18 Nov;
      // 21 W from 11 Nov, 20 W from 5 Nov). With no power, by the current.
      lamp_seen_lit:
        watts !== null
          ? watts >= config.lanternFaultClearPowerMin
          : signals.irms !== null && signals.irms > config.currentLitMinExclusive,
      // A judging reading at 21 to under 50 W: too bright for a fault, not
      // bright enough to clear one -- an open lantern fault is held, monitored.
      lamp_monitoring:
        watts !== null &&
        watts >= config.lanternFaultPowerMaxExclusive &&
        watts < config.lanternFaultClearPowerMin &&
        !supplyTransient &&
        lampJudgedBy(signals, commandApplied ? command : null, config),
    });
  }
  // The control path is the first layer (user, 26 Oct, on the S-Protocol:
  // ON / OFF Ctrl 0 = Fail, 1 = OK): with the field settings a result bit
  // reading Fail is a failed command whatever the lamp shows -- told ON with
  // the ON bit 0 is R17, told OFF with the OFF bit 0 is R18 -- and only a bit
  // reading OK lets the lamp be judged. Until 26 Oct a lit lamp after ON, or a
  // dark one after OFF, overruled the bit, so a node reporting 0/0/0 while its
  // lamp obeyed read as normal (7D68, 23 Oct, 193 W). The workbook as written
  // (its acceptance tests) still needs the lamp to confirm (NM24).
  const bitsFirst = field;
  if (
    !bitsFirst &&
    relay.state === 'FAIL' &&
    relay.source === 'control_bits_on_failed' &&
    loadLit
  ) {
    relay = signal('OK', 'load_confirms_switch_on', true);
    signalMap.relay = relay;
  }
  if (
    !bitsFirst &&
    relay.state === 'FAIL' &&
    relay.source === 'control_bits_off_failed' &&
    loadOff
  ) {
    relay = signal('OK', 'load_confirms_switch_off', true);
    signalMap.relay = relay;
  }
  const healthyVoltage =
    vsen.state === 'OK' && vrms >= config.vNormalMin && vrms <= config.vNormalMax;
  const hour = localHour(asOf, config);

  // Step 03: independently proven mains loss.
  const measuredLoss =
    vsen.state === 'OK' &&
    vrms !== null &&
    vrms < config.vPowerLossMax &&
    zcd.state === 'OK' &&
    signals.zcd_signal === 0;
  const ackedLoss =
    config.powerCutAckIsMainsLoss &&
    (isExplicitPowerCutAck(observation.ack_code_label) ||
      isExplicitPowerCutAck(observation.ack_code_raw));
  let powerAbsent = false;
  if (measuredLoss || ackedLoss) {
    if (!config.scheduledSupplyOffIsPowerLoss && context.expected_on === false) {
      add('R01', { scheduled_supply_off: true }, ['vsen', 'zcd']);
    } else {
      powerAbsent = true;
      add(
        'R12',
        { by: measuredLoss ? 'measured' : 'node_power_cut_ack' },
        measuredLoss ? ['vsen', 'zcd'] : [],
      );
      if (!measuredLoss) candidates[candidates.length - 1].inferred = true;
    }
  }

  if (!powerAbsent) {
    // Steps 04-05: the current sensor itself failed.
    if (relay.state === 'FAIL' && isen.state === 'FAIL') {
      add('R20', {}, ['relay', 'isen']);
      add('R16', { cause_of: 'R20' }, ['isen']);
    } else if (isen.state === 'FAIL') add('R16', {}, ['isen']);

    // Steps 06-07: a failed control, on the node's own result bit. The bit is
    // the first layer, so a current sensor not yet proven (UNKNOWN) does not
    // hold it back; a failed one is R20 above.
    // When the lamp did what it was told anyway, only the bit reports the
    // failure: Node Degraded (R21 / R22, user 27 Oct), not a fault.
    if (
      commandApplied &&
      relay.state === 'FAIL' &&
      (bitsFirst ? isen.state !== 'FAIL' : isen.state === 'OK')
    ) {
      if (command === 'ON') {
        if (bitsFirst && loadLit === true) add('R21', { lamp_lit: true }, ['relay', 'isen']);
        else if (bitsFirst || loadStuckOff)
          add('R17', { lamp_lit: loadLit === true }, ['relay', 'isen']);
      }
      if (command === 'OFF') {
        if (bitsFirst && loadOff === true && loadOn !== true)
          add('R22', { lamp_lit: false }, ['relay', 'isen']);
        else if (bitsFirst || loadOn) add('R18', { lamp_lit: loadOn === true }, ['relay', 'isen']);
      }
    }

    // Steps 08-10: sensor faults, each with a trusted current sensor. With the
    // device fault layers the voltage sensor's fault is layer 3 alone.
    if (isen.state === 'OK') {
      if (vsen.state === 'FAIL' && zcd.state === 'FAIL') add('R19', {}, ['vsen', 'zcd', 'isen']);
      else if (vsen.state === 'FAIL' && !layered) add('R05', {}, ['vsen', 'isen']);
      else if (zcd.state === 'FAIL' && vsen.state === 'OK') add('R07', {}, ['zcd', 'vsen', 'isen']);
    }

    if (layered) {
      // Device fault layers 1-3 (WORKBOOK_CONFIG.deviceFaultLayers). Not on a
      // power-up / power-cut message: the supply is still coming or going.
      if (!supplyTransient && faultLayer === 'LANTERN') add(command === 'DIM' ? 'R09' : 'R08');
      if (!supplyTransient && faultLayer === 'VSEN')
        add('R05', { reason: 'voltage_sensor_failed' });
      // Told ON / DIM at a lantern fault's voltage but under the band's power
      // (or, while the current is checked, outside 0.04-0.2 A): a normal OFF.
      // The reason keeps its 5 Nov name. Its R01 keeps the normal rows
      // (R02 / R03) out below, and as the newest reading it ends a lamp fault.
      if (!supplyTransient && faultLayer === 'OFF') add('R01', { reason: 'outside_fault_current' });
    } else {
      // Step 11: the lamp or driver, once sensors and actuator are ruled out.
      const actuatorProven = relay.state === 'OK';
      if (
        commandApplied &&
        command === 'ON' &&
        actuatorProven &&
        isen.state === 'OK' &&
        healthyVoltage &&
        zcd.state !== 'FAIL' &&
        loadLow
      ) {
        add('R08', {}, ['relay', 'isen', 'vsen']);
      }
      // Step 12: only against a characterised DIM envelope (none is set yet).
      const dimInside = insideEnvelope(signals, context.dim_envelope);
      if (
        commandApplied &&
        command === 'DIM' &&
        actuatorProven &&
        healthyVoltage &&
        dimInside === false
      ) {
        add('R09', {}, ['relay', 'isen', 'vsen']);
      }
    }
    // Step 13: day burner, actuator failure not proven. 08:00-08:59 is a
    // candidate only; the lifecycle asserts from 09:00 (recoveryProven ends
    // it at 18:00).
    if (
      commandApplied &&
      command === 'OFF' &&
      loadOn &&
      relay.state !== 'FAIL' &&
      !supplyTransient &&
      hour !== null &&
      hour >= config.dayBurnerCandidateHour &&
      hour < config.dayBurnerEndHour
    ) {
      add('R04', { candidate_window: hour < config.dayBurnerStartHour }, ['isen']);
    }
    // Daylight overlay on a stuck-ON control (step 07, NM04).
    if (
      candidates.some((c) => c.rule_id === 'R18') &&
      hour !== null &&
      hour >= config.dayBurnerStartHour &&
      hour < config.dayBurnerEndHour &&
      !candidates.some((c) => c.rule_id === 'R04')
    ) {
      add('R04', { overlay_of: 'R18' }, ['isen']);
    }
    // Step 15: supply faults from a measured, valid voltage only.
    if (vsen.state === 'OK' && vrms >= config.vPowerLossMax && vrms < config.vNormalMin)
      add('R10', {}, ['vsen']);
    if (vsen.state === 'OK' && vrms > config.vNormalMax) add('R11', {}, ['vsen']);
  }

  // Step 15: independent GPS, asset and power-quality faults.
  if (finite(observation.gps_timefix) === 0 && (!config.gpsFaultRequiresDim || command === 'DIM')) {
    add('R06', { gps_timefix: 0 });
  }
  const asset = context.asset_evidence;
  if (
    asset?.approved === true &&
    (isTrue(asset.impact) || isTrue(asset.free_fall) || isTrue(asset.pole_leaning))
  ) {
    add('R14', { ...asset });
    if (isTrue(asset.impact) && isTrue(asset.free_fall) && isTrue(asset.pole_leaning)) {
      const r14 = candidates[candidates.length - 1];
      r14.severity = 'critical';
      r14.evidence.critical_combination = true;
    }
  }
  if (context.flicker_evidence?.approved === true && context.flicker_evidence?.triggered === true) {
    add('R15', { ...context.flicker_evidence });
  }

  // Step 14: normal, only with no incident and every gate passed.
  const faults = candidates.filter((c) => c.health_status !== 'NORMAL');
  const blocking = faults.filter((c) => !['R06', 'R14'].includes(c.rule_id));
  if (
    !blocking.length &&
    !powerAbsent &&
    commandApplied &&
    healthyVoltage &&
    isen.state === 'OK' &&
    zcd.state === 'OK' &&
    relay.state !== 'FAIL' &&
    !candidates.some((c) => c.rule_id === 'R01')
  ) {
    if (command === 'OFF' && loadOff) add('R01', {}, ['vsen', 'isen', 'zcd']);
    const rated = finite(context.rated_power_w);
    if (
      command === 'ON' &&
      loadLit &&
      (rated === null || !signals.power_valid || signals.power <= rated)
    ) {
      add('R02', {}, ['vsen', 'isen', 'zcd']);
    }
    if (command === 'DIM' && dimInsideOf(signals, context) === true)
      add('R03', {}, ['vsen', 'isen', 'zcd']);
  }

  // Coexistence policy: a present rule drops the ones it supersedes.
  const present = new Set(candidates.map((c) => c.rule_id));
  const superseded = new Set();
  for (const id of present)
    for (const other of WORKBOOK_SUPERSEDES[id] || [])
      if (present.has(other)) superseded.add(other);
  const kept = candidates.filter((c) => !superseded.has(c.rule_id));
  kept.sort((a, b) => a.priority - b.priority || a.rule_id.localeCompare(b.rule_id));
  const primary = kept[0] ?? null;

  // A matched normal state verifies the actuator (contract: "verified
  // command execution").
  const relayShown =
    relay.state === 'UNKNOWN' && primary && ['R01', 'R02', 'R03'].includes(primary.rule_id)
      ? signal('OK', 'outcome_matches_command', true)
      : relay;
  const fixed = primary ? WORKBOOK_RULE_CATALOG[primary.rule_id].operating_state : null;
  const seen = observed.state === 'ON' && command === 'DIM' ? 'DIM' : observed.state;
  const operatingState =
    primary?.rule_id === 'R01' && primary.evidence?.reason === 'outside_fault_current'
      ? 'OFF'
      : fixed || (['ON', 'OFF', 'DIM'].includes(seen) && relay.state !== 'FAIL' ? seen : 'UNKNOWN');
  return {
    ...base,
    status: primary ? 'CANDIDATE' : 'HELD',
    outcome: primary ? primary.rule_label : 'NO_CONFIRMED_LAMP_STATE',
    primary_rule_id: primary?.rule_id ?? null,
    candidate_rule_id: primary?.rule_id ?? null,
    rule_label: primary?.rule_label ?? null,
    rule_category: primary?.rule_category ?? null,
    health_status: primary?.health_status ?? 'UNKNOWN',
    device_health: primary?.device_health ?? null,
    fault_code: primary?.fault_code ?? null,
    fault_domain: primary?.fault_domain ?? null,
    severity: primary?.severity ?? null,
    priority: primary?.priority ?? null,
    operating_state: operatingState,
    inferred: primary?.inferred === true,
    evidence: primary?.evidence ?? evidence,
    candidates: kept,
    secondary_faults: kept.slice(1).filter((c) => c.health_status !== 'NORMAL'),
    superseded_faults: [...superseded],
    signals: { ...signalMap, relay: relayShown },
  };
}

function dimInsideOf(signals, context) {
  return insideEnvelope(signals, context.dim_envelope);
}

/*
 * Whether a reading proves a fault has recovered -- the Rule Matrix's Clear
 * column. A reading that neither names the fault nor proves its recovery
 * holds it: an unmatched reading is not evidence of health.
 */
export function recoveryProven(ruleId, decision = {}, suppliedConfig = {}) {
  const config = { ...WORKBOOK_CONFIG, ...suppliedConfig };
  const s = decision.signals || {};
  const ok = (name) => s[name]?.state === 'OK';
  const ev = decision.evidence || {};
  const named = new Set((decision.candidates || []).map((c) => c.rule_id));
  const observed = ev.observed_lamp_state;
  const command = decision.effective_command;
  const vrms = finite(ev.vrms);
  if (config.deviceFaultLayers === true) {
    switch (ruleId) {
      // Layers 1-2: the newest reading that can judge the lamp decides -- the
      // fault stays only if that reading names it again (user, 4 Nov). One
      // that cannot judge it (told OFF, a power-up or power-cut message, no
      // zero-cross, the voltage out of range) leaves it as the last one did,
      // unless it shows the lamp lit from 50 W. One at 21 to under 50 W holds
      // it too, monitored (user, 18 Nov).
      case 'R08':
      case 'R09':
      case 'R17':
        return (
          ev.lamp_seen_lit === true ||
          (ev.lamp_judged === true && !named.has(ruleId) && ev.lamp_monitoring !== true)
        );
      // Layer 3: the sensor reads a voltage again, or the node's vsensor bit
      // reads OK -- on any reading, a power-cut message included.
      case 'R05':
        return (vrms !== null && vrms > 0) || ev.vsensor === 1;
      // The control path is not checked: nothing can hold these up.
      case 'R18':
      case 'R20':
      case 'R21':
      case 'R22':
        return true;
      default:
        break;
    }
  }
  switch (ruleId) {
    case 'R04': {
      const hour = localHour(decision.as_of, config);
      return (
        observed === 'OFF' ||
        (hour !== null && (hour >= config.dayBurnerEndHour || hour < config.dayBurnerCandidateHour))
      );
    }
    case 'R05':
      return ok('vsen');
    case 'R06':
      return finite(decision.gps_timefix ?? ev.gps_timefix) !== 0 && !named.has('R06');
    case 'R07':
      return ok('zcd');
    case 'R08':
      return named.has('R02') && ev.lit_for_recovery === true;
    case 'R09':
      return named.has('R03');
    case 'R10':
      return ok('vsen') && vrms !== null && vrms > config.vLowClear;
    case 'R11':
      return ok('vsen') && vrms !== null && vrms < config.vHighClear;
    case 'R12':
      return (
        !named.has('R12') &&
        ((ok('vsen') && vrms !== null && vrms >= config.vPowerLossMax) ||
          String(decision.ack_code || '').toUpperCase() === 'E1' ||
          (ok('isen') && finite(ev.irms) !== null && finite(ev.irms) >= config.iOnMin))
      );
    case 'R14':
      return !named.has('R14');
    case 'R15':
      return !named.has('R15');
    case 'R16':
      return ok('isen') && s.isen?.source === 'firmware';
    // A lamp that did what it was told ends the "held off" / "won't switch
    // off" fault even while the bit still reads Fail (it is R21 / R22 then),
    // and a lamp that really did not ends the Node Degraded warning.
    case 'R17':
      return (command === 'ON' && ok('relay') && ev.lit_for_recovery === true) || named.has('R21');
    case 'R18':
      return (
        (command === 'OFF' && ok('relay') && (ev.load_off === true || observed === 'OFF')) ||
        named.has('R22')
      );
    case 'R19':
      return ok('vsen') && ok('zcd');
    case 'R20':
      return ok('relay') && ok('isen');
    case 'R21':
      return (command === 'ON' && ok('relay')) || named.has('R17');
    case 'R22':
      return (command === 'OFF' && ok('relay')) || named.has('R18');
    default:
      return false;
  }
}

// Readings to raise / clear a rule: the field setting, else the workbook's.
const readingsFor = (ruleId, kind, config) =>
  Number.isFinite(config.readingsToRaiseAndClear) && config.readingsToRaiseAndClear > 0
    ? config.readingsToRaiseAndClear
    : (WORKBOOK_LIFECYCLE[ruleId]?.[kind] ?? 1);

const byPriority = (a, b) =>
  WORKBOOK_RULE_CATALOG[a].priority - WORKBOOK_RULE_CATALOG[b].priority || a.localeCompare(b);

/*
 * Every fault keeps its own latch, so coexisting faults survive (Signal
 * Contract: "one primary incident, retain coexisting faults"); the primary is
 * the highest-priority active one. `transitions` lists what this reading
 * changed, for the event log.
 */
export function reduceWorkbookLifecycle(current = {}, decision = {}, suppliedConfig = {}) {
  const config = { ...WORKBOOK_CONFIG, ...suppliedConfig };
  const observedMs = new Date(decision.source_timestamp || 0).getTime();
  const previousMs = new Date(current.last_source_timestamp || 0).getTime();
  if (Number.isFinite(previousMs) && Number.isFinite(observedMs) && observedMs < previousMs) {
    return { ...current, action: 'out_of_order_held', transitions: [] };
  }
  if (Number.isFinite(previousMs) && observedMs === previousMs) {
    const newer =
      new Date(decision.received_at || 0).getTime() >
      new Date(current.last_received_at || 0).getTime();
    if (!newer) return { ...current, action: 'duplicate_held', transitions: [] };
  }
  const stamp = {
    last_source_timestamp: decision.source_timestamp ?? current.last_source_timestamp ?? null,
    last_received_at: decision.received_at ?? current.last_received_at ?? null,
    last_evaluated_at: decision.evaluated_at ?? null,
  };
  if (!decision.quality?.classifiable || decision.outcome === 'UNMAPPED_REVIEW') {
    return { ...current, ...stamp, action: 'quality_held', transitions: [] };
  }

  const rules = Object.fromEntries(
    Object.entries(current.rules || {}).map(([id, value]) => [id, { ...value }]),
  );
  const transitions = [];
  const named = new Set(
    (decision.candidates || []).filter((c) => c.health_status !== 'NORMAL').map((c) => c.rule_id),
  );
  const hour = localHour(decision.as_of, config);

  for (const id of named) {
    const latch = rules[id] || { status: 'CANDIDATE', candidate_count: 0, clear_count: 0 };
    if (latch.status === 'ACTIVE') {
      latch.clear_count = 0;
      rules[id] = latch;
      continue;
    }
    latch.candidate_count += 1;
    // R04 is a candidate only from 08:00; it asserts in 09:00-17:59.
    const mayAssert =
      id !== 'R04' ||
      (hour !== null && hour >= config.dayBurnerStartHour && hour < config.dayBurnerEndHour);
    if (latch.candidate_count >= readingsFor(id, 'assert', config) && mayAssert) {
      Object.assign(latch, {
        status: 'ACTIVE',
        candidate_count: 0,
        clear_count: 0,
        first_active_at: decision.as_of ?? null,
      });
      transitions.push({ rule_id: id, transition: 'ACTIVATED' });
    }
    rules[id] = latch;
  }
  for (const id of Object.keys(rules)) {
    if (named.has(id)) continue;
    const latch = rules[id];
    if (latch.status !== 'ACTIVE') {
      // A run of candidate readings is broken by a reading without it.
      delete rules[id];
      continue;
    }
    if (recoveryProven(id, decision, config)) {
      latch.clear_count += 1;
      if (latch.clear_count >= readingsFor(id, 'clear', config)) {
        delete rules[id];
        transitions.push({ rule_id: id, transition: 'RESOLVED' });
      }
    }
  }
  // While a rule is active the ones it supersedes stay down -- ended if
  // active, and never counted towards asserting (a lantern whose control bits
  // flicker reading by reading would otherwise hold R17 and R08 at once).
  for (const id of Object.keys(rules)) {
    if (rules[id]?.status !== 'ACTIVE') continue;
    for (const other of WORKBOOK_SUPERSEDES[id] || []) {
      if (!rules[other]) continue;
      if (rules[other].status === 'ACTIVE')
        transitions.push({ rule_id: other, transition: 'SUPERSEDED', by: id });
      delete rules[other];
    }
  }

  const active = Object.keys(rules)
    .filter((id) => rules[id].status === 'ACTIVE')
    .sort(byPriority);
  const primary = active[0] ?? null;
  const normal = (decision.candidates || []).some((c) => c.health_status === 'NORMAL');
  return {
    ...stamp,
    rules,
    active_rule_id: primary,
    secondary_rule_ids: active.slice(1),
    status: primary
      ? 'ACTIVE'
      : Object.keys(rules).length
        ? 'CANDIDATE'
        : normal
          ? 'NORMAL'
          : 'UNKNOWN',
    operating_state: decision.operating_state ?? null,
    rule_version: decision.engine_version,
    latest_decision: decision,
    action: transitions.length
      ? transitions.map((t) => t.transition.toLowerCase()).join(',')
      : 'counted',
    transitions,
  };
}

// R13 is the V2 correlation: 70% of eligible nodes with a confirmed R12,
// at least 3, within the window (BLACKOUT_NODE_RATIO, BLACKOUT_WINDOW_S).
export const correlateAreaBlackoutWorkbook = correlateAreaBlackoutV2;
