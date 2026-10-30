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
  // The workbook engine (21 Oct) takes the command the node itself reports
  // applied, and the actuator's health from its control bits.
  lamp_ctrl: 1,
  on_ctrl: 1,
  dim_ctrl: 1,
  off_ctrl: 1,
  ...values,
});

test('night replay confirms a V2 fault, clears it, and retains the worst night outcome', () => {
  const readings = [];
  for (let index = 0; index < 3; index += 1) {
    readings.push(observation(`2026-08-13T11:0${index}:00.000Z`, { power_w: 10, irms: 0.14 }));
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

// R10 is a warning, so its night state is 'warning' -- the old 'supply_fault'
// expectations here predated that. One reading raises a fault (user, 21 Oct);
// the pending cases set readingsToRaiseAndClear to 3, which stays configurable.
const lowVoltage = (minute) => observation(`2026-08-13T11:0${minute}:00.000Z`, { vrms: 180 });
const THREE = { confirmCount: 3 };
const THREE_READINGS = { readingsToRaiseAndClear: 3 };

test('one valid fault heartbeat is promoted to a nightly fault', () => {
  const replay = replayNightlyV2Node(node('ON'), [lowVoltage(0)]);
  const record = nightlyReplayRecord(replay);
  assert.equal(record.worst_state, 'warning');
  assert.equal(record.active_rule_id, 'R10');
  assert.equal(record.candidate_rule_id, null);
  assert.equal(record.rule_counts.R10, 1);
});

test('with three readings to raise, one valid fault heartbeat is only pending confirmation', () => {
  const replay = replayNightlyV2Node(node('ON'), [lowVoltage(0)], THREE_READINGS);
  const record = nightlyReplayRecord(replay);
  assert.equal(record.worst_state, 'pending_confirmation');
  assert.equal(record.active_rule_id, null);
  assert.equal(record.candidate_rule_id, 'R10');
  assert.equal(record.rule_counts.R10, 0);
  assert.equal(record.candidate_rule_counts.R10, 1);
});

test('with three readings to raise, fault heartbeats that never reach three in a row are pending, not unclassified', () => {
  const replay = replayNightlyV2Node(
    node('ON'),
    [
      observation('2026-08-13T11:00:00.000Z', { power_w: 10, irms: 0.14 }),
      observation('2026-08-13T11:01:00.000Z', { power_w: 10, irms: 0.14 }),
      observation('2026-08-13T11:02:00.000Z'),
    ],
    THREE_READINGS,
  );
  const record = nightlyReplayRecord(replay);
  assert.equal(record.worst_state, 'pending_confirmation');
  assert.equal(record.candidate_rule_id, null, 'the normal reading ended the run');
  assert.equal(record.candidate_rule_counts.R08, 2);
  assert.equal(record.rule_counts.R08, 0);
});

// No "Unclassified Telemetry" outcome (user, 27 Oct): a reading no rule
// matches -- here a healthy lit DIM reading, which no rule names normal --
// leaves an otherwise normal night normal. The count stays in the evidence.
test('a reading no rule matched does not make the night unclassified', () => {
  const replay = replayNightlyV2Node(node('ON'), [
    observation('2026-08-13T11:00:00.000Z', { lamp_ctrl: 2, vrms: 245, irms: 0.4, power_w: 82 }),
    observation('2026-08-13T11:30:00.000Z', { vrms: 240, irms: 0.8, power_w: 180 }),
  ]);
  const record = nightlyReplayRecord(replay);
  assert.equal(
    record.classification_evidence.unclassified_count,
    1,
    'the DIM reading matched no rule',
  );
  assert.equal(record.worst_state, 'normal');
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

// An E2 that the quality gate cannot classify. Since 2026-10-02 a power-cut
// night takes three of them in a row, like every other fault.
const incompleteE2 = (minute) =>
  observation(`2026-08-13T11:0${minute}:00.000Z`, {
    ack_code_label: 'E2',
    zcd: null,
    parse_ok: false,
    parse_errors: ['missing_verified_telemetry_22'],
  });

test('three explicit E2s in a row are stored as the critical nightly outcome despite incomplete telemetry', () => {
  const replay = replayNightlyV2Node(node('ON'), [
    incompleteE2(0),
    incompleteE2(1),
    incompleteE2(2),
  ]);
  const record = nightlyReplayRecord(replay);
  assert.equal(record.classification_evidence.classifiable_count, 0);
  assert.equal(record.classification_evidence.explicit_e2_count, 3);
  assert.equal(record.classification_evidence.explicit_e2_confirmed, true);
  assert.equal(record.night_outcome_rule_id, 'R12');
  assert.equal(record.worst_state, 'critical');
  assert.equal(record.fault_code, 'POWER_LOSS');
  assert.equal(record.severity, 'critical');
});

test('a confirmed E2 run overrides an otherwise normal nightly outcome', () => {
  const replay = replayNightlyV2Node(node('ON'), [
    observation('2026-08-13T11:00:00.000Z'),
    incompleteE2(1),
    incompleteE2(2),
    incompleteE2(3),
    observation('2026-08-13T11:04:00.000Z'),
  ]);
  const record = nightlyReplayRecord(replay);
  assert.equal(record.night_outcome_rule_id, 'R12');
  assert.equal(record.worst_state, 'critical');
  assert.equal(record.classification_evidence.explicit_e2_count, 3);
});

test('one explicit E2 is a power-cut night with the default count of 1', () => {
  const record = nightlyReplayRecord(
    replayNightlyV2Node(node('ON'), [
      observation('2026-08-13T11:00:00.000Z'),
      incompleteE2(1),
      observation('2026-08-13T11:02:00.000Z'),
    ]),
  );
  assert.equal(record.night_outcome_rule_id, 'R12');
  assert.equal(record.worst_state, 'critical');
  assert.equal(record.classification_evidence.explicit_e2_confirmed, true);
});

test('with a count of 3, one or two E2s, or a broken run, are not a power-cut night', () => {
  const lone = nightlyReplayRecord(
    replayNightlyV2Node(
      node('ON'),
      [
        observation('2026-08-13T11:00:00.000Z'),
        incompleteE2(1),
        observation('2026-08-13T11:02:00.000Z'),
      ],
      THREE,
    ),
  );
  assert.notEqual(lone.night_outcome_rule_id, 'R12');
  assert.notEqual(lone.worst_state, 'critical');
  assert.equal(lone.classification_evidence.explicit_e2_confirmed, false);
  const broken = nightlyReplayRecord(
    replayNightlyV2Node(
      node('ON'),
      [incompleteE2(0), incompleteE2(1), observation('2026-08-13T11:02:00.000Z'), incompleteE2(3)],
      THREE,
    ),
  );
  assert.notEqual(broken.night_outcome_rule_id, 'R12');
  assert.equal(broken.classification_evidence.explicit_e2_count, 3);
});

test('core SELMOS normalization remains usable before historical Telemetry 22 provenance enforcement', () => {
  const normalized = normalizeSelmosObservation(
    {
      node_id: 'NODE-1',
      time_stamp: '2026-08-13 19:59:59',
      vrms: 230,
      irms: 0.2,
      pwr: 50,
      zcd: null,
      dc_status: null,
      ac_status: null,
      lamp_ctrl: 1,
    },
    {
      sourceTimezoneOffset: '+08:00',
      receivedAt: '2026-08-13T12:00:00.000Z',
    },
  );
  const replay = replayNightlyV2Node(node('ON'), [normalized]);
  const record = nightlyReplayRecord(replay);
  assert.equal(normalized.parse_ok, true);
  // Classified, but the workbook's normal rows need zero-cross 1, which this
  // SELMOS row does not report: no confirmed lamp state.
  assert.equal(record.classification_evidence.classifiable_count, 1);
  assert.notEqual(record.worst_state, 'incomplete_telemetry');
  assert.equal(record.night_outcome_rule_id, null);
  // With its zero-cross it is a normal ON night.
  const withZcd = normalizeSelmosObservation(
    {
      node_id: 'NODE-1',
      time_stamp: '2026-08-13 19:59:59',
      vrms: 230,
      irms: 0.2,
      pwr: 50,
      zcd: 1,
      lamp_ctrl: 1,
    },
    { sourceTimezoneOffset: '+08:00', receivedAt: '2026-08-13T12:00:00.000Z' },
  );
  const normal = nightlyReplayRecord(replayNightlyV2Node(node('ON'), [withZcd]));
  assert.equal(normal.worst_state, 'normal');
  assert.equal(normal.night_outcome_rule_id, 'R02');
});

test('historical replay classifies on the electrical fields it actually has, not on which SELMOS channel delivered them', () => {
  const rawPayload = {
    time_stamp: '2026-08-13 19:59:59',
    dc_status: 4.9,
    vrms: 230,
    irms: 0.2,
    pwr: 50,
    pf: 0.9,
    node_id: 'NODE-1',
    ack_code: 'H1',
    msg_id: '1',
    siv: '8',
    hdop: '1',
    gps_timefix: 1,
    ac_status: 1,
    zcd: 1,
    vsensor: 1,
    off_ctrl: 0,
    on_ctrl: 1,
    dim_ctrl: 100,
    auto_profile: 1,
    ctrl_mode: 0,
    lamp_ctrl: 1,
    queue_msg: 0,
  };
  const complete = normalizeHistoricalSelmosHeartbeat({
    node_id: 'NODE-1',
    raw_source: 'raw_status_history',
    raw_payload: rawPayload,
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
    node_id: 'NODE-1',
    raw_source: null,
    raw_payload: null,
    refresh_time: '2026-08-13T11:59:59.000Z',
    vrms: 230,
    irms: 0.2,
    pwr: 50,
  });
  assert.equal(reduced.telemetry_22_verified, false);
  assert.equal(reduced.parse_ok, true);
  // Classified, not discarded -- but with no lamp_ctrl on the row the node
  // has not said which command it applied, so the workbook confirms no lamp
  // state (Decision Flow step 00), rather than a normal ON.
  const reducedRecord = nightlyReplayRecord(replayNightlyV2Node(node('ON'), [reduced]));
  assert.notEqual(reducedRecord.worst_state, 'incomplete_telemetry');
  assert.equal(reducedRecord.classification_evidence.classifiable_count, 1);
  assert.equal(reducedRecord.night_outcome_rule_id, null);
  assert.equal(reducedRecord.classification_evidence.outcome_decision.telemetry_22_verified, false);
  assert.ok(
    reducedRecord.classification_evidence.outcome_decision.source_context.telemetry_22_missing_fields.includes(
      'zcd',
    ),
  );

  // A genuinely incomplete reading (no usable vrms/irms/power anywhere on
  // the row) must still fail to classify -- this fix only stops discarding
  // data that IS there, it doesn't relax the rule engine's own requirements.
  const genuinelyIncomplete = normalizeHistoricalSelmosHeartbeat({
    node_id: 'NODE-1',
    raw_source: null,
    raw_payload: null,
    refresh_time: '2026-08-13T11:59:59.000Z',
  });
  assert.equal(genuinelyIncomplete.parse_ok, false);
  const incompleteRecord = nightlyReplayRecord(
    replayNightlyV2Node(node('ON'), [genuinelyIncomplete]),
  );
  assert.equal(incompleteRecord.worst_state, 'incomplete_telemetry');

  const placeholder = normalizeHistoricalSelmosHeartbeat({
    node_id: 'NODE-1',
    raw_source: 'raw_status_history',
    raw_payload: { ...rawPayload, zcd: null },
    refresh_time: '2026-08-13T11:59:59.000Z',
  });
  assert.equal(placeholder.telemetry_22_verified, false);
  assert.equal(placeholder.parse_ok, true);
  assert.ok(placeholder.source_context.telemetry_22_missing_fields.includes('zcd'));
});

test('a fault confirmed by three heartbeats clears on one normal heartbeat while retaining the worst night outcome', () => {
  const replay = replayNightlyV2Node(node('ON'), [
    lowVoltage(0),
    lowVoltage(1),
    lowVoltage(2),
    observation('2026-08-13T11:03:00.000Z'),
  ]);
  const record = nightlyReplayRecord(replay);
  assert.equal(record.worst_state, 'warning');
  assert.equal(record.night_outcome_rule_id, 'R10');
  assert.equal(record.active_rule_id, null);
  assert.equal(record.candidate_rule_id, null);
});

test('low voltage stays active until the supply recovers past 211 V (V_LOW_CLEAR)', () => {
  const replay = replayNightlyV2Node(node('ON'), [
    lowVoltage(0),
    lowVoltage(1),
    lowVoltage(2),
    observation('2026-08-13T11:03:00.000Z', { vrms: 209 }),
  ]);
  const record = nightlyReplayRecord(replay);
  assert.equal(record.worst_state, 'warning');
  assert.equal(record.active_rule_id, 'R10');
  assert.equal(record.candidate_rule_id, null);
});

test('healthy ZCD=1 evidence is normal, never a node fault', () => {
  const replay = replayNightlyV2Node(node('ON'), [observation('2026-08-13T11:00:00.000Z')]);
  const record = nightlyReplayRecord(replay);
  assert.equal(record.night_outcome_rule_id, 'R02');
  assert.equal(record.worst_state, 'normal');
  assert.equal(record.rule_counts.R06, 0);
  assert.equal(record.rule_counts.R07, 0);
});
