import test from 'node:test';
import assert from 'node:assert/strict';

import {
  overviewOffReason,
  resolveOverviewLanternStatus,
} from '../src/controllers/analyticsController.js';
import {
  applyFieldReportIndex,
  buildOpenFieldReportIndex,
  chooseLifecyclePeriod,
  extendedLifecycleEnd,
  fieldReportIdentities,
  isFieldReportReviewDue,
  lifecycleEndFor,
} from '../src/services/lanternFieldReportService.js';
import {
  LIFECYCLE_PERIODS,
  REVIEWED_REPORT_TYPES,
  currentPeriodDays,
  validatePeriodDays,
} from '../src/services/assetLifecycleSettingsService.js';

/*
 * A field report is a problem the crew found on site that the system did not
 * detect. While it is open the lantern is out of service: OFF, with the
 * out_of_service reason, whatever the engine made of its last reading.
 */

// 22:00 and 10:00 MYT on 29 Sept.
const night = Date.parse('2026-09-29T14:00:00.000Z');
const daytime = Date.parse('2026-09-29T02:00:00.000Z');

const openReport = {
  id: 7,
  identity_key: 'A61C',
  node_id: 'A61C',
  eui64: null,
  found_at: '2026-09-29T15:40:21.000Z',
};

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

test('the report type rides with the id: it decides the lifecycle row the lantern is listed under', () => {
  const removed = { ...openReport, id: 8, problem_type: 'accident' };
  const [point, other] = applyFieldReportIndex(
    [
      { node_id: 'A61C', eui64: 'A61C' },
      { node_id: 'C861', eui64: 'C861' },
    ],
    buildOpenFieldReportIndex([removed]),
  );
  assert.equal(point.field_report_id, 8);
  assert.equal(point.field_report_type, 'accident');
  assert.equal(other.field_report_type, null);
  // A report from before types existed is the operators' Project / construction.
  const [legacy] = applyFieldReportIndex(
    [{ node_id: 'A61C' }],
    buildOpenFieldReportIndex([{ ...openReport, problem_type: null }]),
  );
  assert.equal(legacy.field_report_type, 'node_issue');
});

test('lantern_id is never an identity: it repeats across hundreds of lanterns', () => {
  // SELMOS sends lantern_id "DEFAULT" on 1,842 lanterns and "1" on 466. A
  // report must not reach every lantern that happens to share one.
  assert.deepEqual(fieldReportIdentities({ lantern_id: '1', node_id: 'a611' }), ['A611']);
  assert.deepEqual(fieldReportIdentities({ lantern_id: 'default', node_id: 'default' }), []);
  const index = buildOpenFieldReportIndex([
    { id: 9, identity_key: 'A611', node_id: 'A611', lantern_id: '1' },
  ]);
  const points = [
    { lantern_id: '1', node_id: 'B200' },
    { lantern_id: '1', node_id: 'A611' },
  ];
  applyFieldReportIndex(points, index);
  assert.deepEqual(
    points.map((point) => point.field_report_id),
    [null, 9],
  );
});

test('an eui64 matches too, for S3 nodes reported by their EUI', () => {
  const index = buildOpenFieldReportIndex([
    { id: 3, identity_key: '00124B0012345678', eui64: '0x00124b0012345678' },
  ]);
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
  assert.equal(
    resolveOverviewLanternStatus({ ...silent, field_report_id: null }, null, night),
    'offline',
  );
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
  assert.equal(
    overviewOffReason({ ...heldOffByHand, field_report_id: 7 }, night),
    'out_of_service',
  );
});

/*
| Project / construction / accident run for a lifecycle period (user,
| 2026-10-15). At its end the lantern stays out of service as it is and the
| operator is asked to extend it or decommission the lantern.
*/
const DAY = 24 * 60 * 60 * 1000;

test('the lifecycle table: Project / Construction 90 days and Accident pole 30, then review; decommissioned never expires', () => {
  assert.deepEqual(REVIEWED_REPORT_TYPES, ['project', 'accident']);
  assert.equal(currentPeriodDays('project'), 90);
  assert.equal(currentPeriodDays('accident'), 30);
  assert.equal(currentPeriodDays('newly_installed'), 90);
  assert.equal(LIFECYCLE_PERIODS.decommissioned, undefined, 'permanent, no period');
  assert.equal(
    lifecycleEndFor('2026-10-01T02:00:00.000Z', 30).toISOString(),
    '2026-10-31T02:00:00.000Z',
  );
  assert.ok(validatePeriodDays('accident', 6).error);
  assert.ok(validatePeriodDays('project', 366).error);
  assert.deepEqual(validatePeriodDays('project', 120), { days: 120 });
  assert.equal(LIFECYCLE_PERIODS.newly_installed.min, 30);
});

