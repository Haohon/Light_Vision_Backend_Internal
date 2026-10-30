/*
 * What each lantern shows on the live map: its status, the OFF reasons, the
 * warning and issue counts.
 *
 * Moved verbatim out of analyticsController.js (split 30 Oct 2026). That file
 * still exports every name it did, so its importers are unchanged.
 */
import { DEFAULT_V2_CONFIG } from '../../services/streetlightRuleEngineV2.js';
import { isLitByPower } from '../../services/engineLampBand.js';
import { isAheadOfClock } from '../../utils/deviceClock.js';
import {
  EXPECTED_ON_START_HOUR,
  isExpectedLanternOn,
  isFreshObservationTime,
  isLanternOperationWindow,
  isWithinHourWindow,
  lastReadingMs,
  malaysiaHourFraction,
  NIGHT_DETECTION_START_HOUR,
  POST_WINDOW_RESET_HOUR,
  toNumber,
} from './shared.js';

export function overviewStatusForFeature(props = {}) {
  const hasV2Authority =
    String(props.classification_authority || '')
      .trim()
      .toLowerCase() === 'streetlight_rule_engine_v2';
  // Connectivity is no longer folded into the operational state here. A silent
  // controller means the reading below is old, not that the lantern changed,
  // so this maps the record's own evidence to a state and nothing else.
  // Whether that evidence is recent enough to be worth reporting at all is
  // resolveOverviewLanternStatus's decision, not this function's.
  if (hasV2Authority) {
    const lifecycle = String(props.lifecycle_status || '').toUpperCase();
    const ruleId = String(props.active_rule_id || '').toUpperCase();
    // Under-voltage is a warning, not a fault, so it is excluded here and the
    // lantern is projected below as if it were normal: it keeps whatever
    // ON/DIM/OFF state its own reading says it is in. The warning itself
    // travels separately (`warning_rule_id` on the point). Returning a fault
    // status here is what painted 894 lit lanterns red and put them in Active
    // Issues -- 17% of every issue on the map.
    const isWarningOnly = ruleId === 'R10';
    // A latched R12 on a lantern its own timetable expects OFF is the
    // scheduled de-energisation, not an outage. The engine stops asserting it
    // going forward (see streetlightRuleEngineV2), but a fault latched before
    // that -- or on a node that has since gone quiet and cannot clear it --
    // must not keep being presented as CRITICAL either. Same test on both
    // sides: the lantern's expectation, not the clock.
    //
    // `expected_lantern_on` here is isExpectedLanternOn's resolved answer, so
    // it is always a definite boolean; `expected_on` is the same value under
    // the name the point payload carries.
    const expectsLit = props.expected_lantern_on ?? props.expected_on;
    const isScheduledSupplyOff = ruleId === 'R12' && expectsLit === false;
    if (lifecycle === 'ACTIVE' && !isWarningOnly && !isScheduledSupplyOff) {
      if (['R05', 'R07', 'R19'].includes(ruleId)) return 'sensor_fault';
      if (ruleId === 'R16') return 'incomplete_telemetry';
      if (['R06', 'R17', 'R18', 'R20', 'R21', 'R22'].includes(ruleId)) return 'node_fault';
      if (['R08', 'R09'].includes(ruleId)) return 'faulty';
      if (['R11', 'R15'].includes(ruleId)) return 'supply_fault';
      if (ruleId === 'R12') return 'power_loss';
      if (ruleId === 'R13') return 'blackout';
      if (ruleId === 'R14') return 'asset_fault';
    }
    // A warning does not stop the lantern having a real lit state, so the
    // projections below run for it exactly as they do for a NORMAL lifecycle.
    const projectedLifecycle = isWarningOnly || isScheduledSupplyOff ? 'NORMAL' : lifecycle;
    // 19:00 carry-over (powerUpCarryOverService.js): an S3 node that powered
    // up before the cycle and was lit at the end of the last one is shown that
    // way until its first reading of this cycle, not by the dark power-up
    // reading the projections below would read. Faults above still win.
    const carriedState = String(props.power_up_carry_state || '').toLowerCase();
    if (
      (carriedState === 'on' || carriedState === 'dim') &&
      (lifecycle !== 'ACTIVE' || isWarningOnly || isScheduledSupplyOff)
    ) {
      return carriedState;
    }
    const normalRule = String(props.rule_id || '').toUpperCase();
    const directPowerValue = props.pwr ?? props.power ?? props.active_power;
    const directPower =
      directPowerValue === null || directPowerValue === undefined || directPowerValue === ''
        ? null
        : Number(directPowerValue);
    const effectiveCommand = String(props.effective_command || '').toUpperCase();
    const expectedOn = props.expected_lantern_on === true || props.expected_on === true;
    // The SELMOS normalizer resolves lamp state against a 30W lamp-load
    // threshold corroborated by current, which is stronger evidence than the
    // 10W parasitic-draw boundary below. A standby reading landing between the
    // two thresholds must not be projected as ON while the normalizer, and the
    // point's own actual_state, both report OFF.
    const reportedLampState = String(
      props.lantern_actual_state || props.lamp_state || props.actual_state || '',
    )
      .trim()
      .toLowerCase();
    // The engine's day burner as it has it (one reading raises it, one
    // clears it). Until 23 Oct this re-checked the newest reading against a
    // copy of the R04 row on the retired V2 engine's 10 W line, and showed
    // the engine's day burner as ON or OFF when the copy disagreed.
    if (lifecycle === 'ACTIVE' && ruleId === 'R04') return 'day_burning';
    // Parliament status is refreshed more frequently than some persisted
    // normal rule rows. Apply the V2 10 W boundary to the newest direct
    // electrical value so a stale R02/R03 cannot inflate live ON aggregates.
    // ACTIVE fault rules above remain authoritative.
    if (projectedLifecycle === 'NORMAL' && Number.isFinite(directPower)) {
      // Lit by the engine's lamp band (engineLampBand.js). A day burner is the
      // engine's own (R04, above), never this projection's.
      if (!isLitByPower(directPower)) return 'off';
      if (expectedOn) return effectiveCommand === 'DIM' || normalRule === 'R03' ? 'dim' : 'on';
      if (reportedLampState === 'off') return 'off';
      if (effectiveCommand === 'DIM' || normalRule === 'R03') return 'dim';
      return 'on';
    }
    if (projectedLifecycle === 'NORMAL' && normalRule === 'R02') return 'on';
    if (projectedLifecycle === 'NORMAL' && normalRule === 'R03') return 'dim';
    if (projectedLifecycle === 'NORMAL' && normalRule === 'R01') return 'off';
    // V2 has deliberately held valid-but-contradictory evidence, so no rule may
    // be asserted here and the legacy power-only heuristic must not run. The
    // normalizer's lamp state is a measured fact rather than a legacy guess,
    // so report it when definite. This keeps the status panel on the same value
    // the lantern details card shows for the same record; previously these
    // records became an 'unknown' bucket the UI rendered as OFF.
    if (['on', 'dim', 'off'].includes(reportedLampState)) return reportedLampState;
    return 'unknown';
  }

  // Only ACTIVE V2 rules above become faults. Any legacy candidate falls
  // through to its physical ON/DIM/OFF state until a valid observation is
  // evaluated under the current one-heartbeat policy.
  const powerValue = props.pwr ?? props.power;
  if (powerValue !== null && powerValue !== undefined && powerValue !== '') {
    const power = toNumber(powerValue);
    if (!isLitByPower(power)) return 'off';
    const effectiveCommand = String(props.effective_command || '').toUpperCase();
    const lampState = String(
      props.lantern_actual_state || props.lamp_state || props.actual_state || '',
    )
      .trim()
      .toLowerCase();
    if (lampState === 'off') return 'off';
    return effectiveCommand === 'DIM' || lampState === 'dim' ? 'dim' : 'on';
  }

  const lampState = String(
    props.lantern_actual_state || props.lamp_state || props.actual_state || '',
  )
    .trim()
    .toLowerCase();
  if (['on', 'dim', 'off'].includes(lampState)) return lampState;

  const currentState = String(props.current_state || props.status || '')
    .trim()
    .toLowerCase();
  if (['on', 'dim', 'off'].includes(currentState)) return currentState;

  if (props.actual_lantern_on === false) return 'off';
  if (props.actual_lantern_on === true) {
    const brightness = toNumber(props.brightness ?? props.dim_level);
    return brightness > 0 && brightness < 100 ? 'dim' : 'on';
  }

  // A provider record with no electrical output fields is operationally OFF;
  // records carrying no last-known evidence at all were classified Offline
  // above.
  return 'off';
}

