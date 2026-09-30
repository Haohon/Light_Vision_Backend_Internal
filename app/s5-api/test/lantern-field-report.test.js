import test from 'node:test';
import assert from 'node:assert/strict';

import {
  overviewOffReason,
  resolveOverviewLanternStatus,
} from '../src/controllers/analyticsController.js';
import {
  applyFieldReportIndex,
  buildOpenFieldReportIndex,
  fieldReportIdentities,
} from '../src/services/lanternFieldReportService.js';

/*
 * A field report is a problem the crew found on site that the system did not
 * detect. While it is open the lantern is out of service: OFF, with the
 * out_of_service reason, whatever the engine made of its last reading.
 */

// 22:00 and 10:00 MYT on 29 Sept.
const night = Date.parse('2026-09-29T14:00:00.000Z');
const daytime = Date.parse('2026-09-29T02:00:00.000Z');

const openReport = { id: 7, identity_key: 'A61C', node_id: 'A61C', eui64: null, found_at: '2026-09-29T15:40:21.000Z' };

// An R08 "lamp not lighting" latch on a lantern read at 21:55 -- what the map
// would otherwise paint red and count as an active issue.
const latchedLanternFault = {
  lantern_id: 'A61C',
  node_id: 'A61C',
  classification_authority: 'streetlight_rule_engine_v2',
  lifecycle_status: 'ACTIVE',
  active_rule_id: 'R08',
  pwr: 0.4,
  vrms: 236.1,
  last_seen: '2026-09-29T13:55:00.000Z',
};

test('an open report is matched on the node id and stamped on the point', () => {
  const points = [{ ...latchedLanternFault }, { lantern_id: '4FD1', node_id: '4FD1' }];
  applyFieldReportIndex(points, buildOpenFieldReportIndex([openReport]));
  assert.equal(points[0].field_report_id, 7);
  assert.equal(points[1].field_report_id, null);
});

test('lantern_id is never an identity: it repeats across hundreds of lanterns', () => {
  // SELMOS sends lantern_id "DEFAULT" on 1,842 lanterns and "1" on 466. A
  // report must not reach every lantern that happens to share one.
  assert.deepEqual(fieldReportIdentities({ lantern_id: '1', node_id: 'a611' }), ['A611']);
  assert.deepEqual(fieldReportIdentities({ lantern_id: 'default', node_id: 'default' }), []);
  const index = buildOpenFieldReportIndex([{ id: 9, identity_key: 'A611', node_id: 'A611', lantern_id: '1' }]);
  const points = [{ lantern_id: '1', node_id: 'B200' }, { lantern_id: '1', node_id: 'A611' }];
  applyFieldReportIndex(points, index);
  assert.deepEqual(points.map((point) => point.field_report_id), [null, 9]);
});

test('an eui64 matches too, for S3 nodes reported by their EUI', () => {
  const index = buildOpenFieldReportIndex([{ id: 3, identity_key: '00124B0012345678', eui64: '0x00124b0012345678' }]);
  const [point] = applyFieldReportIndex([{ node_id: 'X1', eui64: '00124B0012345678' }], index);
  assert.equal(point.field_report_id, 3);
});

test('an out-of-service lantern is OFF over an active engine fault', () => {
  const point = { ...latchedLanternFault, field_report_id: 7 };
  assert.equal(resolveOverviewLanternStatus(latchedLanternFault, null, night), 'faulty');
  assert.equal(resolveOverviewLanternStatus(point, null, night), 'off');
});

test('an out-of-service lantern is OFF even with no reading at all', () => {
  // A dead node is the one that stops reporting; without the report it
  // would be Offline.
  const silent = { lantern_id: 'A61C', node_id: 'A61C', field_report_id: 7 };
  assert.equal(resolveOverviewLanternStatus({ ...silent, field_report_id: null }, null, night), 'offline');
  assert.equal(resolveOverviewLanternStatus(silent, null, night), 'off');
});

test('its OFF reason is out_of_service, at night and by day', () => {
  const point = { status: 'off', data_freshness: 'STALE', field_report_id: 7 };
  assert.equal(overviewOffReason(point, night), 'out_of_service');
  assert.equal(overviewOffReason(point, daytime), 'out_of_service');
  assert.equal(overviewOffReason({ ...point, field_report_id: null }, daytime), 'scheduled');
});

test('out_of_service outranks a manual override', () => {
  const heldOffByHand = {
    status: 'off',
    data_freshness: 'FRESH',
    expected_state: 'ON',
    control_mode: 1,
    lamp_ctrl: 0,
    vrms: 231.2,
    last_seen: '2026-09-29T13:52:08.000Z',
  };
  assert.equal(overviewOffReason(heldOffByHand, night), 'manual_override');
  assert.equal(overviewOffReason({ ...heldOffByHand, field_report_id: 7 }, night), 'out_of_service');
});
