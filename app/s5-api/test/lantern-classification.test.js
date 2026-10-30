import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../src/config/db.js';

import {
  classifyLanternVisualizationRow,
  isExpectedLanternOn,
  isOverviewIssuePoint,
  isOverviewSnapshotFresh,
  lanternDataFreshness,
  __overviewCacheTestHooks,
  overviewSnapshotCacheKey,
  overviewStatusCountBucket,
  overviewStatusForFeature,
  hasCrossedMorningReset,
  isPastOperatingWindowReset,
  resolveOverviewLanternStatus,
  sumOverviewIssueCounts,
  OVERVIEW_ISSUE_STATUS_BUCKETS,
} from '../src/controllers/analyticsController.js';
import { invalidateLanternOverviewSnapshots } from '../src/services/lanternOverviewRevisionService.js';

const {
  primeOverviewSnapshotForTest,
  beginOverviewSnapshotBuildForTest,
  getCachedOverviewSnapshotForTest,
  failOverviewSnapshotBuildForTest,
  clearOverviewSnapshotForTest,
} = __overviewCacheTestHooks;
import { operationalColumnsFromSelmosTelemetry } from '../src/services/selmosSyncService.js';
import {
  classifySelmosOperationalState,
  hasLanternLoadFault,
} from '../src/services/selmosService.js';
import {
  nextSelmosBlackoutTransition,
  nextSelmosFaultTransition,
  selmosDeviceAlertKey,
} from '../src/services/selmosIncidentService.js';
import { isWithinBlackoutActiveWindow } from '../src/services/blackoutClassifier.js';

after(async () => {
  await sequelize.close();
});

test('null expected PWM falls back to the Malaysia operating window', () => {
  const row = { lantern_expected_pwm: null };
  assert.equal(isExpectedLanternOn(row, new Date('2026-07-22T14:44:00.000Z')), true);
  assert.equal(isExpectedLanternOn(row, new Date('2026-07-22T04:00:00.000Z')), false);
});

test('explicit expected PWM still overrides the fallback window', () => {
  assert.equal(
    isExpectedLanternOn({ lantern_expected_pwm: 0 }, new Date('2026-07-22T14:44:00.000Z')),
    false,
  );
  assert.equal(
    isExpectedLanternOn({ lantern_expected_pwm: 100 }, new Date('2026-07-22T04:00:00.000Z')),
    true,
  );
});

test('Light Vision connectivity remains online through one hour and is offline after it', () => {
  const reference = new Date('2026-08-20T00:00:00.000Z');
  const atThreshold = classifyLanternVisualizationRow(
    {
      has_lantern_data: true,
      reported_time: '2026-08-19T23:00:00.000Z',
      pwr: 0,
    },
    reference,
  );
  const overThreshold = classifyLanternVisualizationRow(
    {
      has_lantern_data: true,
      reported_time: '2026-08-19T22:59:59.000Z',
      pwr: 0,
    },
    reference,
  );
  assert.equal(atThreshold.online, true);
  assert.equal(overThreshold.online, false);

  const selmosAtThreshold = classifySelmosOperationalState(
    {
      refresh_time: '2026-08-19T23:00:00.000Z',
      voltage: 230,
      current: 0,
      active_power: 0,
      dim: 0,
      final_status: 'off',
    },
    reference.getTime(),
  );
  const selmosOverThreshold = classifySelmosOperationalState(
    {
      refresh_time: '2026-08-19T22:59:59.000Z',
      voltage: 230,
      current: 0,
      active_power: 0,
      dim: 0,
      final_status: 'off',
    },
    reference.getTime(),
  );
  assert.equal(selmosAtThreshold.controller_status, 'online');
  assert.equal(selmosOverThreshold.controller_status, 'stale');
});

test('null expected PWM at night keeps a powered lantern out of day-burning', () => {
  const referenceDate = new Date('2026-07-22T14:44:00.000Z');
  const state = classifyLanternVisualizationRow(
    {
      has_lantern_data: true,
      lantern_expected_pwm: null,
      pwr: 191,
      reported_time: referenceDate.toISOString(),
    },
    referenceDate,
  );
  assert.equal(state.expectedOn, true);
  assert.equal(state.actualOn, true);
  assert.equal(state.dayBurning, false);
});

// Until 23 Oct the overview re-judged a day burner from the raw reading on a
// copy of the R04 row. A day burner is now the rule engine's R04 alone.
test('a row the engine has not judged is never a day burner, even lit at midday', () => {
  const referenceDate = new Date('2026-07-22T04:00:00.000Z');
  const state = classifyLanternVisualizationRow(
    {
      has_lantern_data: true,
      lantern_expected_pwm: null,
      pwr: 191,
      vrms: 230,
      irms: 0.2,
      zcd: 1,
      off_ctrl: 0,
      effective_command: 'OFF',
      reported_time: referenceDate.toISOString(),
    },
    referenceDate,
  );
  assert.equal(state.expectedOn, false);
  assert.equal(state.actualOn, true);
  assert.equal(state.dayBurning, false);
});

