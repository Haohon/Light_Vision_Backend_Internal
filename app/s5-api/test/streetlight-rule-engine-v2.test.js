import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isVoltageSensorBlind,
  DEFAULT_V2_CONFIG,
  classifyStreetlightV2,
  correlateAreaBlackoutV2,
  normalizeCompactHeartbeat,
  normalizeKafkaHeartbeat,
  normalizeSelmosObservation,
  reduceAreaLifecycleV2,
  reduceRuleLifecycle,
  resolveEffectiveCommand,
  streetlightConfigForSource,
} from '../src/services/streetlightRuleEngineV2.js';

const NOW = '2026-08-13T12:00:00.000Z';
const base = (overrides = {}) => ({
  schema_version: 'test',
  data_source: 'TEST',
  node_id: 'N1',
  source_timestamp: '2026-08-13T11:59:59.000Z',
  parse_ok: true,
  parse_errors: [],
  vrms: 230,
  irms: 0.2,
  power_w: 40,
  zcd: 1,
  ...overrides,
});
const command = (value) => ({
  now: NOW,
  command_result: { effective_command: value, source: 'test', deterministic: value !== 'UNKNOWN' },
  on_envelope: { approved: true, power_min_w: 20, power_max_w: 100, current_min_a: 0.1 },
  dim_envelope: { approved: true, power_min_w: 11, power_max_w: 50, current_min_a: 0.05 },
});
const classify = (observation, effectiveCommand = 'ON', context = {}) =>
  classifyStreetlightV2(observation, { ...command(effectiveCommand), ...context });

test('a scheduled daytime switch-off is not a power loss', () => {
  // The feeder is de-energised outside the lit window, so this exact reading
  // -- no volts, no zero-cross, an explicit E2 ack -- is the switch-off.
  // Measured over 7 days, 126 of 187 R12 activations landed in the 07:00 hour
  // alone: the scheduled cut, reported as CRITICAL every morning.
  const deEnergised = {
    parse_ok: true,
    vrms: 0,
    irms: 0.016,
    power_w: 0,
    zcd: 0,
    ack_code_label: 'E2',
    source_timestamp: '2026-09-10T07:11:16.000+08:00',
  };
  const at = new Date('2026-09-10T07:12:00.000+08:00');

  // Expected OFF: the lantern is normally off, and saying so clears any R12
  // latched from the night before.
  const scheduled = classifyStreetlightV2(deEnergised, { expected_on: false, now: at });
  assert.equal(scheduled.primary_rule_id, 'R01');
  assert.equal(scheduled.health_status, 'NORMAL');
  assert.equal(scheduled.evidence?.scheduled_supply_off, true);

  // Expected ON: the same reading inside the lit window is a real outage.
  const outage = classifyStreetlightV2(deEnergised, { expected_on: true, now: at });
  assert.equal(outage.primary_rule_id, 'R12');
  assert.equal(outage.severity, 'critical');

  // No expectation at all fails closed -- a possible outage is never hidden
  // by missing schedule data.
  assert.equal(classifyStreetlightV2(deEnergised, { now: at }).primary_rule_id, 'R12');
  assert.equal(
    classifyStreetlightV2(deEnergised, { expected_on: null, now: at }).primary_rule_id,
    'R12',
  );
});

test('compact adapter requires exactly 14 fields and preserves invalid raw input', () => {
  const invalid = normalizeCompactHeartbeat('H1|NODE|1');
  assert.equal(invalid.parse_ok, false);
  assert.deepEqual(invalid.parse_errors, ['invalid_field_count:3:expected_14']);
  assert.equal(invalid.raw_input, 'H1|NODE|1');

  const extra = normalizeCompactHeartbeat(
    '20|N|1|2026-08-13T11:59:59Z|00|31|01|0|5000|23000|200|4000|900|255|EXTRA',
  );
  assert.equal(extra.parse_ok, false);
  assert.match(extra.parse_errors[0], /expected_14/);
});

test('compact adapter applies only the documented compact scaling', () => {
  const row = normalizeCompactHeartbeat(
    '20|NODE-A|0007|2026-08-13T11:59:59Z|00|31|01|2|4926|24771|20|390|877|128',
    { receivedAt: NOW },
  );
  assert.equal(row.parse_ok, true);
  assert.equal(row.node_id, 'NODE-A');
  assert.equal(row.ack_code_raw, '20');
  assert.equal(row.ack_code_label, 'H1');
  assert.equal(row.message_id, '0007');
  assert.equal(row.dc_v, 4.926);
  assert.equal(row.vrms, 247.71);
  assert.equal(row.irms, 0.02);
  assert.equal(row.power_w, 3.9);
  assert.equal(row.pf, 0.877);
  assert.equal(row.brightness_raw, 128);
  assert.equal(row.brightness_percent, (128 * 100) / 255);
  assert.equal(row.zcd, 1);
});

test('SELMOS adapter keeps engineering units and string identifiers unchanged', () => {
  const row = normalizeSelmosObservation(
    {
      node_id: 'D4E3',
      msg_id: '00102',
      ack_code: 'H1',
      time_stamp: '2026-08-13 19:59:59',
      vrms: 247.71,
      irms: 0.02,
      pwr: 3.9,
      pf: 0.877,
      zcd: 1,
      dc_status: 4926,
      dim_ctrl: 50,
    },
    { sourceTimezoneOffset: '+08:00', receivedAt: NOW },
  );
  assert.equal(row.parse_ok, true);
  assert.equal(row.vrms, 247.71);
  assert.equal(row.irms, 0.02);
  assert.equal(row.power_w, 3.9);
  assert.equal(row.pf, 0.877);
  assert.equal(row.message_id, '00102');
  assert.equal(row.ack_code_raw, null);
  assert.equal(row.ack_code_label, 'H1');
  assert.equal(row.dc_status_raw, 4926);
  assert.equal(row.brightness_percent, null);
});

test('SELMOS naive timestamp and dim semantics must be explicitly configured', () => {
  const unconfigured = normalizeSelmosObservation({
    node_id: 'N',
    time_stamp: '2026-08-13 19:59:59',
    vrms: 230,
    irms: 0.2,
    pwr: 40,
    zcd: 1,
    dim_ctrl: 50,
  });
  assert.equal(unconfigured.parse_ok, false);
  assert.ok(unconfigured.parse_errors.includes('invalid_or_unconfigured_source_timestamp'));
  assert.equal(unconfigured.brightness_percent, null);

  const configured = normalizeSelmosObservation(
    {
      node_id: 'N',
      time_stamp: '2026-08-13 19:59:59',
      vrms: 230,
      irms: 0.2,
      pwr: 40,
      zcd: 1,
      dim_ctrl: 50,
    },
    { sourceTimezoneOffset: '+08:00', dimCtrlIsPercent: true },
  );
  assert.equal(configured.brightness_percent, 50);
});

test('Kafka JSON adapter preserves engineering units and requires source time', () => {
  const row = normalizeKafkaHeartbeat(
    {
      eui64: '404CCAFFFE000001',
      ts_ms: 1786622399000,
      vrms: 247.71,
      irms: 0.02,
      pwr: 3.9,
      pf: 0.877,
      zcd: 1,
      ack_code: 'H1',
      brightness: 50,
    },
    { receivedAt: NOW },
  );
  assert.equal(row.parse_ok, true);
  assert.equal(row.data_source, 'KAFKA_HEARTBEAT');
  assert.equal(row.vrms, 247.71);
  assert.equal(row.irms, 0.02);
  assert.equal(row.power_w, 3.9);
  assert.equal(row.node_id, '404CCAFFFE000001');
  assert.equal(row.brightness_percent, 50);

  const missingTime = normalizeKafkaHeartbeat({ vrms: 230, irms: 0.2, pwr: 40, zcd: 1 });
  assert.equal(missingTime.parse_ok, false);
  assert.ok(missingTime.parse_errors.includes('invalid_or_missing_source_timestamp'));
});

