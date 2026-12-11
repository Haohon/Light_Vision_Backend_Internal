import test from 'node:test';
import assert from 'node:assert/strict';

/*
 * User, 30 Nov 2026: the Incidents tab's types are the Historical / live
 * panel's Device faults and Site issues rows -- Lantern fault, Node fault,
 * Node degraded, Group power loss / Blackout, Individual supply loss, Late
 * power ON, Under-voltage / Over-voltage -- filed as the Historical
 * classifier files them.
 */

const {
  INCIDENT_TYPES,
  RULE_TO_TYPE,
  applyLatePowerOn,
  applyReportedIssue,
  lateIncident,
  lateVerdictsOf,
  reportedIncident,
} = await import('../src/controllers/incidentNightMapController.js');
const { classifyHistoricalLantern } = await import('../src/services/historicalAreaStateService.js');

const HISTORICAL_ROW_TO_TYPE = {
  LANTERN: 'lantern_fault',
  NODE: 'node_fault',
  NODE_DEGRADED: 'node_degraded',
  GROUP_POWER_LOSS: 'group_power_loss',
  POWER_LOSS: 'supply_loss',
  LATE_POWER_ON: 'late_power_on',
  OVER_VOLTAGE: 'voltage',
  UNDER_VOLTAGE: 'voltage',
};

const historicalTypeOf = (facts) => {
  const verdict = classifyHistoricalLantern(
    { lantern_id: 'X1', group_id: 'G1' },
    { heardWithin48h: true, reading: { power_w: 0 }, rules: [], ...facts },
  );
  return HISTORICAL_ROW_TO_TYPE[verdict.device] || HISTORICAL_ROW_TO_TYPE[verdict.site] || null;
};

test('the incident types are the panel rows, in its words', () => {
  assert.deepEqual(
    Object.entries(INCIDENT_TYPES).map(([key, meta]) => [key, meta.label]),
    [
      ['lantern_fault', 'Lantern fault'],
      ['node_fault', 'Node fault'],
      ['node_degraded', 'Node degraded'],
      ['group_power_loss', 'Group power loss / Blackout'],
      ['supply_loss', 'Individual supply loss'],
      ['late_power_on', 'Late power ON'],
      ['voltage', 'Under-voltage / Over-voltage'],
      ['other', 'Other / Unknown'],
    ],
  );
});

test('every rule is filed under the row the Historical classifier puts it in', () => {
  for (const [ruleId, type] of Object.entries(RULE_TO_TYPE)) {
    // Under-voltage is a standing R10 there, not one of the hour's faults.
    const facts = ruleId === 'R10' ? { underVoltage: true } : { rules: [{ rule_id: ruleId }] };
    assert.equal(type, historicalTypeOf(facts), ruleId);
  }
  // An R12 inside a blackout group is the group's.
  assert.equal(
    historicalTypeOf({ rules: [{ rule_id: 'R12', blackout_group_id: 'BG1' }] }),
    'group_power_loss',
  );
  assert.equal(historicalTypeOf({ lateMinutes: 42 }), 'late_power_on');
});

test("late power ON counts this night's late lanterns and every late evening", () => {
  const lateAt = (iso) => ({ status: 'late', delayMinutes: 75, powerUpAt: iso });
  const late = lateVerdictsOf(
    ['2026-11-28', '2026-11-29'],
    [
      new Map([['ab12', lateAt('2026-11-28T12:30:00.000Z')]]),
      new Map([
        ['AB12', lateAt('2026-11-29T12:30:00.000Z')],
        // On time (status), so not counted.
        ['CD34', { status: 'on_time', delayMinutes: 3, powerUpAt: '2026-11-29T11:03:00.000Z' }],
      ]),
    ],
  );
  assert.deepEqual([...late.tonight.keys()], ['AB12']);
  assert.equal(late.count.get('AB12'), 2);
  assert.equal(late.count.has('CD34'), false);
});

test('late power ON is filed only where it ranks first', () => {
  const voltage = applyLatePowerOn({ incident_type: 'voltage' }, { delayMinutes: 41.6 });
  assert.equal(voltage.incident_type, 'late_power_on');
  assert.equal(voltage.late_power_on_min, 42);
  const lamp = applyLatePowerOn({ incident_type: 'lantern_fault' }, { delayMinutes: 30 });
  assert.equal(lamp.incident_type, 'lantern_fault');
  assert.equal(lamp.late_power_on_min, 30);

  const only = lateIncident({ delayMinutes: 90, powerUpAt: '2026-11-29T13:00:00.000Z' });
  assert.equal(only.incident_type, 'late_power_on');
  assert.equal(only.status, 'recovered');
  assert.equal(only.detected_at, '2026-11-29T11:30:00.000Z');
  assert.equal(only.duration_seconds, 5400);
});

test('a reported issue wins its own section, and is the only Node fault', () => {
  const span = { id: 7, found_at: '2026-11-29T10:00:00.000Z', closed_at: null };
  const report = { type: 'node_fault', span, openAtEnd: true };

  const lamp = applyReportedIssue(
    { incident_type: 'lantern_fault', status: 'recovered', recovered_at: 'x' },
    report,
  );
  assert.equal(lamp.incident_type, 'node_fault');
  assert.equal(lamp.status, 'affected');
  assert.equal(lamp.field_report_id, 7);

  // A power loss outranks it: one marker per lantern, the live map's order.
  const cut = applyReportedIssue({ incident_type: 'supply_loss' }, report);
  assert.equal(cut.incident_type, 'supply_loss');

  const only = reportedIncident(report, Date.parse('2026-11-29T23:00:00.000Z'));
  assert.equal(only.incident_type, 'node_fault');
  assert.equal(only.status, 'affected');
  assert.equal(only.duration_seconds, 13 * 3600);
});