test('the operator assigns a start date and a duration or an expiry date; the default otherwise', () => {
  const foundAt = '2026-10-01T02:00:00.000Z';
  const range = { foundAt, defaultDays: 90, min: 7, max: 365 };
  assert.deepEqual(chooseLifecyclePeriod(range), {
    days: 90,
    endsAt: new Date('2026-12-30T02:00:00.000Z'),
  });
  assert.deepEqual(chooseLifecyclePeriod({ ...range, days: 45 }), {
    days: 45,
    endsAt: new Date('2026-11-15T02:00:00.000Z'),
  });
  // An expiry date wins over a duration, and gives its own day count.
  const byDate = chooseLifecyclePeriod({ ...range, days: 45, endsAt: '2026-11-30T15:59:59.000Z' });
  assert.equal(byDate.days, 61);
  assert.equal(byDate.endsAt.toISOString(), '2026-11-30T15:59:59.000Z');
  assert.ok(
    chooseLifecyclePeriod({ ...range, endsAt: '2026-09-30T00:00:00.000Z' }).error,
    'before the start',
  );
  assert.ok(
    chooseLifecyclePeriod({ ...range, endsAt: '2026-10-03T00:00:00.000Z' }).error,
    'shorter than 7 days',
  );
  assert.ok(chooseLifecyclePeriod({ ...range, days: 400 }).error);
  assert.ok(chooseLifecyclePeriod({ ...range, days: 10.5 }).error);
});

test('a report is due for review once its period has ended, and only while it is open', () => {
  const report = { status: 'open', lifecycle_ends_at: '2026-10-31T02:00:00.000Z' };
  const ends = Date.parse(report.lifecycle_ends_at);
  assert.equal(isFieldReportReviewDue(report, ends - 1), false);
  assert.equal(isFieldReportReviewDue(report, ends), true);
  assert.equal(isFieldReportReviewDue({ ...report, status: 'repaired' }, ends + DAY), false);
  assert.equal(
    isFieldReportReviewDue({ status: 'open', lifecycle_ends_at: null }, ends + DAY),
    false,
    'no period, never due',
  );
});

test('the review rides on the point; the marker type does not change', () => {
  const now = Date.parse('2026-11-02T00:00:00.000Z');
  const index = buildOpenFieldReportIndex([
    { ...openReport, problem_type: 'accident', lifecycle_ends_at: '2026-10-31T02:00:00.000Z' },
  ]);
  const [point] = applyFieldReportIndex([{ node_id: 'A61C' }], index, now);
  assert.equal(point.field_report_type, 'accident');
  assert.equal(point.field_report_review_due, true);
  const [other] = applyFieldReportIndex([{ node_id: 'B000' }], index, now);
  assert.equal(other.field_report_review_due, false);
});

test('an extension runs on from the end of the period, or from today once it has passed', () => {
  const report = { lifecycle_ends_at: '2026-10-31T02:00:00.000Z' };
  const before = Date.parse('2026-10-20T00:00:00.000Z');
  assert.equal(extendedLifecycleEnd(report, 30, before).toISOString(), '2026-11-30T02:00:00.000Z');
  const after = Date.parse('2026-11-10T00:00:00.000Z');
  assert.equal(extendedLifecycleEnd(report, 30, after).toISOString(), '2026-12-10T00:00:00.000Z');
});

test('a decommissioned lantern hidden from the map is flagged on its point; no other report can be', () => {
  const index = buildOpenFieldReportIndex([
    {
      ...openReport,
      id: 21,
      node_id: 'D001',
      identity_key: 'D001',
      problem_type: 'decommissioned',
      hidden_from_map: true,
    },
    {
      ...openReport,
      id: 22,
      node_id: 'D002',
      identity_key: 'D002',
      problem_type: 'decommissioned',
      hidden_from_map: false,
    },
    {
      ...openReport,
      id: 23,
      node_id: 'P001',
      identity_key: 'P001',
      problem_type: 'project',
      hidden_from_map: true,
    },
  ]);
  const points = applyFieldReportIndex(
    [{ node_id: 'D001' }, { node_id: 'D002' }, { node_id: 'P001' }, { node_id: 'X' }],
    index,
  );
  assert.deepEqual(
    points.map((point) => point.field_report_hidden),
    [true, false, false, false],
  );
});
