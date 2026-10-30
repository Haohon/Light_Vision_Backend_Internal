/*
 * The live map's base snapshots: the cache, its keys, the copies kept across
 * a restart, the density and the wire format.
 *
 * Moved verbatim out of analyticsController.js (split 30 Oct 2026). That file
 * still exports every name it did, so its importers are unchanged.
 */
import {
  loadOverviewSnapshots,
  saveOverviewSnapshot,
} from '../../services/overviewSnapshotStore.js';
import { getLanternOverviewRevision } from '../../services/lanternOverviewRevisionService.js';
import { normalizeParlimenFilter } from './shared.js';
import { OVERVIEW_ISSUE_STATUS_BUCKET_SET, overviewStatusCountBucket } from './overviewStatus.js';

// The warm cron below refreshes 12 fixed slots (unscoped + 11 KL
// parliaments) every cycle, but a cycle's own build time varies with
// upstream load -- observed between 24s and 72s in production, straddling
// the previous 60s TTL. When a cycle ran long, entries warmed early in the
// sequence expired before the next cycle reached them, so real map/report
// requests kept landing on the slow cold-rebuild path despite the warm
// cron reporting success every time. Raising the TTL gives a cycle enough
// slack to always finish inside one entry's lifetime; correctness is
// unaffected because writes still invalidate early via the revision
// counter (see lanternOverviewRevisionService) regardless of this TTL.
// How long a snapshot slot is used before it is rebuilt.
//
// Expiry no longer makes anyone wait -- a stale slot is served immediately
// and refreshed behind the response (see getCachedOverviewSnapshot). What it
// still costs is the rebuild itself, and a rebuild is heavy enough to slow
// every other query running against the same database while it lasts:
// measured here, the cron's re-warm cycles took concurrent parliament
// requests from ~0.3s to 3-9s, which is what a click landing in one felt
// like. So the lever that matters is rebuilding less often, and 10 minutes
// of base-snapshot age costs nothing visible -- withFreshOverviewOverlay
// re-resolves status, freshness and every counter per response, leaving only
// fleet membership and raw telemetry values riding the base.
const OVERVIEW_SNAPSHOT_CACHE_TTL_MS = Math.max(
  5_000,
  Number(process.env.ANALYTICS_OVERVIEW_CACHE_TTL_MS || 600_000),
);

// Slots warmed together would otherwise expire together, and the cron would
// rebuild the whole set inside one cycle -- exactly the burst that slows
// real requests. Spreading each slot's TTL deterministically by its own key
// (0.7x to 1.3x) turns that into roughly one rebuild at a time, and being
// derived from the key rather than random keeps it stable across restarts.
const OVERVIEW_SNAPSHOT_TTL_SPREAD = 0.3;

function overviewSnapshotTtlFor(key, baseTtlMs) {
  let hash = 0;
  for (let index = 0; index < key.length; index += 1) {
    hash = (hash * 31 + key.charCodeAt(index)) % 100000;
  }
  const unit = (hash / 100000) * 2 - 1; // -1 .. 1
  return Math.round(baseTtlMs * (1 + unit * OVERVIEW_SNAPSHOT_TTL_SPREAD));
}
// The unscoped/full-KL view aggregates the whole ~40k-lantern fleet in one
// request and has been measured taking ~16s to rebuild from scratch --
// roughly 10x any single parliament. Tied to the same ~60s revision-driven
// invalidation as every other view, a ~16s rebuild inside a ~60s window has
// a real chance of landing mid-rebuild on any given request. Giving this one
// query its own longer TTL (and excluding it from the revision key below)
// trades a few extra minutes of staleness on the heaviest view for
// consistently fast responses.
//
// That last exemption used to stop at the unscoped view, on the reasoning
// that a parliament-scoped view is cheap enough to stay on the tighter,
// revision-driven path. Measured on this fleet it is not: a single
// parliament rebuilds in 1.4-6s, so one warm cycle over all eleven takes
// ~50s against a ~60s revision cadence. Every bump invalidated all eleven
// slots at once and the cron could never get ahead of it, so a parliament
// click regularly landed on a cold slot and waited seconds -- and while it
// waited the map had only its issue-scoped bootstrap points to draw, which
// is why a freshly-clicked parliament sometimes showed faults and nothing
// else. Scoped snapshots now age out on the TTL like the unscoped one
// (see overviewSnapshotCacheKey).
const OVERVIEW_SNAPSHOT_UNSCOPED_CACHE_TTL_MS = Math.max(
  OVERVIEW_SNAPSHOT_CACHE_TTL_MS,
  Number(process.env.ANALYTICS_OVERVIEW_UNSCOPED_CACHE_TTL_MS || 180_000),
);
// How far past its TTL a snapshot may still be served while a rebuild runs
// behind it. Generous on purpose: the alternative is making somebody wait
// seconds for a rebuild, and a response is re-overlaid with current
// classification before it goes out either way. Past this the data really is
// too old to hand over and a request waits for the rebuild instead.
const OVERVIEW_SNAPSHOT_SERVE_STALE_MS = Math.max(
  0,
  Number(process.env.ANALYTICS_OVERVIEW_SERVE_STALE_MS || 10 * 60_000),
);

