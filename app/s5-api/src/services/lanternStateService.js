/*
 * Schedule-Triggered Backend State Transition (2026-10-14).
 *
 * Each lantern keeps two independent states (models/LanternState.js):
 *
 *   Health     GOOD / FAULTY -- the rule engine's verdict, with its own
 *              hysteresis (streetlightRuleEngineV2.reduceRuleLifecycle:
 *              raise on 1 reading, clear on 1, lamp fault 15 W / 20 W,
 *              voltage 206/211 V and 260/255 V). A schedule never touches it.
 *              It reads UNKNOWN once its last validation is older than
 *              HEALTH_FRESH_MS.
 *   Operating  ON / OFF / UNKNOWN -- whether the lantern is switched on. It
 *              changes two ways, and every state says which:
 *                Heartbeat-driven   a new reading (TELEMETRY, confirmed)
 *                Backend-initiated  the lantern's own lit cycle starting or
 *                                   ending, from its timetable (SCHEDULE,
 *                                   inferred until a heartbeat reconciles it)
 *
 * At the start of the cycle the lantern is restored from its last validated
 * telemetry and fault status, without waiting for a heartbeat: ON (FAULTY to
 * the display when its health is FAULTY), or OFF when nothing validated it
 * within INFERENCE_FRESH_MS before the switch-on (30 min: a reading from the
 * previous cycle does not count). A lantern with no valid reading for 48 h is
 * UNKNOWN to the display whatever its operating state (resolveDisplayState).
 * At the end of the cycle ON goes to OFF; the fault stays open.
 *
 * The display state (ON / OFF / FAULTY / UNKNOWN, plus LIFECYCLE for a lantern
 * under a field report) is resolved from the two by resolveDisplayState.
 *
 * Two safeguards from the specification:
 *   - health is kept but not assumed fresh (health_validated_at);
 *   - a late heartbeat cannot reverse a newer transition: readings are
 *     ordered by device time and message counter, and a reading taken before
 *     a schedule boundary already applied does not undo it.
 */
import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import LanternState from '../models/LanternState.js';
import { isVoltageSensorFailed } from './streetlightRuleEngine.js';
import LanternStateTransition from '../models/LanternStateTransition.js';
import {
  DEFAULT_SWITCH_OFF_MINUTE,
  DEFAULT_SWITCH_ON_MINUTE,
  resolveSwitchWindow,
} from './nodeSwitchWindowService.js';
import { currentNewlyInstalledDays } from './assetLifecycleSettingsService.js';
import { isAheadOfClock } from '../utils/deviceClock.js';
import { isLitByCurrent, isLitByPower } from './engineLampBand.js';
import { holdsLead } from '../runtime/leadership.js';

export const MAINS_MIN_VRMS = 120;
// Health older than this is UNKNOWN to the display (the map's retention).
export const HEALTH_FRESH_MS = 48 * 60 * 60 * 1000;
// A cycle start sets ON (not yet confirmed) from a valid heartbeat or E1
// within this long before the lantern's own switch-on: 18:00-19:00 for a
// 19:00 timetable (user rules 2026-10-16). Without one it is OFF until its
// first heartbeat (user rule 2026-10-30). It used to take the state it ended
// its previous lit cycle in: on 29 Oct that set 1,757 lanterns ON at 19:00
// with nothing heard since the morning, and 988 of them never reported and
// went OFF at 19:30. An ON no heartbeat confirms by SWITCH_ON_CONFIRM_MS
// turns OFF, together with its card label and every map layer (they all read
// the stored state).
export const INFERENCE_FRESH_MS =
  Math.max(1, Number(process.env.SWITCH_ON_EVIDENCE_MINUTES) || 60) * 60 * 1000;
// A timetable switch-on is not yet confirmed until the lantern's own first
// heartbeat after it. One no heartbeat has confirmed within this long of its
// switch-on (19:30 for 19:00) becomes OFF (user rules 2026-10-16: "after 30
// minutes, which is 7.30, no new heartbeat to confirm, then we make it OFF";
// UNKNOWN is only a lantern with no heartbeat for over 48 hours). Heard at
// 18:45, it may still have lost its supply at 19:00. On 15 Oct 1,119 of
// 1,224 such lanterns reported by 19:30.
export const SWITCH_ON_CONFIRM_MS =
  Math.max(1, Number(process.env.SWITCH_ON_CONFIRM_MINUTES) || 30) * 60 * 1000;
// "Nothing ON before switch-on" (user rule 2026-10-07): a lit reading in the
// hour before the cycle starts does not switch the lantern on.
export const PRE_SWITCH_ON_HOLD_MS = 60 * 60 * 1000;
// Outside the lit cycle an ON must be re-confirmed by a heartbeat within this
// long, or it returns to OFF. A lamp still lit just after the cycle ends goes
// dark when its feeder cuts the mains, and sends nothing to say so: on 14 Oct
// 176 lanterns' last reading was a lit one between 07:00 and 07:30. A lantern
// really lit in the day (a day burner) keeps reporting and stays ON.
export const DAY_ON_RECONFIRM_MS = 60 * 60 * 1000;
// Open faults that mean the lamp does not light: the lamp or driver (R08, R09)
// or a controller holding it off (R17), or both control and current sensing
// failed (R20) -- the card's "Lantern out of service". Such a lantern is not
// assumed lit at its switch-on (user, 22 Oct); a lit reading turns it ON.
export const NOT_LIGHTING_RULE_IDS = new Set(['R08', 'R09', 'R17', 'R20']);
const hasNotLightingFault = (state = {}) =>
  upper(state.health_state) === 'FAULTY' && NOT_LIGHTING_RULE_IDS.has(upper(state.health_rule_id));
// Open faults that keep the lamp lit although told OFF: the controller will not
// switch it off (R18), or a day burner (R04). The workbook's operating state ON.
export const STUCK_ON_RULE_IDS = new Set(['R18', 'R04']);
const hasStuckOnFault = (state = {}) =>
  upper(state.health_state) === 'FAULTY' && STUCK_ON_RULE_IDS.has(upper(state.health_rule_id));
// An open power loss (R12, or R13 in a blackout) is OFF whatever the command
// (user, 28 Oct: "power loss shall not be ON"). The engine's verdict, not the
// reading's mains test: on s3-gw-56 the zero-cross flag stays 1 at 0 V, even
// on the E2 itself, so D1EA's next H1 after the 20:49 cut on 27 Oct passed
// mainsPresent and turned it back ON with R12 still open.
export const POWER_LOSS_RULE_IDS = new Set(['R12', 'R13']);
const hasPowerLossFault = (state = {}) =>
  upper(state.health_state) === 'FAULTY' && POWER_LOSS_RULE_IDS.has(upper(state.health_rule_id));
// A counter that steps back by at most this is a message delivered out of
// order (a late burst); further back is a node that restarted.
const COUNTER_RESET_STEP = 50;
// ...but only within this long of the last reading. After a longer silence a
// lower counter is a node that restarted, however small the step: F61D was
// silent from 3 Nov 07:08 (counter 10124) and came back on 7 Nov at 18:46 at
// 10089, and every reading was held as out of order until 03:28 -- OFF all
// evening while lit at 151 W (user, 10 Nov).
const COUNTER_ORDER_WINDOW_MS = 60 * 60 * 1000;

// Rules whose ACTIVE state is a fault. R10 under-voltage is a warning, R01-R03
// are the normal states.
export const FAULT_RULE_IDS = new Set([
  'R04',
  'R05',
  'R06',
  'R07',
  'R08',
  'R09',
  'R11',
  'R12',
  'R13',
  'R14',
  'R15',
  'R16',
  'R17',
  'R18',
  'R19',
  'R20',
  // Node Degraded: a warning in severity, but drawn as the node problem it is.
  'R21',
  'R22',
]);
// The diagnostics the DBKL role does not see (utils/mapAudience.js).
const DIAGNOSTIC_RULE_IDS = new Set(['R05', 'R06', 'R07', 'R16', 'R17', 'R19', 'R20']);

const MYT_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

const upper = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase();
const finite = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const ms = (value) => {
  if (value === null || value === undefined || value === '') return NaN;
  if (value instanceof Date) return value.getTime();
  return typeof value === 'number' ? value : Date.parse(value);
};

/* ------------------------------------------------------------------ health */

// The engine's rule state as health: FAULTY while a fault rule is ACTIVE, GOOD
// once it is NORMAL. null (unchanged) for a candidate.
export function healthFromRuleState(ruleState = {}) {
  const status = upper(ruleState.status);
  const ruleId = upper(ruleState.active_rule_id);
  if (status === 'ACTIVE') {
    return FAULT_RULE_IDS.has(ruleId)
      ? { health: 'FAULTY', ruleId }
      : { health: 'GOOD', ruleId: null };
  }
  if (status === 'NORMAL' || status === 'RESOLVED') return { health: 'GOOD', ruleId: null };
  return null;
}

/*
 * Whether a reading can re-check an open fault -- the first safeguard of the
 * specification: "preserve the health state, but do not assume it is fresh".
 * A reading only counts as checking a fault when the fault could have shown
 * in it: a lamp that does not light can be tested only while it is switched
 * on with mains present, a relay that will not open only while it is told
 * off. A morning reading with the lamp switched off says nothing about it.
 */
