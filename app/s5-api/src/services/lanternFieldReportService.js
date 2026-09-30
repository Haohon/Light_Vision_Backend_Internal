import LanternFieldReport from '../models/LanternFieldReport.js';

/*
 * Open field reports, as the live map overview needs them: which lanterns are
 * out of service right now.
 *
 * The overview applies this to every response (withFreshOverviewOverlay in
 * analyticsController), so the open reports are read once and held briefly
 * rather than queried per request. Every write bumps `revision`, which drops
 * this cache AND makes the overview's own overlay cache treat its entries as
 * stale, so a report shows on the map on the next request instead of after a
 * cache lifetime. The overview's snapshot revision is deliberately not bumped:
 * that rebuilds every snapshot, which is far heavier than this needs.
 */
const OPEN_REPORT_CACHE_TTL_MS = 15_000;

let revision = 0;
let cached = null;

export const normalizeFieldReportIdentity = (value) => (
  String(value ?? '').trim().replace(/^0x/i, '').toUpperCase()
);

// The identities a lantern can be matched on, in the order a report's
// identity_key is chosen from. Never lantern_id: across the 40,490 map points
// (2026-09-30) node_id is unique and always present, while lantern_id repeats
// -- "DEFAULT" on 1,842 SELMOS lanterns, "1" on 466 -- so matching on it would
// mark hundreds of unrelated lanterns out of service.
export const fieldReportIdentities = (record = {}) => [
  record.node_id, record.eui64, record.identity_key,
].map(normalizeFieldReportIdentity).filter((value) => value && value !== '-' && value !== 'DEFAULT' && value !== 'NULL');

export function fieldReportRevision() {
  return revision;
}

export function invalidateFieldReportCache() {
  revision += 1;
  cached = null;
}

// Map of every identity of every open report -> that report's summary.
export function buildOpenFieldReportIndex(reports = []) {
  const index = new Map();
  for (const report of reports) {
    const summary = {
      id: report.id,
      found_at: report.found_at,
      reported_by_name: report.reported_by_name || null,
      problem_type: report.problem_type,
    };
    for (const identity of fieldReportIdentities(report)) {
      if (!index.has(identity)) index.set(identity, summary);
    }
  }
  return index;
}

export async function loadOpenFieldReportIndex() {
  const now = Date.now();
  if (cached && cached.revision === revision && now - cached.at < OPEN_REPORT_CACHE_TTL_MS) {
    return cached.promise;
  }
  const promise = LanternFieldReport.findAll({
    where: { status: 'open' },
    attributes: ['id', 'identity_key', 'node_id', 'eui64', 'found_at', 'reported_by_name', 'problem_type'],
    raw: true,
  }).then(buildOpenFieldReportIndex);
  const entry = { at: now, revision, promise };
  cached = entry;
  promise.catch(() => {
    if (cached === entry) cached = null;
  });
  return promise;
}

/*
 * Stamps `field_report_id` on every point with an open report and clears it on
 * every other one. The resolver then reports that point as OFF with the
 * out_of_service reason. Only the id travels: it is a scalar, so the browser's
 * point-identity reuse (arePointsEqual in mapData.js) still sees an unchanged
 * point as unchanged, and the drawer fetches the report itself on open.
 *
 * A failure to read the reports leaves the points as the engine classified
 * them; it must not take the overview down with it.
 */
export function applyFieldReportIndex(points, index) {
  for (const point of points) {
    let report = null;
    if (index.size) {
      for (const identity of fieldReportIdentities(point)) {
        report = index.get(identity);
        if (report) break;
      }
    }
    point.field_report_id = report ? report.id : null;
  }
  return points;
}

export async function applyFieldReportOverlay(points) {
  if (!Array.isArray(points) || !points.length) return points;
  try {
    return applyFieldReportIndex(points, await loadOpenFieldReportIndex());
  } catch (error) {
    console.warn('[field-reports] overlay skipped:', error.message);
    return points;
  }
}
