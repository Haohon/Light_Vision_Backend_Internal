import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import sequelize from '../src/config/db.js';
import {
  nightlyReplayRecord,
  normalizeHistoricalSelmosHeartbeat,
  replayNightlyV2Node,
} from '../src/services/nightOperationV2ReplayService.js';
import { normalizeSelmosObservation } from '../src/services/streetlightRuleEngineV2.js';

after(async () => {
  await sequelize.close();
});

const node = (expected = 'ON') => ({
  identity_key: 'NODE-1',
  node_id: 'NODE-1',
  group_id: 'GROUP-1',
  expected_state_snapshot: expected,
  expected_pwm_snapshot: expected === 'ON' ? 100 : 0,
});

const observation = (timestamp, values = {}) => ({
  schema_version: 'TEST_CANONICAL_V2',
  data_source: 'TEST',
  source_timestamp: timestamp,
  received_at: timestamp,
  parse_ok: true,
  parse_errors: [],
  node_id: 'NODE-1',
  vrms: 230,
  irms: 0.2,
  power_w: 50,
  zcd: 1,
  ...values,
});

test('night replay confirms a V2 fault, clears it, and retains the worst night outcome', () => {
  const readings = [];
  for (let index = 0; index < 3; index += 1) {
    readings.push(observation(`2026-08-13T11:0${index}:00.000Z`, { power_w: 5, irms: 0.01 }));
  }
  for (let index = 3; index < 8; index += 1) {
    readings.push(observation(`2026-08-13T11:0${index}:00.000Z`));
  }
  const replay = replayNightlyV2Node(node('ON'), readings);
  const record = nightlyReplayRecord(replay);
  assert.equal(record.night_outcome_rule_id, 'R08');
  assert.equal(record.worst_state, 'lantern_fault');
  assert.equal(record.active_rule_id, null);
  assert.equal(record.lifecycle_status, 'NORMAL');
  assert.equal(record.classification_authority, 'streetlight_rule_engine_v2');
  assert.ok(record.rule_counts.R08 >= 1);
});

test('one valid V2 fault heartbeat is promoted to a nightly fault', () => {
  const replay = replayNightlyV2Node(node('ON'), [
    observation('2026-08-13T11:00:00.000Z', { vrms: 180 }),
  ]);
  const record = nightlyReplayRecord(replay);
  assert.equal(record.worst_state, 'supply_fault');
  assert.equal(record.active_rule_id, 'R10');
  assert.equal(record.candidate_rule_id, null);
  assert.equal(record.rule_counts.R10, 1);
});

test('heartbeat-present invalid telemetry is not reported as no data', () => {
  const replay = replayNightlyV2Node(node('ON'), [
    observation('2026-08-13T11:00:00.000Z', { zcd: null, parse_ok: false }),
  ]);
  const record = nightlyReplayRecord(replay);
  assert.equal(record.worst_state, 'incomplete_telemetry');
  assert.equal(record.fault_code, 'INCOMPLETE_TELEMETRY');
  assert.equal(record.classification_evidence.observation_count, 1);
  assert.equal(record.classification_evidence.classifiable_count, 0);
});

test('explicit E2 is always stored as the critical nightly outcome despite incomplete telemetry', () => {
  const replay = replayNightlyV2Node(node('ON'), [
    observation('2026-08-13T11:00:00.000Z', {
      ack_code_label: 'E2',
      zcd: null,
      parse_ok: false,
      parse_errors: ['missing_verified_telemetry_22'],
    }),
  ]);
  const record = nightlyReplayRecord(replay);
  assert.equal(record.classification_evidence.classifiable_count, 0);
  assert.equal(record.classification_evidence.explicit_e2_count, 1);
  assert.equal(record.night_outcome_rule_id, 'R12');
  assert.equal(record.worst_state, 'critical');
  assert.equal(record.fault_code, 'POWER_LOSS');
  assert.equal(record.severity, 'critical');
});

test('explicit E2 overrides an otherwise normal nightly outcome only', () => {
  const replay = replayNightlyV2Node(node('ON'), [
    observation('2026-08-13T11:00:00.000Z'),
    observation('2026-08-13T11:01:00.000Z', {
      ack_code_label: 'E2',
      parse_ok: false,
      parse_errors: ['missing_verified_telemetry_22'],
    }),
    observation('2026-08-13T11:02:00.000Z'),
  ]);
  const record = nightlyReplayRecord(replay);
  assert.equal(record.night_outcome_rule_id, 'R12');
  assert.equal(record.worst_state, 'critical');
  assert.equal(record.classification_evidence.explicit_e2_count, 1);
});

test('core SELMOS normalization remains usable before historical Telemetry 22 provenance enforcement', () => {
  const normalized = normalizeSelmosObservation({
    node_id: 'NODE-1',
    time_stamp: '2026-08-13 19:59:59',
    vrms: 230,
    irms: 0.2,
    pwr: 50,
    zcd: null,
    dc_status: null,
    ac_status: null,
  }, {
    sourceTimezoneOffset: '+08:00',
    receivedAt: '2026-08-13T12:00:00.000Z',
  });
  const replay = replayNightlyV2Node(node('ON'), [normalized]);
  const record = nightlyReplayRecord(replay);
  assert.equal(normalized.parse_ok, true);
  assert.equal(record.worst_state, 'normal');
  assert.equal(record.night_outcome_rule_id, 'R02');
  assert.equal(record.classification_evidence.classifiable_count, 1);
});

