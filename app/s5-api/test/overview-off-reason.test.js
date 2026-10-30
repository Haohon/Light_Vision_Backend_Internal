import test from 'node:test';
import assert from 'node:assert/strict';

import { overviewOffReason } from '../src/controllers/analyticsController.js';

/*
 * The live map's OFF row expands into why each lantern is off. The reason is
 * computed per point against the request's clock, so a cached snapshot's OFF
 * lanterns follow the timetable without a rebuild.
 */

// 10:00 and 22:00 MYT on the same day.
const daytime = Date.parse('2026-09-29T02:00:00.000Z');
const night = Date.parse('2026-09-29T14:00:00.000Z');

const offPoint = (overrides = {}) => ({
  status: 'off',
  data_freshness: 'STALE',
  expected_state: null,
  expected_pwm: null,
  control_mode: 0,
  lamp_ctrl: 1,
  last_seen: '2026-09-29T01:00:00.000Z',
  ...overrides,
});

test('an OFF lantern is scheduled while the default timetable has it off', () => {
  assert.equal(overviewOffReason(offPoint(), daytime), 'scheduled');
  assert.equal(overviewOffReason(offPoint({ status: 'offline' }), daytime), 'scheduled');
});

test('an OFF lantern during lit hours has no nameable reason', () => {
  assert.equal(overviewOffReason(offPoint(), night), null);
  assert.equal(overviewOffReason(offPoint({ status: 'offline' }), night), null);
});

test("a stale reading's expectation is not taken as the timetable now", () => {
  // Last heard before 07:00, when its own profile still said ON. At 10:00 the
  // timetable has it off whatever that old reading claimed.
  const lastHeardAtDawn = offPoint({ expected_state: 'ON', expected_pwm: 100 });
  assert.equal(overviewOffReason(lastHeardAtDawn, daytime), 'scheduled');
});

test("a current reading's own profile wins over the default window", () => {
  // A group on a midnight-off profile, reporting now at 22:00. The readings
  // are dated inside the same window as the clock: a reading from the other
  // side of 19:00 / 07:00 is judged by the window instead (next test file,
  // power-up-carry-over.test.js).
  const laterProfile = offPoint({
    data_freshness: 'FRESH',
    expected_state: 'OFF',
    last_seen: '2026-09-29T13:50:00.000Z',
  });
  assert.equal(overviewOffReason(laterProfile, night), 'scheduled');
  const stillExpectedOn = offPoint({
    data_freshness: 'FRESH',
    expected_state: 'ON',
    last_seen: '2026-09-29T01:50:00.000Z',
  });
  assert.equal(overviewOffReason(stillExpectedOn, daytime), null);
});

// Node 8F02, 28 Sept: switched off by hand at 18:51 (ctrl_mode 0 -> 1,
// lamp_ctrl 0), E4 on the next three readings only, plain H1 after that while
// ctrl_mode stays 1. Its 22:22 reading, well after the E4s had stopped.
const heldOffByHand = offPoint({
  control_mode: 1,
  lamp_ctrl: 0,
  vrms: 231.2,
  data_freshness: 'FRESH',
  last_seen: '2026-09-29T13:52:08.000Z',
});

test('manual control holding the lamp OFF during lit hours is a manual override', () => {
  assert.equal(overviewOffReason(heldOffByHand, night), 'manual_override');
});

test('a manual OFF while the timetable has the lamp off anyway is scheduled', () => {
  // Batches of lanterns acknowledge E4 at every dawn switch-off.
  const dawnCommand = {
    ...heldOffByHand,
    data_freshness: 'STALE',
    last_seen: '2026-09-29T01:30:00.000Z',
  };
  assert.equal(overviewOffReason(dawnCommand, daytime), 'scheduled');
});

test('a manual OFF with no mains is not an operator holding the lamp off', () => {
  // Node AF19's last reading: 07:06 on 28 Sept, E4 / manual / OFF at 0 V.
  const af19 = {
    ...heldOffByHand,
    vrms: 0,
    data_freshness: 'STALE',
    last_seen: '2026-09-27T23:06:10.000Z',
  };
  assert.equal(overviewOffReason(af19, night), null);
  assert.equal(overviewOffReason(af19, daytime), 'scheduled');
  assert.equal(overviewOffReason({ ...heldOffByHand, vrms: null }, night), null);
});

test('manual control that commanded the lamp ON is not an override OFF', () => {
  const heldOnByHand = { ...heldOffByHand, lamp_ctrl: 1 };
  assert.equal(overviewOffReason(heldOnByHand, night), null);
});

test('automatic control is never a manual override, whatever the ack said', () => {
  // E4 with ctrl_mode 0 is the hand-back to the timetable, not a switch-off.
  assert.equal(overviewOffReason({ ...heldOffByHand, control_mode: 0 }, night), null);
  // A register that was not reported is not a 0.
  assert.equal(overviewOffReason({ ...heldOffByHand, lamp_ctrl: null }, night), null);
  assert.equal(overviewOffReason({ ...heldOffByHand, control_mode: null }, night), null);
});

test('a manual reading older than the map retains is no longer vouched for', () => {
  const weeksOld = {
    ...heldOffByHand,
    data_freshness: 'STALE',
    last_seen: '2026-08-03T07:17:00.000Z',
  };
  assert.equal(overviewOffReason(weeksOld, night), null);
  assert.equal(overviewOffReason(weeksOld, daytime), 'scheduled');
});

test('lit and faulted lanterns get no OFF reason', () => {
  for (const status of [
    'on',
    'dim',
    'faulty',
    'power_loss',
    'supply_fault',
    'day_burner',
    'node_fault',
    'sensor_fault',
  ]) {
    assert.equal(overviewOffReason(offPoint({ status }), daytime), null, status);
  }
});

// What 8F02's reading really carries: its own lamp command, OFF, in
// expected_state. The timetable's answer travels separately.
test('a fresh manual OFF is an override even though its lamp command reads OFF', () => {
  const asReported = { ...heldOffByHand, expected_state: 'OFF', timetable_expected_on: true };
  assert.equal(overviewOffReason(asReported, night), 'manual_override');
});

test('a fresh manual OFF while the timetable has it off is scheduled', () => {
  const timetableOff = { ...heldOffByHand, expected_state: 'OFF', timetable_expected_on: false };
  assert.equal(overviewOffReason(timetableOff, night), 'scheduled');
});

test('the timetable answer is not trusted for a stale reading', () => {
  const staleNight = { ...heldOffByHand, data_freshness: 'STALE', timetable_expected_on: false };
  assert.equal(overviewOffReason(staleNight, night), 'manual_override');
});