test('an OFF timetable does not mark a powered lantern as day-burning outside the R04 window', () => {
  const referenceDate = new Date('2026-07-22T14:44:00.000Z');
  const state = classifyLanternVisualizationRow(
    {
      has_lantern_data: true,
      lantern_expected_pwm: 0,
      pwr: 191,
      reported_time: referenceDate.toISOString(),
    },
    referenceDate,
  );
  assert.equal(state.expectedOn, false);
  assert.equal(state.actualOn, true);
  assert.equal(state.dayBurning, false);
});

test('live overview never promotes a legacy SELMOS load heuristic to lantern fault', () => {
  assert.equal(
    overviewStatusForFeature({
      current_state: 'faulty',
      health_status: 'FAULTY',
      fault_code: 'LANTERN_LOW_LOAD_AT_FULL_DIM',
      is_faulty: true,
      is_online: true,
      pwr: 3.2,
    }),
    'off',
  );
});

test('live overview shows active V2 R08/R09 as lantern faults and never promotes legacy candidates', () => {
  for (const activeRuleId of ['R08', 'R09']) {
    assert.equal(
      overviewStatusForFeature({
        classification_authority: 'streetlight_rule_engine_v2',
        lifecycle_status: 'ACTIVE',
        active_rule_id: activeRuleId,
        is_online: true,
      }),
      'faulty',
    );
  }
  // A candidate is not a fault: the lantern shows its measured lamp state
  // (an 'unknown' bucket used to be drawn as OFF anyway).
  assert.equal(
    overviewStatusForFeature({
      classification_authority: 'streetlight_rule_engine_v2',
      lifecycle_status: 'CANDIDATE',
      candidate_rule_id: 'R08',
      is_online: true,
      lamp_state: 'off',
    }),
    'off',
  );
});

test('live overview maps every confirmed V2 rule to its documented category', () => {
  const expected = {
    R04: 'day_burning',
    R05: 'sensor_fault',
    R06: 'node_fault',
    R07: 'sensor_fault',
    R08: 'faulty',
    R09: 'faulty',
    // R10 is absent: under-voltage is a warning, so it produces no fault
    // status of its own. Its own case is asserted below.
    R11: 'supply_fault',
    R12: 'power_loss',
    R13: 'blackout',
    R14: 'asset_fault',
    R15: 'supply_fault',
  };
  for (const [activeRuleId, status] of Object.entries(expected)) {
    assert.equal(
      overviewStatusForFeature({
        classification_authority: 'streetlight_rule_engine_v2',
        lifecycle_status: 'ACTIVE',
        active_rule_id: activeRuleId,
        is_online: true,
      }),
      status,
      activeRuleId,
    );
  }
});

test('a latched R12 is not presented as CRITICAL while the lantern is expected OFF', () => {
  // The engine stops asserting R12 outside the lit window, but a fault
  // latched before that -- or on a node that has since gone quiet and so can
  // never clear it -- must not keep reading CRITICAL either. Node 8EDA
  // latched R12 at 07:12 and was still CRITICAL at 15:23 with its timetable
  // showing EXPECTED 0%.
  const latched = (expected) =>
    overviewStatusForFeature({
      classification_authority: 'streetlight_rule_engine_v2',
      lifecycle_status: 'ACTIVE',
      active_rule_id: 'R12',
      expected_lantern_on: expected,
      vrms: 0,
      irms: 0.016,
      pwr: 0,
    });

  assert.equal(latched(false), 'off', 'expected OFF: the scheduled switch-off');
  assert.equal(latched(true), 'power_loss', 'expected ON: a real outage');

  // The point payload carries the same value under `expected_on`.
  assert.equal(
    overviewStatusForFeature({
      classification_authority: 'streetlight_rule_engine_v2',
      lifecycle_status: 'ACTIVE',
      active_rule_id: 'R12',
      expected_on: false,
      pwr: 0,
    }),
    'off',
  );

  // Only R12 is gated this way -- every other fault stands whatever the
  // timetable says, because none of them is a scheduled condition.
  for (const [ruleId, status] of [
    ['R08', 'faulty'],
    ['R11', 'supply_fault'],
    ['R13', 'blackout'],
  ]) {
    assert.equal(
      overviewStatusForFeature({
        classification_authority: 'streetlight_rule_engine_v2',
        lifecycle_status: 'ACTIVE',
        active_rule_id: ruleId,
        expected_lantern_on: false,
      }),
      status,
      ruleId,
    );
  }
});

test('R10 under-voltage is a warning, so the lantern keeps its own lit state', () => {
  // A lantern on a sagging supply is still lit and still lighting the street.
  // Reporting it as a supply fault painted 894 lit lanterns red and put them
  // in Active Issues -- 17% of every issue on the map. Detection is
  // unchanged; what it is called and counted as is not.
  const underVoltage = (extra) =>
    overviewStatusForFeature({
      classification_authority: 'streetlight_rule_engine_v2',
      lifecycle_status: 'ACTIVE',
      active_rule_id: 'R10',
      is_online: true,
      ...extra,
    });

  // Drawing a real lamp load on a low supply: still ON.
  assert.equal(underVoltage({ pwr: 172.1, vrms: 173.71, expected_lantern_on: true }), 'on');
  // Below the 10 W boundary: OFF, like any other unlit lantern.
  assert.equal(underVoltage({ pwr: 0 }), 'off');
  // Never a fault bucket, so never counted as an issue.
  for (const status of ['on', 'off', 'dim']) {
    assert.equal(OVERVIEW_ISSUE_STATUS_BUCKETS.includes(overviewStatusCountBucket(status)), false);
  }

  // A real fault firing on the same lantern still wins -- that is the
  // dispatchable condition, and R10's lower priority is what orders them.
  assert.equal(
    overviewStatusForFeature({
      classification_authority: 'streetlight_rule_engine_v2',
      lifecycle_status: 'ACTIVE',
      active_rule_id: 'R12',
      is_online: true,
    }),
    'power_loss',
  );
});

