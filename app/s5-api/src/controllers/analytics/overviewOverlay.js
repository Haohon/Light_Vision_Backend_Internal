/*
 * The live overlay on a snapshot, kept current behind the responses, and the
 * finished response bodies.
 *
 * Moved verbatim out of analyticsController.js (split 30 Oct 2026). That file
 * still exports every name it did, so its importers are unchanged.
 */
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { RULESET_VERSION } from '../../services/streetlightRuleEngine.js';
import {
  applyFieldReportOverlay,
  fieldReportRevision,
  loadRecentReplacements,
} from '../../services/lanternFieldReportService.js';
import { applyLatePowerOnOverlay, latePowerOnRevision } from '../../services/latePowerOnService.js';
import {
  applyLanternStateOverlay,
  lanternStateRevision,
  loadInstalledAssets,
  loadLanternStates,
} from '../../services/lanternStateService.js';
import {
  countControlTargets,
  loadControlProfiles,
  manualCommandOf,
} from '../../services/controlProfileService.js';
import {
  currentNewlyInstalledDays,
  loadAssetLifecycleSettings,
} from '../../services/assetLifecycleSettingsService.js';
import {
  applyBlackoutClusterOverlay,
  blackoutClusterRevision,
  loadBlackoutClusterOverlay,
} from '../../services/blackoutClusterService.js';
import { isFreshTelemetryTime, isUsableObservationTime, lastReadingMs } from './shared.js';
import { applyFreshRuleStateOverlay } from './ruleStateOverlay.js';
import {
  countOverviewOffReason,
  countOverviewWarnings,
  emptyOverviewOffReasonCounts,
  eveningSwitchOnHeldState,
  lanternDataFreshness,
  overviewOffReason,
  overviewSeverity,
  overviewStatusCountBucket,
  resolveObservedOverviewLanternStatus,
  sumOverviewIssueCounts,
} from './overviewStatus.js';
import { buildLanternOverviewWireResponse, overviewSnapshotCache } from './overviewSnapshot.js';

// applyFreshRuleStateOverlay's DB fetch is memoized (see
// getRuleStateCacheShared), but rebuilding the identity map and re-scanning
// every row in JS to apply it is still real per-request cost at ~40k rows.
// `cacheKey` is the same overviewSnapshotCacheKey used by the base snapshot
// cache, so it only changes when the underlying data actually could have
// (a revision bump or a different query scope) -- safe to memoize the fully
// overlaid result against it for a short window without serving anything
// staler than the base snapshot itself already allows.
const OVERVIEW_FRESH_OVERLAY_CACHE_TTL_MS = Math.max(
  1_000,
  Number(process.env.ANALYTICS_OVERVIEW_OVERLAY_CACHE_TTL_MS || 15_000),
);
// On the unscoped/full-KL snapshot (~40k points), rebuilding this overlay
// costs several seconds -- longer than the 3s TTL above, so it never
// actually got reused for that one query shape: every request found its
// own build already "expired" by the time the previous one finished, and
// paid the full rebuild again. Parliament-scoped snapshots are small enough
// that the 3s window works fine as-is. Same tradeoff already accepted for
// the base snapshot cache (see OVERVIEW_SNAPSHOT_UNSCOPED_CACHE_TTL_MS):
// slightly staler fault overlay on the heaviest view in exchange for it
// actually being fast.
const OVERVIEW_FRESH_OVERLAY_LARGE_SNAPSHOT_THRESHOLD = 5_000;
const OVERVIEW_FRESH_OVERLAY_LARGE_CACHE_TTL_MS = Math.max(
  OVERVIEW_FRESH_OVERLAY_CACHE_TTL_MS,
  Number(process.env.ANALYTICS_OVERVIEW_OVERLAY_LARGE_CACHE_TTL_MS || 30_000),
);
const OVERVIEW_FRESH_OVERLAY_CACHE_MAX_ENTRIES = 32;
// How old an overlay may be and still be answered from while it is rebuilt
// behind the response (withFreshOverviewOverlay).
const OVERVIEW_FRESH_OVERLAY_SERVE_STALE_MS = Math.max(
  0,
  Number(process.env.ANALYTICS_OVERVIEW_OVERLAY_SERVE_STALE_MS || 120_000),
);
// A view asked for in this window is kept current in the background, checked
// every OVERVIEW_FRESH_OVERLAY_WARM_EVERY_MS.
const OVERVIEW_FRESH_OVERLAY_KEEP_WARM_MS = 3 * 60_000;
const OVERVIEW_FRESH_OVERLAY_WARM_EVERY_MS = 2_000;
const freshOverlayCache = new Map();

