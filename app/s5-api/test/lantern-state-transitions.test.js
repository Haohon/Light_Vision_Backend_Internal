import test from 'node:test';
import assert from 'node:assert/strict';

import {
  canRetestFault,
  cycleAt,
  decideBoundary,
  decideDayOnExpiry,
  decideSwitchOnExpiry,
  faultCheckSummary,
  faultFreshness,
  decideReading,
  healthFromRuleState,
  installationOf,
  mainsPresent,
  operatingFromReading,
  resolveDisplayState,
  applyLanternStateOverlay,
  isUsableReading,
  readingFrom,
} from '../src/services/lanternStateService.js';
import {
  NEWLY_INSTALLED_DAYS_DEFAULT,
  validateNewlyInstalledDays,
} from '../src/services/assetLifecycleSettingsService.js';

/*
| Schedule-Triggered Backend State Transition (2026-10-14). Health and
| operating state are separate; the operating state changes on a heartbeat
| (confirmed) or at the lantern's own lit-cycle boundary (inferred).
*/

const MYT = (date, hm) => Date.parse(`${date}T${hm}:00+08:00`);
const TT = { onMinute: 19 * 60, offMinute: 7 * 60 };
const reading = (date, hm, extra = {}) => ({
  at: MYT(date, hm),
  power: 172,
  vrms: 240,
  lampCtrl: 1,
  command: 'ON',
  ack: 'H1',
  counter: null,
  valid: true,
  ...extra,
});

test('the lit cycle: its latest boundary and which side of it we are on', () => {
  const evening = cycleAt(TT, MYT('2026-10-13', '20:00'));
  assert.equal(evening.phase, 'ACTIVE');
  assert.equal(evening.boundaryMs, MYT('2026-10-13', '19:00'));
  assert.equal(evening.key, '2026-10-13:START:1140');
  const night = cycleAt(TT, MYT('2026-10-14', '03:00'));
  assert.equal(night.key, '2026-10-13:START:1140', 'after midnight is the same cycle');
  const day = cycleAt(TT, MYT('2026-10-14', '11:00'));
  assert.equal(day.phase, 'INACTIVE');
  assert.equal(day.boundaryMs, MYT('2026-10-14', '07:00'));
  assert.equal(day.nextOnAt, MYT('2026-10-14', '19:00'));
  assert.equal(
    cycleAt({ onMinute: 19 * 60 + 30, offMinute: 6 * 60 }, MYT('2026-10-13', '19:15')).phase,
    'INACTIVE',
    'its own timetable',
  );
});

// User rule, 22 Oct (= the workbook's Decision Flow): ON is the lantern
// switched on, not lit. The command decides while it is healthy; an open
// fault overrides it.
const faultyWith = (ruleId) => ({ health_state: 'FAULTY', health_rule_id: ruleId });
test('a reading: the command decides, a not-operating fault makes it OFF, a stuck-on fault ON, no mains is OFF', () => {
  // Healthy: the command, whatever the power figure says.
  assert.deepEqual(operatingFromReading({ power: 172, vrms: 240, lampCtrl: 1, command: 'ON' }), {
    state: 'ON',
    reason: 'switched_on',
  });
  assert.deepEqual(
    operatingFromReading({ power: 8.1, vrms: 220, lampCtrl: 1, command: 'ON' }),
    { state: 'ON', reason: 'switched_on' },
    'no fault open: commanded ON is ON',
  );
  assert.deepEqual(operatingFromReading({ power: 60, vrms: 240, lampCtrl: 2, command: 'DIM' }), {
    state: 'ON',
    reason: 'switched_on',
  });
  assert.deepEqual(operatingFromReading({ power: 1, vrms: 240, lampCtrl: 0, command: 'OFF' }), {
    state: 'OFF',
    reason: 'switched_off',
  });
  // 7D6A, 21 Oct 22:06: commanded ON, R08 open ("No load detected while expected ON") -- not operating, OFF.
  const d7 = {
    power: 10.1,
    irms: 0.142,
    vrms: 244.43,
    zcd: 1,
    acStatus: 1,
    lampCtrl: 1,
    command: 'ON',
  };
  assert.deepEqual(operatingFromReading(d7, faultyWith('R08')), {
    state: 'OFF',
    reason: 'not_operating_fault',
  });
  for (const ruleId of ['R09', 'R17', 'R20'])
    assert.equal(operatingFromReading(d7, faultyWith(ruleId)).state, 'OFF', ruleId);
  // It is the fault, not the power: an open R08 at 17 W is still not operating.
  assert.equal(operatingFromReading({ ...d7, power: 17 }, faultyWith('R08')).state, 'OFF');
  // Will not switch off: ON though told OFF.
  const toldOff = { power: 80, irms: 0.35, vrms: 230, lampCtrl: 0, command: 'OFF' };
  assert.deepEqual(operatingFromReading(toldOff, faultyWith('R18')), {
    state: 'ON',
    reason: 'stuck_on_fault',
  });
  assert.deepEqual(operatingFromReading(toldOff, faultyWith('R04')), {
    state: 'ON',
    reason: 'stuck_on_fault',
  });
  // A fault that does not stop it operating leaves the command in charge.
  assert.deepEqual(operatingFromReading(d7, faultyWith('R05')), {
    state: 'ON',
    reason: 'switched_on',
  });
  // No command reported: what the lamp shows.
  assert.deepEqual(operatingFromReading({ power: 172, vrms: 240 }), { state: 'ON', reason: 'lit' });
  assert.deepEqual(operatingFromReading({ power: 4, vrms: 240 }), {
    state: 'OFF',
    reason: 'switched_off',
  });
  // No mains is OFF whatever else.
  assert.deepEqual(operatingFromReading({ power: 0, vrms: 0, ack: 'E2', lampCtrl: 1 }), {
    state: 'OFF',
    reason: 'no_mains',
  });
  // An open power loss is OFF whatever the reading's flags (user, 28 Oct):
  // D1EA's H1 at 20:51 on 27 Oct, 0 V but zero-cross 1, R12 still open.
  const d1ea = {
    power: 0,
    irms: 0.004,
    vrms: 0,
    zcd: 1,
    acStatus: 0,
    ack: 'H1',
    lampCtrl: 1,
    command: 'ON',
  };
  assert.deepEqual(operatingFromReading(d1ea, faultyWith('R12')), {
    state: 'OFF',
    reason: 'no_mains',
  });
  assert.equal(operatingFromReading(d1ea, faultyWith('R13')).state, 'OFF');
  assert.equal(
    operatingFromReading(d1ea).state,
    'ON',
    'without the engine verdict the zero-cross flag passes it',
  );
  assert.equal(healthFromRuleState({ status: 'ACTIVE', active_rule_id: 'R08' }).health, 'FAULTY');
  assert.equal(
    healthFromRuleState({ status: 'ACTIVE', active_rule_id: 'R10' }).health,
    'GOOD',
    'under-voltage is a warning',
  );
  assert.equal(healthFromRuleState({ status: 'NORMAL' }).health, 'GOOD');
});

