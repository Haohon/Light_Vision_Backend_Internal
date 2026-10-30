import assert from 'node:assert/strict';
import test from 'node:test';

import {
  controlOf,
  controlTargetAt,
  countControlTargets,
  manualCommandOf,
  profileFor,
} from '../src/services/controlProfileService.js';

// P0 as config.json holds it: 19:00 DIM 50%, 19:05 ON 100%, 07:00 OFF.
const P0 = {
  p_id: 0,
  t_on: { h: 19, m: 0, d: 50 },
  t1: { en: true, h: 19, m: 5, d: 100 },
  t2: { en: false, h: 0, m: 1, d: 50 },
  t3: { en: false, h: 1, m: 0, d: 20 },
  t4: { en: false, h: 3, m: 0, d: 10 },
  t5: { en: false, h: 5, m: 30, d: 100 },
  t_off: { h: 7, m: 0, d: 0 },
};
const PROFILES = {
  default_profile: 0,
  profiles: { 0: P0 },
  lantern_overrides: {},
  group_overrides: {},
};
const myt = (hhmm) => Date.parse(`2026-10-20T${hhmm}:00+08:00`);

test('P0 targets through the day', () => {
  assert.equal(controlTargetAt(P0, myt('18:59')).target, 'OFF');
  assert.equal(controlTargetAt(P0, myt('19:00')).target, 'DIM');
  assert.equal(controlTargetAt(P0, myt('19:04')).level, 50);
  assert.equal(controlTargetAt(P0, myt('19:05')).target, 'ON');
  assert.equal(
    controlTargetAt(Object.assign({}, P0), Date.parse('2026-10-21T02:30:00+08:00')).target,
    'ON',
  );
  assert.equal(controlTargetAt(P0, Date.parse('2026-10-21T06:59:00+08:00')).target, 'ON');
  assert.equal(controlTargetAt(P0, Date.parse('2026-10-21T07:00:00+08:00')).target, 'OFF');
  assert.equal(controlTargetAt(P0, myt('12:00')).target, 'OFF');
});

test('a disabled stage is skipped', () => {
  const dimAtMidnight = { ...P0, t2: { en: true, h: 0, m: 1, d: 50 } };
  assert.equal(
    controlTargetAt(dimAtMidnight, Date.parse('2026-10-21T02:00:00+08:00')).target,
    'DIM',
  );
  assert.equal(controlTargetAt(P0, Date.parse('2026-10-21T02:00:00+08:00')).target, 'ON');
});

test('inheritance: lantern, then group, then the default', () => {
  const late = { ...P0, t_on: { h: 20, m: 0, d: 100 }, t1: { en: false, h: 20, m: 5, d: 100 } };
  const profiles = {
    ...PROFILES,
    lantern_overrides: { AD11: { index: 2, profile: late } },
    group_overrides: { SP_JDBK: { index: 1, profile: late } },
  };
  assert.equal(profileFor({ lantern_id: 'ad11', group_id: 'SP_JDBK' }, profiles).from, 'LANTERN');
  assert.equal(profileFor({ lantern_id: 'AD12', group_id: 'sp_jdbk' }, profiles).from, 'GROUP');
  assert.equal(profileFor({ lantern_id: 'AD13', group_id: 'OTHER' }, profiles).from, 'DEFAULT');
  assert.equal(
    controlOf({ lantern_id: 'AD12', group_id: 'SP_JDBK' }, profiles, myt('19:30')).target,
    'OFF',
  );
  assert.equal(controlOf({ lantern_id: 'AD13' }, profiles, myt('19:30')).target, 'ON');
});

test('a manual command is the source only when it differs from the timetable', () => {
  const now = myt('21:00');
  const seen = new Date(now - 10 * 60 * 1000).toISOString();
  const heldOff = { control_mode: 1, lamp_ctrl: 0, last_seen: seen };
  assert.equal(manualCommandOf(heldOff, now), 'OFF');
  assert.deepEqual(controlOf(heldOff, PROFILES, now), { target: 'OFF', source: 'MANUAL' });
  // The routine dusk switching, sent as a manual ON, is the timetable's.
  assert.deepEqual(controlOf({ control_mode: 1, lamp_ctrl: 1, last_seen: seen }, PROFILES, now), {
    target: 'ON',
    source: 'TIMETABLE',
  });
  // Automatic mode, or a manual mode heard more than 48 h ago, is not manual.
  assert.equal(manualCommandOf({ control_mode: 0, lamp_ctrl: 0, last_seen: seen }, now), null);
  assert.equal(
    manualCommandOf(
      { control_mode: 1, lamp_ctrl: 0, last_seen: new Date(now - 49 * 3600 * 1000).toISOString() },
      now,
    ),
    null,
  );
});

test('counts leave out lanterns out of service', () => {
  const now = myt('21:00');
  const seen = new Date(now - 60_000).toISOString();
  const counts = countControlTargets(
    [
      { lantern_id: 'A' },
      { lantern_id: 'B' },
      { lantern_id: 'C', manual_command: 'OFF', last_seen: seen },
      { lantern_id: 'D', field_report_id: 7 },
    ],
    PROFILES,
    now,
  );
  assert.deepEqual(counts, { ON: 2, DIM: 0, OFF: 1, TIMETABLE: 2, MANUAL: 1 });
});