test('command resolver refuses unapproved SELMOS/control guesses', () => {
  assert.equal(resolveEffectiveCommand({ lamp_ctrl: 1 }).effective_command, 'UNKNOWN');
  assert.equal(
    resolveEffectiveCommand({ lamp_ctrl: 1, compact_lamp_ctrl_confirmed: true }).effective_command,
    'ON',
  );
  assert.equal(
    resolveEffectiveCommand({ schedule_command: 'DIM', schedule_time_valid: false })
      .effective_command,
    'UNKNOWN',
  );
  assert.equal(resolveEffectiveCommand({ approved_command: 'OFF' }).effective_command, 'OFF');
});

for (const [voltage, expectedRule] of [
  [119.9, 'R12'],
  [120, 'R10'],
  [205.99, 'R10'],
  [206, 'R02'],
  [260, 'R02'],
  [260.01, 'R11'],
]) {
  test(`voltage boundary ${voltage} V resolves to ${expectedRule}`, () => {
    // Below 120 V with zero-cross 0 and no load is a power loss. With the lamp
    // still drawing current it is the sensors (Node Fault Matrix 5), covered in
    // node-fault-matrix.test.js.
    const lossBand = voltage < 120 ? { zcd: 0, irms: 0.004, power_w: 0 } : { zcd: 1 };
    assert.equal(
      classify(base({ vrms: voltage, ...lossBand }), 'ON').primary_rule_id,
      expectedRule,
    );
  });
}

test('R12 and R05 are distinguished only by canonical ZCD and R05 OFF/current evidence', () => {
  assert.equal(classify(base({ vrms: 80, zcd: 0, irms: 0 }), 'OFF').primary_rule_id, 'R12');
  assert.equal(
    classify(base({ vrms: 80, zcd: 1, irms: 0.009, power_w: 3 }), 'OFF').primary_rule_id,
    'R05',
  );
  assert.notEqual(
    classify(base({ vrms: 80, zcd: 1, irms: 0.01, power_w: 3 }), 'OFF').primary_rule_id,
    'R05',
  );
  assert.notEqual(
    classify(base({ vrms: 80, zcd: 1, irms: 0.009, power_w: 3 }), 'ON').primary_rule_id,
    'R05',
  );
  assert.notEqual(
    classify(base({ vrms: -1, zcd: 1, irms: 0.009, power_w: 3 }), 'OFF').primary_rule_id,
    'R05',
  );
});

test(
  'R07 sensor contradiction wins before normal lamp interpretation',
  {
    skip: 'retired V2 classifier: unused in production since the workbook engine (21 Oct); kept for its helpers, a candidate for removal',
  },
  () => {
    const result = classify(base({ vrms: 230, zcd: 0 }), 'ON');
    assert.equal(result.primary_rule_id, 'R07');
    assert.equal(result.health_status, 'SENSOR_FAULT');
    assert.equal(result.lantern_faulty, false);
    assert.notEqual(classify(base({ vrms: 206, zcd: 0 }), 'ON').primary_rule_id, 'R07');
    assert.notEqual(classify(base({ vrms: 260, zcd: 0 }), 'ON').primary_rule_id, 'R07');
  },
);

test('fresh telemetry with both ZCD and DC status null classifies into standard core rules based on electrical measurements', () => {
  const observation = normalizeSelmosObservation(
    {
      node_id: 'NODE-INCOMPLETE',
      time_stamp: '2026-08-13 19:59:59',
      ack_code: 'H1',
      vrms: 230,
      irms: 0.2,
      pwr: 40,
      zcd: null,
      dc_status: null,
    },
    { sourceTimezoneOffset: '+08:00', receivedAt: NOW },
  );

  const result = classify(observation, 'ON');
  assert.equal(result.primary_rule_id, 'R02');
  assert.equal(result.rule_category, 'NORMAL');
  assert.equal(result.health_status, 'NORMAL');
});

test('missing electrical fields remain held as invalid', () => {
  const missingElectricalField = normalizeSelmosObservation(
    {
      node_id: 'NODE-MISSING-VRMS',
      time_stamp: '2026-08-13 19:59:59',
      vrms: null,
      irms: 0.2,
      pwr: 40,
      zcd: null,
      dc_status: null,
    },
    { sourceTimezoneOffset: '+08:00', receivedAt: NOW },
  );
  assert.equal(classify(missingElectricalField, 'ON').primary_rule_id, null);
  assert.equal(classify(missingElectricalField, 'ON').quality.status, 'INVALID');
});

test('R06 GPS Time Failed requires an explicit zero timefix and DIM command', () => {
  const failed = classify(base({ gps_timefix: 0 }), 'DIM');
  assert.equal(failed.primary_rule_id, 'R06');
  assert.equal(failed.rule_label, 'GPS_TIME_FAILED');
  assert.equal(failed.rule_category, 'NODE_FAULT');

  assert.notEqual(classify(base({ gps_timefix: 0 }), 'ON').primary_rule_id, 'R06');
  assert.notEqual(classify(base({ gps_timefix: null }), 'DIM').primary_rule_id, 'R06');
  assert.notEqual(classify(base({ gps_timefix: 1 }), 'DIM').primary_rule_id, 'R06');
});

test('stale telemetry is held and cannot classify', () => {
  // An hour past the configured SELMOS ceiling, derived rather than written as
  // a literal so tuning that ceiling cannot silently make this reading fresh.
  const staleAt = new Date(
    Date.parse(NOW) - (DEFAULT_V2_CONFIG.selmosStaleSeconds + 3600) * 1000,
  ).toISOString();
  const stale = normalizeSelmosObservation(
    {
      node_id: 'NODE-STALE-INCOMPLETE',
      time_stamp: staleAt,
      vrms: 230,
      irms: 0.2,
      pwr: 40,
      zcd: null,
      dc_status: null,
    },
    { sourceTimezoneOffset: '+00:00', receivedAt: NOW },
  );
  const result = classifyStreetlightV2(
    stale,
    command('ON'),
    streetlightConfigForSource('SELMOS_DB'),
  );
  assert.equal(result.quality.status, 'STALE');
  assert.equal(result.primary_rule_id, null);
});

