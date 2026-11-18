/*
 * The analytics API, split by feature on 30 Oct 2026 into src/controllers/
 * analytics/, every statement moved word for word:
 *
 *   shared.js              Settings, date and profile helpers and the query
 *                          filters every analytics view uses.
 *   visualizationRows.js   The lantern rows the maps are built from: the
 *                          database query, the per-row classification and the
 *                          visualization response.
 *   ruleStateOverlay.js    The rule engine's stored states laid over a
 *                          snapshot: the state cache and the newer-reading
 *                          telemetry.
 *   overviewOverlay.js     The live overlay on a snapshot, kept current
 *                          behind the responses, and the finished response
 *                          bodies.
 *   overviewStatus.js      What each lantern shows on the live map: its
 *                          status, the OFF reasons, the warning and issue
 *                          counts.
 *   overviewSnapshot.js    The live map's base snapshots: the cache, its
 *                          keys, the copies kept across a restart, the
 *                          density and the wire format.
 *   overview.js            The live map endpoint (lantern-overview): the base
 *                          snapshot build and the background refresh.
 *   lanternHistory.js      One lantern's history: its heartbeats, its rule
 *                          timeline and the visualization replay.
 *   historical.js          The Historical map: hour rows, issue maps, the
 *                          area panel, the trend and the night warm-up.
 *   kwh.js                 Energy (kWh) queries shared by the night review
 *                          and the dashboard.
 *   nightOperation.js      The night review: classification, the stored
 *                          nights, the summary, warnings and the 7/30-day
 *                          trend.
 *   statisticsInsights.js  Statistics' insight sections: warnings by zone,
 *                          repeated faults, fault persistence, energy,
 *                          resolution and reliability.
 *   dashboard.js           The dashboard summary, lantern operations, the
 *                          energy trend, the power projection and kWh
 *                          history.
 *
 * This file exports every name it exported before the split, so the routes,
 * services and tests that import it are unchanged.
 */
export { isExpectedLanternOn } from './analytics/shared.js';
export {
  classifyLanternVisualizationRow,
  lanternVisualization,
} from './analytics/visualizationRows.js';
export {
  applyNewerReadingTelemetry,
  getRuleStatesByIdentity,
  RULE_STATE_OVERLAY_DECISION_KEYS,
} from './analytics/ruleStateOverlay.js';
export {
  hideDiagnosticsOnPoint,
  MAP_DIAGNOSTIC_RULE_IDS,
  newestOverviewReadingIso,
} from './analytics/overviewOverlay.js';
export {
  applyPostWindowLitStateReset,
  countOverviewWarnings,
  eveningSwitchOnHeldState,
  hasCrossedMorningReset,
  hasLastKnownStateEvidence,
  isBeforeEveningSwitchOn,
  isPastOperatingWindowReset,
  lanternDataFreshness,
  OVERVIEW_ISSUE_STATUS_BUCKETS,
  OVERVIEW_OFF_REASONS,
  OVERVIEW_STATUS_SOURCE,
  OVERVIEW_WARNING_COUNT_KEYS,
  overviewOffReason,
  overviewStatusCountBucket,
  overviewStatusForFeature,
  resolveOverviewLanternStatus,
  sumOverviewIssueCounts,
} from './analytics/overviewStatus.js';
export {
  __overviewCacheTestHooks,
  expireOverviewSnapshotsForFleetChange,
  isOverviewIssuePoint,
  isOverviewSnapshotFresh,
  overviewSnapshotCacheKey,
  restoreOverviewSnapshotsAtStartup,
  startOverviewSnapshotStore,
} from './analytics/overviewSnapshot.js';
export { lanternOverview } from './analytics/overview.js';
export {
  lanternHeartbeatHistory,
  lanternRuleTimeline,
  lanternVisualizationReplay,
} from './analytics/lanternHistory.js';
export {
  countHistoricalV2Outcomes,
  getHistoricalV2HourContext,
  HISTORICAL_V2_HOURS,
  HISTORICAL_V2_NIGHT_HOURS,
  historicalAreaSeries,
  historicalAreaState,
  historicalIssueMap,
  historicalIssueTrend,
  markHistoricalBlackoutRows,
  startHistoricalStoreFill,
  startHistoricalWarmup,
  warmHistoricalNights,
} from './analytics/historical.js';
export {
  generateNightOperationDailyHandler,
  nightAreaFilters,
  nightOperationDates,
  nightOperationSummary,
  nightOperationTrend,
  nightOperationWarnings,
  wantsNightLanterns,
  warmNightTrends,
} from './analytics/nightOperation.js';
export {
  faultPersistence,
  lanternReliability,
  nightEnergyPattern,
  nightOperationInsights,
  repeatedFaultLocations,
  resolutionTime,
  warningsByZone,
} from './analytics/statisticsInsights.js';
export {
  dashboardSummary,
  groupPowerProjection,
  lanternKwhHistory,
  lanternOperations,
  missingKwhReports,
} from './analytics/dashboard.js';