// 16 slots left no headroom above the 12 the warm cron itself uses -- any
// real request with a slightly different filter (a search term, a
// node_class/group_id scope) evicted one of the 12 warmed entries outright.
const OVERVIEW_SNAPSHOT_CACHE_MAX_ENTRIES = Math.max(
  16,
  Number(process.env.ANALYTICS_OVERVIEW_CACHE_MAX_ENTRIES || 48),
);
const overviewSnapshotCache = new Map();
const OVERVIEW_DATA_QUERY_FIELDS = [
  'include_selmos',
  'parlimen',
  'node_class',
  'group_id',
  'otbr_id',
  'fault_code',
  'power_loss_status',
  'blackout_status',
  'q',
];
const MAP_LANTERN_POINT_FIELDS = [
  'lantern_id',
  'eui64',
  'node_id',
  'node_class',
  'group_id',
  'lat',
  'lng',
  'status',
  'current_state',
  'lamp_state',
  'controller_status',
  'health_status',
  'fault_code',
  'fault_domain',
  'severity',
  'rule_id',
  'active_rule_id',
  'candidate_rule_id',
  'lifecycle_status',
  'rule_version',
  'config_version',
  'rule_category',
  'priority',
  'lantern_faulty',
  'effective_command',
  'classification_evidence',
  'secondary_faults',
  'classification_authority',
  'brightness',
  'last_seen',
  'parlimen',
  'jalan',
  'pwr',
  'vrms',
  'irms',
  'gps_timefix',
  'off_ctrl',
  'zcd',
  // "on/dim/off" on a past night's R08 rows only (Historical): the old engine
  // filed a controller holding the lamp off as R08, which the browser shows as
  // the R17 it is. Live points no longer carry it.
  'node_outputs',
  'pf',
  'power_factor_source',
  'power_factor_confidence',
  'issue_status',
  'lantern_fault_code',
  'lantern_fault_status',
  // `availability_status` is the only freshness field this profile carries.
  // The others the point payload exposes (data_freshness, is_stale,
  // classification_freshness, heartbeat_age_seconds) are deliberately NOT
  // here: the map derives staleness from `last_seen`, which is already in
  // this list, and nothing in the browser reads them off a map point. Every
  // field added here is paid forty thousand times over on the city bootstrap
  // -- adding those four plus status_source took it to 4.4MB, which widened
  // the window where a freshly-clicked parliament still had only its
  // issue-scoped points to draw. Same reason status_source is absent:
  // stampOverviewStatusAuthority applies it once in the browser instead.
  'availability_status',
  // A warning is not a status, so it needs its own field to reach the map.
  'warning_rule_id',
  // Null on every lit or faulted point, so the issue-only city bootstrap pays
  // a null per row; a scoped snapshot needs it for its group counts and the
  // OFF breakdown filters.
  'off_reason',
  // The power-up time of a lantern shown lit from the previous cycle (19:00
  // carry-over), so the details card can say why. Null on all but a few
  // hundred S3 points, for a few minutes each evening.
  'power_up_carry',
  // 'on' / 'dim' on a lit lantern served OFF until the evening switch-on, so
  // the browser can show it lit at 19:00 itself. Null on every other point,
  // and on every point outside 18:00-18:59.
  'switch_on_state',
  // The open field report that has this lantern out of service; null on every
  // other point. Only the id: the drawer fetches the report itself.
  'field_report_id',
  // Its type -- which Asset conditions row the lantern is in.
  'field_report_type',
  // Its project / construction / accident period has ended and an operator
  // is asked to extend it or decommission the lantern (lifecycle review).
  'field_report_review_due',
  // A decommissioned lantern hidden from the live map (not drawn, not in the
  // operating counts; still under Asset conditions > Decommissioned).
  'field_report_hidden',
  // Minutes after its timetable switch-on that the supply reached a lantern,
  // and on how many of the last seven evenings it was late; null on every
  // lantern that was on time (latePowerOnService).
  'late_power_on_min',
  'late_power_on_nights',
  // The stored state (lanternStateService): operating ON / OFF / UNKNOWN /
  // LIFECYCLE, health GOOD / FAULTY / UNKNOWN, and whether the operating
  // state was confirmed by a heartbeat or inferred from the lit cycle.
  'operating_state',
  'health_state',
  'state_source',
  'state_confirmed',
  'state_since',
  'state_reason',
  // True when the lighting cannot be verified (Node Fault Matrix 7/8: shown
  // Unverified, operating UNKNOWN); null on every other point.
  'lighting_unverified',
  // 'ON' / 'DIM' / 'OFF' on a node holding a manual command; null on every
  // other point (controlProfileService.manualCommandOf).
  'manual_command',
  // ON / OFF / UNKNOWN under an open field report (operating_state is
  // LIFECYCLE there); null on every other point.
  'lifecycle_operating_state',
  'health_validated_at',
  // An open fault's freshness (lanternStateService.faultFreshness): NEW,
  // RECONFIRMED, CARRIED_OVER or UNVERIFIED, with when it started and when a
  // reading last tested it.
  'fault_freshness',
  'fault_since',
  'fault_checked_at',
  // Newly Installed (lanternStateService.installationOf): the installation
  // date, where it came from, and whether it is within the highlight period
  // (summary.newly_installed_days).
  'installed_at',
  'installed_source',
  'newly_installed',
  'power_loss_status',
  'blackout_status',
  'blackout_group_id',
  'blackout_incident_id',
  // The blackout group (blackoutClusterService) this lantern is part of; the
  // browser matches it like a group name. Null on every other point.
  'blackout_cluster_id',
];
const MAP_OVERVIEW_ZONE_FIELDS = [
  'zone_id',
  'zone_name',
  'jalan',
  'parlimen',
  'total',
  'on',
  'off',
  'offline',
  'power_loss',
  'supply_fault',
  'day_burner',
  'node_fault',
  'sensor_fault',
  'asset_fault',
  'dim',
  'faulty',
  'severity',
  'center',
  'latest_update',
];
const MAP_DENSITY_RADIUS_METERS = 45;
const MAP_DENSITY_ORIGIN_LNG = 101.4;
const MAP_DENSITY_ORIGIN_LAT = 2.9;
const MAP_DENSITY_MID_LAT = 3.14;
const MAP_DENSITY_METERS_PER_DEGREE_LAT = 111320;
const MAP_DENSITY_METERS_PER_DEGREE_LNG =
  MAP_DENSITY_METERS_PER_DEGREE_LAT * Math.cos((MAP_DENSITY_MID_LAT * Math.PI) / 180);