// Since 23 Oct the engine's day burner is shown as the engine has it: one
// reading raises it and one clears it, and the overview no longer re-checks
// it against its own copy of the R04 row ("one lamp band, no rule copies").
test("live overview shows an active R04 as the engine's day burner", () => {
  const healthy = {
    classification_authority: 'streetlight_rule_engine_v2',
    lifecycle_status: 'ACTIVE',
    active_rule_id: 'R04',
    effective_command: 'OFF',
    pwr: 40,
    vrms: 230,
    irms: 0.2,
    zcd: 1,
    off_ctrl: 1,
    reported_time: '2026-08-13T02:00:01.000Z',
    is_online: true,
  };
  assert.equal(overviewStatusForFeature(healthy), 'day_burning');
  assert.equal(overviewStatusForFeature({ ...healthy, off_ctrl: 0 }), 'day_burning');
  assert.equal(overviewStatusForFeature({ ...healthy, pwr: 0 }), 'day_burning');
});

test('live overview accepts normal ON, DIM and OFF only from NORMAL V2 rules', () => {
  for (const [ruleId, status] of [
    ['R01', 'off'],
    ['R02', 'on'],
    ['R03', 'dim'],
  ]) {
    assert.equal(
      overviewStatusForFeature({
        classification_authority: 'streetlight_rule_engine_v2',
        lifecycle_status: 'NORMAL',
        rule_id: ruleId,
        is_online: true,
      }),
      status,
    );
  }
  // Without a rule the measured lamp state is reported.
  assert.equal(
    overviewStatusForFeature({
      classification_authority: 'streetlight_rule_engine_v2',
      lifecycle_status: 'NORMAL',
      lamp_state: 'on',
      is_online: true,
    }),
    'on',
  );
});

test('live overview corrects stale NORMAL rules from the latest direct power', () => {
  assert.equal(
    overviewStatusForFeature({
      classification_authority: 'streetlight_rule_engine_v2',
      lifecycle_status: 'NORMAL',
      rule_id: 'R02',
      effective_command: 'ON',
      pwr: 0,
      is_online: true,
    }),
    'off',
  );
  assert.equal(
    overviewStatusForFeature({
      classification_authority: 'streetlight_rule_engine_v2',
      lifecycle_status: 'NORMAL',
      rule_id: 'R01',
      effective_command: 'ON',
      pwr: 42,
      is_online: true,
    }),
    'on',
  );
  assert.equal(
    overviewStatusForFeature({
      classification_authority: 'streetlight_rule_engine_v2',
      lifecycle_status: 'NORMAL',
      rule_id: 'R03',
      effective_command: 'DIM',
      pwr: 24,
      is_online: true,
    }),
    'dim',
  );
  assert.equal(
    overviewStatusForFeature({
      classification_authority: 'streetlight_rule_engine_v2',
      lifecycle_status: 'NORMAL',
      rule_id: 'R01',
      effective_command: 'OFF',
      pwr: 24,
      vrms: 230,
      irms: 0.2,
      zcd: 1,
      off_ctrl: 0,
      reported_time: '2026-08-13T02:00:01.000Z',
      is_online: true,
    }),
    'on',
    "lit by its reading; a day burner is the engine's R04 alone (23 Oct)",
  );
});

test('a committed live update changes the overview cache namespace immediately', () => {
  // Filters narrower than a parliament stay on the strict, revision-keyed
  // path: they are not warmed, not on the parliament-click path, and cheap
  // enough to rebuild on demand.
  const before = overviewSnapshotCacheKey({ parlimen: 'SEPUTEH', group_id: 'SP_SJRB' });
  invalidateLanternOverviewSnapshots();
  const after = overviewSnapshotCacheKey({ parlimen: 'SEPUTEH', group_id: 'SP_SJRB' });
  assert.notEqual(after, before);
});

test('the click path is not invalidated by every revision bump', () => {
  // A parliament rebuild costs 1.4-6s here, so one warm cycle over all
  // eleven runs ~50s against a ~60s revision cadence -- keying them on the
  // revision meant the cron could never get ahead of it and a click
  // regularly waited on a cold rebuild, showing only issue-scoped points
  // meanwhile. These slots age out on their TTL instead, exactly like the
  // unscoped view, and withFreshOverviewOverlay re-resolves status,
  // freshness and every counter per response regardless.
  for (const query of [{}, { parlimen: 'SEPUTEH' }, { parlimen: 'Parlimen Cheras' }]) {
    const before = overviewSnapshotCacheKey(query);
    invalidateLanternOverviewSnapshots();
    assert.equal(
      overviewSnapshotCacheKey(query),
      before,
      `${JSON.stringify(query)} should survive a revision bump`,
    );
  }
});