function emptyOverviewStatusCounts() {
  return {
    on: 0,
    dim: 0,
    off: 0,
    critical: 0,
    lantern_fault: 0,
    supply_fault: 0,
    day_burner: 0,
    node_fault: 0,
    sensor_fault: 0,
    asset_fault: 0,
    incomplete_telemetry: 0,
    offline: 0,
  };
}

// applyFreshRuleStateOverlay only overwrites the raw rule-engine fields
// (active_rule_id, health_status, lifecycle_status, effective_command, ...);
// it never recomputes the point's own resolved `status`/`current_state`, so a
// stale rule latch clearing does not by itself change what a cached point
// reports. Re-run the same single-authority resolver (`resolveOverviewLanternStatus`,
// used at snapshot-build time) against each point's now-fresh rule fields, so
// a corrected classification is actually reflected before the summary is
// re-aggregated below.
function refreshOverviewPointStatuses(points, nowMs = Date.now()) {
  for (const point of points) {
    const observed = resolveObservedOverviewLanternStatus(point, point.controller_status, nowMs);
    // Before the evening switch-on a lit lantern is served OFF; the state it
    // takes at 19:00 rides along (see isBeforeEveningSwitchOn).
    const heldState = eveningSwitchOnHeldState(point, observed, nowMs);
    const status = heldState ? 'off' : observed;
    point.status = status;
    point.current_state = status;
    point.switch_on_state = heldState;

    // Freshness ages against the wall clock while a snapshot sits in cache,
    // so it is re-resolved here alongside the status. Leaving it frozen let a
    // point report `is_stale: false` well after its heartbeat had aged out.
    // `lamp_state` is deliberately NOT rewritten: it is the raw provider
    // token that overviewStatusForFeature reads as a last-resort fallback,
    // and feeding the resolved status back into it would let one resolve
    // pass ratchet the next one.
    // applyFreshRuleStateOverlay has just rewritten warning_rule_id on this
    // point from the current rule state, so nothing to re-derive here -- but
    // the status above must have been resolved with it in hand, which is why
    // overviewStatusForFeature reads active_rule_id rather than this field.
    const freshness = lanternDataFreshness(point, nowMs);
    point.data_freshness = freshness;
    point.is_stale = freshness !== 'FRESH';
    point.is_online = freshness === 'FRESH';
    point.availability_status = freshness === 'FRESH' ? 'ONLINE' : 'STALE';
    // Last, because it reads both the status and the freshness just resolved.
    // It also follows the clock, so a cached snapshot's OFF lanterns move
    // between scheduled and not at 19:00 and 07:00 without a rebuild.
    point.off_reason = overviewOffReason(point, nowMs);
  }
  return points;
}

// Zone rollups are built once at snapshot time from the same features the
// points come from, but the overlay below refreshes only the points and the
// summary. A cached snapshot served minutes later therefore mixed refreshed
// parliament/summary counters with frozen zone counters, so a group card could
// still report a fault its own parliament header had already cleared. Re-bucket
// the refreshed points onto the same zone keys the build used, so every level
// of the map -- lantern, group, parliament, city -- reports one classification.
//
// Blackout stays untouched: it is a persisted group lifecycle overlaid from
// DeviceAlert further down, not a per-lantern classification.
function overviewZoneKeyParts(parlimen, group, jalan) {
  const parlimenName = String(parlimen || 'Unknown').trim() || 'Unknown';
  const zoneName =
    String(group || '').trim() || String(jalan || '').trim() || parlimenName || 'Unknown';
  return `${parlimenName.toUpperCase()}|${zoneName.toUpperCase()}`;
}

function refreshOverviewZoneCounts(zones, points) {
  if (!Array.isArray(zones) || !zones.length) return zones;

  const freshByZone = new Map();
  for (const point of points) {
    const key = overviewZoneKeyParts(
      point.parlimen,
      point.blackout_group_id || point.group_id,
      point.jalan,
    );
    let counts = freshByZone.get(key);
    if (!counts) {
      counts = {
        on: 0,
        dim: 0,
        off: 0,
        offline: 0,
        active: 0,
        power_loss: 0,
        supply_fault: 0,
        day_burner: 0,
        node_fault: 0,
        sensor_fault: 0,
        asset_fault: 0,
        faulty: 0,
        under_observation: 0,
      };
      freshByZone.set(key, counts);
    }
    const status = String(point.status || '')
      .trim()
      .toLowerCase();
    if (status === 'on') {
      counts.on += 1;
      counts.active += 1;
    } else if (status === 'dim') {
      counts.dim += 1;
      counts.active += 1;
    } else if (status === 'off') counts.off += 1;
    else if (status === 'offline' || status === 'unknown') counts.offline += 1;
    else if (status === 'power_loss' || status === 'blackout') counts.power_loss += 1;
    else if (status === 'supply_fault') counts.supply_fault += 1;
    else if (status === 'day_burning' || status === 'day_burner') counts.day_burner += 1;
    else if (status === 'node_fault') counts.node_fault += 1;
    else if (status === 'sensor_fault') counts.sensor_fault += 1;
    else if (status === 'asset_fault') counts.asset_fault += 1;
    else if (status === 'faulty' || status === 'lantern_fault') counts.faulty += 1;
    else if (status === 'pending_confirmation') counts.under_observation += 1;
  }

  return zones.map((zone) => {
    const fresh = freshByZone.get(overviewZoneKeyParts(zone.parlimen, zone.zone_name, zone.jalan));
    // A zone with no matching points is a synthesized blackout group, not a
    // zone that just emptied; leave it exactly as the build left it.
    if (!fresh) return zone;
    const total = Number(zone.total || 0);
    const availability = total > 0 ? ((total - fresh.offline) / total) * 100 : 0;
    const blackout = Number(zone.blackout || 0);
    return {
      ...zone,
      ...fresh,
      availability_percent: Number(availability.toFixed(1)),
      severity:
        blackout > 0
          ? 'critical'
          : overviewSeverity({
              blackout,
              powerLoss: fresh.power_loss,
              supplyFault: fresh.supply_fault,
              faulty: fresh.faulty,
              total,
            }),
    };
  });
}