// How old the newest reading may be before its state stops being worth
// presenting as "last known" at all. Staleness alone does not disqualify a
// reading -- that is the whole point of retaining it -- but a lantern that
// last reported months ago is not describing the street tonight, and
// reporting it as ON would put dead inventory into the headline counters.
//
// Matches MAP_LAST_STATUS_RETENTION_MS / LAST_STATUS_RETENTION_MS in the
// browser (src/components/MapView.jsx, src/utils/lanternStatus.js), which
// apply the same bound to the same records. Kept in step deliberately: when
// the two disagreed, a city rollup counted a lantern as ON that the group
// drill-down had already aged out, and the same parliament reported
// different ON figures at different zoom levels.
const LAST_KNOWN_STATE_RETENTION_MS = Math.max(
  60 * 60 * 1000,
  Number(process.env.ANALYTICS_LAST_KNOWN_RETENTION_MS || 48 * 60 * 60 * 1000),
);

// Whether this record carries a reading recent enough to stand as a
// last-known lantern state. A lantern that has never reported, or whose only
// reading predates the retention window, has nothing to retain and is
// genuinely Offline.
export function hasLastKnownStateEvidence(props = {}, nowMs = Date.now()) {
  const readingMs = lastReadingMs(props);
  if (!Number.isFinite(readingMs)) return false;
  if (isAheadOfClock(readingMs, nowMs)) return false;
  return Math.max(0, nowMs - readingMs) < LAST_KNOWN_STATE_RETENTION_MS;
}

