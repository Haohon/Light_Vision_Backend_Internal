import { Router } from 'express';
import { lanternIncidents } from '../controllers/analytics/lanternIncidents.js';
import { sharedJsonResponse } from '../utils/sharedJsonResponse.js';
import { wantsNightLanternMap } from '../controllers/analytics/nightOperation.js';
import { heavyAnalyticsLane as heavy, nightSummaryLane } from '../utils/requestLane.js';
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
  nightAreaFilters,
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
import { historicalLanternSearch } from '../controllers/analytics/historicalLanternSearch.js';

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
 *
 * Its own lane (nightSummaryLane), not the heavy one, where an area click
 * queued behind the 20-30 s dashboard reports (3 Nov).
 */
const NIGHT_SUMMARY_STALE_MS = 6 * 60 * 60_000;
// The Analytic map's slim rows (lanterns=map, 7 Dec 2026) are served stale as
// well: the full 48 MB answer is the only one built on the request.
const nightSummaryRoute = sharedJsonResponse(nightSummaryLane(nightOperationSummary), {
  ttlMs: 60_000,
  staleMs: (req) =>
    wantsNightLanterns(req.query || {}) && !wantsNightLanternMap(req.query || {})
      ? 0
      : NIGHT_SUMMARY_STALE_MS,
});
r.get('/night-operation-summary', nightSummaryRoute);

/*
 * The latest night, kept warm in that cache: the city shortly after start-up
 * and every 5 min, every area every 15 min, so neither the first visit after a
 * restart, nor the one after the 07:05 / 09:20 passes, nor an area click
 * builds it. The URLs are the ones the Statistics page asks for (built with
 * URLSearchParams: the area first, spaces as '+'), since the cache is keyed
 * on them.
 */
const nightSummaryWarmQuery = (parlimen = '', lanterns = '0') => ({
  ...(parlimen ? { parlimen } : {}),
  lanterns,
});
const nightSummaryWarmUrl = (parlimen = '', lanterns = '0') =>
  `/api/analytics/night-operation-summary?${new URLSearchParams(nightSummaryWarmQuery(parlimen, lanterns))}`;
// `lanterns` '0' for the Statistics overview, 'map' for the Analytic map.
export function warmNightSummary(parlimen = '', lanterns = '0') {
  const url = nightSummaryWarmUrl(parlimen, lanterns);
  const req = {
    originalUrl: url,
    url,
    query: nightSummaryWarmQuery(parlimen, lanterns),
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
    // A stale answer is served at once and rebuilt behind it: wait for that
    // rebuild, so the areas are built one after another.
  }).then(() => nightSummaryRoute.whenSettled(url));
}
// One area at a time (0.6-3 s each), and never two passes at once.
let areaNightSummariesWarming = false;
export async function warmAreaNightSummaries() {
  if (areaNightSummariesWarming) return;
  areaNightSummariesWarming = true;
  try {
    for (const parlimen of await nightAreaFilters()) await warmNightSummary(parlimen);
  } catch (error) {
    console.warn('[night-summary-warm] areas failed:', error.message);
  } finally {
    areaNightSummariesWarming = false;
  }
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
export function startNightSummaryWarmup({
  firstDelayMs = 90_000,
  everyMs = 5 * 60_000,
  areasFirstDelayMs = 15 * 60_000,
  areasEveryMs = 15 * 60_000,
  mapFirstDelayMs = 5 * 60_000,
  mapEveryMs = 15 * 60_000,
} = {}) {
  const warmCity = () => warmNightSummary();
  const first = setTimeout(warmCity, firstDelayMs);
  const timer = setInterval(warmCity, everyMs);
  // The Analytic map's night (lanterns=map, 7 Dec 2026): a first visit to the
  // page opened on a 48 MB build (7-25 s); from the cache it is ~1 s. Every
  // 15 min, not 5: each build reads all the night's rows. Not in the start-up
  // rush either (see the areas below).
  const warmMap = () => warmNightSummary('', 'map');
  const firstMap = setTimeout(warmMap, mapFirstDelayMs);
  const mapTimer = setInterval(warmMap, mapEveryMs);
  // Well after start-up, not in its rush: a restart empties every cache and
  // the overview, Historical, ruleset and late power ON rebuilds all read the
  // disk at once. On 4 Nov they saturated it (load 102 at 11:11) and the API
  // froze from 11:04 to 11:14. Until a first pass an area click builds its own.
  const firstAreas = setTimeout(warmAreaNightSummaries, areasFirstDelayMs);
  const areaTimer = setInterval(warmAreaNightSummaries, areasEveryMs);
  [first, timer, firstAreas, areaTimer, firstMap, mapTimer].forEach((handle) =>
    handle.unref?.(),
  );
  return () => {
    clearTimeout(first);
    clearInterval(timer);
    clearTimeout(firstAreas);
    clearInterval(areaTimer);
    clearTimeout(firstMap);
    clearInterval(mapTimer);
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
// The Historical drawer's Incidents tab (11 Nov 2026).
r.get('/lantern-incidents', lanternIncidents);
r.get('/lantern-visualization', heavy(lanternVisualization));
r.get('/lantern-visualization/replay', heavy(lanternVisualizationReplay));
r.get('/historical-issue-map', heavy(historicalIssueMap));
r.get('/historical-area-state', heavy(historicalAreaState));
r.get('/historical-area-series', heavy(historicalAreaSeries));
// Groups and lanterns for Historical's search box: an in-memory filter of the
// lantern register, light enough to answer as the user types.
r.get('/historical-lantern-search', historicalLanternSearch);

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