const SWITCHED_ON_TESTS = new Set(['R08', 'R09', 'R17']);
const SWITCHED_OFF_TESTS = new Set(['R18']);
const MAINS_TESTS = new Set(['R07', 'R11', 'R15']);
const ANY_READING_TESTS = new Set(['R06', 'R12', 'R13', 'R14', 'R16']);
const DAY_WINDOW = { fromHour: 9, toHour: 18 };

const hasMains = (reading) => mainsPresent(reading);
const isSwitchedOn = (reading) => ['ON', 'DIM'].includes(reading.command) || reading.lampCtrl === 1;
const isSwitchedOff = (reading) => reading.command === 'OFF' || reading.lampCtrl === 0;
const mytHour = (atMs) => new Date(atMs + MYT_OFFSET_MS).getUTCHours();

// A power-up (E1) or power-cut (E2) message is the supply coming or going:
// the lamp flickers while the voltage ramps (8ECA, 22 Oct 18:46-18:59: 30-72 V,
// told OFF, 14-98 W in bursts). The rule engine judges no lamp or relay on one
// (supply_transient), so it cannot re-check those faults either. Until 22 Oct
// the card read "re-confirmed 18:56" off such a message.
const isSupplyTransient = (reading) => ['E1', 'E2'].includes(upper(reading.ack));

export function canRetestFault(ruleId, reading = {}) {
  const id = upper(ruleId);
  if (!reading.valid || !Number.isFinite(reading.at)) return false;
  if (
    (SWITCHED_ON_TESTS.has(id) || SWITCHED_OFF_TESTS.has(id) || id === 'R04') &&
    isSupplyTransient(reading)
  )
    return false;
  if (SWITCHED_ON_TESTS.has(id)) return isSwitchedOn(reading) && hasMains(reading);
  if (SWITCHED_OFF_TESTS.has(id)) return isSwitchedOff(reading) && hasMains(reading);
  if (id === 'R04') {
    const hour = mytHour(reading.at);
    return hour >= DAY_WINDOW.fromHour && hour < DAY_WINDOW.toHour && hasMains(reading);
  }
  // The AC voltage sensor is what reads mains, so its fault is tested by a
  // lamp drawing power, not by the voltage it reports.
  if (id === 'R05') return isSwitchedOn(reading) || (reading.power ?? 0) > 10;
  if (MAINS_TESTS.has(id)) return hasMains(reading);
  if (ANY_READING_TESTS.has(id)) return true;
  return hasMains(reading);
}

// How long an open fault may go without a reading that tests it before it is
// UNVERIFIED: the same 48 h the map keeps any reading.
export const FAULT_CHECK_FRESH_MS = HEALTH_FRESH_MS;

/*
 * An open fault's freshness, against the lantern's current lit cycle (the one
 * running, or in daytime the one that just ended; for the faults tested with
 * the lamp off, the day since the last switch-off):
 *
 *   NEW           raised in that cycle
 *   RECONFIRMED   older, tested in that cycle and still failing
 *   CARRIED_OVER  older, not tested in that cycle yet (before the first
 *                 heartbeat of the night, or a node that stays silent)
 *   UNVERIFIED    not tested for FAULT_CHECK_FRESH_MS -- still open, not
 *                 assumed current
 *
 * null for a lantern with no open fault.
 */
export function faultFreshness(state = {}, window = {}, nowMs = Date.now()) {
  if (upper(state.health_state) !== 'FAULTY') return null;
  const checkedMs = ms(state.fault_checked_at);
  if (!Number.isFinite(checkedMs) || nowMs - checkedMs > FAULT_CHECK_FRESH_MS) return 'UNVERIFIED';
  const cycle = cycleAt(window, nowMs);
  const offTested =
    SWITCHED_OFF_TESTS.has(upper(state.health_rule_id)) || upper(state.health_rule_id) === 'R04';
  const lastOffAt = cycle.phase === 'INACTIVE' ? cycle.offAt : cycle.offAt - DAY_MS;
  const periodStart = offTested ? lastOffAt : cycle.onAt;
  const sinceMs = ms(state.fault_since);
  if (Number.isFinite(sinceMs) && sinceMs >= periodStart) return 'NEW';
  return checkedMs >= periodStart ? 'RECONFIRMED' : 'CARRIED_OVER';
}

/* --------------------------------------------------------------- operating */

/*
 * Whether a reading is a real, complete observation of its own moment. The
 * rule engine's VALID, or STALE only for being delivered late: a heartbeat
 * taken at 19:44 and handled at 20:04 still says the lantern was lit at 19:44
 * (DA20, 16 Oct -- shown UNKNOWN on the map while it reported lit every half
 * hour, because every one of its heartbeats arrived past the engine's 300 s
 * gate). The engine still raises and clears faults only on VALID readings;
 * this is the lantern's operating state and its last heartbeat. A reading
 * stamped further ahead than a node clock runs (src/utils/deviceClock.js)
 * is not one.
 */
export function isUsableReading(quality = {}, atMs = NaN, nowMs = Date.now()) {
  const status = upper(quality?.status);
  if (status === 'VALID') return true;
  return (
    status === 'STALE' &&
    String(quality?.reason || '') === 'heartbeat_stale' &&
    Number.isFinite(atMs) &&
    !isAheadOfClock(atMs, nowMs)
  );
}

export function readingFrom(canonical = {}, decision = {}, fallbackAt = null) {
  const raw = canonical.raw_input || canonical.canonical_payload?.raw_input || {};
  const status = raw.status || {};
  const evidence = decision.evidence || decision.classification_evidence || {};
  return {
    at: ms(canonical.source_timestamp ?? decision.source_timestamp ?? fallbackAt),
    power: finite(canonical.power_w ?? canonical.pwr ?? evidence.power_w),
    vrms: finite(canonical.vrms ?? evidence.vrms),
    irms: finite(canonical.irms ?? evidence.irms),
    pf: finite(canonical.pf ?? canonical.power_factor),
    zcd: finite(canonical.zcd ?? status.zcd ?? evidence.zcd),
    acStatus: finite(canonical.ac_status ?? status.ac_status),
    vsensor: finite(canonical.vsensor ?? status.vsensor),
    lampCtrl: finite(canonical.lamp_ctrl ?? evidence.lamp_ctrl),
    command: upper(evidence.effective_command ?? canonical.effective_command),
    ack: upper(canonical.ack_code_raw ?? canonical.ack_code ?? raw.ack_code ?? decision.ack_code),
    // The engine judged this told-ON reading a normal OFF: a lantern fault's
    // voltage and power but the current outside 0.04-0.2 A (user, 5 Nov).
    normalOffByCurrent:
      upper(decision.primary_rule_id) === 'R01' && evidence.reason === 'outside_fault_current',
    counter: finite(String(canonical.message_id ?? raw.msg_id ?? '').replace(/\D/g, '') || null),
    valid: isUsableReading(
      decision.quality,
      ms(canonical.source_timestamp ?? decision.source_timestamp ?? fallbackAt),
    ),
  };
}

/*
 * Whether mains reached the lantern. A low voltage alone does not say no: the
 * node's voltage sensor can fail and read 0 V while the lamp draws current
 * (6B80, 14 Oct 19:00-19:30: 0 V, 0.93 A, zero-cross 1, mains flag 1, the
 * node's own voltage-sensor flag 0). No mains is a power-cut message, or a
 * low voltage that the zero-cross detector, the mains flag and the current
 * all agree with.
 */
const MAINS_MIN_CURRENT_A = 0.1;
export function mainsPresent(reading = {}) {
  if (reading.ack === 'E2') return false;
  const lowVoltage =
    reading.vrms !== null && reading.vrms !== undefined && reading.vrms < MAINS_MIN_VRMS;
  const otherwiseSeen =
    reading.zcd === 1 || reading.acStatus === 1 || (reading.irms ?? 0) >= MAINS_MIN_CURRENT_A;
  if (reading.vrms === null || reading.vrms === undefined)
    return otherwiseSeen || (reading.power ?? 0) > 0;
  return !lowVoltage || otherwiseSeen;
}

// The voltage sensor is wrong while the lamp draws current -- the rule
// engine's own test (the workbook's vsen_health, streetlightRuleEngine), so
// the map and the fault rules agree. A real low supply is not this: the
// sensor works. No PF: the workbook keeps it out of operating state.
export const isVoltageSensorBlind = (reading = {}) =>
  isVoltageSensorFailed({
    vrms: reading.vrms,
    irms: reading.irms,
    power: reading.power,
    zcd: reading.zcd,
    vsensor: reading.vsensor,
    acStatus: reading.acStatus,
    ack: reading.ack,
  });