// One authoritative live status per lantern.
//
// Draft5 Lantern Faulty Classification §1.1 gives fault classification exactly
// one owner. Every consumer of this snapshot -- the zone rollups, the summary
// status counters, and the browser -- must therefore read the same label for
// the same lantern. The label is resolved here once; downstream code may only
// map it into presentation buckets, never recompute it from telemetry.
export const OVERVIEW_STATUS_SOURCE = 'analytics_overview_v2';

const UNUSABLE_CONTROLLER_STATES = ['stale', 'offline', 'missing', 'invalid'];

// The morning reset -- the second bound on retention, beside the retention cap.
//
// Retention keeps a silent lantern's last state, which is the right answer
// while the window that state was observed in is still open: a lamp lit at
// 05:19 is still lit at 05:30 whether or not its radio spoke. It stops being
// the right answer once that window has closed. Every lantern is commanded
// off during the day, so a retained ON at 11:00 is not a state we still
// believe -- it is last night reprinted, and it put lit lanterns all over the
// daytime map with 17-hour-old heartbeats behind them.
//
// Three terms, all required:
//   * nothing fresh has arrived to say otherwise. A lantern that is genuinely
//     reporting ON at 11:00 is a day burner, not a leftover, and the engine
//     classifies it as one;
//   * a POST_WINDOW_RESET_HOUR has passed since the reading was taken, so the
//     window that reading belongs to has been closed out. Asked of the
//     reading, not of the clock: the state must not come back when the next
//     window opens on the strength of a heartbeat from before the reset;
// There is deliberately NO exception for a lantern whose own timetable still
// says it should be lit. There used to be, for a group on a later profile --
// but the expectation columns are written with the row rather than evaluated
// per instant, so a lantern that went quiet at 07:10 carries last night's
// expected_lantern_on=true / lantern_expected_pwm=100 into the morning with
// it. Measured at 09:15 on 2026-09-15: 128 of the 145 lit-state records
// claimed expected-on, against 215 in the whole 40,490-lantern fleet. The
// field meant to prove the lantern's own window was still open was the same
// leftover as the state it was protecting, and it kept 117 stale lanterns
// lit on the morning map.
//
// Only the plain lit states reset. A latched fault is not a statement about
// whether the lamp is lit, so neither silence nor the clock clears it -- see
// the 2026-09-10 state/freshness split. Resetting those here would empty
// Active Issues every morning and hide standing faults, which is exactly the
// behaviour that split was introduced to stop.
const POST_WINDOW_RESET_LIT_STATUSES = new Set(['on', 'dim']);