test('C98D contradictory daytime evidence remains V2 unclassified, not ON or Day Burner', () => {
  assert.equal(
    overviewStatusForFeature({
      classification_authority: 'streetlight_rule_engine_v2',
      lifecycle_status: 'UNKNOWN',
      classification_status: 'HELD',
      effective_command: 'OFF',
      lamp_ctrl: 0,
      pwr: 10.8,
      irms: 0.052,
      vrms: 252.37,
      zcd: 1,
      is_online: true,
    }),
    'unknown',
  );
});

// Raw power below the engine's lamp band (engineLampBand.js, lit from 15 W
// since 23 Oct) overrides an ON label. An OFF label stands even with power on
// the line: the provider's normaliser judged it on a 30 W load threshold
// corroborated by current, stronger evidence than the power alone.
test('raw power below the lamp band overrides an ON label; an OFF label stands', () => {
  for (const pwr of [11.2, 3.2]) {
    assert.equal(
      overviewStatusForFeature({ is_online: true, lamp_state: 'on', current_state: 'on', pwr }),
      'off',
      `${pwr} W`,
    );
  }
  assert.equal(
    overviewStatusForFeature({
      is_online: true,
      lamp_state: 'off',
      current_state: 'off',
      pwr: 31.2,
    }),
    'off',
  );
  assert.equal(overviewStatusForFeature({ is_online: true, pwr: 31.2 }), 'on');
});

test('SELMOS OFF at full dim and low power is a lantern fault', () => {
  assert.equal(hasLanternLoadFault({ final_status: 'off', dim: 100, active_power: 3.2 }), true);
  assert.equal(hasLanternLoadFault({ final_status: 'fault', dim: 100, active_power: 3.2 }), true);
  assert.equal(hasLanternLoadFault({ final_status: 'off', dim: 0, active_power: 3.2 }), false);
  assert.equal(hasLanternLoadFault({ final_status: 'off', dim: 100, active_power: 35 }), false);
});

// Every detector raises on 1 reading and clears on 1 (2026-10-02).
test('SELMOS fault lifecycle activates on the first reading and ignores a duplicate', () => {
  const first = nextSelmosFaultTransition(
    {},
    {
      status: 'faulty',
      refresh_time: '2026-07-22T14:00:00.000Z',
    },
  );
  assert.equal(first.active_code, 'LF-SELMOS');
  assert.equal(first.action, 'activated');

  const withTimestamp = { ...first, last_heartbeat_ts_ms: Date.parse('2026-07-22T14:00:00.000Z') };
  const duplicate = nextSelmosFaultTransition(withTimestamp, {
    status: 'faulty',
    refresh_time: '2026-07-22T14:00:00.000Z',
  });
  assert.equal(duplicate.action, 'held');
});

test('SELMOS fault lifecycle resolves on the first normal reading', () => {
  const state = nextSelmosFaultTransition(
    { active_code: 'LF-SELMOS', status: 'ACTIVE', normal_count: 0 },
    {
      status: 'on',
      refresh_time: '2026-07-22T14:15:00.000Z',
    },
  );
  assert.equal(state.active_code, null);
  assert.equal(state.action, 'resolved');
});

test('SELMOS alert key is stable for a device and fault type', () => {
  const row = { parliament: 'Parlimen Seputeh', node_id: '7C6E' };
  const rule = { type: 'lantern_fault' };
  assert.equal(selmosDeviceAlertKey(row, rule), selmosDeviceAlertKey(row, rule));
  assert.equal(selmosDeviceAlertKey(row, rule).endsWith(':LANTERN-FAULT'), true);
});

test('blackout activity uses the configured one-hour telemetry window', () => {
  const now = new Date('2026-08-03T02:00:00.000Z');
  assert.equal(isWithinBlackoutActiveWindow('2026-08-03T01:00:00.001Z', now), true);
  assert.equal(isWithinBlackoutActiveWindow('2026-08-03T01:00:00.000Z', now), false);
  assert.equal(isWithinBlackoutActiveWindow('2026-08-03T02:00:00.001Z', now), false);
});

test('a qualifying SELMOS bulk snapshot activates its blackout group immediately, one clear snapshot resolves it', () => {
  let transition = { status: 'RESOLVED', activation_count: 0 };
  transition = nextSelmosBlackoutTransition(transition, { total: 11, affected: 9 });
  assert.equal(transition.status, 'ACTIVE');
  assert.equal(transition.action, 'activated');
  assert.equal(transition.affected_count, 9);
  assert.equal(transition.denominator_count, 11);
  const cleared = nextSelmosBlackoutTransition(transition, { total: 11, affected: 1 });
  assert.equal(cleared.status, 'RESOLVED');
  assert.equal(cleared.action, 'resolved');
});

test('a SELMOS group below the 75 percent threshold is not activated', () => {
  const transition = nextSelmosBlackoutTransition(
    { status: 'RESOLVED', activation_count: 0 },
    { total: 11, affected: 8 },
  );
  assert.equal(transition.status, 'RESOLVED');
  assert.notEqual(transition.action, 'activated');
});

// Pinned inside the operating window. Retention now has two bounds, not one:
// the 48h age cap below, and the morning reset -- past 09:00 Malaysia a
// retained lit state reads OFF (see 'the morning reset...' further down).
// Left on the wall clock these cases would pass at night and fail by day.
const NIGHT_MYT = Date.UTC(2026, 8, 10, 15, 5, 0); // 23:05 Malaysia time
const MORNING_MYT = Date.UTC(2026, 8, 11, 3, 14, 0); // 11:14 Malaysia time