// The operating state from a reading (user rule, 22 Oct, = the workbook's
// Decision Flow): ON is the lantern switched on, not lit. It follows the
// command while the lantern is healthy (step 14: "matches command"), and an
// open fault overrides it -- a lantern that is not operating (Lantern out of
// service: R08 "OFF when failed ON", R09, R17, R20) is OFF whatever it was
// told; one that will not switch off (R18, or R04 in daylight) is ON. 7D6A on
// 21 Oct: commanded ON with R08 open, drawn ON all night. No mains is OFF
// whatever the command. `state` carries the health this reading just set.
export function operatingFromReading(reading = {}, state = {}) {
  if (!mainsPresent(reading) || hasPowerLossFault(state))
    return { state: 'OFF', reason: 'no_mains' };
  // Since 26 Oct R17 / R18 are raised on the node's own result bit, whatever
  // the lamp shows (user: the control path is the first layer). The map's
  // ON / OFF then follows the lamp for them (user, 26 Oct): an R17 lantern
  // drawing lamp power is ON, an R18 lantern that is dark is OFF.
  const ruleId = upper(state.health_rule_id);
  const lampLit =
    isLitByPower(reading.power) || (isVoltageSensorBlind(reading) && isLitByCurrent(reading.irms));
  const lampKnown = reading.power !== null && reading.power !== undefined;
  if (hasNotLightingFault(state)) {
    if (ruleId === 'R17' && lampLit) return { state: 'ON', reason: 'lit_with_control_fault' };
    return { state: 'OFF', reason: 'not_operating_fault' };
  }
  if (hasStuckOnFault(state)) {
    if (ruleId === 'R18' && lampKnown && !lampLit)
      return { state: 'OFF', reason: 'dark_with_control_fault' };
    return { state: 'ON', reason: 'stuck_on_fault' };
  }
  // Told ON, but the engine judged it a normal OFF: a lantern fault's power
  // with the current outside 0.04-0.2 A (user, 5 Nov).
  if (reading.normalOffByCurrent) return { state: 'OFF', reason: 'outside_fault_current' };
  if (['ON', 'DIM'].includes(reading.command) || reading.lampCtrl === 1 || reading.lampCtrl === 2) {
    return { state: 'ON', reason: 'switched_on' };
  }
  if (reading.command === 'OFF' || reading.lampCtrl === 0)
    return { state: 'OFF', reason: 'switched_off' };
  // No command reported: what the lamp shows. With a blind voltage sensor the
  // node's power figure is 0 whatever the lamp does, so the current decides.
  // Lit by the engine's lamp band (engineLampBand.js): over 0.25 A by the
  // current, from 15 W by the power. Until 23 Oct 0.07 A here, which the engine
  // reads as a dark lamp's driver.
  if (isVoltageSensorBlind(reading) && isLitByCurrent(reading.irms)) {
    return { state: 'ON', reason: 'lit_by_current' };
  }
  if (reading.power !== null && reading.power !== undefined) {
    return isLitByPower(reading.power)
      ? { state: 'ON', reason: 'lit' }
      : { state: 'OFF', reason: 'switched_off' };
  }
  return null;
}

/* ------------------------------------------------------------------ cycles */

const mytDayStart = (atMs) => {
  const local = atMs + MYT_OFFSET_MS;
  return local - (((local % DAY_MS) + DAY_MS) % DAY_MS) - MYT_OFFSET_MS;
};
const mytDate = (atMs) => new Date(atMs + MYT_OFFSET_MS).toISOString().slice(0, 10);

/*
 * The lit cycle at `atMs` for a timetable { onMinute, offMinute } (Malaysia
 * minutes of the day): its most recent boundary at or before `atMs`, whether
 * that boundary started or ended a cycle, and the cycle's instants.
 */
export function cycleAt(window = {}, atMs = Date.now()) {
  const onMinute = Number.isFinite(window.onMinute) ? window.onMinute : DEFAULT_SWITCH_ON_MINUTE;
  const offMinute = Number.isFinite(window.offMinute)
    ? window.offMinute
    : DEFAULT_SWITCH_OFF_MINUTE;
  const durationMs = ((((offMinute - onMinute) % 1440) + 1440) % 1440 || 1440) * MINUTE_MS;
  const today = mytDayStart(atMs);
  let best = null;
  for (let back = 2; back >= -1; back -= 1) {
    const onAt = today - back * DAY_MS + onMinute * MINUTE_MS;
    const offAt = onAt + durationMs;
    for (const [kind, boundaryMs] of [
      ['START', onAt],
      ['END', offAt],
    ]) {
      if (boundaryMs <= atMs && (!best || boundaryMs > best.boundaryMs)) {
        best = { kind, boundaryMs, onAt, offAt, evening: mytDate(onAt) };
      }
    }
  }
  const nextOnAt =
    best.kind === 'END'
      ? (() => {
          for (let ahead = -1; ahead <= 2; ahead += 1) {
            const onAt = today + ahead * DAY_MS + onMinute * MINUTE_MS;
            if (onAt > atMs) return onAt;
          }
          return null;
        })()
      : null;
  return {
    phase: best.kind === 'START' ? 'ACTIVE' : 'INACTIVE',
    kind: best.kind,
    boundaryMs: best.boundaryMs,
    onAt: best.onAt,
    offAt: best.offAt,
    nextOnAt,
    // The boundary's minute is part of the key, so a timetable that turns out
    // to differ from the one first assumed is still applied.
    key: `${best.evening}:${best.kind}:${String(Math.floor(((best.boundaryMs + MYT_OFFSET_MS) % DAY_MS) / MINUTE_MS)).padStart(4, '0')}`,
  };
}

/*
 * What a heartbeat does to the stored state. Returns the operating fields to
 * write, or { skip } with the reason it cannot move the state.
 */
export function decideReading(state = {}, reading = {}, window = {}) {
  if (!Number.isFinite(reading.at)) return { skip: 'no_timestamp' };
  const lastReadingMs = ms(state.reading_at);
  if (Number.isFinite(lastReadingMs) && reading.at <= lastReadingMs)
    return { skip: 'older_than_last_reading' };
  const lastCounter = finite(state.reading_counter);
  if (
    lastCounter !== null &&
    reading.counter !== null &&
    reading.counter < lastCounter &&
    lastCounter - reading.counter <= COUNTER_RESET_STEP &&
    Number.isFinite(lastReadingMs) &&
    reading.at - lastReadingMs <= COUNTER_ORDER_WINDOW_MS
  ) {
    return { skip: 'counter_out_of_order' };
  }
  const sinceMs = ms(state.state_since);
  // A valid heartbeat taken inside the evidence window before this switch-on
  // but delivered after it is the evidence the switch-on should have had: a
  // no-evidence OFF becomes a not-yet-confirmed ON (on 15 Oct 12 of 1,224
  // lanterns' only 18:30-19:00 heartbeat arrived after 19:00).
  if (
    upper(state.state_source) === 'SCHEDULE' &&
    state.state_reason === 'cycle_start_no_recent_reading' &&
    !hasNotLightingFault(state) &&
    !hasPowerLossFault(state) &&
    reading.valid &&
    Number.isFinite(sinceMs) &&
    reading.at < sinceMs &&
    sinceMs - reading.at <= INFERENCE_FRESH_MS
  ) {
    const lastMs = ms(state.reading_at);
    return {
      fields: {
        operating_state: 'ON',
        state_source: 'SCHEDULE',
        confirmed: false,
        state_reason: upper(state.health_state) === 'FAULTY' ? 'cycle_start_faulty' : 'cycle_start',
        state_since: new Date(sinceMs),
        ...(!Number.isFinite(lastMs) || reading.at > lastMs
          ? { reading_at: new Date(reading.at), reading_counter: reading.counter }
          : {}),
      },
      lateEvidence: true,
    };
  }
  // A switch-on that went OFF for want of a heartbeat by 19:30 is confirmed
  // by one taken after the switch-on, however late it arrives: a 19:20
  // reading delivered at 20:30 still says the lantern was lit at 19:20.
  const cycleOnMs = ms(state.cycle_on_at);
  const confirmsSwitchOn =
    state.state_reason === 'switch_on_not_confirmed' &&
    Number.isFinite(cycleOnMs) &&
    reading.at >= cycleOnMs;
  // Any other reading taken before a schedule boundary already applied
  // (delivered late) cannot reverse it: 18:59 delivered at 19:01 does not
  // undo a 19:00 switch-on.
  if (
    !confirmsSwitchOn &&
    upper(state.state_source) === 'SCHEDULE' &&
    Number.isFinite(sinceMs) &&
    reading.at < sinceMs
  ) {
    return { skip: 'before_schedule_transition', recordReading: true };
  }
  let operating = operatingFromReading(reading, state);
  if (!operating) return { skip: 'no_operating_evidence', recordReading: true };
  const cycle = cycleAt(window, reading.at);
  const lit = isLitByPower(reading.power);
  if (
    operating.state === 'ON' &&
    cycle.phase === 'INACTIVE' &&
    cycle.nextOnAt !== null &&
    cycle.nextOnAt - reading.at <= PRE_SWITCH_ON_HOLD_MS
  ) {
    operating = { state: 'OFF', reason: 'held_until_switch_on' };
  } else if (
    operating.state === 'ON' &&
    cycle.phase === 'INACTIVE' &&
    operating.reason === 'switched_on' &&
    !lit
  ) {
    // Outside the lit cycle a dark lamp still reporting its switch-on is the
    // node a few minutes behind the cycle end (7CCD: lamp_ctrl 1 at 07:03),
    // not a lantern on for the day. One lit by a command (a daytime test) is
    // ON.
    operating = { state: 'OFF', reason: 'dark_outside_cycle' };
  }
  const unchanged =
    upper(state.operating_state) === operating.state && upper(state.state_source) === 'TELEMETRY';
  return {
    fields: {
      operating_state: operating.state,
      state_source: 'TELEMETRY',
      confirmed: true,
      state_reason: operating.reason,
      state_since: unchanged && state.state_since ? state.state_since : new Date(reading.at),
      reading_at: new Date(reading.at),
      reading_counter: reading.counter,
      cycle_key: cycle.key,
      cycle_on_at: new Date(cycle.onAt),
      cycle_off_at: new Date(cycle.offAt),
    },
    cycle,
  };
}