// summary.status_counts / summary.parliament_breakdown were previously
// computed once at snapshot-build time and then served frozen from
// `snapshot.response` on every subsequent cache hit, even though
// withFreshOverviewOverlay refreshes `snapshot.points` on a much shorter
// cycle. That gap meant the city-wide sidebar's per-parliament "on" counts
// (sourced from parliament_breakdown) could disagree for minutes with the
// same parliament's own detail view (which reflects live per-lantern
// classification) -- most visibly right after a rule-engine fix corrects a
// wave of previously-latched faults. Recompute both from the same
// freshly-overlaid points so they can never drift apart again.
function computeFreshOverviewSummaryCounts(
  points,
  previousParliamentBreakdown = [],
  nowMs = Date.now(),
) {
  const statusCounts = points.reduce((counts, point) => {
    counts[overviewStatusCountBucket(point.status)] += 1;
    return counts;
  }, emptyOverviewStatusCounts());
  // A breakdown of the OFF lanterns above, not a partition of all of them:
  // an OFF lantern with no nameable reason is counted in neither.
  const offReasonCounts = points.reduce((counts, point) => {
    countOverviewOffReason(counts, point);
    return counts;
  }, emptyOverviewOffReasonCounts());

  const blackoutGroupCountByKey = new Map(
    (previousParliamentBreakdown || []).map((bucket) => [
      String(bucket.parlimen || '')
        .trim()
        .toUpperCase(),
      bucket.blackout_group_count || 0,
    ]),
  );
  const parliamentMap = new Map();
  for (const point of points) {
    const parlimen = String(point.parlimen || 'Unknown').trim() || 'Unknown';
    const key = parlimen
      .replace(/^PARLIMEN\s+/i, '')
      .trim()
      .toUpperCase();
    const bucket = parliamentMap.get(key) || {
      parlimen,
      total_lanterns: 0,
      status_counts: emptyOverviewStatusCounts(),
      // The freshness axis, rebuilt here alongside status_counts so a cached
      // snapshot's refreshed breakdown carries both. They partition the same
      // lanterns two different ways and must never be subtracted from one
      // another.
      fresh_count: 0,
      stale_count: 0,
      off_reason_counts: emptyOverviewOffReasonCounts(),
      // Blackout-group correlation isn't part of this per-point refresh; carry
      // the last computed value forward rather than silently zeroing it.
      blackout_group_count: blackoutGroupCountByKey.get(key) || 0,
      // The stored operating state (lanternStateService), when the overlay
      // stamped one: ON / OFF / UNKNOWN / LIFECYCLE.
      operating_counts: { ON: 0, OFF: 0, UNKNOWN: 0, LIFECYCLE: 0 },
    };
    bucket.total_lanterns += 1;
    bucket.status_counts[overviewStatusCountBucket(point.status)] += 1;
    if (point.operating_state && bucket.operating_counts[point.operating_state] !== undefined) {
      bucket.operating_counts[point.operating_state] += 1;
    }
    // Fresh telemetry: reported since the last 18:30 (user, 12 Nov 2026).
    if (isFreshTelemetryTime(lastReadingMs(point), nowMs)) bucket.fresh_count += 1;
    else bucket.stale_count += 1;
    countOverviewOffReason(bucket.off_reason_counts, point);
    parliamentMap.set(key, bucket);
  }
  const parliamentBreakdown = [...parliamentMap.values()]
    .map((bucket) => ({
      ...bucket,
      issues: sumOverviewIssueCounts(bucket.status_counts),
    }))
    .sort((a, b) => a.parlimen.localeCompare(b.parlimen));

  return { statusCounts, offReasonCounts, parliamentBreakdown };
}

