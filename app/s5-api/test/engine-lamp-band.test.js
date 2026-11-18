import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import sequelize from '../src/config/db.js';
import { WORKBOOK_CONFIG } from '../src/services/streetlightRuleEngineWorkbook.js';
import {
  LAMP_DARK_BELOW_W,
  LAMP_LIT_ABOVE_W,
  LANTERN_FAULT_CLEAR_W,
  isDarkByPower,
  isLitByCurrent,
  isLitByPower,
} from '../src/services/engineLampBand.js';
import { overviewStatusForFeature } from '../src/controllers/analyticsController.js';

after(() => sequelize.close());

/*
 * One lamp band, the rule engine's (user, 22 Oct: "15-20 W for every lamp
 * test"; 23 Oct: no copies of the rules outside the engine). Until 23 Oct the
 * overview, the night figures, the Historical snapshot, the stored-state
 * service, the live summary, two legacy heartbeat paths and the SELMOS feed
 * each drew their own line -- 10 W from the retired V2 engine, 15 W, 30 W --
 * and the overview re-checked the engine's day burners against a copy of the
 * R04 row. A 13 W standby reading was lit in one place and dark in the next.
 */

test("the band is the engine's own setting, and the browser mirrors it", () => {
  assert.equal(LAMP_DARK_BELOW_W, WORKBOOK_CONFIG.lampDarkMaxExclusive);
  assert.equal(LAMP_LIT_ABOVE_W, WORKBOOK_CONFIG.lampClearMinExclusive);
  // The browser keeps these two numbers in src/utils/engineLampBand.js (its
  // test pins them too). Change the band and both tests fail until both
  // places say the same.
  assert.deepEqual(
    [LAMP_DARK_BELOW_W, LAMP_LIT_ABOVE_W],
    [21, 21],
    "the engine band changed: update the browser's src/utils/engineLampBand.js and its test to match",
  );  // A lantern fault clears only from 50 W (user, 18 Nov 2026); the browser
  // mirrors it as LANTERN_FAULT_CLEAR_W for the Monitoring tag.
  assert.equal(LANTERN_FAULT_CLEAR_W, WORKBOOK_CONFIG.lanternFaultClearPowerMin);
  assert.equal(LANTERN_FAULT_CLEAR_W, 50);
});

test('lit and dark as the engine reads a lamp (observedLampState)', () => {
  assert.equal(isLitByPower(13), false, '6AA9 all night: a powered driver, lamp dark');
  assert.equal(isDarkByPower(13), true);
  // Lit from 21 W since 11 Nov (20 W from 6 Nov, 15 W before): D14A's
  // 16.9 W told ON is dark, and so is 20 W now.
  assert.equal(isLitByPower(15), false);
  assert.equal(isLitByPower(16.9), false);
  assert.equal(isLitByPower(20), false);
  assert.equal(isLitByPower(20.9), false);
  assert.equal(isLitByPower(21), true);
  assert.equal(isLitByPower(171), true);
  assert.equal(isLitByPower(null), false);
  assert.equal(isDarkByPower(null), false, 'no reading is neither');
  assert.equal(isLitByCurrent(0.14), false, "a dark lamp's driver draws up to 0.22 A");
  assert.equal(isLitByCurrent(0.74), true);
});

test('the overview shows a day burner only where the engine has one', () => {
  const base = {
    classification_authority: 'streetlight_rule_engine_v2',
    pwr: 171.9,
    vrms: 244,
    irms: 0.726,
    effective_command: 'OFF',
    source_timestamp: '2026-09-17T02:13:11.000Z',
  };
  assert.equal(
    overviewStatusForFeature({ ...base, lifecycle_status: 'ACTIVE', active_rule_id: 'R04' }),
    'day_burning',
  );
  // The engine's R04 stands as it has it, whatever a copy of the row thinks
  // of the newest reading.
  assert.equal(
    overviewStatusForFeature({
      ...base,
      pwr: 12,
      lifecycle_status: 'ACTIVE',
      active_rule_id: 'R04',
    }),
    'day_burning',
  );
  // A reading the engine judged normal is not made a day burner here.
  assert.notEqual(
    overviewStatusForFeature({ ...base, lifecycle_status: 'NORMAL', rule_id: 'R01' }),
    'day_burning',
  );
  // A NORMAL row's newest reading: lit by the band.
  assert.equal(
    overviewStatusForFeature({
      ...base,
      effective_command: 'ON',
      expected_on: true,
      pwr: 13,
      lifecycle_status: 'NORMAL',
      rule_id: 'R02',
    }),
    'off',
  );
  assert.equal(
    overviewStatusForFeature({
      ...base,
      effective_command: 'ON',
      expected_on: true,
      pwr: 21,
      lifecycle_status: 'NORMAL',
      rule_id: 'R02',
    }),
    'on',
  );
});

// Code outside the engine may not draw a lamp line of its own.
const ENGINE_FILES = new Set([
  'services/streetlightRuleEngineWorkbook.js',
  'services/streetlightRuleEngineV2.js',
  'services/streetlightRuleEngine.js',
  'services/engineLampBand.js',
]);
const LAMP_LINE =
  /\b(pwr|power|power_w|active_power|powerW|watts|actualPower|directPower|activePower)\b[\w.)\]?]{0,4}\s*(<=|>=|<|>)\s*[1-9]\d*(\.\d+)?\b/;
const NAMED_LINE =
  /\b[A-Z_]*(POWER_ON_WATTS|LAMP_ON_POWER|LIT_MIN_POWER|LANTERN_ON_WATTS|LAMP_ON_CURRENT|FAULT_MAX_POWER)[A-Z_]*\b/;

function sources(dir, base = dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path, base);
    return path.endsWith('.js') ? [path.slice(base.length + 1)] : [];
  });
}

test('no code outside the engine draws a lit / dark line of its own', () => {
  const root = new URL('../src', import.meta.url).pathname;
  const found = [];
  for (const file of sources(root)) {
    if (ENGINE_FILES.has(file)) continue;
    readFileSync(join(root, file), 'utf8')
      .split('\n')
      .forEach((line, index) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        if (LAMP_LINE.test(line) || NAMED_LINE.test(line))
          found.push(`${file}:${index + 1}: ${line.trim().slice(0, 100)}`);
      });
  }
  assert.deepEqual(found, [], "use services/engineLampBand.js (the engine's band) instead");
});
