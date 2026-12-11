import test, { after } from 'node:test';
import assert from 'node:assert/strict';

import sequelize from '../src/config/db.js';
import { classifyStreetlight } from '../src/services/streetlightRuleEngine.js';

after(() => sequelize.close());

/*
 * HISTORY -- replaced on 29 Oct by the device fault layers, which do not read
 * the control path (tests below). The S-Protocol, Byte 2: ON Ctrl / OFF Ctrl /
 * DIM Ctrl, 0 = Fail, 1 = OK (user, 26 Oct). 0/0/0 is the node reporting its command failed, and only
 * R17 / R18 say so. The control path is the first layer: told ON with the ON
 * bit 0 is R17 and told OFF with the OFF bit 0 is R18, whatever the lamp
 * shows (Node Fault Matrix rows 2 and 3, "don't want so many status").
 */
const at = (hm) => new Date(`2026-10-23T${hm}:00+08:00`);
const judge = (hm, command, values) =>
  classifyStreetlight(
    {
      schema_version: 'test',
      data_source: 'CANONICAL_HEARTBEAT_V1',
      node_id: 'N1',
      parse_ok: true,
      parse_errors: [],
      source_timestamp: new Date(at(hm).getTime() - 1000).toISOString(),
      vrms: 243,
      zcd: 1,
      ac_status: 1,
      vsensor: 1,
      dc_v: 4.9,
      gps_timefix: 3,
      ack_code_label: 'H1',
      on_ctrl: 0,
      dim_ctrl: 0,
      off_ctrl: 0,
      ...values,
    },
    {
      now: at(hm),
      command_result: { effective_command: command, source: 'raw_lamp_ctrl', deterministic: true },
      expected_on: command !== 'OFF',
      current_sensor: { watch_since: '2026-10-01T00:00:00Z', alive_at: '2026-10-22T12:00:00Z' },
    },
  );
const named = (decision) => decision.candidates.map((candidate) => candidate.rule_id).sort();

// Since 29 Oct (user: "don't check for control path, for device fault"): the
// bits judge nothing, and the device fault layers read the lamp's numbers.
test('7D69: told ON, 0/0/0, dark at 9 W and 0.101 A -- a lantern fault by layer 1, not R17', () => {
  assert.equal(
    judge('22:00', 'ON', { lamp_ctrl: 1, power_w: 8.7, irms: 0.101 }).primary_rule_id,
    'R08',
  );
  assert.equal(
    judge('22:00', 'ON', { lamp_ctrl: 1, power_w: 1.2, irms: 0.01 }).primary_rule_id,
    'R01',
    'no load at all: a normal OFF since 6 Nov (R17 disabled)',
  );
});

test('told OFF, 0/0/0, lit at 172 W -- no stuck-ON from the bits', () => {
  const decision = judge('21:00', 'OFF', { lamp_ctrl: 0, power_w: 172, irms: 0.75 });
  assert.ok(
    !named(decision).some((id) => ['R17', 'R18', 'R20', 'R21', 'R22'].includes(id)),
    named(decision).join(','),
  );
});

test('7D68: 0/0/0 though the lamp obeyed -- normal, no Node Degraded from the bits', () => {
  assert.equal(
    judge('19:43', 'ON', { lamp_ctrl: 1, power_w: 192.8, irms: 0.807 }).primary_rule_id,
    'R02',
  );
  assert.equal(
    judge('18:40', 'OFF', { lamp_ctrl: 0, power_w: 4.6, irms: 0.05 }).primary_rule_id,
    'R01',
  );
});

test('Node Degraded is a warning on the node, not a fault, and never a ticket rule', async () => {
  const { RULE_CATALOG } = await import('../src/services/streetlightRuleEngine.js');
  const { LANTERN_RULES } = await import('../src/services/maintenanceTicketService.js');
  for (const id of ['R21', 'R22']) {
    assert.equal(RULE_CATALOG[id].severity, 'warning');
    assert.equal(RULE_CATALOG[id].device_health, 'Node Degraded');
    assert.equal(RULE_CATALOG[id].health, 'NODE_FAULT', 'drawn as a node problem on the map');
    assert.ok(!LANTERN_RULES.includes(id), `${id} must not open a ticket`);
  }
});

test('a lantern fault seen lit clears; dark again it is back; under 2 W never a fault', async () => {
  const { reduceStreetlightLifecycle } = await import('../src/services/streetlightRuleEngine.js');
  const dark = judge('22:00', 'ON', { lamp_ctrl: 1, power_w: 8, irms: 0.06 });
  const lit = judge('23:00', 'ON', { lamp_ctrl: 1, power_w: 192.8, irms: 0.807 });
  const held = reduceStreetlightLifecycle({}, dark);
  assert.equal(held.active_rule_id, 'R08');
  const cleared = reduceStreetlightLifecycle(held, lit);
  assert.equal(cleared.active_rule_id, null, 'the lit lamp ends it');
  const heldAgain = reduceStreetlightLifecycle(
    cleared,
    judge('23:30', 'ON', { lamp_ctrl: 1, power_w: 8, irms: 0.06 }),
  );
  assert.equal(heldAgain.active_rule_id, 'R08');
  // Under 2 W (5 W until 23 Nov), with or without current: a normal OFF,
  // never R17 (6 Nov).
  for (const values of [
    { power_w: 1.2, irms: 0.01 },
    { power_w: 1.9, irms: 0.06 },
  ]) {
    const none = reduceStreetlightLifecycle({}, judge('22:00', 'ON', { lamp_ctrl: 1, ...values }));
    assert.equal(none.active_rule_id, null, JSON.stringify(values));
  }
  // 3 W is a lantern fault since 23 Nov.
  const low = reduceStreetlightLifecycle(
    {},
    judge('22:00', 'ON', { lamp_ctrl: 1, power_w: 3, irms: 0.06 }),
  );
  assert.equal(low.active_rule_id, 'R08');
});

test('a bit reading OK lets the lamp be judged: 1/1/1 lit is normal', () => {
  assert.equal(
    judge('19:43', 'ON', {
      lamp_ctrl: 1,
      on_ctrl: 1,
      dim_ctrl: 1,
      off_ctrl: 1,
      power_w: 192.8,
      irms: 0.807,
    }).primary_rule_id,
    'R02',
  );
});