/*
 * What the lit cycle's latest boundary does to a stored state, at `nowMs`.
 * Returns the fields to write, or null when the boundary is already applied
 * or a heartbeat taken after it already decided the state.
 */
export function decideBoundary(
  state = {},
  window = {},
  nowMs = Date.now(),
  { lastCycleState = null } = {},
) {
  const cycle = cycleAt(window, nowMs);
  if (state.cycle_key === cycle.key) return null;
  const base = {
    cycle_key: cycle.key,
    cycle_on_at: new Date(cycle.onAt),
    cycle_off_at: new Date(cycle.offAt),
  };
  const readingMs = ms(state.reading_at);
  if (Number.isFinite(readingMs) && readingMs >= cycle.boundaryMs)
    return { fields: base, cycle, marksOnly: true };
  const current = upper(state.operating_state) || 'UNKNOWN';
  if (cycle.kind === 'START') {
    // A heartbeat in the INFERENCE_FRESH_MS before this switch-on sets it
    // ON, not yet confirmed; without one it is OFF until its first
    // heartbeat (user rule 2026-10-30, replacing 2026-10-16's "shown with
    // their last state"). Last night's state still decides the R17 case.
    const validatedMs = ms(state.health_validated_at);
    const evidenceAgeMs = cycle.boundaryMs - validatedMs;
    const fresh =
      Number.isFinite(validatedMs) && evidenceAgeMs >= 0 && evidenceAgeMs <= INFERENCE_FRESH_MS;
    const faulty = upper(state.health_state) === 'FAULTY';
    const lastOn = upper(lastCycleState) === 'ON';
    // A lamp with an open "not lighting" fault starts the night OFF: nothing
    // says it lights now, and the last readings said it did not.
    // An R17 on the node's bit with the lamp lit at the end of the last
    // cycle (user, 26 Oct) is not one.
    const notLighting =
      hasNotLightingFault(state) && !(upper(state.health_rule_id) === 'R17' && lastOn);
    // Its power loss still open: OFF until a reading shows the supply back.
    const powerLoss = hasPowerLossFault(state);
    let reason = 'cycle_start_no_recent_reading';
    if (powerLoss) reason = 'cycle_start_power_loss';
    else if (notLighting) reason = 'cycle_start_not_lighting';
    else if (fresh) reason = faulty ? 'cycle_start_faulty' : 'cycle_start';
    return {
      fields: {
        ...base,
        operating_state: !notLighting && !powerLoss && fresh ? 'ON' : 'OFF',
        state_source: 'SCHEDULE',
        confirmed: false,
        state_reason: reason,
        state_since: new Date(cycle.boundaryMs),
      },
      cycle,
    };
  }
  // End of the cycle: ON (or FAULTY) goes OFF. A lantern with no evidence
  // stays UNKNOWN; one already OFF only moves into the new phase. One whose
  // controller will not switch it off (R18) stays ON (user rule, 22 Oct).
  if (current !== 'ON' || hasStuckOnFault(state)) return { fields: base, cycle, marksOnly: true };
  return {
    fields: {
      ...base,
      operating_state: 'OFF',
      state_source: 'SCHEDULE',
      confirmed: false,
      state_reason: 'cycle_end',
      state_since: new Date(cycle.boundaryMs),
    },
    cycle,
  };
}

/*
 * Inside the lit cycle, a timetable ON (decideBoundary) no heartbeat has
 * confirmed within SWITCH_ON_CONFIRM_MS of the switch-on becomes OFF. A
 * later reading then sets the state as any reading does. Returns the fields
 * to write, or null.
 */
export function decideSwitchOnExpiry(state = {}, window = {}, nowMs = Date.now()) {
  if (upper(state.operating_state) !== 'ON' || upper(state.state_source) !== 'SCHEDULE')
    return null;
  // cycle_start_last_state: written before 30 Oct, expired the same way.
  if (
    !['cycle_start', 'cycle_start_faulty', 'cycle_start_last_state'].includes(
      String(state.state_reason || ''),
    )
  )
    return null;
  const cycle = cycleAt(window, nowMs);
  if (cycle.phase !== 'ACTIVE' || state.cycle_key !== cycle.key) return null;
  const readingMs = ms(state.reading_at);
  if (Number.isFinite(readingMs) && readingMs >= cycle.onAt) return null;
  const deadlineMs = cycle.onAt + SWITCH_ON_CONFIRM_MS;
  if (nowMs < deadlineMs) return null;
  return {
    fields: {
      operating_state: 'OFF',
      state_source: 'SCHEDULE',
      confirmed: false,
      state_reason: 'switch_on_not_confirmed',
      state_since: new Date(deadlineMs),
    },
    cycle,
  };
}

/*
 * Outside the lit cycle, an ON no heartbeat has re-confirmed within
 * DAY_ON_RECONFIRM_MS returns to OFF (see there). Returns the fields to
 * write, or null.
 */
export function decideDayOnExpiry(state = {}, window = {}, nowMs = Date.now()) {
  if (upper(state.operating_state) !== 'ON') return null;
  const cycle = cycleAt(window, nowMs);
  if (cycle.phase !== 'INACTIVE') return null;
  const readingMs = ms(state.reading_at);
  const sinceMs = ms(state.state_since);
  const lastEvidenceMs = Math.max(
    Number.isFinite(readingMs) ? readingMs : -Infinity,
    Number.isFinite(sinceMs) ? sinceMs : -Infinity,
  );
  if (!Number.isFinite(lastEvidenceMs) || nowMs - lastEvidenceMs < DAY_ON_RECONFIRM_MS) return null;
  return {
    fields: {
      operating_state: 'OFF',
      state_source: 'SCHEDULE',
      confirmed: false,
      state_reason: 'day_on_not_reconfirmed',
      state_since: new Date(lastEvidenceMs + DAY_ON_RECONFIRM_MS),
      cycle_key: cycle.key,
    },
    cycle,
  };
}

/* ----------------------------------------------------------------- display */

/*
 * The display state from the two. `lifecycle` is true for a lantern under an
 * open field report. With `hideDiagnostics` (the DBKL role) a controller or
 * sensor diagnostic is not a fault.
 */
export function resolveDisplayState(
  state,
  { lifecycle = false, nowMs = Date.now(), hideDiagnostics = false } = {},
) {
  if (lifecycle) {
    return {
      display: 'LIFECYCLE',
      operating: 'LIFECYCLE',
      health: state ? upper(state.health_state) || 'UNKNOWN' : 'UNKNOWN',
      inferred: false,
    };
  }
  if (!state)
    return { display: 'UNKNOWN', operating: 'UNKNOWN', health: 'UNKNOWN', inferred: false };
  const validatedMs = ms(state.health_validated_at);
  const healthFresh = Number.isFinite(validatedMs) && nowMs - validatedMs <= HEALTH_FRESH_MS;
  let health = healthFresh ? upper(state.health_state) || 'GOOD' : 'UNKNOWN';
  if (
    hideDiagnostics &&
    health === 'FAULTY' &&
    DIAGNOSTIC_RULE_IDS.has(upper(state.health_rule_id))
  )
    health = 'GOOD';
  const inferred = upper(state.state_source) === 'SCHEDULE' && state.confirmed === false;
  if (health === 'UNKNOWN')
    return { display: 'UNKNOWN', operating: 'UNKNOWN', health, inferred: false };
  // Node Fault Matrix 7/8: lighting that cannot be verified is shown
  // Unverified and judged as UNKNOWN (user, 19 Oct). DBKL, which does not see
  // R17, keeps its ON/OFF.
  if (
    health === 'FAULTY' &&
    upper(state.health_rule_id) === 'R17' &&
    state.fault_detail === 'current_unverified'
  ) {
    return { display: 'UNVERIFIED', operating: 'UNKNOWN', health, inferred: false };
  }
  // UNKNOWN is only a lantern with no valid heartbeat for HEALTH_FRESH_MS
  // (user rule 2026-10-16); one heard since that has no decided state is OFF.
  const operating = upper(state.operating_state) === 'ON' ? 'ON' : 'OFF';
  const display = operating === 'ON' && health === 'FAULTY' ? 'FAULTY' : operating;
  return { display, operating, health, inferred };
}

/* --------------------------------------------------------------- persisting */

/*
 * Moves when a stored state changes, for the overview's overlay cache. At
 * most once every REVISION_STEP_MS: around 19:00 over a thousand heartbeats
 * confirm their lanterns' inferred state within minutes, and a revision per
 * heartbeat would rebuild the city overlay on every request.
 */
const REVISION_STEP_MS = 10 * 1000;
let revision = 0;
let lastStepAt = 0;
let pending = false;
export const lanternStateRevision = (nowMs = Date.now()) => {
  if (pending && nowMs - lastStepAt >= REVISION_STEP_MS) {
    revision += 1;
    lastStepAt = nowMs;
    pending = false;
  }
  return revision;
};
const bump = () => {
  pending = true;
  lanternStateRevision();
};
// A change every lantern's resolved point depends on (the Newly Installed
// period): rebuild the overlay now, not within the step.
export const forceLanternStateRevision = (nowMs = Date.now()) => {
  revision += 1;
  lastStepAt = nowMs;
  pending = false;
  return revision;
};