test("the specification's day: FAULTY stays FAULTY while operating goes ON, OFF, ON", () => {
  // 06:30 heartbeat: faulty and lit.
  let state = {
    operating_state: 'UNKNOWN',
    health_state: 'FAULTY',
    health_validated_at: new Date(MYT('2026-10-14', '06:30')),
    state_source: 'TELEMETRY',
  };
  const r0630 = decideReading(
    state,
    reading('2026-10-14', '06:30', { power: 172, lampCtrl: 1 }),
    TT,
  );
  state = { ...state, ...r0630.fields };
  assert.equal(state.operating_state, 'ON');
  // 07:00 schedule: OFF, inferred.
  const end = decideBoundary(state, TT, MYT('2026-10-14', '07:00'));
  state = { ...state, ...end.fields };
  assert.deepEqual(
    [state.operating_state, state.state_source, state.confirmed, state.state_reason],
    ['OFF', 'SCHEDULE', false, 'cycle_end'],
  );
  assert.equal(
    resolveDisplayState(state, { nowMs: MYT('2026-10-14', '07:01') }).display,
    'OFF',
    'FAULTY + OFF shows OFF',
  );
  assert.equal(
    resolveDisplayState(state, { nowMs: MYT('2026-10-14', '07:01') }).health,
    'FAULTY',
    'the fault is retained',
  );
  // 14:00 heartbeat: told off, dark -- confirmed OFF.
  const r1400 = decideReading(
    state,
    reading('2026-10-14', '14:00', { power: 0.5, lampCtrl: 0, command: 'OFF' }),
    TT,
  );
  state = { ...state, ...r1400.fields };
  assert.deepEqual(
    [state.operating_state, state.state_source, state.confirmed],
    ['OFF', 'TELEMETRY', true],
  );
  // 19:00 schedule with no heartbeat in the 30 minutes before it (user rule
  // 2026-10-16): OFF, and the fault is kept.
  const unheard = decideBoundary(state, TT, MYT('2026-10-14', '19:00'));
  assert.deepEqual(
    [unheard.fields.operating_state, unheard.fields.state_reason],
    ['OFF', 'cycle_start_no_recent_reading'],
  );
  assert.equal(
    resolveDisplayState({ ...state, ...unheard.fields }, { nowMs: MYT('2026-10-14', '19:01') })
      .health,
    'FAULTY',
  );
  // 18:45 heartbeat instead: told off, dark, still faulty.
  const r1845 = decideReading(
    state,
    reading('2026-10-14', '18:45', { power: 0.5, lampCtrl: 0, command: 'OFF' }),
    TT,
  );
  state = { ...state, ...r1845.fields, health_validated_at: new Date(MYT('2026-10-14', '18:45')) };
  // 19:00 schedule: ON inferred, shown FAULTY.
  const start = decideBoundary(state, TT, MYT('2026-10-14', '19:00'));
  state = { ...state, ...start.fields };
  assert.deepEqual(
    [state.operating_state, state.state_source, state.confirmed, state.state_reason],
    ['ON', 'SCHEDULE', false, 'cycle_start_faulty'],
  );
  const shown = resolveDisplayState(state, { nowMs: MYT('2026-10-14', '19:01') });
  assert.deepEqual([shown.display, shown.inferred], ['FAULTY', true]);
  // 19:05 heartbeat confirms: still FAULTY, ON, now confirmed.
  const r1905 = decideReading(
    state,
    reading('2026-10-14', '19:05', { power: 172, lampCtrl: 1 }),
    TT,
  );
  state = { ...state, ...r1905.fields };
  const confirmed = resolveDisplayState(state, { nowMs: MYT('2026-10-14', '19:06') });
  assert.deepEqual(
    [confirmed.display, confirmed.inferred, state.state_source],
    ['FAULTY', false, 'TELEMETRY'],
  );
});

// User, 28 Oct: a lantern whose power loss is still open is not ON at its
// switch-on; the first reading with the supply back (clearing R12) is.
test('an open power loss: OFF at switch-on, its command again once the supply returns', () => {
  const state = {
    operating_state: 'OFF',
    health_state: 'FAULTY',
    health_rule_id: 'R12',
    state_source: 'SCHEDULE',
    state_reason: 'cycle_end',
    health_validated_at: new Date(MYT('2026-10-22', '18:45')),
    reading_at: new Date(MYT('2026-10-22', '18:45')),
  };
  const start = decideBoundary(state, TT, MYT('2026-10-22', '19:00'), { lastCycleState: 'ON' });
  assert.deepEqual(
    [start.fields.operating_state, start.fields.state_reason],
    ['OFF', 'cycle_start_power_loss'],
  );
  const back = decideReading(
    { ...state, ...start.fields, health_state: 'GOOD', health_rule_id: null },
    reading('2026-10-22', '19:10', { power: 172, vrms: 240, lampCtrl: 1 }),
    TT,
  );
  assert.deepEqual([back.fields.operating_state, back.fields.state_reason], ['ON', 'switched_on']);
});