function isUnscopedOverviewQuery(query = {}) {
  return OVERVIEW_DATA_QUERY_FIELDS.every((field) => {
    const value = query[field];
    if (value === undefined || value === null || String(value).trim() === '') return true;
    // Read through the same normalization the filter applies, so a caller
    // asking for "ALL" is recognised as the unscoped query it actually is
    // rather than being filed as a scoped slot of its own.
    return field === 'parlimen' && !normalizeParlimenFilter(value);
  });
}

export function overviewSnapshotCacheKey(query = {}) {
  const unscoped = isUnscopedOverviewQuery(query);
  // Neither the unscoped view nor a parliament-scoped one carries the
  // revision: a write must not force either back onto its slow rebuild path
  // (see OVERVIEW_SNAPSHOT_UNSCOPED_CACHE_TTL_MS for the full reasoning).
  // They age out on their TTL instead, and what a request actually serves is
  // never that stale regardless -- withFreshOverviewOverlay re-applies the
  // current rule-state overlay and re-resolves every point's status, its
  // freshness, and the zone/parliament/summary counters before responding.
  // Only fleet membership and raw telemetry values ride the base snapshot.
  //
  // Filters narrower than a parliament (search, group, node class) are not
  // warmed and are not on the click path, so they keep the strict behaviour.
  const scopedToParliamentOnly = OVERVIEW_DATA_QUERY_FIELDS.every((field) => {
    if (field === 'parlimen') return true;
    const value = query[field];
    return value === undefined || value === null || String(value).trim() === '';
  });
  const values =
    unscoped || scopedToParliamentOnly ? {} : { revision: getLanternOverviewRevision() };
  for (const field of OVERVIEW_DATA_QUERY_FIELDS) {
    const value = query[field];
    if (value === undefined || value === null || String(value).trim() === '') continue;
    // `parlimen` is keyed by the name the FILTER resolves to, not by the
    // spelling the caller happened to use. "Parlimen Cheras" (what the map
    // sends) and "CHERAS" (what overviewWarmCron sends) select exactly the
    // same lanterns, but keying on the raw string filed them as two separate
    // snapshots -- so the cron spent every cycle warming eleven slots no
    // client ever read, and a real parliament click still paid a full 1-10s
    // rebuild whenever its own slot had aged past the 90s TTL. That rebuild
    // is the window in which the map has only its issue-scoped bootstrap
    // points to draw, which is why a freshly-clicked parliament sometimes
    // showed faults and nothing else.
    if (field === 'parlimen') {
      const normalized = normalizeParlimenFilter(value);
      // "ALL"/"UNKNOWN" normalize away to no filter at all, so they must not
      // claim a slot of their own either.
      if (normalized) values[field] = normalized;
      continue;
    }
    values[field] = String(value).trim();
  }
  return JSON.stringify(values);
}