// Each lantern's timetable (cached 10 minutes by nodeSwitchWindowService),
// waited for: a boundary must be the lantern's own, not the default.
async function windowsFor(keys, concurrency = 6) {
  const windows = new Map();
  const queue = [...new Set(keys)];
  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      while (queue.length) {
        const key = queue.shift();
        windows.set(key, await resolveSwitchWindow(key, { node_id: key }).catch(() => ({})));
      }
    }),
  );
  return windows;
}

async function writeTransitions(rows) {
  if (rows.length) await LanternStateTransition.bulkCreate(rows);
}

// One reading at a time per lantern, so two arriving together are ordered.
const chains = new Map();
function serialised(key, task) {
  const previous = chains.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  chains.set(key, next);
  next
    .finally(() => {
      if (chains.get(key) === next) chains.delete(key);
    })
    .catch(() => {});
  return next;
}

/*
 * Heartbeat-driven transition. Called after the rule engine has persisted its
 * verdict on the reading (streetlightLiveEvaluationService), so health is the
 * engine's current one.
 */
export function recordHeartbeatState({
  identityKey,
  nodeId = null,
  canonical = {},
  decision = {},
  ruleState = {},
  firstEverReading = false,
} = {}) {
  const key = upper(identityKey);
  if (!key) return Promise.resolve(null);
  return serialised(key, async () => {
    const reading = readingFrom(canonical, decision, ruleState.last_source_timestamp);
    const existing = await LanternState.findByPk(key, { raw: true });
    const state = existing || {
      identity_key: key,
      operating_state: 'UNKNOWN',
      health_state: 'GOOD',
      state_source: 'TELEMETRY',
      confirmed: true,
    };
    const window = (await windowsFor([key])).get(key) || {};
    const fields = { node_id: nodeId || state.node_id || null };
    // The engine had never seen this node before this reading: it was first
    // heard on the network now (Newly Installed).
    if (firstEverReading && Number.isFinite(reading.at) && !state.first_heard_at) {
      fields.first_heard_at = new Date(reading.at);
      fields.first_heard_source = 'heartbeat';
    }
    const transitions = [];

    const health = healthFromRuleState(ruleState);
    if (health) {
      // The fault's own record. Raised now: it starts, and this reading is its
      // first check. Still open: only a reading that can test it re-checks it.
      // Cleared: gone.
      if (health.health === 'FAULTY') {
        const raisedNow = upper(state.health_state) !== 'FAULTY' || !state.fault_since;
        if (raisedNow) {
          const startedMs = ms(ruleState.first_active_at);
          fields.fault_since = new Date(
            Number.isFinite(startedMs)
              ? startedMs
              : Number.isFinite(reading.at)
                ? reading.at
                : Date.now(),
          );
        }
        // The reading that raised it is its first check; otherwise only one
        // that can test it (a backfilled state's latest reading may not be).
        const activatedNow = ['activated', 'replaced'].includes(String(ruleState.action || ''));
        if (
          Number.isFinite(reading.at) &&
          (activatedNow || canRetestFault(health.ruleId, reading))
        ) {
          const checkedMs = ms(state.fault_checked_at);
          if (!Number.isFinite(checkedMs) || reading.at > checkedMs) {
            fields.fault_checked_at = new Date(reading.at);
            fields.fault_checked_cycle = cycleAt(
              (await windowsFor([key])).get(key) || {},
              reading.at,
            ).key;
          }
        }
      } else if (health.health === 'GOOD' && (state.fault_since || state.fault_checked_at)) {
        fields.fault_since = null;
        fields.fault_checked_at = null;
        fields.fault_checked_cycle = null;
      }
      if (
        health.health !== upper(state.health_state) ||
        (health.ruleId || null) !== (state.health_rule_id || null)
      ) {
        transitions.push({
          identity_key: key,
          kind: 'HEALTH',
          from_state: existing ? state.health_state : null,
          to_state: health.health,
          source: 'TELEMETRY',
          confirmed: true,
          reason: health.ruleId ? `rule_${health.ruleId}` : 'normal',
          rule_id: health.ruleId,
          effective_at: new Date(Number.isFinite(reading.at) ? reading.at : Date.now()),
          reading_at: Number.isFinite(reading.at) ? new Date(reading.at) : null,
        });
        if (health.health !== upper(state.health_state))
          fields.health_since = new Date(Number.isFinite(reading.at) ? reading.at : Date.now());
      }
      if (!existing && !fields.health_since)
        fields.health_since = new Date(Number.isFinite(reading.at) ? reading.at : Date.now());
      fields.health_state = health.health;
      fields.health_rule_id = health.ruleId;
    }
    if (reading.valid && Number.isFinite(reading.at)) {
      const validatedMs = ms(state.health_validated_at);
      if (!Number.isFinite(validatedMs) || reading.at > validatedMs)
        fields.health_validated_at = new Date(reading.at);
      // Node Fault Matrix: the current sensor's history (currentSensorVerdict).
      if (!state.isen_watch_since) fields.isen_watch_since = new Date(reading.at);
      if (!['E1', 'E2'].includes(reading.ack) && (reading.irms ?? 0) >= MAINS_MIN_CURRENT_A) {
        const aliveMs = ms(state.isen_alive_at);
        if (!Number.isFinite(aliveMs) || reading.at > aliveMs)
          fields.isen_alive_at = new Date(reading.at);
      }
    }
    // What an open R17 is, from the reading that names it; kept while it is
    // open, dropped with it.
    if (health?.health === 'FAULTY' && health.ruleId === 'R17') {
      if (upper(decision.primary_rule_id) === 'R17') {
        const detail = decision.evidence?.current_unverified === true ? 'current_unverified' : null;
        if (detail !== (state.fault_detail || null)) fields.fault_detail = detail;
      }
    } else if (health && state.fault_detail) {
      fields.fault_detail = null;
    }

    // With the health this reading just set -- the fault decides ON/OFF over
    // the command -- and a late heartbeat that supplies the switch-on's
    // evidence sets ON or FAULTY from it.
    const verdict = decideReading(
      {
        ...state,
        health_state: fields.health_state ?? state.health_state,
        health_rule_id: 'health_rule_id' in fields ? fields.health_rule_id : state.health_rule_id,
      },
      reading,
      window,
    );
    if (verdict.lateEvidence) {
      transitions.push({
        identity_key: key,
        kind: 'OPERATING',
        from_state: state.operating_state,
        to_state: 'ON',
        source: 'SCHEDULE',
        confirmed: false,
        reason: 'cycle_start_late_evidence',
        effective_at: verdict.fields.state_since,
        reading_at: new Date(reading.at),
        cycle_key: state.cycle_key,
      });
      Object.assign(fields, verdict.fields);
    } else if (verdict.fields) {
      const changed = verdict.fields.operating_state !== upper(state.operating_state);
      const reconciled = !changed && upper(state.state_source) === 'SCHEDULE';
      if (changed || reconciled) {
        transitions.push({
          identity_key: key,
          kind: 'OPERATING',
          from_state: existing ? state.operating_state : null,
          to_state: verdict.fields.operating_state,
          source: 'TELEMETRY',
          confirmed: true,
          reason: reconciled
            ? 'confirmed_by_heartbeat'
            : upper(state.state_source) === 'SCHEDULE'
              ? `corrected_${verdict.fields.state_reason}`
              : verdict.fields.state_reason,
          effective_at: new Date(reading.at),
          reading_at: new Date(reading.at),
          cycle_key: verdict.fields.cycle_key,
        });
      }
      Object.assign(fields, verdict.fields);
    } else if (verdict.recordReading && Number.isFinite(reading.at)) {
      const lastMs = ms(state.reading_at);
      if (!Number.isFinite(lastMs) || reading.at > lastMs) fields.reading_at = new Date(reading.at);
    }

    if (existing) await LanternState.update(fields, { where: { identity_key: key } });
    else await LanternState.create({ ...state, ...fields });
    await writeTransitions(transitions);
    if (transitions.length || !existing) bump();
    // New to the engine is not new to the network: SELMOS may have known it.
    if (fields.first_heard_source === 'heartbeat') {
      await verifyFirstHeard({ keys: [key] }).catch((error) =>
        console.warn('[lantern-state] first-heard check failed:', error.message),
      );
    }
    return { ...state, ...fields, skipped: verdict.skip || null };
  });
}

/*
 * Backend-initiated transitions: every lantern whose lit cycle started or
 * ended since its state was last set. Idempotent per cycle boundary
 * (cycle_key), so the same pass also catches up after a restart.
 */
/*
 * For the lanterns about to cross a switch-on: the operating state each one
 * was in when its previous lit cycle ended (the last OPERATING transition
 * before that cycle's switch-off; the switch-off itself is excluded). One
 * indexed query per distinct switch-off time, only at a switch-on.
 */