// Whether the clock is inside the daytime detection window: past the morning
// reset and before the night opens at NIGHT_DETECTION_START_HOUR. The end
// bound is the day-burner window's own 18:00 rather than the timetable's
// 19:00, so 18:00-18:59 counts as night -- a lantern that lights early and
// then goes quiet keeps its ON through that hour instead of being zeroed for
// an hour and lit again at 19:00.
export function isPastOperatingWindowReset(referenceDate = new Date()) {
  return isWithinHourWindow(
    malaysiaHourFraction(referenceDate),
    POST_WINDOW_RESET_HOUR,
    NIGHT_DETECTION_START_HOUR,
  );
}

// The most recent morning reset as a timestamp: today's 09:00 Malaysia once
// the clock is past it, yesterday's before that. Malaysia keeps no DST, so
// this is arithmetic on the hour-of-day and needs no calendar.
function lastMorningResetMs(nowMs = Date.now()) {
  const hour = malaysiaHourFraction(new Date(nowMs));
  if (!Number.isFinite(hour)) return null;
  const hoursSinceReset = (hour - POST_WINDOW_RESET_HOUR + 24) % 24;
  return nowMs - hoursSinceReset * 60 * 60 * 1000;
}

// Whether a morning reset has passed since this reading was taken -- i.e. the
// reading belongs to an operating window that has since been closed out.
//
// This is what makes the reset an event rather than a state the day passes
// through. Gated on the clock alone it un-did itself: node 0148, silent since
// 06:10, resolved to off all through the daylight hours and then came back on
// at 19:00 when the next window opened, still standing on the same heartbeat,
// by then 13 hours old. Once a 09:00 has gone by with nothing reported, only
// a new reading can light that lantern again.
//
// A reading with no usable timestamp counts as crossed: there is no window it
// can be shown to belong to. In practice hasLastKnownStateEvidence has
// already answered 'offline' for those before this is reached.
export function hasCrossedMorningReset(readingMs, nowMs = Date.now()) {
  if (!Number.isFinite(readingMs)) return true;
  const boundary = lastMorningResetMs(nowMs);
  return boundary === null ? false : readingMs < boundary;
}

export function applyPostWindowLitStateReset(props = {}, status, nowMs = Date.now()) {
  if (
    !POST_WINDOW_RESET_LIT_STATUSES.has(
      String(status || '')
        .trim()
        .toLowerCase(),
    )
  ) {
    return status;
  }
  const readingMs = lastReadingMs(props);
  if (isFreshObservationTime(readingMs, nowMs)) return status;
  if (!hasCrossedMorningReset(readingMs, nowMs)) return status;
  return 'off';
}

