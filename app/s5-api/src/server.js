// s5-api/src/server.js
import './config/processGuards.js';
import 'dotenv/config';
import express from 'express';
import compression from 'compression';
import helmet from 'helmet';
import morgan from 'morgan';
import pinoHttp from 'pino-http';
import cors from 'cors';
import http from 'http';
import { Server } from 'socket.io';
import cron from 'node-cron';

import log from './config/logger.js';
import errorHandler from './middleware/error.js';
import { connectDB } from './config/db.js';
import sequelize from './config/db.js';

import { startCanonicalHeartbeatConsumer } from './services/canonicalHeartbeatConsumer.js';
import { initKafka } from './services/kafka_handler.js';
import * as mqttHandler from './services/mqttHandler.js';
import { startScheduleCron } from './services/scheduleCron.js';
import { generateNightOperationDaily } from './services/nightOperationDailyService.js';
import {
  syncSelmosRawTelemetryBatch,
  syncSelmosStatuses,
} from './services/selmosSyncService.js';
import { isSelmosConfigured } from './services/selmosService.js';
import { prewarmBasemapTiles } from './services/basemapTileService.js';
import { startStreetlightV2MqttObserver } from './services/streetlightV2MqttObserver.js';
import { startStreetlightV2KafkaObserver } from './services/streetlightV2KafkaObserver.js';
import { installStreetlightV2AuthorityGuard } from './services/streetlightV2AuthorityGuard.js';
import {
  expireStaleBlackoutIncidents,
  reconcileFreshNativeBlackoutGroups,
} from './services/blackoutService.js';
import { resetActiveDayBurnersForOperationWindow } from './services/streetlightDayBurnerResetService.js';
import { startOverviewWarmCron } from './services/overviewWarmCron.js';

// Routes
import deviceRoutes from './routes/deviceRoutes.js';
import otbrRoutes from './routes/otbrRoutes.js';
import profileRoutes from './routes/profileRoutes.js';
import kwhRoutes from './routes/kwhRoutes.js';
import analyticsRoutes from './routes/analyticsRoutes.js';
import alertRoutes from './routes/alertRoutes.js';
import eventRoutes from './routes/eventRoutes.js';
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
import AccountUser from './models/AccountUser.js';
import { hashPassword, normalizeUsername } from './utils/accountAuth.js';

// Commissioning routes
// /api/commission is kept for legacy compatibility.
// /api/commissioning is the new canonical commissioning API.
import commissionRoutes from './routes/commissioningRoutes.js';
import commissioningRoutes from './routes/commissioningRoutes.js';

import { lanternOverview } from './controllers/analyticsController.js';

// Models
// Explicit model imports ensure Sequelize registers them before sync().
import './models/Alert.js';
import './models/DeviceAlert.js';
import './models/DeviceEvent.js';
import './models/Schedule.js';
import './models/CommissionLog.js';
import './models/NightOperationLanternDaily.js';
import './models/CanonicalNodeObservation.js';
import './models/StreetlightRuleState.js';
import './models/StreetlightRuleEvent.js';
import './models/StreetlightAreaRuleState.js';
import './models/LanternFieldReport.js';
import './models/LanternFieldReportPhoto.js';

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
  process.env.NIGHT_DAILY_CONSOLIDATION_CRON || '20 9 * * *'
).trim();

