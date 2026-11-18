import test from 'node:test';
import assert from 'node:assert/strict';
import { incidentKindOf, RULE_CHANGES } from '../src/controllers/analytics/lanternIncidents.js';

test('each rule lands in the live map section it is counted in', () => {
  assert.deepEqual(incidentKindOf('R08'), { kind: 'device', row: 'LANTERN' });
  assert.deepEqual(incidentKindOf('r18'), { kind: 'device', row: 'LANTERN' }); // node faults blamed on the lantern
  assert.deepEqual(incidentKindOf('R05'), { kind: 'device', row: 'NODE_DEGRADED' });
  assert.deepEqual(incidentKindOf('R12'), { kind: 'site', row: 'POWER_LOSS' });
  assert.deepEqual(incidentKindOf('R13'), { kind: 'site', row: 'GROUP_POWER_LOSS' });
  assert.deepEqual(incidentKindOf('R10'), { kind: 'warning', row: 'UNDER_VOLTAGE' });
  assert.deepEqual(incidentKindOf('R11'), { kind: 'warning', row: 'OVER_VOLTAGE' });
});

test('rule changes are listed oldest first for the strip markers', () => {
  const dates = RULE_CHANGES.map((change) => change.date);
  assert.deepEqual([...dates].sort(), dates);
});

test('a lamp flickering on the lit line is one incident, not thirty', async () => {
  const { mergeRulePeriods } = await import('../src/controllers/analytics/lanternIncidents.js');
  const at = (hhmm) => `2026-11-09T${hhmm}:00.000Z`;
  const periods = [
    { row: 'LANTERN', rule_id: 'R08', started_at: at('22:02'), ended_at: at('22:09') },
    { row: 'LANTERN', rule_id: 'R08', started_at: at('22:28'), ended_at: at('22:42') },
    { row: 'LANTERN', rule_id: 'R08', started_at: at('22:48'), ended_at: at('23:08') },
    // Two hours later: a separate incident.
    { row: 'LANTERN', rule_id: 'R08', started_at: '2026-11-10T01:10:00.000Z', ended_at: null },
    // Another kind overlapping in time stays apart.
    { row: 'UNDER_VOLTAGE', rule_id: 'R10', started_at: at('22:30'), ended_at: at('22:50') },
  ];
  const merged = mergeRulePeriods(periods);
  const lantern = merged.filter((entry) => entry.row === 'LANTERN');
  assert.equal(lantern.length, 2);
  const night = lantern.find((entry) => entry.episodes === 3);
  assert.equal(night.started_at, at('22:02'));
  assert.equal(night.ended_at, at('23:08'));
  assert.equal(merged.filter((entry) => entry.row === 'UNDER_VOLTAGE').length, 1);
});
