import { Router } from 'express';
import { sharedJsonResponse } from '../utils/sharedJsonResponse.js';
import { heavyAnalyticsLane as heavy } from '../utils/requestLane.js';
import {
  dashboardSummary,
  groupPowerProjection,
  lanternOperations,
  lanternOverview,
  lanternHeartbeatHistory,
  lanternRuleTimeline,
  lanternVisualization,
  lanternVisualizationReplay,
  historicalIssueMap,
  historicalAreaState,
  historicalAreaSeries,
  historicalIssueTrend,
  lanternKwhHistory,
  generateNightOperationDailyHandler,
  nightOperationSummary,
  wantsNightLanterns,
  nightOperationDates,
  nightOperationWarnings,
  nightOperationTrend,
  warmNightTrends,
  warningsByZone,
  repeatedFaultLocations,
  faultPersistence,
  nightEnergyPattern,
  resolutionTime,
  lanternReliability,
  nightOperationInsights,
  missingKwhReports,
} from '../controllers/analyticsController.js';
import {
  incidentNightMap,
  incidentNightTimeline,
  incidentNightDates,
} from '../controllers/incidentNightMapController.js';
import { historicalLanternSnapshot } from '../controllers/historicalLanternSnapshotController.js';

const r = Router();

// heavy(): the report requests that read across the event log, the readings
// or a whole night run at most 3 at a time (utils/requestLane.js; 26 Oct, a
// burst of them took every database connection and stalled the VM). The live
// map's overview, alerts and per-lantern lookups are not in it.

/*
|--------------------------------------------------------------------------
| Analytics API Scope
|--------------------------------------------------------------------------
| This module is for lantern and energy analytics only:
| - lantern operation state
| - lantern fault / blackout analytics
| - night operation review
| - energy / kWh history
| - report completeness
|
| Network online/offline/stale health should stay in Operations/Network modules,
| except when heartbeat freshness is needed as supporting analytics data.
|--------------------------------------------------------------------------
*/

/*
|--------------------------------------------------------------------------
| Dashboard / Summary
|--------------------------------------------------------------------------
*/
// Shared while running and reused briefly: the Statistics page asks again on
// every area click (see sharedJsonResponse).
r.get('/dashboard-summary', sharedJsonResponse(heavy(dashboardSummary)));
r.get('/lantern-operations', sharedJsonResponse(heavy(lanternOperations)));
r.get('/group-power-projection', heavy(groupPowerProjection));

/*
|--------------------------------------------------------------------------
| Night Operation Review
|--------------------------------------------------------------------------
*/
/*
 * The night summary without its lantern rows (lanterns=0, ~80 KB) is served
 * stale for up to 6 h while a fresh one is built behind it: a stored night
 * changes only when the morning passes rewrite it, and building it on the
 * request (1-2 s, far longer with the disk busy) made a page refresh wait on
 * it (27 Oct). The full answer (47.8 MB) keeps the plain minute.
 */
const NIGHT_SUMMARY_STALE_MS = 6 * 60 * 60_000;
const nightSummaryRoute = sharedJsonResponse(heavy(nightOperationSummary), {
  ttlMs: 60_000,
  staleMs: (req) => (wantsNightLanterns(req.query || {}) ? 0 : NIGHT_SUMMARY_STALE_MS),
});
r.get('/night-operation-summary', nightSummaryRoute);

/*
 * The city's latest night, kept warm in that cache: shortly after start-up and
 * every 5 min, so neither the first visit after a restart nor the one after
 * the 07:05 / 09:20 passes builds it. The URL is the one the Statistics page
 * asks for, since the cache is keyed on it.
 */