function startNightOperationDailyCron() {
  const run = async (pass) => {
    try {
      const result = await generateNightOperationDaily();
      console.log(`[night-daily] ${pass} generated:`, result);
    } catch (err) {
      console.error(`[night-daily] ${pass} failed:`, err);
    }
  };

  cron.schedule(NIGHT_DAILY_FIRST_PASS_CRON, () => run('first pass'), {
    timezone: 'Asia/Kuala_Lumpur',
  });

  if (!cron.validate(NIGHT_DAILY_CONSOLIDATION_CRON)) {
    console.error(
      `[night-daily] invalid NIGHT_DAILY_CONSOLIDATION_CRON: ${NIGHT_DAILY_CONSOLIDATION_CRON}`
      + ' — the night will not be re-stated after late telemetry arrives'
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
    String(process.env.SELMOS_SYNC_ENABLED || 'true').trim().toLowerCase()
  );
}

function startSelmosSyncCron(io) {
  if (!isSelmosSyncEnabled()) {
    console.log('[selmos-sync] disabled by SELMOS_SYNC_ENABLED');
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
        `[selmos-sync] ${source} complete: `
        + `fetched=${result.fetched} `
        + `valid=${result.valid} `
        + `invalid=${result.invalid} `
        + `latest_updated=${result.stored_latest} `
        + `latest_unchanged=${result.unchanged_latest} `
        + `history_attempted=${result.stored_history_attempted} `
        + `v2_evaluated=${result.v2_evaluated} `
        + `v2_skipped=${result.v2_skipped} `
        + `v2_failed=${result.v2_failed} `
        + `v2_deferred=${result.v2_deferred}`
      );
      if (result.invalid > 0) {
        console.warn(
          '[selmos-sync] invalid status samples:',
          result.invalid_samples
        );
      }
    } catch (err) {
      console.error(`[selmos-sync] ${source} failed:`, err.message);
    }
  };

  cron.schedule(expression, () => {
    void runSync('scheduled');
  }, {
    timezone: 'Asia/Kuala_Lumpur',
  });

  console.log(`[selmos-sync] scheduled with ${expression} (Asia/Kuala_Lumpur)`);
  void runSync('startup');
}

function startSelmosRawTelemetryCron(io) {
  const enabled = !['0', 'false', 'no', 'off'].includes(
    String(process.env.SELMOS_RAW_SWEEP_ENABLED || 'true').trim().toLowerCase()
  );
  if (!enabled) {
    console.log('[selmos-raw-sweep] disabled by SELMOS_RAW_SWEEP_ENABLED');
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
        `[selmos-raw-sweep] ${source}: ${result.stored_extended}/${result.attempted} extended, `
        + `${result.stored_fallback} fallback, `
        + `${result.failed} failed, ${result.coverage.percentage}% coverage`
      );
    } catch (error) {
      console.error(`[selmos-raw-sweep] ${source} failed:`, error.message);
    }
  };

  cron.schedule(expression, () => {
    void runSweep('scheduled');
  }, {
    timezone: 'Asia/Kuala_Lumpur',
  });

  console.log(`[selmos-raw-sweep] scheduled with ${expression} (Asia/Kuala_Lumpur)`);
}

function startBlackoutFreshnessCron(io) {
  const runExpiry = async () => {
    try {
      const result = await expireStaleBlackoutIncidents({ io });
      await reconcileFreshNativeBlackoutGroups({ io });
      if (result.resolved) {
        console.log(`[blackout] resolved ${result.resolved} group(s) older than the live one-hour window`);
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
        console.log(`[streetlight-v2][day-burner-reset] ${source}: resolved ${result.resolved} active R04 state(s)`);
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
  })
);

app.use((req, res, next) => {
  if (!shouldSkipRequestLog(req)) {
    console.log(`[REQ] ${req.method} ${req.path}`);
  }

  next();
});

app.use(
  morgan('tiny', {
    skip: shouldSkipRequestLog,
    stream: {
      write: (message) => log.info({ source: 'morgan' }, message.trim()),
    },
  })
);

app.use(
  pinoHttp({
    logger: log,
    autoLogging: {
      ignore: shouldSkipRequestLog,
    },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-api-key"]',
      ],
      censor: '[redacted]',
    },
  })
);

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
app.use(
  '/api/devices',
  (req, res, next) => {
    console.log('[DEBUG] Request body:', req.body);
    next();
  },
  deviceRoutes
);

app.use('/api/otbrs', otbrRoutes); // Compatibility alias for older frontend views
app.use('/api/otbr', otbrRoutes);