// User rule, 22 Oct: a lantern that is not operating (an open lamp or
// controller fault) is OFF, at its switch-on and on every reading, until the
// fault clears; then its command decides again.
test('a lamp fault: OFF at switch-on and on every reading while open, its command again once it clears', () => {
  // 7D6A: R08 open since 19 Oct, last night 7-14 W commanded ON, OFF at 07:00.
  let state = {
    operating_state: 'OFF',
    health_state: 'FAULTY',
    health_rule_id: 'R08',
    state_source: 'SCHEDULE',
    state_reason: 'cycle_end',
    health_validated_at: new Date(MYT('2026-10-22', '06:50')),
    reading_at: new Date(MYT('2026-10-22', '06:50')),
  };
  // 19:00 with no heartbeat since: OFF, not its last night's state.
  const start = decideBoundary(state, TT, MYT('2026-10-22', '19:00'), { lastCycleState: 'ON' });
  assert.deepEqual(
    [start.fields.operating_state, start.fields.state_reason, start.fields.confirmed],
    ['OFF', 'cycle_start_not_lighting', false],
  );
  // ...and with a heartbeat in the half hour before it, still OFF.
  const heard = {
    ...state,
    health_validated_at: new Date(MYT('2026-10-22', '18:45')),
    reading_at: new Date(MYT('2026-10-22', '18:45')),
  };
  assert.equal(decideBoundary(heard, TT, MYT('2026-10-22', '19:00')).fields.operating_state, 'OFF');
  state = { ...state, ...start.fields };
  // 19:05: commanded ON, fault still open -- confirmed OFF, fault kept.
  const dark = decideReading(
    state,
    reading('2026-10-22', '19:05', { power: 12.1, irms: 0.142, lampCtrl: 1 }),
    TT,
  );
  state = { ...state, ...dark.fields };
  assert.deepEqual(
    [state.operating_state, state.state_reason, state.state_source],
    ['OFF', 'not_operating_fault', 'TELEMETRY'],
  );
  const shown = resolveDisplayState(state, { nowMs: MYT('2026-10-22', '19:06') });
  assert.deepEqual([shown.display, shown.health], ['OFF', 'FAULTY']);
  // 19:35: lit above 20 W, which clears R08 -- healthy, so its command (ON) decides.
  const lit = decideReading(
    { ...state, health_state: 'GOOD', health_rule_id: null },
    reading('2026-10-22', '19:35', { power: 172 }),
    TT,
  );
  assert.deepEqual([lit.fields.operating_state, lit.fields.state_reason], ['ON', 'switched_on']);
  // A controller holding the lamp off (R17) starts OFF too; a fault that does
  // not stop the lamp lighting (a sensor problem) still starts ON.
  const held = { ...heard, health_rule_id: 'R17' };
  assert.equal(
    decideBoundary(held, TT, MYT('2026-10-22', '19:00')).fields.state_reason,
    'cycle_start_not_lighting',
  );
  const sensor = { ...heard, health_rule_id: 'R05' };
  assert.deepEqual(
    [
      decideBoundary(sensor, TT, MYT('2026-10-22', '19:00')).fields.operating_state,
      decideBoundary(sensor, TT, MYT('2026-10-22', '19:00')).fields.state_reason,
    ],
    ['ON', 'cycle_start_faulty'],
  );
});

test('a cycle start sets ON only from a heartbeat in the hour before it (18:00-19:00); older ones leave it OFF', () => {
  // User rule 2026-10-16: heartbeats from the previous cycle are invalid.
  const healthy = {
    operating_state: 'OFF',
    health_state: 'GOOD',
    health_validated_at: new Date(MYT('2026-10-14', '18:40')),
    reading_at: new Date(MYT('2026-10-14', '18:40')),
    state_source: 'TELEMETRY',
  };
  assert.equal(
    decideBoundary(healthy, TT, MYT('2026-10-14', '19:00')).fields.operating_state,
    'ON',
  );
  assert.equal(
    decideBoundary(
      { ...healthy, health_validated_at: new Date(MYT('2026-10-14', '18:00')) },
      TT,
      MYT('2026-10-14', '19:00'),
    ).fields.operating_state,
    'ON',
    'the hour exactly',
  );
  for (const hm of ['17:59', '07:15', '06:50']) {
    const older = {
      ...healthy,
      health_validated_at: new Date(MYT('2026-10-14', hm)),
      reading_at: new Date(MYT('2026-10-14', hm)),
    };
    const verdict = decideBoundary(older, TT, MYT('2026-10-14', '19:00'));
    assert.equal(verdict.fields.operating_state, 'OFF', hm);
    assert.equal(verdict.fields.state_reason, 'cycle_start_no_recent_reading');
    assert.equal(verdict.fields.state_source, 'SCHEDULE');
  }
  // User rule 2026-10-16: OFF, not UNKNOWN, even when silent for a day...
  const silent = {
    ...healthy,
    health_validated_at: new Date(MYT('2026-10-13', '17:00')),
    reading_at: new Date(MYT('2026-10-13', '17:00')),
  };
  const silentStart = decideBoundary(silent, TT, MYT('2026-10-14', '19:00'));
  assert.equal(silentStart.fields.operating_state, 'OFF');
  assert.equal(
    resolveDisplayState({ ...silent, ...silentStart.fields }, { nowMs: MYT('2026-10-14', '19:01') })
      .display,
    'OFF',
  );
  // ...while one with no valid reading for 48 hours is still UNKNOWN to the display.
  const lost = {
    ...healthy,
    health_validated_at: new Date(MYT('2026-10-12', '17:00')),
    reading_at: new Date(MYT('2026-10-12', '17:00')),
  };
  assert.equal(
    resolveDisplayState(
      { ...lost, ...decideBoundary(lost, TT, MYT('2026-10-14', '19:00')).fields },
      { nowMs: MYT('2026-10-14', '19:01') },
    ).display,
    'UNKNOWN',
  );
  // A heartbeat already taken after the boundary decided it.
  const heard = {
    ...healthy,
    reading_at: new Date(MYT('2026-10-14', '19:02')),
    cycle_key: '2026-10-13:END:0420',
  };
  assert.equal(decideBoundary(heard, TT, MYT('2026-10-14', '19:03')).marksOnly, true);
  // Applied once per boundary.
  const applied = { ...healthy, cycle_key: '2026-10-14:START:1140' };
  assert.equal(decideBoundary(applied, TT, MYT('2026-10-14', '19:10')), null);
});

test('a late heartbeat cannot reverse a newer transition', () => {
  // The 19:00 start applied; a reading taken at 18:59 is delivered at 19:01.
  const started = {
    operating_state: 'ON',
    health_state: 'GOOD',
    state_source: 'SCHEDULE',
    confirmed: false,
    state_since: new Date(MYT('2026-10-14', '19:00')),
    reading_at: new Date(MYT('2026-10-14', '18:40')),
  };
  assert.equal(
    decideReading(
      started,
      reading('2026-10-14', '18:59', { power: 1, lampCtrl: 0, command: 'OFF' }),
      TT,
    ).skip,
    'before_schedule_transition',
  );
  // Older than the last reading applied.
  const heard = {
    operating_state: 'ON',
    state_source: 'TELEMETRY',
    reading_at: new Date(MYT('2026-10-14', '20:00')),
    reading_counter: 120,
  };
  assert.equal(
    decideReading(heard, reading('2026-10-14', '19:50'), TT).skip,
    'older_than_last_reading',
  );
  // A counter stepping back is out of order; a big step back is a restart.
  assert.equal(
    decideReading(heard, reading('2026-10-14', '20:10', { counter: 118 }), TT).skip,
    'counter_out_of_order',
  );
  assert.ok(decideReading(heard, reading('2026-10-14', '20:10', { counter: 3 }), TT).fields);
  // After a long silence a small step back is a restart too (F61D, 7 Nov:
  // silent since 3 Nov at 10124, back at 10089, held OFF for 8 hours).
  const f61d = {
    operating_state: 'ON',
    state_source: 'SCHEDULE',
    confirmed: false,
    state_reason: 'cycle_start',
    state_since: new Date(MYT('2026-11-07', '19:00')),
    reading_at: new Date(MYT('2026-11-03', '07:08')),
    reading_counter: 10124,
  };
  const lit = decideReading(
    f61d,
    reading('2026-11-07', '19:14', { counter: 10091, power: 165.2, lampCtrl: 1, command: 'ON' }),
    TT,
  );
  assert.equal(lit.skip, undefined);
  assert.equal(lit.fields.operating_state, 'ON');
});

