import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../src/config/db.js';

import {
  canonicalizeSelmosParliament,
  normalizeSelmosLiveStatusFallback,
  normalizeSelmosRawTelemetry,
  validateSelmosNodeId,
} from '../src/services/selmosService.js';
import {
  buildSelmosCanonicalRawInput,
  buildSelmosRawHistoryRow,
  operationalColumnsFromSelmosTelemetry,
  rawColumnsFromSelmosTelemetry,
  selectCanonicalSelmosLatestRows,
} from '../src/services/selmosSyncService.js';

after(async () => {
  await sequelize.close();
});

test('maps the SELMOS Bukit Bintang 2 partition into canonical Bukit Bintang', () => {
  assert.equal(canonicalizeSelmosParliament('Parlimen Bukit Bintang 2'), 'Parlimen Bukit Bintang');
  assert.equal(canonicalizeSelmosParliament('BUKIT BINTANG 2'), 'Parlimen Bukit Bintang');
  assert.equal(canonicalizeSelmosParliament('Parlimen Batu'), 'Parlimen Batu');
});

test('normalizes every SELMOS raw telemetry field and preserves the upstream payload', () => {
  const payload = {
    ack_code: 'H1',
    node_id: '010E',
    time_stamp: '2026-07-31 06:45:11.741648',
    vrms: '240.5',
    irms: '0.85',
    pwr: '180',
    on_ctrl: '1',
    off_ctrl: 0,
    dim_ctrl: '50',
    ctrl_mode: 0,
    lamp_ctrl: 1,
    ac_status: '1',
    dc_status: '24.0',
    msg_id: 'MSG001',
    siv: '12',
    hdop: '1.2',
    gps_timefix: '1',
    zcd: 1,
    vsensor: '1',
    auto_profile: 0,
    queue_msg: '0',
    pf: '0.95',
  };

  assert.deepEqual(normalizeSelmosRawTelemetry(payload), {
    acknowledgement_code: 'H1',
    node_id: '010E',
    reported_at: '2026-07-30T22:45:11.741Z',
    voltage: 240.5,
    current: 0.85,
    active_power: 180,
    on_control: 1,
    off_control: 0,
    dim: 50,
    control_mode: 0,
    lamp_control: 1,
    ac_status: 1,
    dc_status: 24,
    message_id: 'MSG001',
    satellite_info: '12',
    hdop: '1.2',
    gps_time_fix: 1,
    zero_cross_detection: 1,
    voltage_sensor: 1,
    auto_profile: 0,
    queue_message: 0,
    power_factor: 0.95,
    raw: payload,
  });
});

test('keeps nullable live fields null and uses the requested node as a fallback', () => {
  const payload = {
    ack_code: 'FAKE',
    node_id: null,
    time_stamp: null,
    vrms: null,
    irms: null,
    pwr: null,
    on_ctrl: null,
    off_ctrl: null,
    dim_ctrl: null,
    ctrl_mode: null,
    lamp_ctrl: null,
    ac_status: null,
    dc_status: null,
    msg_id: null,
    siv: null,
    hdop: null,
    gps_timefix: null,
    zcd: null,
    vsensor: null,
    auto_profile: null,
    queue_msg: null,
    pf: null,
  };

  const normalized = normalizeSelmosRawTelemetry(payload, '010E');
  assert.equal(normalized.node_id, '010E');
  assert.equal(normalized.acknowledgement_code, 'FAKE');
  assert.equal(normalized.reported_at, null);
  assert.equal(normalized.voltage, null);
  assert.equal(normalized.current, null);
  assert.equal(normalized.active_power, null);
  assert.equal(normalized.power_factor, null);
  assert.deepEqual(normalized.raw, payload);
});

test('rejects non-object raw telemetry responses', () => {
  assert.throws(
    () => normalizeSelmosRawTelemetry([]),
    (error) => error.status === 502 && error.code === 'invalid_selmos_raw_telemetry',
  );
});

