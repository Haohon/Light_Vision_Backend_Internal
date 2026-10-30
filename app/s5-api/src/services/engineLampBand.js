/*
 * The rule engine's lamp band, for every caller outside the engine.
 *
 * A lamp under 15 W is dark and from 15 W it is lit, as the engine reads a
 * lamp (observedLampState); a lamp-fault recovery, and a lamp lit while told
 * OFF, need over 20 W. When the power cannot be trusted the same band in
 * current: under 0.22 A dark, over 0.25 A lit. The numbers are the engine's
 * own settings (WORKBOOK_CONFIG), read here, never copied (user, 22 Oct: "one
 * 15-20 W band for every lamp test"; 23 Oct: no copies of the rules outside
 * the engine). Until 23 Oct the overview, the night figures, the Historical
 * snapshot, the stored-state service, the live summary and two legacy
 * heartbeat paths each carried their own line -- 10 W from the retired V2
 * engine, 15 W, 30 W -- so one 13 W standby reading was lit in one place and
 * dark in the next.
 *
 * The browser mirrors the two power numbers in src/utils/engineLampBand.js;
 * test/engine-lamp-band.test.js pins them, so changing the band here fails
 * until it is changed there too.
 */
import { WORKBOOK_CONFIG } from './streetlightRuleEngineWorkbook.js';

export const LAMP_DARK_BELOW_W = WORKBOOK_CONFIG.lampDarkMaxExclusive;
export const LAMP_LIT_ABOVE_W = WORKBOOK_CONFIG.lampClearMinExclusive;
export const LAMP_DARK_BELOW_A = WORKBOOK_CONFIG.currentDarkMaxExclusive;
export const LAMP_LIT_ABOVE_A = WORKBOOK_CONFIG.currentLitMinExclusive;

const measured = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

// Lit by its power, as the engine reads a lamp: from 15 W.
export const isLitByPower = (watts) => {
  const value = measured(watts);
  return value !== null && value >= LAMP_DARK_BELOW_W;
};

// Dark by its power: under 15 W.
export const isDarkByPower = (watts) => {
  const value = measured(watts);
  return value !== null && value < LAMP_DARK_BELOW_W;
};

// Lit by its current, for a reading whose power is not trusted: over 0.25 A.
export const isLitByCurrent = (amps) => {
  const value = measured(amps);
  return value !== null && value > LAMP_LIT_ABOVE_A;
};