export async function lastCycleStatesFor(rows = [], windows = new Map(), nowMs = Date.now()) {
  const byPrevEnd = new Map();
  for (const row of rows) {
    const cycle = cycleAt(windows.get(row.identity_key) || {}, nowMs);
    if (cycle.kind !== 'START' || row.cycle_key === cycle.key) continue;
    const prevEndMs = cycle.offAt - DAY_MS;
    if (!byPrevEnd.has(prevEndMs)) byPrevEnd.set(prevEndMs, []);
    byPrevEnd.get(prevEndMs).push(row.identity_key);
  }
  const states = new Map();
  for (const [prevEndMs, keys] of byPrevEnd) {
    const found = await sequelize.query(
      `
      SELECT DISTINCT ON (identity_key) identity_key, to_state
      FROM lantern_state_transitions
      WHERE kind = 'OPERATING' AND identity_key IN (:keys) AND effective_at < :prevEnd
      ORDER BY identity_key, effective_at DESC, id DESC
    `,
      { replacements: { keys, prevEnd: new Date(prevEndMs) }, type: QueryTypes.SELECT },
    );
    for (const row of found) states.set(row.identity_key, upper(row.to_state));
  }
  return states;
}

export async function runCycleBoundaries({ nowMs = Date.now() } = {}) {
  const rows = await LanternState.findAll({ raw: true });
  if (!rows.length) return { checked: 0, changed: 0 };
  const windows = await windowsFor(rows.map((row) => row.identity_key));
  const lastCycleStates = await lastCycleStatesFor(rows, windows, nowMs);
  const updates = [];
  const transitions = [];
  for (const row of rows) {
    const window = windows.get(row.identity_key) || {};
    const verdict =
      decideBoundary(row, window, nowMs, {
        lastCycleState: lastCycleStates.get(row.identity_key),
      }) ||
      decideDayOnExpiry(row, window, nowMs) ||
      decideSwitchOnExpiry(row, window, nowMs);
    if (!verdict) continue;
    updates.push({ key: row.identity_key, fields: verdict.fields });
    if (!verdict.marksOnly && verdict.fields.operating_state !== upper(row.operating_state)) {
      transitions.push({
        identity_key: row.identity_key,
        kind: 'OPERATING',
        from_state: row.operating_state,
        to_state: verdict.fields.operating_state,
        source: 'SCHEDULE',
        confirmed: false,
        reason: verdict.fields.state_reason,
        effective_at: verdict.fields.state_since,
        cycle_key: verdict.fields.cycle_key,
      });
    } else if (!verdict.marksOnly) {
      transitions.push({
        identity_key: row.identity_key,
        kind: 'OPERATING',
        from_state: row.operating_state,
        to_state: verdict.fields.operating_state,
        source: 'SCHEDULE',
        confirmed: false,
        reason: `${verdict.fields.state_reason}_restated`,
        effective_at: verdict.fields.state_since,
        cycle_key: verdict.fields.cycle_key,
      });
    }
  }
  // Grouped by identical field values, so a boundary is one statement per
  // timetable rather than one per lantern.
  const groups = new Map();
  for (const { key, fields } of updates) {
    const signature = JSON.stringify(fields);
    if (!groups.has(signature)) groups.set(signature, { fields, keys: [] });
    groups.get(signature).keys.push(key);
  }
  for (const { fields, keys } of groups.values()) {
    await LanternState.update(fields, { where: { identity_key: keys } });
  }
  await writeTransitions(transitions);
  if (transitions.length) bump();
  return {
    checked: rows.length,
    changed: transitions.length,
    marked: updates.length - transitions.length,
  };
}

/*
 * First run: a state for every lantern the engine heard in the last 48 h,
 * from its rule state and the reading behind it, so the map has one before
 * the next heartbeat. Lanterns already in the table are left alone.
 */
export async function backfillLanternStates({ nowMs = Date.now() } = {}) {
  const rows = await sequelize.query(
    `
    SELECT s.identity_key, s.node_id, s.status, s.active_rule_id, s.first_active_at, s.last_source_timestamp, s.latest_decision
    FROM streetlight_rule_states s
    LEFT JOIN lantern_states l ON l.identity_key = upper(s.identity_key)
    WHERE l.identity_key IS NULL
      AND s.last_source_timestamp > :since
  `,
    { replacements: { since: new Date(nowMs - HEALTH_FRESH_MS) }, type: QueryTypes.SELECT },
  );
  let created = 0;
  for (const row of rows) {
    const decision = row.latest_decision || {};
    await recordHeartbeatState({
      identityKey: row.identity_key,
      nodeId: row.node_id,
      canonical: {
        source_timestamp: decision.source_timestamp || row.last_source_timestamp,
        ack_code: decision.ack_code,
      },
      decision,
      ruleState: row,
    });
    created += 1;
  }
  return { created };
}

/*
 * Open faults without their own record -- every lantern backfilled before the
 * fault fields existed. fault_since from the rule engine's first_active_at;
 * fault_checked_at from the latest stored reading in the last 72 h that could
 * test the fault (canRetestFault's conditions, in SQL). One indexed probe per
 * fault, about 400 of them.
 */
export async function repairFaultRecords() {
  const [result] = await sequelize
    .query(
      `
    WITH faults AS (
      SELECT l.identity_key, l.health_rule_id, s.first_active_at
      FROM lantern_states l
      LEFT JOIN streetlight_rule_states s ON upper(s.identity_key) = l.identity_key
      WHERE l.health_state = 'FAULTY' AND l.fault_checked_at IS NULL
    ), checks AS (
      SELECT f.identity_key, f.first_active_at, x.at AS checked_at
      FROM faults f
      LEFT JOIN LATERAL (
        SELECT o.source_timestamp AS at
        FROM canonical_node_observations o
        WHERE o.identity_key = f.identity_key
          AND o.data_source = 'CANONICAL_HEARTBEAT_V1'
          AND o.source_timestamp > now() - interval '72 hours'
          AND CASE
            WHEN f.health_rule_id IN ('R08', 'R09', 'R17') THEN
              o.canonical_payload ->> 'lamp_ctrl' = '1' AND coalesce((o.canonical_payload ->> 'vrms')::float, 0) >= ${MAINS_MIN_VRMS}
            WHEN f.health_rule_id = 'R18' THEN
              o.canonical_payload ->> 'lamp_ctrl' = '0' AND coalesce((o.canonical_payload ->> 'vrms')::float, 0) >= ${MAINS_MIN_VRMS}
            WHEN f.health_rule_id = 'R05' THEN
              o.canonical_payload ->> 'lamp_ctrl' = '1' OR coalesce((o.canonical_payload ->> 'power_w')::float, 0) > 10
            WHEN f.health_rule_id IN ('R06', 'R12', 'R13', 'R14', 'R16') THEN true
            ELSE coalesce((o.canonical_payload ->> 'vrms')::float, 0) >= ${MAINS_MIN_VRMS}
          END
        ORDER BY o.source_timestamp DESC
        LIMIT 1
      ) x ON true
    )
    UPDATE lantern_states l
    SET fault_since = coalesce(c.first_active_at, l.health_since),
        health_since = coalesce(c.first_active_at, l.health_since),
        fault_checked_at = coalesce(c.checked_at, c.first_active_at, l.health_since)
    FROM checks c
    WHERE l.identity_key = c.identity_key
    RETURNING l.identity_key
  `,
      { type: QueryTypes.SELECT },
    )
    .then((rows) => [rows.length]);
  if (result) bump();
  return { repaired: result };
}

/* ----------------------------------------------------------------- reading */

let cache = { at: 0, revision: -1, byKey: new Map() };
const CACHE_TTL_MS = 15 * 1000;

export async function loadLanternStates({ nowMs = Date.now() } = {}) {
  const current = lanternStateRevision(nowMs);
  if (cache.revision === current && nowMs - cache.at < CACHE_TTL_MS) return cache.byKey;
  const rows = await LanternState.findAll({ raw: true });
  const byKey = new Map();
  for (const row of rows) {
    for (const key of [row.identity_key, row.node_id].map(upper).filter(Boolean)) {
      if (!byKey.has(key)) byKey.set(key, row);
    }
  }
  cache = { at: nowMs, revision: current, byKey };
  return byKey;
}

// The current sensor's history for the rule engine (currentSensorVerdict),
// from the same cached rows the overview reads: no query per heartbeat.
export async function currentSensorHistory(identityKey, { nowMs = Date.now() } = {}) {
  const key = upper(identityKey);
  if (!key) return null;
  const row = (await loadLanternStates({ nowMs })).get(key);
  if (!row) return null;
  return {
    alive_at: row.isen_alive_at ? new Date(row.isen_alive_at).toISOString() : null,
    watch_since: row.isen_watch_since ? new Date(row.isen_watch_since).toISOString() : null,
  };
}

// A lantern's timetable from the cycle instants stored on its state, so the
// overlay (40k points) never waits on a profile lookup.
const windowOfState = (state = {}) => {
  const onMs = ms(state.cycle_on_at);
  const offMs = ms(state.cycle_off_at);
  if (!Number.isFinite(onMs) || !Number.isFinite(offMs)) return {};
  const minute = (atMs) =>
    Math.floor(((((atMs + MYT_OFFSET_MS) % DAY_MS) + DAY_MS) % DAY_MS) / MINUTE_MS);
  return { onMinute: minute(onMs), offMinute: minute(offMs) };
};

/*
 * An open fault's check record for a person: its freshness, when it started,
 * when a reading last tested it, and how many lit cycles have started since
 * without one. Two or more is a node silent through two nights, or a fault
 * nobody can see any more: worth a site check, not to be read as fixed.
 */
