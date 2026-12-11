// s5-api/src/server.js
import './config/processGuards.js';
import 'dotenv/config';
import express from 'express';
import compression from 'compression';
import helmet from 'helmet';
import morgan from 'morgan';
import cors from 'cors';
import http from 'http';
import { Server } from 'socket.io';
import cron from 'node-cron';

import log from './config/logger.js';
import errorHandler from './middleware/error.js';
import { guardWrites } from './middleware/writeGuard.js';
import {
  restoreCacheSnapshotsLogged,
  startCacheSnapshots,
} from './services/cacheSnapshotService.js';
import leadership from './runtime/leadership.js';
import { installStopHandlers, isStopping, onStop, runStop } from './runtime/shutdown.js';
import { runStandInWarmup, waitForQuietDisk } from './runtime/standIn.js';
import { diskBusyPercent } from './services/historicalNightStore.js';
import mqttClient from './config/mqtt.js';
import { reloadKafkaHeardNodes } from './services/kafkaHeardNodes.js';
import { reloadRevokedSessions } from './services/accountSessionRevocation.js';
import { invalidateLanternOverviewSnapshots } from './services/lanternOverviewRevisionService.js';
import { connectDB } from './config/db.js';
import sequelize from './config/db.js';
import { webReadQueries } from './config/webReadQueries.js';
import { QueryTypes } from 'sequelize';
import { startupDdl } from './config/startupDdl.js';

import {
  startCanonicalHeartbeatConsumer,
  stopCanonicalHeartbeatConsumer,
} from './services/canonicalHeartbeatConsumer.js';
import { initKafka, stopKafka } from './services/kafka_handler.js';
import * as mqttHandler from './services/mqttHandler.js';
import { startScheduleCron } from './services/scheduleCron.js';
import {
  generateNightOperationDaily,
  resolveOperationDate,
} from './services/nightOperationDailyService.js';
import { syncSelmosRawTelemetryBatch, syncSelmosStatuses } from './services/selmosSyncService.js';
import { isSelmosConfigured, isSelmosIngestEnabled } from './services/selmosService.js';
import { prewarmBasemapTiles } from './services/basemapTileService.js';
import { startStreetlightV2MqttObserver } from './services/streetlightV2MqttObserver.js';
import {
  startStreetlightV2KafkaObserver,
  stopStreetlightV2KafkaObserver,
} from './services/streetlightV2KafkaObserver.js';
import { installStreetlightV2AuthorityGuard } from './services/streetlightV2AuthorityGuard.js';
import {
  expireStaleBlackoutIncidents,
  reconcileFreshNativeBlackoutGroups,
} from './services/blackoutService.js';
import { tickBlackoutClusters } from './services/blackoutClusterService.js';
import { resetActiveDayBurnersForOperationWindow } from './services/streetlightDayBurnerResetService.js';
import { startOverviewWarmCron, warmOverviewNow } from './services/overviewWarmCron.js';
import {
  loadAdoptedCanonicalNodes,
  startCanonicalNodeAdoptionCron,
} from './services/canonicalNodeAdoptionService.js';
import { startMaintenanceTicketCron } from './services/maintenanceTicketService.js';
import { startLanternStateScheduler } from './services/lanternStateService.js';

// Routes
import deviceRoutes from './routes/deviceRoutes.js';
import otbrRoutes from './routes/otbrRoutes.js';
import profileRoutes from './routes/profileRoutes.js';
import kwhRoutes from './routes/kwhRoutes.js';
import analyticsRoutes, {
  startNightSummaryWarmup,
  startNightTrendWarmup,
  warmNightSummary,
} from './routes/analyticsRoutes.js';
import alertRoutes from './routes/alertRoutes.js';
import ticketRoutes from './routes/ticketRoutes.js';
import inventoryRoutes from './routes/inventoryRoutes.js';
import maintenanceRoutes from './routes/maintenanceRoutes.js';
import { apiQrRoutes, browserQrRoutes } from './routes/qrRoutes.js';
import otaRoutes from './routes/otaRoutes.js';
import reportRoutes from './routes/reportRoutes.js';
import lampControlRoutes from './routes/lampControlRoutes.js';
import timeProfileRoutes from './routes/timeProfileRoutes.js';
import groupRoutes from './routes/groupRoutes.js';
import lanternRoutes from './routes/lanternRoutes.js';
import selmosRoutes from './routes/selmosRoutes.js';
import basemapRoutes from './routes/basemapRoutes.js';
import accountRoutes from './routes/accountRoutes.js';
import streetlightHealthRoutes from './routes/streetlightHealthRoutes.js';
import fieldReportRoutes from './routes/fieldReportRoutes.js';
import settingsRoutes from './routes/settingsRoutes.js';
import heartbeatSimulationRoutes from './routes/heartbeatSimulationRoutes.js';
import AccountUser from './models/AccountUser.js';
import { hashPassword, normalizeUsername } from './utils/accountAuth.js';

// Commissioning routes
// /api/commission is kept for legacy compatibility.
// /api/commissioning is the new canonical commissioning API.
import commissionRoutes from './routes/commissioningRoutes.js';
import commissioningRoutes from './routes/commissioningRoutes.js';

import {
  expireOverviewSnapshotsForFleetChange,
  lanternOverview,
  restoreOverviewSnapshotsAtStartup,
  startHistoricalStoreFill,
  startHistoricalWarmup,
  startOverviewSnapshotStore,
  warmHistoricalNights,
  warmNightTrends,
} from './controllers/analyticsController.js';
import {
  ruleEngineGateStatus,
  startRuleEngineGateWatchdog,
} from './services/ruleEngineGateWatchdog.js';
import {
  cachedRulesetStatus,
  startRulesetReconciliation,
} from './services/rulesetReconciliationService.js';
import { heavyAnalyticsLane, nightSummaryLane } from './utils/requestLane.js';