function getCachedOverviewSnapshot(query = {}, { allowStale = true } = {}) {
  const key = overviewSnapshotCacheKey(query);
  const ttl = overviewSnapshotTtlFor(
    key,
    isUnscopedOverviewQuery(query)
      ? OVERVIEW_SNAPSHOT_UNSCOPED_CACHE_TTL_MS
      : OVERVIEW_SNAPSHOT_CACHE_TTL_MS,
  );
  const cached = overviewSnapshotCache.get(key);
  if (!cached) return { key, inFlight: null, snapshot: null };
  const ageMs = Date.now() - cached.createdAt;

  // Serve what we have, refresh behind it.
  //
  // A rebuild used to make every request for that slot wait on it: the entry
  // was replaced with { inFlight, snapshot: null } and this read checked
  // inFlight first, so the good snapshot that had been sitting there was
  // discarded before the work even started. The warm cron rebuilds each
  // parliament as its TTL rolls over, which meant a click landing in that
  // window paid the whole 1-10s rebuild for a snapshot the server already
  // had. That is the "press a parliament, wait ten seconds" case.
  //
  // A rebuild now keeps the previous snapshot alongside it (see
  // beginOverviewSnapshotBuild) and it is served immediately. What a caller
  // gets back is never as stale as it sounds either: withFreshOverviewOverlay
  // re-applies the rule-state overlay and re-resolves every point's status,
  // its freshness and the counters before responding, so only fleet
  // membership and raw telemetry values ride the base snapshot.
  if (cached.snapshot && ageMs < ttl) {
    return { key, inFlight: null, snapshot: cached.snapshot, isStale: false };
  }
  if (allowStale && cached.snapshot && ageMs < ttl + OVERVIEW_SNAPSHOT_SERVE_STALE_MS) {
    // Past its TTL but still worth serving while something rebuilds it.
    // `shouldRefresh` asks the caller to start that rebuild if nobody has.
    return {
      key,
      inFlight: null,
      snapshot: cached.snapshot,
      isStale: true,
      shouldRefresh: !cached.inFlight,
    };
  }
  if (cached.inFlight) {
    return { key, inFlight: cached.inFlight, snapshot: null };
  }
  // A caller that may not serve stale (a background rebuild, the warm job's
  // freshness check) gets nothing to reuse, but a snapshot still inside the
  // serve-stale bound stays in the slot: beginOverviewSnapshotBuild carries it
  // through the rebuild for everyone else. Deleting it here made every
  // request wait on the rebuild -- four minutes at 19:00 on 19 Oct, so
  // Seputeh and the city view kept their 18:50 data across the switch-on.
  if (cached.snapshot && ageMs < ttl + OVERVIEW_SNAPSHOT_SERVE_STALE_MS) {
    return { key, inFlight: null, snapshot: null };
  }
  overviewSnapshotCache.delete(key);
  return { key, inFlight: null, snapshot: null };
}

