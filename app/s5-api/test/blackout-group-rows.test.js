import assert from 'node:assert/strict';
import test from 'node:test';
import { Op } from 'sequelize';

import { differsFrom } from '../src/services/blackoutService.js';

// evaluateGroupBlackout writes a street's blackout fields only to the rows that
// do not already hold them; differsFrom is SQL's IS DISTINCT FROM per column.
test('a value differs from any other value and from NULL', () => {
  assert.deepEqual(differsFrom('ACTIVE'), { [Op.or]: [{ [Op.ne]: 'ACTIVE' }, { [Op.is]: null }] });
});

test('NULL differs only from a value that is set', () => {
  assert.deepEqual(differsFrom(null), { [Op.ne]: null });
  assert.deepEqual(differsFrom(undefined), { [Op.ne]: null });
});