// Models
// Explicit model imports ensure Sequelize registers them before sync().
import './models/Alert.js';
import './models/DeviceAlert.js';
import './models/Schedule.js';
import './models/CommissionLog.js';
import './models/NightOperationLanternDaily.js';
import './models/CanonicalNodeObservation.js';
import './models/StreetlightRuleState.js';
import './models/StreetlightRuleEvent.js';
import './models/StreetlightAreaRuleState.js';
import './models/LanternFieldReport.js';
import './models/LanternState.js';
import './models/LanternStateTransition.js';
import './models/SystemSetting.js';
import './models/LanternFieldReportPhoto.js';
import './models/LanternFieldReportEvent.js';
import './models/MaintenanceCrew.js';
import './models/MaintenanceCrewMember.js';
import './models/MaintenanceTicket.js';
import './models/MaintenanceTicketEvent.js';
import './models/HeartbeatSimulation.js';
import './models/HeartbeatSimulationSnapshot.js';
import './models/AccountRevokedToken.js';
import './models/CanonicalNodeAdoption.js';

// Initialize Express
const app = express();
const port = process.env.PORT || 5184;

function shouldSkipRequestLog(req) {
  return req.path.startsWith('/api/otbr/ping/');
}

/*
 * The night review is generated twice, and the second pass is not optional.
 *
 * SELMOS telemetry is POLLED on a 15-minute cron, not pushed, so a night's
 * readings are still arriving after the window closes. The 07:05 pass runs
 * five minutes after 07:00 and therefore reads whatever happens to have
 * landed: on the night of 2026-09-17, 1,858 of 24,738 lanterns had no
 * in-window SELMOS row at 07:05 and were filed as "No Data" (16,663 of
 * 38,047), and 3 of the night's 5 confirmed R12 power losses were missing
 * from Critical Fault. Their rows arrived in the 08:00-09:00 sync, and
 * because nothing ever re-ran the night, the review stayed wrong for good --
 * a replay from the same window today yields No Data 14,876 and Critical 5.
 *
 * Most nights are not that bad (2026-09-14 through -16 each had under 20
 * lanterns arrive late), which is exactly why this went unnoticed: the first
 * pass is usually right, and when it is not there is no second chance.
 *
 * So the 07:05 pass stays -- the page needs a night to show by morning -- and
 * a consolidation pass re-states the same operation date once the stragglers
 * are in. Re-running is idempotent: generateNightOperationDailyForDate
 * rebuilds and overwrites that date's rows.
 */
const NIGHT_DAILY_FIRST_PASS_CRON = '5 7 * * *';
const NIGHT_DAILY_CONSOLIDATION_CRON = String(
  process.env.NIGHT_DAILY_CONSOLIDATION_CRON || '20 9 * * *',
).trim();

/*
 * A pass is a ~50 min job (base upsert, then the rule replay), and the API is
 * redeployed during the morning: on 23 and 26 Oct a restart killed the 09:20
 * pass mid-replay and nothing re-ran it, so that night stayed half-written.
 * A minute after boot this asks whether today's night is complete -- rows
 * exist, every row was replayed after its last base write, and the replay is
 * newer than the consolidation time once that has passed -- and re-runs it
 * if not.
 */
const NIGHT_DAILY_CATCH_UP_DELAY_MS = 60 * 1000;

function malaysiaTimeOn(operationDate, cronExpression) {
  const [minute, hour] = String(cronExpression).split(/\s+/).map(Number);
  if (!Number.isInteger(minute) || !Number.isInteger(hour)) return null;
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  return new Date(`${operationDate}T${hh}:${mm}:00.000+08:00`);
}

async function nightDailyCatchUpReason(operationDate, now = new Date()) {
  const firstPassAt = malaysiaTimeOn(operationDate, NIGHT_DAILY_FIRST_PASS_CRON);
  if (!firstPassAt || now < firstPassAt) return null;
  const [night] = await sequelize.query(
    `
    SELECT
      count(*)::int AS rows,
      count(*) FILTER (
        WHERE classification_replayed_at IS NULL
           OR updated_at > classification_replayed_at + interval '10 minutes'
      )::int AS unreplayed,
      max(classification_replayed_at) AS replayed_at
    FROM night_operation_lantern_daily
    WHERE operation_date = :operationDate::date
  `,
    { replacements: { operationDate }, type: QueryTypes.SELECT },
  );
  if (!night?.rows) return 'no rows stored';
  if (night.unreplayed) return `${night.unreplayed} rows not replayed after their last write`;
  const consolidationAt = malaysiaTimeOn(operationDate, NIGHT_DAILY_CONSOLIDATION_CRON);
  if (consolidationAt && now >= consolidationAt && new Date(night.replayed_at) < consolidationAt) {
    return 'consolidation pass did not run';
  }
  return null;
}