test('a stale controller keeps the lantern state it last reported', () => {
  // State and freshness are two independent facts. A controller we cannot
  // reach has not told us the lamp changed, so the latched fault and the last
  // observed ON/OFF both survive; how current the reading is travels
  // separately as lanternDataFreshness. The old rule ("stale heartbeat shall
  // be offline") rewrote all of these to offline, which is what made a lit
  // lantern that missed an hour of heartbeats read as switched off and a
  // standing fault vanish from the map.
  assert.equal(
    resolveOverviewLanternStatus(
      {
        classification_authority: 'streetlight_rule_engine_v2',
        lifecycle_status: 'ACTIVE',
        active_rule_id: 'R11',
        controller_status: 'stale',
        latest_update_at: new Date(NIGHT_MYT - 3 * 60 * 60 * 1000).toISOString(),
      },
      'stale',
      NIGHT_MYT,
    ),
    'supply_fault',
  );

  assert.equal(
    resolveOverviewLanternStatus(
      {
        classification_authority: 'streetlight_rule_engine_v2',
        lifecycle_status: 'ACTIVE',
        active_rule_id: 'R08',
        latest_update_at: new Date(NIGHT_MYT - 3 * 60 * 60 * 1000).toISOString(),
      },
      'offline',
      NIGHT_MYT,
    ),
    'faulty',
  );

  // A V2-classified lantern with no latched fault keeps its last normal state
  // rather than being folded into the offline bucket.
  assert.equal(
    resolveOverviewLanternStatus(
      {
        classification_authority: 'streetlight_rule_engine_v2',
        lifecycle_status: 'NORMAL',
        active_rule_id: null,
        rule_id: 'R02',
        latest_update_at: new Date(NIGHT_MYT - 3 * 60 * 60 * 1000).toISOString(),
      },
      'stale',
      NIGHT_MYT,
    ),
    'on',
  );

  // Legacy (non-V2) records follow the same rule.
  assert.equal(
    resolveOverviewLanternStatus(
      {
        is_online: false,
        current_state: 'on',
        latest_update_at: new Date(NIGHT_MYT - 3 * 60 * 60 * 1000).toISOString(),
      },
      'stale',
      NIGHT_MYT,
    ),
    'on',
  );

  // Only a lantern with nothing to retain -- never reported, no reading, no
  // decision -- is genuinely Offline.
  assert.equal(resolveOverviewLanternStatus({}, 'stale', NIGHT_MYT), 'offline');
  assert.equal(
    resolveOverviewLanternStatus({ current_state: 'offline' }, 'missing', NIGHT_MYT),
    'offline',
  );

  // ...and so is one whose only reading predates the retention window. An
  // 18-month-old reading is dead inventory, not a lit street, and counting it
  // as ON is exactly what put lanterns in the city rollup that the group
  // drill-down (which applies the same 48h bound) had already aged out.
  assert.equal(
    resolveOverviewLanternStatus(
      {
        classification_authority: 'streetlight_rule_engine_v2',
        lifecycle_status: 'NORMAL',
        rule_id: 'R02',
        latest_update_at: new Date(NIGHT_MYT - 400 * 24 * 60 * 60 * 1000).toISOString(),
      },
      'stale',
      NIGHT_MYT,
    ),
    'offline',
  );
  assert.equal(
    resolveOverviewLanternStatus(
      {
        classification_authority: 'streetlight_rule_engine_v2',
        lifecycle_status: 'ACTIVE',
        active_rule_id: 'R08',
        latest_update_at: new Date(NIGHT_MYT - 400 * 24 * 60 * 60 * 1000).toISOString(),
      },
      'stale',
      NIGHT_MYT,
    ),
    'offline',
  );
});