// Applies applyFreshRuleStateOverlay onto a shallow-cloned copy of a cached
// lanternOverview snapshot's points, so every response -- cache-hit,
// in-flight, or freshly built -- carries the freshest possible rule-engine
// fields. The snapshot object stored in overviewSnapshotCache is never
// mutated: only the copy handed back to the caller is refreshed, so the
// expensive base computation cached in `cacheOverviewSnapshot` is unaffected.
// Controller and sensor diagnostics -- R05 AC voltage sensor, R06 GPS time,
// R07 ZCD sensor, R17 controller not switching on -- and the R10 warning.
// An account without map.diagnostics (the DBKL role) is shown the map
// without them: each such lantern is presented by its own reading, ON or OFF,
// exactly as if no rule had fired, and no warning is attached. Done on the
// overlay's private copy of the points, before statuses and counts are
// resolved, so the points, every summary counter, the zone rollups and the
// incident list all agree for that audience. The shared snapshot is never
// touched.
export const MAP_DIAGNOSTIC_RULE_IDS = Object.freeze([
  'R05',
  'R06',
  'R07',
  'R16',
  'R17',
  'R19',
  'R20',
]);
const MAP_DIAGNOSTIC_ISSUE_TYPES = new Set(['node_fault', 'sensor_fault']);

export function hideDiagnosticsOnPoint(point) {
  const ruleId = String(point.active_rule_id || '').toUpperCase();
  if (MAP_DIAGNOSTIC_RULE_IDS.includes(ruleId)) {
    Object.assign(point, {
      rule_id: null,
      active_rule_id: null,
      candidate_rule_id: null,
      lifecycle_status: 'NORMAL',
      rule_category: null,
      health_status: 'NORMAL',
      fault_code: null,
      fault_domain: null,
      severity: 'normal',
      priority: null,
      lantern_faulty: false,
      lantern_fault: 0,
      lantern_fault_code: null,
      lantern_fault_label: null,
      lantern_fault_status: 'NORMAL',
      is_faulty: false,
    });
  }
  if (MAP_DIAGNOSTIC_ISSUE_TYPES.has(String(point.issue_status || '').toLowerCase()))
    point.issue_status = null;
  if (Array.isArray(point.secondary_faults) && point.secondary_faults.length) {
    point.secondary_faults = point.secondary_faults.filter(
      (fault) =>
        !MAP_DIAGNOSTIC_RULE_IDS.includes(String(fault?.rule_id || fault || '').toUpperCase()) &&
        String(fault?.rule_id || fault || '').toUpperCase() !== 'R10',
    );
  }
  point.warning_rule_id = null;
  point.warning_label = null;
  return point;
}

// Copies of the cached points for one overlay pass.
//
// A {...point} copy of these 82-field objects comes out in a layout V8 is very
// slow to write into: every field the passes below set cost ~10-45 us a point,
// so a city refresh (40,491 points) spent 3.3-4.4 s on the API's main thread,
// and every other request waited behind it (profiled 7 Oct; a 1 KB request
// stalled 4.5 s). A copy built as an object literal with fixed keys gets a
// compact, stable layout: the same passes took 0.28-0.30 s.
//
// One copier per key layout, made from the point's own keys in their own
// order, so a copy has exactly the properties of its original -- nothing
// gains a field, and hasOwnProperty answers the same. Built once per base
// snapshot (whose points are never mutated). Names that are not plain
// identifiers, or an unusual number of layouts, fall back to the spread.
const SAFE_POINT_FIELD_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const MAX_POINT_LAYOUTS = 64;
const spreadPointCopy = (point) => ({ ...point });
const pointCopiersBySnapshotPoints = new WeakMap();

function literalPointCopier(keys) {
  if (!keys.every((key) => SAFE_POINT_FIELD_NAME.test(key) && key !== '__proto__'))
    return spreadPointCopy;
  return new Function('p', `return {${keys.map((key) => `${key}: p.${key}`).join(', ')}};`);
}

function clonePointsForOverlay(points) {
  let copiers = pointCopiersBySnapshotPoints.get(points);
  if (!copiers) {
    const byLayout = new Map();
    copiers = new Array(points.length);
    for (let index = 0; index < points.length; index += 1) {
      const keys = Object.keys(points[index]);
      const layout = keys.join(',');
      let copier = byLayout.get(layout);
      if (!copier) {
        copier = byLayout.size < MAX_POINT_LAYOUTS ? literalPointCopier(keys) : spreadPointCopy;
        byLayout.set(layout, copier);
      }
      copiers[index] = copier;
    }
    pointCopiersBySnapshotPoints.set(points, copiers);
  }
  const copies = new Array(points.length);
  for (let index = 0; index < points.length; index += 1)
    copies[index] = copiers[index](points[index]);
  return copies;
}

