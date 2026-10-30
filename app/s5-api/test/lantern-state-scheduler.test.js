import assert from 'node:assert/strict';
import test from 'node:test';

import { msUntilNextPass } from '../src/services/lanternStateService.js';

// The cycle pass starts one second after each minute, so the 19:00 switch-on
// is applied at 19:00:01 (user, 20 Oct: "switch on exactly at 7.00 pm").
test('the cycle pass is aimed at one second past the next minute', () => {
  const at = (iso) => Date.parse(iso);
  assert.equal(msUntilNextPass(at('2026-10-20T10:59:30.000Z')), 31_000);
  assert.equal(msUntilNextPass(at('2026-10-20T10:59:59.500Z')), 1_500);
  // Inside the first second of 19:00 it is still to come this minute.
  assert.equal(msUntilNextPass(at('2026-10-20T11:00:00.400Z')), 600);
  // Just run at 19:00:01: the next is 19:01:01.
  assert.equal(msUntilNextPass(at('2026-10-20T11:00:01.000Z')), 60_000);
});