// The evening switch-on hold (user rule, 2026-10-07): no lantern is shown lit
// before the 19:00 switch-on. From then on its latest reading decides as
// before, so a lantern that lit at 18:53 shows ON at 19:00 without waiting for
// another heartbeat.
//
// Why: S3 feeders are energised from about 18:43, and some lamps light as soon
// as mains arrives. On 6 Oct, 8F17 and 8F1B lit themselves at 18:53 (lamp_ctrl
// 1, no GPS time fix, device clock at 00-00:00:00), and 9917 / 9869 drew lamp
// load while the supply was still at 85-121 V. Between 11 and 22 lanterns
// read ON this way before 19:00 every evening from 1 to 6 Oct.
//
// From 18:00 (NIGHT_DETECTION_START_HOUR; before that the browser's daytime
// window already shows such a reading as OFF) until EXPECTED_ON_START_HOUR, a
// lit state is served as OFF, which overviewOffReason files as scheduled. Lit
// states only: a fault stands (R18 "won't switch off" at 18:45 is still a
// fault). So does the switch-on carry-over, which is only set once the node's
// own switch-on has passed. The point carries the held state as
// switch_on_state, so the browser can show it at 19:00 itself rather than at
// its next refetch.
export function isBeforeEveningSwitchOn(referenceDate = new Date()) {
  const hour = malaysiaHourFraction(referenceDate);
  return (
    Number.isFinite(hour) && hour >= NIGHT_DETECTION_START_HOUR && hour < EXPECTED_ON_START_HOUR
  );
}

// The lit state the hold is keeping back ('on' or 'dim'), or null.
export function eveningSwitchOnHeldState(props = {}, status, nowMs = Date.now()) {
  const lit = String(status || '')
    .trim()
    .toLowerCase();
  if (!POST_WINDOW_RESET_LIT_STATUSES.has(lit)) return null;
  if (props.power_up_carry_state) return null;
  return isBeforeEveningSwitchOn(new Date(nowMs)) ? lit : null;
}

export function resolveOverviewLanternStatus(
  props = {},
  controllerStatus = null,
  nowMs = Date.now(),
) {
  const status = resolveObservedOverviewLanternStatus(props, controllerStatus, nowMs);
  return eveningSwitchOnHeldState(props, status, nowMs) ? 'off' : status;
}

// The state the lantern's evidence supports, before the evening hold.
function resolveObservedOverviewLanternStatus(
  props = {},
  controllerStatus = null,
  nowMs = Date.now(),
) {
  // Connectivity no longer outranks the electrical projection. The previous
  // product rule ("stale heartbeat shall be offline") rewrote the lantern's
  // state whenever its radio went quiet, so a lit lantern that missed an hour
  // of heartbeats was reported as OFF and a latched fault disappeared. State
  // and freshness are now two independent facts: this resolver reports the
  // last state actually observed, and the caller reports how old that
  // observation is (lanternDataFreshness below). A lantern with no reading at
  // all -- never reported, or a controller we have never reached -- still has
  // no state to report and stays Offline.
  //
  // The one bound on that: a reading has to be recent enough for its state to
  // still mean something. Past the retention window -- and for a lantern that
  // has never reported -- there is nothing to retain and Offline is the
  // honest answer, whatever the controller says.
  // Out of service: the field team found this lantern broken on site and an
  // operator marked it (see LanternFieldReport). It is OFF, and counted under
  // OFF > Project / construction by overviewOffReason, whatever the rule
  // engine says about its last reading and however long ago that was -- a
  // dead node is exactly the one that stops reporting.
  if (props.field_report_id) return 'off';
  // A lantern in an active blackout group that has not reported mains since
  // (blackoutClusterService): dark, even when its last reading -- taken just
  // before the cut, by a lantern that lost power without sending its E2 --
  // was lit.
  if (props.blackout_cluster_dark) return 'blackout';
  if (!hasLastKnownStateEvidence(props, nowMs)) return 'offline';

  const controller = String(controllerStatus ?? props.controller_status ?? '')
    .trim()
    .toLowerCase();
  if (UNUSABLE_CONTROLLER_STATES.includes(controller) && !hasLastKnownStateEvidence(props, nowMs)) {
    return 'offline';
  }
  // Retention has one more bound than the age cap above: a lit state that
  // belongs to an operating window which has since closed is no longer worth
  // retaining. See applyPostWindowLitStateReset.
  return applyPostWindowLitStateReset(props, overviewStatusForFeature(props), nowMs);
}