/*
 * The newest reading among the points, for the summary's last_updated.
 *
 * The base snapshot works that out once, when it is built; the overlay then
 * copies newer readings onto its points (applyNewerReadingTelemetry) and the
 * figure was left behind. A base built from SELMOS rows kept SELMOS's last
 * delivery: on 12 Oct the Lembah Pantai panel said "updated 10D ago" while 107
 * of its lanterns had reported through their gateways that morning. A reading
 * stamped in the future (a wrong device clock) is ignored, as at build time.
 */
export function newestOverviewReadingIso(points = [], baseIso = null, nowMs = Date.now()) {
  const base = Date.parse(baseIso || '');
  let newest = Number.isFinite(base) ? base : null;
  for (const point of points) {
    const readingMs = Date.parse(point?.last_seen || point?.latest_update_at || '');
    if (!isUsableObservationTime(readingMs, nowMs)) continue;
    if (newest === null || readingMs > newest) newest = readingMs;
  }
  return newest === null ? baseIso || null : new Date(newest).toISOString();
}

// The revisions an overlay was built against: anything they cover changing
// makes it out of date.
function currentOverlayRevisions() {
  return {
    // A field report opened or closed.
    reportRevision: fieldReportRevision(),
    // A blackout group forming or closing.
    clusterRevision: blackoutClusterRevision(),
    // An evening's late power ON verdicts landing (latePowerOnService).
    lateRevision: latePowerOnRevision(),
    // A lantern's stored state changing (lanternStateService): a cycle
    // boundary or a heartbeat that moved it.
    stateRevision: lanternStateRevision(),
  };
}
const sameOverlayRevisions = (a = {}, b = {}) =>
  a.reportRevision === b.reportRevision &&
  a.clusterRevision === b.clusterRevision &&
  a.lateRevision === b.lateRevision &&
  a.stateRevision === b.stateRevision;
const overlayTtlFor = (snapshot) =>
  snapshot?.points?.length > OVERVIEW_FRESH_OVERLAY_LARGE_SNAPSHOT_THRESHOLD
    ? OVERVIEW_FRESH_OVERLAY_LARGE_CACHE_TTL_MS
    : OVERVIEW_FRESH_OVERLAY_CACHE_TTL_MS;
const isOverlayCurrent = (entry, snapshot, revisions, nowMs) =>
  Boolean(entry?.value) &&
  entry.base === snapshot &&
  sameOverlayRevisions(entry.revisions, revisions) &&
  nowMs - entry.at < overlayTtlFor(snapshot);

/*
 * The live overlay a response goes out with, never waited on once a view has
 * one (user, 29 Oct: "no a second of waiting the data"). Until then any
 * change -- a heartbeat moving a lantern's state, at night every few seconds
 * -- or the 15 / 30 s lifetime made the next request rebuild it while the
 * caller waited: 0.3-0.8 s an area, 0.5-1.4 s the city, so the map's minute
 * poll paid it almost every time. Now an out-of-date overlay is answered from
 * at once and rebuilt behind the response, and keepOverlaysWarm rebuilds the
 * views used in the last few minutes as soon as they go out of date, so what
 * is served is at most a rebuild (~1 s) behind. Only a view that has never
 * had one, or whose overlay is older than OVERVIEW_FRESH_OVERLAY_SERVE_STALE_MS,
 * waits.
 */
async function withFreshOverviewOverlay(
  snapshot,
  cacheKey = null,
  { hideDiagnostics = false } = {},
) {
  if (!snapshot?.points?.length) return snapshot;
  // Each audience has its own overlay result; the base snapshot is shared.
  const overlayKey = cacheKey && hideDiagnostics ? `${cacheKey}|without-diagnostics` : cacheKey;
  if (!overlayKey) return buildFreshOverviewOverlay(snapshot, { hideDiagnostics });
  const nowMs = Date.now();
  let entry = freshOverlayCache.get(overlayKey);
  if (!entry) {
    entry = { value: null, at: 0, base: null, revisions: null, refreshing: null };
    freshOverlayCache.set(overlayKey, entry);
    if (freshOverlayCache.size > OVERVIEW_FRESH_OVERLAY_CACHE_MAX_ENTRIES) {
      const oldestKey = freshOverlayCache.keys().next().value;
      if (oldestKey !== undefined && oldestKey !== overlayKey) freshOverlayCache.delete(oldestKey);
    }
  }
  entry.usedAt = nowMs;
  entry.snapshot = snapshot;
  entry.hideDiagnostics = hideDiagnostics;
  const revisions = currentOverlayRevisions();
  const mode = overlayServeMode(entry, snapshot, revisions, nowMs);
  if (mode === 'current') return entry.value;
  if (mode === 'stale') {
    refreshFreshOverlay(entry).catch(() => {});
    return entry.value;
  }
  return refreshFreshOverlay(entry, { reportRevision: revisions.reportRevision });
}