test('nothing goes ON before switch-on, and a dark lamp is not ON in the day', () => {
  const off = {
    operating_state: 'OFF',
    state_source: 'TELEMETRY',
    reading_at: new Date(MYT('2026-10-14', '06:00')),
  };
  assert.equal(
    decideReading(off, reading('2026-10-14', '18:45'), TT).fields.state_reason,
    'held_until_switch_on',
  );
  assert.equal(
    decideReading(off, reading('2026-10-14', '07:03', { power: 8, lampCtrl: 1 }), TT).fields
      .operating_state,
    'OFF',
  );
  // A day burner is ON by its fault (R04, raised by that same reading), not by its light.
  const burning = reading('2026-10-14', '11:00', { power: 172, lampCtrl: 0, command: 'OFF' });
  assert.equal(
    decideReading({ ...off, health_state: 'FAULTY', health_rule_id: 'R04' }, burning, TT).fields
      .operating_state,
    'ON',
    'a day burner is ON',
  );
  assert.equal(
    decideReading(off, burning, TT).fields.operating_state,
    'OFF',
    'commanded OFF with no fault open is OFF',
  );
});

test('the display: under a field report, unknown when not validated for 48 h, DBKL sees no diagnostic', () => {
  const now = MYT('2026-10-14', '20:00');
  const state = {
    operating_state: 'ON',
    health_state: 'FAULTY',
    health_rule_id: 'R17',
    health_validated_at: new Date(MYT('2026-10-14', '19:30')),
    state_source: 'TELEMETRY',
    confirmed: true,
  };
  assert.equal(resolveDisplayState(state, { nowMs: now, lifecycle: true }).operating, 'LIFECYCLE');
  assert.equal(
    resolveDisplayState(
      { ...state, health_validated_at: new Date(MYT('2026-10-12', '12:00')) },
      { nowMs: now },
    ).display,
    'UNKNOWN',
  );
  assert.equal(resolveDisplayState(null, { nowMs: now }).display, 'UNKNOWN', 'never heard');
  assert.equal(resolveDisplayState(state, { nowMs: now }).display, 'FAULTY');
  assert.equal(resolveDisplayState(state, { nowMs: now, hideDiagnostics: true }).display, 'ON');
});

test('outside the lit cycle an ON no heartbeat re-confirms within an hour returns to OFF', () => {
  // AD4A: lit at 07:25 on 14 Oct, then its feeder cut the mains and it sent nothing.
  const lit = {
    operating_state: 'ON',
    state_source: 'TELEMETRY',
    confirmed: true,
    reading_at: new Date(MYT('2026-10-14', '07:25')),
    state_since: new Date(MYT('2026-10-14', '07:25')),
  };
  assert.equal(decideDayOnExpiry(lit, TT, MYT('2026-10-14', '08:00')), null, 'not yet');
  const expired = decideDayOnExpiry(lit, TT, MYT('2026-10-14', '08:30'));
  assert.deepEqual(
    [expired.fields.operating_state, expired.fields.state_source, expired.fields.state_reason],
    ['OFF', 'SCHEDULE', 'day_on_not_reconfirmed'],
  );
  assert.equal(expired.fields.state_since.getTime(), MYT('2026-10-14', '08:25'));
  // A day burner keeps reporting and stays ON; in the lit cycle nothing expires.
  assert.equal(
    decideDayOnExpiry(
      { ...lit, reading_at: new Date(MYT('2026-10-14', '12:10')) },
      TT,
      MYT('2026-10-14', '12:30'),
    ),
    null,
  );
  assert.equal(
    decideDayOnExpiry(
      { ...lit, reading_at: new Date(MYT('2026-10-14', '20:00')) },
      TT,
      MYT('2026-10-14', '23:30'),
    ),
    null,
  );
});

test('a reading re-checks a fault only when the fault could show in it', () => {
  const on = reading('2026-10-13', '23:41', { power: 8, lampCtrl: 1, command: 'ON', vrms: 221 });
  const offMorning = reading('2026-10-14', '07:03', {
    power: 0.4,
    lampCtrl: 0,
    command: 'OFF',
    vrms: 222,
  });
  const powerUp = reading('2026-10-14', '18:45', {
    power: 0,
    lampCtrl: 0,
    command: 'OFF',
    vrms: 240,
    ack: 'E1',
  });
  const cut = reading('2026-10-13', '22:00', { power: 0, vrms: 0, ack: 'E2', lampCtrl: 1 });
  // A lamp that does not light: only while switched on with mains.
  assert.equal(canRetestFault('R08', on), true);
  assert.equal(canRetestFault('R08', offMorning), false, 'the lamp is off: says nothing about it');
  assert.equal(canRetestFault('R17', powerUp), false);
  assert.equal(canRetestFault('R08', cut), false, 'no mains');
  // A relay that will not open: only while told off.
  assert.equal(canRetestFault('R18', offMorning), true);
  assert.equal(canRetestFault('R18', on), false);
  // A power cut: any reading.
  assert.equal(canRetestFault('R12', powerUp), true);
  assert.equal(canRetestFault('R11', cut), false);
  assert.equal(
    canRetestFault('R08', { ...on, valid: false }),
    false,
    'an invalid reading checks nothing',
  );
});

test('a power-up or power-cut message re-checks no lamp or relay fault', () => {
  // 8ECA, 22 Oct 18:56: power-up message, 71 V, told OFF, drawing 56 W.
  const powerUpLit = reading('2026-10-22', '18:56', {
    power: 56.4,
    irms: 0.379,
    vrms: 71,
    zcd: 1,
    lampCtrl: 0,
    command: 'OFF',
    ack: 'E1',
  });
  assert.equal(
    canRetestFault('R18', powerUpLit),
    false,
    'the card read "re-confirmed 18:56" off this',
  );
  assert.equal(
    canRetestFault('R18', { ...powerUpLit, ack: 'H1' }),
    true,
    'the same reading as an ordinary heartbeat would',
  );
  const onAtPowerUp = reading('2026-10-22', '19:01', {
    power: 9,
    irms: 0.1,
    vrms: 120,
    zcd: 1,
    lampCtrl: 1,
    command: 'ON',
    ack: 'E1',
  });
  for (const rule of ['R08', 'R09', 'R17'])
    assert.equal(canRetestFault(rule, onAtPowerUp), false, rule);
  assert.equal(
    canRetestFault(
      'R04',
      reading('2026-10-22', '12:00', {
        power: 150,
        vrms: 240,
        zcd: 1,
        lampCtrl: 0,
        command: 'OFF',
        ack: 'E2',
      }),
    ),
    false,
  );
  // Supply faults are what such a message is about.
  assert.equal(canRetestFault('R12', powerUpLit), true);
});