app.use('/api/profiles', profileRoutes);
app.use('/api/kwh', kwhRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/alerts', alertRoutes);
app.use('/api/events', eventRoutes);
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
 * JSON test endpoint
 */
app.post('/test-json', (req, res) => {
  console.log('Received JSON:', req.body);
  res.json({
    ok: true,
    body: req.body,
  });
});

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
  await sequelize.query(`
    ALTER TABLE IF EXISTS device_alerts
      ADD COLUMN IF NOT EXISTS scope_key VARCHAR(255),
      ADD COLUMN IF NOT EXISTS source VARCHAR(64),
      ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS archived_reason VARCHAR(255),
      ADD COLUMN IF NOT EXISTS merged_into_id INTEGER
  `);
}

/**
 * Start server
 */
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
      await sequelize.query(`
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
      await sequelize.query(`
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
      await sequelize.query(`
        ALTER TABLE night_operation_lantern_daily
          ADD COLUMN IF NOT EXISTS first_on_at TIMESTAMPTZ,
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
      await sequelize.query(`
        CREATE INDEX IF NOT EXISTS night_operation_daily_v2_rule_idx
          ON night_operation_lantern_daily (
            operation_date,
            classification_authority,
            active_rule_id
          )
      `);
      await sequelize.query(`
        CREATE INDEX IF NOT EXISTS heartbeats_node_time_replay_idx
          ON heartbeats (node_id, created_at)
      `);
      await sequelize.query(`
        ALTER TABLE device_alerts
          ADD COLUMN IF NOT EXISTS scope_key VARCHAR(255),
          ADD COLUMN IF NOT EXISTS source VARCHAR(64),
          ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS archived_reason VARCHAR(255),
          ADD COLUMN IF NOT EXISTS merged_into_id INTEGER
      `);
      await sequelize.query(`
        CREATE INDEX IF NOT EXISTS device_alerts_scope_key_idx
          ON device_alerts (scope_key)
      `);
      await sequelize.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS device_alerts_one_open_blackout_scope
          ON device_alerts (scope_key)
          WHERE type = 'blackout'
            AND status IN ('active', 'acknowledged')
            AND merged_into_id IS NULL
            AND scope_key IS NOT NULL
      `);
      await sequelize.query('ALTER TABLE account_users ADD COLUMN IF NOT EXISTS username VARCHAR(32)');
      await sequelize.query('ALTER TABLE account_users ADD COLUMN IF NOT EXISTS password_hash TEXT');
      const adminUsername = normalizeUsername(process.env.ACCOUNT_ADMIN_USERNAME || 'admin');
      const adminPassword = String(process.env.ACCOUNT_ADMIN_PASSWORD || '');
      const [adminUser] = await AccountUser.findOrCreate({
        where: { email: String(process.env.ACCOUNT_ADMIN_EMAIL || 'wan.ahmad@dbkl.gov.my').toLowerCase() },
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
      if (!adminUser.password_hash && adminPassword) adminChanges.password_hash = hashPassword(adminPassword);
      if (Object.keys(adminChanges).length) await adminUser.update(adminChanges);
      await sequelize.query(
        'CREATE UNIQUE INDEX IF NOT EXISTS account_users_username_unique ON account_users (username)'
      );
      if (!adminUser.password_hash && !adminPassword) {
        console.warn(
          '[account] Set ACCOUNT_ADMIN_PASSWORD to enable username/password sign-in for the administrator.'
        );
      }
      console.log('✅ Database synced');
    } catch (dbErr) {
      console.error(
        '[startup] Database initialization failed; API will still listen and /api/health will report DB status:',
        dbErr.message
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

    /**
     * Start listening
     */
    server.listen(port, '0.0.0.0', () => {
      log.info(`🚀 S5 API + Socket.IO running on port ${port}`);
      void prewarmBasemapTiles()
        .then((result) => console.log(
          `[basemap] prewarm complete: ${result.warmed}/${result.total} tiles ready`
        ))
        .catch((error) => console.warn('[basemap] prewarm failed:', error.message));
    });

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
      startOverviewWarmCron();
    }
  } catch (err) {
    console.error('❌ Server startup failed:', err);
    process.exit(1);
  }
}

startServer();