test('normalizes the live node status fallback when raw status-history is unavailable', () => {
  const normalized = normalizeSelmosLiveStatusFallback(
    {
      latest_status: {
        node_name: '5B15',
        final_status: 'off',
        current: 0.014,
        refresh_time: '2026-08-03 07:15:19.0',
        voltage: 0,
        active_power: 0,
        dim: 100,
      },
      node: {
        node: '5B15',
      },
    },
    '5B15',
  );

  assert.equal(normalized.telemetry_source, 'live_status_fallback');
  assert.equal(normalized.node_id, '5B15');
  assert.equal(normalized.acknowledgement_code, 'off');
  assert.equal(normalized.reported_at, '2026-08-02T23:15:19.000Z');
  assert.equal(normalized.current, 0.014);
  assert.equal(normalized.voltage, 0);
  assert.equal(normalized.active_power, 0);
  assert.equal(normalized.dim, 100);
  assert.equal(normalized.raw.telemetry_source, 'live_status_fallback');
});

test('validates SELMOS node IDs without over-restricting common identifiers', () => {
  assert.equal(validateSelmosNodeId(' 010E '), '010E');
  assert.equal(validateSelmosNodeId('AA:BB-01_node.2'), 'AA:BB-01_node.2');

  for (const invalid of ['', 'node with spaces', '../node', 'node/child', 'x'.repeat(129)]) {
    assert.throws(
      () => validateSelmosNodeId(invalid),
      (error) => error.status === 400 && error.code === 'invalid_selmos_node_id',
    );
  }
});

test('maps every normalized SELMOS raw value into durable S5-style columns', () => {
  const syncedAt = new Date('2026-08-03T01:02:03.000Z');
  const raw = {
    ack_code: 'H2',
    node_id: '010E',
    time_stamp: '2026-08-03 09:00:00',
    vrms: 241.2,
    irms: 0.7,
    pwr: 165,
    pf: 0.98,
    on_ctrl: 1,
    off_ctrl: 0,
    dim_ctrl: 80,
    ctrl_mode: 1,
    lamp_ctrl: 1,
    ac_status: 1,
    dc_status: 24,
    msg_id: 'M100',
    siv: 10,
    hdop: 0.9,
    gps_timefix: 1,
    zcd: 1,
    vsensor: 1,
    auto_profile: 2,
    queue_msg: 0,
  };

  const columns = rawColumnsFromSelmosTelemetry(normalizeSelmosRawTelemetry(raw), syncedAt);

  assert.equal(columns.ack_code, 'H2');
  assert.equal(columns.raw_reported_at.toISOString(), '2026-08-03T01:00:00.000Z');
  assert.equal(columns.vrms, 241.2);
  assert.equal(columns.irms, 0.7);
  assert.equal(columns.pwr, 165);
  assert.equal(columns.pf, 0.98);
  assert.equal(columns.on_ctrl, 1);
  assert.equal(columns.off_ctrl, 0);
  assert.equal(columns.dim_ctrl, 80);
  assert.equal(columns.ctrl_mode, 1);
  assert.equal(columns.lamp_ctrl, 1);
  assert.equal(columns.ac_status, 1);
  assert.equal(columns.dc_status, 24);
  assert.equal(columns.msg_id, 'M100');
  assert.equal(columns.siv, '10');
  assert.equal(columns.hdop, '0.9');
  assert.equal(columns.gps_timefix, 1);
  assert.equal(columns.zcd, 1);
  assert.equal(columns.vsensor, 1);
  assert.equal(columns.auto_profile, 2);
  assert.equal(columns.queue_msg, 0);
  assert.deepEqual(columns.raw_payload, raw);
  assert.equal(columns.raw_source, 'raw_status_history');
  assert.equal(columns.raw_synced_at, syncedAt);
});

