import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../src/config/db.js';
import {
  hideDiagnosticsOnPoint,
  overviewStatusForFeature,
} from '../src/controllers/analyticsController.js';
import { permissionsForRole, seesMapDiagnostics } from '../src/config/accountPermissions.js';

after(() => sequelize.close().catch(() => {}));

const point = (overrides = {}) => ({
  classification_authority: 'streetlight_rule_engine_v2',
  lifecycle_status: 'ACTIVE',
  expected_lantern_on: true,
  expected_on: true,
  ...overrides,
});

test('DBKL sees a controller that never switched on as an OFF lantern', () => {
  // R17: commanded ON and dark, the node holding its OFF output.
  const r18 = point({
    active_rule_id: 'R17',
    rule_id: 'R17',
    pwr: 0.5,
    effective_command: 'ON',
    lamp_state: 'off',
  });
  assert.equal(overviewStatusForFeature({ ...r18 }), 'node_fault');
  assert.equal(overviewStatusForFeature(hideDiagnosticsOnPoint({ ...r18 })), 'off');
});

test('DBKL sees a lit lantern with a sensor diagnostic as ON', () => {
  const r05 = point({
    active_rule_id: 'R05',
    rule_id: 'R05',
    pwr: 172,
    effective_command: 'ON',
    lamp_state: 'on',
  });
  assert.equal(overviewStatusForFeature({ ...r05 }), 'sensor_fault');
  assert.equal(overviewStatusForFeature(hideDiagnosticsOnPoint({ ...r05 })), 'on');
});

test('site and lantern issues are untouched for DBKL', () => {
  for (const [ruleId, status] of [
    ['R08', 'faulty'],
    ['R12', 'power_loss'],
    ['R11', 'supply_fault'],
  ]) {
    const issue = point({
      active_rule_id: ruleId,
      rule_id: ruleId,
      pwr: 0,
      effective_command: 'ON',
    });
    assert.equal(overviewStatusForFeature(hideDiagnosticsOnPoint({ ...issue })), status, ruleId);
  }
});

test('DBKL gets no warning on a lantern', () => {
  const warned = hideDiagnosticsOnPoint(
    point({
      active_rule_id: 'R10',
      rule_id: 'R10',
      warning_rule_id: 'R10',
      warning_label: 'LOW_VOLTAGE',
      pwr: 170,
    }),
  );
  assert.equal(warned.warning_rule_id, null);
  assert.equal(warned.warning_label, null);
});

// User, 26 Oct: DBKL sees all issues too, so every role has the diagnostics.
test('every role sees the map diagnostics, DBKL included', () => {
  const user = (role) => ({ role, status: 'active', permissions: [] });
  for (const role of ['dbkl', 'admin', 'manager', 'operator', 'control_room', 'viewer']) {
    assert.equal(seesMapDiagnostics(user(role)), true, role);
  }
  assert.equal(seesMapDiagnostics(null), true, 'no session keeps the full view');
  assert.deepEqual(permissionsForRole('dbkl'), [
    'map.view',
    'map.diagnostics',
    // User, 1 Dec 2026: DBKL can add a field report.
    'fieldreports.create',
    'statistics.view',
    'assets.view',
    'maintenance.view',
    'incidents.view',
    'reports.view',
    'account.view',
    'account.edit',
  ]);
  assert.equal(permissionsForRole('dbkl').includes('schedules.view'), false);
});

test('DBKL incident screens record only site issues and lantern faults', async () => {
  const { AUDIENCE_INCIDENT_RULE_IDS } = await import(
    '../src/controllers/incidentNightMapController.js'
  );
  assert.deepEqual([...AUDIENCE_INCIDENT_RULE_IDS].sort(), [
    'R08',
    'R09',
    'R11',
    'R12',
    'R13',
    'R14',
    'R15',
    'R18',
  ]);
  for (const hidden of ['R04', 'R05', 'R06', 'R07', 'R10', 'R16', 'R17']) {
    assert.equal(AUDIENCE_INCIDENT_RULE_IDS.includes(hidden), false, hidden);
  }
});
