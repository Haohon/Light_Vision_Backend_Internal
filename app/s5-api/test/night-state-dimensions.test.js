import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyNightLantern,
  deviceFaultOf,
  nightControllerFaults,
  operatingStateOf,
  siteConditionOf,
} from '../src/services/nightStateDimensions.js';
import { controllerOutputsKey } from '../src/services/lampFaultNodeOutputs.js';

/*
| The Statistics night view counts a night the way the live map counts
| (user rule 2026-10-13). Cases from the night of 12-13 Oct.
*/

const night = (identity, worst, rule, extra = {}) => ({
  identity_key: identity,
  node_id: identity,
  worst_state: worst,
  night_outcome_rule_id: rule,
  window_to: '2026-10-12T23:00:00.000Z',
  ...extra,
});

test('a lamp fault the controller caused is a node fault: every R18, and R08 held off', async () => {
  const rows = [
    night('7CCD', 'lantern_fault', 'R08'),
    night('7C6B', 'lantern_fault', 'R08'),
    night('61D4', 'lantern_fault', 'R18'),
  ];
  const atMs = Date.parse('2026-10-12T23:00:00.000Z');
  const lookup = async () =>
    new Map([
      [controllerOutputsKey('7CCD', atMs), '0/1/1'],
      [controllerOutputsKey('7C6B', atMs), '1/1/1'],
    ]);
  const faults = await nightControllerFaults(rows, { lookup });
  assert.deepEqual([...faults.keys()].sort(), ['61D4', '7CCD']);
  assert.equal(faults.get('7CCD').nodeOutputs, '0/1/1');
  assert.equal(deviceFaultOf(rows[0], faults), 'NODE');
  assert.equal(deviceFaultOf(rows[1], faults), 'LANTERN', 'switched on and dark: the lamp');
  assert.equal(deviceFaultOf(rows[2], faults), 'NODE');
  assert.equal(deviceFaultOf(night('6B73', 'node_fault', 'R17')), 'NODE');
  assert.equal(deviceFaultOf(night('8E90', 'sensor_fault', 'R07')), 'NODE');
  assert.equal(deviceFaultOf(night('P1', 'asset_fault', 'R14')), 'LANTERN');
  assert.equal(deviceFaultOf(night('B5ED', 'critical', 'R12')), null, 'a power cut is the site');
});

test('site issues: one per lantern, group power loss first, then supply loss, late power ON, voltage', () => {
  const context = {
    groupKeys: new Set(['BF1C']),
    lateMinutes: new Map([
      ['B5ED', 28],
      ['E2C9', 40],
    ]),
  };
  assert.equal(siteConditionOf(night('BF1C', 'critical', 'R12'), context), 'GROUP_POWER_LOSS');
  assert.equal(siteConditionOf(night('ADA5', 'critical', 'R12'), context), 'POWER_LOSS');
  assert.equal(
    siteConditionOf(night('B5ED', 'normal', 'R02'), context),
    'LATE_POWER_ON',
    'not a supply loss',
  );
  assert.equal(siteConditionOf(night('E2C9', 'supply_fault', 'R11'), context), 'LATE_POWER_ON');
  assert.equal(siteConditionOf(night('E2CA', 'supply_fault', 'R11'), context), 'OVER_VOLTAGE');
  assert.equal(siteConditionOf(night('6B80', 'warning', 'R10'), context), 'UNDER_VOLTAGE');
  assert.equal(siteConditionOf(night('F606', 'normal', 'R02'), context), null);
});

test('operating state: lit at some reading, reported but never lit, or no reading all night', () => {
  assert.equal(
    operatingStateOf(night('61D4', 'normal', 'R02', { first_on_at: '2026-10-12T11:04:47Z' })),
    'ON',
  );
  assert.equal(
    operatingStateOf(night('7C6B', 'lantern_fault', 'R08', { first_on_at: null })),
    'OFF',
  );
  assert.equal(operatingStateOf(night('SELM', 'no_data', null, { first_on_at: null })), 'UNKNOWN');
});

test('a lantern under a field report raises no device fault or site issue', () => {
  const context = {
    reports: new Map([['7CCD', 'PROJECT']]),
    controllerFaults: new Map([['7CCD', { ruleId: 'R08', nodeOutputs: '0/1/1' }]]),
    groupKeys: new Set(),
    lateMinutes: new Map([['7CCD', 30]]),
  };
  const verdict = classifyNightLantern(night('7CCD', 'lantern_fault', 'R08'), context);
  assert.deepEqual(
    { lifecycle: verdict.lifecycle, device: verdict.device, site: verdict.site },
    { lifecycle: 'PROJECT', device: null, site: null },
  );
});