export function faultCheckSummary(state, nowMs = Date.now()) {
  if (!state) return null;
  const window = windowOfState(state);
  const freshness = faultFreshness(state, window, nowMs);
  if (!freshness) return null;
  const checkedMs = ms(state.fault_checked_at);
  let nightsUnchecked = 0;
  if (Number.isFinite(checkedMs)) {
    const cycle = cycleAt(window, nowMs);
    for (let onAt = cycle.onAt; onAt > checkedMs && nightsUnchecked < 60; onAt -= DAY_MS)
      nightsUnchecked += 1;
  }
  return {
    freshness,
    rule_id: state.health_rule_id || null,
    fault_since: state.fault_since ? new Date(state.fault_since).toISOString() : null,
    fault_checked_at: Number.isFinite(checkedMs) ? new Date(checkedMs).toISOString() : null,
    nights_unchecked: nightsUnchecked,
    needs_site_check: freshness === 'UNVERIFIED' || nightsUnchecked >= 2,
  };
}

/*
 * Newly Installed (user, 2026-10-15): a lantern installed within the last
 * N days, drawn in its usual colour with a green ring and badge. N is the
 * highlight period an administrator sets (30-180, default 90:
 * assetLifecycleSettingsService); past it the marker goes by itself.
 * Its installation date is the first of:
 *
 *   asset_register  the installation date a person entered in the asset
 *                   register (inventory_assets.installed_at)
 *   replaced        the day it was replaced on site through a lifecycle
 *                   review (field report closed as replaced), when newer
 *   first_heard     the day its node was first heard on the network -- live
 *                   from its first reading ever ('heartbeat'), or from the rule
 *                   engine's first record of it once tracking had begun
 *                   ('engine_history', backfillFirstHeard) -- moved back to
 *                   any earlier sighting in SELMOS or the old heartbeats table
 *                   (verifyFirstHeard)
 *
 * The devices table's registered_at is NOT used: the automatic gateway
 * adoption created 2,236 device rows on 5-18 Oct, which would make nearly
 * every S3 lantern look new. Nor is the engine's own record enough: SELMOS
 * filed hundreds of lanterns under a placeholder lantern id ('1', '2'), so
 * the engine first kept a record under a lantern's own id only when its
 * gateway joined the canonical feed -- 7CB9, reporting in SELMOS since 27 Aug,
 * looked installed on 9 Oct (51 of 56 such "new" nodes, 15 Oct). A node
 * already there when tracking began is 'baseline' and never new.
 */
// The rule engine's records start the week of 24 Aug 2026 (2,420 nodes at
// once); a record made after this is a node first heard after tracking began.
export const FIRST_HEARD_TRACKING_BASELINE =
  process.env.FIRST_HEARD_TRACKING_BASELINE || '2026-09-01T00:00:00+08:00';
const NOT_INSTALLED_LIFECYCLES = new Set(['decommissioned']);
// A first sighting after tracking began; 'baseline' is the one that is not.
const FIRST_HEARD_SOURCES = ['heartbeat', 'engine_history', 'selmos_history', 'legacy_history'];

export function installationOf(
  state,
  asset,
  {
    nowMs = Date.now(),
    fieldReportType = null,
    days = currentNewlyInstalledDays(),
    replacedAt = null,
  } = {},
) {
  let installedAt = null;
  let source = null;
  const assetMs = ms(asset?.installed_at);
  if (Number.isFinite(assetMs)) {
    installedAt = assetMs;
    source = 'asset_register';
  } else if (
    state &&
    FIRST_HEARD_SOURCES.includes(state.first_heard_source) &&
    Number.isFinite(ms(state.first_heard_at))
  ) {
    installedAt = ms(state.first_heard_at);
    source = 'first_heard';
  }
  // Replaced on site through a lifecycle review ("Replace asset"): a newer
  // lantern than any date above, so it is new from the replacement.
  const replacedMs = ms(replacedAt);
  if (Number.isFinite(replacedMs) && (installedAt === null || replacedMs > installedAt)) {
    installedAt = replacedMs;
    source = 'replaced';
  }
  if (installedAt === null) return null;
  const isNew =
    nowMs - installedAt <= days * DAY_MS &&
    installedAt <= nowMs &&
    !NOT_INSTALLED_LIFECYCLES.has(String(fieldReportType || ''));
  return { installedAt, source, isNew };
}

/*
 * The first-heard record for lanterns that do not have one yet: from the rule
 * engine's own first record of the identity (streetlight_rule_states
 * .created_at, one row each, no history scan) when that came after tracking
 * began, else 'baseline'. Cheap; run at boot and hourly.
 */
export async function backfillFirstHeard() {
  const [, meta] = await sequelize.query(
    `
    UPDATE lantern_states l
    SET first_heard_at = CASE WHEN s.created_at > :baseline THEN s.created_at ELSE NULL END,
        first_heard_source = CASE WHEN s.created_at > :baseline THEN 'engine_history' ELSE 'baseline' END
    FROM streetlight_rule_states s
    WHERE upper(s.identity_key) = l.identity_key
      AND l.first_heard_source IS NULL
  `,
    { replacements: { baseline: FIRST_HEARD_TRACKING_BASELINE } },
  );
  const updated = Number(meta?.rowCount ?? meta ?? 0);
  if (updated) bump();
  const { corrected } = await verifyFirstHeard();
  return { updated, corrected };
}

/*
 * A first-heard date is only the first time WE heard the node on the
 * canonical feed. Moved back to the earliest sighting anywhere else: the
 * SELMOS roster (its row is made when SELMOS first lists a node -- the
 * readings table holds the same answer but costs ~0.7 s a node cold) and
 * the old heartbeats table. One before tracking began makes it 'baseline'.
 * Index lookups per candidate node (a few dozen, 15 Oct), so it runs with
 * the hourly fill and once at a node's first reading. `keys` limits it.
 */
export async function verifyFirstHeard({ keys = null } = {}) {
  const only = keys ? [...new Set(keys.map(upper).filter(Boolean))] : null;
  if (only && !only.length) return { corrected: 0 };
  const [, meta] = await sequelize.query(
    `
    WITH candidates AS (
      SELECT l.identity_key, upper(coalesce(l.node_id, l.identity_key)) AS node_id, l.first_heard_at
      FROM lantern_states l
      WHERE l.first_heard_source IN (:sources)
        AND l.first_heard_at IS NOT NULL
        ${only ? 'AND l.identity_key IN (:keys)' : ''}
    ), sightings AS (
      SELECT c.identity_key, c.first_heard_at,
        (SELECT min(s.created_at) FROM selmos_node_statuses s
          WHERE s.node_id IN (c.node_id, c.identity_key, lower(c.node_id))) AS selmos_at,
        LEAST(
          (SELECT h.created_at FROM heartbeats h WHERE upper(h.node_id::text) = c.node_id ORDER BY h.created_at LIMIT 1),
          (SELECT h.created_at FROM heartbeats h WHERE upper(h.node_id::text) = c.identity_key ORDER BY h.created_at LIMIT 1)
        ) AS legacy_at
      FROM candidates c
    )
    UPDATE lantern_states l
    SET first_heard_at = LEAST(x.selmos_at, x.legacy_at),
        first_heard_source = CASE
          WHEN LEAST(x.selmos_at, x.legacy_at) <= :baseline THEN 'baseline'
          WHEN x.legacy_at IS NULL OR x.selmos_at <= x.legacy_at THEN 'selmos_history'
          ELSE 'legacy_history'
        END
    FROM sightings x
    WHERE l.identity_key = x.identity_key
      AND LEAST(x.selmos_at, x.legacy_at) < x.first_heard_at
  `,
    {
      replacements: {
        sources: FIRST_HEARD_SOURCES,
        keys: only,
        baseline: FIRST_HEARD_TRACKING_BASELINE,
      },
    },
  );
  const corrected = Number(meta?.rowCount ?? meta ?? 0);
  if (corrected) bump();
  return { corrected };
}

// The asset register's installation dates (a handful of rows), cached a minute.
let assetCache = { at: 0, byKey: new Map() };
export async function loadInstalledAssets({ nowMs = Date.now() } = {}) {
  if (nowMs - assetCache.at < 60 * 1000) return assetCache.byKey;
  const rows = await sequelize.query(
    `
    SELECT lantern_id, eui64, installed_at FROM inventory_assets WHERE installed_at IS NOT NULL
  `,
    { type: QueryTypes.SELECT },
  );
  const byKey = new Map();
  for (const row of rows) {
    for (const key of [row.lantern_id, row.eui64].map(upper).filter(Boolean)) {
      const known = byKey.get(key);
      if (!known || ms(row.installed_at) > ms(known.installed_at)) byKey.set(key, row);
    }
  }
  assetCache = { at: nowMs, byKey };
  return byKey;
}

const POINT_KEYS = ['identity_key', 'node_id', 'eui64', 'lantern_id'];
const PLACEHOLDER_KEYS = new Set(['DEFAULT', 'NULL', '-', '1', '2']);

/*
 * Stamps every overview point with its resolved state and returns the
 * operating counts. A point the state table does not know (never heard by
 * the engine) is UNKNOWN.
 */
