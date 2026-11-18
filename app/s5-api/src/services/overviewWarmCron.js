// s5-api/src/services/overviewWarmCron.js
//
// Proactively warms the `lanternOverview` snapshot cache
// (see src/controllers/analyticsController.js) for the unscoped/full-map
// query plus every Kuala Lumpur parliament so the live map's "click a
// parliament" flow almost never hits a cold/expired cache slot.
//
// This intentionally invokes the existing, unmodified `lanternOverview`
// handler with a synthetic req/res so the cache-write side effect happens
// exactly as it would for a real HTTP request, with zero risk of
// behavioral drift from the real path.

import cron from 'node-cron';
import { lanternOverview, isOverviewSnapshotFresh } from '../controllers/analyticsController.js';
import { onLanternOverviewRevisionChanged } from './lanternOverviewRevisionService.js';

// Canonical parliament names as used by the frontend's
// public/data/kuala-lumpur-parlimen.geojson `Parliament` property, and
// accepted as-is by analyticsController's normalizeParlimenFilter (it only
// upper-cases and strips "P.<n>"/"PARLIMEN " prefixes, which these already
// lack).
const KUALA_LUMPUR_PARLIAMENTS = [
  'BANDAR TUN RAZAK',
  'BATU',
  'BUKIT BINTANG',
  'CHERAS',
  'KEPONG',
  'LEMBAH PANTAI',
  'SEGAMBUT',
  'SEPUTEH',
  'SETIAWANGSA',
  'TITIWANGSA',
  'WANGSA MAJU',
];

const OVERVIEW_WARM_REQUEST_DELAY_MS = Math.max(
  0,
  Math.min(5_000, Number(process.env.ANALYTICS_OVERVIEW_WARM_DELAY_MS || 250) || 250),
);

function isOverviewWarmEnabled() {
  return !['0', 'false', 'no', 'off'].includes(
    String(process.env.ANALYTICS_OVERVIEW_WARM_ENABLED || 'true')
      .trim()
      .toLowerCase(),
  );
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function warmOverviewSnapshot(query) {
  const req = { query };
  const res = {
    json: () => {}, // discard the response body; the side effect we want is the cache write
    status: () => res, // in case an error path calls res.status(...).json(...)
  };
  await lanternOverview(req, res, (err) => {
    if (err) console.error('[overview-warm] error', err);
  });
}

// A cycle warms 12 queries (unscoped + 11 parliaments); when every one of
// them is a cache miss that is 12 sequential ~11-22s rebuilds -- several
// minutes, comfortably longer than the cron's own interval. Without this
// guard a slow cycle never finishes before the next one is due, so cycles
// pile up, compete for the same DB connections, and make each other's
// rebuilds even slower -- which starves real user requests of ever landing
// on a slot the cache actually finished warming. In the steady state the
// freshness skip below means most cycles do no work at all.
let warmInFlight = false;

async function runOverviewWarm(source) {
  if (warmInFlight) {
    console.log(`[overview-warm] ${source} skipped: previous cycle still running`);
    return;
  }
  warmInFlight = true;
  try {
    await runOverviewWarmCycle(source);
  } finally {
    warmInFlight = false;
  }
}

async function runOverviewWarmCycle(source) {
  // Unscoped/full-map query first, then each parliament, staggered to
  // avoid a thundering-herd DB load spike every cycle.
  const queries = [{}, ...KUALA_LUMPUR_PARLIAMENTS.map((parlimen) => ({ parlimen }))];
  let warmed = 0;
  let skipped = 0;
  let failed = 0;
  for (const query of queries) {
    // Skip any slot whose cache entry is still valid, not just the unscoped
    // one.
    //
    // This guard used to apply to the unscoped query alone, because a
    // parliament slot was keyed on the overview revision: it went stale on
    // every ~60s bump, so testing its freshness would always have said
    // "rebuild" anyway. Parliament slots are now TTL-keyed
    // (see overviewSnapshotCacheKey), which made the narrow guard actively
    // harmful -- the cron rebuilt all eleven every single cycle even though
    // each entry stays valid for ~180s, so ~11 full rebuilds per minute ran
    // permanently against the same DB the map's own requests need. That is
    // what made a real parliament click take anywhere from 0.2s to 15s
    // depending on what the cron happened to be doing at the time.
    if (isOverviewSnapshotFresh(query)) {
      skipped += 1;
      continue;
    }
    try {
      await warmOverviewSnapshot(query);
      warmed += 1;
    } catch (error) {
      failed += 1;
      console.error(
        `[overview-warm] ${source} failed for query=${JSON.stringify(query)}:`,
        error.message,
      );
    }
    if (OVERVIEW_WARM_REQUEST_DELAY_MS > 0) {
      await wait(OVERVIEW_WARM_REQUEST_DELAY_MS);
    }
  }
  console.log(
    `[overview-warm] ${source} complete: warmed=${warmed} skipped=${skipped} failed=${failed}`,
  );
}

export function startOverviewWarmCron({ runNow = true } = {}) {
  if (!isOverviewWarmEnabled()) {
    console.log('[overview-warm] disabled by ANALYTICS_OVERVIEW_WARM_ENABLED');
    return;
  }

  // Matches lanternOverviewRevisionService's THROTTLE_MS (60s default): a
  // cache slot warmed this cycle stays valid for the whole next interval, so
  // there is no point scheduling more often than that window can reuse.
  const expression = String(process.env.ANALYTICS_OVERVIEW_WARM_CRON || '*/60 * * * * *').trim();
  if (!cron.validate(expression)) {
    console.error(`[overview-warm] invalid ANALYTICS_OVERVIEW_WARM_CRON: ${expression}`);
    return;
  }

  cron.schedule(
    expression,
    () => {
      void runOverviewWarm('scheduled');
    },
    {
      timezone: 'Asia/Kuala_Lumpur',
    },
  );

  // Re-warm as soon as the snapshot cache actually goes cold, instead of
  // waiting for this cron's own next tick (up to another full interval away,
  // unsynchronized with when the revision bump landed).
  onLanternOverviewRevisionChanged(() => {
    void runOverviewWarm('revision-change');
  });

  console.log(`[overview-warm] scheduled with ${expression} (Asia/Kuala_Lumpur)`);
  if (runNow) void runOverviewWarm('startup');
}

// One warm cycle now, awaited: a stand-in copy warms the live map before it
// takes over (runtime/standIn.js, 16 Nov 2026).
export const warmOverviewNow = (source = 'now') => runOverviewWarm(source);
