import { isFieldIssueType } from './fieldIssueTypes.js';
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

export const normalizeFieldReportIdentity = (value) =>
  String(value ?? '')
    .trim()
    .replace(/^0x/i, '')
    .toUpperCase();

// The identities a lantern can be matched on, in the order a report's
// identity_key is chosen from. Never lantern_id: across the 40,490 map points
// (2026-09-30) node_id is unique and always present, while lantern_id repeats
// -- "DEFAULT" on 1,842 SELMOS lanterns, "1" on 466 -- so matching on it would
// mark hundreds of unrelated lanterns out of service.
export const fieldReportIdentities = (record = {}) =>
  [record.node_id, record.eui64, record.identity_key]
    .map(normalizeFieldReportIdentity)
    .filter((value) => value && value !== '-' && value !== 'DEFAULT' && value !== 'NULL');

const DAY_MS = 24 * 60 * 60 * 1000;

/*
 * The lifecycle period of a project / construction / accident report
 * (assetLifecycleSettingsService). It ends `days` after the problem was found;
 * from then on the report is due for review: the lantern stays out of service
 * exactly as it is until an operator extends the period or decommissions it.
 */
export function lifecycleEndFor(foundAt, days) {
  const foundMs = new Date(foundAt).getTime();
  if (!Number.isFinite(foundMs) || !Number.isFinite(Number(days))) return null;
  return new Date(foundMs + Number(days) * DAY_MS);
}

/*
 * The period an operator gives a project / construction or accident report
 * when assigning it (user, 2026-10-15: "start date + duration / expiry date +
 * remarks"): an expiry date, else a number of days, else the category's
 * default. Either way within the category's range. { days, endsAt } or
 * { error }.
 */
export function chooseLifecyclePeriod({
  foundAt,
  days = null,
  endsAt = null,
  defaultDays,
  min = 1,
  max = 365,
} = {}) {
  const foundMs = new Date(foundAt).getTime();
  if (!Number.isFinite(foundMs)) return { error: 'The start date is not valid' };
  const outOfRange = { error: `The period must be between ${min} and ${max} days` };
  if (endsAt !== null && endsAt !== undefined && endsAt !== '') {
    const endsMs = new Date(endsAt).getTime();
    if (!Number.isFinite(endsMs)) return { error: 'The expiry date is not valid' };
    if (endsMs <= foundMs) return { error: 'The expiry date must be after the start date' };
    const wholeDays = Math.round((endsMs - foundMs) / DAY_MS);
    if (wholeDays < min || wholeDays > max) return outOfRange;
    return { days: wholeDays, endsAt: new Date(endsMs) };
  }
  if (days !== null && days !== undefined && days !== '') {
    const parsed = Number(days);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) return outOfRange;
    return { days: parsed, endsAt: lifecycleEndFor(foundMs, parsed) };
  }
  return { days: defaultDays, endsAt: lifecycleEndFor(foundMs, defaultDays) };
}

export function isFieldReportReviewDue(report = {}, nowMs = Date.now()) {
  if (String(report.status || 'open') !== 'open' || !report.lifecycle_ends_at) return false;
  const endsMs = new Date(report.lifecycle_ends_at).getTime();
  return Number.isFinite(endsMs) && endsMs <= nowMs;
}

// An extension runs on from the end of the period, or from now when the
// period has already ended: extending an overdue report by 30 days gives it
// 30 days from today, not 30 days from a date already past.
export function extendedLifecycleEnd(report = {}, days, nowMs = Date.now()) {
  const endsMs = new Date(report.lifecycle_ends_at).getTime();
  const fromMs = Number.isFinite(endsMs) ? Math.max(endsMs, nowMs) : nowMs;
  return new Date(fromMs + Number(days) * DAY_MS);
}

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
      lifecycle_ends_at: report.lifecycle_ends_at || null,
      hidden_from_map: report.problem_type === 'decommissioned' && report.hidden_from_map === true,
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
    attributes: [
      'id',
      'identity_key',
      'node_id',
      'eui64',
      'found_at',
      'reported_by_name',
      'problem_type',
      'lifecycle_ends_at',
      'hidden_from_map',
    ],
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
 * Lanterns replaced through a lifecycle review ("Replace asset"): identity ->
 * when it was replaced, for Newly Installed. The replaced lantern's own
 * identities and the new node's id, if one was given. Within the longest
 * highlight period; cached with the open reports.
 */
let replacedCache = null;
export async function loadRecentReplacements({ withinDays = 180 } = {}) {
  const now = Date.now();
  if (
    replacedCache &&
    replacedCache.revision === revision &&
    now - replacedCache.at < OPEN_REPORT_CACHE_TTL_MS
  ) {
    return replacedCache.promise;
  }
  const promise = LanternFieldReport.findAll({
    where: { status: 'replaced' },
    attributes: ['identity_key', 'node_id', 'eui64', 'replacement_node_id', 'closed_at'],
    raw: true,
  }).then((rows) => {
    const byIdentity = new Map();
    for (const row of rows) {
      const closedMs = new Date(row.closed_at).getTime();
      if (!Number.isFinite(closedMs) || now - closedMs > withinDays * 24 * 60 * 60 * 1000) continue;
      const identities = [
        ...fieldReportIdentities(row),
        normalizeFieldReportIdentity(row.replacement_node_id),
      ].filter(Boolean);
      for (const identity of identities) {
        if (!byIdentity.has(identity) || byIdentity.get(identity) < closedMs)
          byIdentity.set(identity, closedMs);
      }
    }
    return byIdentity;
  });
  const entry = { at: now, revision, promise };
  replacedCache = entry;
  promise.catch(() => {
    if (replacedCache === entry) replacedCache = null;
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
export function applyFieldReportIndex(points, index, nowMs = Date.now()) {
  for (const point of points) {
    let report = null;
    if (index.size) {
      for (const identity of fieldReportIdentities(point)) {
        report = index.get(identity);
        if (report) break;
      }
    }
    // An issue added by hand (fieldIssueTypes.js, 6 Nov) keeps the lantern in
    // service: it travels on its own two fields and leaves field_report_id,
    // which means "out of service" everywhere, empty.
    const issue = report && isFieldIssueType(report.problem_type) ? report : null;
    point.field_issue_type = issue ? issue.problem_type : null;
    point.field_issue_report_id = issue ? issue.id : null;
    if (issue) report = null;
    point.field_report_id = report ? report.id : null;
    // Which lifecycle exception it is (FIELD_REPORT_PROBLEM_TYPES). A scalar,
    // like the id.
    point.field_report_type = report ? report.problem_type || 'node_issue' : null;
    // Its lifecycle period has ended: the operator is asked to extend it or
    // decommission the lantern. The marker itself does not change.
    point.field_report_review_due = report ? isFieldReportReviewDue(report, nowMs) : false;
    // A decommissioned lantern an operator took off the live map.
    point.field_report_hidden = report ? report.hidden_from_map === true : false;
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
