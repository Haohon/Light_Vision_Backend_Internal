import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyLampFaultNodeOutputs,
  controllerOutputsAt,
  controllerOutputsKey,
  formatNodeOutputs,
  isControllerHoldingLampOff,
  resetControllerOutputsAtCache,
  resetLampFaultNodeOutputsCache,
} from '../src/services/lampFaultNodeOutputs.js';

/*
| Lantern fault vs Node fault (2026-10-13): a lamp-not-lighting fault (R08)
| carries the controller outputs of the lantern's latest reading told ON, so
| the map can tell a dead lamp from a controller holding a good one off.
*/

const r08 = (id) => ({
  identity_key: id,
  node_id: id,
  active_rule_id: 'R08',
  lifecycle_status: 'ACTIVE',
});

test('only active lamp-not-lighting rows are looked up, and they get on/dim/off', async () => {
  resetLampFaultNodeOutputsCache();
  const asked = [];
  const rows = [
    r08('ADAB'),
    r08('7C6B'),
    { identity_key: 'B5ED', active_rule_id: 'R12', lifecycle_status: 'ACTIVE' },
    { identity_key: 'F606', active_rule_id: null, lifecycle_status: 'NORMAL' },
    { ...r08('SELM1'), node_class: 'selmos' },
  ];
  const applied = await applyLampFaultNodeOutputs(rows, {
    nowMs: Date.parse('2026-10-13T03:00:00Z'),
    query: async (keys, since) => {
      asked.push(...keys);
      assert.equal(since, '2026-10-11T03:00:00.000Z', 'within the 48 h retention');
      return [
        { identity_key: 'ADAB', on_ctrl: '0', dim_ctrl: '1', off_ctrl: '1' },
        { identity_key: '7C6B', on_ctrl: '1', dim_ctrl: '1', off_ctrl: '1' },
      ];
    },
  });
  assert.equal(applied, 2);
  assert.deepEqual([...new Set(asked)].sort(), ['7C6B', 'ADAB', 'SELM1']);
  assert.equal(rows[0].node_outputs, '0/1/1');
  assert.equal(rows[1].node_outputs, '1/1/1');
  assert.equal(rows[2].node_outputs, undefined, 'not an R08 row');
  assert.equal(rows[4].node_outputs, null, 'no status byte: unknown, not guessed');
});

test('answers are cached for a minute', async () => {
  resetLampFaultNodeOutputsCache();
  let calls = 0;
  const query = async () => {
    calls += 1;
    return [{ identity_key: 'ADAB', on_ctrl: 0, dim_ctrl: 1, off_ctrl: 1 }];
  };
  const t0 = Date.parse('2026-10-13T03:00:00Z');
  await applyLampFaultNodeOutputs([r08('ADAB')], { nowMs: t0, query });
  await applyLampFaultNodeOutputs([r08('ADAB')], { nowMs: t0 + 30_000, query });
  assert.equal(calls, 1);
  await applyLampFaultNodeOutputs([r08('ADAB')], { nowMs: t0 + 61_000, query });
  assert.equal(calls, 2);
});

test('a reading missing any of the three outputs is unknown', () => {
  assert.equal(formatNodeOutputs({ on_ctrl: 0, dim_ctrl: null, off_ctrl: 1 }), null);
  assert.equal(formatNodeOutputs({ on_ctrl: '0', dim_ctrl: '0', off_ctrl: '0' }), '0/0/0');
});

test('warnings are counted only on lanterns with a current reading', async () => {
  const { countOverviewWarnings } = await import('../src/controllers/analyticsController.js');
  const counts = countOverviewWarnings([
    { status: 'on', warning_rule_id: 'R10' },
    { status: 'off', warning_rule_id: 'R10' },
    { status: 'offline', warning_rule_id: 'R10' },
    { status: 'on', warning_rule_id: null },
  ]);
  assert.deepEqual(counts, { under_voltage: 2, all_warnings: 2 });
});

test('history: each moment is judged by the latest reading told ON before it, and a settled moment is read once', async () => {
  // 7CCD on 12-13 Oct: told ON all night, outputs 0/1/1. 7C6B: lamp switched on (1/1/1).
  resetControllerOutputsAtCache();
  const nowMs = Date.parse('2026-10-13T08:00:00Z');
  const at2200 = Date.parse('2026-10-12T14:59:59Z');
  const at1100 = Date.parse('2026-10-13T03:59:59Z');
  let calls = 0;
  const query = async (identities, ats) => {
    calls += 1;
    return identities
      .map((identity, index) =>
        identity === '7C6B'
          ? { identity_key: identity, at: ats[index], on_ctrl: '1', dim_ctrl: '1', off_ctrl: '1' }
          : identity === '7CCD'
            ? { identity_key: identity, at: ats[index], on_ctrl: '0', dim_ctrl: '1', off_ctrl: '1' }
            : null,
      )
      .filter(Boolean);
  };
  const pairs = [
    { identity: '7ccd', atMs: at2200 },
    { identity: '7CCD', atMs: at1100 },
    { identity: '7C6B', atMs: at2200 },
    { identity: 'SELM', atMs: at2200 },
  ];
  const found = await controllerOutputsAt(pairs, { nowMs, query });
  assert.equal(found.get(controllerOutputsKey('7CCD', at2200)), '0/1/1');
  assert.equal(
    found.get(controllerOutputsKey('7CCD', at1100)),
    '0/1/1',
    'a daytime hour reads the night before',
  );
  assert.equal(found.get(controllerOutputsKey('7C6B', at2200)), '1/1/1');
  assert.equal(
    found.get(controllerOutputsKey('SELM', at2200)),
    null,
    'no reading told ON: cannot say',
  );
  assert.equal(isControllerHoldingLampOff(found.get(controllerOutputsKey('7CCD', at2200))), true);
  await controllerOutputsAt(pairs, { nowMs: nowMs + 3_600_000, query });
  assert.equal(calls, 1, 'past moments are not read again');
});