// The freshness half of the split above, resolved once so the zone rollups,
// the summary counters and the browser all describe the same record the same
// way. FRESH: reported within the offline threshold. STALE: has a last-known
// state, but the reading behind it is older than that. MISSING: never
// reported, which is the only case the status itself reads Offline.
export function lanternDataFreshness(props = {}, nowMs = Date.now()) {
  if (isFreshObservationTime(lastReadingMs(props), nowMs)) return 'FRESH';
  // MISSING covers both "never reported" and "reported so long ago that
  // nothing is retained from it" -- in either case there is no state to show.
  return hasLastKnownStateEvidence(props, nowMs) ? 'STALE' : 'MISSING';
}

// Summary counters group the authoritative status; they never re-derive it.
// 'unknown' is V2 deliberately holding classification on valid-but-
// contradictory evidence. That is a lantern with no usable state, which is how
// the zone rollups and the browser both already present it.
const OVERVIEW_STATUS_COUNT_BUCKETS = {
  on: 'on',
  dim: 'dim',
  off: 'off',
  offline: 'offline',
  unknown: 'offline',
  day_burning: 'day_burner',
  day_burner: 'day_burner',
  faulty: 'lantern_fault',
  lantern_fault: 'lantern_fault',
  supply_fault: 'supply_fault',
  power_loss: 'critical',
  blackout: 'critical',
  critical: 'critical',
  node_fault: 'node_fault',
  sensor_fault: 'sensor_fault',
  asset_fault: 'asset_fault',
  incomplete_telemetry: 'incomplete_telemetry',
};

export function overviewStatusCountBucket(status) {
  return (
    OVERVIEW_STATUS_COUNT_BUCKETS[
      String(status || '')
        .trim()
        .toLowerCase()
    ] || 'off'
  );
}

// Why a lantern the map presents as OFF is off. The map's OFF is everything
// status_counts counts as neither lit nor an issue, so these are the buckets
// that get a reason; lit and faulted lanterns get null.
//
//   out_of_service   an operator marked it out of service from a field
//                    report (field_report_id); outranks the other reasons.
//                    The live map shows it under Project / construction
//   manual_override  the node reports manual control (ctrl_mode 1), its own
//                    command register says OFF, mains is present and the
//                    timetable has it ON -- held off by hand against the
//                    schedule
//   scheduled        its timetable has it switched off right now
//   null             off while the timetable says ON, for no reason the data
//                    can name -- a lantern that has not reported since, or a
//                    fault not yet confirmed
//
// Accident poles are not a reason here because nothing records them yet.
const OFF_REASON_STATUS_BUCKETS = new Set(['off', 'offline', 'incomplete_telemetry']);

export const OVERVIEW_OFF_REASONS = Object.freeze([
  'scheduled',
  'manual_override',
  'out_of_service',
]);

export function overviewOffReason(point = {}, nowMs = Date.now()) {
  if (!OFF_REASON_STATUS_BUCKETS.has(overviewStatusCountBucket(point.status))) return null;
  if (point.field_report_id) return 'out_of_service';
  if (isHeldOffManually(point, nowMs)) return 'manual_override';
  return isTimetableOffAt(point, nowMs) ? 'scheduled' : null;
}