test('canonical SELMOS input always uses the newly fetched raw payload', () => {
  const syncedAt = new Date('2026-08-19T15:29:11.000Z');
  const previousRaw = {
    node_id: '61E1',
    time_stamp: '2026-08-19 19:38:27',
    vrms: 241,
    irms: 0.01,
    pwr: 3.1,
    zcd: 1,
  };
  const latestRaw = {
    node_id: '61E1',
    time_stamp: '2026-08-19 23:25:06',
    vrms: 245.35,
    irms: 0.717,
    pwr: 166.2,
    zcd: 1,
  };
  const telemetry = normalizeSelmosRawTelemetry(latestRaw);
  const columns = rawColumnsFromSelmosTelemetry(telemetry, syncedAt);
  const input = buildSelmosCanonicalRawInput(
    '61E1',
    {
      node_id: '61E1',
      raw_payload: previousRaw,
      raw_reported_at: new Date('2026-08-19T11:38:27.000Z'),
    },
    telemetry,
    columns,
    syncedAt,
  );

  assert.deepEqual(input.raw_payload, latestRaw);
  assert.equal(input.time_stamp, latestRaw.time_stamp);
  assert.equal(input.raw_reported_at.toISOString(), '2026-08-19T15:25:06.000Z');
  assert.equal(input.raw_synced_at, syncedAt);
});

test('does not turn missing raw values into false zero readings when storing', () => {
  const columns = rawColumnsFromSelmosTelemetry({
    node_id: '010E',
    voltage: null,
    current: null,
    active_power: null,
    dim: null,
    raw: {},
  });

  assert.equal(columns.vrms, null);
  assert.equal(columns.irms, null);
  assert.equal(columns.pwr, null);
  assert.equal(columns.dim_ctrl, null);
  assert.equal(columns.zcd, null);
});

test('builds an append-only heartbeat row containing all 22 raw telemetry fields', () => {
  const raw = {
    time_stamp: '2026-08-11 13:47:07.0',
    dc_status: 4.926,
    vrms: 247.71,
    irms: 0.02,
    pwr: 3.9,
    pf: 0.877,
    node_id: 'D4E3',
    ack_code: 'H1',
    msg_id: '10209',
    siv: '11',
    hdop: '13',
    gps_timefix: 3,
    ac_status: 1,
    zcd: 1,
    vsensor: 1,
    off_ctrl: 0,
    on_ctrl: 0,
    dim_ctrl: 0,
    auto_profile: 1,
    ctrl_mode: 0,
    lamp_ctrl: 0,
    queue_msg: 0,
  };
  const columns = rawColumnsFromSelmosTelemetry(normalizeSelmosRawTelemetry(raw));
  const row = buildSelmosRawHistoryRow(
    'D4E3',
    {
      lantern_id: 'D4E3',
      parliament: 'Parlimen Wangsa Maju',
    },
    columns,
  );

  assert.equal(row.refresh_time.toISOString(), '2026-08-11T05:47:07.000Z');
  assert.equal(row.voltage, raw.vrms);
  assert.equal(row.current, raw.irms);
  assert.equal(row.active_power, raw.pwr);
  for (const field of [
    'ack_code',
    'vrms',
    'irms',
    'pwr',
    'pf',
    'on_ctrl',
    'off_ctrl',
    'dim_ctrl',
    'ctrl_mode',
    'lamp_ctrl',
    'ac_status',
    'dc_status',
    'msg_id',
    'siv',
    'hdop',
    'gps_timefix',
    'zcd',
    'vsensor',
    'auto_profile',
    'queue_msg',
  ]) {
    assert.notEqual(row[field], undefined, `${field} must be stored`);
  }
  assert.deepEqual(row.raw_payload, raw);
});