// Lets the warm cron check whether the (long-lived) unscoped slot still
// needs rebuilding without triggering a build itself -- rebuilding it every
// ~60s cycle when its TTL is ~180s would waste ~16s of every cycle on work
// the cache doesn't need yet.
export function isOverviewSnapshotFresh(query = {}) {
  // Strictly "inside its TTL", not "servable". Reading the serve-stale path
  // as fresh would tell the warm cron a slot needs nothing and leave it
  // ageing behind the serve-stale bound forever.
  const cached = getCachedOverviewSnapshot(query, { allowStale: false });
  return Boolean(cached.snapshot);
}

// The fleet itself changed: canonicalNodeAdoptionService gave nodes a devices
// row, so they leave the SELMOS side of the merge. Membership is the one thing
// the overlay cannot refresh on a cached base snapshot, and waiting out the
// TTL left adopted lanterns on SELMOS for up to 13 minutes. Every slot is
// marked as just past its TTL instead: it is still served, and the next
// request or the warm cron rebuilds it behind that, the path a TTL rollover
// takes anyway.
export function expireOverviewSnapshotsForFleetChange() {
  const now = Date.now();
  let expired = 0;
  for (const [key, cached] of overviewSnapshotCache) {
    if (!cached?.snapshot) continue;
    let query = {};
    try {
      query = JSON.parse(key) || {};
    } catch {
      query = {};
    }
    const ttl = overviewSnapshotTtlFor(
      key,
      isUnscopedOverviewQuery(query)
        ? OVERVIEW_SNAPSHOT_UNSCOPED_CACHE_TTL_MS
        : OVERVIEW_SNAPSHOT_CACHE_TTL_MS,
    );
    overviewSnapshotCache.set(key, {
      ...cached,
      createdAt: Math.min(cached.createdAt, now - ttl - 1),
    });
    expired += 1;
  }
  return expired;
}

// The snapshot cache's internals, exposed for tests only. Its serve-stale
// behaviour is a property of how these three interact, and driving them
// directly is the only way to assert it without standing up a database.
export const __overviewCacheTestHooks = {
  primeOverviewSnapshotForTest: (key, snapshot) => cacheOverviewSnapshot(key, snapshot),
  beginOverviewSnapshotBuildForTest: (key) => beginOverviewSnapshotBuild(key),
  getCachedOverviewSnapshotForTest: (query, options) => getCachedOverviewSnapshot(query, options),
  failOverviewSnapshotBuildForTest: (key, build, error) =>
    failOverviewSnapshotBuild(key, build, error),
  clearOverviewSnapshotForTest: (key) => overviewSnapshotCache.delete(key),
};

