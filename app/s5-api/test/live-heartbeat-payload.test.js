import assert from 'node:assert/strict';
import test, { after } from 'node:test';

import sequelize from '../src/config/db.js';
import { classifyStreetlight } from '../src/services/streetlightRuleEngine.js';
import { summarizeStreetlightEvaluation } from '../src/services/streetlightLiveEvaluationService.js';
import { applyLanternStateOverlay } from '../src/services/lanternStateService.js';

after(() => sequelize.close());

/*
 * One operating state. The lantern's ON/OFF is lanternStateService's (user
 * rules: its command decides, an open fault overrides, nothing ON before its
 * switch-on), served on the overview. The live heartbeat is the evaluation
 * summary, and the client spreads it onto its lantern rows -- so the summary
 * must never carry a field the stored state owns. On 22 Oct it carried the
 * engine's own operating_state, 'ON' for a lamp flickering on at power-up, and
 * 24 Seputeh lanterns showed ON at 18:59 over a stored OFF.
 */

const myt = (hm) => new Date(`2026-10-22T${hm}+08:00`);
// 8ECA, 22 Oct 18:56:33: power-up message, 71 V, told OFF, 56 W.
const reading8ECA = {
  schema_version: 'test',
  data_source: 'CANONICAL_HEARTBEAT_V1',
  node_id: '8ECA',
  parse_ok: true,
  parse_errors: [],
  source_timestamp: myt('18:56:33').toISOString(),
  received_at: myt('18:56:38').toISOString(),
  ack_code_label: 'E1',
  vrms: 71.02,
  irms: 0.379,
  power_w: 56.4,
  zcd: 1,
  ac_status: 0,
  vsensor: 1,
  dc_v: 4.9,
  gps_timefix: 3,
  lamp_ctrl: 0,
  on_ctrl: 1,
  dim_ctrl: 1,
  off_ctrl: 0,
};

// The fields the overview's stored-state overlay puts on a point.
function storedStateFields() {
  const point = { identity_key: '8ECA' };
  const before = new Set(Object.keys(point));
  applyLanternStateOverlay(
    [point],
    new Map([
      [
        '8ECA',
        {
          identity_key: '8ECA',
          node_id: '8ECA',
          operating_state: 'OFF',
          state_source: 'TELEMETRY',
          confirmed: true,
          state_reason: 'held_until_switch_on',
          state_since: myt('18:46:46'),
          health_state: 'FAULTY',
          health_rule_id: 'R18',
          health_validated_at: myt('18:56:33'),
          fault_since: myt('07:09:09'),
          fault_checked_at: myt('18:56:33'),
        },
      ],
    ]),
    { nowMs: myt('18:58:00').getTime() },
  );
  return Object.keys(point).filter((key) => !before.has(key));
}

test('the live heartbeat carries none of the stored state, only the engine verdict', () => {
  const decision = classifyStreetlight(reading8ECA, {
    now: myt('18:56:38'),
    command_result: {
      effective_command: 'OFF',
      source: 'raw_lamp_ctrl',
      deterministic: true,
      evidence: { lamp_ctrl: 0 },
    },
    expected_on: false,
  });
  assert.equal(decision.operating_state, 'ON', 'the engine sees the lamp drawing power');
  const summary = summarizeStreetlightEvaluation({
    decision,
    canonical: reading8ECA,
    commandResult: { effective_command: 'OFF' },
  });
  const owned = storedStateFields();
  assert.ok(
    owned.includes('operating_state') && owned.includes('state_reason'),
    'the overlay fields are found',
  );
  assert.deepEqual(
    owned.filter((key) => key in summary),
    [],
    'a live message may not overwrite the stored state',
  );
  assert.equal(summary.engine_operating_state, 'ON', 'kept, renamed, for diagnosis');
});
