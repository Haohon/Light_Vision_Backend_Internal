import { Router } from 'express';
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
  historicalIssueTrend,
  lanternKwhHistory,
  generateNightOperationDailyHandler,
  nightOperationSummary,
  nightOperationWarnings,
  nightOperationTrend,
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
r.get('/dashboard-summary', dashboardSummary);
r.get('/lantern-operations', lanternOperations);
r.get('/group-power-projection', groupPowerProjection);

/*
|--------------------------------------------------------------------------
| Night Operation Review
|--------------------------------------------------------------------------
*/
r.get('/night-operation-summary', nightOperationSummary);
r.post('/night-operation-daily/generate', generateNightOperationDailyHandler);
r.get('/night-operation-warnings', nightOperationWarnings);
r.get('/night-operation-trend', nightOperationTrend);
r.get('/warnings-by-zone', warningsByZone);
r.get('/night-energy-pattern', nightEnergyPattern);

/*
|--------------------------------------------------------------------------
| Reliability / Maintenance Insight
|--------------------------------------------------------------------------
*/
r.get('/repeated-fault-locations', repeatedFaultLocations);
r.get('/fault-persistence', faultPersistence);
r.get('/resolution-time', resolutionTime);
r.get('/lantern-reliability', lanternReliability);
r.get('/night-operation-insights', nightOperationInsights);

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
r.get('/lantern-visualization', lanternVisualization);
r.get('/lantern-visualization/replay', lanternVisualizationReplay);
r.get('/historical-issue-map', historicalIssueMap);

/*
|--------------------------------------------------------------------------
| Incident Night Map (per-lantern historical incidents, unclustered)
|--------------------------------------------------------------------------
*/
r.get('/incident-night-map', incidentNightMap);
r.get('/incident-night-map/timeline', incidentNightTimeline);
r.get('/incident-night-map/dates', incidentNightDates);
r.get('/historical-issue-trend', historicalIssueTrend);
// Per-lantern state + last heartbeat inside one reviewed hour, for the 3D
// historical lanterns and their details panel.
r.get('/historical-lantern-snapshot', historicalLanternSnapshot);

/*
|--------------------------------------------------------------------------
| kWh / Report Completeness
|--------------------------------------------------------------------------
*/
r.get('/kwh/lantern-history', lanternKwhHistory);
r.get('/kwh/missing-reports', missingKwhReports);

export default r;