// How a manual switch-off shows on the wire (node 8F02, 28 Sept): the command
// arrives at 18:51, lamp_ctrl drops to 0 and ctrl_mode goes 0 -> 1. The node
// acknowledges with E4 on its next three readings only; from 19:06 it is back
// to plain H1, while ctrl_mode stays 1 until the operator hands it back
// (02:41). So ctrl_mode is the signal and E4 is not: over 7 days ctrl_mode 1
// appeared only on the 11 nodes that sent an E4, and E4 with ctrl_mode 0 is
// the hand-back, not a switch-off. H3/H4 (profile / timetable override) leave
// ctrl_mode at 0.
//
// Manual mode on its own does not mean an operator overrode anything. Batches
// of SELMOS lanterns acknowledge E4 at every switching time -- 91 lanterns on
// 28 Sept between 06:00 and 07:59, mostly commanded OFF, and 28-71 each
// evening between 18:00 and 19:59, mostly commanded ON -- so something issues
// the dusk and dawn switching as manual commands. A manual OFF in the hours the
// timetable has the lamp off anyway is that routine, and is Scheduled OFF.
// Node AF19 is the case that showed it: its last reading, 07:06 on 28 Sept,
// is E4 / manual / OFF at 0 V, as the supply was being cut.
//
// So two more terms: the timetable says ON, and mains is present (the engine's
// own power-loss boundary). Without supply the lamp is off because there is no
// power, whatever the node was told.
//
// Bounded by the map's 48h retention: a node last heard in manual mode weeks
// ago is off for a reason nobody can vouch for any more.
const MANUAL_CONTROL_MODE = 1;
const MANUAL_OVERRIDE_MAX_AGE_MS = 48 * 60 * 60 * 1000;

function isHeldOffManually(point, nowMs) {
  if (point.control_mode !== MANUAL_CONTROL_MODE || point.lamp_ctrl !== 0) return false;
  const vrms = Number(point.vrms);
  if (!Number.isFinite(vrms) || vrms < DEFAULT_V2_CONFIG.voltageLossMaxExclusive) return false;
  if (isTimetableOffAt(point, nowMs)) return false;
  const seenMs = Date.parse(point.last_seen || '');
  return Number.isFinite(seenMs) && seenMs <= nowMs && nowMs - seenMs <= MANUAL_OVERRIDE_MAX_AGE_MS;
}

// A current reading's own expectation wins, as in isExpectedLanternOn: a group
// on a later profile is judged by its own schedule. A stale reading's
// expectation belongs to the hour it was sent in -- a lantern last heard at
// 06:30 still says "expected ON" at noon -- so for those the default operating
// window is asked about now instead.
//
// For a current reading the timetable's own answer comes first
// (timetable_expected_on, from the rule state). expected_state is the lamp
// command the reading reported whenever it reports lamp_ctrl, and for a lamp
// held off by hand that command is OFF -- read as the schedule, it filed every
// fresh manual switch-off as Scheduled OFF, so Manual override OFF could only
// ever fire on a reading that carried no lamp command at all.
function isTimetableOffAt(point, nowMs) {
  const at = new Date(nowMs);
  if (point.data_freshness === 'FRESH') {
    // A fresh reading taken before the window opened (an S3 power-up at
    // 18:46) carries the timetable's answer for 18:46. From 19:00 that answer
    // is out of date, and every such lantern read "Scheduled OFF" until its
    // next heartbeat -- up to 86 minutes on 1 Oct. Across a window boundary
    // the window decides, as it does for a stale reading.
    const readingMs = lastReadingMs(point);
    if (
      Number.isFinite(readingMs) &&
      isLanternOperationWindow(new Date(readingMs)) !== isLanternOperationWindow(at)
    ) {
      return !isLanternOperationWindow(at);
    }
    if (typeof point.timetable_expected_on === 'boolean') return !point.timetable_expected_on;
    return !isExpectedLanternOn(
      {
        lantern_expected_state: point.expected_state,
        lantern_expected_pwm: point.expected_pwm,
      },
      at,
    );
  }
  return !isLanternOperationWindow(at);
}

const emptyOverviewOffReasonCounts = () =>
  Object.fromEntries(OVERVIEW_OFF_REASONS.map((reason) => [reason, 0]));

function countOverviewOffReason(counts, point) {
  if (point.off_reason && Object.hasOwn(counts, point.off_reason)) counts[point.off_reason] += 1;
}