function startNightOperationDailyCron() {
  let runningPass = null;
  const run = async (pass) => {
    if (runningPass) {
      console.log(`[night-daily] ${pass} skipped: the ${runningPass} is still running`);
      return;
    }
    runningPass = pass;
    try {
      const result = await generateNightOperationDaily();
      console.log(`[night-daily] ${pass} generated:`, result);
    } catch (err) {
      console.error(`[night-daily] ${pass} failed:`, err);
    } finally {
      runningPass = null;
    }
  };

  setTimeout(async () => {
    const operationDate = resolveOperationDate();
    try {
      const reason = await nightDailyCatchUpReason(operationDate);
      if (!reason) return;
      console.log(`[night-daily] ${operationDate} incomplete (${reason}); re-running`);
      await run('catch-up pass');
    } catch (err) {
      console.error('[night-daily] catch-up check failed:', err);
    }
  }, NIGHT_DAILY_CATCH_UP_DELAY_MS).unref();

  cron.schedule(NIGHT_DAILY_FIRST_PASS_CRON, () => run('first pass'), {
    timezone: 'Asia/Kuala_Lumpur',
  });

  if (!cron.validate(NIGHT_DAILY_CONSOLIDATION_CRON)) {
    console.error(
      `[night-daily] invalid NIGHT_DAILY_CONSOLIDATION_CRON: ${NIGHT_DAILY_CONSOLIDATION_CRON}` +
        ' — the night will not be re-stated after late telemetry arrives',
    );
    return;
  }

  // Same operation date as the first pass: at 09:20 Malaysia time
  // resolveOperationDate() still returns today, which is the date the 07:00
  // window closed on.
  cron.schedule(NIGHT_DAILY_CONSOLIDATION_CRON, () => run('consolidation pass'), {
    timezone: 'Asia/Kuala_Lumpur',
  });
}

function isSelmosSyncEnabled() {
  return !['0', 'false', 'no', 'off'].includes(
    String(process.env.SELMOS_SYNC_ENABLED || 'true')
      .trim()
      .toLowerCase(),
  );
}

function startSelmosSyncCron(io) {
  if (!isSelmosSyncEnabled()) {
    console.log('[selmos-sync] disabled by SELMOS_SYNC_ENABLED');
    return;
  }
  if (!isSelmosIngestEnabled()) {
    console.log(
      '[selmos-sync] disabled by SELMOS_INGEST_ENABLED -- no SELMOS heartbeats are pulled',
    );
    return;
  }

  if (!isSelmosConfigured()) {
    console.warn('[selmos-sync] not scheduled because SELMOS credentials are not configured');
    return;
  }

  const expression = String(process.env.SELMOS_SYNC_CRON || '*/15 * * * *').trim();
  if (!cron.validate(expression)) {
    console.error(`[selmos-sync] invalid SELMOS_SYNC_CRON: ${expression}`);
    return;
  }

  const runSync = async (source) => {
    try {
      const result = await syncSelmosStatuses({ source, io });
      console.log(
        `[selmos-sync] ${source} complete: ` +
          `fetched=${result.fetched} ` +
          `valid=${result.valid} ` +
          `invalid=${result.invalid} ` +
          `latest_updated=${result.stored_latest} ` +
          `latest_unchanged=${result.unchanged_latest} ` +
          `history_attempted=${result.stored_history_attempted} ` +
          `v2_evaluated=${result.v2_evaluated} ` +
          `v2_skipped=${result.v2_skipped} ` +
          `v2_failed=${result.v2_failed} ` +
          `v2_deferred=${result.v2_deferred}`,
      );
      if (result.invalid > 0) {
        console.warn('[selmos-sync] invalid status samples:', result.invalid_samples);
      }
    } catch (err) {
      console.error(`[selmos-sync] ${source} failed:`, err.message);
    }
  };

  cron.schedule(
    expression,
    () => {
      void runSync('scheduled');
    },
    {
      timezone: 'Asia/Kuala_Lumpur',
    },
  );

  console.log(`[selmos-sync] scheduled with ${expression} (Asia/Kuala_Lumpur)`);
  void runSync('startup');
}

function startSelmosRawTelemetryCron(io) {
  const enabled = !['0', 'false', 'no', 'off'].includes(
    String(process.env.SELMOS_RAW_SWEEP_ENABLED || 'true')
      .trim()
      .toLowerCase(),
  );
  if (!enabled) {
    console.log('[selmos-raw-sweep] disabled by SELMOS_RAW_SWEEP_ENABLED');
    return;
  }
  if (!isSelmosIngestEnabled()) {
    console.log('[selmos-raw-sweep] disabled by SELMOS_INGEST_ENABLED');
    return;
  }
  if (!isSelmosConfigured()) return;

  const expression = String(process.env.SELMOS_RAW_SWEEP_CRON || '* * * * *').trim();
  if (!cron.validate(expression)) {
    console.error(`[selmos-raw-sweep] invalid SELMOS_RAW_SWEEP_CRON: ${expression}`);
    return;
  }

  const runSweep = async (source) => {
    try {
      const result = await syncSelmosRawTelemetryBatch({ source, io });
      console.log(
        `[selmos-raw-sweep] ${source}: ${result.stored_extended}/${result.attempted} extended, ` +
          `${result.stored_fallback} fallback, ` +
          `${result.failed} failed, ${result.coverage.percentage}% coverage`,
      );
    } catch (error) {
      console.error(`[selmos-raw-sweep] ${source} failed:`, error.message);
    }
  };

  cron.schedule(
    expression,
    () => {
      void runSweep('scheduled');
    },
    {
      timezone: 'Asia/Kuala_Lumpur',
    },
  );

  console.log(`[selmos-raw-sweep] scheduled with ${expression} (Asia/Kuala_Lumpur)`);
}

