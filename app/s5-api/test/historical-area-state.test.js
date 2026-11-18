import assert from 'node:assert/strict';
import test from 'node:test';

import {
  classifyHistoricalLantern,
  countHistoricalLanterns,
  manualCommandOfReading,
} from '../src/services/historicalAreaStateService.js';

// The Historical right panel classifies an hour the way the live map
// classifies now (user spec 2026-10-20).
const P0 = {
  p_id: 0,
  t_on: { h: 19, m: 0, d: 50 },
  t1: { en: true, h: 19, m: 5, d: 100 },
  t_off: { h: 7, m: 0, d: 0 },
};
const PROFILES = {
  default_profile: 0,
  profiles: { 0: P0 },
  lantern_overrides: {},
  group_overrides: {},
};
const at = Date.parse('2026-10-19T21:59:59.999+08:00');
const judge = (facts, options = {}) =>
  classifyHistoricalLantern(
    { identity_key: 'A1', lantern_id: 'A1', group_id: 'G' },
    { heardWithin48h: true, ...facts },
    { controlProfiles: PROFILES, atMs: at, ...options },
  );

test('out of service is its own operating state and raises nothing else', () => {
  const verdict = judge({ lifecycle: 'ACCIDENT', rules: [{ rule_id: 'R08' }] });
  assert.equal(verdict.operating, 'LIFECYCLE');
  assert.equal(verdict.device, null);
  assert.equal(verdict.control_target, null);
});

test('no reading in the 48 h before is UNKNOWN with no fault, but keeps its target', () => {
  const verdict = judge({ heardWithin48h: false, rules: [{ rule_id: 'R08' }] });
  assert.equal(verdict.operating, 'UNKNOWN');
  assert.equal(verdict.device, null);
  assert.equal(verdict.control_target, 'ON');
});

test('the stored state wins over the reading; without one the reading decides', () => {
  assert.equal(
    judge({ stored: { state: 'ON', source: 'SCHEDULE', confirmed: false } }).operating,
    'ON',
  );
  assert.equal(
    judge({ stored: { state: 'ON', source: 'SCHEDULE', confirmed: false } }).inferred,
    true,
  );
  assert.equal(judge({ reading: { power_w: '120' } }).operating, 'ON');
  assert.equal(judge({ reading: { power_w: '3' } }).operating, 'OFF');
  assert.equal(judge({}).operating, 'OFF');
});

test("every detected device fault is the lantern's; node degraded keeps its row (6 Nov)", () => {
  assert.equal(judge({ rules: [{ rule_id: 'R08', node_outputs: '1/0/0' }] }).device, 'LANTERN');
  assert.equal(judge({ rules: [{ rule_id: 'R08', node_outputs: '0/0/1' }] }).device, 'LANTERN');
  assert.equal(judge({ rules: [{ rule_id: 'R18' }] }).device, 'LANTERN');
  assert.equal(judge({ rules: [{ rule_id: 'R17' }] }).device, 'LANTERN');
  assert.equal(judge({ rules: [{ rule_id: 'R14' }] }).device, 'LANTERN');
  // Node degraded (27 Oct): its own row; a fault in the same hour wins.
  assert.equal(judge({ rules: [{ rule_id: 'R21' }] }).device, 'NODE_DEGRADED');
  assert.equal(judge({ rules: [{ rule_id: 'R22' }] }).device, 'NODE_DEGRADED');
  assert.equal(judge({ rules: [{ rule_id: 'R21' }, { rule_id: 'R17' }] }).device, 'LANTERN');
  // DBKL does not see the diagnostics.
  assert.equal(judge({ rules: [{ rule_id: 'R17' }] }, { hideDiagnostics: true }).device, null);
});

test("from 21 Oct the stored fault is the layers' and sets ON / OFF as the live map does", () => {
  const night = Date.parse('2026-10-26T22:59:59.999+08:00');
  const switchedOn = { state: 'ON', source: 'TELEMETRY', confirmed: true };
  // No relabel by the controller's bits: an R08 stays the lamp's.
  assert.equal(
    judge({ rules: [{ rule_id: 'R08', node_outputs: '0/0/1' }] }, { atMs: night }).device,
    'LANTERN',
  );
  // A lamp that does not light is OFF; a lamp stuck lit is ON.
  assert.equal(
    judge({ rules: [{ rule_id: 'R08' }], stored: switchedOn }, { atMs: night }).operating,
    'OFF',
  );
  assert.equal(
    judge({ rules: [{ rule_id: 'R17' }], stored: switchedOn }, { atMs: night }).operating,
    'OFF',
  );
  assert.equal(
    judge(
      {
        rules: [{ rule_id: 'R04' }],
        stored: { state: 'OFF', source: 'TELEMETRY', confirmed: true },
      },
      { atMs: night },
    ).operating,
    'ON',
  );
  assert.equal(
    judge({ rules: [{ rule_id: 'R05' }], stored: switchedOn }, { atMs: night }).operating,
    'ON',
  );
  assert.equal(judge({ rules: [{ rule_id: 'R05' }] }, { atMs: night }).device, 'NODE_DEGRADED');
  // Before 21 Oct the hour keeps the state stored then.
  assert.equal(judge({ rules: [{ rule_id: 'R08' }], stored: switchedOn }).operating, 'ON');
});

