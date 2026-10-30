import assert from 'node:assert/strict';
import test from 'node:test';

import {
  controllerOutputsAt,
  controllerOutputsSnapshot,
  resetControllerOutputsAtCache,
  restoreControllerOutputs,
} from '../src/services/lampFaultNodeOutputs.js';

/*
 * The controller-outputs cache survives an API restart (27 Oct): rebuilding
 * it cold on the hard disk stalled Kafka. Only settled moments are saved --
 * they never change -- and a restored one is used without a database probe.
 */
// Before 21 Oct: from then on the stored faults are the layers' and no outputs are read.
const NOW = Date.parse('2026-10-20T09:00:00Z');
const NIGHT = Date.parse('2026-10-19T14:00:00Z');

test('settled entries are saved and restored, and need no query after a restart', async () => {
  resetControllerOutputsAtCache();
  let queries = 0;
  const query = async (identities, ats) => {
    queries += 1;
    return identities.map((identity, index) => ({
      identity_key: identity,
      at: ats[index],
      on_ctrl: '0',
      dim_ctrl: '0',
      off_ctrl: '1',
    }));
  };
  const pairs = [
    { identity: '6A33', atMs: NIGHT },
    { identity: '7D68', atMs: NIGHT },
    { identity: 'RECENT', atMs: NOW - 60_000 },
  ];
  const before = await controllerOutputsAt(pairs, { nowMs: NOW, query });
  assert.equal(queries, 1);
  const saved = controllerOutputsSnapshot({ nowMs: NOW });
  // The moment a minute ago is not settled, so it is not kept.
  assert.deepEqual(saved.map(([key]) => key).sort(), [`6A33|${NIGHT}`, `7D68|${NIGHT}`]);

  // A restart: the cache is empty, the snapshot comes back from storage.
  resetControllerOutputsAtCache();
  assert.equal(restoreControllerOutputs(JSON.parse(JSON.stringify(saved)), { nowMs: NOW }), 2);
  const after = await controllerOutputsAt(pairs.slice(0, 2), { nowMs: NOW, query });
  assert.equal(queries, 1);
  assert.equal(after.get(`6A33|${NIGHT}`), before.get(`6A33|${NIGHT}`));
});

test('a restored snapshot never overrides what was cached since', async () => {
  resetControllerOutputsAtCache();
  const query = async (identities, ats) =>
    identities.map((identity, index) => ({
      identity_key: identity,
      at: ats[index],
      on_ctrl: '1',
      dim_ctrl: '1',
      off_ctrl: '1',
    }));
  await controllerOutputsAt([{ identity: '6A33', atMs: NIGHT }], { nowMs: NOW, query });
  restoreControllerOutputs([[`6A33|${NIGHT}`, '0/0/0'], ['bad'], null], { nowMs: NOW });
  const result = await controllerOutputsAt([{ identity: '6A33', atMs: NIGHT }], {
    nowMs: NOW,
    query: async () => assert.fail('no query expected'),
  });
  assert.notEqual(result.get(`6A33|${NIGHT}`), '0/0/0');
});