function beginOverviewSnapshotBuild(key) {
  let resolve;
  let reject;
  const inFlight = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  // The request performing the build reports its own error through Express;
  // this handler prevents an unobserved rejection when no second request was
  // waiting on the shared promise.
  inFlight.catch(() => {});
  // Carry the previous snapshot (and its age) through the rebuild rather
  // than blanking the slot. Everything that asks for this key while the
  // rebuild runs is then answered from it instead of queueing behind the
  // work -- see getCachedOverviewSnapshot.
  const previous = overviewSnapshotCache.get(key);
  overviewSnapshotCache.set(key, {
    createdAt: previous?.snapshot ? previous.createdAt : Date.now(),
    inFlight,
    snapshot: previous?.snapshot || null,
  });
  return { inFlight, reject, resolve };
}

function failOverviewSnapshotBuild(key, pendingBuild, error) {
  const cached = overviewSnapshotCache.get(key);
  if (cached?.inFlight === pendingBuild?.inFlight) {
    // A failed rebuild must not take the previous snapshot down with it --
    // serving the last good one beats serving nothing while the next attempt
    // is made. Only a slot that never had one is dropped.
    if (cached.snapshot) {
      overviewSnapshotCache.set(key, { createdAt: cached.createdAt, snapshot: cached.snapshot });
    } else {
      overviewSnapshotCache.delete(key);
    }
  }
  pendingBuild?.reject(error);
}

function cacheOverviewSnapshot(key, snapshot) {
  overviewSnapshotCache.set(key, { createdAt: Date.now(), snapshot });
  if (overviewSnapshotCache.size <= OVERVIEW_SNAPSHOT_CACHE_MAX_ENTRIES) return;
  const oldestKey = overviewSnapshotCache.keys().next().value;
  if (oldestKey !== undefined) overviewSnapshotCache.delete(oldestKey);
}

/*
 * The city and area snapshots kept across a restart (services/
 * overviewSnapshotStore.js). Saved every OVERVIEW_STORE_SAVE_EVERY_MS when
 * they changed; read back at start-up as already past their lifetime, so the
 * first requests are answered from them at once and the warm-up rebuilds them
 * behind that. A request arriving while they are being read waits for that
 * (a few seconds at most) rather than starting a cold rebuild of its own.
 */
const OVERVIEW_STORE_SAVE_EVERY_MS = 5 * 60_000;
const OVERVIEW_STORE_MAX_AGE_MS = 2 * 60 * 60_000;
const OVERVIEW_RESTORE_WAIT_MS = 10_000;
const savedOverviewSnapshots = new WeakSet();
let overviewRestore = null;
let overviewRestoreDone = true;

// The unscoped city view and the eleven parliament views: what the map asks for.
const isStorableOverviewKey = (key) => {
  try {
    return Object.keys(JSON.parse(key) || {}).every((field) => field === 'parlimen');
  } catch {
    return false;
  }
};