test('an open fault is new, re-confirmed, carried over or unverified', () => {
  const fault = (since, checked) => ({
    health_state: 'FAULTY',
    health_rule_id: 'R08',
    fault_since: new Date(since),
    fault_checked_at: checked ? new Date(checked) : null,
  });
  const day = MYT('2026-10-14', '15:00'); // judged against last night, 13 Oct 19:00 - 14 Oct 07:00
  assert.equal(
    faultFreshness(fault(MYT('2026-10-13', '20:10'), MYT('2026-10-14', '06:40')), TT, day),
    'NEW',
  );
  assert.equal(
    faultFreshness(fault(MYT('2026-10-08', '20:36'), MYT('2026-10-13', '23:41')), TT, day),
    'RECONFIRMED',
    '7CCD',
  );
  assert.equal(
    faultFreshness(fault(MYT('2026-10-08', '20:36'), MYT('2026-10-13', '06:50')), TT, day),
    'CARRIED_OVER',
    'not tested last night',
  );
  assert.equal(
    faultFreshness(fault(MYT('2026-09-28', '20:00'), MYT('2026-10-12', '06:00')), TT, day),
    'UNVERIFIED',
    'not tested for 48 h',
  );
  // Tonight before the first heartbeat, last night's check is carried over.
  assert.equal(
    faultFreshness(
      fault(MYT('2026-10-08', '20:36'), MYT('2026-10-13', '23:41')),
      TT,
      MYT('2026-10-14', '19:05'),
    ),
    'CARRIED_OVER',
  );
  assert.equal(faultFreshness({ health_state: 'GOOD' }, TT, day), null);
  // A relay fault is judged against the day since the switch-off.
  const relay = {
    health_state: 'FAULTY',
    health_rule_id: 'R18',
    fault_since: new Date(MYT('2026-10-10', '07:20')),
    fault_checked_at: new Date(MYT('2026-10-14', '07:30')),
  };
  assert.equal(faultFreshness(relay, TT, day), 'RECONFIRMED');
});

test('two nights without a check needs a site check', () => {
  const state = (checked) => ({
    health_state: 'FAULTY',
    health_rule_id: 'R08',
    fault_since: new Date(MYT('2026-10-08', '20:36')),
    fault_checked_at: new Date(checked),
    cycle_on_at: new Date(MYT('2026-10-13', '19:00')),
    cycle_off_at: new Date(MYT('2026-10-14', '07:00')),
  });
  const now = MYT('2026-10-14', '15:00');
  assert.deepEqual(
    [
      faultCheckSummary(state(MYT('2026-10-13', '23:41')), now).nights_unchecked,
      faultCheckSummary(state(MYT('2026-10-13', '23:41')), now).needs_site_check,
    ],
    [0, false],
  );
  assert.deepEqual(
    [
      faultCheckSummary(state(MYT('2026-10-13', '06:50')), now).nights_unchecked,
      faultCheckSummary(state(MYT('2026-10-13', '06:50')), now).needs_site_check,
    ],
    [1, false],
  );
  // Last tested before the 12 Oct switch-on: the nights of 12 and 13 Oct went
  // unchecked, still inside 48 h, so carried over -- and due a site check.
  const twoNights = faultCheckSummary(state(MYT('2026-10-12', '18:30')), now);
  assert.deepEqual(
    [twoNights.freshness, twoNights.nights_unchecked, twoNights.needs_site_check],
    ['CARRIED_OVER', 2, true],
  );
});

test('a voltage sensor reading 0 V does not make a lit lantern OFF', () => {
  // 6B80, 14 Oct 19:15: 0 V, 0.93 A, zero-cross 1, mains flag 1, vsensor 0.
  const blind = {
    vrms: 0,
    irms: 0.93,
    power: 0,
    zcd: 1,
    acStatus: 1,
    vsensor: 0,
    lampCtrl: 1,
    command: 'ON',
  };
  assert.equal(mainsPresent(blind), true);
  assert.deepEqual(operatingFromReading(blind), { state: 'ON', reason: 'switched_on' });
  // With no command reported, its current says it is lit.
  assert.deepEqual(operatingFromReading({ ...blind, lampCtrl: null, command: null }), {
    state: 'ON',
    reason: 'lit_by_current',
  });
  // A real power cut: no zero-cross, no mains flag, no current.
  assert.deepEqual(
    operatingFromReading({
      vrms: 0,
      irms: 0,
      power: 0,
      zcd: 0,
      acStatus: 0,
      lampCtrl: 1,
      command: 'ON',
    }),
    { state: 'OFF', reason: 'no_mains' },
  );
  assert.deepEqual(
    operatingFromReading({ vrms: 0, irms: 0, power: 0, zcd: 1, ack: 'E2', lampCtrl: 1 }),
    { state: 'OFF', reason: 'no_mains' },
    'an E2 is a cut whatever else',
  );
  // Sensor blind, told on, no fault open: the command decides.
  assert.deepEqual(
    operatingFromReading({
      vrms: 0,
      irms: 0.01,
      power: 0,
      zcd: 1,
      acStatus: 1,
      lampCtrl: 1,
      command: 'ON',
    }),
    { state: 'ON', reason: 'switched_on' },
  );
});

test('a lantern lit on a real low supply is ON', () => {
  // C81E, 14 Oct 19:00: 108 V, 0.471 A, 30.9 W, zero-cross 1, sensor OK, commanded DIM.
  assert.deepEqual(
    operatingFromReading({
      vrms: 108.12,
      irms: 0.471,
      power: 30.9,
      pf: 0.61,
      zcd: 1,
      acStatus: 1,
      vsensor: 1,
      lampCtrl: 2,
    }),
    { state: 'ON', reason: 'switched_on' },
  );
});

test('a controller that will not switch the lamp off keeps it ON past the end of the cycle', () => {
  const stuck = {
    operating_state: 'ON',
    health_state: 'FAULTY',
    health_rule_id: 'R18',
    state_source: 'TELEMETRY',
    reading_at: new Date(MYT('2026-10-22', '06:40')),
  };
  assert.equal(decideBoundary(stuck, TT, MYT('2026-10-22', '07:00')).marksOnly, true);
  assert.equal(
    decideBoundary(
      { ...stuck, health_state: 'GOOD', health_rule_id: null },
      TT,
      MYT('2026-10-22', '07:00'),
    ).fields.operating_state,
    'OFF',
  );
  // Outside the cycle a lit, commanded-OFF reading with R18 open stays ON.
  const r0930 = decideReading(
    stuck,
    reading('2026-10-22', '09:30', { power: 80, lampCtrl: 0, command: 'OFF' }),
    TT,
  );
  assert.deepEqual(
    [r0930.fields.operating_state, r0930.fields.state_reason],
    ['ON', 'stuck_on_fault'],
  );
});

