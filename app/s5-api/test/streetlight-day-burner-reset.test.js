import test from 'node:test';
import assert from 'node:assert/strict';

import { isMalaysiaOperationWindow } from '../src/services/streetlightDayBurnerResetService.js';

test('R04 reset window is the complement of strictly after 09:00 and before 18:00 MYT', () => {
  assert.equal(isMalaysiaOperationWindow('2026-08-19T01:00:00.000Z'), true);
  assert.equal(isMalaysiaOperationWindow('2026-08-19T01:00:01.000Z'), false);
  assert.equal(isMalaysiaOperationWindow('2026-08-19T09:59:59.000Z'), false);
  assert.equal(isMalaysiaOperationWindow('2026-08-19T10:00:00.000Z'), true);
});