test('same-timestamp SELMOS defaults cannot overwrite a canonical fault snapshot', () => {
  const refreshTime = new Date('2026-08-03T02:13:04.000Z');
  const stored = {
    node_id: 'A2AA',
    status: 'faulty',
    dim: 100,
    active_power: 4.3,
    refresh_time: refreshTime,
    raw_source: 'raw_status_history',
  };
  const incoming = {
    node_id: 'A2AA',
    status: 'off',
    dim: 0,
    active_power: 0,
    refresh_time: refreshTime,
  };

  const selected = selectCanonicalSelmosLatestRows([incoming], [stored]);
  assert.deepEqual(selected.rowsToWrite, []);
  assert.equal(selected.canonicalRows[0], stored);
});

test('a strictly newer SELMOS timestamp replaces the canonical snapshot', () => {
  const stored = {
    node_id: 'A2AA',
    status: 'faulty',
    refresh_time: new Date('2026-08-03T02:13:04.000Z'),
  };
  const incoming = {
    node_id: 'A2AA',
    status: 'off',
    refresh_time: new Date('2026-08-03T02:13:05.000Z'),
  };

  const selected = selectCanonicalSelmosLatestRows([incoming], [stored]);
  assert.deepEqual(selected.rowsToWrite, [incoming]);
  assert.equal(selected.canonicalRows[0], incoming);
});

test('new 22-field telemetry produces the operational snapshot used by the live map', () => {
  const syncedAt = new Date('2026-08-20T05:20:00.000Z');
  const telemetry = normalizeSelmosRawTelemetry({
    ack_code: 'H1',
    node_id: 'A2AA',
    time_stamp: '2026-08-20 13:19:58.0',
    vrms: 241.2,
    irms: 0.01,
    pwr: 2.4,
    dim_ctrl: 0,
    zcd: 1,
  });
  const columns = rawColumnsFromSelmosTelemetry(telemetry, syncedAt);
  const operational = operationalColumnsFromSelmosTelemetry(telemetry, columns, syncedAt);

  assert.equal(operational.status, 'off');
  assert.equal(operational.active_power, 2.4);
  assert.equal(operational.refresh_time.toISOString(), '2026-08-20T05:19:58.000Z');
  assert.equal(operational.heartbeat_age_seconds, 2);
});

test('incomplete telemetry without lamp-state evidence cannot replace the live snapshot', () => {
  const syncedAt = new Date('2026-08-20T05:20:00.000Z');
  const telemetry = normalizeSelmosRawTelemetry({
    ack_code: 'H1',
    node_id: 'A2AA',
    time_stamp: '2026-08-20 13:19:58.0',
    vrms: 241.2,
    irms: null,
    pwr: null,
  });
  const columns = rawColumnsFromSelmosTelemetry(telemetry, syncedAt);

  assert.equal(operationalColumnsFromSelmosTelemetry(telemetry, columns, syncedAt), null);
});

test('fresh 22-field power evidence updates an old ON snapshot to OFF', () => {
  const stored = {
    node_id: 'A2AA',
    status: 'on',
    active_power: 180,
    refresh_time: new Date('2026-08-20T05:18:00.000Z'),
  };
  const telemetry = normalizeSelmosRawTelemetry({
    ack_code: 'H1',
    node_id: 'A2AA',
    time_stamp: '2026-08-20 13:19:00.0',
    vrms: 241,
    irms: 0.01,
    pwr: 2,
    dim_ctrl: 0,
    zcd: 1,
  });
  const columns = rawColumnsFromSelmosTelemetry(telemetry, new Date('2026-08-20T05:20:00.000Z'));
  const incoming = {
    node_id: 'A2AA',
    ...operationalColumnsFromSelmosTelemetry(
      telemetry,
      columns,
      new Date('2026-08-20T05:20:00.000Z'),
    ),
  };

  const selected = selectCanonicalSelmosLatestRows([incoming], [stored]);
  assert.equal(selected.rowsToWrite[0].status, 'off');
  assert.equal(selected.rowsToWrite[0].active_power, 2);
});