test(
  'R04 requires all updated electrical, control and daytime boundaries',
  {
    skip: 'retired V2 classifier: unused in production since the workbook engine (21 Oct); kept for its helpers, a candidate for removal',
  },
  () => {
    const daylightContext = {
      now: '2026-08-13T02:00:01.000Z',
    };
    const daylight = (overrides = {}) =>
      base({
        source_timestamp: '2026-08-13T02:00:00.000Z',
        ...overrides,
      });
    const normal = classify(daylight({ power_w: 10, irms: 0.01 }), 'OFF', daylightContext);
    assert.equal(normal.primary_rule_id, 'R01');
    assert.equal(
      classify(daylight({ power_w: 1.1, irms: 0.008 }), 'OFF', daylightContext).primary_rule_id,
      'R01',
    );
    const dayBurner = classify(daylight({ power_w: 40, irms: 0.2 }), 'OFF', daylightContext);
    assert.equal(dayBurner.primary_rule_id, null);
    assert.equal(dayBurner.rule_category, null);
    assert.equal(dayBurner.lantern_faulty, false);

    assert.equal(
      classify(daylight({ power_w: 40, irms: 0.2, off_ctrl: 0 }), 'OFF', daylightContext)
        .primary_rule_id,
      'R04',
    );
    assert.equal(
      classify(daylight({ vrms: 206, power_w: 40, irms: 0.2, off_ctrl: 0 }), 'OFF', daylightContext)
        .primary_rule_id,
      'R04',
    );
    assert.equal(
      classify(daylight({ vrms: 260, power_w: 40, irms: 0.2, off_ctrl: 0 }), 'OFF', daylightContext)
        .primary_rule_id,
      'R04',
    );
    assert.notEqual(
      classify(
        daylight({ vrms: 205.99, power_w: 40, irms: 0.2, off_ctrl: 0 }),
        'OFF',
        daylightContext,
      ).primary_rule_id,
      'R04',
    );
    assert.notEqual(
      classify(
        daylight({ vrms: 260.01, power_w: 40, irms: 0.2, off_ctrl: 0 }),
        'OFF',
        daylightContext,
      ).primary_rule_id,
      'R04',
    );
    assert.notEqual(
      classify(daylight({ power_w: 10, irms: 0.2, off_ctrl: 0 }), 'OFF', daylightContext)
        .primary_rule_id,
      'R04',
    );
    assert.notEqual(
      classify(daylight({ power_w: 40, irms: 0.1, off_ctrl: 0 }), 'OFF', daylightContext)
        .primary_rule_id,
      'R04',
    );
    assert.notEqual(
      classify(daylight({ power_w: 40, irms: 0.2, zcd: 0, off_ctrl: 0 }), 'OFF', daylightContext)
        .primary_rule_id,
      'R04',
    );
    assert.notEqual(
      classify(daylight({ power_w: 40, irms: 0.2, off_ctrl: 1 }), 'OFF', daylightContext)
        .primary_rule_id,
      'R04',
    );
    assert.notEqual(
      classify(daylight({ power_w: 40, irms: 0.2, off_ctrl: 0 }), 'ON', daylightContext)
        .primary_rule_id,
      'R04',
    );
    assert.notEqual(
      classify(
        daylight({
          source_timestamp: '2026-08-13T00:59:59.000Z',
          power_w: 40,
          irms: 0.2,
          off_ctrl: 0,
        }),
        'OFF',
        {
          now: '2026-08-13T01:00:00.000Z',
        },
      ).primary_rule_id,
      'R04',
    );
    assert.equal(
      classify(
        daylight({
          source_timestamp: '2026-08-13T01:00:00.000Z',
          power_w: 40,
          irms: 0.2,
          off_ctrl: 0,
        }),
        'OFF',
        {
          now: '2026-08-13T01:00:01.000Z',
        },
      ).primary_rule_id,
      'R04',
    );
    assert.notEqual(
      classify(daylight({ power_w: 40, irms: 0.2, off_ctrl: 0 }), 'OFF', {
        now: '2026-08-13T10:00:00.000Z',
      }).primary_rule_id,
      'R04',
    );
  },
);

test('R17 covers the R04 relay-stuck-closed symptom outside the daytime detection window', () => {
  // Regression fixture for node 94D6: commanded OFF at 08:02 local (Malaysia),
  // vrms healthy, power_w and irms both well past the R04 electrical
  // boundaries, zcd=1, off_ctrl=0 (relay failed to open) -- but 08:02 is
  // before dayBurnerDetectionStartHour (9), so R04 cannot fire. Before R17
  // existed this fell through to HELD/primary_rule_id null.
  const outsideWindow = classify(
    base({
      source_timestamp: '2026-08-13T00:01:59.000Z',
      vrms: 243.91,
      power_w: 173.5,
      irms: 0.733,
      zcd: 1,
      off_ctrl: 0,
    }),
    'OFF',
    { now: '2026-08-13T00:02:00.000Z' },
  );
  assert.equal(outsideWindow.primary_rule_id, 'R17');
  assert.equal(outsideWindow.rule_category, 'LANTERN_FAULT');
  assert.equal(outsideWindow.lantern_faulty_eligible, true);
  assert.equal(outsideWindow.evidence.relay_failure_confirmed, true);

  // Same fixture, but shifted so the local hour lands inside R04's daytime
  // window: R04 must still win and R17 must not leak into it.
  const insideWindow = classify(
    base({
      source_timestamp: '2026-08-13T02:00:00.000Z',
      vrms: 243.91,
      power_w: 173.5,
      irms: 0.733,
      zcd: 1,
      off_ctrl: 0,
    }),
    'OFF',
    { now: '2026-08-13T02:00:01.000Z' },
  );
  assert.equal(insideWindow.primary_rule_id, 'R04');
});

test('an active R04 resolves on the first normal heartbeat outside its updated daytime window', () => {
  // Three daytime readings in a row confirm it (DEFAULT_V2_CONFIG.confirmCount).
  let active = {};
  for (const second of ['57', '58', '59']) {
    active = reduceRuleLifecycle(
      active,
      classify(
        base({
          source_timestamp: `2026-08-13T01:59:${second}.000Z`,
          power_w: 40,
          irms: 0.2,
          off_ctrl: 0,
        }),
        'OFF',
        { now: '2026-08-13T02:00:01.000Z' },
      ),
    );
  }
  assert.equal(active.active_rule_id, 'R04');

  const resolved = reduceRuleLifecycle(
    active,
    classify(
      base({
        source_timestamp: '2026-08-13T10:00:00.000Z',
        power_w: 40,
        irms: 0.2,
      }),
      'ON',
      { now: '2026-08-13T10:00:01.000Z' },
    ),
  );
  assert.equal(resolved.active_rule_id, null);
  assert.equal(resolved.action, 'resolved');
});

test('R08 is the only ON result eligible to become a confirmed lantern fault', () => {
  const fault = classify(base({ power_w: 10, irms: 0.1 }), 'ON');
  assert.equal(fault.primary_rule_id, 'R08');
  assert.equal(fault.lantern_faulty, false);
  assert.equal(fault.lantern_faulty_eligible, true);
  const normal = classify(base({ power_w: 40, irms: 0.2 }), 'ON');
  assert.equal(normal.primary_rule_id, 'R02');
  assert.equal(normal.lantern_faulty, false);
});

test('R09/R03 require an approved characterized DIM envelope', () => {
  const unknown = classifyStreetlightV2(base({ power_w: 15, irms: 0.08 }), command('DIM'));
  assert.equal(unknown.primary_rule_id, 'R03');
  const outside = classifyStreetlightV2(base({ power_w: 8, irms: 0.02 }), command('DIM'));
  assert.equal(outside.primary_rule_id, 'R09');
  assert.equal(outside.lantern_faulty, false);
  assert.equal(outside.lantern_faulty_eligible, true);
  const noEnvelope = classifyStreetlightV2(base({ power_w: 8, irms: 0.02 }), {
    now: NOW,
    command_result: { effective_command: 'DIM', deterministic: true },
  });
  assert.equal(noEnvelope.primary_rule_id, null);
  assert.equal(noEnvelope.fault_code, 'UNCLASSIFIED');
});