test('historical replay classifies on the electrical fields it actually has, not on which SELMOS channel delivered them', () => {
  const rawPayload = {
    time_stamp: '2026-08-13 19:59:59', dc_status: 4.9, vrms: 230, irms: 0.2,
    pwr: 50, pf: 0.9, node_id: 'NODE-1', ack_code: 'H1', msg_id: '1', siv: '8',
    hdop: '1', gps_timefix: 1, ac_status: 1, zcd: 1, vsensor: 1, off_ctrl: 0,
    on_ctrl: 1, dim_ctrl: 100, auto_profile: 1, ctrl_mode: 0, lamp_ctrl: 1,
    queue_msg: 0,
  };
  const complete = normalizeHistoricalSelmosHeartbeat({
    node_id: 'NODE-1', raw_source: 'raw_status_history', raw_payload: rawPayload,
    refresh_time: '2026-08-13T11:59:59.000Z',
  });
  assert.equal(complete.telemetry_22_verified, true);
  assert.equal(complete.parse_ok, true);

  // The routine "reduced bulk status" sync (~97.6% of real heartbeats on a
  // given night) reports vrms/irms/pwr as columns on the row instead of a
  // bundled raw_payload. It is not missing data -- production nights showed
  // lanterns with 30+ healthy heartbeats each getting discarded as
  // 'incomplete_telemetry' solely because of which channel delivered them.
  // telemetry_22_verified still correctly reports false (diagnostic only,
  // e.g. surfaced in classification_evidence for troubleshooting), but it
  // must no longer force parse_ok=false when the columns the rule engine
  // actually needs (vrms/irms/power_w) are present and valid.
  const reduced = normalizeHistoricalSelmosHeartbeat({
    node_id: 'NODE-1', raw_source: null, raw_payload: null,
    refresh_time: '2026-08-13T11:59:59.000Z', vrms: 230, irms: 0.2, pwr: 50,
  });
  assert.equal(reduced.telemetry_22_verified, false);
  assert.equal(reduced.parse_ok, true);
  const reducedRecord = nightlyReplayRecord(replayNightlyV2Node(node('ON'), [reduced]));
  assert.equal(reducedRecord.worst_state, 'normal');
  assert.equal(reducedRecord.night_outcome_rule_id, 'R02');
  assert.equal(reducedRecord.classification_evidence.outcome_decision.telemetry_22_verified, false);
  assert.ok(reducedRecord.classification_evidence.outcome_decision.source_context.telemetry_22_missing_fields.includes('zcd'));

  // A genuinely incomplete reading (no usable vrms/irms/power anywhere on
  // the row) must still fail to classify -- this fix only stops discarding
  // data that IS there, it doesn't relax the rule engine's own requirements.
  const genuinelyIncomplete = normalizeHistoricalSelmosHeartbeat({
    node_id: 'NODE-1', raw_source: null, raw_payload: null,
    refresh_time: '2026-08-13T11:59:59.000Z',
  });
  assert.equal(genuinelyIncomplete.parse_ok, false);
  const incompleteRecord = nightlyReplayRecord(replayNightlyV2Node(node('ON'), [genuinelyIncomplete]));
  assert.equal(incompleteRecord.worst_state, 'incomplete_telemetry');

  const placeholder = normalizeHistoricalSelmosHeartbeat({
    node_id: 'NODE-1', raw_source: 'raw_status_history',
    raw_payload: { ...rawPayload, zcd: null },
    refresh_time: '2026-08-13T11:59:59.000Z',
  });
  assert.equal(placeholder.telemetry_22_verified, false);
  assert.equal(placeholder.parse_ok, true);
  assert.ok(placeholder.source_context.telemetry_22_missing_fields.includes('zcd'));
});

test('a fault activated by one heartbeat clears on one normal heartbeat while retaining the worst night outcome', () => {
  const replay = replayNightlyV2Node(node('ON'), [
    observation('2026-08-13T11:00:00.000Z', { vrms: 180 }),
    observation('2026-08-13T11:01:00.000Z'),
  ]);
  const record = nightlyReplayRecord(replay);
  assert.equal(record.worst_state, 'supply_fault');
  assert.equal(record.night_outcome_rule_id, 'R10');
  assert.equal(record.active_rule_id, null);
  assert.equal(record.candidate_rule_id, null);
});

test('a fault retains active status while recovery accumulates when multi-heartbeat clearCount is configured', () => {
  const replay = replayNightlyV2Node(node('ON'), [
    observation('2026-08-13T11:00:00.000Z', { vrms: 180 }),
    observation('2026-08-13T11:01:00.000Z'),
  ], { clearCount: 5 });
  const record = nightlyReplayRecord(replay);
  assert.equal(record.worst_state, 'supply_fault');
  assert.equal(record.active_rule_id, 'R10');
  assert.equal(record.candidate_rule_id, null);
});

test('healthy ZCD=1 evidence is normal, never a node fault', () => {
  const replay = replayNightlyV2Node(node('ON'), [
    observation('2026-08-13T11:00:00.000Z'),
  ]);
  const record = nightlyReplayRecord(replay);
  assert.equal(record.night_outcome_rule_id, 'R02');
  assert.equal(record.worst_state, 'normal');
  assert.equal(record.rule_counts.R06, 0);
  assert.equal(record.rule_counts.R07, 0);
});