test('site issues in the live order of precedence', () => {
  assert.equal(
    judge({ rules: [{ rule_id: 'R12', blackout_group_id: 7 }] }).site,
    'GROUP_POWER_LOSS',
  );
  assert.equal(judge({ rules: [{ rule_id: 'R12' }] }).site, 'POWER_LOSS');
  assert.equal(judge({ rules: [{ rule_id: 'R12' }], lateMinutes: 20 }).site, 'POWER_LOSS');
  assert.equal(judge({ lateMinutes: 20, rules: [{ rule_id: 'R11' }] }).site, 'LATE_POWER_ON');
  assert.equal(judge({ rules: [{ rule_id: 'R15' }] }).site, 'OVER_VOLTAGE');
  assert.equal(judge({ underVoltage: true }).site, 'UNDER_VOLTAGE');
  assert.equal(judge({ underVoltage: true }, { hideDiagnostics: true }).site, null);
});

test('the control target follows P0 and a differing manual command', () => {
  assert.equal(judge({}).control_source, 'TIMETABLE');
  assert.equal(manualCommandOfReading({ ctrl_mode: '1', lamp_ctrl: '0' }), 'OFF');
  const held = judge({ reading: { power_w: '0', ctrl_mode: '1', lamp_ctrl: '0' } });
  assert.equal(held.control_target, 'OFF');
  assert.equal(held.control_source, 'MANUAL');
  const atDim = classifyHistoricalLantern(
    { lantern_id: 'A1' },
    { heardWithin48h: true },
    { controlProfiles: PROFILES, atMs: Date.parse('2026-10-19T19:02:00+08:00') },
  );
  assert.equal(atDim.control_target, 'DIM');
});

test('counts come out in the live panel shape', () => {
  const entries = [
    { lantern: { group_id: 'G1' }, verdict: judge({ stored: { state: 'ON' } }) },
    {
      lantern: { group_id: 'G1' },
      verdict: judge({ rules: [{ rule_id: 'R12', blackout_group_id: 4 }] }),
      blackoutGroupId: 4,
    },
    { lantern: { group_id: 'G2' }, verdict: judge({ lifecycle: 'PROJECT' }), reviewDue: true },
  ];
  const counts = countHistoricalLanterns(entries);
  assert.equal(counts.total, 3);
  assert.deepEqual(counts.operating, { ON: 1, OFF: 1, LIFECYCLE: 1, UNKNOWN: 0 });
  assert.equal(counts.site.GROUP_POWER_LOSS, 1);
  assert.equal(counts.blackoutGroups, 1);
  assert.equal(counts.lifecycle.PROJECT, 1);
  assert.equal(counts.lifecycleReviewDue, 1);
  assert.deepEqual(counts.control, { ON: 2, DIM: 0, OFF: 0, TIMETABLE: 2, MANUAL: 0 });
});

test('an issue reported by hand wins its section, even on a silent lantern (6 Nov)', () => {
  const node = { section: 'device', row: 'NODE' };
  const reported = judge({ rules: [{ rule_id: 'R17' }], fieldIssue: node });
  assert.equal(reported.device, 'NODE');
  assert.equal(reported.field_issue, 'NODE');
  // Not heard for 48 h: still counted, still in service.
  const silent = judge({ heardWithin48h: false, fieldIssue: node });
  assert.equal(silent.operating, 'UNKNOWN');
  assert.equal(silent.device, 'NODE');
  assert.equal(silent.lifecycle, null);
  // A site issue leaves the detected device fault alone.
  const late = judge({
    rules: [{ rule_id: 'R08' }],
    fieldIssue: { section: 'site', row: 'LATE_POWER_ON' },
  });
  assert.equal(late.device, 'LANTERN');
  assert.equal(late.site, 'LATE_POWER_ON');
  // Out of service: no issue.
  assert.equal(judge({ lifecycle: 'PROJECT', fieldIssue: node }).device, null);
});