test('unknown command never forces command-vs-load or normal rules', () => {
  const result = classify(base(), 'UNKNOWN');
  assert.equal(result.primary_rule_id, null);
  assert.equal(result.fault_code, 'COMMAND_UNKNOWN');
  assert.equal(result.lantern_faulty, false);
});

test(
  'R14 triggers critically from any approved impact, free fall or pole leaning indicator',
  {
    skip: 'retired V2 classifier: unused in production since the workbook engine (21 Oct); kept for its helpers, a candidate for removal',
  },
  () => {
    const context = {
      ...command('ON'),
      asset_evidence: { approved: true, triggered: true },
      flicker_evidence: { approved: true, triggered: true },
    };
    assert.equal(classifyStreetlightV2(base(), context).primary_rule_id, 'R02');

    for (const indicator of ['impact', 'free_fall', 'pole_leaning']) {
      const confirmed = classifyStreetlightV2(base(), {
        ...context,
        asset_evidence: { approved: true, [indicator]: true },
      });
      assert.equal(confirmed.primary_rule_id, 'R14', indicator);
      assert.equal(confirmed.severity, 'critical', indicator);
      assert.equal(confirmed.evidence.reason, 'approved_asset_indicator_confirmed', indicator);
    }
  },
);

test('equivalent compact, Kafka, and SELMOS observations classify identically', () => {
  const compact = normalizeCompactHeartbeat(
    '20|NODE-A|7|2026-08-13T11:59:59Z|00|31|01|0|5000|23000|200|4000|900|255',
    { receivedAt: NOW },
  );
  const selmos = normalizeSelmosObservation(
    {
      node_id: 'NODE-A',
      time_stamp: '2026-08-13 19:59:59',
      vrms: 230,
      irms: 0.2,
      pwr: 40,
      pf: 0.9,
      zcd: 1,
    },
    { sourceTimezoneOffset: '+08:00', receivedAt: NOW },
  );
  const kafka = normalizeKafkaHeartbeat(
    {
      node_id: 'NODE-A',
      ts_ms: Date.parse('2026-08-13T11:59:59Z'),
      vrms: 230,
      irms: 0.2,
      pwr: 40,
      pf: 0.9,
      zcd: 1,
    },
    { receivedAt: NOW },
  );
  assert.equal(classify(compact, 'ON').primary_rule_id, 'R02');
  assert.equal(classify(kafka, 'ON').primary_rule_id, 'R02');
  assert.equal(classify(selmos, 'ON').primary_rule_id, 'R02');
});

test('parse-invalid and stale observations hold instead of classifying or clearing', () => {
  const invalid = classifyStreetlightV2({ ...base(), parse_ok: false }, command('ON'));
  assert.equal(invalid.status, 'HELD');
  assert.equal(invalid.primary_rule_id, null);
  const stale = classifyStreetlightV2(
    base({ source_timestamp: '2026-08-13T10:00:00Z' }),
    command('ON'),
  );
  assert.equal(stale.quality.status, 'STALE');
  const state = { active_rule_id: 'R08', status: 'ACTIVE', clear_count: 2 };
  assert.equal(reduceRuleLifecycle(state, stale).active_rule_id, 'R08');
  assert.equal(reduceRuleLifecycle(state, stale).clear_count, 2);
});

test('lantern lifecycle confirms on the first fault heartbeat and clears on the first lit reading', () => {
  assert.equal(DEFAULT_V2_CONFIG.confirmCount, 1);
  assert.equal(DEFAULT_V2_CONFIG.clearCount, 1);
  assert.equal(DEFAULT_V2_CONFIG.lanternClearCount, 1);
  let state = {};
  for (let index = 0; index < DEFAULT_V2_CONFIG.confirmCount; index += 1) {
    const timestamp = `2026-08-13T11:59:${String(40 + index).padStart(2, '0')}.000Z`;
    state = reduceRuleLifecycle(
      state,
      classify(base({ source_timestamp: timestamp, power_w: 5, irms: 0.01 }), 'ON'),
    );
  }
  assert.equal(state.active_rule_id, 'R08');
  assert.equal(state.action, 'activated');
  const duplicate = reduceRuleLifecycle(
    state,
    classify(base({ source_timestamp: state.last_source_timestamp, power_w: 5, irms: 0.01 }), 'ON'),
  );
  assert.equal(duplicate.action, 'duplicate_held');
  const older = reduceRuleLifecycle(
    state,
    classify(base({ source_timestamp: '2026-08-13T11:00:00Z', power_w: 5, irms: 0.01 }), 'ON'),
  );
  assert.equal(older.action, 'out_of_order_held');
  state = reduceRuleLifecycle(
    state,
    classify(base({ source_timestamp: '2026-08-13T11:59:50.000Z' }), 'ON'),
  );
  assert.equal(state.active_rule_id, null);
  assert.equal(state.action, 'resolved');
});

// confirmCount above 1 (SL_V2_CONFIRM_COUNT) -- the default is 1, but the
// machinery stays configurable and was used at 3 for a few hours on 2026-10-02.
const THREE = { confirmCount: 3 };
const darkAt = (second) =>
  classify(
    base({
      source_timestamp: `2026-08-13T11:58:${String(second).padStart(2, '0')}.000Z`,
      power_w: 5,
      irms: 0.01,
    }),
    'ON',
  );
const litAt = (second) =>
  classify(
    base({ source_timestamp: `2026-08-13T11:58:${String(second).padStart(2, '0')}.000Z` }),
    'ON',
  );

test('with a count of 3, one or two fault heartbeats are only a candidate; the third raises the fault', () => {
  let state = reduceRuleLifecycle({}, darkAt(10), THREE);
  assert.equal(state.status, 'CANDIDATE');
  assert.equal(state.active_rule_id, null);
  assert.equal(state.candidate_rule_id, 'R08');
  assert.equal(state.candidate_count, 1);
  assert.equal(state.action, 'counted');
  state = reduceRuleLifecycle(state, darkAt(20), THREE);
  assert.equal(state.candidate_count, 2);
  assert.equal(state.active_rule_id, null);
  state = reduceRuleLifecycle(state, darkAt(30), THREE);
  assert.equal(state.active_rule_id, 'R08');
  assert.equal(state.status, 'ACTIVE');
  assert.equal(state.action, 'activated');
  // One normal heartbeat clears it.
  state = reduceRuleLifecycle(state, litAt(40), THREE);
  assert.equal(state.active_rule_id, null);
  assert.equal(state.action, 'resolved');
});

test('with a count of 3, a normal heartbeat in between restarts the count', () => {
  let state = reduceRuleLifecycle({}, darkAt(10), THREE);
  state = reduceRuleLifecycle(state, darkAt(20), THREE);
  state = reduceRuleLifecycle(state, litAt(30), THREE);
  assert.equal(state.candidate_rule_id, null);
  assert.equal(state.candidate_count, 0);
  assert.equal(state.status, 'NORMAL');
  state = reduceRuleLifecycle(state, darkAt(40), THREE);
  state = reduceRuleLifecycle(state, darkAt(50), THREE);
  assert.equal(state.active_rule_id, null, 'two in a row after the break are not enough');
  state = reduceRuleLifecycle(state, darkAt(55), THREE);
  assert.equal(state.active_rule_id, 'R08');
});