test('newly installed: the asset register date first, else when the node was first heard, for 90 days', () => {
  const now = MYT('2026-10-15', '12:00');
  // First heard on 5 Oct, after tracking began: new.
  const heard = {
    first_heard_source: 'engine_history',
    first_heard_at: new Date(MYT('2026-10-05', '20:10')),
  };
  assert.deepEqual(installationOf(heard, null, { nowMs: now }), {
    installedAt: MYT('2026-10-05', '20:10'),
    source: 'first_heard',
    isNew: true,
  });
  // Already reporting when tracking began: never new.
  assert.equal(installationOf({ first_heard_source: 'baseline' }, null, { nowMs: now }), null);
  // The asset register wins, and an old installation is not new.
  const asset = { installed_at: '2026-05-28T02:00:00Z' };
  assert.deepEqual(installationOf(heard, asset, { nowMs: now }), {
    installedAt: Date.parse('2026-05-28T02:00:00Z'),
    source: 'asset_register',
    isNew: false,
  });
  assert.equal(
    installationOf(null, { installed_at: '2026-10-01T02:00:00Z' }, { nowMs: now }).isNew,
    true,
    'a SELMOS lantern can be new by the register',
  );
  // Decommissioned or taken down: not counted as newly installed.
  assert.equal(
    installationOf(heard, null, { nowMs: now, fieldReportType: 'decommissioned' }).isNew,
    false,
  );
  // 90 days on, no longer new.
  assert.equal(installationOf(heard, null, { nowMs: MYT('2027-01-05', '12:00') }).isNew, false);
});

test('newly installed: an earlier sighting in SELMOS decides, not the engine record', () => {
  const now = MYT('2026-10-15', '12:00');
  // 7CB9: SELMOS listed it on 27 Aug, before tracking began -- never new,
  // though the engine first kept a record of it on 9 Oct.
  assert.equal(
    installationOf(
      { first_heard_source: 'baseline', first_heard_at: new Date(MYT('2026-08-27', '12:01')) },
      null,
      { nowMs: now },
    ),
    null,
  );
  // First listed by SELMOS after tracking began: new from that day.
  const listed = {
    first_heard_source: 'selmos_history',
    first_heard_at: new Date(MYT('2026-09-20', '10:00')),
  };
  assert.deepEqual(installationOf(listed, null, { nowMs: now }), {
    installedAt: MYT('2026-09-20', '10:00'),
    source: 'first_heard',
    isNew: true,
  });
  assert.equal(
    installationOf({ ...listed, first_heard_source: 'legacy_history' }, null, { nowMs: now }).isNew,
    true,
  );
});

test('newly installed: the highlight period is the one set in the app, and the marker goes after it', () => {
  const now = MYT('2026-10-15', '12:00');
  const heard = {
    first_heard_source: 'engine_history',
    first_heard_at: new Date(MYT('2026-08-10', '20:00')),
  };
  // 66 days ago: new under 90 days, gone under 60.
  assert.equal(installationOf(heard, null, { nowMs: now, days: 90 }).isNew, true);
  assert.equal(installationOf(heard, null, { nowMs: now, days: 60 }).isNew, false);
  // The date itself stays: only the highlight expires.
  assert.equal(
    installationOf(heard, null, { nowMs: now, days: 60 }).installedAt,
    MYT('2026-08-10', '20:00'),
  );
});

test('newly installed: the highlight period is 30 to 180 whole days', () => {
  assert.deepEqual(validateNewlyInstalledDays(90), { days: 90 });
  assert.deepEqual(validateNewlyInstalledDays('45'), { days: 45 });
  assert.ok(validateNewlyInstalledDays(29).error);
  assert.ok(validateNewlyInstalledDays(181).error);
  assert.ok(validateNewlyInstalledDays(90.5).error);
  assert.ok(validateNewlyInstalledDays(undefined).error);
  assert.equal(NEWLY_INSTALLED_DAYS_DEFAULT, 90);
});

test('newly installed: a lantern replaced through a lifecycle review is new from the replacement', () => {
  const now = MYT('2026-10-15', '12:00');
  const baseline = {
    first_heard_source: 'baseline',
    first_heard_at: new Date(MYT('2026-08-27', '12:01')),
  };
  const replacedAt = MYT('2026-10-14', '10:00');
  assert.deepEqual(installationOf(baseline, null, { nowMs: now, days: 90, replacedAt }), {
    installedAt: replacedAt,
    source: 'replaced',
    isNew: true,
  });
  // An older replacement does not hide a newer register date.
  const asset = { installed_at: '2026-10-14T06:00:00Z' };
  assert.equal(
    installationOf(baseline, asset, {
      nowMs: now,
      days: 90,
      replacedAt: MYT('2026-09-01', '10:00'),
    }).source,
    'asset_register',
  );
  // The highlight still ends after the period.
  assert.equal(
    installationOf(baseline, null, { nowMs: MYT('2027-01-20', '12:00'), days: 90, replacedAt })
      .isNew,
    false,
  );
});

test('a timetable switch-on not confirmed by a heartbeat by 19:30 becomes OFF', () => {
  // BEED, 15 Oct: last heard at 07:15 -- under the 30-minute rule OFF at
  // 19:00. Heard at 18:45 instead, it is set ON, then must be confirmed.
  const beed = {
    operating_state: 'OFF',
    health_state: 'GOOD',
    state_source: 'TELEMETRY',
    health_validated_at: new Date(MYT('2026-10-15', '07:15')),
    reading_at: new Date(MYT('2026-10-15', '07:15')),
  };
  assert.equal(
    decideBoundary(beed, TT, MYT('2026-10-15', '19:00')).fields.operating_state,
    'OFF',
    'a reading from the morning does not count',
  );
  const heard = {
    ...beed,
    health_validated_at: new Date(MYT('2026-10-15', '18:45')),
    reading_at: new Date(MYT('2026-10-15', '18:45')),
  };
  const atSwitchOn = decideBoundary(heard, TT, MYT('2026-10-15', '19:00'));
  assert.equal(atSwitchOn.fields.operating_state, 'ON');
  const forecast = { ...heard, ...atSwitchOn.fields };
  assert.equal(
    decideSwitchOnExpiry(forecast, TT, MYT('2026-10-15', '19:29')),
    null,
    'still within 30 minutes',
  );
  const expired = decideSwitchOnExpiry(forecast, TT, MYT('2026-10-15', '19:30'));
  assert.equal(expired.fields.operating_state, 'OFF');
  assert.equal(expired.fields.state_source, 'SCHEDULE');
  assert.equal(expired.fields.state_reason, 'switch_on_not_confirmed');
  assert.equal(expired.fields.state_since.getTime(), MYT('2026-10-15', '19:30'));
  // A heartbeat since the switch-on decided it; a confirmed ON never expires.
  assert.equal(
    decideSwitchOnExpiry(
      { ...forecast, reading_at: new Date(MYT('2026-10-15', '19:20')) },
      TT,
      MYT('2026-10-15', '20:30'),
    ),
    null,
  );
  assert.equal(
    decideSwitchOnExpiry(
      { ...forecast, state_source: 'TELEMETRY' },
      TT,
      MYT('2026-10-15', '20:30'),
    ),
    null,
  );
  // Applied once: the OFF it leaves is not ON.
  assert.equal(
    decideSwitchOnExpiry({ ...forecast, ...expired.fields }, TT, MYT('2026-10-15', '20:30')),
    null,
  );
  // Not after the cycle has ended.
  assert.equal(decideSwitchOnExpiry(forecast, TT, MYT('2026-10-16', '07:30')), null);
});

