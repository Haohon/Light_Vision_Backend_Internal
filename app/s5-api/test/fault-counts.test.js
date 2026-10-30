import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BLACKOUT_CONFIG,
  nextBlackoutLifecycle,
  nextPowerLossLifecycle,
} from '../src/services/blackoutClassifier.js';
import { LANTERN_FAULT_CONFIG } from '../src/services/lanternFaultClassifier.js';
import {
  classifyStreetlightV2,
  DEFAULT_V2_CONFIG,
  reduceRuleLifecycle,
} from '../src/services/streetlightRuleEngineV2.js';

// The operators' rule since 2026-10-02: every detector raises a fault on 1
// reading and clears it on 1; a lamp fault is raised below 15 W and cleared
// only above 20 W; the voltage warnings keep their 211 V / 255 V recovery margin.

test('every detector raises on 1 reading and clears on 1', () => {
  assert.equal(DEFAULT_V2_CONFIG.confirmCount, 1);
  assert.equal(DEFAULT_V2_CONFIG.clearCount, 1);
  assert.equal(DEFAULT_V2_CONFIG.lanternClearCount, 1);
  assert.equal(BLACKOUT_CONFIG.activationReadings, 1);
  assert.equal(BLACKOUT_CONFIG.resolutionReadings, 1);
  assert.equal(BLACKOUT_CONFIG.blackoutActivationEvaluations, 1);
  assert.equal(BLACKOUT_CONFIG.blackoutResolutionEvaluations, 1);
  assert.equal(LANTERN_FAULT_CONFIG.activationReadings, 1);
  assert.equal(LANTERN_FAULT_CONFIG.resolutionReadings, 1);
});

test('the lamp fault limits are 15 W to raise and above 20 W to clear', () => {
  assert.equal(DEFAULT_V2_CONFIG.r08PowerMaxExclusive, 15);
  assert.equal(DEFAULT_V2_CONFIG.lanternClearPowerMinExclusive, 20);
});

test('the power-cut alarm raises on the first reading and clears on the first restored one', () => {
  let state = nextPowerLossLifecycle({}, { evidence: true });
  assert.equal(state.status, 'ACTIVE');
  assert.equal(state.action, 'activated');
  state = nextPowerLossLifecycle(state, { restored: true });
  assert.equal(state.status, 'RESOLVED');
  assert.equal(state.action, 'resolved');
});

test('a group blackout raises on the first evaluation and clears on the first clear one', () => {
  let state = nextBlackoutLifecycle({}, { affected_count: 9, denominator_count: 10 });
  assert.equal(state.status, 'ACTIVE');
  state = nextBlackoutLifecycle(state, { affected_count: 0, denominator_count: 10 });
  assert.equal(state.status, 'RESOLVED');
});

test('an under-voltage warning keeps its recovery margin: 208 V holds, 212 V clears', () => {
  const at = (second, vrms) =>
    classifyStreetlightV2(
      {
        schema_version: 'TEST',
        data_source: 'TEST',
        node_id: 'N1',
        parse_ok: true,
        parse_errors: [],
        source_timestamp: `2026-08-13T11:59:${second}.000Z`,
        vrms,
        irms: 0.2,
        power_w: 40,
        zcd: 1,
      },
      {
        now: '2026-08-13T12:00:00.000Z',
        command_result: { effective_command: 'ON', deterministic: true },
      },
    );
  let state = reduceRuleLifecycle({}, at('10', 180));
  assert.equal(state.active_rule_id, 'R10');
  state = reduceRuleLifecycle(state, at('20', 208));
  assert.equal(state.active_rule_id, 'R10');
  assert.equal(state.action, 'hysteresis_held');
  state = reduceRuleLifecycle(state, at('30', 212));
  assert.equal(state.active_rule_id, null);
  assert.equal(state.action, 'resolved');
});
