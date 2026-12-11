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

test('an issue reported by hand keeps the lantern in service and travels on its own fields (6 Nov)', () => {
  const index = buildOpenFieldReportIndex([
    { id: 7, identity_key: 'AA01', node_id: 'AA01', problem_type: 'node_fault' },
    { id: 8, identity_key: 'BB02', node_id: 'BB02', problem_type: 'accident' },
  ]);
  const [issue, outOfService, plain] = applyFieldReportIndex(
    [{ node_id: 'AA01' }, { node_id: 'BB02' }, { node_id: 'CC03' }],
    index,
  );
  assert.equal(issue.field_report_id, null);
  assert.equal(issue.field_report_type, null);
  assert.equal(issue.field_issue_type, 'node_fault');
  assert.equal(issue.field_issue_report_id, 7);
  assert.equal(outOfService.field_report_id, 8);
  assert.equal(outOfService.field_issue_type, null);
  assert.equal(plain.field_issue_type, null);
  assert.equal(plain.field_report_id, null);
});

test('every Device faults and Site issues row can be reported by hand', async () => {
  const { FIELD_REPORT_PROBLEM_TYPES } = await import(
    '../src/controllers/fieldReportController.js'
  );
  const { FIELD_ISSUE_TYPES } = await import('../src/services/fieldIssueTypes.js');
  for (const type of [
    'lantern_fault',
    'node_fault',
    'node_degraded',
    'group_power_loss',
    'supply_loss',
    'late_power_on',
    'under_voltage',
    'over_voltage',
  ]) {
    assert.ok(FIELD_REPORT_PROBLEM_TYPES.includes(type), type);
    assert.ok(FIELD_ISSUE_TYPES[type], type);
  }
  for (const type of ['project', 'accident', 'node_issue', 'decommissioned'])
    assert.ok(FIELD_REPORT_PROBLEM_TYPES.includes(type), type);
});

// "Newly installed" (user, 16 Nov 2026): "Faulty lantern replaced on
// 8/11/2026 2:01am" is recorded closed as replaced at that time, so the
// lantern is Newly Installed from then and stays in service.
test('a newly installed record is saved closed, at the installation time', async () => {
  const { installationReportFields, FIELD_REPORT_PROBLEM_TYPES, MAX_INSTALLATION_AGE_DAYS } =
    await import('../src/controllers/fieldReportController.js');
  assert.ok(FIELD_REPORT_PROBLEM_TYPES.includes('newly_installed'));
  const installedAt = new Date('2026-11-07T18:01:00Z'); // 8 Nov 02:01 MYT
  const nowMs = Date.parse('2026-11-16T01:00:00Z');
  const { fields, error } = installationReportFields({
    installedAt,
    nowMs,
    user: { id: 'u1', display_name: 'Ops' },
    note: 'Faulty lantern replaced',
    replacementNodeId: ' 9a01 ',
  });
  assert.equal(error, undefined);
  assert.equal(fields.status, 'replaced');
  assert.equal(fields.closed_at.getTime(), installedAt.getTime());
  assert.equal(fields.lifecycle_action, 'installed');
  assert.equal(fields.closed_by_name, 'Ops');
  assert.equal(fields.close_note, 'Faulty lantern replaced');
  assert.equal(fields.replacement_node_id, '9A01');
  // Placeholder ids are never a replacement node.
  assert.equal(
    installationReportFields({ installedAt, nowMs, replacementNodeId: 'default' }).fields
      .replacement_node_id,
    null,
  );
  // Older than any Newly Installed period: refused.
  const tooOld = new Date(nowMs - (MAX_INSTALLATION_AGE_DAYS + 1) * 86400000);
  assert.match(installationReportFields({ installedAt: tooOld, nowMs }).error, /180 days/);
});

test('an installation recorded that way makes the lantern Newly Installed from then', async () => {
  const { installationOf } = await import('../src/services/lanternStateService.js');
  const replacedAt = Date.parse('2026-11-07T18:01:00Z');
  // First heard long ago; the replacement is newer, so it wins.
  const state = { first_heard_source: 'baseline', first_heard_at: '2026-09-01T00:00:00Z' };
  const at = (iso) => installationOf(state, null, { nowMs: Date.parse(iso), days: 90, replacedAt });
  assert.deepEqual(at('2026-11-16T01:00:00Z'), {
    installedAt: replacedAt,
    source: 'replaced',
    isNew: true,
  });
  // 90 days later the highlight ends on its own.
  assert.equal(at('2027-02-06T18:02:00Z').isNew, false);
});

/*
 * The report's history (user, 23 Nov 2026: the Field Report timeline). The
 * report row keeps only its latest lifecycle answer; each write also adds one
 * history line, built here and saved with the change.
 */
test('a history line records who did what and only what the action changed', async () => {
  const { fieldReportEventRow } = await import('../src/services/fieldReportEvents.js');
  const at = new Date('2026-11-20T06:30:00.000Z');
  const row = fieldReportEventRow({
    reportId: 12,
    action: 'extended',
    at,
    user: { id: 4, display_name: 'Ops Lead', username: 'ops' },
    note: 'Contractor still on site',
    data: {
      days: 30,
      from_ends_at: new Date('2026-12-02T02:15:00.000Z'),
      to_ends_at: new Date('2027-01-01T02:15:00.000Z'),
      replacement_node_id: null,
    },
  });
  assert.deepEqual(row, {
    report_id: 12,
    action: 'extended',
    at,
    by_id: '4',
    by_name: 'Ops Lead',
    note: 'Contractor still on site',
    data: {
      days: 30,
      from_ends_at: '2026-12-02T02:15:00.000Z',
      to_ends_at: '2027-01-01T02:15:00.000Z',
    },
  });
});

test('a history line without a user, note or data stays empty rather than inventing them', async () => {
  const { fieldReportEventRow } = await import('../src/services/fieldReportEvents.js');
  const row = fieldReportEventRow({ reportId: 3, action: 'shown', at: '2026-11-20T06:30:00Z' });
  assert.equal(row.by_id, null);
  assert.equal(row.by_name, null);
  assert.equal(row.note, null);
  assert.equal(row.data, null);
  assert.equal(row.at.toISOString(), '2026-11-20T06:30:00.000Z');
});

test('an unknown action is refused, so a typo can never write a line the timeline cannot read', async () => {
  const { fieldReportEventRow, FIELD_REPORT_EVENT_ACTIONS } = await import(
    '../src/services/fieldReportEvents.js'
  );
  assert.throws(() => fieldReportEventRow({ reportId: 1, action: 'extend' }), /Unknown/);
  for (const action of ['reported', 'installed', 'extended', 'decommissioned', 'updated']) {
    assert.ok(FIELD_REPORT_EVENT_ACTIONS.includes(action));
  }
  for (const action of ['restored', 'replaced', 'repaired', 'cancelled', 'hidden', 'shown']) {
    assert.ok(FIELD_REPORT_EVENT_ACTIONS.includes(action));
  }
});
