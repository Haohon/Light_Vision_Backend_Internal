import test from 'node:test';
import assert from 'node:assert/strict';

import { hasR04DayBurnerEvidence } from '../src/controllers/analyticsController.js';
import { DEFAULT_V2_CONFIG } from '../src/services/streetlightRuleEngineV2.js';

/*
 * The overview re-derives R04 so a day burner is not projected back to plain
 * ON, and that re-check must stay term for term identical to the engine's own
 * trigger. It has drifted twice.
 *
 * Node 94D6 (BATU), 2026-09-17 10:13 MYT: 244.04 V, 0.726 A, 171.9 W,
 * commanded OFF, ZCD absent (SELMOS's bulk feed never reports it). The engine
 * had accepted a null ZCD since 2026-09-03; this re-check still demanded
 * exactly 1, so the lantern showed as a healthy lit lantern in the middle of
 * the morning and was counted in the area list's ON column.
 */

// 10:13 MYT.
const daytime = '2026-09-17T02:13:11.000Z';

const node94D6 = {
  vrms: 244.04,
  irms: 0.726,
  pwr: 171.9,
  zcd: null,
  effective_command: 'OFF',
  source_timestamp: daytime,
};

test('a SELMOS bulk row with no ZCD is still a day burner', () => {
  assert.equal(hasR04DayBurnerEvidence(node94D6), true);
});

test('an explicit ZCD of 0 contradicts the symptom and is rejected', () => {
  // Absent is unknown; zero is a measurement that disagrees.
  assert.equal(hasR04DayBurnerEvidence({ ...node94D6, zcd: 0 }), false);
  assert.equal(hasR04DayBurnerEvidence({ ...node94D6, zcd: 1 }), true);
});

test('the thresholds are the engine config, not copies that can drift', () => {
  const { voltageLowMaxExclusive, voltageHighMaxInclusive, powerOffMaxInclusive, currentOnMinInclusive } = DEFAULT_V2_CONFIG;
  assert.equal(voltageLowMaxExclusive, 206);
  assert.equal(voltageHighMaxInclusive, 260);
  assert.equal(powerOffMaxInclusive, 10);
  assert.equal(currentOnMinInclusive, 0.100);

  assert.equal(hasR04DayBurnerEvidence({ ...node94D6, vrms: voltageLowMaxExclusive }), true);
  assert.equal(hasR04DayBurnerEvidence({ ...node94D6, vrms: voltageLowMaxExclusive - 0.01 }), false);
  assert.equal(hasR04DayBurnerEvidence({ ...node94D6, vrms: voltageHighMaxInclusive }), true);
  assert.equal(hasR04DayBurnerEvidence({ ...node94D6, vrms: voltageHighMaxInclusive + 0.01 }), false);
  assert.equal(hasR04DayBurnerEvidence({ ...node94D6, pwr: powerOffMaxInclusive }), false);
  assert.equal(hasR04DayBurnerEvidence({ ...node94D6, irms: currentOnMinInclusive }), false);
});

test('outside 09:00-18:00 Malaysia time it is not a day burner', () => {
  // 08:02 MYT -- the R17 relay-stuck-closed case, not R04.
  assert.equal(hasR04DayBurnerEvidence({ ...node94D6, source_timestamp: '2026-09-17T00:02:16.000Z' }), false);
  // 18:00 MYT exactly, the closing boundary.
  assert.equal(hasR04DayBurnerEvidence({ ...node94D6, source_timestamp: '2026-09-17T10:00:00.000Z' }), false);
  // 09:00:01 MYT, just inside the opening boundary.
  assert.equal(hasR04DayBurnerEvidence({ ...node94D6, source_timestamp: '2026-09-17T01:00:01.000Z' }), true);
});

test('a lantern that is commanded on is lit, not burning', () => {
  assert.equal(hasR04DayBurnerEvidence({ ...node94D6, effective_command: 'ON' }), false);
});

test('a row that cannot say is unknown rather than false', () => {
  // Null, not false: the caller treats "no electrical evidence at all"
  // differently from "evidence that disagrees".
  assert.equal(hasR04DayBurnerEvidence({ effective_command: 'OFF', source_timestamp: daytime }), null);
});