function startBlackoutFreshnessCron(_io) {
  const runExpiry = async () => {
    try {
      // Blackout groups first: closing one at its scheduled switch-off, and
      // keeping the open ones current, must happen before the one-hour expiry
      // below looks at them (blackoutClusterService).
      try {
        await tickBlackoutClusters();
      } catch (clusterError) {
        console.error('[blackout-cluster] minute check failed:', clusterError.message);
      }
      const result = await expireStaleBlackoutIncidents();
      await reconcileFreshNativeBlackoutGroups();
      if (result.resolved) {
        console.log(
          `[blackout] resolved ${result.resolved} group(s) older than the live one-hour window`,
        );
      }
    } catch (error) {
      console.error('[blackout] freshness reconciliation failed:', error.message);
    }
  };
  cron.schedule('* * * * *', () => void runExpiry(), {
    timezone: 'Asia/Kuala_Lumpur',
  });
  void runExpiry();
}

function startDayBurnerResetCron(io) {
  const runReset = async (source) => {
    try {
      const result = await resetActiveDayBurnersForOperationWindow({ io, now: new Date() });
      if (!result.skipped && result.resolved > 0) {
        console.log(
          `[streetlight-v2][day-burner-reset] ${source}: resolved ${result.resolved} active R04 state(s)`,
        );
      }
    } catch (error) {
      console.error(`[streetlight-v2][day-burner-reset] ${source} failed:`, error.message);
    }
  };
  cron.schedule('0 18 * * *', () => void runReset('scheduled'), {
    timezone: 'Asia/Kuala_Lumpur',
  });
  void runReset('startup');
}

/**
 * CORS origins
 *
 * Keep these as-is for your current staging/dev environments.
 * Add/remove origins here when frontend port or public entry changes.
 */
const allowedOrigins = [
  'http://100.110.141.31:4000',
  'http://localhost:4000',
  'http://192.168.1.210:4000',

  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'http://192.168.1.210:5174',
  'http://175.139.231.133:5174',
  'http://100.110.141.31:5174',

  'http://localhost:4300',
  'http://127.0.0.1:4300',
  'http://100.110.141.31:4300',

  'http://localhost:5148',
  'http://127.0.0.1:5148',
];

/**
 * Middleware
 */
app.use(helmet());
app.use(compression({ threshold: 1024 }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  }),
);

// One log line per request (8 Dec 2026, user: "Clear out ... the duplicate
// loggers"). Every request was logged three times: a "[REQ]" console line,
// this morgan line and a pino-http line. The pino-http line carried every
// request and response header and was 56% of all log text; the log folder had
// reached 850 MB. This line keeps what those had that was worth reading: the
// method, address, status, size, time, and the caller's address (nginx sets
// x-real-ip).
const REQUEST_LOG_FORMAT =
  ':method :url :status :res[content-length] - :response-time ms from :req[x-real-ip]';

app.use(
  morgan(REQUEST_LOG_FORMAT, {
    skip: shouldSkipRequestLog,
    stream: {
      write: (message) => log.info({ source: 'morgan' }, message.trim()),
    },
  }),
);

// GET requests read through the time-limited web pool (config/webReadQueries.js).
app.use('/api', webReadQueries());

/**
 * Health check
 */
