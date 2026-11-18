import test from 'node:test';
import assert from 'node:assert/strict';
import { cycleWindow, latePowerOnVerdictsFor } from '../src/services/latePowerOnService.js';

const verdicts = new Map([['77C1', { status: 'late', delayMinutes: 24 }]]);

test('a finished evening already kept is read back, never judged again (11 Nov: Go to hung)', async () => {
  let judged = 0;
  const result = await latePowerOnVerdictsFor('2026-10-01', {
    nowMs: cycleWindow('2026-10-01').to + 1,
    readStored: async () => verdicts,
    detect: async () => {
      judged += 1;
      return new Map();
    },
    store: async () => {},
  });
  assert.equal(judged, 0);
  assert.equal(result.get('77C1').delayMinutes, 24);
});

test('a finished evening not kept yet is judged once and kept', async () => {
  const kept = [];
  const result = await latePowerOnVerdictsFor('2026-10-02', {
    nowMs: cycleWindow('2026-10-02').to + 1,
    readStored: async () => null,
    detect: async () => verdicts,
    store: async (evening, value) => kept.push([evening, value.size]),
  });
  assert.equal(result.size, 1);
  assert.deepEqual(kept, [['2026-10-02', 1]]);
});

test('an evening still running is judged live and not kept', async () => {
  let readsStore = 0;
  const kept = [];
  await latePowerOnVerdictsFor('2026-10-03', {
    nowMs: cycleWindow('2026-10-03').to - 60_000,
    readStored: async () => {
      readsStore += 1;
      return verdicts;
    },
    detect: async () => verdicts,
    store: async (evening) => kept.push(evening),
  });
  assert.equal(readsStore, 0);
  assert.deepEqual(kept, []);
});