export function restoreOverviewSnapshotsAtStartup() {
  overviewRestoreDone = false;
  const startedAt = Date.now();
  overviewRestore = (async () => {
    const saved = await loadOverviewSnapshots({ maxAgeMs: OVERVIEW_STORE_MAX_AGE_MS });
    let restored = 0;
    for (const { cacheKey, snapshot } of saved) {
      const current = overviewSnapshotCache.get(cacheKey);
      if (!snapshot?.points?.length || current?.snapshot || !isStorableOverviewKey(cacheKey))
        continue;
      let query = {};
      try {
        query = JSON.parse(cacheKey) || {};
      } catch {
        query = {};
      }
      const ttl = overviewSnapshotTtlFor(
        cacheKey,
        isUnscopedOverviewQuery(query)
          ? OVERVIEW_SNAPSHOT_UNSCOPED_CACHE_TTL_MS
          : OVERVIEW_SNAPSHOT_CACHE_TTL_MS,
      );
      overviewSnapshotCache.set(cacheKey, {
        ...(current || {}),
        createdAt: Date.now() - ttl - 1,
        snapshot,
      });
      savedOverviewSnapshots.add(snapshot);
      restored += 1;
    }
    console.log(
      `[overview-store] restored ${restored} snapshot(s) in ${Date.now() - startedAt} ms`,
    );
  })()
    .catch((error) => console.warn('[overview-store] restore failed:', error.message))
    .finally(() => {
      overviewRestoreDone = true;
    });
  return overviewRestore;
}

function waitForOverviewRestore() {
  if (overviewRestoreDone || !overviewRestore) return null;
  return Promise.race([
    overviewRestore,
    new Promise((resolve) => {
      setTimeout(resolve, OVERVIEW_RESTORE_WAIT_MS).unref?.();
    }),
  ]);
}

let overviewStoreSaving = false;
async function saveChangedOverviewSnapshots() {
  if (overviewStoreSaving || !overviewRestoreDone) return;
  overviewStoreSaving = true;
  try {
    for (const [key, cached] of [...overviewSnapshotCache]) {
      const snapshot = cached?.snapshot;
      if (
        !snapshot?.points?.length ||
        !isStorableOverviewKey(key) ||
        savedOverviewSnapshots.has(snapshot)
      )
        continue;
      try {
        await saveOverviewSnapshot(key, cached.createdAt, snapshot);
        savedOverviewSnapshots.add(snapshot);
      } catch (error) {
        console.warn(`[overview-store] save of ${key} failed:`, error.message);
      }
    }
  } finally {
    overviewStoreSaving = false;
  }
}

export function startOverviewSnapshotStore({ everyMs = OVERVIEW_STORE_SAVE_EVERY_MS } = {}) {
  const timer = setInterval(() => {
    void saveChangedOverviewSnapshots();
  }, everyMs);
  timer.unref?.();
}

function mapDensityHexCoordinates(lng, lat, radiusMeters = MAP_DENSITY_RADIUS_METERS) {
  const dx = (lng - MAP_DENSITY_ORIGIN_LNG) * MAP_DENSITY_METERS_PER_DEGREE_LNG;
  const dy = (lat - MAP_DENSITY_ORIGIN_LAT) * MAP_DENSITY_METERS_PER_DEGREE_LAT;
  const q = ((Math.sqrt(3) / 3) * dx - (1 / 3) * dy) / radiusMeters;
  const r = ((2 / 3) * dy) / radiusMeters;
  const s = -q - r;
  let roundedQ = Math.round(q);
  let roundedR = Math.round(r);
  const roundedS = Math.round(s);
  const qDiff = Math.abs(roundedQ - q);
  const rDiff = Math.abs(roundedR - r);
  const sDiff = Math.abs(roundedS - s);
  if (qDiff > rDiff && qDiff > sDiff) roundedQ = -roundedR - roundedS;
  else if (rDiff > sDiff) roundedR = -roundedQ - roundedS;
  return [roundedQ, roundedR];
}

function buildMapDensitySnapshot(points = []) {
  const counts = new Map();
  for (const point of points) {
    const lng = Number(point.lng);
    const lat = Number(point.lat);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    const [q, r] = mapDensityHexCoordinates(lng, lat);
    const key = `${q},${r}`;
    const existing = counts.get(key);
    if (existing) existing[2] += 1;
    else counts.set(key, [q, r, 1]);
  }
  return {
    version: 1,
    radius_meters: MAP_DENSITY_RADIUS_METERS,
    origin_lng: MAP_DENSITY_ORIGIN_LNG,
    origin_lat: MAP_DENSITY_ORIGIN_LAT,
    mid_lat: MAP_DENSITY_MID_LAT,
    total_points: points.length,
    bins: [...counts.values()].sort((left, right) => left[0] - right[0] || left[1] - right[1]),
  };
}

