import test from 'node:test';
import assert from 'node:assert/strict';

import {
  STATUS_SUMMARY_CODES,
  aggregateStatusSummaryRows,
  getActiveStatusWindow,
  getStatusSummaryForAliases,
  makeEmptyStatusSummary,
  normalizeStatusSummaryAck,
} from '../src/services/heartbeatStatusSummaryService.js';

test('uses the active Kuala Lumpur 19:00 to 19:00 window', () => {
  const beforeBoundary = getActiveStatusWindow(new Date('2026-08-03T10:59:59.999Z'));
  assert.equal(new Date(beforeBoundary.startMs).toISOString(), '2026-08-02T11:00:00.000Z');
  assert.equal(new Date(beforeBoundary.endMs).toISOString(), '2026-08-03T11:00:00.000Z');

  const atBoundary = getActiveStatusWindow(new Date('2026-08-03T11:00:00.000Z'));
  assert.equal(new Date(atBoundary.startMs).toISOString(), '2026-08-03T11:00:00.000Z');
  assert.equal(new Date(atBoundary.endMs).toISOString(), '2026-08-04T11:00:00.000Z');
});

test('normalizes canonical, hexadecimal, and decimal H/E/NO status codes', () => {
  const cases = {
    H1: 'H1',
    '0x21': 'H2',
    40: 'H3',
    '0x41': 'H4',
    48: 'E1',
    49: 'E2',
    '0x32': 'E3',
    33: 'E4',
    '0x50': 'NO1',
    50: 'NO1',
    80: 'NO1',
    '0x51': 'NO2',
    51: 'NO2',
    81: 'NO2',
    '0x52': 'NO3',
    52: 'NO3',
    82: 'NO3',
  };

  for (const [input, expected] of Object.entries(cases)) {
    assert.equal(normalizeStatusSummaryAck(input), expected, input);
  }

  assert.equal(normalizeStatusSummaryAck('unsupported'), null);
  assert.equal(normalizeStatusSummaryAck('offline'), null);
});

test('aggregates all H/E/NO rows and ignores unsupported statuses', () => {
  const window = getActiveStatusWindow(new Date('2026-08-03T10:00:00.000Z'));
  const summaries = aggregateStatusSummaryRows(
    [
      { node_id: ' node-a ', ack_code: 'H1', received_count: 2 },
      { node_id: 'NODE-A', ack_code: '0x30', received_count: 3 },
      { node_id: 'node-a', ack_code: 'NO1', received_count: 4 },
      { node_id: 'node-a', ack_code: '81', received_count: 5 },
      { node_id: 'node-a', ack_code: '0x52', received_count: 6 },
      { node_id: 'node-a', ack_code: 'invalid', received_count: 99 },
    ],
    window.startMs,
  );

  assert.deepEqual(summaries.get('NODE-A'), {
    ...makeEmptyStatusSummary(window.startMs),
    H1: 2,
    E1: 3,
    NO1: 4,
    NO2: 5,
    NO3: 6,
  });
});

test('merges unique EUI64 and node-id aliases without double-counting repeated aliases', () => {
  const window = getActiveStatusWindow(new Date('2026-08-03T10:00:00.000Z'));
  const summaries = aggregateStatusSummaryRows(
    [
      { node_id: 'EUI-A', ack_code: 'NO1', received_count: 2 },
      { node_id: 'NODE-A', ack_code: 'NO3', received_count: 3 },
    ],
    window.startMs,
  );

  const summary = getStatusSummaryForAliases({ summaries, window }, 'eui-a', 'EUI-A', 'node-a');

  assert.equal(summary.NO1, 2);
  assert.equal(summary.NO3, 3);
  assert.equal(
    STATUS_SUMMARY_CODES.reduce((total, code) => total + summary[code], 0),
    5,
  );
});

test('returns complete zeros for a valid empty window and null when aggregation is unavailable', () => {
  const window = getActiveStatusWindow(new Date('2026-08-03T10:00:00.000Z'));
  const empty = getStatusSummaryForAliases({ summaries: new Map(), window }, 'NODE-A');

  for (const code of STATUS_SUMMARY_CODES) assert.equal(empty[code], 0);
  assert.match(empty.window_label, /19:00/);
  assert.equal(getStatusSummaryForAliases(null, 'NODE-A'), null);
});