export function applyLanternStateOverlay(
  points = [],
  byKey = new Map(),
  {
    nowMs = Date.now(),
    hideDiagnostics = false,
    assets = new Map(),
    newlyInstalledDays = currentNewlyInstalledDays(),
    replacements = new Map(),
  } = {},
) {
  const counts = {
    ON: 0,
    OFF: 0,
    UNKNOWN: 0,
    LIFECYCLE: 0,
    inferred_on: 0,
    inferred_off: 0,
    faulty_on: 0,
    fault_freshness: { NEW: 0, RECONFIRMED: 0, CARRIED_OVER: 0, UNVERIFIED: 0 },
    // Inside UNKNOWN: lighting that cannot be verified (Node Fault Matrix 7/8).
    unverified: 0,
    newly_installed: 0,
    // Decommissioned lanterns hidden from the live map: in no other count.
    hidden_from_map: 0,
  };
  for (const point of points) {
    let state = null;
    for (const field of POINT_KEYS) {
      const key = upper(point[field]);
      if (!key || PLACEHOLDER_KEYS.has(key)) continue;
      state = byKey.get(key);
      if (state) break;
    }
    const resolved = resolveDisplayState(state, {
      lifecycle: Boolean(point.field_report_id),
      nowMs,
      hideDiagnostics,
    });
    point.operating_state = resolved.operating;
    point.display_state = resolved.display;
    // True only on a lantern whose lighting cannot be verified (shown
    // Unverified, judged UNKNOWN); null on every other point, so the packed
    // map payload carries it at almost no cost.
    point.lighting_unverified = resolved.display === 'UNVERIFIED' ? true : null;
    point.health_state = resolved.health;
    // Out of service under a field report: the operating state above is
    // LIFECYCLE, so the one it is in underneath goes alongside for the
    // lantern's card (user mock-ups, 20 Oct: an Accident lantern still shows
    // ON or OFF). Null on every other point.
    point.lifecycle_operating_state = point.field_report_id
      ? resolveDisplayState(state, { nowMs, hideDiagnostics }).operating
      : null;
    point.state_source = state
      ? upper(state.state_source) === 'SCHEDULE'
        ? 'schedule'
        : 'telemetry'
      : null;
    point.state_confirmed = state ? !resolved.inferred : null;
    point.state_since = state?.state_since ? new Date(state.state_since).toISOString() : null;
    point.state_reason = state?.state_reason || null;
    point.health_validated_at = state?.health_validated_at
      ? new Date(state.health_validated_at).toISOString()
      : null;
    point.cycle_on_at = state?.cycle_on_at ? new Date(state.cycle_on_at).toISOString() : null;
    point.cycle_off_at = state?.cycle_off_at ? new Date(state.cycle_off_at).toISOString() : null;
    // The open fault's freshness, against the lantern's own cycle (its stored
    // cycle instants stand in for its timetable).
    const freshness =
      state && resolved.health !== 'UNKNOWN'
        ? faultFreshness(state, windowOfState(state), nowMs)
        : null;
    point.fault_freshness = freshness;
    point.fault_since =
      freshness && state.fault_since ? new Date(state.fault_since).toISOString() : null;
    point.fault_checked_at =
      freshness && state.fault_checked_at ? new Date(state.fault_checked_at).toISOString() : null;
    if (freshness) counts.fault_freshness[freshness] += 1;
    // Newly Installed: from the asset register, else when it was first heard.
    let asset = null;
    for (const field of ['lantern_id', 'eui64', 'node_id', 'identity_key']) {
      const key = upper(point[field]);
      if (key && !PLACEHOLDER_KEYS.has(key) && assets.has(key)) {
        asset = assets.get(key);
        break;
      }
    }
    // Replaced through a lifecycle review: matched like a field report, on
    // the node, never the lantern id.
    let replacedAt = null;
    if (replacements.size) {
      for (const field of ['node_id', 'eui64', 'identity_key']) {
        const key = upper(point[field]).replace(/^0X/, '');
        if (key && !PLACEHOLDER_KEYS.has(key) && replacements.has(key)) {
          replacedAt = replacements.get(key);
          break;
        }
      }
    }
    const installation = installationOf(state, asset, {
      nowMs,
      fieldReportType: point.field_report_id ? point.field_report_type : null,
      days: newlyInstalledDays,
      replacedAt,
    });
    point.installed_at = installation ? new Date(installation.installedAt).toISOString() : null;
    point.installed_source = installation?.source || null;
    // Only a lantern the map can draw: the nodes with no position are test
    // and OTBR nodes the gateway adoption skipped (lat 0, 15 Oct).
    const placed =
      Number(point.lat) !== 0 &&
      Number.isFinite(Number(point.lat)) &&
      Number(point.lng) !== 0 &&
      Number.isFinite(Number(point.lng));
    point.newly_installed = installation?.isNew === true && placed;
    if (point.newly_installed) counts.newly_installed += 1;
    if (point.field_report_hidden === true) {
      counts.hidden_from_map += 1;
      continue;
    }
    counts[resolved.operating] = (counts[resolved.operating] || 0) + 1;
    if (resolved.inferred && resolved.operating === 'ON') counts.inferred_on += 1;
    if (resolved.inferred && resolved.operating === 'OFF') counts.inferred_off += 1;
    if (resolved.display === 'FAULTY') counts.faulty_on += 1;
    if (resolved.display === 'UNVERIFIED') counts.unverified += 1;
  }
  return counts;
}

/*
 * A lantern's operating state at past instants, from the transitions, for the
 * historical views. Map identity -> { state, source, confirmed } as of `atMs`,
 * for the identities that have a transition before it.
 */
export async function operatingStatesAt(identities = [], atMs) {
  const keys = [...new Set(identities.map(upper).filter(Boolean))];
  if (!keys.length || !Number.isFinite(atMs)) return new Map();
  const rows = await sequelize.query(
    `
    SELECT DISTINCT ON (identity_key) identity_key, to_state, source, confirmed, effective_at
    FROM lantern_state_transitions
    WHERE kind = 'OPERATING' AND identity_key IN (:keys) AND effective_at <= :at
    ORDER BY identity_key, effective_at DESC, id DESC
  `,
    { replacements: { keys, at: new Date(atMs) }, type: QueryTypes.SELECT },
  );
  return new Map(
    rows.map((row) => [
      row.identity_key,
      { state: row.to_state, source: row.source, confirmed: row.confirmed, at: row.effective_at },
    ]),
  );
}

/* --------------------------------------------------------------- scheduler */

let schedulerTimer = null;

// Each pass starts this long after the top of a minute, so a 19:00 switch-on
// is applied at 19:00:01 rather than wherever in the minute the server
// happened to boot (19:00:17 on 19 Oct; anywhere up to 19:00:59).
const PASS_OFFSET_MS = 1000;
export const msUntilNextPass = (nowMs = Date.now(), intervalMs = 60 * 1000) => {
  const next = Math.floor(nowMs / intervalMs) * intervalMs + intervalMs + PASS_OFFSET_MS;
  return next - nowMs > intervalMs ? next - nowMs - intervalMs : next - nowMs;
};

export function startLanternStateScheduler({ intervalMs = 60 * 1000, io = null } = {}) {
  if (schedulerTimer) return;
  let running = false;
  const run = async () => {
    // A pass slower than the interval is not overlapped by the next one.
    if (running) return;
    // Only the copy holding the lead (runtime/leadership.js).
    if (!holdsLead()) return;
    running = true;
    const startedMs = Date.now();
    try {
      const result = await runCycleBoundaries();
      if (result.changed) {
        // A boundary moves thousands of lanterns at once: the overview's
        // overlay is rebuilt for the next request rather than within the
        // revision step, and open maps are told to fetch it now instead of at
        // their next one-minute poll (realtime.js, lantern-state:cycle-update).
        forceLanternStateRevision();
        io?.emit?.('lantern-state:cycle-update', {
          changed: result.changed,
          at: new Date().toISOString(),
        });
        console.log(
          `[lantern-state] cycle transitions: ${result.changed} of ${result.checked} in ${Date.now() - startedMs} ms`,
        );
      }
    } catch (error) {
      console.warn('[lantern-state] cycle pass failed:', error.message);
    } finally {
      running = false;
    }
  };
  // On the minute, re-aimed every pass so it never drifts off it.
  const scheduleNext = () => {
    schedulerTimer = setTimeout(
      async () => {
        await run();
        scheduleNext();
      },
      msUntilNextPass(Date.now(), intervalMs),
    );
    schedulerTimer.unref?.();
  };
  (async () => {
    try {
      const { created } = await backfillLanternStates();
      if (created) console.log(`[lantern-state] backfilled ${created} lantern states`);
      const { repaired } = await repairFaultRecords();
      if (repaired) console.log(`[lantern-state] fault records repaired: ${repaired}`);
      const { updated, corrected } = await backfillFirstHeard();
      if (updated) console.log(`[lantern-state] first-heard records filled: ${updated}`);
      if (corrected)
        console.log(`[lantern-state] first-heard moved to an earlier sighting: ${corrected}`);
    } catch (error) {
      console.warn('[lantern-state] backfill failed:', error.message);
    }
    await run();
    scheduleNext();
    // States created since boot (backfilled, not first-ever readings) get
    // their first-heard record from the engine's history within the hour.
    setInterval(
      () =>
        (holdsLead() ? backfillFirstHeard() : Promise.resolve()).catch((error) =>
          console.warn('[lantern-state] first-heard fill failed:', error.message),
        ),
      60 * 60 * 1000,
    ).unref?.();
  })();
}