// The exact buckets summed into summary.issues and parliament_breakdown[].issues.
// Anything that reports an issue count -- counters, issue-scoped point payloads
// -- must read this one list, so a new fault rule can never be counted in one
// place and filtered out in another.
// Warning rules and the summary counter each one feeds. Warnings are a
// separate axis from status_counts: a warned lantern is still counted under
// its own ON/OFF state there, and appears here as well.
export const OVERVIEW_WARNING_COUNT_KEYS = Object.freeze({
  R10: 'under_voltage',
});

// Counted from the points AFTER the rule-state overlay has run, because that
// is what writes warning_rule_id onto them. Counting in the base build read
// them before the field existed and reported zero warnings next to 894
// warned points.
// Only on lanterns with a current reading: one counted `offline` has had none
// for the 48 h retention, and a warning latched on it is no more current than
// a fault would be (user rule 2026-10-13, the live map's Site issues row --
// 1,179 city-wide included warnings held on SELMOS readings frozen since
// 29 Sept, against 7 in Seputeh's own current count).
export function countOverviewWarnings(points = []) {
  return points.reduce(
    (counts, point) => {
      if (overviewStatusCountBucket(point.status) === 'offline') return counts;
      const key = OVERVIEW_WARNING_COUNT_KEYS[String(point.warning_rule_id || '').toUpperCase()];
      if (key) {
        counts[key] += 1;
        counts.all_warnings += 1;
      }
      return counts;
    },
    { under_voltage: 0, all_warnings: 0 },
  );
}

export const OVERVIEW_ISSUE_STATUS_BUCKETS = Object.freeze([
  'critical',
  'lantern_fault',
  'supply_fault',
  'day_burner',
  'node_fault',
  'sensor_fault',
  'asset_fault',
]);

const OVERVIEW_ISSUE_STATUS_BUCKET_SET = new Set(OVERVIEW_ISSUE_STATUS_BUCKETS);

export function sumOverviewIssueCounts(statusCounts = {}) {
  return OVERVIEW_ISSUE_STATUS_BUCKETS.reduce(
    (total, bucket) => total + Number(statusCounts[bucket] || 0),
    0,
  );
}

// A missing controller_status is not evidence of a reachable controller. The
// point rollup fills it in from heartbeat freshness before resolving status
// (see lanternLightPoints below); every other consumer of the same feature
// must fill it in identically, or the two rollups label the same lantern
// differently -- the zone panel counted supply faults on lanterns the summary
// had already resolved to OFFLINE for stale telemetry.
function resolveOverviewControllerStatus(props = {}, nowMs = Date.now()) {
  if (props.controller_status) return props.controller_status;
  return isFreshObservationTime(Date.parse(props.latest_update_at || ''), nowMs)
    ? 'online'
    : 'stale';
}

function overviewSeverity({
  blackout = 0,
  powerLoss = 0,
  supplyFault = 0,
  faulty = 0,
  total = 0,
} = {}) {
  if (blackout >= 3 || (total > 0 && blackout / total >= 0.03)) return 'critical';
  if (powerLoss > 0) return 'critical';
  if (faulty >= 5) return 'warning';
  if (blackout > 0 || supplyFault > 0 || faulty > 0) return 'watch';
  return 'normal';
}

function minutesSince(value, nowMs = Date.now()) {
  const ms = Date.parse(value || '');
  if (Number.isNaN(ms)) return 0;
  return Math.max(0, Math.round((nowMs - ms) / 60000));
}

function secondsSince(value, nowMs = Date.now()) {
  const ms = Date.parse(value || '');
  if (Number.isNaN(ms)) return null;
  return Math.max(0, Math.floor((nowMs - ms) / 1000));
}

// Used by the other analytics modules.
export {
  countOverviewOffReason,
  emptyOverviewOffReasonCounts,
  minutesSince,
  OVERVIEW_ISSUE_STATUS_BUCKET_SET,
  overviewSeverity,
  resolveObservedOverviewLanternStatus,
  resolveOverviewControllerStatus,
  secondsSince,
};
