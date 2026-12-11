import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyStreetlightV2,
  DEFAULT_V2_CONFIG,
} from '../src/services/streetlightRuleEngineV2.js';

/*
 * SELMOS's bulk status feed carries no ZCD register, and the rule ladder's
 * supply branches all key on one: R05 needs zcd === 1, R07 and the
 * healthy-voltage branch need vrms >= 206, R10 needs vrms >= 120, and the
 * scheduled-off / power-loss branch needs zcd === 0. A lantern reporting the
 * daytime feeder cut -- 0 V, 0 A, 0 W, commanded OFF, no ZCD -- would match
 * NOTHING without a branch of its own.
 *
 * Measured 2026-09-17: 6,104 lanterns held VALID classifiable telemetry with
 * no rule, 5,901 of them at exactly 0/0/0. They showed as "Unclassified
 * Telemetry", and the nightly replay folds unclassified readings into
 * `warning`, so they inflated that bucket too.
 */

const observation = (overrides = {}) => ({
  node_id: 'TEST',
  parse_ok: true,
  parse_errors: [],
  source_timestamp: new Date().toISOString(),
  vrms: 0,
  irms: 0,
  power_w: 0,
  zcd: null,
  ...overrides,
});

const classify = (obs, context = {}) =>
  classifyStreetlightV2(
    obs,
    { now: new Date(), effective_command: 'OFF', ...context },
    DEFAULT_V2_CONFIG,
  );

test('the daytime feeder cut is Normal OFF even when ZCD is absent', () => {
  const decision = classify(observation(), { expected_on: false });
  assert.equal(decision.primary_rule_id, 'R01');
  assert.equal(decision.quality.classifiable, true);
  assert.equal(decision.evidence?.scheduled_supply_off, true);
  assert.equal(decision.evidence?.zcd_absent, true);
});

test('a measured zero-cross still takes the original branch', () => {
  // zcd === 0 is a positive measurement and keeps its existing handling.
  const scheduled = classify(observation({ zcd: 0 }), { expected_on: false });
  assert.equal(scheduled.primary_rule_id, 'R01');
  assert.notEqual(scheduled.evidence?.zcd_absent, true);
});

test('an absent ZCD may never raise a power loss on its own', () => {
  // The whole point of the split: a feed that cannot report ZCD must not start
  // reporting outages. Only a measured zcd === 0 or an explicit E2 may.
  const expectedLit = classify(observation(), { expected_on: true });
  assert.notEqual(expectedLit.primary_rule_id, 'R12');

  // A caller that cannot say what was expected must not get R01 either.
  const unknownExpectation = classify(observation(), {});
  assert.notEqual(unknownExpectation.primary_rule_id, 'R01');

  // ...while a measured zcd === 0 while expected lit is still R12.
  const measuredOutage = classify(observation({ zcd: 0 }), { expected_on: true });
  assert.equal(measuredOutage.primary_rule_id, 'R12');
});

test('ZCD = 1 below 120 V stays unclassified, as node 6426 requires', () => {
  // Telemetry that contradicts itself is not the same as telemetry that is
  // merely missing a register.
  const contradictory = classify(observation({ zcd: 1, irms: 0.5 }), { expected_on: false });
  assert.notEqual(contradictory.primary_rule_id, 'R01');
  assert.notEqual(contradictory.primary_rule_id, 'R12');
});