test('UNKNOWN is only a lantern with no valid heartbeat for over 48 hours', () => {
  const now = MYT('2026-10-16', '20:00');
  const heard = {
    health_state: 'GOOD',
    health_validated_at: new Date(MYT('2026-10-15', '21:00')),
    state_source: 'TELEMETRY',
  };
  // Heard within 48 hours: never UNKNOWN, whatever is stored.
  assert.equal(
    resolveDisplayState({ ...heard, operating_state: 'UNKNOWN' }, { nowMs: now }).display,
    'OFF',
  );
  assert.equal(
    resolveDisplayState({ ...heard, operating_state: null }, { nowMs: now }).display,
    'OFF',
  );
  assert.equal(
    resolveDisplayState({ ...heard, operating_state: 'ON' }, { nowMs: now }).display,
    'ON',
  );
  // Not heard for over 48 hours: UNKNOWN, even if it was last ON.
  const lost = {
    ...heard,
    health_validated_at: new Date(MYT('2026-10-14', '19:59')),
    operating_state: 'ON',
  };
  assert.equal(resolveDisplayState(lost, { nowMs: now }).display, 'UNKNOWN');
  // And never heard at all.
  assert.equal(resolveDisplayState(null, { nowMs: now }).display, 'UNKNOWN');
});

test('a heartbeat taken in the hour before switch-on but delivered after it still sets the switch-on ON', () => {
  // 18:58 heartbeat delivered at 19:03: at 19:00 the backend had no evidence.
  const beforeDelivery = {
    operating_state: 'OFF',
    health_state: 'GOOD',
    state_source: 'TELEMETRY',
    health_validated_at: new Date(MYT('2026-10-16', '07:15')),
    reading_at: new Date(MYT('2026-10-16', '07:15')),
  };
  const atSwitchOn = decideBoundary(beforeDelivery, TT, MYT('2026-10-16', '19:00'));
  assert.equal(atSwitchOn.fields.operating_state, 'OFF');
  const state = { ...beforeDelivery, ...atSwitchOn.fields };
  const late = decideReading(
    state,
    reading('2026-10-16', '18:58', { power: 0, vrms: 0, lampCtrl: 0, command: 'OFF', ack: 'E1' }),
    TT,
  );
  assert.equal(late.lateEvidence, true);
  assert.deepEqual(
    [
      late.fields.operating_state,
      late.fields.state_source,
      late.fields.confirmed,
      late.fields.state_reason,
    ],
    ['ON', 'SCHEDULE', false, 'cycle_start'],
  );
  assert.equal(late.fields.state_since.getTime(), MYT('2026-10-16', '19:00'));
  // Still has to be confirmed by 19:30.
  const upgraded = { ...state, ...late.fields };
  assert.equal(
    decideSwitchOnExpiry(upgraded, TT, MYT('2026-10-16', '19:30')).fields.operating_state,
    'OFF',
  );
  // A faulty lantern's late evidence keeps the fault.
  assert.equal(
    decideReading({ ...state, health_state: 'FAULTY' }, reading('2026-10-16', '18:58'), TT).fields
      .state_reason,
    'cycle_start_faulty',
  );
  // Older than the hour, or not a valid reading: no change.
  assert.equal(decideReading(state, reading('2026-10-16', '17:55'), TT).lateEvidence, undefined);
  assert.equal(
    decideReading(state, reading('2026-10-16', '18:58', { valid: false }), TT).lateEvidence,
    undefined,
  );
});

test('no heartbeat 18:00-19:00: OFF at the switch-on until its first heartbeat, however last night ended', () => {
  // User rule 2026-10-30 (replacing 2026-10-16's "its last state"): BEED
  // ended last night lit; nothing heard since 07:15. On 29 Oct 988 of the
  // 1,757 lanterns set ON this way never reported and went OFF at 19:30.
  const beed = {
    operating_state: 'OFF',
    health_state: 'GOOD',
    state_source: 'SCHEDULE',
    state_reason: 'cycle_end',
    health_validated_at: new Date(MYT('2026-10-16', '07:15')),
    reading_at: new Date(MYT('2026-10-16', '07:15')),
  };
  for (const lastCycleState of ['ON', 'OFF', undefined]) {
    const start = decideBoundary(beed, TT, MYT('2026-10-16', '19:00'), { lastCycleState });
    assert.deepEqual(
      [
        start.fields.operating_state,
        start.fields.state_source,
        start.fields.confirmed,
        start.fields.state_reason,
      ],
      ['OFF', 'SCHEDULE', false, 'cycle_start_no_recent_reading'],
      `last night ${lastCycleState}`,
    );
  }
  // Its first heartbeat, lit, sets it ON.
  const off = {
    ...beed,
    ...decideBoundary(beed, TT, MYT('2026-10-16', '19:00'), { lastCycleState: 'ON' }).fields,
  };
  const lit = decideReading(
    off,
    reading('2026-10-16', '19:12', { power: 172, vrms: 240, lampCtrl: 1 }),
    TT,
  );
  assert.deepEqual([lit.fields.operating_state, lit.fields.state_reason], ['ON', 'switched_on']);

  // A heartbeat in the hour still sets it ON, unconfirmed until 19:30.
  const heard = { ...beed, health_validated_at: new Date(MYT('2026-10-16', '18:20')) };
  const on = decideBoundary(heard, TT, MYT('2026-10-16', '19:00'), { lastCycleState: 'OFF' });
  assert.deepEqual([on.fields.operating_state, on.fields.state_reason], ['ON', 'cycle_start']);
  const state = { ...heard, ...on.fields };
  assert.equal(decideSwitchOnExpiry(state, TT, MYT('2026-10-16', '19:29')), null);
  assert.equal(
    decideSwitchOnExpiry(state, TT, MYT('2026-10-16', '19:30')).fields.operating_state,
    'OFF',
  );
  // An ON written by the old rule before the change still expires at 19:30.
  assert.equal(
    decideSwitchOnExpiry(
      { ...state, state_reason: 'cycle_start_last_state' },
      TT,
      MYT('2026-10-16', '19:30'),
    ).fields.operating_state,
    'OFF',
  );
});