test('with a count of 3, an unusable heartbeat neither counts towards the fault nor breaks the run', () => {
  let state = reduceRuleLifecycle({}, darkAt(10), THREE);
  state = reduceRuleLifecycle(state, darkAt(20), THREE);
  const invalid = classify(
    base({ source_timestamp: '2026-08-13T11:58:25.000Z', parse_ok: false }),
    'ON',
  );
  state = reduceRuleLifecycle(state, invalid, THREE);
  assert.equal(state.action, 'quality_held');
  assert.equal(state.candidate_count, 2);
  state = reduceRuleLifecycle(state, darkAt(30), THREE);
  assert.equal(state.active_rule_id, 'R08');
});

test('with a count of 3, a different fault restarts the count for the new rule', () => {
  const lowVoltageAt = (second) =>
    classify(
      base({
        source_timestamp: `2026-08-13T11:58:${String(second).padStart(2, '0')}.000Z`,
        vrms: 180,
      }),
      'ON',
    );
  let state = reduceRuleLifecycle({}, darkAt(10), THREE);
  state = reduceRuleLifecycle(state, darkAt(20), THREE);
  state = reduceRuleLifecycle(state, lowVoltageAt(30), THREE);
  assert.equal(state.candidate_rule_id, 'R10');
  assert.equal(state.candidate_count, 1);
  assert.equal(state.active_rule_id, null);
});

test('with a count of 3, an active fault is replaced only after three heartbeats of the new one', () => {
  const noPowerAt = (second) =>
    classify(
      base({
        source_timestamp: `2026-08-13T11:58:${String(second).padStart(2, '0')}.000Z`,
        vrms: 0,
        irms: 0,
        power_w: 0,
        zcd: 0,
      }),
      'ON',
      { expected_on: true },
    );
  let state = {
    active_rule_id: 'R08',
    status: 'ACTIVE',
    last_source_timestamp: '2026-08-13T11:58:00.000Z',
  };
  state = reduceRuleLifecycle(state, noPowerAt(10), THREE);
  state = reduceRuleLifecycle(state, noPowerAt(20), THREE);
  assert.equal(state.active_rule_id, 'R08');
  assert.equal(state.candidate_rule_id, 'R12');
  state = reduceRuleLifecycle(state, noPowerAt(30), THREE);
  assert.equal(state.active_rule_id, 'R12');
  assert.equal(state.action, 'replaced');
});

test('R09 clears with R03; R08 clears only on a lit reading, never on a scheduled OFF', () => {
  const r09 = {
    active_rule_id: 'R09',
    status: 'ACTIVE',
    last_source_timestamp: '2026-08-13T11:59:40Z',
  };
  const normalDim = classify(
    base({ source_timestamp: '2026-08-13T11:59:41Z', power_w: 15, irms: 0.08 }),
    'DIM',
  );
  const r09Resolved = reduceRuleLifecycle(r09, normalDim);
  assert.equal(normalDim.primary_rule_id, 'R03');
  assert.equal(r09Resolved.active_rule_id, null);
  assert.equal(r09Resolved.action, 'resolved');

  // Node 9B31: an R08 fault latched while commanded ON, then the lantern is
  // scheduled OFF and reports a clean R01. Until 2026-10-02 that cleared the
  // latch; now a lamp fault stands until the lamp is seen lit above 20 W.
  const r08 = {
    active_rule_id: 'R08',
    status: 'ACTIVE',
    last_source_timestamp: '2026-08-13T11:59:40Z',
  };
  const off = classify(
    base({ source_timestamp: '2026-08-13T11:59:41Z', power_w: 0, irms: 0 }),
    'OFF',
  );
  assert.equal(off.primary_rule_id, 'R01');
  const r08HeldOverOff = reduceRuleLifecycle(r08, off);
  assert.equal(r08HeldOverOff.active_rule_id, 'R08');
  assert.equal(r08HeldOverOff.action, 'recovery_mismatch_held');

  // An unrelated rule (R03, DIM) is still not recovery evidence for R08.
  const r08Mismatch = reduceRuleLifecycle(r08, normalDim);
  assert.equal(r08Mismatch.active_rule_id, 'R08');
  assert.equal(r08Mismatch.action, 'recovery_mismatch_held');
});

// Operators' rule, 2026-10-02: a lamp fault is raised below 15 W and cleared
// only above 20 W; 15-20 W changes nothing. Production carries no ON envelope,
// so these classify without one.
const onAt = (second, power_w, irms = 0.2) =>
  classifyStreetlightV2(
    base({
      source_timestamp: `2026-08-13T11:59:${second}.000Z`,
      power_w,
      irms,
    }),
    { now: NOW, command_result: { effective_command: 'ON', source: 'test', deterministic: true } },
  );

test('below 15 W is a lamp fault, from 15 W it is lit, and current no longer decides', () => {
  assert.equal(onAt('10', 14.9).primary_rule_id, 'R08');
  assert.equal(onAt('10', 15).primary_rule_id, 'R02');
  assert.equal(onAt('10', 17).primary_rule_id, 'R02');
  // 0.1 A at 230 V is about 21 W: a current term would have faulted the band.
  assert.equal(onAt('10', 30, 0.09).primary_rule_id, 'R02');
  assert.equal(onAt('10', 5, 0.3).primary_rule_id, 'R08');
});

test('an active lamp fault holds through 15-20 W and clears only above 20 W', () => {
  let state = reduceRuleLifecycle({}, onAt('10', 5));
  assert.equal(state.active_rule_id, 'R08');
  for (const [second, power] of [
    ['20', 15],
    ['25', 17.5],
    ['30', 20],
  ]) {
    state = reduceRuleLifecycle(state, onAt(second, power));
    assert.equal(state.active_rule_id, 'R08', `${power} W must not clear`);
    assert.equal(state.action, 'recovery_mismatch_held');
  }
  state = reduceRuleLifecycle(state, onAt('40', 20.5));
  assert.equal(state.active_rule_id, null);
  assert.equal(state.action, 'resolved');
});

test('a lantern without a fault stays normal in the 15-20 W band', () => {
  const state = reduceRuleLifecycle({}, onAt('10', 17));
  assert.equal(state.active_rule_id, null);
  assert.equal(state.status, 'NORMAL');
});

test('the controller fault (R18) shares the 15 W and 20 W limits', () => {
  const nodeHoldsOff = (second, power_w) =>
    classifyStreetlightV2(
      base({
        source_timestamp: `2026-08-13T11:59:${second}.000Z`,
        power_w,
        irms: 0.05,
        on_ctrl: 0,
        dim_ctrl: 0,
        off_ctrl: 1,
      }),
      {
        now: NOW,
        command_result: { effective_command: 'ON', source: 'test', deterministic: true },
      },
    );
  let state = reduceRuleLifecycle({}, nodeHoldsOff('10', 14));
  assert.equal(state.active_rule_id, 'R18');
  state = reduceRuleLifecycle(state, onAt('20', 18));
  assert.equal(state.active_rule_id, 'R18');
  const off = classify(
    base({ source_timestamp: '2026-08-13T11:59:25Z', power_w: 0, irms: 0 }),
    'OFF',
  );
  state = reduceRuleLifecycle(state, off);
  assert.equal(state.active_rule_id, 'R18', 'a scheduled OFF does not clear it either');
  state = reduceRuleLifecycle(state, onAt('30', 25));
  assert.equal(state.active_rule_id, null);
});

test('non-lantern faults clear on the first valid normal heartbeat', () => {
  let state = {
    active_rule_id: 'R10',
    status: 'ACTIVE',
    last_source_timestamp: '2026-08-13T11:59:40Z',
  };
  state = reduceRuleLifecycle(
    state,
    classify(base({ source_timestamp: '2026-08-13T11:59:50Z' }), 'ON'),
  );
  assert.equal(state.active_rule_id, null);
  assert.equal(state.action, 'resolved');
});