test("the morning reset drops last night's retained lit state", () => {
  // Retention is right while the window the reading belongs to is open, and
  // wrong once daylight has arrived: lanterns are commanded off during the
  // day, so node 9833 still reporting ON at 11:14 off a 05:19 heartbeat is
  // last night reprinted, not a state anyone believes. Past 09:00 Malaysia a
  // lantern its own timetable expects off, and that has not reported since,
  // reads OFF.
  const litAt0519 = () => ({
    classification_authority: 'streetlight_rule_engine_v2',
    lifecycle_status: 'NORMAL',
    rule_id: 'R02',
    lamp_state: 'on',
    pwr: 173.1,
    vrms: 245.5,
    irms: 0.744,
    latest_update_at: new Date(Date.UTC(2026, 8, 10, 21, 19, 0)).toISOString(),
  });

  assert.equal(isPastOperatingWindowReset(new Date(MORNING_MYT)), true);
  assert.equal(resolveOverviewLanternStatus(litAt0519(), 'stale', MORNING_MYT), 'off');
  // Freshness is untouched: the record is still STALE, it just no longer
  // claims to be lit.
  assert.equal(lanternDataFreshness(litAt0519(), MORNING_MYT), 'STALE');

  // DIM is a lit state like any other.
  assert.equal(
    resolveOverviewLanternStatus(
      { ...litAt0519(), rule_id: 'R03', effective_command: 'DIM' },
      'stale',
      MORNING_MYT,
    ),
    'off',
  );

  // A stale lantern claiming its own timetable still expects it lit is reset
  // anyway (exception removed 2026-09-15). The expectation columns are written
  // with the row rather than evaluated per instant, so a lantern that went
  // quiet at 07:10 carries last night's expected_lantern_on=true into the
  // morning: at 09:15 that day 128 of the 145 lit-state records claimed it,
  // against 215 fleet-wide, holding 117 stale lanterns lit on the map.
  assert.equal(
    resolveOverviewLanternStatus(
      { ...litAt0519(), expected_lantern_on: true },
      'stale',
      MORNING_MYT,
    ),
    'off',
  );
  // What that exception was really protecting is protected by freshness: a
  // lantern actually reporting lit at 11:14 is a day burner, not a leftover.
  assert.notEqual(
    resolveOverviewLanternStatus(
      {
        ...litAt0519(),
        expected_lantern_on: true,
        latest_update_at: new Date(MORNING_MYT - 5 * 60 * 1000).toISOString(),
      },
      'stale',
      MORNING_MYT,
    ),
    'off',
  );

  // Inside the window, and inside the 07:00-09:00 grace that lets a node
  // report its own switch-off, nothing is reset.
  assert.equal(
    // 05:30 Malaysia, eleven minutes after the reading and still dark.
    resolveOverviewLanternStatus(litAt0519(), 'stale', Date.UTC(2026, 8, 10, 21, 30, 0)),
    'on',
  );
  assert.equal(
    resolveOverviewLanternStatus(litAt0519(), 'stale', Date.UTC(2026, 8, 11, 0, 30, 0)),
    'on',
  );
  assert.equal(isPastOperatingWindowReset(new Date(Date.UTC(2026, 8, 11, 0, 30, 0))), false);
  assert.equal(isPastOperatingWindowReset(new Date(Date.UTC(2026, 8, 11, 11, 0, 0))), false);

  // A fresh reading at 11:14 is a day burner, not a leftover. The reset must
  // never speak over telemetry that has actually arrived.
  const litNow = {
    ...litAt0519(),
    latest_update_at: new Date(MORNING_MYT - 5 * 60 * 1000).toISOString(),
  };
  assert.notEqual(resolveOverviewLanternStatus(litNow, 'stale', MORNING_MYT), 'off');

  // Latched faults stand. Silence never cleared one and neither does the
  // clock -- resetting these would empty Active Issues every morning and hide
  // standing faults, which is the behaviour the state/freshness split exists
  // to stop.
  for (const [ruleId, expected] of [
    ['R18', 'node_fault'],
    ['R08', 'faulty'],
    ['R11', 'supply_fault'],
    ['R15', 'supply_fault'],
    ['R06', 'node_fault'],
    ['R05', 'sensor_fault'],
  ]) {
    assert.equal(
      resolveOverviewLanternStatus(
        {
          ...litAt0519(),
          lifecycle_status: 'ACTIVE',
          active_rule_id: ruleId,
        },
        'stale',
        MORNING_MYT,
      ),
      expected,
      `${ruleId} must survive the morning reset`,
    );
  }

  // Nothing to retain is still Offline, not OFF.
  assert.equal(resolveOverviewLanternStatus({}, 'stale', MORNING_MYT), 'offline');
});

test('the morning reset does not un-do itself when the next window opens', () => {
  // Node 0148, from the report: last heartbeat 14 Sept 06:10, still shown ON
  // in the details drawer at 00:15 on the 15th. The reset was gated on the
  // clock alone, so it held only between 09:00 and 18:00 and then handed the
  // lantern its 18-hour-old ON straight back. It is now asked of the reading:
  // once a 09:00 has passed with nothing reported, only a new reading can
  // light that lantern again.
  const lit0148 = () => ({
    classification_authority: 'streetlight_rule_engine_v2',
    lifecycle_status: 'NORMAL',
    rule_id: 'R02',
    lamp_state: 'on',
    pwr: 169.5,
    vrms: 249.87,
    irms: 0.726,
    // 14 Sept 06:10:50 Malaysia.
    latest_update_at: new Date(Date.UTC(2026, 8, 13, 22, 10, 50)).toISOString(),
  });

  const EVENING_14TH = Date.UTC(2026, 8, 14, 11, 5, 0); // 19:05 MYT, 14 Sept
  const PAST_MIDNIGHT_15TH = Date.UTC(2026, 8, 14, 16, 15, 0); // 00:15 MYT, 15 Sept

  assert.equal(resolveOverviewLanternStatus(lit0148(), 'stale', EVENING_14TH), 'off');
  assert.equal(resolveOverviewLanternStatus(lit0148(), 'stale', PAST_MIDNIGHT_15TH), 'off');
  // The record is still stale, and still says so. Only the lit claim is gone.
  assert.equal(lanternDataFreshness(lit0148(), PAST_MIDNIGHT_15TH), 'STALE');
  // Not even its own timetable resurrects it: at night the timetable expects
  // every lantern on, and this one has nothing to show for it.
  assert.equal(
    resolveOverviewLanternStatus(
      { ...lit0148(), expected_lantern_on: true },
      'stale',
      PAST_MIDNIGHT_15TH,
    ),
    'off',
  );

  // A reading from the night now in progress is kept: no reset has passed
  // since it was taken.
  const litLastNight = {
    ...lit0148(),
    // 23:40 MYT on the 14th, i.e. after that morning's reset.
    latest_update_at: new Date(Date.UTC(2026, 8, 14, 15, 40, 0)).toISOString(),
  };
  assert.equal(resolveOverviewLanternStatus(litLastNight, 'stale', PAST_MIDNIGHT_15TH), 'on');
  // ... right up to the reset, and not past it.
  assert.equal(
    resolveOverviewLanternStatus(litLastNight, 'stale', Date.UTC(2026, 8, 15, 0, 59, 0)),
    'on',
  );
  assert.equal(
    resolveOverviewLanternStatus(litLastNight, 'stale', Date.UTC(2026, 8, 15, 1, 1, 0)),
    'off',
  );
});