test('a lantern hidden from the map is in no operating count, only in hidden_from_map', () => {
  const now = MYT('2026-10-16', '20:00');
  const heard = (id) => ({
    identity_key: id,
    operating_state: 'OFF',
    health_state: 'GOOD',
    state_source: 'TELEMETRY',
    health_validated_at: new Date(MYT('2026-10-16', '19:30')),
  });
  const states = new Map([
    ['A1', heard('A1')],
    ['D1', heard('D1')],
  ]);
  const points = [
    { node_id: 'A1' },
    {
      node_id: 'D1',
      field_report_id: 9,
      field_report_type: 'decommissioned',
      field_report_hidden: true,
    },
  ];
  const counts = applyLanternStateOverlay(points, states, { nowMs: now });
  assert.equal(counts.OFF, 1);
  assert.equal(counts.LIFECYCLE, 0);
  assert.equal(counts.hidden_from_map, 1);
});

test('a heartbeat delivered late is still a reading of its own moment; one from the future is not', () => {
  // DA20, 16 Oct: taken 19:44, handled 20:04 -- the engine's 300 s gate calls it STALE.
  const now = MYT('2026-10-16', '20:04');
  assert.equal(isUsableReading({ status: 'VALID' }, MYT('2026-10-16', '20:03'), now), true);
  assert.equal(
    isUsableReading(
      { status: 'STALE', reason: 'heartbeat_stale' },
      MYT('2026-10-16', '19:44'),
      now,
    ),
    true,
  );
  assert.equal(
    isUsableReading(
      { status: 'STALE', reason: 'heartbeat_stale' },
      MYT('2026-10-16', '20:30'),
      now,
    ),
    false,
    'stamped in the future',
  );
  assert.equal(
    isUsableReading(
      { status: 'INVALID', reason: 'data_incomplete' },
      MYT('2026-10-16', '19:44'),
      now,
    ),
    false,
  );
});

test('a late heartbeat taken after switch-on still confirms it, even after the 19:30 cut-off', () => {
  const offAt1930 = {
    operating_state: 'OFF',
    state_source: 'SCHEDULE',
    confirmed: false,
    state_reason: 'switch_on_not_confirmed',
    state_since: new Date(MYT('2026-10-16', '19:30')),
    cycle_on_at: new Date(MYT('2026-10-16', '19:00')),
    reading_at: new Date(MYT('2026-10-16', '18:45')),
    health_state: 'GOOD',
  };
  // Taken 19:20 (lit), delivered 20:30.
  const confirmed = decideReading(offAt1930, reading('2026-10-16', '19:20'), TT);
  assert.deepEqual(
    [confirmed.fields?.operating_state, confirmed.fields?.state_source],
    ['ON', 'TELEMETRY'],
  );
  // One taken before the switch-on still cannot undo the schedule.
  assert.equal(
    decideReading(offAt1930, reading('2026-10-16', '18:55'), TT).skip,
    'before_schedule_transition',
  );
  // Nor can a late lit reading from before the 07:00 switch-off turn a lantern ON in the day.
  const offAt0700 = {
    operating_state: 'OFF',
    state_source: 'SCHEDULE',
    state_reason: 'cycle_end',
    state_since: new Date(MYT('2026-10-17', '07:00')),
    reading_at: new Date(MYT('2026-10-17', '06:20')),
  };
  assert.equal(
    decideReading(offAt0700, reading('2026-10-17', '06:50'), TT).skip,
    'before_schedule_transition',
  );
});

// User, 26 Oct: R17 / R18 are raised on the node's result bit whatever the
// lamp shows, and the map's ON / OFF then follows the lamp.
test('a control fault on the bit alone: ON / OFF follows the lamp', () => {
  const faulty = (rule) => ({ health_state: 'FAULTY', health_rule_id: rule });
  const lit = reading('2026-10-25', '21:00', {
    power: 192.8,
    irms: 0.807,
    lampCtrl: 1,
    command: 'ON',
  });
  const dark = reading('2026-10-25', '21:00', {
    power: 8.7,
    irms: 0.101,
    lampCtrl: 1,
    command: 'ON',
  });
  assert.deepEqual(operatingFromReading(lit, faulty('R17')), {
    state: 'ON',
    reason: 'lit_with_control_fault',
  });
  assert.equal(operatingFromReading(dark, faulty('R17')).state, 'OFF');
  const offLit = reading('2026-10-25', '21:00', {
    power: 172,
    irms: 0.75,
    lampCtrl: 0,
    command: 'OFF',
  });
  const offDark = reading('2026-10-25', '21:00', {
    power: 4.6,
    irms: 0.05,
    lampCtrl: 0,
    command: 'OFF',
  });
  assert.equal(operatingFromReading(offLit, faulty('R18')).state, 'ON');
  assert.deepEqual(operatingFromReading(offDark, faulty('R18')), {
    state: 'OFF',
    reason: 'dark_with_control_fault',
  });
  // A lamp-not-lighting fault (R08) is OFF whatever: the lamp is what failed.
  assert.equal(operatingFromReading(lit, faulty('R08')).state, 'OFF');
});

// User, 5 Nov: told ON at a lantern fault's voltage and power but under
// 0.04 A is a normal OFF, so the map draws it OFF.
test('a told-ON reading the engine judged a normal OFF (no load current) is OFF', () => {
  const decision = {
    primary_rule_id: 'R01',
    evidence: { reason: 'outside_fault_current', effective_command: 'ON', lamp_ctrl: 1 },
  };
  const reading = readingFrom(
    {
      source_timestamp: '2026-11-05T13:00:00Z',
      vrms: 235,
      irms: 0.03,
      power_w: 7,
      lamp_ctrl: 1,
      zcd: 1,
    },
    decision,
  );
  assert.equal(reading.normalOffByCurrent, true);
  assert.deepEqual(operatingFromReading(reading, { health_state: 'GOOD' }), {
    state: 'OFF',
    reason: 'outside_fault_current',
  });
  // The same reading without that verdict follows the command.
  const plain = readingFrom(
    {
      source_timestamp: '2026-11-05T13:00:00Z',
      vrms: 235,
      irms: 0.05,
      power_w: 7,
      lamp_ctrl: 1,
      zcd: 1,
    },
    { primary_rule_id: 'R08', evidence: { effective_command: 'ON' } },
  );
  assert.equal(plain.normalOffByCurrent, false);
  assert.equal(operatingFromReading(plain, { health_state: 'GOOD' }).state, 'ON');
});