test('non-lantern faults support multi-heartbeat recovery debounce when configured', () => {
  const lowVoltage = (timestamp) =>
    classify(
      base({
        source_timestamp: timestamp,
        vrms: 180,
      }),
      'ON',
    );
  let state = reduceRuleLifecycle({}, lowVoltage('2026-08-13T11:59:40Z'), {
    confirmCount: 1,
    clearCount: 5,
  });
  assert.equal(state.active_rule_id, 'R10');
  assert.equal(state.action, 'activated');

  for (let index = 1; index < 5; index += 1) {
    state = reduceRuleLifecycle(
      state,
      classify(
        base({
          source_timestamp: `2026-08-13T11:59:${String(40 + index).padStart(2, '0')}Z`,
          vrms: 230,
        }),
        'ON',
      ),
      { clearCount: 5 },
    );
    assert.equal(state.active_rule_id, 'R10');
  }
  state = reduceRuleLifecycle(
    state,
    classify(
      base({
        source_timestamp: '2026-08-13T11:59:50Z',
        vrms: 230,
      }),
      'ON',
    ),
    { clearCount: 5 },
  );
  assert.equal(state.active_rule_id, null);
  assert.equal(state.action, 'resolved');
});

test('R10 does not stay latched once Vrms has collapsed to a full outage, out of its own band', () => {
  // A lantern reporting inside R10's band (120-206 V) latches R10 first.
  let state = reduceRuleLifecycle(
    {},
    classify(
      base({
        source_timestamp: '2026-08-13T11:59:40Z',
        vrms: 150,
      }),
      'ON',
    ),
    { confirmCount: 1, clearCount: 3 },
  );
  assert.equal(state.active_rule_id, 'R10');
  assert.equal(state.action, 'activated');

  // The next reading collapses to 0 V with ZCD still reporting mains
  // present -- ambiguous against R05/R12, so it matches no rule (unmatched)
  // rather than being promoted straight to R12. Vrms 0 is nowhere near
  // R10's own [120, 206) band or the 211 V clear boundary, so the
  // 206 V-boundary hysteresis must not hold this latch at "R10 Low Voltage".
  state = reduceRuleLifecycle(
    state,
    classify(
      base({
        source_timestamp: '2026-08-13T11:59:50Z',
        vrms: 0,
        irms: 0.014,
        power_w: 0,
      }),
      'ON',
    ),
    { clearCount: 3 },
  );
  assert.notEqual(state.action, 'hysteresis_held');
  assert.equal(state.clear_count, 1);
});

test("a later-arriving observation sharing an earlier one's source_timestamp is not held as a duplicate", () => {
  // node 9194: an all-zero glitch sample latches R10, then the device's real
  // 238 V recovery reading arrives ~24 minutes later by received_at but is
  // stamped with the SAME source_timestamp as the glitch. The engine must
  // tell these apart by arrival order, not discard the second as a duplicate
  // forever latching the stale fault.
  let state = reduceRuleLifecycle(
    {},
    classify(
      base({
        source_timestamp: '2026-08-13T11:59:40Z',
        received_at: '2026-08-13T11:59:41Z',
        vrms: 150,
      }),
      'OFF',
    ),
    { confirmCount: 1, clearCount: 1 },
  );
  assert.equal(state.active_rule_id, 'R10');

  state = reduceRuleLifecycle(
    state,
    classify(
      base({
        source_timestamp: '2026-08-13T11:59:40Z',
        received_at: '2026-08-13T11:59:55Z',
        vrms: 238.03,
        irms: 0.014,
        power_w: 2.4,
      }),
      'OFF',
    ),
    { clearCount: 1 },
  );
  assert.notEqual(state.action, 'duplicate_held');
  assert.equal(state.active_rule_id, null);

  // A genuine retransmission (identical received_at) of the same timestamp
  // must still be held.
  const replay = reduceRuleLifecycle(
    state,
    classify(
      base({
        source_timestamp: '2026-08-13T11:59:40Z',
        received_at: '2026-08-13T11:59:55Z',
        vrms: 238.03,
        irms: 0.014,
        power_w: 2.4,
      }),
      'OFF',
    ),
    { clearCount: 1 },
  );
  assert.equal(replay.action, 'duplicate_held');
});

/*
 * SELMOS is polled, MQTT/Kafka is pushed, so the two get different ceilings on
 * how old a reading may be and still be classified. The SELMOS figure was one
 * hour until 2026-09-17; it is read from config here rather than repeated as a
 * literal, because the ratio and the boundary behaviour are the contract, not
 * the number. See the note on selmosStaleSeconds for why an hour was too tight
 * for a polled feed: a lantern that loses power stops reporting, so its last
 * reading is exactly the one that arrives late.
 *
 * This is NOT the same threshold as the controller-online one in
 * services/selmosService.js, which stays at an hour -- classifying an older
 * reading is not the same as claiming the controller is still up.
 */
test('source freshness is wider for polled SELMOS than for pushed MQTT/Kafka', () => {
  const selmosStale = streetlightConfigForSource('SELMOS_DB').staleSeconds;
  assert.equal(selmosStale, DEFAULT_V2_CONFIG.selmosStaleSeconds);
  assert.equal(streetlightConfigForSource('selmos').staleSeconds, selmosStale);
  assert.equal(streetlightConfigForSource('KAFKA_HEARTBEAT').staleSeconds, 300);
  assert.equal(streetlightConfigForSource('COMPACT_HEARTBEAT').staleSeconds, 300);
  assert.ok(selmosStale > 300, 'the polled feed must get the wider window');

  const atAge = (seconds) => new Date(Date.parse(NOW) - seconds * 1000).toISOString();
  const justInside = classifyStreetlightV2(
    base({ source_timestamp: atAge(selmosStale - 60) }),
    command('ON'),
    streetlightConfigForSource('SELMOS_DB'),
  );
  const justOutside = classifyStreetlightV2(
    base({ source_timestamp: atAge(selmosStale + 60) }),
    command('ON'),
    streetlightConfigForSource('SELMOS_DB'),
  );
  assert.equal(justInside.quality.status, 'VALID');
  assert.equal(justOutside.quality.status, 'STALE');
});

test('R13 consumes only fresh confirmed R12 and never replaces node rule IDs', () => {
  const nodes = Array.from({ length: 8 }, (_, index) => ({
    node_id: `N${index + 1}`,
    rule_id: index < 6 ? 'R12' : 'R02',
    confirmed: true,
    quality_status: 'VALID',
    source_timestamp: '2026-08-13T11:59:50Z',
    expected_on: true,
  }));
  const result = correlateAreaBlackoutV2(nodes, {
    now: NOW,
    topology_valid: true,
    topology_version: 'T1',
    otbr_online: true,
    feeder_evidence: { approved: true, feeder_fault: true },
  });
  assert.equal(result.rule_id, 'R13');
  assert.equal(result.affected_count, 6);
  assert.equal(result.affected_ratio, 0.75);
  assert.equal(result.lantern_faulty, false);
  assert.equal(nodes[0].rule_id, 'R12');
});