app.get('/api/health', async (req, res) => {
  try {
    await sequelize.authenticate();

    return res.json({
      ok: true,
      service: 's5-api',
      db: true,
      // Lead, stand-in or stopping (runtime/leadership.js, zero-downtime deploys).
      lead: { ...leadership.status(), stopping: isStopping(), host: process.env.HOSTNAME || null },
      // Readings the rule engine held back although they arrived on time
      // (ruleEngineGateWatchdog); held_on_time should be 0.
      rule_engine_gate: ruleEngineGateStatus(),
      // The current ruleset, and how many lanterns still hold a fault from an
      // older one (rulesetReconciliationService); should be 0.
      rule_engine_ruleset: cachedRulesetStatus(),
      // Heavy report requests running and waiting (utils/requestLane.js).
      heavy_reports: heavyAnalyticsLane.stats(),
      night_summary: nightSummaryLane.stats(),
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return res.status(503).json({
      ok: false,
      service: 's5-api',
      db: false,
      error: err.message,
      timestamp: new Date().toISOString(),
    });
  }
});

/**
 * API routes
 */
// Every write needs a signed-in account; writes that reach the field need
// assets.manage or schedules.manage (middleware/writeGuard.js, 27 Oct).
app.use('/api', guardWrites());

// Until 27 Oct a debug hook here logged every device request body, lantern
// commands included.
app.use('/api/devices', deviceRoutes);

app.use('/api/otbrs', otbrRoutes); // Compatibility alias for older frontend views
app.use('/api/otbr', otbrRoutes);

app.use('/api/profiles', profileRoutes);
app.use('/api/kwh', kwhRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/alerts', alertRoutes);
app.use('/api/tickets', ticketRoutes);
app.use('/api/maintenance', maintenanceRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/qr', apiQrRoutes);
app.use('/qr', browserQrRoutes);
app.use('/api/ota', otaRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/lamp_control', lampControlRoutes);
app.use('/api/time_profile', timeProfileRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/lanterns', lanternRoutes);
app.use('/api/selmos', selmosRoutes);
app.use('/api/basemap', basemapRoutes);
app.use('/api/account', accountRoutes);
app.use('/api/streetlight-health', streetlightHealthRoutes);
app.use('/api/field-reports', fieldReportRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/simulation', heartbeatSimulationRoutes);

/**
 * Commissioning routes
 *
 * Legacy:
 *   /api/commission
 *
 * Canonical new API:
 *   /api/commissioning
 *
 * Keep both for now so existing R5/Raspberry Pi OTBR implementation
 * and existing frontend calls are not broken during migration.
 */
app.use('/api/commission', commissionRoutes);
app.use('/api/commissioning', commissioningRoutes);

/**
 * Lantern Overview Compatibility Routes
 *
 * Canonical Analytics endpoint:
 *   GET /api/analytics/lantern-overview
 *
 * Legacy / standalone Lantern Light endpoint:
 *   GET /api/lantern-light-overview
 *
 * Temporary compatibility alias:
 *   GET /api/lantern-overview
 */
app.get('/api/lantern-light-overview', lanternOverview);
app.get('/api/lantern-overview', lanternOverview);

/**
 * Error handler
 */
app.use(errorHandler);

/**
 * Pre-sync compatibility guard.
 *
 * Some existing deployments can have an older device_alerts schema while the
 * current Sequelize model/index definitions already reference these columns.
 * Run this before sequelize.sync() so model synchronization cannot fail before
 * the later compatibility DDL is reached. ALTER TABLE IF EXISTS keeps this safe
 * on a completely fresh database.
 */
async function ensurePreSyncCompatibilitySchema() {
  await startupDdl(`
    ALTER TABLE IF EXISTS device_alerts
      ADD COLUMN IF NOT EXISTS scope_key VARCHAR(255),
      ADD COLUMN IF NOT EXISTS source VARCHAR(64),
      ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS archived_reason VARCHAR(255),
      ADD COLUMN IF NOT EXISTS merged_into_id INTEGER
  `);
  // A lantern's own parliament (models/Device.js). Checked first because the
  // ALTER takes an exclusive lock even when the column exists, and an overview
  // query left running by the previous container would hold it up.
  const [devicesParlimen] = await sequelize.query(
    `
    SELECT
      to_regclass('public.devices') IS NOT NULL AS has_table,
      EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'devices' AND column_name = 'parlimen'
      ) AS has_column
  `,
    { type: QueryTypes.SELECT },
  );
  if (devicesParlimen?.has_table && !devicesParlimen.has_column) {
    await startupDdl('ALTER TABLE devices ADD COLUMN IF NOT EXISTS parlimen VARCHAR(255)');
  }
}

/**
 * Start server
 */
// The periodic cache warm-ups. Every copy keeps its own caches, so a stand-in
// runs these too (warmAsStandIn).
function startPeriodicWarmups() {
  // The Historical tab's latest night and the one before, built ahead of
  // the first visit (analyticsController.warmHistoricalNights).
  startHistoricalWarmup();
  // Statistics' Last Night summary, kept warm (analyticsRoutes).
  startNightSummaryWarmup();
  // Statistics' 7/30-day charts, each night kept once built (analyticsRoutes).
  startNightTrendWarmup();
}

/*
 * A stand-in's warm-up (16 Nov 2026), while the running copy still serves:
 * the saved caches, the live map, Statistics' last night, Historical's last
 * two nights and the 7/30-day charts -- one at a time, each once the disk is
 * quiet (runtime/standIn.js).
 */
async function warmAsStandIn() {
  console.log('[lead] another copy is running; warming up to take over from it');
  await runStandInWarmup(
    [
      ['saved caches', () => restoreCacheSnapshotsLogged('stand-in start')],
      ['live map', () => warmOverviewNow('stand-in')],
      ['last night summary', () => warmNightSummary()],
      ['historical nights', () => warmHistoricalNights()],
      ['7/30-day charts', () => warmNightTrends()],
    ],
    { quiet: () => waitForQuietDisk({ busyPercent: () => diskBusyPercent() }) },
  );
  startOverviewWarmCron({ runNow: false });
  startPeriodicWarmups();
}

/*
 * Just after taking over: what the previous copy changed while this one was
 * warming. Its caches as it stopped; the nodes it adopted (the overview's
 * SELMOS/Kafka split), the Kafka-heard list and the signed-out sessions,
 * which are read once and then kept in memory; and the live map, which is
 * still served while it is rebuilt behind.
 */
async function refreshAfterTakeover() {
  const started = Date.now();
  await restoreCacheSnapshotsLogged('takeover');
  const reloads = await Promise.allSettled([
    loadAdoptedCanonicalNodes(),
    reloadKafkaHeardNodes(),
    reloadRevokedSessions(),
  ]);
  reloads
    .filter((result) => result.status === 'rejected')
    .forEach((result) =>
      console.warn('[lead] reload after takeover failed:', result.reason?.message),
    );
  expireOverviewSnapshotsForFleetChange();
  invalidateLanternOverviewSnapshots();
  // Once more after the previous copy has gone: a sign-out it handled while
  // finishing its last requests.
  setTimeout(() => {
    reloadRevokedSessions().catch((error) =>
      console.warn('[lead] sign-out reload failed:', error.message),
    );
  }, 90_000).unref();
  console.log(`[lead] caches brought up to date after takeover in ${Date.now() - started} ms`);
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/*
 * The ordered stop (runtime/shutdown.js). Step 20, saving the caches, is
 * cacheSnapshotService's own.
 */
function registerStopSteps({ server, io }) {
  let inFlight = 0;
  server.on('request', (req, res) => {
    inFlight += 1;
    res.once('close', () => {
      inFlight -= 1;
    });
  });

  onStop(
    10,
    'stop background work',
    async (context) => {
      context.wasLead = leadership.holdsLead();
      context.handover =
        context.wasLead && (await leadership.successorWaiting().catch(() => false));
      leadership.stepDown();
      const tasks = cron.getTasks();
      for (const task of tasks instanceof Map ? tasks.values() : Object.values(tasks || {})) {
        task.stop();
      }
      await Promise.allSettled([
        stopKafka(),
        stopCanonicalHeartbeatConsumer(),
        stopStreetlightV2KafkaObserver(),
        new Promise((resolve) => mqttClient.end(false, {}, resolve)),
      ]);
    },
    { timeoutMs: 10_000 },
  );

  onStop(30, 'let go of the lead', () => leadership.release(), { timeoutMs: 3_000 });

  onStop(
    40,
    'hand over',
    async (context) => {
      if (!context.handover) return;
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        if (await leadership.takenElsewhere().catch(() => false)) {
          // It starts listening the moment it has the lead.
          await wait(1_000);
          console.log('[stop] the new copy has taken over');
          return;
        }
        await wait(200);
      }
      console.warn('[stop] no copy took over within 20 s; stopping anyway');
    },
    { timeoutMs: 25_000 },
  );

  onStop(
    50,
    'close connections',
    async (context) => {
      if (!server.listening) return;
      // No new connections: the door (s5-api-door) sends them to the new copy.
      server.close();
      // Browsers' live connections reconnect, through the door, to the new
      // copy. Closed at the transport, not with disconnectSockets(): a
      // server-side disconnect tells socket.io's client not to reconnect, and
      // the rehearsal's live sockets stayed down after a handover.
      for (const client of Object.values(io.engine?.clients || {})) client.close();
      const deadline = Date.now() + (context.handover ? 25_000 : 3_000);
      while (inFlight > 0 && Date.now() < deadline) await wait(100);
      if (inFlight > 0) console.warn(`[stop] ${inFlight} request(s) still running; stopping`);
    },
    { timeoutMs: 30_000 },
  );
}

async function startServer() {
  try {
    console.log('🟡 Connecting to database...');

    try {
      await connectDB();
      console.log('🟢 Database connected');

      await ensurePreSyncCompatibilitySchema();
      await sequelize.sync({});
      // Persist every field returned by SELMOS raw status-history in both the
      // latest snapshot and append-only history, matching native S5 telemetry.
      await startupDdl(`
        ALTER TABLE selmos_node_statuses
          ADD COLUMN IF NOT EXISTS ack_code VARCHAR(255),
          ADD COLUMN IF NOT EXISTS raw_reported_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS vrms DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS irms DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS pwr DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS pf DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS on_ctrl DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS off_ctrl DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS dim_ctrl DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS ctrl_mode DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS lamp_ctrl DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS ac_status DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS dc_status DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS msg_id VARCHAR(255),
          ADD COLUMN IF NOT EXISTS siv VARCHAR(255),
          ADD COLUMN IF NOT EXISTS hdop VARCHAR(255),
          ADD COLUMN IF NOT EXISTS gps_timefix DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS zcd DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS vsensor DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS auto_profile DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS queue_msg DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS raw_payload JSONB,
          ADD COLUMN IF NOT EXISTS raw_source VARCHAR(32),
          ADD COLUMN IF NOT EXISTS raw_synced_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS raw_attempted_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS raw_error TEXT
      `);
      await startupDdl(`
        ALTER TABLE selmos_heartbeats
          ADD COLUMN IF NOT EXISTS ack_code VARCHAR(255),
          ADD COLUMN IF NOT EXISTS raw_reported_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS vrms DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS irms DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS pwr DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS pf DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS on_ctrl DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS off_ctrl DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS dim_ctrl DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS ctrl_mode DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS lamp_ctrl DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS ac_status DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS dc_status DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS msg_id VARCHAR(255),
          ADD COLUMN IF NOT EXISTS siv VARCHAR(255),
          ADD COLUMN IF NOT EXISTS hdop VARCHAR(255),
          ADD COLUMN IF NOT EXISTS gps_timefix DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS zcd DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS vsensor DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS auto_profile DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS queue_msg DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS raw_payload JSONB,
          ADD COLUMN IF NOT EXISTS raw_source VARCHAR(32),
          ADD COLUMN IF NOT EXISTS raw_synced_at TIMESTAMPTZ
      `);
      // sequelize.sync() does not alter an existing table unless alter mode is
      // enabled. Keep the stored night-operation schema compatible with the
      // analytics queries and daily generator after rolling deployments.
      await startupDdl(`
        ALTER TABLE night_operation_lantern_daily
          ADD COLUMN IF NOT EXISTS first_on_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS expected_on_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS turn_on_status VARCHAR(255) NOT NULL DEFAULT 'no_data',
          ADD COLUMN IF NOT EXISTS turn_on_delay_minutes DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS early_off_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS early_off_status VARCHAR(255) NOT NULL DEFAULT 'normal',
          ADD COLUMN IF NOT EXISTS early_off_event_count INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS classification_authority VARCHAR(64),
          ADD COLUMN IF NOT EXISTS rule_version VARCHAR(64),
          ADD COLUMN IF NOT EXISTS config_version VARCHAR(64),
          ADD COLUMN IF NOT EXISTS normalizer_version VARCHAR(64),
          ADD COLUMN IF NOT EXISTS active_rule_id VARCHAR(8),
          ADD COLUMN IF NOT EXISTS candidate_rule_id VARCHAR(8),
          ADD COLUMN IF NOT EXISTS night_outcome_rule_id VARCHAR(8),
          ADD COLUMN IF NOT EXISTS lifecycle_status VARCHAR(24),
          ADD COLUMN IF NOT EXISTS rule_category VARCHAR(32),
          ADD COLUMN IF NOT EXISTS health_status VARCHAR(32),
          ADD COLUMN IF NOT EXISTS fault_code VARCHAR(64),
          ADD COLUMN IF NOT EXISTS fault_domain VARCHAR(64),
          ADD COLUMN IF NOT EXISTS severity VARCHAR(24),
          ADD COLUMN IF NOT EXISTS priority INTEGER,
          ADD COLUMN IF NOT EXISTS classification_evidence JSONB,
          ADD COLUMN IF NOT EXISTS rule_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
          ADD COLUMN IF NOT EXISTS candidate_rule_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
          ADD COLUMN IF NOT EXISTS lifecycle_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
          ADD COLUMN IF NOT EXISTS classification_replayed_at TIMESTAMPTZ
      `);
      await startupDdl(`
        CREATE INDEX IF NOT EXISTS night_operation_daily_v2_rule_idx
          ON night_operation_lantern_daily (
            operation_date,
            classification_authority,
            active_rule_id
          )
      `);
      await startupDdl(`
        CREATE INDEX IF NOT EXISTS heartbeats_node_time_replay_idx
          ON heartbeats (node_id, created_at)
      `);
      // queryStatusSummaryForAliases (heartbeatStatusSummaryService) runs for
      // every canonical heartbeat of a lantern with a devices row, inside the
      // Kafka consumer, to put status_counts_24h on the socket payload. It
      // matches node ids by this normalised expression, which no other index
      // covers: it scanned the whole 24-hour window per heartbeat (76 ms, ~23.7k
      // pages on 7 Oct). With this index it is a lookup (1.5 ms, 48 pages).
      // Created CONCURRENTLY by hand on staging; this makes a fresh database.
      await startupDdl(`
        CREATE INDEX IF NOT EXISTS heartbeats_norm_node_created_idx
          ON heartbeats ((upper(regexp_replace(btrim(node_id::text), '^0x', '', 'i'))), created_at)
      `);
      await startupDdl(`
        ALTER TABLE device_alerts
          ADD COLUMN IF NOT EXISTS scope_key VARCHAR(255),
          ADD COLUMN IF NOT EXISTS source VARCHAR(64),
          ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS archived_reason VARCHAR(255),
          ADD COLUMN IF NOT EXISTS merged_into_id INTEGER
      `);
      await startupDdl(`
        CREATE INDEX IF NOT EXISTS device_alerts_scope_key_idx
          ON device_alerts (scope_key)
      `);
      await startupDdl(`
        CREATE UNIQUE INDEX IF NOT EXISTS device_alerts_one_open_blackout_scope
          ON device_alerts (scope_key)
          WHERE type = 'blackout'
            AND status IN ('active', 'acknowledged')
            AND merged_into_id IS NULL
            AND scope_key IS NOT NULL
      `);
      // Heartbeat simulator history: test runs are logged beside live sends.
      // Tiny table, touched only by the simulator, so this ALTER cannot wait
      // on the long overview queries the way selmos_node_statuses' can.
      await startupDdl(`
        ALTER TABLE heartbeat_simulations
          ADD COLUMN IF NOT EXISTS mode VARCHAR(8) NOT NULL DEFAULT 'live'
      `);
      await startupDdl(`
        CREATE INDEX IF NOT EXISTS heartbeat_simulations_node_id_created_at
          ON heartbeat_simulations (node_id, created_at)
      `);
      // The fault freshness fields (models/LanternState.js). A small table
      // only the lantern state service touches.
      await startupDdl(`
        ALTER TABLE lantern_states
          ADD COLUMN IF NOT EXISTS fault_since TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS fault_checked_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS fault_checked_cycle VARCHAR(32),
          ADD COLUMN IF NOT EXISTS first_heard_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS first_heard_source VARCHAR(16)
      `);
      // The lifecycle period of a project / construction / accident report
      // (models/LanternFieldReport.js). A handful of rows.
      await startupDdl(`
        ALTER TABLE lantern_field_reports
          ADD COLUMN IF NOT EXISTS lifecycle_days INTEGER,
          ADD COLUMN IF NOT EXISTS lifecycle_ends_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS extended_count INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS lifecycle_action VARCHAR(16),
          ADD COLUMN IF NOT EXISTS lifecycle_action_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS lifecycle_action_by_id VARCHAR(255),
          ADD COLUMN IF NOT EXISTS lifecycle_action_by_name VARCHAR(120),
          ADD COLUMN IF NOT EXISTS lifecycle_note TEXT,
          ADD COLUMN IF NOT EXISTS previous_problem_type VARCHAR(32),
          ADD COLUMN IF NOT EXISTS replacement_node_id VARCHAR(64),
          ADD COLUMN IF NOT EXISTS hidden_from_map BOOLEAN NOT NULL DEFAULT false,
          ADD COLUMN IF NOT EXISTS hidden_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS hidden_by_name VARCHAR(120)
      `);
      await startupDdl('ALTER TABLE account_users ADD COLUMN IF NOT EXISTS username VARCHAR(32)');
      await startupDdl('ALTER TABLE account_users ADD COLUMN IF NOT EXISTS password_hash TEXT');
      const adminUsername = normalizeUsername(process.env.ACCOUNT_ADMIN_USERNAME || 'admin');
      const adminPassword = String(process.env.ACCOUNT_ADMIN_PASSWORD || '');
      const [adminUser] = await AccountUser.findOrCreate({
        where: {
          email: String(process.env.ACCOUNT_ADMIN_EMAIL || 'wan.ahmad@dbkl.gov.my').toLowerCase(),
        },
        defaults: {
          username: adminUsername,
          password_hash: adminPassword ? hashPassword(adminPassword) : null,
          display_name: process.env.ACCOUNT_ADMIN_NAME || 'Wan Ahmad',
          title: 'DBKL Administrator',
          department: 'Street Lighting Operations',
          role: 'admin',
          status: 'active',
          permissions: [],
          preferences: {},
        },
      });
      const adminChanges = {};
      if (!adminUser.username) adminChanges.username = adminUsername;
      if (!adminUser.password_hash && adminPassword)
        adminChanges.password_hash = hashPassword(adminPassword);
      if (Object.keys(adminChanges).length) await adminUser.update(adminChanges);
      await startupDdl(
        'CREATE UNIQUE INDEX IF NOT EXISTS account_users_username_unique ON account_users (username)',
      );
      if (!adminUser.password_hash && !adminPassword) {
        console.warn(
          '[account] Set ACCOUNT_ADMIN_PASSWORD to enable username/password sign-in for the administrator.',
        );
      }
      console.log('✅ Database synced');
      // The live map's snapshots from before the stop, read while the rest
      // starts (analyticsController, overviewSnapshotStore).
      void restoreOverviewSnapshotsAtStartup();
      startOverviewSnapshotStore();
      // Before the first overview is built: an adopted node's SELMOS row must
      // already be left out of the merge (canonicalNodeAdoptionService).
      try {
        const adopted = await loadAdoptedCanonicalNodes();
        console.log(`[canonical-adopt] ${adopted} node(s) adopted from the Kafka stream`);
      } catch (adoptErr) {
        console.warn('[canonical-adopt] could not load adopted nodes:', adoptErr.message);
      }
    } catch (dbErr) {
      console.error(
        '[startup] Database initialization failed; API will still listen and /api/health will report DB status:',
        dbErr.message,
      );
    }

    /**
     * Create HTTP server
     */
    const server = http.createServer(app);

    /**
     * Initialize Socket.IO server
     */
    const io = new Server(server, {
      cors: {
        origin: allowedOrigins,
        methods: ['GET', 'POST'],
        credentials: true,
      },
    });
    app.set('io', io);

    /**
     * Socket.IO connection handler
     */
    io.on('connection', (socket) => {
      console.log(`🔵 Client connected: ${socket.id}`);
    });

    /*
     * Lead or stand-in (runtime/leadership.js, 16 Nov 2026). Normally this
     * copy is the only one and takes the lead at once. During a deploy
     * (scripts/s5-api-deploy.sh) another copy is still serving: this one warms
     * its caches first and takes over when that one stops, so the website
     * never waits for a cold start.
     */
    installStopHandlers();
    registerStopSteps({ server, io });
    leadership.onLeadLost(() => void runStop('LEAD-LOST'));
    let standIn = false;
    try {
      standIn = !(await leadership.start());
    } catch (lockError) {
      // The database is down: start as before, never held up by the lock.
      console.warn(`[lead] lock unreachable (${lockError.message}); running as the only copy`);
      leadership.runSolo();
    }
    if (standIn) {
      try {
        await warmAsStandIn();
        console.log('[lead] warm; waiting for the running copy to stop');
        await leadership.waitForLead();
      } catch (standInError) {
        if (isStopping()) return;
        throw standInError;
      }
      console.log('[lead] took over from the previous copy');
    } else {
      console.log(`[lead] this copy holds the lead (${leadership.status().role})`);
    }

    /**
     * Start listening
     */
    server.listen(port, '0.0.0.0', () => {
      log.info(`🚀 S5 API + Socket.IO running on port ${port}`);
      void prewarmBasemapTiles()
        .then((result) =>
          console.log(`[basemap] prewarm complete: ${result.warmed}/${result.total} tiles ready`),
        )
        .catch((error) => console.warn('[basemap] prewarm failed:', error.message));
    });
    if (standIn) void refreshAfterTakeover();

    /**
     * Start background services
     */
    installStreetlightV2AuthorityGuard();
    initKafka(io);
    mqttHandler.setupMQTT(io);
    startStreetlightV2MqttObserver(io);
    void startCanonicalHeartbeatConsumer(io);
    void startStreetlightV2KafkaObserver(io);

    if (process.env.DEV_DISABLE_SCHEDULE_JOBS === 'true') {
      console.log('[DEV] Schedule cron disabled by DEV_DISABLE_SCHEDULE_JOBS=true');
    } else {
      startScheduleCron();
      startNightOperationDailyCron();
      startSelmosSyncCron(io);
      startSelmosRawTelemetryCron(io);
      startBlackoutFreshnessCron(io);
      startDayBurnerResetCron(io);
      // Caches saved before the last stop, back before the warm-ups below
      // read through them (cacheSnapshotService, 27 Oct). A stand-in read them
      // already, and again as it took over (refreshAfterTakeover).
      await startCacheSnapshots({ restore: !standIn });
      if (!standIn) {
        startOverviewWarmCron();
        startPeriodicWarmups();
      }
      startCanonicalNodeAdoptionCron();
      startMaintenanceTicketCron();
      // Schedule-triggered lantern state transitions (lanternStateService).
      startLanternStateScheduler({ io });
      // Past nights kept in the database, so any of the last 30 opens in about a
      // second; filled in quiet time only, from an hour after start
      // (historicalNightStore.js, 13 Nov).
      startHistoricalStoreFill();
      // Flags on-time readings the rule engine's quality gate held back.
      startRuleEngineGateWatchdog();
      // Rebuilds any fault an older ruleset raised, at start-up and every 30 min.
      startRulesetReconciliation();
    }
  } catch (err) {
    console.error('❌ Server startup failed:', err);
    process.exit(1);
  }
}

startServer();
