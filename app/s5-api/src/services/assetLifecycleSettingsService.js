/*
 * The asset lifecycle periods an administrator sets from the app (user,
 * 2026-10-15): "for those markers which can be updated by operator --
 * project/construction/accident pole/new lantern -- each one of them should
 * have a configurable lifecycle. Action at the end of the lifecycle:
 *   1. project/construction/accident pole -- prompt operator to update/extend
 *      lifecycle (status unchanged)/decommissioned
 *   2. new lantern -- auto remove marker"
 *
 * Lifecycle table (user, 2026-10-15): Project / Construction 90 days and
 * Accident pole 30 days, then operator review; Newly Installed 90 days, then
 * the green marker goes by itself; Decommissioned permanent, no expiry.
 *
 * newly_installed is read live, not stamped on the lantern: shorten it from
 * 90 to 60 days and every marker older than 60 days goes at the next
 * overview. The field report periods are copied onto each report when it is
 * made (lanternFieldReport.lifecycle_ends_at), so changing one applies to new
 * reports and an extension changes only its own report.
 * Cached a minute; a change made here is in force at once.
 */
import SystemSetting from '../models/SystemSetting.js';

const days = (value, fallback) =>
  Number.isFinite(Number(value)) && Number(value) > 0 ? Math.round(Number(value)) : fallback;

export const LIFECYCLE_PERIODS = Object.freeze({
  newly_installed: {
    key: 'newly_installed_days',
    min: 30,
    max: 180,
    default: days(process.env.NEWLY_INSTALLED_DAYS, 90),
  },
  // Project / Construction is one category (user's lifecycle table,
  // 2026-10-15): 90 days, then operator review. Accident pole: 30 days.
  // Decommissioned is permanent, with no period.
  project: { key: 'project_days', min: 7, max: 365, default: 90 },
  accident: { key: 'accident_days', min: 7, max: 365, default: 30 },
});
// The field report types whose marker runs for a period and then asks for a
// review (decommissioned and node found broken stand until closed).
export const REVIEWED_REPORT_TYPES = Object.freeze(['project', 'accident']);

const clamp = (kind, value) => {
  const period = LIFECYCLE_PERIODS[kind];
  return Math.min(period.max, Math.max(period.min, Math.round(value)));
};

export const NEWLY_INSTALLED_DAYS_KEY = LIFECYCLE_PERIODS.newly_installed.key;
export const NEWLY_INSTALLED_DAYS_MIN = LIFECYCLE_PERIODS.newly_installed.min;
export const NEWLY_INSTALLED_DAYS_MAX = LIFECYCLE_PERIODS.newly_installed.max;
export const NEWLY_INSTALLED_DAYS_DEFAULT = clamp(
  'newly_installed',
  LIFECYCLE_PERIODS.newly_installed.default,
);

const CACHE_MS = 60 * 1000;
let cache = { at: 0, byKind: new Map() };

// The period in force now for `kind`, without waiting: the cached value,
// else the default.
export function currentPeriodDays(kind) {
  const period = LIFECYCLE_PERIODS[kind];
  if (!period) return null;
  return cache.byKind.get(kind)?.days ?? clamp(kind, period.default);
}

export const currentNewlyInstalledDays = () => currentPeriodDays('newly_installed');

export async function loadAssetLifecycleSettings({ nowMs = Date.now(), force = false } = {}) {
  if (force || nowMs - cache.at >= CACHE_MS) {
    try {
      const rows = await SystemSetting.findAll({
        where: { key: Object.values(LIFECYCLE_PERIODS).map((period) => period.key) },
      });
      const byKind = new Map();
      for (const [kind, period] of Object.entries(LIFECYCLE_PERIODS)) {
        const row = rows.find((candidate) => candidate.key === period.key);
        if (!row || !Number.isFinite(Number(row.value?.days))) continue;
        byKind.set(kind, {
          days: clamp(kind, Number(row.value.days)),
          updated_at: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
          updated_by: row.updated_by_name || null,
        });
      }
      cache = { at: nowMs, byKind };
    } catch (error) {
      // Keep the last values (or the defaults): the map must not fail on this.
      console.warn('[asset-lifecycle] settings unavailable:', error.message);
      cache = { ...cache, at: nowMs };
    }
  }
  return describe();
}

function describe() {
  return Object.fromEntries(
    Object.entries(LIFECYCLE_PERIODS).map(([kind, period]) => {
      const saved = cache.byKind.get(kind);
      return [
        kind,
        {
          days: saved?.days ?? clamp(kind, period.default),
          min: period.min,
          max: period.max,
          default: clamp(kind, period.default),
          updated_at: saved?.updated_at ?? null,
          updated_by: saved?.updated_by ?? null,
        },
      ];
    }),
  );
}

// A whole number of days within the kind's range, or an error the screen can
// show.
export function validatePeriodDays(kind, value) {
  const period = LIFECYCLE_PERIODS[kind];
  if (!period) return { error: 'Unknown lifecycle period' };
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return { error: 'The period must be a whole number of days' };
  if (parsed < period.min || parsed > period.max) {
    return { error: `The period must be between ${period.min} and ${period.max} days` };
  }
  return { days: parsed };
}

export const validateNewlyInstalledDays = (value) => {
  const result = validatePeriodDays('newly_installed', value);
  return result.error
    ? { error: result.error.replace('The period', 'The highlight period') }
    : result;
};

export async function savePeriodDays(kind, value, { userId = null, userName = null } = {}) {
  await SystemSetting.upsert({
    key: LIFECYCLE_PERIODS[kind].key,
    value: { days: value },
    updated_by_id: userId ? String(userId) : null,
    updated_by_name: userName,
  });
  return loadAssetLifecycleSettings({ force: true });
}

export const saveNewlyInstalledDays = (value, user) =>
  savePeriodDays('newly_installed', value, user);