test('the detection windows tile the day: 09:00-17:59 daylight, 18:00-08:59 night', () => {
  const at = (hour, minute = 0) => new Date(Date.UTC(2026, 8, 14, hour - 8, minute, 0));
  assert.equal(isPastOperatingWindowReset(at(9, 0)), true);
  assert.equal(isPastOperatingWindowReset(at(17, 59)), true);
  // 18:00 opens the night: a lantern that lights early and goes quiet keeps
  // its ON rather than being zeroed until 19:00.
  assert.equal(isPastOperatingWindowReset(at(18, 0)), false);
  assert.equal(isPastOperatingWindowReset(at(23, 0)), false);
  assert.equal(isPastOperatingWindowReset(at(8, 59)), false);
});

test('hasCrossedMorningReset is asked of the reading, not of the hour', () => {
  const myt = (day, hour, minute = 0) => Date.UTC(2026, 8, day, hour - 8, minute, 0);
  // Same clock, two readings either side of that morning's 09:00.
  assert.equal(hasCrossedMorningReset(myt(15, 8, 59), myt(15, 23)), true);
  assert.equal(hasCrossedMorningReset(myt(15, 9, 1), myt(15, 23)), false);
  // Before today's reset the boundary is yesterday's.
  assert.equal(hasCrossedMorningReset(myt(14, 10), myt(15, 8)), false);
  assert.equal(hasCrossedMorningReset(myt(14, 8), myt(15, 8)), true);
  // No reading to place in any window.
  assert.equal(hasCrossedMorningReset(null, myt(15, 23)), true);
});

test('a rebuild in flight does not make callers wait for it', () => {
  // A parliament click landing while the warm cron rebuilt that slot used to
  // queue behind the whole 1-10s rebuild, because beginOverviewSnapshotBuild
  // replaced the entry with { inFlight, snapshot: null } and the read path
  // checked inFlight before the snapshot. The good snapshot the server
  // already had was thrown away before the work even started -- that is the
  // "press a parliament, wait ten seconds" case.
  const query = { parlimen: 'SWR TEST AREA' };
  const key = overviewSnapshotCacheKey(query);
  const snapshot = { response: { summary: {} }, points: [], density: null };

  primeOverviewSnapshotForTest(key, snapshot);
  assert.equal(isOverviewSnapshotFresh(query), true);

  // Start a rebuild, as the cron or an expiring slot would.
  const build = beginOverviewSnapshotBuildForTest(key);
  const during = getCachedOverviewSnapshotForTest(query);
  assert.equal(during.snapshot, snapshot, 'the previous snapshot must still be served');
  assert.equal(during.inFlight, null, 'a caller must not be made to wait on the rebuild');

  // A failed rebuild keeps the last good snapshot rather than emptying the slot.
  failOverviewSnapshotBuildForTest(key, build, new Error('boom'));
  assert.equal(getCachedOverviewSnapshotForTest(query).snapshot, snapshot);

  clearOverviewSnapshotForTest(key);
});

test('one parliament is one snapshot slot, however its name is spelled', () => {
  // overviewWarmCron warms `parlimen: 'CHERAS'`; the live map requests
  // `parlimen=Parlimen Cheras`. Both resolve to the same lanterns through
  // normalizeParlimenFilter, so they have to resolve to the same cache slot
  // -- otherwise the cron warms eleven slots no client reads and every
  // parliament click past the TTL pays a full rebuild, which is the window
  // where the map has only its issue-scoped points to draw.
  const key = (parlimen) => overviewSnapshotCacheKey({ parlimen });
  assert.equal(key('CHERAS'), key('Parlimen Cheras'));
  assert.equal(key('cheras'), key('  PARLIMEN   Cheras  '));
  assert.equal(key('P.123 Cheras'), key('CHERAS'));

  // Different parliaments still get different slots.
  assert.notEqual(key('CHERAS'), key('SEPUTEH'));

  // A filter that normalizes away is the unscoped query, not a slot of its own.
  assert.equal(key('ALL'), overviewSnapshotCacheKey({}));
  assert.equal(key(''), overviewSnapshotCacheKey({}));
});