/*
 * How a request is answered from a view's overlay entry:
 *   current  as it is
 *   stale    from it at once, rebuilt behind the response
 *   rebuild  only after a rebuild: there is none yet, it is too old, or a
 *            field report was written since it was built.
 * The last (user, 23 Nov 2026: "show on map and hide is not working"): the
 * browser asks again the moment the operator clicks; answered from the old
 * overlay, the lantern stayed as it was until the next minute's poll, so the
 * button looked dead and was pressed again and again. Reports change by hand
 * and rarely: waiting the one rebuild (~1 s) costs nothing.
 */
export function overlayServeMode(
  entry,
  snapshot,
  revisions,
  nowMs,
  serveStaleMs = OVERVIEW_FRESH_OVERLAY_SERVE_STALE_MS,
) {
  if (isOverlayCurrent(entry, snapshot, revisions, nowMs)) return 'current';
  const reportChanged =
    Boolean(entry?.revisions) && entry.revisions.reportRevision !== revisions.reportRevision;
  if (!reportChanged && entry?.value && nowMs - entry.at < serveStaleMs) return 'stale';
  return 'rebuild';
}

// One rebuild at a time per view; a failed one keeps the last good overlay.
// A caller that needs the reports of `reportRevision` never takes a rebuild
// that started before them: it waits that one out and builds again.
function refreshFreshOverlay(entry, { reportRevision = null } = {}) {
  if (entry.refreshing) {
    if (reportRevision === null || entry.refreshingReportRevision === reportRevision) {
      return entry.refreshing;
    }
    return entry.refreshing
      .catch(() => {})
      .then(() =>
        entry.revisions?.reportRevision === reportRevision && entry.value
          ? entry.value
          : refreshFreshOverlay(entry, { reportRevision }),
      );
  }
  const snapshot = entry.snapshot;
  const revisions = currentOverlayRevisions();
  entry.refreshingReportRevision = revisions.reportRevision;
  const startedAt = Date.now();
  entry.refreshing = buildFreshOverviewOverlay(snapshot, { hideDiagnostics: entry.hideDiagnostics })
    .then((value) => {
      Object.assign(entry, { value, at: startedAt, base: snapshot, revisions });
      return value;
    })
    .finally(() => {
      entry.refreshing = null;
    });
  return entry.refreshing;
}

// Rebuilds, one after another, the overlays of views used in the last
// OVERVIEW_FRESH_OVERLAY_KEEP_WARM_MS that have gone out of date, so the next
// request finds a current one. A view's newest base snapshot is used.
let overlayWarmRunning = false;
async function keepOverlaysWarm() {
  if (overlayWarmRunning) return;
  overlayWarmRunning = true;
  try {
    for (const [overlayKey, entry] of [...freshOverlayCache]) {
      const nowMs = Date.now();
      if (!entry.value || nowMs - (entry.usedAt || 0) > OVERVIEW_FRESH_OVERLAY_KEEP_WARM_MS)
        continue;
      const baseKey = overlayKey.replace(/\|without-diagnostics$/, '');
      const newestBase = overviewSnapshotCache.get(baseKey)?.snapshot;
      if (newestBase?.points?.length) entry.snapshot = newestBase;
      if (isOverlayCurrent(entry, entry.snapshot, currentOverlayRevisions(), nowMs)) continue;
      try {
        const value = await refreshFreshOverlay(entry);
        await prepareOverviewWireBodies(value, entry);
      } catch (error) {
        console.warn('[overview] overlay refresh failed:', error?.message || error);
      }
    }
  } finally {
    overlayWarmRunning = false;
  }
}
setInterval(() => {
  void keepOverlaysWarm();
}, OVERVIEW_FRESH_OVERLAY_WARM_EVERY_MS).unref();