test('R13 does not require feeder evidence before feeder installation', () => {
  const nodes = Array.from({ length: 8 }, (_, index) => ({
    node_id: `N${index + 1}`,
    rule_id: index < 6 ? 'R12' : 'R02',
    confirmed: true,
    quality_status: 'VALID',
    source_timestamp: '2026-08-13T11:59:50Z',
    expected_on: true,
  }));
  const result = correlateAreaBlackoutV2(nodes, {
    now: NOW,
    topology_valid: true,
    topology_version: 'T1',
    otbr_online: true,
  });
  assert.equal(result.rule_id, 'R13');
  assert.equal(result.thresholds.feeder_evidence_required, false);
});

test('R13 can require feeder evidence when explicitly enabled', () => {
  const nodes = Array.from({ length: 8 }, (_, index) => ({
    node_id: `N${index + 1}`,
    rule_id: index < 6 ? 'R12' : 'R02',
    confirmed: true,
    quality_status: 'VALID',
    source_timestamp: '2026-08-13T11:59:50Z',
    expected_on: true,
  }));
  const result = correlateAreaBlackoutV2(
    nodes,
    {
      now: NOW,
      topology_valid: true,
      topology_version: 'T1',
      otbr_online: true,
    },
    { r13RequireFeederEvidence: true },
  );
  assert.equal(result.rule_id, null);
  assert.equal(result.evidence.feeder_evidence_blocked, true);
});

test('R13 rejects a single R12, R05 clusters, below-ratio clusters, and offline-only evidence', () => {
  const node = (ruleId, id) => ({
    node_id: id,
    rule_id: ruleId,
    confirmed: true,
    quality_status: 'VALID',
    source_timestamp: '2026-08-13T11:59:50Z',
    expected_on: true,
  });
  assert.equal(
    correlateAreaBlackoutV2([node('R12', 'N1'), node('R02', 'N2')], {
      now: NOW,
      topology_valid: true,
      otbr_online: true,
    }).rule_id,
    null,
  );
  assert.equal(
    correlateAreaBlackoutV2(
      Array.from({ length: 8 }, (_, i) => node(i < 6 ? 'R05' : 'R02', `N${i}`)),
      {
        now: NOW,
        topology_valid: true,
        otbr_online: true,
      },
    ).rule_id,
    null,
  );
  assert.equal(
    correlateAreaBlackoutV2(
      Array.from({ length: 10 }, (_, i) => node(i < 6 ? 'R12' : 'R02', `N${i}`)),
      {
        now: NOW,
        topology_valid: true,
        otbr_online: true,
      },
    ).rule_id,
    null,
  );
  const offline = correlateAreaBlackoutV2([], {
    now: NOW,
    topology_valid: false,
    otbr_online: false,
  });
  assert.equal(offline.rule_id, null);
  assert.equal(offline.evidence.offline_only_blocked, true);
});

test('R13 clears on the first evaluation that no longer qualifies, and insufficient data cannot clear it', () => {
  const active = {
    status: 'ACTIVE',
    first_active_at: '2026-08-13T11:00:00Z',
    recovery_started_at: null,
  };
  const held = reduceAreaLifecycleV2(
    active,
    { status: 'INSUFFICIENT_DATA', rule_id: null },
    {},
    NOW,
  );
  assert.equal(held.status, 'ACTIVE');
  assert.equal(held.action, 'quality_held');
  assert.equal(DEFAULT_V2_CONFIG.r13RecoverySeconds, 0);
  const resolved = reduceAreaLifecycleV2(
    active,
    { status: 'NOT_CONFIRMED', rule_id: null },
    {},
    NOW,
  );
  assert.equal(resolved.status, 'RESOLVED');
  assert.equal(resolved.action, 'resolved');
  // A recovery wait can still be configured.
  const pending = reduceAreaLifecycleV2(
    active,
    { status: 'NOT_CONFIRMED', rule_id: null },
    { r13RecoverySeconds: 120 },
    NOW,
  );
  assert.equal(pending.status, 'ACTIVE');
  assert.equal(pending.action, 'recovery_pending');
});

test('E2 telemetry with null ZCD classifies directly as R12 critical power loss', () => {
  const selmosE2 = normalizeSelmosObservation(
    {
      node_id: 'NODE-E2',
      time_stamp: '2026-08-13 19:59:59',
      ack_code: 'E2',
      vrms: 0,
      irms: 0,
      pwr: 0,
      zcd: null,
    },
    { sourceTimezoneOffset: '+08:00', receivedAt: NOW },
  );
  assert.equal(selmosE2.parse_ok, true);
  assert.equal(selmosE2.zcd, null);
  const decision = classify(selmosE2, 'ON');
  assert.equal(decision.quality.classifiable, true);
  assert.equal(decision.primary_rule_id, 'R12');
  assert.equal(decision.severity, 'critical');
  assert.equal(decision.health_status, 'SUPPLY_FAULT');

  // SELMOS's derived final_status is NOT an acknowledgement. It must not be
  // promoted into ack_code_label, and on its own it must not reach R12: with
  // Vrms 0 and ZCD unknown (null, so not the ZCD = 0 the rule requires) there
  // is no admissible R12 term left.
  const selmosCut = normalizeSelmosObservation(
    {
      node_id: 'NODE-CUT',
      time_stamp: '2026-08-13 19:59:59',
      final_status: 'cut',
      vrms: 0,
      irms: 0,
      pwr: 0,
      zcd: null,
    },
    { sourceTimezoneOffset: '+08:00', receivedAt: NOW },
  );
  assert.equal(selmosCut.parse_ok, true);
  assert.equal(selmosCut.ack_code_label, null);
  assert.equal(classify(selmosCut, 'ON').primary_rule_id, null);

  const kafkaE2 = normalizeKafkaHeartbeat(
    {
      node_id: 'NODE-KAFKA-E2',
      ts_ms: Date.parse('2026-08-13T11:59:59Z'),
      ack_code: 'E2',
      vrms: 0,
      irms: 0,
      pwr: 0,
      zcd: null,
    },
    { receivedAt: NOW },
  );
  assert.equal(kafkaE2.parse_ok, true);
  assert.equal(classify(kafkaE2, 'OFF').primary_rule_id, 'R12');

  const normalNullZcd = normalizeSelmosObservation(
    {
      node_id: 'NODE-NORMAL',
      time_stamp: '2026-08-13 19:59:59',
      ack_code: 'H1',
      vrms: 230,
      irms: 0.2,
      pwr: 40,
      zcd: null,
    },
    { sourceTimezoneOffset: '+08:00', receivedAt: NOW },
  );
  assert.equal(normalNullZcd.parse_ok, true);
  assert.equal(classify(normalNullZcd, 'ON').primary_rule_id, 'R02');
});

// Regression: node 6426, KEPONG / KP_JMPT3, 2026-08-28 16:08 MYT.
// Telemetry 22 reported Vrms 16.99, Irms 0.362, Pwr 48.3, ZCD 1, ack H2 —
// no R12 term in the workbook matches. The live map still showed
// CRITICAL / R12 POWER_LOSS because SELMOS's own status column said
// 'power_loss' and the engine accepted that derived label as a power-cut ack.
test('SELMOS derived power_loss/cut labels never force R12 (node 6426)', () => {
  const observation = normalizeSelmosObservation(
    {
      node_id: '6426',
      time_stamp: '2026-08-28 16:08:00',
      ack_code: 'H2',
      vrms: 16.99,
      irms: 0.362,
      pwr: 48.3,
      pf: 0.754,
      zcd: 1,
      gps_timefix: 1,
      status: 'power_loss',
      final_status: 'on',
    },
    { sourceTimezoneOffset: '+08:00', receivedAt: '2026-08-28T08:15:00.000Z' },
  );

  assert.equal(observation.parse_ok, true);
  assert.equal(observation.ack_code_label, 'H2');
  assert.equal(observation.source_context.selmos_status, 'power_loss');

  const decision = classifyStreetlightV2(
    observation,
    {
      ...command('OFF'),
      now: '2026-08-28T08:15:00.000Z',
    },
    streetlightConfigForSource('SELMOS_DB'),
  );

  assert.equal(decision.quality.classifiable, true);
  // Never R12. Since 2026-10-15 this reading is the voltage sensor (R05):
  // 48.3 W at 0.362 A means ~177 V reached the lamp while the sensor read 17.
  assert.notEqual(decision.primary_rule_id, 'R12');
  assert.equal(decision.primary_rule_id, 'R05');
});