test('data freshness is reported separately from lantern state', () => {
  const reading = (msAgo) => new Date(NIGHT_MYT - msAgo).toISOString();
  assert.equal(lanternDataFreshness({ latest_update_at: reading(60 * 1000) }, NIGHT_MYT), 'FRESH');
  assert.equal(
    lanternDataFreshness({ latest_update_at: reading(3 * 60 * 60 * 1000) }, NIGHT_MYT),
    'STALE',
  );
  assert.equal(lanternDataFreshness({}, NIGHT_MYT), 'MISSING');
  // Past the retention window there is no retained state, so the record is
  // MISSING rather than STALE -- the same bound resolveOverviewLanternStatus
  // uses to report it Offline.
  assert.equal(
    lanternDataFreshness({ latest_update_at: reading(400 * 24 * 60 * 60 * 1000) }, NIGHT_MYT),
    'MISSING',
  );
  // The point payload names the same field `last_seen`; both shapes resolve.
  assert.equal(lanternDataFreshness({ last_seen: reading(60 * 1000) }, NIGHT_MYT), 'FRESH');

  // The same lantern is simultaneously ON and stale; neither answer displaces
  // the other.
  const silentButLit = {
    classification_authority: 'streetlight_rule_engine_v2',
    lifecycle_status: 'NORMAL',
    rule_id: 'R02',
    lamp_state: 'on',
    latest_update_at: reading(87 * 60 * 1000),
  };
  assert.equal(resolveOverviewLanternStatus(silentButLit, 'stale', NIGHT_MYT), 'on');
  assert.equal(lanternDataFreshness(silentButLit, NIGHT_MYT), 'STALE');
});

test('the issue-scoped point payload carries exactly what the issue counters count', () => {
  // The full map requests points_scope=issues and the drill-in reads the full
  // scoped snapshot. When the two disagreed about what an issue is, the same
  // area reported a different issue count at each zoom level. R18
  // (RELAY_STUCK_CLOSED) was the concrete case: counted in status_counts,
  // filtered out of the payload by a rule-id allowlist that stopped at R16.
  const relayStuckClosed = {
    status: overviewStatusForFeature({
      classification_authority: 'streetlight_rule_engine_v2',
      lifecycle_status: 'ACTIVE',
      active_rule_id: 'R18',
    }),
  };
  // One meaning per rule (user, 22 Oct): R18 is the controller's, Node Degraded.
  assert.equal(relayStuckClosed.status, 'node_fault');
  assert.equal(overviewStatusCountBucket(relayStuckClosed.status), 'node_fault');
  assert.equal(isOverviewIssuePoint(relayStuckClosed), true);

  // Every status the counters bucket as an issue must be transferred, and
  // nothing else -- this is the invariant that keeps the two views aligned.
  for (const bucket of OVERVIEW_ISSUE_STATUS_BUCKETS) {
    assert.equal(isOverviewIssuePoint({ status: bucket }), true, bucket);
  }
  for (const status of ['on', 'dim', 'off', 'offline', 'unknown', 'incomplete_telemetry']) {
    assert.equal(isOverviewIssuePoint({ status }), false, status);
  }

  // A latched fault on a lantern that has gone quiet is still a fault: it is
  // counted and transferred like any other, and the point carries its
  // staleness alongside so the map can draw it faded rather than drop it.
  assert.equal(
    isOverviewIssuePoint({
      status: resolveOverviewLanternStatus(
        {
          classification_authority: 'streetlight_rule_engine_v2',
          lifecycle_status: 'ACTIVE',
          active_rule_id: 'R18',
          latest_update_at: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
        },
        'stale',
      ),
    }),
    true,
  );

  assert.equal(
    sumOverviewIssueCounts({
      on: 40,
      off: 12,
      offline: 900,
      critical: 1,
      lantern_fault: 2,
      supply_fault: 3,
      day_burner: 0,
      node_fault: 0,
      sensor_fault: 0,
      asset_fault: 4,
      incomplete_telemetry: 7,
    }),
    10,
  );
});

test('live_status_fallback telemetry never overwrites a real electrical reading', () => {
  // /nodes/{id}/status-history falling back to /nodes/{id}/status reports
  // voltage/current/active_power as a hardcoded 0 -- confirmed directly
  // against node 3D50, whose real concurrent reading was 187.63V/0.042A/
  // 6.5W, squarely inside R10's Low Voltage band. Before this fix, opening
  // that lantern's detail drawer (which triggers exactly this fallback
  // whenever status-history times out) fed those zeros into the rule engine
  // as a genuine observation, and the lifecycle reducer accepted the
  // resulting HELD/UNCLASSIFIED decision as valid recovery evidence --
  // instantly flipping an active R10 fault to RESOLVED with no real change
  // in the lantern's state.
  const columns = {
    raw_reported_at: new Date('2026-09-03T01:38:51.000Z'),
    vrms: 0,
    irms: 0,
    pwr: 0,
    dim_ctrl: 0,
  };
  const fallbackTelemetry = {
    telemetry_source: 'live_status_fallback',
    acknowledgement_code: 'off',
  };
  assert.equal(operationalColumnsFromSelmosTelemetry(fallbackTelemetry, columns), null);

  // The same shape from a real feed (status-history, or the bulk sync) must
  // still update normally -- this guard is specific to the fallback source,
  // not to zero-valued readings in general (a lantern can legitimately be
  // reporting near-zero draw while off).
  const realTelemetry = { telemetry_source: 'raw_status_history', acknowledgement_code: 'off' };
  assert.notEqual(operationalColumnsFromSelmosTelemetry(realTelemetry, columns), null);
});