// points_scope=issues must transfer exactly the lanterns the summary counters
// call issues. This used to be gated on a hand-maintained rule-id allowlist
// (R04-R16), which silently dropped every lantern classified by a rule added
// after that list was written: R18 (RELAY_STUCK_CLOSED) faults were counted in
// status_counts and parliament_breakdown but never sent, so the full-map view
// drew fewer issue markers -- and reported a lower issue count -- than the same
// area's drill-in, which reads the full scoped snapshot.
//
// The resolved status already folds in controller staleness and lifecycle (see
// resolveOverviewLanternStatus), so bucketing it is both sufficient and the
// only way these two views cannot drift apart again.
export function isOverviewIssuePoint(point = {}) {
  return OVERVIEW_ISSUE_STATUS_BUCKET_SET.has(overviewStatusCountBucket(point.status));
}

function buildLanternOverviewWireResponse(snapshot, query = {}) {
  const includePoints = query.include_points !== 'false';
  const includeHeatmap = includePoints && query.include_heatmap !== 'false';
  const compactPointMode = String(query.compact_points || '')
    .trim()
    .toLowerCase();
  const compactPoints = includePoints && ['true', 'packed'].includes(compactPointMode);
  const packedPoints = includePoints && compactPointMode === 'packed';
  const pointScope = String(query.points_scope || 'all')
    .trim()
    .toLowerCase();
  const pointProfile = String(query.point_profile || '')
    .trim()
    .toLowerCase();
  const zoneProfile = String(query.zone_profile || '')
    .trim()
    .toLowerCase();
  const payload = { ...snapshot.response };

  if (zoneProfile === 'map') {
    payload.zone_fields = MAP_OVERVIEW_ZONE_FIELDS;
    payload.zones = (snapshot.response.zones || []).map((zone) =>
      MAP_OVERVIEW_ZONE_FIELDS.map((field) => zone[field] ?? null),
    );
  }

  if (query.include_density === 'true') {
    payload.lantern_density = snapshot.density;
  }
  if (!includePoints) return payload;

  const responsePoints =
    pointScope === 'issues' ? snapshot.points.filter(isOverviewIssuePoint) : snapshot.points;

  if (packedPoints) {
    const pointFields =
      pointProfile === 'map'
        ? MAP_LANTERN_POINT_FIELDS
        : Object.keys(responsePoints[0] || snapshot.points[0] || {});
    payload.lantern_point_fields = pointFields;
    payload.lantern_light_points = responsePoints.map((point) =>
      pointFields.map((field) => point[field] ?? null),
    );
  } else {
    payload.lantern_light_points = compactPoints
      ? responsePoints.map((point) =>
          Object.fromEntries(
            Object.entries(point).filter(
              ([, value]) => value !== null && value !== undefined && value !== '',
            ),
          ),
        )
      : responsePoints;
  }

  if (includeHeatmap)
    payload.heatmap_points = responsePoints.map((point) => ({
      lantern_id: point.lantern_id,
      lat: point.lat,
      lng: point.lng,
      intensity:
        point.status === 'blackout'
          ? 1
          : point.status === 'dim'
            ? 0.64
            : point.status === 'offline'
              ? 0
              : 0.72,
      status: point.status,
      current_state: point.current_state,
      parlimen: point.parlimen || 'Unknown',
      jalan: point.jalan || null,
      last_seen: point.last_seen || null,
      heartbeat_age_seconds: point.heartbeat_age_seconds ?? null,
    }));

  return payload;
}

// Used by the other analytics modules.
export {
  beginOverviewSnapshotBuild,
  buildLanternOverviewWireResponse,
  buildMapDensitySnapshot,
  cacheOverviewSnapshot,
  failOverviewSnapshotBuild,
  getCachedOverviewSnapshot,
  overviewSnapshotCache,
  waitForOverviewRestore,
};