const NIGHT_SUMMARY_WARM_URL = '/api/analytics/night-operation-summary?lanterns=0';
export function warmNightSummary() {
  const req = {
    originalUrl: NIGHT_SUMMARY_WARM_URL,
    url: NIGHT_SUMMARY_WARM_URL,
    query: { lanterns: '0' },
    headers: {},
    on() {},
  };
  const res = {
    status() {
      return res;
    },
    json() {
      return res;
    },
    setHeader() {},
    on() {},
  };
  return new Promise((resolve) => {
    Promise.resolve(
      nightSummaryRoute(req, res, (error) => {
        if (error) console.warn('[night-summary-warm] failed:', error.message);
        resolve();
      }),
    ).then(resolve, (error) => {
      console.warn('[night-summary-warm] failed:', error.message);
      resolve();
    });
  });
}
// Statistics' 7/30-day charts: every area's last 30 nights kept built
// (analyticsController.warmNightTrends). Only a night the 07:05 / 09:20
// passes rewrote is built again, so a run that finds nothing new is ~400
// small reads.
export function startNightTrendWarmup({ firstDelayMs = 3 * 60_000, everyMs = 10 * 60_000 } = {}) {
  const warm = () =>
    warmNightTrends().catch((error) => console.warn('[night-trend-warm] failed:', error.message));
  const first = setTimeout(warm, firstDelayMs);
  const timer = setInterval(warm, everyMs);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
export function startNightSummaryWarmup({ firstDelayMs = 90_000, everyMs = 5 * 60_000 } = {}) {
  const first = setTimeout(warmNightSummary, firstDelayMs);
  const timer = setInterval(warmNightSummary, everyMs);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
r.get('/night-operation-dates', nightOperationDates);
r.post('/night-operation-daily/generate', generateNightOperationDailyHandler);
r.get('/night-operation-warnings', heavy(nightOperationWarnings));
// Not in the lane as a whole: kept nights are answered at once, and only the
// nights still to build take a slot (nightTrendRows).
r.get('/night-operation-trend', sharedJsonResponse(nightOperationTrend, { ttlMs: 60_000 }));
r.get('/warnings-by-zone', heavy(warningsByZone));
r.get('/night-energy-pattern', heavy(nightEnergyPattern));

/*
|--------------------------------------------------------------------------
| Reliability / Maintenance Insight
|--------------------------------------------------------------------------
*/
r.get('/repeated-fault-locations', heavy(repeatedFaultLocations));
r.get('/fault-persistence', sharedJsonResponse(heavy(faultPersistence), { ttlMs: 60_000 }));
r.get('/resolution-time', heavy(resolutionTime));
r.get('/lantern-reliability', heavy(lanternReliability));
r.get('/night-operation-insights', heavy(nightOperationInsights));

/*
|--------------------------------------------------------------------------
| Lantern Overview / Visualization
|--------------------------------------------------------------------------
| Canonical analytics endpoint:
|   GET /api/analytics/lantern-overview
|
| Canonical identity:
|   lantern_id
|
| eui64/node_id are device-binding fields only.
|--------------------------------------------------------------------------
*/
r.get('/lantern-overview', lanternOverview);
r.get('/lantern-heartbeat-history', lanternHeartbeatHistory);
r.get('/lantern-rule-timeline', lanternRuleTimeline);
r.get('/lantern-visualization', heavy(lanternVisualization));
r.get('/lantern-visualization/replay', heavy(lanternVisualizationReplay));
r.get('/historical-issue-map', heavy(historicalIssueMap));
r.get('/historical-area-state', heavy(historicalAreaState));
r.get('/historical-area-series', heavy(historicalAreaSeries));

/*
|--------------------------------------------------------------------------
| Incident Night Map (per-lantern historical incidents, unclustered)
|--------------------------------------------------------------------------
*/
// One answer per identical request for a minute (it costs 0.6 s alone; on
// 26 Oct it waited 57 s behind a burst and failed).
r.get('/incident-night-map', sharedJsonResponse(heavy(incidentNightMap), { ttlMs: 60_000 }));
r.get('/incident-night-map/timeline', heavy(incidentNightTimeline));
r.get('/incident-night-map/dates', incidentNightDates);
r.get('/historical-issue-trend', heavy(historicalIssueTrend));
// Per-lantern state + last heartbeat inside one reviewed hour, for the 3D
// historical lanterns and their details panel.
r.get('/historical-lantern-snapshot', heavy(historicalLanternSnapshot));

/*
|--------------------------------------------------------------------------
| kWh / Report Completeness
|--------------------------------------------------------------------------
*/
r.get('/kwh/lantern-history', heavy(lanternKwhHistory));
r.get('/kwh/missing-reports', heavy(missingKwhReports));

export default r;
