import assert from 'node:assert/strict';
import test from 'node:test';

import Group from '../src/models/Group.js';
import { getGroupEui64s } from '../src/controllers/groupLanternController.js';

/*
 * A failed lookup is answered with a 500. Until 30 Oct the error log named a
 * variable scoped to the try block, so the catch itself threw and the request
 * was never answered.
 */
test('a failed group lookup is answered with a 500, not left hanging', async () => {
  const originalFindOne = Group.findOne;
  const originalConsoleError = console.error;
  Group.findOne = async () => {
    throw new Error('database unavailable');
  };
  console.error = () => {};
  const sent = {};
  const res = {
    status(code) {
      sent.status = code;
      return this;
    },
    json(body) {
      sent.body = body;
      return this;
    },
  };
  try {
    await getGroupEui64s({ params: { groupId: 'S_JKL' } }, res);
  } finally {
    Group.findOne = originalFindOne;
    console.error = originalConsoleError;
  }
  assert.equal(sent.status, 500);
  assert.deepEqual(sent.body, { message: 'Server error' });
});