async function buildFreshOverviewOverlay(snapshot, { hideDiagnostics = false } = {}) {
  const points = clonePointsForOverlay(snapshot.points);
  await applyFreshRuleStateOverlay(points);
  // After the rule state, before the statuses are resolved: an open field
  // report outranks whatever the engine made of the last reading.
  await applyFieldReportOverlay(points);
  // Blackout groups from unexpected power cuts: members carry the group id,
  // and a group closed at today's switch-off stops its lanterns reading as
  // No power (see the service). Before the statuses are resolved.
  let blackoutClusters = null;
  try {
    blackoutClusters = await loadBlackoutClusterOverlay();
    applyBlackoutClusterOverlay(points, blackoutClusters);
  } catch (clusterErr) {
    console.warn('[analytics] blackout group overlay failed:', clusterErr.message);
  }
  if (hideDiagnostics) points.forEach(hideDiagnosticsOnPoint);
  // The supply reaching a lantern after its timetable switch-on: a site
  // issue of its own, stamped from the judged evening, never waited on.
  let latePowerOn = null;
  try {
    latePowerOn = applyLatePowerOnOverlay(points);
  } catch (lateErr) {
    console.warn('[analytics] late power ON overlay failed:', lateErr.message);
  }
  refreshOverviewPointStatuses(points);
  // Each lantern's stored health and operating state, resolved to what the
  // screens show (Schedule-Triggered Backend State Transition).
  let operatingCounts = null;
  let newlyInstalledDays = currentNewlyInstalledDays();
  try {
    const assets = await loadInstalledAssets().catch(() => new Map());
    newlyInstalledDays = (await loadAssetLifecycleSettings()).newly_installed.days;
    const replacements = await loadRecentReplacements().catch(() => new Map());
    operatingCounts = applyLanternStateOverlay(points, await loadLanternStates(), {
      hideDiagnostics,
      assets,
      newlyInstalledDays,
      replacements,
    });
  } catch (stateErr) {
    console.warn('[analytics] lantern state overlay failed:', stateErr.message);
  }
  // Control Profile (controlProfileService): the profiles the browser works
  // each lantern's target out from, each manual command, and the counts the
  // city view shows, which holds only fault points.
  let controlProfiles = null;
  let controlCounts = null;
  try {
    controlProfiles = await loadControlProfiles();
    const controlNowMs = Date.now();
    for (const point of points) point.manual_command = manualCommandOf(point, controlNowMs);
    controlCounts = countControlTargets(points, controlProfiles, controlNowMs);
  } catch (controlErr) {
    console.warn('[analytics] control profile overlay failed:', controlErr.message);
  }
  const { statusCounts, offReasonCounts, parliamentBreakdown } = computeFreshOverviewSummaryCounts(
    points,
    snapshot.response?.summary?.parliament_breakdown,
  );
  const response = snapshot.response
    ? {
        ...snapshot.response,
        zones: refreshOverviewZoneCounts(snapshot.response.zones, points),
        summary: {
          ...snapshot.response.summary,
          ruleset: RULESET_VERSION,
          status_counts: statusCounts,
          off_reason_counts: offReasonCounts,
          parliament_breakdown: parliamentBreakdown,
          critical: statusCounts.critical,
          power_loss: statusCounts.critical,
          supply_fault: statusCounts.supply_fault,
          day_burner: statusCounts.day_burner,
          node_fault: statusCounts.node_fault,
          sensor_fault: statusCounts.sensor_fault,
          asset_fault: statusCounts.asset_fault,
          lantern_faults: statusCounts.lantern_fault,
          // Blackout groups from unexpected power cuts, city-wide; the browser
          // narrows them to the area it shows.
          blackout_groups: blackoutClusters?.active || [],
          // Recounted here for the same reason status_counts is: the overlay
          // is what puts warning_rule_id on a point, so a warning count taken
          // before it ran would be zero.
          warning_counts: countOverviewWarnings(points),
          // { evening, ready, grace_minutes, lanterns, streets }: the Late power
          // ON row. ready is false until the evening shown has been judged.
          late_power_on: latePowerOn,
          // { ON, OFF, UNKNOWN, LIFECYCLE, inferred, faulty_on }: the stored
          // operating state of every lantern (lanternStateService).
          operating_counts: operatingCounts,
          // The Control Profile section: the timetables (P0 by default, with
          // any lantern or group profile) and, for the city view, the counts
          // { ON, DIM, OFF, TIMETABLE, MANUAL } as of this response.
          control_profiles: controlProfiles,
          control_counts: controlCounts,
          // The Newly Installed highlight period in force (set from the app):
          // the panel row and the lantern card name it.
          newly_installed_days: newlyInstalledDays,
          // The panel's "updated N ago": the newest reading after the overlay,
          // not only the newest one when the base snapshot was built.
          last_updated: newestOverviewReadingIso(points, snapshot.response.summary?.last_updated),
          // Rebuilt from the same refreshed points as status_counts, so the
          // two axes a cached snapshot reports always describe one instant.
          ...(() => {
            const fresh = parliamentBreakdown.reduce(
              (sum, b) => sum + Number(b.fresh_count || 0),
              0,
            );
            const stale = parliamentBreakdown.reduce(
              (sum, b) => sum + Number(b.stale_count || 0),
              0,
            );
            return {
              recent_heartbeats: fresh,
              no_recent_heartbeats: stale,
              stale_lanterns: stale,
              freshness_counts: { fresh, stale, missing: 0 },
            };
          })(),
        },
      }
    : snapshot.response;
  const audienceResponse =
    hideDiagnostics && response && Array.isArray(response.incidents)
      ? {
          ...response,
          incidents: response.incidents.filter(
            (incident) =>
              !MAP_DIAGNOSTIC_ISSUE_TYPES.has(String(incident?.type || '').toLowerCase()),
          ),
        }
      : response;
  return { ...snapshot, points, response: audienceResponse };
}