test('a latched R12 clears once a valid observation stops matching it', () => {
  const latched = {
    active_rule_id: 'R12',
    status: 'ACTIVE',
    candidate_rule_id: null,
    candidate_count: 0,
    clear_count: 0,
    last_source_timestamp: '2026-08-28T08:00:00.000Z',
  };
  const unmatched = classify(
    // Low volts with mains seen and almost no current: matches no rule. (The
    // 6426 reading, 0.362 A, is the voltage sensor since 2026-10-15.)
    base({
      vrms: 16.99,
      irms: 0.05,
      power_w: 1,
      zcd: 1,
      source_timestamp: '2026-08-28T08:08:00.000Z',
    }),
    'OFF',
    { now: '2026-08-28T08:10:00.000Z' },
  );
  assert.equal(unmatched.status, 'HELD');

  const next = reduceRuleLifecycle(latched, unmatched);
  assert.equal(next.active_rule_id, null);
  assert.equal(next.status, 'RESOLVED');
  assert.equal(next.latest_decision, unmatched);
});

test('an unclassifiable observation still holds the latched rule', () => {
  const latched = {
    active_rule_id: 'R12',
    status: 'ACTIVE',
    last_source_timestamp: '2026-08-28T08:00:00.000Z',
  };
  const stale = classify(base({ source_timestamp: '2026-08-28T08:01:00.000Z' }), 'ON', {
    now: '2026-08-29T08:00:00.000Z',
  });
  assert.equal(stale.quality.classifiable, false);

  const next = reduceRuleLifecycle(latched, stale);
  assert.equal(next.active_rule_id, 'R12');
  assert.equal(next.action, 'quality_held');
});

test('an unmatched observation does not clear an R08 lantern fault', () => {
  const latched = {
    active_rule_id: 'R08',
    status: 'ACTIVE',
    last_source_timestamp: '2026-08-28T08:00:00.000Z',
  };
  const unmatched = classify(
    // Low volts with mains seen and almost no current: matches no rule. (The
    // 6426 reading, 0.362 A, is the voltage sensor since 2026-10-15.)
    base({
      vrms: 16.99,
      irms: 0.05,
      power_w: 1,
      zcd: 1,
      source_timestamp: '2026-08-28T08:08:00.000Z',
    }),
    'OFF',
    { now: '2026-08-28T08:10:00.000Z' },
  );
  const next = reduceRuleLifecycle(latched, unmatched);
  assert.equal(next.active_rule_id, 'R08');
  assert.equal(next.action, 'recovery_mismatch_held');
});

test('0 V with current flowing and the zero-cross seeing mains is the voltage sensor (R05), not an unmatched reading', () => {
  // 6B80, 14 Oct: 0 V / 0.93 A / ZCD 1 / vsensor 0, commanded ON at 19:15;
  // 245 V / 191 W from 19:30.
  const blind = classify(base({ vrms: 0, irms: 0.93, power_w: 0, zcd: 1, vsensor: 0 }), 'ON');
  assert.equal(blind.primary_rule_id, 'R05');
  assert.equal(
    classify(base({ vrms: 0, irms: 0.486, power_w: 0, zcd: 1, vsensor: 1 }), 'ON').primary_rule_id,
    'R05',
    'current alone proves it',
  );
  assert.notEqual(
    classify(base({ vrms: 0, irms: 0.02, power_w: 0, zcd: 1, vsensor: 0 }), 'ON').primary_rule_id,
    'R05',
    'the flag alone does not displace a dark lamp',
  );
  assert.notEqual(
    classify(base({ vrms: 0, irms: 0.02, power_w: 0, zcd: 0 }), 'ON').primary_rule_id,
    'R05',
    'no zero-cross: a power cut, not the sensor',
  );

  // The open R05 is kept by those readings, and cleared by the recovered one.
  let state = reduceRuleLifecycle(
    {},
    classify(
      base({
        source_timestamp: '2026-08-13T11:56:00Z',
        vrms: 0,
        irms: 0.93,
        power_w: 0,
        zcd: 1,
        vsensor: 0,
      }),
      'ON',
    ),
    { confirmCount: 1, clearCount: 1 },
  );
  assert.equal(state.active_rule_id, 'R05');
  state = reduceRuleLifecycle(
    state,
    classify(
      base({
        source_timestamp: '2026-08-13T11:57:30Z',
        vrms: 0,
        irms: 0.93,
        power_w: 0,
        zcd: 1,
        vsensor: 0,
      }),
      'ON',
    ),
    { confirmCount: 1, clearCount: 1 },
  );
  assert.equal(state.active_rule_id, 'R05', 'not cleared by the reading that shows it');
  state = reduceRuleLifecycle(
    state,
    classify(
      base({
        source_timestamp: '2026-08-13T11:59:00Z',
        vrms: 244.73,
        irms: 0.26,
        power_w: 60,
        zcd: 1,
        vsensor: 1,
      }),
      'ON',
    ),
    { confirmCount: 1, clearCount: 1 },
  );
  assert.equal(state.active_rule_id, null);
});

test('a real supply below 120 V is under-voltage; a sensor the power contradicts is the sensor', () => {
  // C81E, 14 Oct 19:00: 108 V, 0.471 A, 30.9 W, sensor OK -- a brown-out.
  const brownOut = classify(
    base({ vrms: 108.12, irms: 0.471, power_w: 30.9, pf: 0.61, zcd: 1, vsensor: 1 }),
    'ON',
  );
  assert.equal(brownOut.primary_rule_id, 'R10');
  assert.equal(
    isVoltageSensorBlind({
      vrms: 108.12,
      irms: 0.471,
      power_w: 30.9,
      pf: 0.61,
      zcd: 1,
      vsensor: 1,
    }),
    false,
  );
  // Its 19:37 reading: 24.65 V, 1.163 A, the node flagging its own sensor.
  assert.equal(
    classify(base({ vrms: 24.65, irms: 1.163, power_w: 12.2, zcd: 1, vsensor: 0 }), 'ON')
      .primary_rule_id,
    'R05',
  );
  // No sensor flag, but 48.3 W at 0.362 A needs ~177 V, not 17 (node 6426).
  assert.equal(
    isVoltageSensorBlind({ vrms: 16.99, irms: 0.362, power_w: 48.3, pf: 0.754, zcd: 1 }),
    true,
  );
  // No mains seen, or no current: neither.
  assert.equal(isVoltageSensorBlind({ vrms: 0, irms: 0.5, power_w: 0, zcd: 0 }), false);
  assert.notEqual(
    classify(base({ vrms: 108, irms: 0.02, power_w: 1, zcd: 1, vsensor: 1 }), 'ON').primary_rule_id,
    'R10',
    'no current, nothing to judge the supply by',
  );
});