/*
 * The finished response for one overlay and one view, kept until the overlay
 * is replaced: the JSON and its brotli / gzip copies. Re-serialising and
 * re-compressing a 2-3 MB area payload took 0.1-0.15 s of every request,
 * cached overlay or not. Compressed at the compression middleware's own brotli
 * level, which steps aside for a body that already carries an encoding.
 */
const brotliCompressAsync = promisify(zlib.brotliCompress);
const gzipAsync = promisify(zlib.gzip);
const OVERVIEW_WIRE_QUERY_FIELDS = [
  'include_points',
  'include_heatmap',
  'compact_points',
  'points_scope',
  'point_profile',
  'zone_profile',
  'include_density',
];
const overviewWireKey = (query = {}) =>
  JSON.stringify(OVERVIEW_WIRE_QUERY_FIELDS.map((field) => query[field] ?? null));
const overviewWireBodies = new WeakMap();

function overviewWireBody(freshSnapshot, query) {
  let bodies = overviewWireBodies.get(freshSnapshot);
  if (!bodies) {
    bodies = new Map();
    overviewWireBodies.set(freshSnapshot, bodies);
  }
  const key = overviewWireKey(query);
  let body = bodies.get(key);
  if (!body) {
    const json = Buffer.from(
      JSON.stringify(buildLanternOverviewWireResponse(freshSnapshot, query)),
    );
    const hash = crypto.createHash('sha1').update(json).digest('base64').slice(0, 27);
    body = { json, etag: `W/"${json.length.toString(16)}-${hash}"`, encoded: {} };
    bodies.set(key, body);
  }
  return body;
}

function encodedOverviewBody(body, encoding) {
  if (!body.encoded[encoding]) {
    body.encoded[encoding] =
      encoding === 'br'
        ? brotliCompressAsync(body.json, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } })
        : gzipAsync(body.json);
    body.encoded[encoding].catch(() => {
      delete body.encoded[encoding];
    });
  }
  return body.encoded[encoding];
}

// The views a client asked an overlay for, so keepOverlaysWarm can have their
// bodies ready before the next request.
function noteOverviewWireQuery(cacheKey, hideDiagnostics, query) {
  const overlayKey = cacheKey && hideDiagnostics ? `${cacheKey}|without-diagnostics` : cacheKey;
  const entry = overlayKey ? freshOverlayCache.get(overlayKey) : null;
  if (!entry) return;
  entry.wireQueries ||= new Map();
  entry.wireQueries.set(overviewWireKey(query), { query, usedAt: Date.now() });
}

async function prepareOverviewWireBodies(freshSnapshot, entry) {
  if (!freshSnapshot || !entry?.wireQueries) return;
  const nowMs = Date.now();
  for (const [key, { query, usedAt }] of entry.wireQueries) {
    if (nowMs - usedAt > OVERVIEW_FRESH_OVERLAY_KEEP_WARM_MS) {
      entry.wireQueries.delete(key);
      continue;
    }
    const body = overviewWireBody(freshSnapshot, query);
    await Promise.all([encodedOverviewBody(body, 'br'), encodedOverviewBody(body, 'gzip')]).catch(
      () => {},
    );
  }
}

const acceptedEncoding = (header = '') => {
  const accepted = String(header).toLowerCase();
  if (/\bbr\b/.test(accepted)) return 'br';
  if (/\bgzip\b/.test(accepted)) return 'gzip';
  return null;
};

async function sendOverviewWire(req, res, freshSnapshot, query, cacheKey, overlayOptions = {}) {
  noteOverviewWireQuery(cacheKey, overlayOptions.hideDiagnostics, query);
  // The warm cron and the background refresh call in with a stand-in
  // response that only wants the cache written: no body to build.
  if (typeof res.send !== 'function' || typeof res.set !== 'function') return res.json?.(null);
  const body = overviewWireBody(freshSnapshot, query);
  res.set('Content-Type', 'application/json; charset=utf-8');
  res.set('ETag', body.etag);
  res.vary('Accept-Encoding');
  if (req.headers?.['if-none-match'] === body.etag) return res.status(304).end();
  const encoding = acceptedEncoding(req.headers?.['accept-encoding']);
  if (!encoding) return res.send(body.json);
  const encoded = await encodedOverviewBody(body, encoding);
  res.set('Content-Encoding', encoding);
  return res.send(encoded);
}

// Used by the other analytics modules.
export { sendOverviewWire, withFreshOverviewOverlay };
