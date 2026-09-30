import sequelize from '../config/db.js';
import { Op, QueryTypes } from 'sequelize';
import DeviceAlert from '../models/DeviceAlert.js';
import StreetlightRuleState from '../models/StreetlightRuleState.js';
import {
  DEFAULT_V2_CONFIG,
  RULE_CATALOG,
} from '../services/streetlightRuleEngineV2.js';
import { generateNightOperationDaily } from '../services/nightOperationDailyService.js';
import { nightStatusBucket } from '../services/nightStatusAnalytics.js';
import { getStoredOrLiveSelmosOverviewPoints } from '../services/selmosSyncService.js';
import { isSelmosMergeEnabled } from '../services/selmosService.js';
import { getLanternOverviewRevision } from '../services/lanternOverviewRevisionService.js';
import { applyFieldReportOverlay, fieldReportRevision } from '../services/lanternFieldReportService.js';
import { isCanonicalOwnedNode } from '../config/canonicalOwnedNodes.js';
import {
  BLACKOUT_CONFIG,
  isWithinBlackoutActiveWindow,
} from '../services/blackoutClassifier.js';

const MY_TIMEZONE = 'Asia/Kuala_Lumpur';
const MALAYSIA_DATE_PARTS_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: MY_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const malaysiaDatePartsCache = new WeakMap();
const DEFAULT_LANTERN_POWER_ON_WATTS = 10;
const DEFAULT_SELMOS_LANTERN_FAULT_MAX_POWER_WATTS = 10;
const DEFAULT_EXPECTED_ON_START_HOUR = 19;
const DEFAULT_EXPECTED_ON_END_HOUR = 7;
const DEFAULT_POST_WINDOW_RESET_HOUR = 9;
// Where the night hands over to the day for the purpose of READING a lantern,
// which is not the same question as when its lamp is commanded on. 18:00-08:59
// is read for ON/OFF/fault; 09:00-17:59 is read for day burners, and is the
// span the morning reset covers. 18:00 is the R04 day-burner window's own end,
// so the two tile the day with no gap and no overlap.
const DEFAULT_NIGHT_DETECTION_START_HOUR = 18;
const DEFAULT_HIGH_USAGE_KWH_THRESHOLD = 20;
const DEFAULT_LANTERN_RATED_POWER_WATTS = 80;
const DEFAULT_LOW_POWER_RATIO = 0.5;
const DEFAULT_HIGH_POWER_RATIO = 1.25;
const DEFAULT_LOW_VOLTAGE_THRESHOLD = 180;
const DEFAULT_HIGH_VOLTAGE_THRESHOLD = 260;
const DEFAULT_LOW_POWER_FACTOR_THRESHOLD = 0.7;
const DEFAULT_SLA_TARGET_PCT = 95;
const OFFLINE_THRESHOLD_MS = 60 * 60 * 1000;
// A future-dated record cannot prove a lantern is currently online.
const FUTURE_TELEMETRY_TOLERANCE_MS = 0;
const LIVE_HEARTBEAT_FRESH_SECONDS = OFFLINE_THRESHOLD_MS / 1000;
const SWITCH_ON_GRACE_MINUTES = Math.max(0, Number(process.env.NIGHT_SWITCH_ON_GRACE_MINUTES || 120));

function envNumber(name, fallback, min, max) {
  const parsed = Number(process.env[name]);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

const EXPECTED_ON_START_HOUR = envNumber(
  'ANALYTICS_EXPECTED_ON_START_HOUR',
  DEFAULT_EXPECTED_ON_START_HOUR,
  0,
  23.99,
);
const EXPECTED_ON_END_HOUR = envNumber(
  'ANALYTICS_EXPECTED_ON_END_HOUR',
  DEFAULT_EXPECTED_ON_END_HOUR,
  0,
  23.99,
);
// The morning at which last night's retained lit state stops being reported.
// Deliberately later than EXPECTED_ON_END_HOUR (07:00): the two hours between
// are the grace in which a node that switched off on schedule still gets to
// say so, and they belong to the night detection window for that reason. It
// matches the R04 day-burner window start, which is the same judgement call
// about when daylight has definitely arrived.
const POST_WINDOW_RESET_HOUR = envNumber(
  'ANALYTICS_POST_WINDOW_RESET_HOUR',
  DEFAULT_POST_WINDOW_RESET_HOUR,
  0,
  23.99,
);
const NIGHT_DETECTION_START_HOUR = envNumber(
  'ANALYTICS_NIGHT_DETECTION_START_HOUR',
  DEFAULT_NIGHT_DETECTION_START_HOUR,
  0,
  23.99,
);
const LANTERN_POWER_ON_WATTS = envNumber(
  'ANALYTICS_LANTERN_POWER_ON_WATTS',
  DEFAULT_LANTERN_POWER_ON_WATTS,
  0,
  100000,
);
const SELMOS_LANTERN_FAULT_MAX_POWER_WATTS = envNumber(
  'SELMOS_LANTERN_FAULT_MAX_POWER_WATTS',
  DEFAULT_SELMOS_LANTERN_FAULT_MAX_POWER_WATTS,
  0,
  100000,
);
const HIGH_USAGE_KWH_THRESHOLD = envNumber(
  'ANALYTICS_HIGH_USAGE_KWH_THRESHOLD',
  DEFAULT_HIGH_USAGE_KWH_THRESHOLD,
  0,
  1000000,
);
const LANTERN_RATED_POWER_WATTS = envNumber(
  'ANALYTICS_LANTERN_RATED_POWER_WATTS',
  DEFAULT_LANTERN_RATED_POWER_WATTS,
  1,
  100000,
);
const LOW_POWER_RATIO = envNumber(
  'ANALYTICS_LOW_POWER_RATIO',
  DEFAULT_LOW_POWER_RATIO,
  0,
  10,
);
const HIGH_POWER_RATIO = envNumber(
  'ANALYTICS_HIGH_POWER_RATIO',
  DEFAULT_HIGH_POWER_RATIO,
  0,
  10,
);
const LOW_VOLTAGE_THRESHOLD = envNumber(
  'ANALYTICS_LOW_VOLTAGE_THRESHOLD',
  DEFAULT_LOW_VOLTAGE_THRESHOLD,
  0,
  1000,
);
const HIGH_VOLTAGE_THRESHOLD = envNumber(
  'ANALYTICS_HIGH_VOLTAGE_THRESHOLD',
  DEFAULT_HIGH_VOLTAGE_THRESHOLD,
  0,
  1000,
);
const POWER_LOSS_VOLTAGE_THRESHOLD = envNumber(
  'ANALYTICS_POWER_LOSS_VOLTAGE_THRESHOLD',
  50,
  0,
  100,
);
const LOW_POWER_FACTOR_THRESHOLD = envNumber(
  'ANALYTICS_LOW_POWER_FACTOR_THRESHOLD',
  DEFAULT_LOW_POWER_FACTOR_THRESHOLD,
  0,
  1,
);
const SLA_TARGET_PCT = envNumber(
  'ANALYTICS_SLA_TARGET_PCT',
  DEFAULT_SLA_TARGET_PCT,
  0,
  100,
);

const PROFILE_STAGE_KEYS = ['t_on', 't1', 't2', 't3', 't4', 't5', 't_off'];

function normalizeTargetClass(value) {
  const text = String(value || 'all').trim().toLowerCase().replace(/_/g, '-');
  if (['node-ftd', 'ftd'].includes(text)) return 'node-ftd';
  if (['node-otbr', 'otbr'].includes(text)) return 'node-otbr';
  return 'all';
}

function normalizeParlimenFilter(value) {
  const norm = String(value || '')
    .trim()
    .toUpperCase()
    .replace(/^P\.?\s*\d+\s*/i, '')
    .replace(/^PARLIMEN\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm || norm === 'ALL' || norm === 'UNKNOWN') return '';
  return norm;
}

function cleanParliamentName(val) {
  if (!val) return 'Unknown';
  let str = String(val).trim();
  str = str.replace(/^P\.?\s*\d+\s*/i, '').replace(/^PARLIMEN\s+/i, '').trim();
  if (!str) return 'Unknown';
  return str.replace(/\w\S*/g, (txt) => txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase());
}

function normalizeText(value) {
  return String(value || '').trim().toUpperCase();
}

function normalizedParlimenSql(expr) {
  return `regexp_replace(
    regexp_replace(
      regexp_replace(upper(btrim(coalesce(${expr}, ''))), '^P\\.?[[:space:]]*[0-9]+[[:space:]]*', ''),
      '^PARLIMEN[[:space:]]+',
      ''
    ),
    '[[:space:]]+',
    ' ',
    'g'
  )`;
}

function parseDateStart(value) {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  return new Date(`${text}T00:00:00.000+08:00`);
}

function parseDateEnd(value) {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  return new Date(`${text}T23:59:59.999+08:00`);
}

function clampInt(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(parsed)));
}

function toNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function toBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  const text = String(value || '').trim().toLowerCase();
  if (['1', 'true', 'yes', 'y', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'n', 'off'].includes(text)) return false;
  return null;
}

function clampNumber(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function ratedPowerWatts(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : LANTERN_RATED_POWER_WATTS;
}

function malaysiaDateParts(date = new Date()) {
  const cacheableDate = date instanceof Date ? date : null;
  const cached = cacheableDate ? malaysiaDatePartsCache.get(cacheableDate) : null;
  if (cached) return cached;
  const parts = MALAYSIA_DATE_PARTS_FORMATTER.formatToParts(date).reduce((acc, part) => {
    acc[part.type] = part.value;
    return acc;
  }, {});
  if (cacheableDate) malaysiaDatePartsCache.set(cacheableDate, parts);
  return parts;
}

function malaysiaHourFraction(date = new Date()) {
  const parts = malaysiaDateParts(date);

  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  const second = Number(parts.second);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return 0;
  return hour + (minute / 60) + (Number.isFinite(second) ? second / 3600 : 0);
}

function malaysiaMinuteOfDay(date = new Date()) {
  const parts = malaysiaDateParts(date);
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return 0;
  return (hour * 60) + minute;
}

function isWithinHourWindow(hour, startHour, endHour) {
  if (startHour === endHour) return true;
  if (startHour < endHour) return hour >= startHour && hour < endHour;
  return hour >= startHour || hour < endHour;
}

export function isExpectedLanternOn(row = {}, referenceDate = new Date()) {
  const explicit = toBoolean(row.expected_lantern_on ?? row.expected_on ?? row.should_be_on);
  if (explicit !== null) return explicit;
  const expectedState = String(row.lantern_expected_state || '').trim().toUpperCase();
  if (expectedState === 'ON') return true;
  if (expectedState === 'OFF') return false;
  const expectedPwmValue = row.lantern_expected_pwm;
  if (expectedPwmValue !== null && expectedPwmValue !== undefined && String(expectedPwmValue).trim() !== '') {
    const expectedPwm = Number(expectedPwmValue);
    if (Number.isFinite(expectedPwm)) return expectedPwm > 0;
  }

  const hour = malaysiaHourFraction(referenceDate);
  return isWithinHourWindow(hour, EXPECTED_ON_START_HOUR, EXPECTED_ON_END_HOUR);
}

function isLanternOperationWindow(referenceDate = new Date()) {
  const hour = malaysiaHourFraction(referenceDate);
  return isWithinHourWindow(hour, EXPECTED_ON_START_HOUR, EXPECTED_ON_END_HOUR);
}

// A controller register as a number, or null when it was not reported. Unlike
// toNumber, a missing register must not read as 0: lamp_ctrl 0 means OFF.
function nullableRegister(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
}

// Exported for test/r04-day-burner-recheck.test.js, which pins it against the
// engine trigger term for term. It has now drifted from that trigger twice,
// and each time the symptom was the same: day burners projected back to plain
// ON in the area counts.
export function hasR04DayBurnerEvidence(row = {}, referenceDate = new Date()) {
  const numberOrNull = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const vrms = numberOrNull(row.vrms ?? row.voltage);
  const power = numberOrNull(row.pwr ?? row.power ?? row.active_power);
  const irms = numberOrNull(row.irms ?? row.current);
  const zcd = numberOrNull(row.zcd);
  // Workbook rules table, R04 row. There is no Off_Ctrl column, and the GPS
  // Fix = 0 column is deliberately not required here -- see the R04 trigger in
  // services/streetlightRuleEngineV2.js for why. This re-check must stay term
  // for term identical to that trigger or a lantern the engine classified as a
  // day burner gets projected back to plain ON.
  const command = String(row.effective_command || '').trim().toUpperCase();
  const observedAt = row.source_timestamp || row.reported_time || row.raw_reported_at
    || row.refresh_time || row.generate_time || row.evaluated_at || row.latest_update_at
    || row.last_seen || referenceDate;
  const observedDate = new Date(observedAt);
  // ZCD is NOT required to be present, and NOT required to be exactly 1 -- the
  // trigger's second deviation, 2026-09-03. The warning above is not
  // hypothetical: this re-check kept the old `zcd === 1` after the trigger
  // dropped it, and SELMOS's bulk feed never reports ZCD, so every day burner
  // the engine could see was projected straight back to plain ON. Node 94D6 --
  // named in the trigger's own note as the lantern this last happened to --
  // was doing it again on 2026-09-17 at 244.04 V / 0.726 A / 171.9 W,
  // commanded OFF at 10:13 in the morning, displayed as a healthy lit lantern
  // and counted in the area list's ON column.
  if (![vrms, power, irms].every((value) => value !== null)
    || !command || !Number.isFinite(observedDate.getTime())) return null;
  const hour = malaysiaHourFraction(observedDate);

  return hour > 9 && hour < 18
    && vrms !== null && vrms >= 206 && vrms <= 260
    && power !== null && power > 10
    && irms !== null && irms > 0.100
    && command === 'OFF'
    && (zcd === 1 || zcd === null);
}

function stageMinute(stage = {}) {
  const hour = clampNumber(stage.h ?? stage.hour, null, 0, 23);
  const minute = clampNumber(stage.m ?? stage.minute, 0, 0, 59);
  if (hour === null) return null;
  return Math.trunc(hour) * 60 + Math.trunc(minute);
}

function stageDim(stage = {}, fallback = 100) {
  return clampNumber(stage.d ?? stage.dim ?? stage.brightness, fallback, 0, 100);
}

function profileArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function findProfile(profilesRaw, activeProfile) {
  const profiles = profileArray(profilesRaw);
  if (!profiles.length) return null;

  const active = Number(activeProfile);
  const byId = Number.isFinite(active)
    ? profiles.find((profile) => Number(profile?.p_id) === active)
    : null;
  return byId || profiles[0] || null;
}

function profileSegments(profile) {
  if (!profile || typeof profile !== 'object') return [];
  const stages = PROFILE_STAGE_KEYS
    .map((key) => {
      const stage = profile[key];
      const minute = stageMinute(stage);
      if (minute === null) return null;
      return { key, minute, dim: stageDim(stage, key === 't_off' ? 0 : 100) };
    })
    .filter(Boolean);

  const onStage = stages.find((stage) => stage.key === 't_on');
  const offStage = stages.find((stage) => stage.key === 't_off');
  if (!onStage || !offStage) return [];

  const onMinute = onStage.minute;
  const wrapped = stages
    .map((stage) => ({
      ...stage,
      offset: stage.minute >= onMinute ? stage.minute - onMinute : stage.minute + 1440 - onMinute,
    }))
    .sort((a, b) => a.offset - b.offset);

  const offOffset = offStage.minute >= onMinute
    ? offStage.minute - onMinute
    : offStage.minute + 1440 - onMinute;

  return wrapped
    .filter((stage) => stage.key !== 't_off' && stage.offset < offOffset)
    .map((stage, index, list) => {
      const next = list[index + 1];
      return {
        ...stage,
        durationMinutes: Math.max(0, (next ? next.offset : offOffset) - stage.offset),
        onMinute,
        offOffset,
      };
    })
    .filter((stage) => stage.durationMinutes > 0);
}

function profileExpectedForNow(profile, referenceDate = new Date()) {
  const segments = profileSegments(profile);
  if (!segments.length) {
    const expectedOn = isExpectedLanternOn({}, referenceDate);
    return { expectedOn, dim: expectedOn ? 100 : 0 };
  }

  const nowMinute = malaysiaMinuteOfDay(referenceDate);
  const onMinute = segments[0].onMinute;
  const nowOffset = nowMinute >= onMinute ? nowMinute - onMinute : nowMinute + 1440 - onMinute;
  const active = segments.find((segment) =>
    nowOffset >= segment.offset && nowOffset < segment.offset + segment.durationMinutes
  );

  return {
    expectedOn: !!active,
    dim: active ? active.dim : 0,
  };
}

function profileAverageDim(profile) {
  const segments = profileSegments(profile);
  if (!segments.length) return 100;

  const minutes = segments.reduce((sum, segment) => sum + segment.durationMinutes, 0);
  if (minutes <= 0) return 100;
  const weighted = segments.reduce((sum, segment) => sum + (segment.dim * segment.durationMinutes), 0);
  return weighted / minutes;
}

function hoursBetween(from, to) {
  const start = from instanceof Date ? from.getTime() : null;
  const end = to instanceof Date ? to.getTime() : null;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  return (end - start) / 3600000;
}

function isActualLanternOn(row = {}) {
  const authoritativeState = String(row.lamp_state || '').trim().toLowerCase();
  if (authoritativeState === 'on' || authoritativeState === 'dim') return true;
  if (authoritativeState === 'off' || authoritativeState === 'unknown') return false;
  return toNumber(row.pwr ?? row.power) > LANTERN_POWER_ON_WATTS;
}

function issueDetailFor(row = {}) {
  if (row.issue_status === 'blackout') return 'Expected ON but power/lamp output is missing';
  if (row.issue_status === 'late_on') return 'Expected ON but lantern is still OFF';
  if (row.issue_status === 'power_cut') return row.ack_code || row.heartbeat_status || 'Power cut / AC missing';
  return row.lantern_status || row.ack_code || row.heartbeat_status || 'faulty';
}

function dashboardDateRange(query = {}) {
  const range = String(query.range || 'today').trim().toLowerCase();
  if (range === 'custom') {
    return {
      from: parseDateStart(query.from),
      to: parseDateEnd(query.to),
      range,
    };
  }

  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: MY_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now).reduce((acc, part) => {
    acc[part.type] = part.value;
    return acc;
  }, {});

  const todayMy = `${parts.year}-${parts.month}-${parts.day}`;
  const to = parseDateEnd(todayMy);
  const fromDate = parseDateStart(todayMy);

  if (range === '7d') {
    fromDate.setDate(fromDate.getDate() - 6);
  } else if (range === '30d') {
    fromDate.setDate(fromDate.getDate() - 29);
  }

  return { from: fromDate, to, range };
}

function parseDateTime(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function defaultNightOperationWindow(referenceDate = new Date()) {
  const parts = malaysiaDateParts(referenceDate);
  const todayMy = `${parts.year}-${parts.month}-${parts.day}`;
  const to = new Date(`${todayMy}T07:00:00.000+08:00`);
  const from = new Date(new Date(`${todayMy}T19:00:00.000+08:00`).getTime() - 24 * 60 * 60 * 1000);
  return { from, to };
}

function formatMalaysiaDate(date = new Date()) {
  const parts = malaysiaDateParts(date);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function addDaysToMalaysiaDate(dateText, days) {
  const base = new Date(`${dateText}T00:00:00.000+08:00`);
  return formatMalaysiaDate(new Date(base.getTime() + (days * 24 * 60 * 60 * 1000)));
}

function nightOperationWindowForDate(dateText) {
  const day = String(dateText || '').trim();
  const previousDay = addDaysToMalaysiaDate(day, -1);
  return {
    from: new Date(`${previousDay}T19:00:00.000+08:00`),
    to: new Date(`${day}T07:00:00.000+08:00`),
  };
}

function nightOperationTrendDates(query = {}) {
  const maxDays = 90;
  const requestedDays = clampInt(query.days, 14, 1, maxDays);
  const fromText = String(query.from || '').trim();
  const toText = String(query.to || '').trim();

  if (/^\d{4}-\d{2}-\d{2}$/.test(fromText) && /^\d{4}-\d{2}-\d{2}$/.test(toText)) {
    const dates = [];
    let cursor = fromText;
    while (dates.length < maxDays && cursor <= toText) {
      dates.push(cursor);
      cursor = addDaysToMalaysiaDate(cursor, 1);
    }
    return dates;
  }

  const today = formatMalaysiaDate(new Date());
  const start = addDaysToMalaysiaDate(today, -(requestedDays - 1));
  const dates = [];
  let cursor = start;
  while (dates.length < requestedDays) {
    dates.push(cursor);
    cursor = addDaysToMalaysiaDate(cursor, 1);
  }
  return dates;
}

async function storedNightOperationTrendDates(query = {}) {
  const maxDays = 90;
  const requestedDays = clampInt(query.days, 14, 1, maxDays);
  const fromText = String(query.from || '').trim();
  const toText = String(query.to || '').trim();
  const explicitRange = /^\d{4}-\d{2}-\d{2}$/.test(fromText) && /^\d{4}-\d{2}-\d{2}$/.test(toText);
  const { filters: scopeFilters, replacements } = makeDailyNightScopeFilter(query, 'd');
  const rangeFilters = [];
  const queryReplacements = { ...replacements, requested_days: requestedDays };

  if (explicitRange) {
    rangeFilters.push('d.operation_date >= :from_date::date');
    rangeFilters.push('d.operation_date <= :to_date::date');
    queryReplacements.from_date = fromText;
    queryReplacements.to_date = toText;
  }

  const whereFilters = [...scopeFilters, ...rangeFilters];
  const rows = await sequelize.query(`
    SELECT operation_date
    FROM (
      SELECT DISTINCT d.operation_date::text AS operation_date
      FROM night_operation_lantern_daily d
      ${whereFilters.length ? `WHERE ${whereFilters.join(' AND ')}` : ''}
      ORDER BY d.operation_date::text DESC
      ${explicitRange ? '' : 'LIMIT :requested_days'}
    ) completed_dates
    ORDER BY operation_date ASC
  `, {
    replacements: queryReplacements,
    type: QueryTypes.SELECT,
  });

  return rows.map((row) => row.operation_date).filter(Boolean);
}

function nightOperationWindow(query = {}) {
  const operationDate = String(query.operation_date || query.operationDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(operationDate)) {
    return nightOperationWindowForDate(operationDate);
  }

  const defaultWindow = defaultNightOperationWindow();
  const days = Number(query.days || query.historicalDays || 0);
  if (days > 0 && !query.from) {
    const to = parseDateTime(query.to) || defaultWindow.to;
    const from = new Date(to.getTime() - (days * 24 * 60 * 60 * 1000));
    return { from, to };
  }
  const from = parseDateTime(query.from) || defaultWindow.from;
  const to = parseDateTime(query.to) || defaultWindow.to;
  return to > from ? { from, to } : defaultWindow;
}

function normalizeAccumulatorPeriod(value) {
  const period = String(value || 'night').trim().toLowerCase();
  if (['night', 'week', 'month', 'year'].includes(period)) return period;
  return 'night';
}

function accumulatorWindow(query = {}, referenceDate = new Date()) {
  const period = normalizeAccumulatorPeriod(query.accumulator_period);
  if (period === 'night') {
    return { ...nightOperationWindow(query), period };
  }

  const parts = malaysiaDateParts(referenceDate);
  const todayMy = `${parts.year}-${parts.month}-${parts.day}`;
  const now = referenceDate;
  let from;

  if (period === 'week') {
    const todayStart = new Date(`${todayMy}T00:00:00.000+08:00`);
    const day = todayStart.getDay();
    const daysSinceMonday = (day + 6) % 7;
    from = new Date(todayStart.getTime() - (daysSinceMonday * 24 * 60 * 60 * 1000));
  } else if (period === 'month') {
    from = new Date(`${parts.year}-${parts.month}-01T00:00:00.000+08:00`);
  } else {
    from = new Date(`${parts.year}-01-01T00:00:00.000+08:00`);
  }

  return { from, to: now, period };
}

function nightOperationFilters(query = {}) {
  const filters = {};
  for (const field of ['parlimen', 'group_id', 'otbr_id', 'lantern_id', 'eui64', 'severity']) {
    if (query[field] !== undefined && query[field] !== null && String(query[field]).trim() !== '') {
      filters[field] = String(query[field]).trim();
    }
  }

  const targetClass = normalizeTargetClass(query.node_class);
  if (targetClass !== 'all') filters.node_class = targetClass;
  if (query.q) filters.q = String(query.q).trim();

  return filters;
}

function makeNightOperationNodeFilter(query = {}) {
  const base = makeLanternOperationNodeFilter(query);
  const filters = [];
  const replacements = { ...base.replacements };

  if (base.whereSql) {
    filters.push(base.whereSql.replace(/^WHERE\s+/i, ''));
  }

  if (query.lantern_id) {
    filters.push("upper(coalesce(c.lantern_id, '')) = :lantern_id");
    replacements.lantern_id = String(query.lantern_id).trim().toUpperCase();
  }

  if (query.eui64) {
    filters.push("upper(coalesce(c.eui64, c.node_id, '')) = :eui64");
    replacements.eui64 = String(query.eui64).trim().toUpperCase();
  }

  return {
    whereSql: filters.length ? `WHERE ${filters.join(' AND ')}` : '',
    replacements,
  };
}

function makeParlimenFilter(query = {}, sqlExpr = 'parlimen') {
  const parlimen = normalizeParlimenFilter(query.parlimen);
  if (!parlimen) {
    return { sql: '', replacements: {} };
  }

  return {
    sql: `${normalizedParlimenSql(sqlExpr)} = :parlimen`,
    replacements: { parlimen },
  };
}

function makeAnalyticsNodeFilter(query = {}) {
  const filters = [];
  const replacements = {};
  const parlimenFilter = makeParlimenFilter(query, 'parlimen');

  if (parlimenFilter.sql) {
    filters.push(parlimenFilter.sql);
    Object.assign(replacements, parlimenFilter.replacements);
  }

  const targetClass = normalizeTargetClass(query.node_class);
  if (targetClass !== 'all') {
    filters.push('node_class = :node_class');
    replacements.node_class = targetClass;
  }

  if (query.group_id) {
    filters.push("coalesce(group_id, '') = :group_id");
    replacements.group_id = String(query.group_id).trim();
  }

  if (query.otbr_id) {
    filters.push("coalesce(otbr_id, '') = :otbr_id");
    replacements.otbr_id = String(query.otbr_id).trim();
  }

  if (/^LF-0[1-5]$/i.test(String(query.fault_code || '').trim())) {
    filters.push('upper(coalesce(lantern_fault_code, \'\')) = :fault_code');
    replacements.fault_code = String(query.fault_code).trim().toUpperCase();
  }

  if (['ACTIVE', 'NORMAL', 'RESOLVED'].includes(String(query.power_loss_status || '').trim().toUpperCase())) {
    filters.push('upper(coalesce(power_loss_status, \'\')) = :power_loss_status');
    replacements.power_loss_status = String(query.power_loss_status).trim().toUpperCase();
  }
  if (['ACTIVE', 'NORMAL', 'RESOLVED'].includes(String(query.blackout_status || '').trim().toUpperCase())) {
    filters.push('upper(coalesce(blackout_status, \'\')) = :blackout_status');
    replacements.blackout_status = String(query.blackout_status).trim().toUpperCase();
  }

  if (query.q) {
    filters.push(`(
      upper(coalesce(lantern_id, '')) LIKE :q OR
      upper(coalesce(eui64, '')) LIKE :q OR
      upper(coalesce(node_id, '')) LIKE :q OR
      upper(coalesce(otbr_id, '')) LIKE :q
    )`);
    replacements.q = `%${String(query.q).trim().toUpperCase()}%`;
  }

  return {
    whereSql: filters.length ? `WHERE ${filters.join(' AND ')}` : '',
    replacements,
  };
}

function makeLanternOperationNodeFilter(query = {}) {
  const filters = [];
  const replacements = {};
  const parlimen = normalizeParlimenFilter(query.parlimen);

  if (parlimen) {
    filters.push(`${normalizedParlimenSql('c.parlimen')} = :parlimen`);
    replacements.parlimen = parlimen;
  }

  const targetClass = normalizeTargetClass(query.node_class);
  if (targetClass !== 'all') {
    filters.push('c.node_class = :node_class');
    replacements.node_class = targetClass;
  }

  if (query.group_id) {
    filters.push("coalesce(c.group_id, '') = :group_id");
    replacements.group_id = String(query.group_id).trim();
  }

  if (query.otbr_id) {
    filters.push("coalesce(c.otbr_id, '') = :otbr_id");
    replacements.otbr_id = String(query.otbr_id).trim();
  }

  if (/^LF-0[1-5]$/i.test(String(query.fault_code || '').trim())) {
    filters.push('upper(coalesce(c.lantern_fault_code, \'\')) = :fault_code');
    replacements.fault_code = String(query.fault_code).trim().toUpperCase();
  }

  if (['ACTIVE', 'NORMAL', 'RESOLVED'].includes(String(query.power_loss_status || '').trim().toUpperCase())) {
    filters.push('upper(coalesce(c.power_loss_status, \'\')) = :power_loss_status');
    replacements.power_loss_status = String(query.power_loss_status).trim().toUpperCase();
  }
  if (['ACTIVE', 'NORMAL', 'RESOLVED'].includes(String(query.blackout_status || '').trim().toUpperCase())) {
    filters.push('upper(coalesce(c.blackout_status, \'\')) = :blackout_status');
    replacements.blackout_status = String(query.blackout_status).trim().toUpperCase();
  }

  if (query.q) {
    filters.push(`(
      upper(coalesce(c.lantern_id, '')) LIKE :q OR
      upper(coalesce(c.eui64, '')) LIKE :q OR
      upper(coalesce(c.node_id, '')) LIKE :q OR
      upper(coalesce(c.otbr_id, '')) LIKE :q
    )`);
    replacements.q = `%${String(query.q).trim().toUpperCase()}%`;
  }

  return {
    whereSql: filters.length ? `WHERE ${filters.join(' AND ')}` : '',
    replacements,
  };
}

const ANALYTICS_NODES_CTE = `
  WITH device_nodes AS (
    SELECT
      coalesce(
        nullif(btrim(d.lantern_id), ''),
        nullif(btrim(d.eui64), ''),
        nullif(btrim(d.node_id), '')
      ) AS identity_key,
      d.lantern_id,
      d.eui64,
      d.node_id,
      d.group_id,
      d.otbr_id,
      d.lat,
      d.lon,
      coalesce(o.parlimen, '') AS parlimen,
      coalesce(nullif(btrim(d.group_id), ''), 'UNKNOWN') AS jalan,
      lower(coalesce(h.status, h.ack_code, '')) AS heartbeat_status,
      lower(coalesce(h.ack_code, h.status, '')) AS ack_code,
      h.brightness,
      h.pwr,
      h.vrms,
      h.irms,
      h.pf,
      raw_h.zcd,
      h.gps_timefix,
      h.lantern_status,
      h.lantern_fault,
      h.lantern_fault_code,
      h.lantern_fault_label,
      h.lantern_fault_status,
      h.lantern_expected_pwm,
      h.lantern_expected_state,
      h.lantern_actual_state,
      h.availability_status,
      h.lantern_fault_reason,
      h.mains_status,
      h.power_loss_status,
      h.power_loss_reason,
      h.blackout_status,
      h.blackout_group_id,
      h.blackout_incident_id,
      h.reported_time,
      h.ts_ms,
      h.auto_profile,
      h.control_profile,
      raw_h.ctrl_mode,
      raw_h.lamp_ctrl,
      ia.rated_power_w,
      'node-ftd' AS node_class
    FROM devices d
    LEFT JOIN latest_heartbeats h
      ON (
        upper(h.node_id) = upper(coalesce(d.node_id, ''))
        OR upper(h.node_id) = upper(coalesce(d.eui64, ''))
      )
    LEFT JOIN LATERAL (
      SELECT hb.zcd, hb.ctrl_mode, hb.lamp_ctrl
      FROM heartbeats hb
      WHERE upper(hb.node_id) = upper(coalesce(d.node_id, ''))
         OR upper(hb.node_id) = upper(coalesce(d.eui64, ''))
      ORDER BY hb.created_at DESC
      LIMIT 1
    ) raw_h ON true
    LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
    LEFT JOIN LATERAL (
      SELECT rated_power_w
      FROM inventory_assets ia
      WHERE ia.asset_type = 'lantern'
        AND ia.status = 'installed'
        AND (
          upper(ia.lantern_id) = upper(coalesce(d.lantern_id, ''))
          OR upper(ia.eui64) = upper(coalesce(d.eui64, ''))
        )
      ORDER BY ia."updatedAt" DESC NULLS LAST, ia.id DESC
      LIMIT 1
    ) ia ON true
  ),
  otbr_nodes AS (
    SELECT
      coalesce(
        nullif(btrim(o.lantern_id), ''),
        nullif(btrim(o.eui64), ''),
        nullif(btrim(o.otbr_id), '')
      ) AS identity_key,
      o.lantern_id,
      o.eui64,
      o.eui64 AS node_id,
      o.group_id,
      o.otbr_id,
      o.lat,
      o.lon,
      coalesce(o.parlimen, '') AS parlimen,
      coalesce(nullif(btrim(o.group_id), ''), 'UNKNOWN') AS jalan,
      lower(coalesce(h.status, h.ack_code, o.dataset->'last_self_heartbeat'->>'status', '')) AS heartbeat_status,
      lower(coalesce(h.ack_code, h.status, o.dataset->'last_self_heartbeat'->>'ack_code', '')) AS ack_code,
      coalesce(h.brightness, nullif(o.dataset->'last_self_heartbeat'->>'brightness', '')::integer) AS brightness,
      coalesce(h.pwr, nullif(o.dataset->'last_self_heartbeat'->>'pwr', '')::double precision) AS pwr,
      coalesce(h.vrms, nullif(o.dataset->'last_self_heartbeat'->>'vrms', '')::double precision) AS vrms,
      coalesce(h.irms, nullif(o.dataset->'last_self_heartbeat'->>'irms', '')::double precision) AS irms,
      coalesce(h.pf, nullif(o.dataset->'last_self_heartbeat'->>'pf', '')::double precision) AS pf,
      coalesce(raw_h.zcd, nullif(o.dataset->'last_self_heartbeat'->>'zcd', '')::integer) AS zcd,
      coalesce(h.gps_timefix, nullif(o.dataset->'last_self_heartbeat'->>'gps_timefix', '')::integer) AS gps_timefix,
      coalesce(h.lantern_status, o.dataset->'last_self_heartbeat'->>'lantern_status') AS lantern_status,
      coalesce(h.lantern_fault, nullif(o.dataset->'last_self_heartbeat'->>'lantern_fault', '')::integer, 0)::integer AS lantern_fault,
      coalesce(h.lantern_fault_code, o.dataset->'last_self_heartbeat'->>'lantern_fault_code') AS lantern_fault_code,
      coalesce(h.lantern_fault_label, o.dataset->'last_self_heartbeat'->>'lantern_fault_label') AS lantern_fault_label,
      coalesce(h.lantern_fault_status, o.dataset->'last_self_heartbeat'->>'lantern_fault_status') AS lantern_fault_status,
      coalesce(h.lantern_expected_pwm, nullif(o.dataset->'last_self_heartbeat'->>'lantern_expected_pwm', '')::double precision) AS lantern_expected_pwm,
      coalesce(h.lantern_expected_state, o.dataset->'last_self_heartbeat'->>'lantern_expected_state') AS lantern_expected_state,
      coalesce(h.lantern_actual_state, o.dataset->'last_self_heartbeat'->>'lantern_actual_state') AS lantern_actual_state,
      coalesce(h.availability_status, o.dataset->'last_self_heartbeat'->>'availability_status') AS availability_status,
      coalesce(h.lantern_fault_reason, o.dataset->'last_self_heartbeat'->>'lantern_fault_reason') AS lantern_fault_reason,
      coalesce(h.mains_status, o.dataset->'last_self_heartbeat'->>'mains_status') AS mains_status,
      coalesce(h.power_loss_status, o.dataset->'last_self_heartbeat'->>'power_loss_status') AS power_loss_status,
      coalesce(h.power_loss_reason, o.dataset->'last_self_heartbeat'->>'power_loss_reason') AS power_loss_reason,
      coalesce(h.blackout_status, o.dataset->'last_self_heartbeat'->>'blackout_status') AS blackout_status,
      coalesce(h.blackout_group_id, o.dataset->'last_self_heartbeat'->>'blackout_group_id') AS blackout_group_id,
      coalesce(h.blackout_incident_id, o.dataset->'last_self_heartbeat'->>'blackout_incident_id') AS blackout_incident_id,
      coalesce(h.reported_time, o.last_seen_at::text) AS reported_time,
      coalesce(
        h.ts_ms,
        CASE WHEN o.last_seen_at IS NULL THEN NULL ELSE (extract(epoch from o.last_seen_at) * 1000)::bigint END
      ) AS ts_ms,
      coalesce(h.auto_profile, nullif(o.dataset->'last_self_heartbeat'->>'auto_profile', '')::integer) AS auto_profile,
      coalesce(h.control_profile, o.dataset->'last_self_heartbeat'->>'control_profile') AS control_profile,
      raw_h.ctrl_mode,
      raw_h.lamp_ctrl,
      ia.rated_power_w,
      'node-otbr' AS node_class
    FROM otbrs o
    LEFT JOIN latest_heartbeats h
      ON (
        upper(h.node_id) = upper(coalesce(o.eui64, ''))
        OR upper(h.node_id) = upper(coalesce(o.otbr_id, ''))
      )
    LEFT JOIN LATERAL (
      SELECT hb.zcd, hb.ctrl_mode, hb.lamp_ctrl
      FROM heartbeats hb
      WHERE upper(hb.node_id) = upper(coalesce(o.eui64, ''))
         OR upper(hb.node_id) = upper(coalesce(o.otbr_id, ''))
      ORDER BY hb.created_at DESC
      LIMIT 1
    ) raw_h ON true
    LEFT JOIN LATERAL (
      SELECT rated_power_w
      FROM inventory_assets ia
      WHERE ia.asset_type = 'lantern'
        AND ia.status = 'installed'
        AND (
          upper(ia.lantern_id) = upper(coalesce(o.lantern_id, ''))
          OR upper(ia.eui64) = upper(coalesce(o.eui64, ''))
        )
      ORDER BY ia."updatedAt" DESC NULLS LAST, ia.id DESC
      LIMIT 1
    ) ia ON true
    WHERE o.otbr_type = 'NODE_OTBR'
  ),
  all_nodes AS (
    SELECT * FROM device_nodes WHERE identity_key IS NOT NULL
    UNION ALL
    SELECT * FROM otbr_nodes WHERE identity_key IS NOT NULL
  ),
  ranked_nodes AS (
    SELECT
      all_nodes.*,
      row_number() OVER (
        PARTITION BY identity_key
        ORDER BY ts_ms DESC NULLS LAST, reported_time DESC NULLS LAST, eui64 DESC NULLS LAST, node_id DESC NULLS LAST
      ) AS identity_rank
    FROM all_nodes
  ),
  classified AS (
    SELECT
      identity_key,
      lantern_id,
      eui64,
      node_id,
      group_id,
      otbr_id,
      lat,
      lon,
      parlimen,
      jalan,
      heartbeat_status,
      ack_code,
      brightness,
      pwr,
      vrms,
      irms,
      pf,
      zcd,
      gps_timefix,
      lantern_status,
      lantern_fault,
      lantern_fault_code,
      lantern_fault_label,
      lantern_fault_status,
      lantern_expected_pwm,
      lantern_expected_state,
      lantern_actual_state,
      availability_status,
      lantern_fault_reason,
      mains_status,
      power_loss_status,
      power_loss_reason,
      blackout_status,
      blackout_group_id,
      blackout_incident_id,
      reported_time,
      ts_ms,
      auto_profile,
      control_profile,
      ctrl_mode,
      lamp_ctrl,
      rated_power_w,
      node_class,
      (
        ts_ms IS NOT NULL OR
        reported_time IS NOT NULL OR
        brightness IS NOT NULL OR
        pwr IS NOT NULL OR
        lantern_status IS NOT NULL OR
        ack_code IS NOT NULL OR
        heartbeat_status IS NOT NULL
      ) AS has_lantern_data,
      (
        upper(coalesce(power_loss_status, '')) = 'ACTIVE'
        OR upper(coalesce(mains_status, '')) IN ('UNAVAILABLE', 'POWER_LOSS', 'POWER_CUT', 'AC_LOSS', 'AC_MISSING')
        OR upper(coalesce(ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
        OR upper(coalesce(heartbeat_status, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
        OR (
          vrms IS NOT NULL
          AND coalesce(vrms, 0)::numeric < ${POWER_LOSS_VOLTAGE_THRESHOLD}
        )
      ) AS is_powercut,
      upper(coalesce(blackout_status, '')) = 'ACTIVE' AS is_blackout,
      (
        NOT (
          upper(coalesce(power_loss_status, '')) = 'ACTIVE'
          OR upper(coalesce(mains_status, '')) IN ('UNAVAILABLE', 'POWER_LOSS', 'POWER_CUT', 'AC_LOSS', 'AC_MISSING')
          OR upper(coalesce(ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
          OR upper(coalesce(heartbeat_status, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
          OR (
            vrms IS NOT NULL
            AND coalesce(vrms, 0)::numeric < ${POWER_LOSS_VOLTAGE_THRESHOLD}
          )
        )
        AND vrms IS NOT NULL
        AND coalesce(vrms, 0)::numeric > 0
        AND (
          coalesce(vrms, 0)::numeric < ${LOW_VOLTAGE_THRESHOLD}
          OR coalesce(vrms, 0)::numeric > ${HIGH_VOLTAGE_THRESHOLD}
        )
      ) AS is_supply_fault,
      (
        NOT (
          upper(coalesce(power_loss_status, '')) = 'ACTIVE'
          OR upper(coalesce(mains_status, '')) IN ('UNAVAILABLE', 'POWER_LOSS', 'POWER_CUT', 'AC_LOSS', 'AC_MISSING')
          OR upper(coalesce(ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
          OR upper(coalesce(heartbeat_status, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
          OR (
            vrms IS NOT NULL
            AND coalesce(vrms, 0)::numeric < ${POWER_LOSS_VOLTAGE_THRESHOLD}
          )
        )
        AND NOT (
          vrms IS NOT NULL
          AND coalesce(vrms, 0)::numeric > 0
          AND (
            coalesce(vrms, 0)::numeric < ${LOW_VOLTAGE_THRESHOLD}
            OR coalesce(vrms, 0)::numeric > ${HIGH_VOLTAGE_THRESHOLD}
          )
        )
        AND coalesce(brightness, 0)::numeric >= 100
        AND pwr IS NOT NULL
        AND coalesce(pwr, 0)::numeric < ${LANTERN_POWER_ON_WATTS}
      ) AS is_faulty,
      (
        NOT (
          upper(coalesce(power_loss_status, '')) = 'ACTIVE'
          OR upper(coalesce(mains_status, '')) IN ('UNAVAILABLE', 'POWER_LOSS', 'POWER_CUT', 'AC_LOSS', 'AC_MISSING')
          OR upper(coalesce(ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
          OR upper(coalesce(heartbeat_status, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
          OR (
            vrms IS NOT NULL
            AND coalesce(vrms, 0)::numeric < ${POWER_LOSS_VOLTAGE_THRESHOLD}
          )
        )
        AND NOT (
          vrms IS NOT NULL
          AND coalesce(vrms, 0)::numeric > 0
          AND (
            coalesce(vrms, 0)::numeric < ${LOW_VOLTAGE_THRESHOLD}
            OR coalesce(vrms, 0)::numeric > ${HIGH_VOLTAGE_THRESHOLD}
          )
        )
        AND NOT (
          coalesce(brightness, 0)::numeric >= 100
          AND pwr IS NOT NULL
          AND coalesce(pwr, 0)::numeric < ${LANTERN_POWER_ON_WATTS}
        )
        AND coalesce(pwr, 0)::numeric > ${LANTERN_POWER_ON_WATTS}
      ) AS is_lantern_on
    FROM ranked_nodes
    WHERE identity_rank = 1
  )
`;

function normalizeSummaryRows(rows = []) {
  return rows.map((row) => ({
    ...row,
    total: toNumber(row.total),
    lantern_on: toNumber(row.lantern_on),
    lantern_off: toNumber(row.lantern_off),
    faulty: toNumber(row.faulty),
    power_cut_events: toNumber(row.power_cut_events),
    lantern_late_on: toNumber(row.lantern_late_on),
    lantern_blackout: toNumber(row.lantern_blackout),
    missing_reports: toNumber(row.missing_reports),
    zero_usage_count: toNumber(row.zero_usage_count),
    abnormal_usage_count: toNumber(row.abnormal_usage_count),
    kwh: toNumber(row.kwh),
    period_kwh: toNumber(row.period_kwh ?? row.kwh),
    night_kwh: toNumber(row.night_kwh),
  }));
}

function latestUpdateIso(row = {}) {
  const ms = latestUpdateMs(row);
  if (Number.isFinite(ms)) return new Date(ms).toISOString();
  return row.reported_time || null;
}

function latestUpdateMs(row = {}) {
  const ts = Number(row.ts_ms);
  if (Number.isFinite(ts) && ts > 0) return ts > 1e12 ? ts : Math.round(ts * 1000);
  const parsed = Date.parse(row.reported_time || '');
  return Number.isNaN(parsed) ? null : parsed;
}

function heartbeatAgeSecondsForRow(row = {}, nowMs = Date.now()) {
  const updateMs = latestUpdateMs(row);
  if (!isUsableObservationTime(updateMs, nowMs)) return null;
  return Math.max(0, Math.floor((nowMs - updateMs) / 1000));
}

function isUsableObservationTime(updateMs, nowMs = Date.now()) {
  return Number.isFinite(updateMs) && updateMs <= nowMs + FUTURE_TELEMETRY_TOLERANCE_MS;
}

function isFreshObservationTime(updateMs, nowMs = Date.now()) {
  return isUsableObservationTime(updateMs, nowMs)
    && Math.max(0, nowMs - updateMs) <= OFFLINE_THRESHOLD_MS;
}

// Lantern state and data freshness are two separate facts, and this resolver
// only answers the first one. A silent controller does not change what the
// lantern was last observed doing, so the state below is the last reading's
// state whether that reading arrived a minute or a day ago. "Is this reading
// current?" is answered by `stale`/`availability_status`/`telemetry_time_status`
// alongside it. Only a lantern that has never reported has no state to keep.
function currentStateForLanternRow(row = {}, state = classifyLanternVisualizationRow(row), nowMs = Date.now()) {
  const brightness = Math.max(0, Math.min(100, toNumber(row.brightness)));

  if (!state.hasData || !isUsableObservationTime(latestUpdateMs(row), nowMs)) return 'offline';
  if (state.blackout) return 'blackout';
  if (state.powerCut) return 'power_loss';
  if (state.supplyFault) return 'supply_fault';
  if (state.faulty) return 'faulty';
  if (state.dayBurning) return 'day_burning';
  if (state.actualOn && brightness > 0 && brightness < 100) return 'dim';
  if (state.actualOn) return 'on';
  return 'off';
}

export function classifyLanternVisualizationRow(row = {}, referenceDate = new Date()) {
  const hasData = row.has_lantern_data === true;
  const detectedPowerCut = toBoolean(row.is_powercut) === true;
  const persistedBlackout = toBoolean(row.is_blackout) === true;
  const detectedSupplyFault = toBoolean(row.is_supply_fault) === true;
  const detectedLanternFault = toBoolean(row.is_faulty) === true;
  const expectedOn = hasData && isExpectedLanternOn(row, referenceDate);
  const actualOn = hasData && isActualLanternOn(row);
  const updateMs = latestUpdateMs(row);
  // `online` is a statement about the radio, not about the lamp. It is
  // reported alongside the classification so callers can mark the reading as
  // stale, but it no longer gates the classification itself: the conditions
  // below are evaluated against whatever the last reading said, so a lantern
  // that stops reporting keeps the state and the fault it last held instead
  // of being rewritten to OFFLINE. `evaluated` is the real gate -- there has
  // to be a reading to classify at all.
  const online = hasData && isFreshObservationTime(updateMs, referenceDate.getTime());
  const evaluated = hasData;
  const stale = hasData && !online;
  const activeRuleId = String(row.active_rule_id || '').trim().toUpperCase();
  if (row.classification_authority === 'streetlight_rule_engine_v2') {
    const issueByRule = {
      R04: 'day_burning', R05: 'sensor_fault', R06: 'node_fault', R07: 'sensor_fault',
      R08: 'faulty', R09: 'faulty', R10: 'supply_fault', R11: 'supply_fault',
      R12: 'power_loss', R13: 'blackout', R14: 'asset_fault', R15: 'supply_fault', R16: 'incomplete_telemetry',
      R17: 'faulty', R18: 'node_fault',
    };
    const ruleActive = row.lifecycle_status === 'ACTIVE' && Boolean(activeRuleId);
    const issueStatus = evaluated && ruleActive ? issueByRule[activeRuleId] || null : null;
    return {
      hasData,
      powerCut: evaluated && ruleActive && activeRuleId === 'R12',
      // R10 is absent on purpose -- under-voltage is a warning, not a supply
      // fault, so it must not raise this flag or any rollup built from it.
      supplyFault: evaluated && ruleActive && ['R11', 'R12', 'R15'].includes(activeRuleId),
      faulty: evaluated && ruleActive && ['R08', 'R09', 'R17'].includes(activeRuleId),
      expectedOn: row.expected_on ?? row.expected_lantern_on ?? expectedOn,
      actualOn,
      online,
      stale,
      blackout: evaluated && ruleActive && activeRuleId === 'R13',
      lateOn: false,
      dayBurning: evaluated && ruleActive && activeRuleId === 'R04',
      issueStatus,
      lampState: evaluated ? (actualOn ? 'on' : 'off') : 'unknown',
      latestUpdateAt: latestUpdateIso(row),
    };
  }
  const powerCut = evaluated && detectedPowerCut;
  const supplyFault = evaluated && !powerCut && detectedSupplyFault;
  const faulty = evaluated && expectedOn && !powerCut && !supplyFault && detectedLanternFault;
  const blackout = evaluated && expectedOn && persistedBlackout;
  const lateOn = evaluated && expectedOn && !actualOn && !powerCut && !supplyFault && !faulty;
  const dayBurning = evaluated && hasR04DayBurnerEvidence(row, referenceDate) === true
    && !powerCut && !supplyFault && !faulty;

  let issueStatus = null;
  if (blackout) issueStatus = 'blackout';
  else if (powerCut) issueStatus = 'power_loss';
  else if (supplyFault) issueStatus = 'supply_fault';
  else if (faulty) issueStatus = 'faulty';
  else if (dayBurning) issueStatus = 'day_burning';

  let lampState = 'off';
  if (!evaluated) lampState = 'unknown';
  else if (powerCut || supplyFault || faulty) lampState = 'fault';
  else if (actualOn) lampState = 'on';

  return {
    hasData,
    powerCut,
    supplyFault,
    faulty,
    expectedOn,
    actualOn,
    online,
    stale,
    blackout,
    lateOn,
    dayBurning,
    issueStatus,
    lampState,
    latestUpdateAt: latestUpdateIso(row),
  };
}

function emptyLanternKpis() {
  return {
    total_lanterns: 0,
    lantern_on: 0,
    lantern_off: 0,
    faulty: 0,
    supply_fault: 0,
    offline: 0,
    power_cut_events: 0,
    lantern_late_on: 0,
    lantern_blackout: 0,
  };
}

function lanternIncidentDetail(type, row = {}) {
  if (type === 'blackout') return 'Expected ON but output is missing with power-cut evidence';
  if (type === 'power_loss') return row.power_loss_reason || 'Individual electrical power loss confirmed';
  if (type === 'supply_fault') return `Measured voltage ${toNumber(row.vrms)}V is outside the ${LOW_VOLTAGE_THRESHOLD}-${HIGH_VOLTAGE_THRESHOLD}V range`;
  if (type === 'late_on') return 'Expected ON but lantern output is still OFF';
  if (type === 'day_burning') return `Electrically ON at ${toNumber(row.pwr)}W while the timetable expects OFF`;
  if (type === 'power_cut') return row.ack_code || row.heartbeat_status || 'Power cut / AC missing';
  if (type === 'faulty') return row.lantern_status || row.ack_code || row.heartbeat_status || 'Lantern fault';
  return row.lantern_status || row.ack_code || row.heartbeat_status || 'Incident';
}

function incidentSeverity(type) {
  if (type === 'blackout') return 'critical';
  if (type === 'power_loss') return 'critical';
  if (type === 'supply_fault' || type === 'late_on' || type === 'power_cut' || type === 'day_burning') return 'warning';
  if (type === 'faulty') return 'major';
  if (type === 'sensor_fault' || type === 'node_fault' || type === 'asset_fault') return 'major';
  return 'info';
}

function buildLanternVisualizationResponse(rows = [], { replayTime = null } = {}) {
  const referenceDate = replayTime ? new Date(replayTime) : new Date();
  const kpis = emptyLanternKpis();
  const parlimenMap = new Map();
  const incidents = [];
  let lastUpdatedMs = null;

  const features = rows.map((row) => {
    const lat = Number(row.lat);
    const lon = Number(row.lon);
    const state = classifyLanternVisualizationRow(row, referenceDate);
    const parliament = String(row.parlimen || 'Unknown').trim() || 'Unknown';
    const jalan = String(row.jalan || '').trim();
    const latestMs = latestUpdateMs(row);
    const currentState = currentStateForLanternRow(row, state, referenceDate.getTime());
    if (isUsableObservationTime(latestMs, referenceDate.getTime())) {
      lastUpdatedMs = Math.max(lastUpdatedMs || 0, latestMs);
    }

    kpis.total_lanterns += 1;
    kpis.lantern_on += currentState === 'on' || currentState === 'dim' ? 1 : 0;
    kpis.lantern_off += currentState === 'off' ? 1 : 0;
    kpis.faulty += currentState === 'faulty' ? 1 : 0;
    kpis.supply_fault += currentState === 'supply_fault' ? 1 : 0;
    kpis.offline += currentState === 'offline' ? 1 : 0;
    kpis.power_cut_events += state.powerCut ? 1 : 0;
    kpis.lantern_late_on += state.lateOn ? 1 : 0;
    kpis.lantern_blackout += currentState === 'blackout' ? 1 : 0;

    if (!parlimenMap.has(parliament)) {
      parlimenMap.set(parliament, {
        parlimen: parliament,
        total: 0,
        lantern_on: 0,
        lantern_off: 0,
        faulty: 0,
        supply_fault: 0,
        offline: 0,
        power_cut_events: 0,
        lantern_late_on: 0,
        lantern_blackout: 0,
        affected_count: 0,
        latest_update_at: null,
        latest_update_ms: 0,
      });
    }

    const bucket = parlimenMap.get(parliament);
    bucket.total += 1;
    bucket.lantern_on += currentState === 'on' || currentState === 'dim' ? 1 : 0;
    bucket.lantern_off += currentState === 'off' ? 1 : 0;
    bucket.faulty += currentState === 'faulty' ? 1 : 0;
    bucket.supply_fault += currentState === 'supply_fault' ? 1 : 0;
    bucket.offline += currentState === 'offline' ? 1 : 0;
    bucket.power_cut_events += state.powerCut ? 1 : 0;
    bucket.lantern_late_on += state.lateOn ? 1 : 0;
    bucket.lantern_blackout += currentState === 'blackout' ? 1 : 0;
    bucket.affected_count += (state.blackout || state.lateOn || state.faulty || state.supplyFault || state.powerCut) ? 1 : 0;
    if (Number.isFinite(latestMs) && latestMs > bucket.latest_update_ms) {
      bucket.latest_update_ms = latestMs;
      bucket.latest_update_at = new Date(latestMs).toISOString();
    }

    if (state.issueStatus) {
      incidents.push({
        id: row.lantern_id || row.eui64 || row.node_id || row.identity_key,
        type: state.issueStatus,
        severity: incidentSeverity(state.issueStatus),
        lantern_id: row.lantern_id || row.node_id || row.eui64 || '-',
        eui64: row.eui64 || '',
        node_id: row.node_id || '',
        node_class: row.node_class || '',
        parlimen: parliament,
        jalan,
        group_id: row.group_id || '',
        otbr_id: row.otbr_id || '',
        lat: Number.isFinite(lat) ? lat : null,
        lon: Number.isFinite(lon) ? lon : null,
        latest_update_at: state.latestUpdateAt,
        detail: lanternIncidentDetail(state.issueStatus, row),
      });
    }

    return {
      type: 'Feature',
      id: row.lantern_id || row.eui64 || row.node_id || row.identity_key,
      geometry: Number.isFinite(lat) && Number.isFinite(lon)
        ? { type: 'Point', coordinates: [lon, lat] }
        : null,
      properties: {
        lantern_id: row.lantern_id || row.node_id || row.eui64 || '-',
        eui64: row.eui64 || '',
        node_id: row.node_id || '',
        node_class: row.node_class || '',
        parlimen: parliament,
        jalan,
        group_id: row.group_id || '',
        otbr_id: row.otbr_id || '',
        lamp_state: row.lamp_state || state.lampState,
        current_state: currentState,
        controller_status: row.controller_status || (state.online ? 'online' : 'stale'),
        supply_status: row.supply_status || null,
        health_status: state.dayBurning ? 'NODE_FAULT' : (row.health_status || null),
        fault_code: state.dayBurning ? 'DAY_BURNING_OBSERVED' : (row.fault_code || null),
        fault_domain: state.dayBurning ? 'node_controller' : (row.fault_domain || null),
        severity: state.dayBurning ? 'major' : (row.severity || null),
        confidence: row.confidence ?? null,
        confidence_level: row.confidence_level || null,
        state_reason: state.dayBurning
          ? `Electrically ON at ${toNumber(row.pwr)}W while timetable expects OFF; reported dim is ${row.dim_level ?? row.brightness ?? 'unknown'}%`
          : (row.state_reason || null),
        is_online: state.online,
        is_faulty: state.faulty,
        is_supply_fault: state.supplyFault,
        is_blackout: state.blackout,
        is_late_on: state.lateOn,
        is_day_burning: state.dayBurning,
        issue_status: state.issueStatus,
        expected_lantern_on: state.expectedOn,
        actual_lantern_on: state.actualOn,
        latest_update_at: state.latestUpdateAt,
        ctrl_mode: nullableRegister(row.ctrl_mode),
        lamp_ctrl: nullableRegister(row.lamp_ctrl),
        auto_profile: row.auto_profile ?? null,
        control_profile: row.control_profile ?? null,
        brightness: toNumber(row.brightness),
        dim_level: row.dim_level ?? row.brightness ?? null,
        brightness_source: row.brightness_source || null,
        pwr: toNumber(row.pwr),
        vrms: toNumber(row.vrms),
        irms: toNumber(row.irms),
        gps_timefix: toNumber(row.gps_timefix),
        off_ctrl: toNumber(row.off_ctrl),
        zcd: row.zcd === null || row.zcd === undefined ? null : toNumber(row.zcd),
        pf: row.pf === null || row.pf === undefined ? null : toNumber(row.pf),
        power_factor_source: row.power_factor_source || null,
        power_factor_confidence: row.power_factor_confidence || null,
        lantern_fault_code: row.lantern_fault_code || null,
        lantern_fault_label: row.lantern_fault_label || null,
        lantern_fault_status: row.lantern_fault_status || null,
        lantern_expected_pwm: toNumber(row.lantern_expected_pwm),
        lantern_expected_state: row.lantern_expected_state || null,
        lantern_actual_state: row.lantern_actual_state || null,
        availability_status: state.online ? 'ONLINE' : 'STALE',
        lantern_fault_reason: row.lantern_fault_reason || null,
        mains_status: row.mains_status || null,
        power_loss_status: row.power_loss_status || null,
        power_loss_reason: row.power_loss_reason || null,
        blackout_status: row.blackout_status || null,
        blackout_group_id: row.blackout_group_id || null,
        blackout_incident_id: row.blackout_incident_id || null,
        rule_id: row.rule_id || null,
        active_rule_id: row.active_rule_id || null,
        candidate_rule_id: row.candidate_rule_id || null,
        lifecycle_status: row.lifecycle_status || null,
        rule_version: row.rule_version || null,
        config_version: row.config_version || null,
        rule_category: row.rule_category || null,
        priority: row.priority ?? null,
        lantern_faulty: row.lantern_faulty === true,
        effective_command: row.effective_command || 'UNKNOWN',
        classification_evidence: row.classification_evidence || null,
        secondary_faults: row.secondary_faults || [],
        classification_authority: row.classification_authority || null,
      },
    };
  }).filter((feature) => feature.geometry);

  const parlimen_breakdown = [...parlimenMap.values()]
    .sort((a, b) => b.lantern_blackout - a.lantern_blackout || a.parlimen.localeCompare(b.parlimen));
  const affected_zones = [...parlimenMap.values()]
    .filter((row) => row.affected_count > 0 || row.lantern_blackout > 0 || row.lantern_late_on > 0)
    .map(({ latest_update_ms, ...row }) => row)
    .sort((a, b) =>
      (b.lantern_blackout + b.lantern_late_on) - (a.lantern_blackout + a.lantern_late_on) ||
      b.affected_count - a.affected_count ||
      a.parlimen.localeCompare(b.parlimen)
    );
  const sortedIncidents = incidents
    .sort((a, b) => {
      const weight = { critical: 4, major: 3, warning: 2, info: 1 };
      const av = weight[a.severity] || 0;
      const bv = weight[b.severity] || 0;
      if (av !== bv) return bv - av;
      return String(b.latest_update_at || '').localeCompare(String(a.latest_update_at || ''));
    })
    .slice(0, 80);

  return {
    generated_at: new Date().toISOString(),
    replay_time: replayTime ? new Date(replayTime).toISOString() : null,
    last_updated_at: lastUpdatedMs ? new Date(lastUpdatedMs).toISOString() : null,
    kpis,
    worst_area: affected_zones[0] || parlimen_breakdown.find((row) => row.lantern_blackout > 0) || null,
    affected_zones,
    incidents: sortedIncidents,
    parlimen_breakdown: parlimen_breakdown.map(({ latest_update_ms, ...row }) => row),
    geojson: {
      type: 'FeatureCollection',
      features,
    },
  };
}

function parseVisualizationReplayRange(query = {}) {
  const startMs = Date.parse(String(query.start || ''));
  const endMs = Date.parse(String(query.end || ''));
  const bucketMinutes = clampInt(query.bucket_minutes, 15, 1, 60);

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
    return { error: 'start and end must be valid ISO dates, with end after start' };
  }

  return { startMs, endMs, bucketMinutes };
}

async function queryLanternVisualizationRows(query = {}) {
  const { whereSql, replacements } = makeAnalyticsNodeFilter(query);
  const rows = await sequelize.query(`${ANALYTICS_NODES_CTE}
    SELECT *
    FROM classified
    ${whereSql}
  `, { replacements, type: QueryTypes.SELECT });

  if (isSelmosMergeEnabled() && query?.include_selmos !== 'false') try {
    const selmosPoints = await getStoredOrLiveSelmosOverviewPoints(query, {
      includeDetails: false,
    });
    const existing = new Map();
    rows.forEach((row, index) => {
      const identity = String(row.lantern_id || row.node_id || row.eui64 || '').trim().toUpperCase();
      if (identity && !existing.has(identity)) existing.set(identity, index);
    });

    for (const point of selmosPoints) {
      // Identity must be the SELMOS node_id, not lantern_id. The vendor feed
      // reuses placeholder lantern_ids ('1', '2', 'default', 'null') across
      // thousands of physically distinct nodes, and keying on them collapsed
      // ~2.4k real lanterns into a handful of rows whose parliament depended on
      // result ordering, so scoped and unscoped counts disagreed. node_id is the
      // table's primary key, so it is unique and stable under any query scope.
      // lantern_id is preserved untouched as the display label below.
      const key = String(point.node_id || point.lantern_id || '').trim().toUpperCase();
      const selmosRow = {
        identity_key: point.node_id || point.lantern_id,
        lantern_id: point.lantern_id,
        eui64: point.eui64 || '',
        node_id: point.node_id || point.lantern_id,
        group_id: point.group_id || point.jalan || 'SELMOS',
        otbr_id: '',
        lat: point.lat,
        lon: point.lng,
        parlimen: point.parlimen || 'SELMOS',
        jalan: point.jalan || null,
        heartbeat_status: point.status,
        ack_code: point.status,
        brightness: point.brightness,
        pwr: point.power ?? point.pwr,
        raw_reported_at: point.raw_reported_at,
        raw_vrms: point.raw_vrms,
        raw_irms: point.raw_irms,
        raw_pwr: point.raw_pwr,
        raw_pf: point.raw_pf,
        zcd: point.zcd,
        gps_timefix: point.gps_timefix,
        vsensor: point.vsensor,
        off_ctrl: point.off_ctrl,
        on_ctrl: point.on_ctrl,
        dim_ctrl: point.dim_ctrl,
        lamp_ctrl: point.lamp_ctrl,
        // SELMOS's `manual` flag, carried as lamp_mode, is the controller's
        // ctrl_mode register under another name: of 138 lanterns reporting
        // both, 134 agree. It arrives with every bulk poll, where the raw
        // ctrl_mode needs the slower raw sweep.
        ctrl_mode: point.ctrl_mode ?? point.lamp_mode,
        vrms: point.vrms,
        irms: point.irms,
        pf: point.pf,
        lamp_state: point.lamp_state,
        controller_status: point.controller_status,
        supply_status: point.supply_status,
        health_status: point.health_status,
        fault_code: point.fault_code || point.lantern_fault_code || null,
        fault_domain: point.fault_domain || null,
        severity: point.severity || null,
        lantern_faulty: point.lantern_faulty === true,
        confidence: point.confidence,
        confidence_level: point.confidence_level,
        state_reason: point.state_reason,
        dim_level: point.dim_level,
        brightness_source: point.brightness_source,
        power_factor_source: point.power_factor_source,
        power_factor_confidence: point.power_factor_confidence,
        lantern_status: point.status === 'on' || point.status === 'dim' ? 'HEALTHY' : 'UNKNOWN',
        lantern_fault: point.status === 'faulty' ? 1 : 0,
        lantern_fault_code: point.lantern_fault_code || point.fault_code || null,
        lantern_fault_label: point.lantern_fault_label || (point.lantern_faulty ? 'Full dim with active power below 10W' : null),
        lantern_fault_status: point.lantern_fault_status || (point.lantern_faulty ? 'ACTIVE' : 'NORMAL'),
        lantern_expected_pwm: null,
        lantern_expected_state: null,
        lantern_actual_state: point.lamp_state || point.current_state,
        availability_status: point.availability_status,
        lantern_fault_reason: point.lantern_fault_reason || point.reason || null,
        mains_status: point.mains_status,
        power_loss_status: point.power_loss_status,
        power_loss_reason: point.power_loss_reason,
        blackout_status: null,
        blackout_group_id: null,
        blackout_incident_id: null,
        reported_time: point.last_seen,
        ts_ms: point.last_seen ? Date.parse(point.last_seen) : null,
        auto_profile: null,
        control_profile: null,
        rated_power_w: null,
        node_class: 'selmos',
        has_lantern_data: true,
        is_powercut: point.status === 'power_loss',
        is_blackout: false,
        is_supply_fault: point.status === 'supply_fault',
        is_faulty: point.status === 'faulty',
        is_online: point.status !== 'offline',
        current_state: point.current_state || point.status,
        data_source: 'selmos',
      };

      // Nodes migrated onto the canonical Kafka stream are dropped from the
      // SELMOS side of the merge entirely: their heartbeat comes from Kafka and
      // the SELMOS reading for them is a second, staler answer to the same
      // question. They are only dropped once they hold a `devices` row, because
      // that row is what carries their coordinates -- the canonical schema has
      // none, so dropping one earlier would remove the lantern from the map
      // rather than move it to a different source. See
      // migrateCanonicalOwnedNodesToDevices.js.
      if (key && existing.has(key) && isCanonicalOwnedNode(key)) continue;

      if (key && existing.has(key)) {
        const index = existing.get(key);
        rows[index] = { ...rows[index], ...selmosRow };
        continue;
      }
      if (key) existing.set(key, rows.length);
      rows.push(selmosRow);
    }
  } catch (err) {
    console.warn('[selmos] overview merge failed:', err.message);
  }

  await applyFreshRuleStateOverlay(rows);

  return rows;
}

// Re-fetches StreetlightRuleState rows for the identities present in `rows`
// and layers the freshest rule-engine classification fields on top of each
// row/feature in place. This is deliberately factored out of
// queryLanternVisualizationRows so callers that already have a built
// row/feature array (e.g. a cached lanternOverview snapshot) can re-apply
// just this cheap, indexed lookup without re-running the expensive
// devices/heartbeats/inventory CTE. `identity_key`/`node_id` are indexed
// columns, so this is a small point lookup, not the costly query.
// Above this many identities, a WHERE ... IN (huge list) touches nearly every
// row in streetlight_rule_states anyway (one row per device) while forcing
// Postgres to parse/plan a multi-thousand-value clause on every request with
// no reusable plan cache hit (the array length differs call to call). A
// plain unfiltered scan returns the same effective data set far faster and
// lets the same cached plan serve every request. Below the threshold (a
// scoped parliament/group request) the targeted IN clause stays cheaper.
const RULE_STATE_OVERLAY_FULL_SCAN_THRESHOLD = 2000;

// The full-table read is the same ~40k-row/JSONB-heavy result no matter which
// request triggers it, so every caller within this window shares one fetch
// instead of each doing their own. Without this, concurrent live-map
// requests (initial load + polling tabs + the warm cron) each paid the full
// scan cost independently and stacked up faster than the client's 30s
// timeout under any real concurrency.
// This is a ~40k-row JSONB-heavy full-table read, and every scoped response
// that misses the overlay cache below wants it. At 5s a parliament request
// landing while a snapshot rebuild held the database took ~10s waiting on
// this scan alone -- the single worst click measured. Widening the window
// makes a request far likelier to hit the memo instead of the disk; the cost
// is that a rule-state change can take this long to reach the map, which
// against hourly heartbeats is nothing.
const RULE_STATE_FULL_SCAN_CACHE_TTL_MS = Math.max(
  1_000,
  Number(process.env.ANALYTICS_RULE_STATE_SCAN_TTL_MS || 30_000),
);
let ruleStateFullScanCache = { at: 0, promise: null };

function fetchAllRuleStatesShared() {
  const now = Date.now();
  if (ruleStateFullScanCache.promise && now - ruleStateFullScanCache.at < RULE_STATE_FULL_SCAN_CACHE_TTL_MS) {
    return ruleStateFullScanCache.promise;
  }
  const promise = StreetlightRuleState.findAll({ raw: true });
  ruleStateFullScanCache = { at: now, promise };
  promise.catch(() => {
    // A failed fetch must not be served to the next caller as if it were cached.
    if (ruleStateFullScanCache.promise === promise) ruleStateFullScanCache = { at: 0, promise: null };
  });
  return promise;
}

async function applyFreshRuleStateOverlay(rows) {
  if (!Array.isArray(rows) || !rows.length) return rows;
  try {
    const identities = [...new Set(rows.flatMap((row) => [
      row.lantern_id, row.eui64, row.node_id, row.identity_key,
    ]).filter(Boolean).map((value) => String(value).trim().toUpperCase()))];
    const states = !identities.length ? [] : identities.length > RULE_STATE_OVERLAY_FULL_SCAN_THRESHOLD
      ? await fetchAllRuleStatesShared()
      : await StreetlightRuleState.findAll({
        where: {
          [Op.or]: [
            { identity_key: { [Op.in]: identities } },
            { node_id: { [Op.in]: identities } },
          ],
        },
        raw: true,
      });
    const stateByIdentity = new Map();
    for (const state of states) {
      for (const value of [state.identity_key, state.node_id]) {
        const key = String(value || '').trim().toUpperCase();
        if (key) stateByIdentity.set(key, state);
      }
    }
    for (const row of rows) {
      const state = [row.lantern_id, row.eui64, row.node_id, row.identity_key]
        .map((value) => String(value || '').trim().toUpperCase())
        .map((key) => stateByIdentity.get(key))
        .find(Boolean);
      if (!state?.latest_decision) continue;
      const decision = state.latest_decision;
      const ruleId = state.active_rule_id || null;
      const rule = ruleId ? RULE_CATALOG[ruleId] : null;
      // The state changes only when a new VALID heartbeat is classified.
      //
      // A decision the engine could not classify -- STALE (no new heartbeat
      // to evaluate) or INVALID (one arrived and could not be parsed) -- is
      // not evidence that anything about the lamp changed, so the latched
      // decision is retained and `classification_freshness` below records
      // that the evidence behind it is not current. This is the same rule the
      // engine itself follows when it HOLDs rather than clears, and the same
      // one projectStreetlightRuleState applies in the browser.
      //
      // Clearing the latch here is what made a silent lantern's fault
      // disappear from the map while active_rule_id stayed behind on the
      // record, so a rule id was left pointing at a lifecycle of UNKNOWN.
      const qualityStatus = String(decision.quality?.status || '').toUpperCase();
      const currentQuality = decision.quality?.classifiable === true
        && qualityStatus === 'VALID';
      const unverifiedEvidence = !currentQuality;
      const active = state.status === 'ACTIVE' && Boolean(rule);
      const unclassified = !active
        && !unverifiedEvidence
        && decision.status === 'HELD'
        && !decision.primary_rule_id;
      const lifecycleStatus = active
        ? 'ACTIVE'
        : state.status === 'CANDIDATE'
          ? 'NORMAL'
          : unclassified
            ? 'UNKNOWN'
            : state.status;
      Object.assign(row, {
        rule_id: ruleId || (lifecycleStatus === 'NORMAL' && ['R01', 'R02', 'R03'].includes(decision.primary_rule_id)
          ? decision.primary_rule_id
          : null),
        active_rule_id: ruleId,
        candidate_rule_id: null,
        lifecycle_status: lifecycleStatus,
        rule_version: state.rule_version,
        config_version: state.config_version,
        rule_category: rule?.category || decision.rule_category || null,
        health_status: active
          ? rule.health
          : unclassified
            ? 'UNKNOWN'
            : 'NORMAL',
        classification_status: decision.status || null,
        // FRESH: this decision was made on a heartbeat the engine classified.
        // STALE: it is the last decision the engine could make, retained
        // because nothing valid has arrived since. Consumers render a STALE
        // classification in its own (last-known) state, visually
        // de-emphasised -- they must not rewrite it to OFFLINE.
        classification_freshness: unverifiedEvidence ? 'STALE' : 'FRESH',
        // A warning rides alongside the state rather than replacing it: the
        // lantern reports ON/OFF as usual and this says what is also true of
        // it. Only R10 under-voltage is a warning today (see RULE_CATALOG).
        warning_rule_id: active && rule?.isWarning ? ruleId : null,
        warning_label: active && rule?.isWarning ? rule.label : null,
        fault_code: active ? rule.label : null,
        fault_domain: active ? rule.domain : null,
        severity: active ? rule.severity : 'normal',
        priority: active ? rule.priority : null,
        lantern_faulty: active && ['R08', 'R09', 'R17'].includes(ruleId),
        lantern_fault: active && ['R08', 'R09', 'R17'].includes(ruleId) ? 1 : 0,
        lantern_fault_code: active && ['R08', 'R09', 'R17'].includes(ruleId) ? ruleId : null,
        lantern_fault_label: active && ['R08', 'R09', 'R17'].includes(ruleId) ? rule.label : null,
        lantern_fault_status: active && ['R08', 'R09', 'R17'].includes(ruleId) ? 'ACTIVE' : 'NORMAL',
        is_powercut: active && ruleId === 'R12',
        is_supply_fault: active && ['R11', 'R12', 'R15'].includes(ruleId),
        is_faulty: active && ['R08', 'R09', 'R17'].includes(ruleId),
        power_loss_status: active && ruleId === 'R12' ? 'ACTIVE' : 'NORMAL',
        power_loss_reason: active && ruleId === 'R12' ? rule.label : null,
        mains_status: active && ruleId === 'R12' ? 'UNAVAILABLE' : 'AVAILABLE',
        effective_command: decision.effective_command,
        classification_evidence: decision.evidence,
        secondary_faults: decision.secondary_faults,
        classification_authority: 'streetlight_rule_engine_v2',
      });
    }
  } catch (err) {
    console.warn('[streetlight-v2] overview enrichment failed:', err.message);
  }

  return rows;
}

// applyFreshRuleStateOverlay's DB fetch is memoized (see
// fetchAllRuleStatesShared), but rebuilding the identity map and re-scanning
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
const OVERVIEW_FRESH_OVERLAY_CACHE_MAX_ENTRIES = 16;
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
    const status = resolveOverviewLanternStatus(point, point.controller_status, nowMs);
    point.status = status;
    point.current_state = status;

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
  const zoneName = String(group || '').trim()
    || String(jalan || '').trim()
    || parlimenName
    || 'Unknown';
  return `${parlimenName.toUpperCase()}|${zoneName.toUpperCase()}`;
}

function refreshOverviewZoneCounts(zones, points) {
  if (!Array.isArray(zones) || !zones.length) return zones;

  const freshByZone = new Map();
  for (const point of points) {
    const key = overviewZoneKeyParts(
      point.parlimen,
      point.blackout_group_id || point.group_id,
      point.jalan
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
    const status = String(point.status || '').trim().toLowerCase();
    if (status === 'on') { counts.on += 1; counts.active += 1; }
    else if (status === 'dim') { counts.dim += 1; counts.active += 1; }
    else if (status === 'off') counts.off += 1;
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
      severity: blackout > 0 ? 'critical' : overviewSeverity({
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
function computeFreshOverviewSummaryCounts(points, previousParliamentBreakdown = []) {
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
      String(bucket.parlimen || '').trim().toUpperCase(),
      bucket.blackout_group_count || 0,
    ])
  );
  const parliamentMap = new Map();
  for (const point of points) {
    const parlimen = String(point.parlimen || 'Unknown').trim() || 'Unknown';
    const key = parlimen.replace(/^PARLIMEN\s+/i, '').trim().toUpperCase();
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
    };
    bucket.total_lanterns += 1;
    bucket.status_counts[overviewStatusCountBucket(point.status)] += 1;
    if (point.data_freshness === 'FRESH') bucket.fresh_count += 1;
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
async function withFreshOverviewOverlay(snapshot, cacheKey = null) {
  if (!snapshot?.points?.length) return snapshot;
  const overlayTtl = snapshot.points.length > OVERVIEW_FRESH_OVERLAY_LARGE_SNAPSHOT_THRESHOLD
    ? OVERVIEW_FRESH_OVERLAY_LARGE_CACHE_TTL_MS
    : OVERVIEW_FRESH_OVERLAY_CACHE_TTL_MS;
  // A field report opened or closed since an entry was built makes it stale
  // at once, so the lantern changes on the next request rather than after
  // this cache's lifetime (up to 30s on the city view).
  const reportRevision = fieldReportRevision();
  if (cacheKey) {
    const cached = freshOverlayCache.get(cacheKey);
    if (cached && cached.reportRevision === reportRevision && Date.now() - cached.at < overlayTtl) {
      return cached.promise;
    }
  }
  const build = (async () => {
    const points = snapshot.points.map((point) => ({ ...point }));
    await applyFreshRuleStateOverlay(points);
    // After the rule state, before the statuses are resolved: an open field
    // report outranks whatever the engine made of the last reading.
    await applyFieldReportOverlay(points);
    refreshOverviewPointStatuses(points);
    const { statusCounts, offReasonCounts, parliamentBreakdown } = computeFreshOverviewSummaryCounts(
      points,
      snapshot.response?.summary?.parliament_breakdown
    );
    const response = snapshot.response ? {
      ...snapshot.response,
      zones: refreshOverviewZoneCounts(snapshot.response.zones, points),
      summary: {
        ...snapshot.response.summary,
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
        // Recounted here for the same reason status_counts is: the overlay
        // is what puts warning_rule_id on a point, so a warning count taken
        // before it ran would be zero.
        warning_counts: countOverviewWarnings(points),
        // Rebuilt from the same refreshed points as status_counts, so the
        // two axes a cached snapshot reports always describe one instant.
        ...(() => {
          const fresh = parliamentBreakdown.reduce((sum, b) => sum + Number(b.fresh_count || 0), 0);
          const stale = parliamentBreakdown.reduce((sum, b) => sum + Number(b.stale_count || 0), 0);
          return {
            recent_heartbeats: fresh,
            no_recent_heartbeats: stale,
            stale_lanterns: stale,
            freshness_counts: { fresh, stale, missing: 0 },
          };
        })(),
      },
    } : snapshot.response;
    return { ...snapshot, points, response };
  })();
  if (cacheKey) {
    freshOverlayCache.set(cacheKey, { at: Date.now(), reportRevision, promise: build });
    build.catch(() => freshOverlayCache.delete(cacheKey));
    if (freshOverlayCache.size > OVERVIEW_FRESH_OVERLAY_CACHE_MAX_ENTRIES) {
      const oldestKey = freshOverlayCache.keys().next().value;
      if (oldestKey !== undefined) freshOverlayCache.delete(oldestKey);
    }
  }
  return build;
}

function makeEmptyLanternFrame(startMs, bucketMs) {
  return {
    start: new Date(startMs).toISOString(),
    end: new Date(startMs + bucketMs).toISOString(),
    feature_count: 0,
    blackout_count: 0,
    late_on_count: 0,
    incident_count: 0,
    data: {
      type: 'FeatureCollection',
      features: [],
    },
  };
}

export async function lanternVisualization(req, res, next) {
  try {
    const rows = await queryLanternVisualizationRows(req.query || {});
    return res.json(buildLanternVisualizationResponse(rows));
  } catch (e) {
    next(e);
  }
}

export function overviewStatusForFeature(props = {}) {
  const hasV2Authority = String(props.classification_authority || '').trim().toLowerCase()
    === 'streetlight_rule_engine_v2';
  // Connectivity is no longer folded into the operational state here. A silent
  // controller means the reading below is old, not that the lantern changed,
  // so this maps the record's own evidence to a state and nothing else.
  // Whether that evidence is recent enough to be worth reporting at all is
  // resolveOverviewLanternStatus's decision, not this function's.
  if (hasV2Authority) {
    const lifecycle = String(props.lifecycle_status || '').toUpperCase();
    const ruleId = String(props.active_rule_id || '').toUpperCase();
    // Under-voltage is a warning, not a fault, so it is excluded here and the
    // lantern is projected below as if it were normal: it keeps whatever
    // ON/DIM/OFF state its own reading says it is in. The warning itself
    // travels separately (`warning_rule_id` on the point). Returning a fault
    // status here is what painted 894 lit lanterns red and put them in Active
    // Issues -- 17% of every issue on the map.
    const isWarningOnly = ruleId === 'R10';
    // A latched R12 on a lantern its own timetable expects OFF is the
    // scheduled de-energisation, not an outage. The engine stops asserting it
    // going forward (see streetlightRuleEngineV2), but a fault latched before
    // that -- or on a node that has since gone quiet and cannot clear it --
    // must not keep being presented as CRITICAL either. Same test on both
    // sides: the lantern's expectation, not the clock.
    //
    // `expected_lantern_on` here is isExpectedLanternOn's resolved answer, so
    // it is always a definite boolean; `expected_on` is the same value under
    // the name the point payload carries.
    const expectsLit = props.expected_lantern_on ?? props.expected_on;
    const isScheduledSupplyOff = ruleId === 'R12' && expectsLit === false;
    if (lifecycle === 'ACTIVE' && !isWarningOnly && !isScheduledSupplyOff) {
      if (['R05', 'R07'].includes(ruleId)) return 'sensor_fault';
      if (ruleId === 'R16') return 'incomplete_telemetry';
      if (['R06', 'R18'].includes(ruleId)) return 'node_fault';
      if (['R08', 'R09', 'R17'].includes(ruleId)) return 'faulty';
      if (['R11', 'R15'].includes(ruleId)) return 'supply_fault';
      if (ruleId === 'R12') return 'power_loss';
      if (ruleId === 'R13') return 'blackout';
      if (ruleId === 'R14') return 'asset_fault';
    }
    // A warning does not stop the lantern having a real lit state, so the
    // projections below run for it exactly as they do for a NORMAL lifecycle.
    const projectedLifecycle = isWarningOnly || isScheduledSupplyOff ? 'NORMAL' : lifecycle;
    const normalRule = String(props.rule_id || '').toUpperCase();
    const directPowerValue = props.pwr ?? props.power ?? props.active_power;
    const directPower = directPowerValue === null
      || directPowerValue === undefined
      || directPowerValue === ''
      ? null
      : Number(directPowerValue);
    const effectiveCommand = String(props.effective_command || '').toUpperCase();
    const expectedOn = props.expected_lantern_on === true || props.expected_on === true;
    // The SELMOS normalizer resolves lamp state against a 30W lamp-load
    // threshold corroborated by current, which is stronger evidence than the
    // 10W parasitic-draw boundary below. A standby reading landing between the
    // two thresholds must not be projected as ON while the normalizer, and the
    // point's own actual_state, both report OFF.
    const reportedLampState = String(
      props.lantern_actual_state || props.lamp_state || props.actual_state || ''
    ).trim().toLowerCase();
    if (lifecycle === 'ACTIVE' && ruleId === 'R04') {
      const r04Evidence = hasR04DayBurnerEvidence(props);
      if (r04Evidence === false) {
        if (directPower <= LANTERN_POWER_ON_WATTS) return 'off';
        if (reportedLampState === 'off') return 'off';
        if (effectiveCommand === 'DIM') return 'dim';
        return 'on';
      }
      return 'day_burning';
    }
    // Parliament status is refreshed more frequently than some persisted
    // normal rule rows. Apply the V2 10 W boundary to the newest direct
    // electrical value so a stale R02/R03 cannot inflate live ON aggregates.
    // ACTIVE fault rules above remain authoritative.
    if (projectedLifecycle === 'NORMAL' && Number.isFinite(directPower)) {
      if (directPower <= LANTERN_POWER_ON_WATTS) return 'off';
      if (expectedOn) return effectiveCommand === 'DIM' || normalRule === 'R03' ? 'dim' : 'on';
      if (effectiveCommand === 'OFF' && hasR04DayBurnerEvidence(props)) return 'day_burning';
      if (reportedLampState === 'off') return 'off';
      if (effectiveCommand === 'DIM' || normalRule === 'R03') return 'dim';
      return 'on';
    }
    if (projectedLifecycle === 'NORMAL' && normalRule === 'R02') return 'on';
    if (projectedLifecycle === 'NORMAL' && normalRule === 'R03') return 'dim';
    if (projectedLifecycle === 'NORMAL' && normalRule === 'R01') return 'off';
    // V2 has deliberately held valid-but-contradictory evidence, so no rule may
    // be asserted here and the legacy power-only heuristic must not run. The
    // normalizer's lamp state is a measured fact rather than a legacy guess,
    // so report it when definite. This keeps the status panel on the same value
    // the lantern details card shows for the same record; previously these
    // records became an 'unknown' bucket the UI rendered as OFF.
    if (['on', 'dim', 'off'].includes(reportedLampState)) return reportedLampState;
    return 'unknown';
  }

  // Only ACTIVE V2 rules above become faults. Any legacy candidate falls
  // through to its physical ON/DIM/OFF state until a valid observation is
  // evaluated under the current one-heartbeat policy.
  const powerValue = props.pwr ?? props.power;
  if (powerValue !== null && powerValue !== undefined && powerValue !== '') {
    const power = toNumber(powerValue);
    if (power <= LANTERN_POWER_ON_WATTS) return 'off';
    const effectiveCommand = String(props.effective_command || '').toUpperCase();
    const lampState = String(
      props.lantern_actual_state || props.lamp_state || props.actual_state || ''
    ).trim().toLowerCase();
    if (lampState === 'off') return 'off';
    return effectiveCommand === 'DIM' || lampState === 'dim' ? 'dim' : 'on';
  }

  const lampState = String(
    props.lantern_actual_state || props.lamp_state || props.actual_state || ''
  ).trim().toLowerCase();
  if (['on', 'dim', 'off'].includes(lampState)) return lampState;

  const currentState = String(props.current_state || props.status || '').trim().toLowerCase();
  if (['on', 'dim', 'off'].includes(currentState)) return currentState;

  if (props.actual_lantern_on === false) return 'off';
  if (props.actual_lantern_on === true) {
    const brightness = toNumber(props.brightness ?? props.dim_level);
    return brightness > 0 && brightness < 100 ? 'dim' : 'on';
  }

  // A provider record with no electrical output fields is operationally OFF;
  // records carrying no last-known evidence at all were classified Offline
  // above.
  return 'off';
}

// How old the newest reading may be before its state stops being worth
// presenting as "last known" at all. Staleness alone does not disqualify a
// reading -- that is the whole point of retaining it -- but a lantern that
// last reported months ago is not describing the street tonight, and
// reporting it as ON would put dead inventory into the headline counters.
//
// Matches MAP_LAST_STATUS_RETENTION_MS / LAST_STATUS_RETENTION_MS in the
// browser (src/components/MapView.jsx, src/utils/lanternStatus.js), which
// apply the same bound to the same records. Kept in step deliberately: when
// the two disagreed, a city rollup counted a lantern as ON that the group
// drill-down had already aged out, and the same parliament reported
// different ON figures at different zoom levels.
const LAST_KNOWN_STATE_RETENTION_MS = Math.max(
  60 * 60 * 1000,
  Number(process.env.ANALYTICS_LAST_KNOWN_RETENTION_MS || 48 * 60 * 60 * 1000),
);

// `latest_update_at` on a snapshot feature, `last_seen` on the point payload
// built from it, `reported_time` on a raw row -- the same fact under three
// names, and these helpers are called with all three shapes.
function lastReadingMs(props = {}) {
  for (const key of ['latest_update_at', 'last_seen', 'reported_time']) {
    const parsed = Date.parse(props[key] || '');
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

// Whether this record carries a reading recent enough to stand as a
// last-known lantern state. A lantern that has never reported, or whose only
// reading predates the retention window, has nothing to retain and is
// genuinely Offline.
export function hasLastKnownStateEvidence(props = {}, nowMs = Date.now()) {
  const readingMs = lastReadingMs(props);
  if (!Number.isFinite(readingMs)) return false;
  if (readingMs > nowMs + FUTURE_TELEMETRY_TOLERANCE_MS) return false;
  return Math.max(0, nowMs - readingMs) < LAST_KNOWN_STATE_RETENTION_MS;
}

// One authoritative live status per lantern.
//
// Draft5 Lantern Faulty Classification §1.1 gives fault classification exactly
// one owner. Every consumer of this snapshot -- the zone rollups, the summary
// status counters, and the browser -- must therefore read the same label for
// the same lantern. The label is resolved here once; downstream code may only
// map it into presentation buckets, never recompute it from telemetry.
export const OVERVIEW_STATUS_SOURCE = 'analytics_overview_v2';

const UNUSABLE_CONTROLLER_STATES = ['stale', 'offline', 'missing', 'invalid'];

// The morning reset -- the second bound on retention, beside the retention cap.
//
// Retention keeps a silent lantern's last state, which is the right answer
// while the window that state was observed in is still open: a lamp lit at
// 05:19 is still lit at 05:30 whether or not its radio spoke. It stops being
// the right answer once that window has closed. Every lantern is commanded
// off during the day, so a retained ON at 11:00 is not a state we still
// believe -- it is last night reprinted, and it put lit lanterns all over the
// daytime map with 17-hour-old heartbeats behind them.
//
// Three terms, all required:
//   * nothing fresh has arrived to say otherwise. A lantern that is genuinely
//     reporting ON at 11:00 is a day burner, not a leftover, and the engine
//     classifies it as one;
//   * a POST_WINDOW_RESET_HOUR has passed since the reading was taken, so the
//     window that reading belongs to has been closed out. Asked of the
//     reading, not of the clock: the state must not come back when the next
//     window opens on the strength of a heartbeat from before the reset;
// There is deliberately NO exception for a lantern whose own timetable still
// says it should be lit. There used to be, for a group on a later profile --
// but the expectation columns are written with the row rather than evaluated
// per instant, so a lantern that went quiet at 07:10 carries last night's
// expected_lantern_on=true / lantern_expected_pwm=100 into the morning with
// it. Measured at 09:15 on 2026-09-15: 128 of the 145 lit-state records
// claimed expected-on, against 215 in the whole 40,490-lantern fleet. The
// field meant to prove the lantern's own window was still open was the same
// leftover as the state it was protecting, and it kept 117 stale lanterns
// lit on the morning map.
//
// Only the plain lit states reset. A latched fault is not a statement about
// whether the lamp is lit, so neither silence nor the clock clears it -- see
// the 2026-09-10 state/freshness split. Resetting those here would empty
// Active Issues every morning and hide standing faults, which is exactly the
// behaviour that split was introduced to stop.
const POST_WINDOW_RESET_LIT_STATUSES = new Set(['on', 'dim']);

// Whether the clock is inside the daytime detection window: past the morning
// reset and before the night opens at NIGHT_DETECTION_START_HOUR. The end
// bound is the day-burner window's own 18:00 rather than the timetable's
// 19:00, so 18:00-18:59 counts as night -- a lantern that lights early and
// then goes quiet keeps its ON through that hour instead of being zeroed for
// an hour and lit again at 19:00.
export function isPastOperatingWindowReset(referenceDate = new Date()) {
  return isWithinHourWindow(
    malaysiaHourFraction(referenceDate),
    POST_WINDOW_RESET_HOUR,
    NIGHT_DETECTION_START_HOUR,
  );
}

// The most recent morning reset as a timestamp: today's 09:00 Malaysia once
// the clock is past it, yesterday's before that. Malaysia keeps no DST, so
// this is arithmetic on the hour-of-day and needs no calendar.
function lastMorningResetMs(nowMs = Date.now()) {
  const hour = malaysiaHourFraction(new Date(nowMs));
  if (!Number.isFinite(hour)) return null;
  const hoursSinceReset = ((hour - POST_WINDOW_RESET_HOUR) + 24) % 24;
  return nowMs - (hoursSinceReset * 60 * 60 * 1000);
}

// Whether a morning reset has passed since this reading was taken -- i.e. the
// reading belongs to an operating window that has since been closed out.
//
// This is what makes the reset an event rather than a state the day passes
// through. Gated on the clock alone it un-did itself: node 0148, silent since
// 06:10, resolved to off all through the daylight hours and then came back on
// at 19:00 when the next window opened, still standing on the same heartbeat,
// by then 13 hours old. Once a 09:00 has gone by with nothing reported, only
// a new reading can light that lantern again.
//
// A reading with no usable timestamp counts as crossed: there is no window it
// can be shown to belong to. In practice hasLastKnownStateEvidence has
// already answered 'offline' for those before this is reached.
export function hasCrossedMorningReset(readingMs, nowMs = Date.now()) {
  if (!Number.isFinite(readingMs)) return true;
  const boundary = lastMorningResetMs(nowMs);
  return boundary === null ? false : readingMs < boundary;
}

export function applyPostWindowLitStateReset(props = {}, status, nowMs = Date.now()) {
  if (!POST_WINDOW_RESET_LIT_STATUSES.has(String(status || '').trim().toLowerCase())) {
    return status;
  }
  const readingMs = lastReadingMs(props);
  if (isFreshObservationTime(readingMs, nowMs)) return status;
  if (!hasCrossedMorningReset(readingMs, nowMs)) return status;
  return 'off';
}

export function resolveOverviewLanternStatus(props = {}, controllerStatus = null, nowMs = Date.now()) {
  // Connectivity no longer outranks the electrical projection. The previous
  // product rule ("stale heartbeat shall be offline") rewrote the lantern's
  // state whenever its radio went quiet, so a lit lantern that missed an hour
  // of heartbeats was reported as OFF and a latched fault disappeared. State
  // and freshness are now two independent facts: this resolver reports the
  // last state actually observed, and the caller reports how old that
  // observation is (lanternDataFreshness below). A lantern with no reading at
  // all -- never reported, or a controller we have never reached -- still has
  // no state to report and stays Offline.
  //
  // The one bound on that: a reading has to be recent enough for its state to
  // still mean something. Past the retention window -- and for a lantern that
  // has never reported -- there is nothing to retain and Offline is the
  // honest answer, whatever the controller says.
  // Out of service: the field team found this lantern broken on site and an
  // operator marked it (see LanternFieldReport). It is OFF, and counted under
  // OFF > Project / construction by overviewOffReason, whatever the rule
  // engine says about its last reading and however long ago that was -- a
  // dead node is exactly the one that stops reporting.
  if (props.field_report_id) return 'off';
  if (!hasLastKnownStateEvidence(props, nowMs)) return 'offline';

  const controller = String(controllerStatus ?? props.controller_status ?? '')
    .trim()
    .toLowerCase();
  if (UNUSABLE_CONTROLLER_STATES.includes(controller) && !hasLastKnownStateEvidence(props, nowMs)) {
    return 'offline';
  }
  // Retention has one more bound than the age cap above: a lit state that
  // belongs to an operating window which has since closed is no longer worth
  // retaining. See applyPostWindowLitStateReset.
  return applyPostWindowLitStateReset(props, overviewStatusForFeature(props), nowMs);
}

// The freshness half of the split above, resolved once so the zone rollups,
// the summary counters and the browser all describe the same record the same
// way. FRESH: reported within the offline threshold. STALE: has a last-known
// state, but the reading behind it is older than that. MISSING: never
// reported, which is the only case the status itself reads Offline.
export function lanternDataFreshness(props = {}, nowMs = Date.now()) {
  if (isFreshObservationTime(lastReadingMs(props), nowMs)) return 'FRESH';
  // MISSING covers both "never reported" and "reported so long ago that
  // nothing is retained from it" -- in either case there is no state to show.
  return hasLastKnownStateEvidence(props, nowMs) ? 'STALE' : 'MISSING';
}

// Summary counters group the authoritative status; they never re-derive it.
// 'unknown' is V2 deliberately holding classification on valid-but-
// contradictory evidence. That is a lantern with no usable state, which is how
// the zone rollups and the browser both already present it.
const OVERVIEW_STATUS_COUNT_BUCKETS = {
  on: 'on',
  dim: 'dim',
  off: 'off',
  offline: 'offline',
  unknown: 'offline',
  day_burning: 'day_burner',
  day_burner: 'day_burner',
  faulty: 'lantern_fault',
  lantern_fault: 'lantern_fault',
  supply_fault: 'supply_fault',
  power_loss: 'critical',
  blackout: 'critical',
  critical: 'critical',
  node_fault: 'node_fault',
  sensor_fault: 'sensor_fault',
  asset_fault: 'asset_fault',
  incomplete_telemetry: 'incomplete_telemetry',
};

export function overviewStatusCountBucket(status) {
  return OVERVIEW_STATUS_COUNT_BUCKETS[String(status || '').trim().toLowerCase()] || 'off';
}

// Why a lantern the map presents as OFF is off. The map's OFF is everything
// status_counts counts as neither lit nor an issue, so these are the buckets
// that get a reason; lit and faulted lanterns get null.
//
//   out_of_service   an operator marked it out of service from a field
//                    report (field_report_id); outranks the other reasons.
//                    The live map shows it under Project / construction
//   manual_override  the node reports manual control (ctrl_mode 1), its own
//                    command register says OFF, mains is present and the
//                    timetable has it ON -- held off by hand against the
//                    schedule
//   scheduled        its timetable has it switched off right now
//   null             off while the timetable says ON, for no reason the data
//                    can name -- a lantern that has not reported since, or a
//                    fault not yet confirmed
//
// Accident poles are not a reason here because nothing records them yet.
const OFF_REASON_STATUS_BUCKETS = new Set(['off', 'offline', 'incomplete_telemetry']);

export const OVERVIEW_OFF_REASONS = Object.freeze(['scheduled', 'manual_override', 'out_of_service']);

export function overviewOffReason(point = {}, nowMs = Date.now()) {
  if (!OFF_REASON_STATUS_BUCKETS.has(overviewStatusCountBucket(point.status))) return null;
  if (point.field_report_id) return 'out_of_service';
  if (isHeldOffManually(point, nowMs)) return 'manual_override';
  return isTimetableOffAt(point, nowMs) ? 'scheduled' : null;
}

// How a manual switch-off shows on the wire (node 8F02, 28 Sept): the command
// arrives at 18:51, lamp_ctrl drops to 0 and ctrl_mode goes 0 -> 1. The node
// acknowledges with E4 on its next three readings only; from 19:06 it is back
// to plain H1, while ctrl_mode stays 1 until the operator hands it back
// (02:41). So ctrl_mode is the signal and E4 is not: over 7 days ctrl_mode 1
// appeared only on the 11 nodes that sent an E4, and E4 with ctrl_mode 0 is
// the hand-back, not a switch-off. H3/H4 (profile / timetable override) leave
// ctrl_mode at 0.
//
// Manual mode on its own does not mean an operator overrode anything. Batches
// of SELMOS lanterns acknowledge E4 at every switching time -- 91 lanterns on
// 28 Sept between 06:00 and 07:59, mostly commanded OFF, and 28-71 each
// evening between 18:00 and 19:59, mostly commanded ON -- so something issues
// the dusk and dawn switching as manual commands. A manual OFF in the hours the
// timetable has the lamp off anyway is that routine, and is Scheduled OFF.
// Node AF19 is the case that showed it: its last reading, 07:06 on 28 Sept,
// is E4 / manual / OFF at 0 V, as the supply was being cut.
//
// So two more terms: the timetable says ON, and mains is present (the engine's
// own power-loss boundary). Without supply the lamp is off because there is no
// power, whatever the node was told.
//
// Bounded by the map's 48h retention: a node last heard in manual mode weeks
// ago is off for a reason nobody can vouch for any more.
const MANUAL_CONTROL_MODE = 1;
const MANUAL_OVERRIDE_MAX_AGE_MS = 48 * 60 * 60 * 1000;

function isHeldOffManually(point, nowMs) {
  if (point.control_mode !== MANUAL_CONTROL_MODE || point.lamp_ctrl !== 0) return false;
  const vrms = Number(point.vrms);
  if (!Number.isFinite(vrms) || vrms < DEFAULT_V2_CONFIG.voltageLossMaxExclusive) return false;
  if (isTimetableOffAt(point, nowMs)) return false;
  const seenMs = Date.parse(point.last_seen || '');
  return Number.isFinite(seenMs) && seenMs <= nowMs && nowMs - seenMs <= MANUAL_OVERRIDE_MAX_AGE_MS;
}

// A current reading's own expectation wins, as in isExpectedLanternOn: a group
// on a later profile is judged by its own schedule. A stale reading's
// expectation belongs to the hour it was sent in -- a lantern last heard at
// 06:30 still says "expected ON" at noon -- so for those the default operating
// window is asked about now instead.
function isTimetableOffAt(point, nowMs) {
  const at = new Date(nowMs);
  if (point.data_freshness === 'FRESH') {
    return !isExpectedLanternOn({
      lantern_expected_state: point.expected_state,
      lantern_expected_pwm: point.expected_pwm,
    }, at);
  }
  return !isLanternOperationWindow(at);
}

const emptyOverviewOffReasonCounts = () => Object.fromEntries(
  OVERVIEW_OFF_REASONS.map((reason) => [reason, 0]),
);

function countOverviewOffReason(counts, point) {
  if (point.off_reason && Object.hasOwn(counts, point.off_reason)) counts[point.off_reason] += 1;
}

// The exact buckets summed into summary.issues and parliament_breakdown[].issues.
// Anything that reports an issue count -- counters, issue-scoped point payloads
// -- must read this one list, so a new fault rule can never be counted in one
// place and filtered out in another.
// Warning rules and the summary counter each one feeds. Warnings are a
// separate axis from status_counts: a warned lantern is still counted under
// its own ON/OFF state there, and appears here as well.
export const OVERVIEW_WARNING_COUNT_KEYS = Object.freeze({
  R10: 'under_voltage',
});

// Counted from the points AFTER the rule-state overlay has run, because that
// is what writes warning_rule_id onto them. Counting in the base build read
// them before the field existed and reported zero warnings next to 894
// warned points.
export function countOverviewWarnings(points = []) {
  return points.reduce((counts, point) => {
    const key = OVERVIEW_WARNING_COUNT_KEYS[String(point.warning_rule_id || '').toUpperCase()];
    if (key) {
      counts[key] += 1;
      counts.all_warnings += 1;
    }
    return counts;
  }, { under_voltage: 0, all_warnings: 0 });
}

export const OVERVIEW_ISSUE_STATUS_BUCKETS = Object.freeze([
  'critical',
  'lantern_fault',
  'supply_fault',
  'day_burner',
  'node_fault',
  'sensor_fault',
  'asset_fault',
]);

const OVERVIEW_ISSUE_STATUS_BUCKET_SET = new Set(OVERVIEW_ISSUE_STATUS_BUCKETS);

export function sumOverviewIssueCounts(statusCounts = {}) {
  return OVERVIEW_ISSUE_STATUS_BUCKETS.reduce(
    (total, bucket) => total + Number(statusCounts[bucket] || 0),
    0
  );
}

// A missing controller_status is not evidence of a reachable controller. The
// point rollup fills it in from heartbeat freshness before resolving status
// (see lanternLightPoints below); every other consumer of the same feature
// must fill it in identically, or the two rollups label the same lantern
// differently -- the zone panel counted supply faults on lanterns the summary
// had already resolved to OFFLINE for stale telemetry.
function resolveOverviewControllerStatus(props = {}, nowMs = Date.now()) {
  if (props.controller_status) return props.controller_status;
  return isFreshObservationTime(Date.parse(props.latest_update_at || ''), nowMs)
    ? 'online'
    : 'stale';
}

function overviewSeverity({ blackout = 0, powerLoss = 0, supplyFault = 0, faulty = 0, total = 0 } = {}) {
  if (blackout >= 3 || (total > 0 && blackout / total >= 0.03)) return 'critical';
  if (powerLoss > 0) return 'critical';
  if (faulty >= 5) return 'warning';
  if (blackout > 0 || supplyFault > 0 || faulty > 0) return 'watch';
  return 'normal';
}

function minutesSince(value, nowMs = Date.now()) {
  const ms = Date.parse(value || '');
  if (Number.isNaN(ms)) return 0;
  return Math.max(0, Math.round((nowMs - ms) / 60000));
}

function secondsSince(value, nowMs = Date.now()) {
  const ms = Date.parse(value || '');
  if (Number.isNaN(ms)) return null;
  return Math.max(0, Math.floor((nowMs - ms) / 1000));
}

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
  // The open field report that has this lantern out of service; null on every
  // other point. Only the id: the drawer fetches the report itself.
  'field_report_id',
  'power_loss_status',
  'blackout_status',
  'blackout_group_id',
  'blackout_incident_id',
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
const MAP_DENSITY_ORIGIN_LNG = 101.40;
const MAP_DENSITY_ORIGIN_LAT = 2.90;
const MAP_DENSITY_MID_LAT = 3.14;
const MAP_DENSITY_METERS_PER_DEGREE_LAT = 111320;
const MAP_DENSITY_METERS_PER_DEGREE_LNG = MAP_DENSITY_METERS_PER_DEGREE_LAT
  * Math.cos((MAP_DENSITY_MID_LAT * Math.PI) / 180);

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
  const values = unscoped || scopedToParliamentOnly
    ? {}
    : { revision: getLanternOverviewRevision() };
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
  const ttl = overviewSnapshotTtlFor(key, isUnscopedOverviewQuery(query)
    ? OVERVIEW_SNAPSHOT_UNSCOPED_CACHE_TTL_MS
    : OVERVIEW_SNAPSHOT_CACHE_TTL_MS);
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

// The snapshot cache's internals, exposed for tests only. Its serve-stale
// behaviour is a property of how these three interact, and driving them
// directly is the only way to assert it without standing up a database.
export const __overviewCacheTestHooks = {
  primeOverviewSnapshotForTest: (key, snapshot) => cacheOverviewSnapshot(key, snapshot),
  beginOverviewSnapshotBuildForTest: (key) => beginOverviewSnapshotBuild(key),
  getCachedOverviewSnapshotForTest: (query) => getCachedOverviewSnapshot(query),
  failOverviewSnapshotBuildForTest: (key, build, error) => failOverviewSnapshotBuild(key, build, error),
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
// after that list was written: R17 (RELAY_STUCK_CLOSED) faults were counted in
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
  const compactPointMode = String(query.compact_points || '').trim().toLowerCase();
  const compactPoints = includePoints && ['true', 'packed'].includes(compactPointMode);
  const packedPoints = includePoints && compactPointMode === 'packed';
  const pointScope = String(query.points_scope || 'all').trim().toLowerCase();
  const pointProfile = String(query.point_profile || '').trim().toLowerCase();
  const zoneProfile = String(query.zone_profile || '').trim().toLowerCase();
  const payload = { ...snapshot.response };

  if (zoneProfile === 'map') {
    payload.zone_fields = MAP_OVERVIEW_ZONE_FIELDS;
    payload.zones = (snapshot.response.zones || []).map((zone) =>
      MAP_OVERVIEW_ZONE_FIELDS.map((field) => zone[field] ?? null)
    );
  }

  if (query.include_density === 'true') {
    payload.lantern_density = snapshot.density;
  }
  if (!includePoints) return payload;

  const responsePoints = pointScope === 'issues'
    ? snapshot.points.filter(isOverviewIssuePoint)
    : snapshot.points;

  if (packedPoints) {
    const pointFields = pointProfile === 'map'
      ? MAP_LANTERN_POINT_FIELDS
      : Object.keys(responsePoints[0] || snapshot.points[0] || {});
    payload.lantern_point_fields = pointFields;
    payload.lantern_light_points = responsePoints.map((point) =>
      pointFields.map((field) => point[field] ?? null)
    );
  } else {
    payload.lantern_light_points = compactPoints
      ? responsePoints.map((point) => Object.fromEntries(
        Object.entries(point).filter(([, value]) => value !== null && value !== undefined && value !== '')
      ))
      : responsePoints;
  }

  if (includeHeatmap) payload.heatmap_points = responsePoints.map((point) => ({
    lantern_id: point.lantern_id,
    lat: point.lat,
    lng: point.lng,
    intensity: point.status === 'blackout' ? 1
      : point.status === 'dim' ? 0.64
        : point.status === 'offline' ? 0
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

// Rebuilds a slot without a caller waiting on it. One at a time per key --
// the in-flight marker the build itself sets is what stops a burst of
// requests each starting their own.
const overviewBackgroundRefreshes = new Set();

function refreshOverviewSnapshotInBackground(query, key) {
  if (overviewBackgroundRefreshes.has(key)) return;
  overviewBackgroundRefreshes.add(key);
  // Same handler, discarded response: the side effect wanted is the cache
  // write, exactly as overviewWarmCron does it.
  const res = { json: () => {}, status() { return this; } };
  Promise.resolve()
    .then(() => lanternOverview(
      { query: { ...query }, forceOverviewRebuild: true },
      res,
      () => {},
    ))
    .catch((error) => {
      console.warn('[overview] background refresh failed:', error?.message || error);
    })
    .finally(() => overviewBackgroundRefreshes.delete(key));
}

export async function lanternOverview(req, res, next) {
  let cachedOverview;
  let pendingBuild;
  try {
    const query = req.query || {};
    // A background refresh must actually rebuild rather than being handed
    // the same stale snapshot that triggered it.
    cachedOverview = getCachedOverviewSnapshot(query, {
      allowStale: !req.forceOverviewRebuild,
    });
    if (cachedOverview.snapshot) {
      // Past its TTL and nobody is rebuilding it: answer from what we have
      // and start the rebuild behind the response, so this caller does not
      // pay for it and the next one finds the slot warm.
      if (cachedOverview.shouldRefresh) {
        refreshOverviewSnapshotInBackground(query, cachedOverview.key);
      }
      const freshSnapshot = await withFreshOverviewOverlay(cachedOverview.snapshot, cachedOverview.key);
      return res.json(buildLanternOverviewWireResponse(freshSnapshot, query));
    }
    if (cachedOverview.inFlight) {
      const sharedSnapshot = await cachedOverview.inFlight;
      const freshSnapshot = await withFreshOverviewOverlay(sharedSnapshot, cachedOverview.key);
      return res.json(buildLanternOverviewWireResponse(freshSnapshot, query));
    }
    pendingBuild = beginOverviewSnapshotBuild(cachedOverview.key);

    // Evaluate every row against one instant so edge-of-boundary heartbeats
    // cannot be stale in one field and live in another within the same response.
    const evaluatedAt = new Date();
    const nowMs = evaluatedAt.getTime();
    const rows = await queryLanternVisualizationRows(query);
    const visualization = buildLanternVisualizationResponse(rows, {
      replayTime: evaluatedAt.toISOString(),
    });

    // Lantern Overview is normalized by lantern_id.
    // Unbound devices may exist in analytics/device views, but they are not lantern assets yet.
    const features = (visualization.geojson.features || []).filter((feature) => {
      const lanternId = String(feature.properties?.lantern_id || '').trim();
      return lanternId && lanternId !== '-';
    });

    const zoneMap = new Map();
    const incidentMap = new Map();
    for (const feature of features) {
      const props = feature.properties || {};
      const [lng, lat] = feature.geometry?.coordinates || [];
      const parlimenName = String(props.parlimen || 'Unknown').trim() || 'Unknown';
      const jalanName = String(props.jalan || '').trim();
      const operationalGroup = String(props.blackout_group_id || props.group_id || '').trim();
      const zoneName = operationalGroup || jalanName || parlimenName || 'Unknown';
      const zoneKey = `${parlimenName.toUpperCase()}|${zoneName.toUpperCase()}`;
      const status = resolveOverviewLanternStatus(props, resolveOverviewControllerStatus(props, nowMs), nowMs);
      const latestMs = Date.parse(props.latest_update_at || '');

      if (!zoneMap.has(zoneKey)) {
        zoneMap.set(zoneKey, {
          zone_id: zoneKey.replace(/[^A-Z0-9]+/g, '_'),
          zone_name: zoneName,
          jalan: jalanName || null,
          parlimen: parlimenName,
          total: 0,
          expected_on: 0,
          active: 0,
          on: 0,
          off: 0,
          offline: 0,
          blackout: 0,
          power_loss: 0,
          supply_fault: 0,
          day_burner: 0,
          node_fault: 0,
          sensor_fault: 0,
          asset_fault: 0,
          dim: 0,
          faulty: 0,
          under_observation: 0,
          lon_sum: 0,
          lat_sum: 0,
          coord_count: 0,
          latest_ms: 0,
        });
      }

      const zone = zoneMap.get(zoneKey);
      zone.total += 1;
      zone.expected_on += props.expected_lantern_on === true ? 1 : 0;
      zone.active += status === 'on' ? 1 : 0;
      zone.active += status === 'dim' ? 1 : 0;
      zone.on += status === 'on' ? 1 : 0;
      zone.off += status === 'off' ? 1 : 0;
      // 'unknown' means V2 deliberately held classification on valid-but-
      // contradictory evidence. It is still a lantern with no usable state, and
      // the frontend already folds unknown/stale in with offline
      // (utils/lanternStatus.js), so mirror that here. Without this the status
      // buckets do not sum to zone.total and the panel appears to lose lanterns.
      zone.offline += status === 'offline' || status === 'unknown' ? 1 : 0;
      zone.blackout += status === 'blackout' ? 1 : 0;
      zone.power_loss += status === 'power_loss' ? 1 : 0;
      zone.supply_fault += status === 'supply_fault' ? 1 : 0;
      zone.day_burner += status === 'day_burning' ? 1 : 0;
      zone.node_fault += status === 'node_fault' ? 1 : 0;
      zone.sensor_fault += status === 'sensor_fault' ? 1 : 0;
      zone.asset_fault += status === 'asset_fault' ? 1 : 0;
      zone.dim += status === 'dim' ? 1 : 0;
      zone.faulty += status === 'faulty' ? 1 : 0;
      zone.under_observation += status === 'pending_confirmation' ? 1 : 0;
      if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
        zone.lat_sum += Number(lat);
        zone.lon_sum += Number(lng);
        zone.coord_count += 1;
      }
      if (!Number.isNaN(latestMs)) zone.latest_ms = Math.max(zone.latest_ms, latestMs);

      const rawIssue = String(status || '').toLowerCase();
      const isDisplayIssue = ['blackout', 'power_loss', 'supply_fault', 'faulty', 'day_burning', 'node_fault', 'sensor_fault', 'asset_fault'].includes(rawIssue);

      if (isDisplayIssue) {
        const type = rawIssue === 'power_cut' ? 'power_loss' : rawIssue;
        const key = `${zoneName}:${type}`;
        if (!incidentMap.has(key)) {
          incidentMap.set(key, {
            id: `INC-${incidentMap.size + 1}`,
            title: `${zoneName} ${String(type).replace(/_/g, ' ')} cluster`,
            zone: zoneName,
            jalan: jalanName || null,
            parlimen: parlimenName,
            severity: incidentSeverity(type),
            type,
            count: 0,
            lat_sum: 0,
            lon_sum: 0,
            coord_count: 0,
            earliest_ms: Number.isNaN(latestMs) ? nowMs : latestMs,
            latest_ms: 0,
          });
        }

        const incident = incidentMap.get(key);
        incident.count += 1;
        if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
          incident.lat_sum += Number(lat);
          incident.lon_sum += Number(lng);
          incident.coord_count += 1;
        }
        if (!Number.isNaN(latestMs)) {
          incident.earliest_ms = Math.min(incident.earliest_ms, latestMs);
          incident.latest_ms = Math.max(incident.latest_ms, latestMs);
        }
      }
    }

    let zones = [...zoneMap.values()].map((zone) => {
      const availability = zone.total > 0
        ? ((zone.total - zone.offline) / zone.total) * 100
        : 0;
      return {
        zone_id: zone.zone_id,
        zone_name: zone.zone_name,
        jalan: zone.jalan,
        parlimen: zone.parlimen,
        total: zone.total,
        expected_on: zone.expected_on,
        active: zone.active,
        on: zone.on,
        off: zone.off,
        offline: zone.offline,
        blackout: zone.blackout,
        power_loss: zone.power_loss,
        supply_fault: zone.supply_fault,
        day_burner: zone.day_burner,
        node_fault: zone.node_fault,
        sensor_fault: zone.sensor_fault,
        asset_fault: zone.asset_fault,
        dim: zone.dim,
        faulty: zone.faulty,
        under_observation: zone.under_observation,
        availability_percent: Number(availability.toFixed(1)),
        severity: overviewSeverity({
          blackout: zone.blackout,
          powerLoss: zone.power_loss,
          supplyFault: zone.supply_fault,
          faulty: zone.faulty,
          total: zone.total,
        }),
        center: zone.coord_count
          ? { lat: Number((zone.lat_sum / zone.coord_count).toFixed(6)), lng: Number((zone.lon_sum / zone.coord_count).toFixed(6)) }
          : null,
        latest_update: zone.latest_ms ? new Date(zone.latest_ms).toISOString() : null,
      };
    }).sort((a, b) =>
      b.blackout - a.blackout ||
      b.power_loss - a.power_loss ||
      b.supply_fault - a.supply_fault ||
      b.faulty - a.faulty ||
      (b.blackout + b.faulty) - (a.blackout + a.faulty) ||
      a.zone_name.localeCompare(b.zone_name)
    );

    // Blackout is a persisted group lifecycle. Overlay active database
    // incidents onto the live electrical snapshot so all screens consume the
    // same confirmed group status.
    try {
      const activeBlackouts = await DeviceAlert.findAll({
        where: {
          type: 'blackout',
          event_code: 'R13',
          source: 'streetlight_v2',
          status: { [Op.in]: ['active', 'acknowledged'] },
          last_seen_at: {
            [Op.gte]: new Date(
              nowMs - BLACKOUT_CONFIG.blackoutActiveWindowSeconds * 1000
            ),
            [Op.lte]: evaluatedAt,
          },
        },
        order: [['last_seen_at', 'DESC']],
        raw: true,
      });
      const normalizedScope = (value) => String(value || '')
        .trim()
        .toUpperCase()
        .replace(/^PARLIMEN\s+/, '')
        .replace(/[^A-Z0-9]+/g, '');
      // Stored blackout rows are lifecycle history. More than one older row
      // can remain active/acknowledged for the same group, but the live
      // overview must expose only the newest lifecycle per parliament/group.
      const liveBlackouts = [];
      for (const candidate of activeBlackouts) {
        const candidatePayload = candidate.latest_payload || {};
        const candidateSource = String(
          candidate.source || candidatePayload.source || ''
        ).trim().toLowerCase();
        if (
          candidateSource.includes('selmos')
          && !isWithinBlackoutActiveWindow(
            candidatePayload.latest_supporting_observation_at,
            evaluatedAt,
          )
        ) {
          continue;
        }
        const candidateGroup = normalizedScope(candidate.group_id || candidatePayload.group_id);
        const candidateParlimen = normalizedScope(candidatePayload.parlimen || candidatePayload.parliament);
        if (!candidateGroup) continue;
        const duplicate = liveBlackouts.some((existing) => {
          const existingPayload = existing.latest_payload || {};
          const existingGroup = normalizedScope(existing.group_id || existingPayload.group_id);
          const existingParlimen = normalizedScope(existingPayload.parlimen || existingPayload.parliament);
          return existingGroup === candidateGroup
            && (!existingParlimen || !candidateParlimen || existingParlimen === candidateParlimen);
        });
        if (!duplicate) liveBlackouts.push(candidate);
      }
      const matchedAlertIds = new Set();

      zones = zones.map((zone) => {
        const zoneGroup = normalizedScope(zone.zone_name || zone.jalan);
        const zoneParlimen = normalizedScope(zone.parlimen);
        const alert = liveBlackouts.find((candidate) => {
          const payload = candidate.latest_payload || {};
          const candidateGroup = normalizedScope(candidate.group_id || payload.group_id);
          const candidateParlimen = normalizedScope(payload.parlimen || payload.parliament);
          return candidateGroup
            && candidateGroup === zoneGroup
            && (!candidateParlimen || !zoneParlimen || candidateParlimen === zoneParlimen);
        });
        if (!alert) return zone;

        matchedAlertIds.add(alert.id);
        const payload = alert.latest_payload || {};
        const affected = Number(payload.affected_count ?? payload.peak_affected_count ?? alert.count ?? 0);
        const required = Number(payload.denominator_count ?? payload.total ?? zone.total ?? 0);
        return {
          ...zone,
          blackout: 1,
          blackout_status: String(alert.status || 'active').toUpperCase(),
          blackout_affected_count: affected,
          blackout_required_count: required,
          blackout_largest_continuous_cluster: Number(payload.largest_continuous_cluster || affected),
          blackout_incident_id: payload.incident_id || alert.alert_key,
          latest_update: alert.last_seen_at || zone.latest_update,
          severity: 'critical',
        };
      });

      for (const alert of liveBlackouts) {
        if (matchedAlertIds.has(alert.id)) continue;
        const payload = alert.latest_payload || {};
        const groupId = alert.group_id || payload.group_id;
        if (!groupId) continue;
        const affected = Number(payload.affected_count ?? payload.peak_affected_count ?? alert.count ?? 0);
        const required = Number(payload.denominator_count ?? payload.total ?? 0);
        zones.push({
          zone_id: `BLACKOUT_${normalizedScope(payload.parlimen)}_${normalizedScope(groupId)}`,
          zone_name: groupId,
          jalan: payload.jalan || groupId,
          parlimen: payload.parlimen || payload.parliament || 'Unknown',
          total: required,
          expected_on: 0,
          active: 0,
          on: 0,
          off: 0,
          offline: 0,
          blackout: 1,
          blackout_status: String(alert.status || 'active').toUpperCase(),
          blackout_affected_count: affected,
          blackout_required_count: required,
          blackout_largest_continuous_cluster: Number(payload.largest_continuous_cluster || affected),
          blackout_incident_id: payload.incident_id || alert.alert_key,
          power_loss: Number(payload.status_counts?.power_loss || affected),
          supply_fault: Number(payload.status_counts?.supply_fault || 0),
          day_burner: Number(payload.status_counts?.day_burner || 0),
          node_fault: Number(payload.status_counts?.node_fault || 0),
          sensor_fault: Number(payload.status_counts?.sensor_fault || 0),
          dim: 0,
          faulty: Number(payload.status_counts?.faulty || 0),
          under_observation: 0,
          availability_percent: required > 0 ? Number((((required - affected) / required) * 100).toFixed(1)) : 0,
          severity: 'critical',
          center: null,
          latest_update: alert.last_seen_at || null,
        });
      }
    } catch (blackoutError) {
      console.warn('[analytics] active blackout overlay failed:', blackoutError.message);
    }

    const incidents = [...incidentMap.values()].map((incident) => ({
      id: incident.id,
      title: incident.title,
      zone: incident.zone,
      jalan: incident.jalan,
      parlimen: incident.parlimen,
      severity: incident.severity,
      type: incident.type,
      count: incident.count,
      duration_minutes: minutesSince(new Date(incident.earliest_ms).toISOString(), nowMs),
      lat: incident.coord_count ? Number((incident.lat_sum / incident.coord_count).toFixed(6)) : null,
      lng: incident.coord_count ? Number((incident.lon_sum / incident.coord_count).toFixed(6)) : null,
      last_seen: incident.latest_ms ? new Date(incident.latest_ms).toISOString() : null,
    })).sort((a, b) => {
      const weight = { critical: 4, major: 3, warning: 2, watch: 1, normal: 0 };
      return (weight[b.severity] || 0) - (weight[a.severity] || 0) || b.count - a.count;
    });

    const lanternLightPoints = features.map((feature) => {
      const props = feature.properties || {};
      const [lng, lat] = feature.geometry?.coordinates || [];
      const lanternId = String(props.lantern_id || '').trim();
      if (!lanternId || lanternId === '-') return null;

      const hasV2Authority = String(props.classification_authority || '').toLowerCase() === 'streetlight_rule_engine_v2';
      const expectedOn = props.expected_lantern_on === true;
      const brightness = Math.max(0, Math.min(100, toNumber(props.brightness)));
      const latestMs = Date.parse(props.latest_update_at || '');
      const hasUsableTimestamp = isUsableObservationTime(latestMs, nowMs);
      const heartbeatAgeSeconds = hasUsableTimestamp ? secondsSince(props.latest_update_at, nowMs) : null;
      const hasFreshHeartbeat = isFreshObservationTime(latestMs, nowMs);
      const controllerStatus = resolveOverviewControllerStatus(props, nowMs);
      const status = resolveOverviewLanternStatus(props, controllerStatus, nowMs);
      const lampOutputState = String(hasV2Authority
        ? (props.lamp_state || status)
        : status).toLowerCase();
      const glowIntensity = lampOutputState === 'on' || lampOutputState === 'dim'
        ? Math.max(0.45, Math.min(1, brightness > 0 ? brightness / 100 : 0.72))
        : 0;

      return {
        lantern_id: lanternId,
        eui64: props.eui64 || '',
        node_id: props.node_id || '',
        node_class: props.node_class || '',
        group_id: props.group_id || '',
        otbr_id: props.otbr_id || '',
        lat,
        lng,
        status,
        current_state: status,
        lamp_state: lampOutputState,
        controller_status: controllerStatus,
        status_source: OVERVIEW_STATUS_SOURCE,
        supply_status: props.supply_status || null,
        health_status: hasV2Authority ? props.health_status || null : null,
        fault_code: hasV2Authority ? props.fault_code || null : null,
        fault_domain: hasV2Authority ? props.fault_domain || null : null,
        severity: hasV2Authority ? props.severity || null : null,
        rule_id: hasV2Authority ? props.rule_id || null : null,
        active_rule_id: hasV2Authority ? props.active_rule_id || null : null,
        candidate_rule_id: hasV2Authority ? props.candidate_rule_id || null : null,
        lifecycle_status: hasV2Authority ? props.lifecycle_status || null : null,
        rule_version: hasV2Authority ? props.rule_version || null : null,
        config_version: hasV2Authority ? props.config_version || null : null,
        rule_category: hasV2Authority ? props.rule_category || null : null,
        priority: hasV2Authority ? props.priority ?? null : null,
        lantern_faulty: hasV2Authority && props.lantern_faulty === true,
        effective_command: hasV2Authority ? props.effective_command || null : null,
        classification_evidence: hasV2Authority ? props.classification_evidence || null : null,
        secondary_faults: hasV2Authority ? props.secondary_faults || null : null,
        classification_authority: hasV2Authority ? 'streetlight_rule_engine_v2' : null,
        unverified_fault_code: null,
        unverified_fault_evidence: false,
        confidence: props.confidence ?? null,
        confidence_level: props.confidence_level || null,
        state_reason: props.state_reason || null,
        brightness,
        dim_level: props.dim_level ?? props.brightness ?? null,
        brightness_source: props.brightness_source || null,
        expected_on: expectedOn,
        last_seen: props.latest_update_at || null,
        heartbeat_age_seconds: heartbeatAgeSeconds,
        glow_intensity: Number(glowIntensity.toFixed(2)),
        parlimen: props.parlimen || 'Unknown',
        jalan: props.jalan || null,
        active_profile: props.auto_profile ?? null,
        auto_profile: props.auto_profile ?? null,
        control_profile: props.control_profile ?? null,
        lamp_mode: props.lamp_state || '',
        vrms: props.vrms ?? null,
        irms: props.irms ?? null,
        power: props.pwr ?? null,
        pwr: props.pwr ?? null,
        pf: props.pf ?? null,
        power_factor_source: props.power_factor_source || null,
        power_factor_confidence: props.power_factor_confidence || null,
        issue_status: props.issue_status || null,
        is_day_burning: props.is_day_burning === true,
        lantern_fault_code: hasV2Authority ? props.lantern_fault_code || null : null,
        lantern_fault_label: hasV2Authority ? props.lantern_fault_label || null : null,
        lantern_fault_status: hasV2Authority ? props.lantern_fault_status || null : 'UNVERIFIED',
        expected_pwm: props.lantern_expected_pwm ?? null,
        expected_state: props.lantern_expected_state || null,
        actual_state: props.lantern_actual_state || null,
        control_mode: props.ctrl_mode ?? null,
        lamp_ctrl: props.lamp_ctrl ?? null,
        // Set by refreshOverviewPointStatuses against the request's clock,
        // which every response passes through (see overviewOffReason).
        off_reason: null,
        availability_status: hasFreshHeartbeat ? 'ONLINE' : 'STALE',
        // The freshness half of the state/freshness split. `status` above is
        // the last observed lantern state and never changes because the radio
        // went quiet; these three say how old that observation is, and they
        // are what the map dims and the detail card reports as OFFLINE.
        data_freshness: lanternDataFreshness(props, nowMs),
        is_stale: !hasFreshHeartbeat,
        is_online: hasFreshHeartbeat,
        classification_freshness: hasV2Authority
          ? props.classification_freshness || (hasFreshHeartbeat ? 'FRESH' : 'STALE')
          : null,
        warning_rule_id: hasV2Authority ? props.warning_rule_id || null : null,
        warning_label: hasV2Authority ? props.warning_label || null : null,
        telemetry_time_status: !Number.isFinite(latestMs)
          ? 'MISSING'
          : !hasUsableTimestamp
            ? 'FUTURE'
            : hasFreshHeartbeat
              ? 'VALID'
              : 'STALE',
        lantern_fault_reason: props.lantern_fault_reason || null,
        mains_status: props.mains_status || null,
        power_loss_status: props.power_loss_status || null,
        power_loss_reason: props.power_loss_reason || null,
        blackout_status: props.blackout_status || null,
        blackout_group_id: props.blackout_group_id || null,
        blackout_incident_id: props.blackout_incident_id || null,
      };
    }).filter((point) =>
      point && Number.isFinite(Number(point.lat)) && Number.isFinite(Number(point.lng))
    );

    const expectedOnCount = features.reduce((sum, feature) =>
      sum + (feature.properties?.expected_lantern_on === true ? 1 : 0), 0);
    const totalLanterns = features.length;
    const telemetryCounts = lanternLightPoints.reduce((counts, point) => {
      const status = String(point.telemetry_time_status || 'MISSING').toUpperCase();
      if (status in counts) {
        counts[status] += 1;
      } else {
        counts.MISSING += 1;
      }
      return counts;
    }, {
      VALID: 0,
      STALE: 0,
      FUTURE: 0,
      MISSING: 0,
    });
    const recentHeartbeatCount = telemetryCounts.VALID;
    const noRecentHeartbeatCount = totalLanterns - recentHeartbeatCount;
    const activeTonight = lanternLightPoints.filter((point) => ['on', 'dim'].includes(point.current_state)).length;
    const offlineCount = lanternLightPoints.filter((point) => point.current_state === 'offline').length;
    const availability = totalLanterns > 0
      ? (recentHeartbeatCount / totalLanterns) * 100
      : 0;
    // Freshness is no longer a gate here. A lantern that stopped reporting
    // keeps the fault it last held (see applyFreshRuleStateOverlay), so its
    // code must keep being counted -- dropping it made this breakdown
    // disagree with status_counts, which counts the same retained fault.
    const faultCodes = lanternLightPoints.reduce((counts, point) => {
      if (point.classification_authority !== 'streetlight_rule_engine_v2'
        || String(point.lifecycle_status || '').toUpperCase() !== 'ACTIVE') return counts;
      if (point.lantern_fault_code) counts[point.lantern_fault_code] = (counts[point.lantern_fault_code] || 0) + 1;
      return counts;
    }, { 'LF-01': 0, 'LF-02': 0, 'LF-03': 0, 'LF-04': 0, 'LF-05': 0 });

    const blackoutZoneCount = zones.filter((zone) => zone.blackout > 0).length;
    // Canonical, mutually-exclusive live status snapshot.  Every consumer
    // (map, statistics, exports) can now display the exact same classification
    // without reconstructing electrical rules in the browser.
    // The authoritative label was resolved once per lantern in the point
    // projection above. Counting is only a regrouping of that label, so the
    // summary counters can never disagree with the zone rollups again.
    const statusCountKey = (point) => overviewStatusCountBucket(point.status);
    const emptyStatusCounts = () => ({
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
    });
    const statusCounts = lanternLightPoints.reduce((counts, point) => {
      counts[statusCountKey(point)] += 1;
      return counts;
    }, emptyStatusCounts());
    const emptyRuleCounts = () => Object.fromEntries(
      Object.keys(RULE_CATALOG).map((ruleId) => [ruleId, 0]),
    );
    const ruleCounts = emptyRuleCounts();
    const candidateRuleCounts = emptyRuleCounts();
    for (const point of lanternLightPoints) {
      if (point.classification_authority !== 'streetlight_rule_engine_v2') continue;
      const lifecycle = String(point.lifecycle_status || '').toUpperCase();
      const activeRuleId = String(point.active_rule_id || '').toUpperCase();
      const candidateRuleId = String(point.candidate_rule_id || '').toUpperCase();
      const normalRuleId = String(point.rule_id || '').toUpperCase();
      if (lifecycle === 'ACTIVE' && Object.hasOwn(ruleCounts, activeRuleId)) {
        ruleCounts[activeRuleId] += 1;
      } else if (lifecycle === 'NORMAL' && ['R01', 'R02', 'R03'].includes(normalRuleId)) {
        const presentedStatus = statusCountKey(point);
        const presentedRuleId = presentedStatus === 'off'
          ? 'R01'
          : presentedStatus === 'on'
            ? 'R02'
            : presentedStatus === 'dim'
              ? 'R03'
              : presentedStatus === 'day_burner'
                ? 'R04'
                : normalRuleId;
        ruleCounts[presentedRuleId] += 1;
      }
      if (lifecycle === 'CANDIDATE' && Object.hasOwn(candidateRuleCounts, candidateRuleId)) {
        candidateRuleCounts[candidateRuleId] += 1;
      }
    }

    // Small, authoritative parliament aggregates are always returned, even
    // when points_scope=issues only transfers fault markers. The browser must
    // never infer full coverage totals from a partial point collection.
    const parliamentMap = new Map();
    for (const point of lanternLightPoints) {
      const parlimen = String(point.parlimen || 'Unknown').trim() || 'Unknown';
      const key = parlimen.replace(/^PARLIMEN\s+/i, '').trim().toUpperCase();
      const bucket = parliamentMap.get(key) || {
        parlimen,
        total_lanterns: 0,
        status_counts: emptyStatusCounts(),
        // The freshness axis, per parliament. status_counts partitions the
        // same lanterns by last-known state, so these two overlap on purpose
        // and must never be subtracted from one another.
        fresh_count: 0,
        stale_count: 0,
        blackout_group_count: 0,
      };
      bucket.total_lanterns += 1;
      bucket.status_counts[statusCountKey(point)] += 1;
      if (point.data_freshness === 'FRESH') bucket.fresh_count += 1;
      else bucket.stale_count += 1;
      parliamentMap.set(key, bucket);
    }
    for (const zone of zones) {
      if (!(Number(zone.blackout) > 0)) continue;
      const key = String(zone.parlimen || 'Unknown')
        .replace(/^PARLIMEN\s+/i, '').trim().toUpperCase();
      const bucket = parliamentMap.get(key);
      if (bucket) bucket.blackout_group_count += 1;
    }
    const parliamentBreakdown = [...parliamentMap.values()]
      .map((bucket) => ({
        ...bucket,
        issues: sumOverviewIssueCounts(bucket.status_counts),
      }))
      .sort((a, b) => a.parlimen.localeCompare(b.parlimen));

    const v2EvaluatedLanterns = lanternLightPoints.filter((point) => (
      point.classification_authority === 'streetlight_rule_engine_v2'
    )).length;
    const suppressedLegacyIssueEvidence = 0;

    const response = {
      summary: {
        total_lanterns: totalLanterns,
        expected_on: expectedOnCount,
        active_tonight: activeTonight,
        offline: offlineCount,
        recent_heartbeats: recentHeartbeatCount,
        no_recent_heartbeats: noRecentHeartbeatCount,
        stale_heartbeats: telemetryCounts.STALE,
        future_heartbeats: telemetryCounts.FUTURE,
        missing_heartbeats: telemetryCounts.MISSING,
        // status_counts above is a partition by last-known lantern state and
        // says nothing about how current those readings are. This is the
        // other axis: how many of the same lanterns are reporting now. The
        // two are independent on purpose -- a lantern counted under `on` may
        // also be counted here as stale.
        freshness_counts: {
          fresh: recentHeartbeatCount,
          stale: telemetryCounts.STALE + telemetryCounts.FUTURE,
          missing: telemetryCounts.MISSING,
        },
        stale_lanterns: telemetryCounts.STALE + telemetryCounts.FUTURE,
        // Warnings are counted apart from issues on purpose: they are not
        // dispatchable conditions and are not in status_counts, so summing
        // them into `issues` would put them back where they were.
        warning_counts: countOverviewWarnings(lanternLightPoints),
        evaluated_at: evaluatedAt.toISOString(),
        snapshot_id: `live-${evaluatedAt.getTime()}`,
        data_source: 'canonical_database_snapshot',
        classification_authority: 'streetlight_rule_engine_v2',
        fault_classification_policy: 'active_v2_rules_only',
        v2_evaluated_lanterns: v2EvaluatedLanterns,
        v2_unavailable_lanterns: totalLanterns - v2EvaluatedLanterns,
        suppressed_legacy_issue_evidence: suppressedLegacyIssueEvidence,
        freshness_window_seconds: LIVE_HEARTBEAT_FRESH_SECONDS,
        status_counts: statusCounts,
        rule_counts: ruleCounts,
        candidate_rule_counts: candidateRuleCounts,
        parliament_breakdown: parliamentBreakdown,

        // Zone-level metric. Counts zones/groups with at least one blackout lantern.
        blackout_zone_count: blackoutZoneCount,

        // Backward-compatible alias for older frontend code.
        blackout_areas: blackoutZoneCount,

        critical: statusCounts.critical,
        power_loss: statusCounts.critical,
        supply_fault: statusCounts.supply_fault,
        day_burner: statusCounts.day_burner,
        node_fault: statusCounts.node_fault,
        sensor_fault: statusCounts.sensor_fault,
        asset_fault: statusCounts.asset_fault,
        availability_percent: Number(availability.toFixed(1)),
        lantern_faults: statusCounts.lantern_fault,
        fault_codes: faultCodes,
        last_updated: visualization.last_updated_at || visualization.generated_at,
      },
      zones,
      incidents,
    };

    const snapshot = {
      response,
      points: lanternLightPoints,
      density: buildMapDensitySnapshot(lanternLightPoints),
    };
    cacheOverviewSnapshot(cachedOverview.key, snapshot);
    pendingBuild.resolve(snapshot);
    // The base snapshot may have taken a few seconds to build (the CTE query,
    // SELMOS merge, and blackout overlay all run before this point), so
    // re-apply the cheap rule-state overlay once more immediately before
    // responding to close that window too.
    const freshSnapshot = await withFreshOverviewOverlay(snapshot, cachedOverview.key);
    return res.json(buildLanternOverviewWireResponse(freshSnapshot, query));
  } catch (e) {
    if (cachedOverview && pendingBuild) {
      failOverviewSnapshotBuild(cachedOverview.key, pendingBuild, e);
    }
    next(e);
  }
}

/*
|--------------------------------------------------------------------------
| Per-lantern heartbeat history
|--------------------------------------------------------------------------
| One button in the details drawer: "when did this lantern actually report".
| Deliberately NOT built on /devices/heatmap-replay, which the drawer's
| existing "Active Timetable" fetch already (mis)uses for this same question --
| that endpoint scans the ENTIRE city's `heartbeats` table for its whole
| requested window and ignores any node/eui64/lantern_id filter passed to it
| (see getNetworkHeatmapReplay), so every open of a canonical lantern's drawer
| pays for a full-fleet 24h query to answer a one-lantern question, and (a
| second, independent defect) the frontend's response walker does not even
| recognise that endpoint's `frames` key, so the whole cost buys nothing --
| `selectedNodeHistory` comes back empty for it regardless.
|
| This endpoint answers the same question the cheap way: canonical_node_
| observations already carries BOTH the canonical Kafka stream and the SELMOS
| feed under one identity_key (see [[canonical-heartbeat-identity-overlap]]),
| indexed as (identity_key, source_timestamp) -- an index range scan keyed on
| the lantern's own identities, not a table scan. Verified against node 8F76:
| 4.6ms warm for 138 rows spanning a month, against multi-second full-table
| queries elsewhere in this file for the SAME table without that index.
|--------------------------------------------------------------------------
*/
const LANTERN_HEARTBEAT_HISTORY_DEFAULT_DAYS = 14;
const LANTERN_HEARTBEAT_HISTORY_MAX_DAYS = 90;
const LANTERN_HEARTBEAT_HISTORY_DEFAULT_LIMIT = 200;
const LANTERN_HEARTBEAT_HISTORY_MAX_LIMIT = 500;

/**
 * GET /analytics/lantern-heartbeat-history
 *
 * Query params:
 *   identities  - required. Comma-separated candidate identity strings for
 *                 ONE lantern (its node_id, eui64, lantern_id -- whichever the
 *                 caller has). Every alias a lantern is known by maps to the
 *                 same identity_key on this table, so passing more than one
 *                 candidate costs nothing extra: the index serves an
 *                 `identity_key = ANY(...)` the same way it serves an
 *                 equality check.
 *   days        - lookback window, 1-90 (default 14). Bounds the response
 *                 size; the index scan itself is not what it protects, since
 *                 range-scanning a wider slice of one lantern's own rows on an
 *                 (identity_key, source_timestamp) index costs the same
 *                 either way.
 *   from, to    - optional ISO instants naming an ABSOLUTE window. When both
 *                 parse and `to` is after `from` (by at most 90 days) they
 *                 replace `days` entirely. Needed by the Historical page,
 *                 which reviews one past night rather than a lookback; see
 *                 the note at the window resolution below.
 *   limit       - row cap, 1-500 (default 200).
 */
/*
 * Power factor for one history reading, under the same policy the lantern
 * details card already uses (selmosPowerFactor in selmosService.js): prefer
 * what the controller reported, otherwise derive it from the reading itself.
 *
 * This matters because SELMOS's bulk status feed -- which produces ~99% of
 * the observations on this table -- reports voltage, current and active power
 * but NO power factor, so a reported pf exists on barely 1% of rows. The three
 * quantities it is computed from are present on ~100% of them, which is why
 * the details card can show a lantern's power factor while the chart beside it
 * showed "--" for the same instant: the card derives, the chart did not.
 *
 * `source` is returned alongside the value so the UI never presents a derived
 * figure as a controller reading.
 */
const historyPowerFactor = (reported, vrms, irms, powerW) => {
  if (Number.isFinite(reported) && reported >= 0 && reported <= 1) {
    return { value: reported, source: 'reported' };
  }
  if (!Number.isFinite(vrms) || !Number.isFinite(irms) || !Number.isFinite(powerW)) {
    return { value: null, source: null };
  }
  const apparentPower = Math.abs(vrms * irms);
  // Below ~1 VA the ratio is noise over a rounding error, not a power factor.
  if (apparentPower < 1) return { value: null, source: null };
  const ratio = Math.abs(powerW) / apparentPower;
  // Same tolerance as the card: a little over 1 is rounding, well over is a
  // reading that does not describe one circuit and must not be shown.
  if (!Number.isFinite(ratio) || ratio > 1.2) return { value: null, source: null };
  return { value: Number(Math.min(1, ratio).toFixed(3)), source: 'derived' };
};

export async function lanternHeartbeatHistory(req, res, next) {
  try {
    const query = req.query || {};
    const identities = String(query.identities || query.identity || '')
      .split(',')
      .map((value) => value.trim().toUpperCase())
      .filter(Boolean);
    // Dedupe: the same lantern's node_id/eui64/lantern_id often collapse to
    // one literal string (e.g. a SELMOS node where all three are equal), and
    // ANY() over a shorter array is strictly cheaper for the planner.
    const uniqueIdentities = [...new Set(identities)];
    if (!uniqueIdentities.length) {
      return res.status(400).json({ error: 'identities (comma-separated) is required' });
    }

    const days = clampInt(
      query.days,
      LANTERN_HEARTBEAT_HISTORY_DEFAULT_DAYS,
      1,
      LANTERN_HEARTBEAT_HISTORY_MAX_DAYS
    );
    const limit = clampInt(
      query.limit,
      LANTERN_HEARTBEAT_HISTORY_DEFAULT_LIMIT,
      1,
      LANTERN_HEARTBEAT_HISTORY_MAX_LIMIT
    );

    /*
     * Two ways to name the window, and they are not interchangeable.
     *
     * `days` is a lookback from now, which is what the drawer's chart wants.
     * The Historical page reviews ONE past operational night, and cannot use
     * it: this query answers newest-first under a row cap, so asking for a
     * night three weeks back as days=22 spends the whole cap on the last few
     * days and returns nothing from the night actually being reviewed -- an
     * empty answer that looks exactly like a lantern that sent nothing.
     * `from`/`to` name that night directly. Both are ISO instants; a
     * malformed or inverted pair falls back to the lookback rather than
     * erroring, so an older caller is unaffected.
     */
    const parseBound = (value) => {
      const parsed = Date.parse(String(value ?? ''));
      return Number.isFinite(parsed) ? new Date(parsed) : null;
    };
    const requestedFrom = parseBound(query.from);
    const requestedTo = parseBound(query.to);
    const hasExplicitWindow = requestedFrom
      && requestedTo
      && requestedTo.getTime() > requestedFrom.getTime()
      // Same ceiling the lookback is clamped to, so neither entry point can
      // ask this index for a wider range than the other.
      && (requestedTo.getTime() - requestedFrom.getTime())
        <= LANTERN_HEARTBEAT_HISTORY_MAX_DAYS * 24 * 60 * 60 * 1000;

    const to = hasExplicitWindow ? requestedTo : new Date();
    const from = hasExplicitWindow
      ? requestedFrom
      : new Date(to.getTime() - days * 24 * 60 * 60 * 1000);

    const rows = await sequelize.query(
      `
        SELECT
          identity_key,
          source_timestamp,
          received_at,
          data_source,
          canonical_payload ->> 'ack_code_label' AS ack_code,
          (canonical_payload ->> 'power_w')::double precision AS power_w,
          (canonical_payload ->> 'vrms')::double precision AS vrms,
          -- irms is present on effectively every observation (both data
          -- sources) and pf on the canonical-heartbeat ones. Leaving them out
          -- of this SELECT is why the drawer's heartbeat chart showed "--"
          -- for Current on every lantern and every reading: the data was
          -- there, it just never left the server.
          (canonical_payload ->> 'irms')::double precision AS irms,
          (canonical_payload ->> 'pf')::double precision AS pf,
          -- The control registers. Without them a consumer can classify a
          -- reading on the supply/power rows only: R04, R05, R07 and R17 all
          -- turn on whether the lamp was COMMANDED on, and the browser's
          -- projection of the V2 workbook has no other way to know. Leaving
          -- them out is why a relay-stuck-closed lantern read as a plain ON
          -- on the Historical page's status timeline while the card beside it
          -- named the rule. Present on the canonical rows and null on the
          -- SELMOS copies, which is exactly the row the consumer keeps when
          -- the same instant arrives from both feeds.
          (canonical_payload ->> 'lamp_ctrl')::double precision AS lamp_ctrl,
          (canonical_payload ->> 'zcd')::double precision AS zcd,
          (canonical_payload ->> 'on_ctrl')::double precision AS on_ctrl,
          (canonical_payload ->> 'off_ctrl')::double precision AS off_ctrl,
          (canonical_payload ->> 'dim_ctrl')::double precision AS dim_ctrl,
          /*
           * The rest of the controller's own status byte and header.
           *
           * None of these classify anything -- the rules above do that -- but
           * they are what makes a heartbeat readable as an EVENT rather than
           * as four electrical numbers: why the node sent it
           * (ack_code_meaning), whether it still had mains (ac_status),
           * whether its voltage sensor was answering (vsensor), what dim
           * level it believed it was at, and how its own controller was
           * powered (dc_v -- the ~5 V logic rail, NOT the mains).
           *
           * Present on CANONICAL_HEARTBEAT_V1 rows and null on the SELMOS
           * copies, which carry no status byte at all; see the note on the
           * control registers above.
           */
          canonical_payload ->> 'ack_code_meaning' AS ack_code_meaning,
          canonical_payload ->> 'message_id' AS message_id,
          (canonical_payload ->> 'queue_msg')::double precision AS queue_msg,
          (canonical_payload ->> 'dc_v')::double precision AS dc_v,
          (canonical_payload ->> 'brightness_percent')::double precision AS brightness_percent,
          (canonical_payload ->> 'ac_status')::double precision AS ac_status,
          (canonical_payload ->> 'vsensor')::double precision AS vsensor,
          (canonical_payload ->> 'auto_profile')::double precision AS auto_profile,
          (canonical_payload ->> 'gps_timefix')::double precision AS gps_timefix,
          -- Stored as a string by the normalizer, and it is a raw 4-bit code
          -- from the GPS status byte rather than a dilution-of-precision
          -- figure, so it is passed through untouched and never given a unit.
          canonical_payload ->> 'hdop' AS hdop
        FROM canonical_node_observations
        WHERE identity_key IN (:identities)
          AND source_timestamp >= :from
          AND source_timestamp <= :to
        ORDER BY source_timestamp DESC
        LIMIT :limit
      `,
      {
        replacements: { identities: uniqueIdentities, from, to, limit },
        type: QueryTypes.SELECT,
      }
    );

    return res.json({
      identities: uniqueIdentities,
      window: { from: from.toISOString(), to: to.toISOString() },
      count: rows.length,
      truncated: rows.length >= limit,
      rows: rows.map((row) => {
        const pf = historyPowerFactor(row.pf, row.vrms, row.irms, row.power_w);
        return {
          timestamp: row.source_timestamp,
          received_at: row.received_at,
          source: row.data_source,
          ack_code: row.ack_code || null,
          power_w: row.power_w,
          vrms: row.vrms,
          irms: row.irms,
          pf: pf.value,
          pf_source: pf.source,
          lamp_ctrl: row.lamp_ctrl,
          zcd: row.zcd,
          on_ctrl: row.on_ctrl,
          off_ctrl: row.off_ctrl,
          dim_ctrl: row.dim_ctrl,
          ack_code_meaning: row.ack_code_meaning,
          message_id: row.message_id,
          queue_msg: row.queue_msg,
          dc_v: row.dc_v,
          brightness_percent: row.brightness_percent,
          ac_status: row.ac_status,
          vsensor: row.vsensor,
          auto_profile: row.auto_profile,
          gps_timefix: row.gps_timefix,
          hdop: row.hdop,
        };
      }),
    });
  } catch (err) {
    return next(err);
  }
}

const projectRuleIntervalEvidence = (evidence) => {
  if (!evidence || typeof evidence !== 'object') return null;
  const registers = evidence.evidence && typeof evidence.evidence === 'object' ? evidence.evidence : {};
  const projected = {
    effective_command: registers.effective_command ?? evidence.effective_command ?? null,
    vrms: registers.vrms ?? null,
    irms: registers.irms ?? null,
    power_w: registers.power_w ?? null,
    zcd: registers.zcd ?? null,
    fault_code: evidence.fault_code || null,
    severity: evidence.severity || null,
  };
  return Object.values(projected).some((value) => value !== null) ? projected : null;
};

/**
 * GET /analytics/lantern-rule-timeline
 *
 * The rule engine's OWN verdict history for one lantern across a window, as
 * closed intervals rather than as events.
 *
 * Why this exists, and why the heartbeat history cannot answer it:
 *
 * A consumer handed raw telemetry can only re-derive the rows the registers
 * reach. Half the workbook is not reachable that way at all -- R08 "lantern
 * fault while on" needs the commanded state, which a SELMOS-sourced
 * observation does not carry -- and none of it is reachable once the lantern
 * goes quiet, because there are no registers to read. So a lantern the
 * Historical map drew BECAUSE it was faulted would be re-derived as a calm
 * OFF, and the review would show no fault at all on a screen whose entire
 * purpose is to show when the fault was. Node 63B1 is the case that named
 * this: R08 ACTIVATED 2026-09-20 and never resolved, so every hour of the
 * 21 Sept review was a standing lantern fault, and the band drew ON/OFF.
 *
 * The engine is the fault authority (see the notes on
 * getStreetlightV2LiveStatus in the browser and applyFreshRuleStateOverlay
 * here). This returns what it decided, on the same terms
 * historicalV2EventsOutcomeRows uses for the map, so the band and the pin can
 * never disagree:
 *
 *   - Intervals are measured on the READING's clock
 *     (HISTORICAL_V2_OBSERVED_AT), not on ingest time. A SELMOS power cut is
 *     routinely ingested well after the hour it describes.
 *   - The engine holds one active rule per lantern, so an activation's
 *     interval is closed by the NEXT event of any kind for that lantern --
 *     including R10, which is not a fault but still moves the lantern off
 *     whatever it was carrying.
 *   - Events BEFORE the window are read. A fault that activated days earlier
 *     and was never resolved stands through the whole window; bounding the
 *     scan at `from` is what would lose exactly the case this was built for.
 *   - R10 is not a fault and is never returned as an interval, matching
 *     HISTORICAL_V2_FAULT_RULES.
 *
 * Query params: identities (required, comma-separated aliases for ONE
 * lantern), from / to (ISO instants, required).
 */
export async function lanternRuleTimeline(req, res, next) {
  try {
    const query = req.query || {};
    const identities = [...new Set(
      String(query.identities || query.identity || '')
        .split(',')
        .map((value) => value.trim().toUpperCase())
        .filter(Boolean)
    )];
    if (!identities.length) {
      return res.status(400).json({ error: 'identities (comma-separated) is required' });
    }

    const parseBound = (value) => {
      const parsed = Date.parse(String(value ?? ''));
      return Number.isFinite(parsed) ? new Date(parsed) : null;
    };
    const from = parseBound(query.from);
    const to = parseBound(query.to);
    if (!from || !to || to.getTime() <= from.getTime()) {
      return res.status(400).json({ error: 'from and to must be ISO instants with to after from' });
    }
    if ((to.getTime() - from.getTime()) > LANTERN_HEARTBEAT_HISTORY_MAX_DAYS * 24 * 60 * 60 * 1000) {
      return res.status(400).json({ error: `window must be at most ${LANTERN_HEARTBEAT_HISTORY_MAX_DAYS} days` });
    }

    const rows = await sequelize.query(
      `
        WITH ordered AS (
          SELECT
            e.id,
            e.rule_id,
            e.transition,
            e.data_source,
            e.evidence,
            ${HISTORICAL_V2_OBSERVED_AT} AS observed_at,
            -- One active rule per lantern: whatever comes next closes this.
            lead(${HISTORICAL_V2_OBSERVED_AT}) OVER (
              PARTITION BY e.identity_key
              ORDER BY ${HISTORICAL_V2_OBSERVED_AT}, e.id
            ) AS superseded_at
          FROM streetlight_rule_events e
          WHERE e.identity_key IN (:identities)
            AND ${HISTORICAL_V2_OBSERVED_AT} <= :to
        )
        SELECT *
        FROM ordered
        WHERE transition = 'ACTIVATED'
          AND rule_id IN (:faultRules)
          -- Overlaps the window: still open, or closed after it started.
          AND coalesce(superseded_at, 'infinity'::timestamptz) > :from
        ORDER BY observed_at ASC
      `,
      {
        replacements: { identities, from, to, faultRules: HISTORICAL_V2_FAULT_RULES },
        type: QueryTypes.SELECT,
      }
    );

    return res.json({
      identities,
      window: { from: from.toISOString(), to: to.toISOString() },
      count: rows.length,
      intervals: rows.map((row) => ({
        rule_id: row.rule_id,
        // The same taxonomy the historical map paints the pin with.
        status: historicalV2StatusForRule(row.rule_id),
        from: row.observed_at,
        // null means the engine had not moved this lantern off the rule by
        // the end of the window -- the fault was still standing.
        to: row.superseded_at || null,
        data_source: row.data_source || null,
        // Projected, not passed through. The stored decision is ~3KB of
        // engine bookkeeping (thresholds, candidates, version stamps) and a
        // night can carry several intervals; what a reader needs is the
        // reading that tripped the rule, which is the same handful of
        // registers the heartbeat tooltip beside it shows.
        evidence: projectRuleIntervalEvidence(row.evidence),
      })),
    });
  } catch (err) {
    return next(err);
  }
}

export async function lanternVisualizationReplay(req, res, next) {
  try {
    const parsed = parseVisualizationReplayRange(req.query || {});
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    const { startMs, endMs, bucketMinutes } = parsed;
    const bucketMs = bucketMinutes * 60 * 1000;
    const frameCount = Math.max(1, Math.ceil((endMs - startMs) / bucketMs));
    const parlimen = normalizeParlimenFilter(req.query?.parlimen);
    const whereParlimen = parlimen
      ? `AND ${normalizedParlimenSql('coalesce(o.parlimen, od.parlimen)')} = :parlimen`
      : '';

    const rows = await sequelize.query(
      `
        SELECT
          coalesce(
            nullif(btrim(coalesce(d.lantern_id, od.lantern_id)), ''),
            nullif(btrim(coalesce(d.eui64, od.eui64)), ''),
            nullif(btrim(coalesce(d.node_id, od.eui64, h.node_id)), ''),
            nullif(btrim(coalesce(h.otbr_id, d.otbr_id, od.otbr_id)), '')
          ) AS identity_key,
          coalesce(d.lantern_id, od.lantern_id, h.node_id) AS lantern_id,
          coalesce(d.eui64, od.eui64, h.node_id) AS eui64,
          coalesce(d.node_id, od.eui64, h.node_id) AS node_id,
          coalesce(h.otbr_id, d.otbr_id, od.otbr_id) AS otbr_id,
          coalesce(d.group_id, od.group_id, '') AS group_id,
          coalesce(d.lat, od.lat) AS lat,
          coalesce(d.lon, od.lon) AS lon,
          coalesce(o.parlimen, od.parlimen, '') AS parlimen,
          coalesce(h.ack_code, '') AS ack_code,
          lower(coalesce(h.ack_code, '')) AS heartbeat_status,
          h.pwr,
          h.irms,
          h.vrms,
          h.pf,
          h.dim_ctrl AS brightness,
          h.created_at AS reported_time,
          (extract(epoch from h.created_at) * 1000)::bigint AS ts_ms,
          (
            upper(coalesce(h.ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
            OR (h.vrms IS NOT NULL AND h.vrms < ${POWER_LOSS_VOLTAGE_THRESHOLD})
          ) AS is_powercut,
          (
            NOT (
              upper(coalesce(h.ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
              OR (h.vrms IS NOT NULL AND h.vrms < ${POWER_LOSS_VOLTAGE_THRESHOLD})
            )
            AND h.vrms IS NOT NULL
            AND h.vrms > 0
            AND (h.vrms < ${LOW_VOLTAGE_THRESHOLD} OR h.vrms > ${HIGH_VOLTAGE_THRESHOLD})
          ) AS is_supply_fault,
          (
            NOT (
              upper(coalesce(h.ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
              OR (h.vrms IS NOT NULL AND h.vrms < ${POWER_LOSS_VOLTAGE_THRESHOLD})
            )
            AND NOT (
              h.vrms IS NOT NULL
              AND h.vrms > 0
              AND (h.vrms < ${LOW_VOLTAGE_THRESHOLD} OR h.vrms > ${HIGH_VOLTAGE_THRESHOLD})
            )
            AND h.dim_ctrl >= 100
            AND h.pwr IS NOT NULL
            AND h.pwr < ${LANTERN_POWER_ON_WATTS}
          ) AS is_faulty,
          true AS has_lantern_data,
          CASE WHEN od.eui64 IS NOT NULL THEN 'node-otbr' ELSE 'node-ftd' END AS node_class
        FROM heartbeats h
        LEFT JOIN devices d
          ON upper(d.node_id) = upper(h.node_id)
          OR upper(d.eui64) = upper(h.node_id)
        LEFT JOIN otbrs od
          ON upper(od.eui64) = upper(h.node_id)
          OR upper(od.otbr_id) = upper(h.node_id)
        LEFT JOIN otbrs o
          ON o.otbr_id = coalesce(h.otbr_id, d.otbr_id, od.otbr_id)
        WHERE h.created_at >= :start
          AND h.created_at < :end
          ${whereParlimen}
        ORDER BY h.created_at ASC
      `,
      {
        type: QueryTypes.SELECT,
        replacements: {
          start: new Date(startMs),
          end: new Date(endMs),
          parlimen,
        },
      }
    );

    const frames = Array.from({ length: frameCount }, (_, index) =>
      makeEmptyLanternFrame(startMs + index * bucketMs, bucketMs)
    );

    for (const row of rows) {
      const rowMs = latestUpdateMs(row);
      if (!Number.isFinite(rowMs) || rowMs < startMs || rowMs >= endMs) continue;
      const frameIndex = Math.min(frames.length - 1, Math.max(0, Math.floor((rowMs - startMs) / bucketMs)));
      const state = classifyLanternVisualizationRow(row, new Date(rowMs));
      const replayLampState = state.powerCut || state.supplyFault || state.faulty ? 'fault' : (state.actualOn ? 'on' : 'off');
      const lat = Number(row.lat);
      const lon = Number(row.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

      frames[frameIndex].data.features.push({
        type: 'Feature',
        id: `${row.lantern_id || row.eui64 || row.node_id || row.identity_key || 'lantern'}-${rowMs}`,
        geometry: { type: 'Point', coordinates: [lon, lat] },
        properties: {
          lantern_id: row.lantern_id || row.node_id || row.eui64 || '-',
          eui64: row.eui64 || '',
          node_id: row.node_id || '',
          node_class: row.node_class || '',
          parlimen: row.parlimen || 'Unknown',
          group_id: row.group_id || '',
          otbr_id: row.otbr_id || '',
          lamp_state: replayLampState,
          is_online: true,
          is_faulty: state.faulty,
          is_supply_fault: state.supplyFault,
          is_blackout: state.blackout,
          is_late_on: state.lateOn,
          issue_status: state.issueStatus,
          expected_lantern_on: state.expectedOn,
          actual_lantern_on: state.actualOn,
          latest_update_at: state.latestUpdateAt,
          replay_ts_ms: rowMs,
        },
      });
      frames[frameIndex].feature_count += 1;
      frames[frameIndex].blackout_count += state.blackout ? 1 : 0;
      frames[frameIndex].late_on_count += state.lateOn ? 1 : 0;
      frames[frameIndex].incident_count += state.issueStatus ? 1 : 0;
    }

    return res.json({
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
      bucket_minutes: bucketMinutes,
      parlimen: parlimen || null,
      frame_count: frames.length,
      total_features: frames.reduce((sum, frame) => sum + frame.feature_count, 0),
      total_blackouts: frames.reduce((sum, frame) => sum + frame.blackout_count, 0),
      total_late_on: frames.reduce((sum, frame) => sum + frame.late_on_count, 0),
      frames,
    });
  } catch (e) {
    next(e);
  }
}

// ---------------------------------------------------------------------------
// Historical issue-map endpoint
// ---------------------------------------------------------------------------
const HISTORICAL_STATUS_COLORS = {
  CRITICAL: '#ef4444',
  BLACKOUT: '#8b5cf6',
  LANTERN_FAULT: '#f43f5e',
  SUPPLY_FAULT: '#3b82f6',
  DAY_BURNER: '#f97316',
  SENSOR_FAULT: '#facc15',
  NODE_FAULT: '#c084fc',
  ASSET_FAULT: '#ec4899',
  LATE_ON: '#eab308',
  OFFLINE: '#64748b',
};

// The reviewed hour reports what the lantern was last observed to be during
// that hour. A controller that had gone quiet does not erase the fault it was
// last carrying, so silence is reported as staleness beside the state (see
// `stale` on the classification) rather than replacing it with OFFLINE. Only
// a lantern with no reading at all in that hour has nothing to show.
function historicalStatusForState(state = {}) {
  if (state.blackout || state.powerCut) return 'CRITICAL';
  if (state.sensorFault) return 'SENSOR_FAULT';
  if (state.nodeFault) return 'NODE_FAULT';
  if (state.supplyFault) return 'SUPPLY_FAULT';
  if (state.faulty) return 'LANTERN_FAULT';
  if (state.dayBurning) return 'DAY_BURNER';
  if (state.assetFault) return 'ASSET_FAULT';
  if (state.lateOn) return 'LATE_ON';
  if (!state.hasData) return 'OFFLINE';
  if (state.actualOn) return 'ON';
  return 'OFF';
}

export const HISTORICAL_V2_HOURS = Object.freeze([
  7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
  19, 20, 21, 22, 23, 0, 1, 2, 3, 4, 5, 6,
]);
export const HISTORICAL_V2_NIGHT_HOURS = HISTORICAL_V2_HOURS;
const HISTORICAL_V2_FAULT_RULES = Object.freeze([
  'R04', 'R05', 'R06', 'R07', 'R08', 'R09',
  'R11', 'R12', 'R13', 'R14', 'R15', 'R16', 'R17', 'R18',
]);

function historicalV2StatusForRule(ruleId) {
  const id = String(ruleId || '').trim().toUpperCase();
  if (id === 'R04') return 'DAY_BURNER';
  if (['R05', 'R07'].includes(id)) return 'SENSOR_FAULT';
  if (id === 'R16') return 'INCOMPLETE_TELEMETRY';
  if (['R06', 'R18'].includes(id)) return 'NODE_FAULT';
  if (['R08', 'R09', 'R17'].includes(id)) return 'LANTERN_FAULT';
  // R10 returns null below: under-voltage is a warning, so the historical
  // taxonomy has no fault bucket for it and it is not counted as one.
  if (['R11', 'R15'].includes(id)) return 'SUPPLY_FAULT';
  if (id === 'R12') return 'CRITICAL';
  if (id === 'R13') return 'BLACKOUT';
  if (id === 'R14') return 'ASSET_FAULT';
  return null;
}

function emptyHistoricalV2Counts() {
  return {
    critical: 0,
    blackout: 0,
    supply_fault: 0,
    lantern_fault: 0,
    day_burner: 0,
    sensor_fault: 0,
    node_fault: 0,
    asset_fault: 0,
    all_faults: 0,
  };
}

function historicalV2CountKey(status) {
  const keys = {
    CRITICAL: 'critical',
    BLACKOUT: 'blackout',
    SUPPLY_FAULT: 'supply_fault',
    LANTERN_FAULT: 'lantern_fault',
    DAY_BURNER: 'day_burner',
    SENSOR_FAULT: 'sensor_fault',
    NODE_FAULT: 'node_fault',
    ASSET_FAULT: 'asset_fault',
  };
  return keys[status] || null;
}

function countHistoricalV2Outcomes(rows = []) {
  const uniqueRows = new Map();
  rows.forEach((row) => {
    const identity = row.identity_key || row.lantern_id || row.node_id || row.eui64;
    const ruleId = row.night_outcome_rule_id || row.rule_id;
    const key = `${String(identity || '').toUpperCase()}|${String(ruleId || '').toUpperCase()}`;
    if (identity && ruleId && !uniqueRows.has(key)) uniqueRows.set(key, row);
  });
  return Array.from(uniqueRows.values()).reduce((counts, row) => {
    const key = historicalV2CountKey(historicalV2StatusForRule(row.night_outcome_rule_id));
    if (!key) return counts;
    counts[key] += 1;
    counts.all_faults += 1;
    return counts;
  }, emptyHistoricalV2Counts());
}

function historicalV2ConfirmedAt(row = {}, fallback = null) {
  const candidates = [
    row.confirmed_at,
    row.classification_evidence?.outcome_decision?.source_timestamp,
    row.classification_evidence?.outcome_decision?.evaluated_at,
    row.first_heartbeat_at,
    fallback,
  ];
  for (const candidate of candidates) {
    const parsed = candidate instanceof Date ? candidate : new Date(candidate || '');
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return null;
}

export function getHistoricalV2HourContext(calendarDate, hour, now = new Date()) {
  const numericHour = Number(hour);
  if (!Number.isFinite(numericHour) || numericHour < 0 || numericHour > 23) return null;
  const hourInt = Math.floor(numericHour);
  const nextDate = addDaysToMalaysiaDate(calendarDate, 1);
  const hourDate = hourInt >= 7 ? calendarDate : nextDate;
  const hourStart = new Date(`${hourDate}T${String(hourInt).padStart(2, '0')}:00:00.000+08:00`);
  const snapshotAt = new Date(`${hourDate}T${String(hourInt).padStart(2, '0')}:59:59.999+08:00`);

  if (!Number.isFinite(hourStart.getTime())) return null;

  // If this hour starts in the future, it has not occurred yet.
  const isFuture = hourStart.getTime() > now.getTime();
  if (isFuture) {
    return {
      calendarDate,
      hour: hourInt,
      isFuture: true,
      isDaytime: false,
      operationDate: null,
      window: null,
      hourStart: null,
      snapshotAt: null,
    };
  }

  // Daytime window (07:00 to 18:59): streetlights off / daytime.
  if (hourInt >= 7 && hourInt < 19) {
    return {
      calendarDate,
      hour: hourInt,
      isFuture: false,
      isDaytime: true,
      operationDate: null,
      window: null,
      hourStart,
      snapshotAt,
    };
  }

  // Night hours (19:00 to 23:59 and 00:00 to 06:59): belongs to the night operation for nextDate.
  return {
    calendarDate,
    hour: hourInt,
    isFuture: false,
    isDaytime: false,
    operationDate: nextDate,
    window: nightOperationWindowForDate(nextDate),
    hourStart,
    snapshotAt,
  };
}

function historicalV2SnapshotAt(calendarDate, hour) {
  const ctx = getHistoricalV2HourContext(calendarDate, hour);
  return ctx?.snapshotAt || null;
}

/*
 * Per-operation-date cache for the V2 outcome rows.
 *
 * The rows for an operation date are IDENTICAL for all 24 hours of that date --
 * sendHistoricalV2IssueMap filters them by hour after the fact -- yet scrubbing
 * the historical rail re-ran the whole query on every step. The query is the
 * expensive half of the endpoint: three LEFT JOIN LATERAL location lookups per
 * fault row, each matching on lantern_id/eui64/node_id with OR, which Postgres
 * cannot serve from a single index.
 *
 * A finished operation date never changes, so it is held for 10 minutes. The
 * in-progress date is still being written by the nightly service, so it gets a
 * short window instead -- long enough to cover an hour-by-hour scrub, short
 * enough that a running night stays current.
 */
const HISTORICAL_V2_ROWS_TTL_MS = 10 * 60_000;
const HISTORICAL_V2_ROWS_TTL_TODAY_MS = 30_000;
const HISTORICAL_V2_ROWS_CACHE_MAX = 24;
const historicalV2RowsCache = new Map();

const historicalV2RowsTtl = (operationDate) => (
  operationDate === formatMalaysiaDate(new Date())
    ? HISTORICAL_V2_ROWS_TTL_TODAY_MS
    : HISTORICAL_V2_ROWS_TTL_MS
);

// Requests for the same date that arrive while its rows are being built share
// that one build. The Historical tab warm-up asks for several hours of one
// night at once; on a cold cache each used to run the full query in parallel.
const historicalV2RowsInFlight = new Map();

async function historicalV2OutcomeRows(operationDate, { includeLocations = false } = {}) {
  const cacheKey = `${operationDate}|${includeLocations ? 'loc' : 'noloc'}`;
  const cached = historicalV2RowsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.rows;

  const pending = historicalV2RowsInFlight.get(cacheKey);
  if (pending) return pending;
  const build = historicalV2OutcomeRowsUncached(operationDate, { includeLocations });
  historicalV2RowsInFlight.set(cacheKey, build);
  let rows;
  try {
    rows = await build;
  } finally {
    historicalV2RowsInFlight.delete(cacheKey);
  }

  historicalV2RowsCache.set(cacheKey, {
    rows,
    expiresAt: Date.now() + historicalV2RowsTtl(operationDate),
  });
  // Bounded: one entry per date/shape, oldest evicted first.
  if (historicalV2RowsCache.size > HISTORICAL_V2_ROWS_CACHE_MAX) {
    historicalV2RowsCache.delete(historicalV2RowsCache.keys().next().value);
  }
  return rows;
}

async function historicalV2OutcomeRowsUncached(operationDate, { includeLocations = false } = {}) {
  const locationSelect = includeLocations
    ? ', coalesce(device_location.lat, otbr_location.lat, selmos_location.lat) AS lat, coalesce(device_location.lon, otbr_location.lon, selmos_location.lon) AS lon'
    : '';
  const locationJoin = includeLocations ? `
    LEFT JOIN LATERAL (
      SELECT d.lat, d.lon
      FROM devices d
      WHERE d.lantern_id IN (f.identity_key, f.lantern_id)
         OR d.eui64 IN (f.identity_key, f.eui64, f.node_id)
         OR d.node_id IN (f.identity_key, f.node_id, f.eui64)
      LIMIT 1
    ) device_location ON true
    LEFT JOIN LATERAL (
      SELECT o.lat, o.lon
      FROM otbrs o
      WHERE o.lantern_id IN (f.identity_key, f.lantern_id)
         OR o.eui64 IN (f.identity_key, f.eui64, f.node_id)
         OR o.otbr_id IN (f.identity_key, f.otbr_id, f.node_id)
      LIMIT 1
    ) otbr_location ON true
    LEFT JOIN LATERAL (
      SELECT s.lat, s.lon
      FROM selmos_node_statuses s
      WHERE f.node_class = 'selmos'
        AND (
          s.lantern_id IN (f.identity_key, f.lantern_id)
          OR s.node_id IN (f.identity_key, f.node_id, f.eui64)
        )
      LIMIT 1
    ) selmos_location ON true
  `
    : '';

  return sequelize.query(`
    WITH fault_rows AS MATERIALIZED (
      SELECT
        d.*,
        d.classification_evidence #>> '{outcome_decision,source_timestamp}' AS confirmed_at
      FROM night_operation_lantern_daily d
      WHERE d.operation_date = :operation_date::date
        AND d.classification_authority = 'streetlight_rule_engine_v2'
        AND d.night_outcome_rule_id IN (:fault_rule_ids)
    )
    SELECT f.*${locationSelect}
    FROM fault_rows f
    ${locationJoin}
    ORDER BY f.parlimen NULLS LAST, f.group_id NULLS LAST, f.identity_key
  `, {
    replacements: {
      operation_date: operationDate,
      fault_rule_ids: HISTORICAL_V2_FAULT_RULES,
    },
    type: QueryTypes.SELECT,
  });

}

function historicalV2Feature(row) {
  const status = historicalV2StatusForRule(row.night_outcome_rule_id);
  const lat = Number(row.lat);
  const lon = Number(row.lon);
  if (!status || !Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return null;
  const confirmedAt = historicalV2ConfirmedAt(row, row.window_to);
  const activeAtNightEnd = String(row.lifecycle_status || '').toUpperCase() === 'ACTIVE'
    && String(row.active_rule_id || '').toUpperCase() === String(row.night_outcome_rule_id || '').toUpperCase();
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: {
      id: row.identity_key,
      lantern_id: row.lantern_id || row.node_id || row.eui64 || row.identity_key,
      eui64: row.eui64 || '',
      node_id: row.node_id || '',
      node_class: row.node_class || '',
      parlimen: row.parlimen || 'Unknown',
      group_id: row.group_id || '',
      otbr_id: row.otbr_id || '',
      status,
      state: status,
      color: HISTORICAL_STATUS_COLORS[status] || '#64748b',
      /*
       * `source`, `classification_authority` and `count_semantics` are NOT
       * repeated here.
       *
       * All three are constants that the response already carries at its top
       * level, and no client reads them off a feature (verified across the v2
       * frontend). On the peak hour of a night -- 2,612 features, 2.87MB --
       * they cost 395KB of identical strings, and `final_lifecycle_status`,
       * `first_heartbeat_at` and `peak_power`, which nothing reads at all,
       * cost another 199KB. Together ~21% of the payload the browser had to
       * download, parse and walk on every hour step.
       */
      rule_id: row.night_outcome_rule_id,
      night_outcome_rule_id: row.night_outcome_rule_id,
      active_rule_id: activeAtNightEnd ? row.active_rule_id : null,
      rule_version: row.rule_version || null,
      config_version: row.config_version || null,
      rule_category: row.rule_category || null,
      health_status: row.health_status || null,
      fault_code: row.fault_code || null,
      fault_domain: row.fault_domain || null,
      severity: row.severity || null,
      priority: row.priority ?? null,
      confirmed_at: confirmedAt?.toISOString() || null,
      sampled_at: confirmedAt?.toISOString() || null,
      last_heartbeat_at: row.last_heartbeat_at || null,
      power: row.avg_pwr ?? null,
      voltage: row.avg_vrms ?? null,
      // The fault above is what the lantern was last known to be carrying.
      // When false, no telemetry arrived from it inside the reviewed window,
      // so the fault is retained evidence rather than a live observation --
      // the map marks it, it does not drop it. Absent (night-outcome rows,
      // which are built from readings that did arrive) means fresh.
      telemetry_fresh: row.telemetry_fresh === false ? false : true,
    },
  };
}

// How far back a standing-state query looks for the activation that put a
// lantern into its current fault. A fault latched a week ago and never
// resolved is still a fault, but the lookback keeps the scan bounded as the
// event log grows rather than walking all history on every hour scrub.
const HISTORICAL_V2_STANDING_LOOKBACK_DAYS = Math.max(
  1,
  Number(process.env.HISTORICAL_V2_STANDING_LOOKBACK_DAYS || 30) || 30
);

/*
 * What an hour of historical review counts.
 *
 * Two kinds of row, and a lantern needs only one of them:
 *
 *   (a) a V2 ACTIVATED transition stamped inside the hour -- the fault began
 *       here;
 *   (b) a fault that was already ACTIVE when the hour opened and was still
 *       unresolved when it closed, on a lantern that reported inside the hour.
 *
 * (b) is the half this used to be missing, and its absence was visible: an R12
 * power loss that latched at 19:00 and was still being re-confirmed by a
 * heartbeat every 15 minutes appeared in the 19:00 bucket and in no bucket
 * after it, so 01:00 reported zero critical faults while the live drawer for
 * the same lantern read "R12 - Power loss - ACTIVE, ongoing since 19:00".
 * An hour is a state of the network, not a list of the minute's new alarms.
 *
 * The reporting probe is what keeps (b) honest, and it is the whole reason
 * this is not simply "every unresolved activation". A lantern that has gone
 * silent carries its last known fault in the event log forever; counting that
 * would put a fault on the map for an hour in which nobody observed anything.
 * So a carried-in fault has to be backed by an observation the engine actually
 * ingested in that hour. The probe applies to (b) ONLY, which makes this
 * strictly additive: nothing the activation window already counted can be
 * removed by it.
 *
 * Still true, and still the point of the "v2" in the name: no raw SELMOS
 * status or voltage reading may manufacture a fault. Every row here is a V2
 * rule activation the engine persisted.
 */
const HISTORICAL_V2_MAP_COUNT_SEMANTICS = 'hourly_v2_standing_or_activated_faults';

/*
 * The clock an hour of historical review is measured on.
 *
 * `occurred_at` is when the engine INGESTED a heartbeat; `source_timestamp` is
 * when the lantern took the reading. For the canonical stream they are the
 * same instant. For SELMOS -- which is polled, not pushed -- they are not: the
 * lag was ~20 minutes at the median and ~32 at p95 on 2026-09-16, and 1,160 of
 * that night's 2,174 SELMOS activations (53.4%) were filed under a different
 * hour than the reading they came from.
 *
 * A historical review asks "what was faulted AT 06:00", so it has to be the
 * reading's own clock. Ingest time answers "what did we learn between 06:00
 * and 07:00", which is a live-monitoring question and the reason this screen
 * disagreed with the night report's Early OFF tile for the same two hours.
 *
 * Switching the axis reorders almost nothing -- 72 of 273,157 events (0.03%)
 * change position within their lantern's sequence -- so the lifecycle the
 * intervals are built from survives intact, and `source_timestamp` is never
 * null on this table.
 */
const HISTORICAL_V2_OBSERVED_AT = "coalesce(e.source_timestamp, e.occurred_at)";

async function historicalV2EventsOutcomeRows(from, to, {
  includeLocations = false,
  dedupe = true,
  // Include faults that were already standing when the window opened and had
  // not been resolved when it closed, on lanterns that reported inside it.
  // See HISTORICAL_V2_MAP_COUNT_SEMANTICS for why an hour needs these.
  carryStanding = true,
  // When set, each row is marked with whether the lantern actually reported
  // telemetry within this many seconds before `to`, as `telemetry_fresh`.
  //
  // This used to be a filter that DROPPED stale rows, on the same
  // "stale heartbeat outranks fault severity" rule the live overview applied.
  // Both are gone: a latched fault on a lantern that has stopped reporting is
  // still the last thing known about that lantern, so the reviewed hour keeps
  // showing it and reports the silence as staleness instead. The probe is
  // retained as a projected flag so the map can mark those rows.
  freshTelemetrySeconds = null,
} = {}) {
  const locationSelect = includeLocations
    ? ', coalesce(device_location.lat, otbr_location.lat, selmos_location.lat, f.lat) AS lat, coalesce(device_location.lon, otbr_location.lon, selmos_location.lon, f.lon) AS lon'
    : '';
  const locationJoin = includeLocations ? `
    LEFT JOIN LATERAL (
      SELECT d.lat, d.lon
      FROM devices d
      WHERE d.lantern_id IN (f.identity_key, f.lantern_id)
         OR d.eui64 IN (f.identity_key, f.eui64, f.node_id)
         OR d.node_id IN (f.identity_key, f.node_id, f.eui64)
      LIMIT 1
    ) device_location ON true
    LEFT JOIN LATERAL (
      SELECT o.lat, o.lon
      FROM otbrs o
      WHERE o.lantern_id IN (f.identity_key, f.lantern_id)
         OR o.eui64 IN (f.identity_key, f.eui64, f.node_id)
         OR o.otbr_id IN (f.identity_key, f.otbr_id, f.node_id)
      LIMIT 1
    ) otbr_location ON true
    LEFT JOIN LATERAL (
      SELECT s.lat, s.lon
      FROM selmos_node_statuses s
      WHERE s.node_id IN (f.identity_key, f.node_id, f.lantern_id)
         OR s.lantern_id IN (f.identity_key, f.lantern_id, f.node_id)
      LIMIT 1
    ) selmos_location ON true
  ` : '';

  // Runs before the identity/location enrichment below, so it may only
  // reference columns that exist on streetlight_rule_events itself. For
  // SELMOS-sourced states identity_key is the SELMOS node id, so these two
  // cover the fleet (verified: this gate reproduces the live map's fault set
  // exactly for the current hour).
  const freshnessProbe = freshTelemetrySeconds
    ? `EXISTS (
        SELECT 1
        FROM selmos_heartbeats sh
        -- Two equality probes OR-ed, NOT a node_id IN (a, b).
        --
        -- The IN form looks equivalent and reads better, but measured on this
        -- fleet it was consistently ~2x SLOWER (hour 22: 4.96s -> 9.96s, hour
        -- 23: 4.48s -> 10.51s, min of 3 runs each). Postgres plans the OR as
        -- two index scans BitmapOr-ed together and the IN as one ScalarArrayOp
        -- scan over selmos_heartbeats_node_id_refresh_time; on a 4.7M-row,
        -- 4.9GB table the former wins here. Do not "tidy" this into an IN.
        WHERE (sh.node_id = f.identity_key OR sh.node_id = f.node_id)
          AND sh.refresh_time > :freshFrom
          AND sh.refresh_time <= :to
      )`
    : 'true';

  // Reduce to the surviving faults on the bare event table FIRST, then enrich.
  // Every identity/location lookup here (selmos_node_statuses, devices, otbrs,
  // and the optional laterals) matches on OR-ed id columns, which cannot use an
  // index well and costs about a scan apiece per row. Enriching before the
  // DISTINCT ON meant paying that for every event in the lookback window; a
  // standing-state query spans ~30 days rather than one hour, which took the
  // daytime map to ~4s per hour -- unusable for slider scrubbing. Deduplicating
  // and gating first leaves only the handful of rows that survive.
  // A carried-in fault may have latched well before the reviewed hour, so the
  // event scan has to reach back far enough to find the activation that put
  // the lantern where it is. Without carry-in, one hour of events is all the
  // window needs.
  const eventsFrom = carryStanding
    ? new Date(new Date(to).getTime() - HISTORICAL_V2_STANDING_LOOKBACK_DAYS * 24 * 60 * 60 * 1000)
    : from;

  // Still ACTIVE at the end of the window, and the lantern reported inside it.
  //
  // Probed on `source_timestamp`, the same clock the hour itself is measured
  // on (see HISTORICAL_V2_OBSERVED_AT): the question is whether the lantern
  // was reporting DURING that hour, not whether we happened to ingest
  // something during it.
  const carriedStanding = carryStanding
    ? `OR (
        coalesce(e.superseded_at, 'infinity'::timestamptz) > :to
        AND EXISTS (
          SELECT 1
          FROM canonical_node_observations o
          WHERE o.identity_key = e.identity_key
            AND o.source_timestamp >= :from
            AND o.source_timestamp <= :to
        )
      )`
    : '';

  // The interval pass carries only the columns it needs; the full event row
  // (with its ~1.2KB `evidence`) is fetched by id for the few survivors.
  //
  // The lookback covers the whole event table (it only starts 2026-08-27), so
  // sorting `e.*` for the window meant sorting ~400k wide rows on every hour
  // requested: ~500MB of external-merge temp files per call, ~100GB a day,
  // which is what saturated the disk and froze the VM. Narrow, the same sort
  // fits in work_mem. Verified identical output (2026-09-24 hour 19: 1,742
  // rows, EXCEPT ALL empty both ways).
  const rows = await sequelize.query(`
    WITH window_events AS (
      SELECT e.id,
             e.identity_key,
             e.rule_id,
             e.transition,
             ${HISTORICAL_V2_OBSERVED_AT} AS observed_at,
             -- The engine holds ONE active rule per lantern, so the next event
             -- of any kind for that lantern is what closes this one's
             -- interval. R10 is deliberately NOT filtered out here even though
             -- it is never counted as a fault: an R10 activation is still the
             -- engine moving the lantern off whatever it was carrying, and
             -- dropping it would leave the replaced fault looking standing.
             -- Ties break by id, which the engine writes in order
             -- (RESOLVED_REPLACED first, then the ACTIVATED that replaced it).
             lead(${HISTORICAL_V2_OBSERVED_AT}) OVER (
               PARTITION BY e.identity_key ORDER BY ${HISTORICAL_V2_OBSERVED_AT}, e.id
             ) AS superseded_at
      FROM streetlight_rule_events e
      -- Bounded on the reading's own clock, NOT on occurred_at. An event may
      -- be ingested well after the hour it describes -- a SELMOS power cut
      -- typically is -- and bounding on ingest would put it out of reach of
      -- the hour it actually belongs to.
      WHERE ${HISTORICAL_V2_OBSERVED_AT} >= :eventsFrom
        AND ${HISTORICAL_V2_OBSERVED_AT} <= :to
    ),
    surviving AS (
      ${dedupe ? 'SELECT DISTINCT ON (e.identity_key, e.rule_id)' : 'SELECT'} e.id, e.observed_at, e.superseded_at
      FROM window_events e
      WHERE e.transition = 'ACTIVATED'
        -- R10 under-voltage is absent: it is a warning, so the historical
        -- review has no fault to show for it. Keep in step with
        -- HISTORICAL_V2_FAULT_RULES.
        AND e.rule_id IN ('R04', 'R05', 'R06', 'R07', 'R08', 'R09', 'R11', 'R12', 'R13', 'R14', 'R15', 'R16', 'R17', 'R18')
        AND (
          e.observed_at >= :from
          ${carriedStanding}
        )
      ${dedupe ? `
      -- Keep one V2 activation per lantern and rule in the requested window.
      -- The id column breaks same-timestamp ties deterministically; it must
      -- not be reduced to one row per lantern because two V2 fault types are
      -- two legitimate hourly issues.
      ORDER BY e.identity_key, e.rule_id, e.observed_at DESC, e.id DESC` : ''}
    ),
    latest_raw AS (
      SELECT e.*, s.observed_at, s.superseded_at
      FROM surviving s
      JOIN streetlight_rule_events e ON e.id = s.id
    ),
    active_raw AS (
      SELECT f.*, ${freshnessProbe} AS telemetry_fresh
      FROM latest_raw f
    ),
    latest_events AS (
      SELECT
        e.identity_key,
        e.node_id,
        coalesce(s.lantern_id, d.lantern_id, e.identity_key) AS lantern_id,
        coalesce(d.eui64, s.node_id, '') AS eui64,
        coalesce(d.otbr_id, '') AS otbr_id,
        coalesce(d.group_id, s.street_code, '') AS group_id,
        coalesce(o.parlimen, s.parliament, '') AS parlimen,
        'selmos' AS node_class,
        e.rule_id AS night_outcome_rule_id,
        e.rule_id AS active_rule_id,
        'ACTIVE' AS lifecycle_status,
        e.transition,
        e.occurred_at,
        e.source_timestamp,
        e.rule_version,
        e.config_version,
        e.evidence,
        e.evidence #>> '{fault_code}' AS fault_code,
        e.evidence #>> '{fault_domain}' AS fault_domain,
        e.evidence #>> '{severity}' AS severity,
        e.evidence #>> '{health_status}' AS health_status,
        e.evidence #>> '{rule_category}' AS rule_category,
        (e.evidence #>> '{priority}')::int AS priority,
        (e.evidence #>> '{evidence,power_w}')::double precision AS avg_pwr,
        (e.evidence #>> '{evidence,vrms}')::double precision AS avg_vrms,
        (e.evidence #>> '{evidence,irms}')::double precision AS avg_irms,
        e.observed_at AS confirmed_at,
        e.telemetry_fresh,
        coalesce(d.lat, s.lat) AS lat,
        coalesce(d.lon, s.lon) AS lon
      FROM active_raw e
      LEFT JOIN selmos_node_statuses s ON s.node_id = e.identity_key OR s.lantern_id = e.identity_key
      LEFT JOIN devices d ON d.node_id = e.identity_key OR d.lantern_id = e.identity_key OR d.eui64 = e.identity_key
      LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
    )
    SELECT f.*${locationSelect}
    FROM latest_events f
    ${locationJoin}
    ORDER BY f.parlimen NULLS LAST, f.group_id NULLS LAST, f.identity_key
  `, {
    replacements: {
      from,
      to,
      eventsFrom,
      ...(freshTelemetrySeconds
        ? { freshFrom: new Date(new Date(to).getTime() - freshTelemetrySeconds * 1000) }
        : {}),
    },
    type: QueryTypes.SELECT,
  });

  if (!dedupe) return rows;

  // Location enrichment can match more than one historical location row for
  // the same lantern. The event itself is still one heartbeat/rule issue, so
  // never let enrichment multiply the hourly count.
  const uniqueRows = new Map();
  rows.forEach((row) => {
    const identity = row.identity_key || row.lantern_id || row.node_id || row.eui64;
    const ruleId = row.night_outcome_rule_id || row.rule_id;
    const key = `${String(identity || '').toUpperCase()}|${String(ruleId || '').toUpperCase()}`;
    if (identity && ruleId && !uniqueRows.has(key)) uniqueRows.set(key, row);
  });
  return Array.from(uniqueRows.values());
}

// One hour's rows are the same for every viewport and parliament: those
// filters run in JS on the result. The Live Map warm-up, the Historical tab
// and every other browser ask for the same few hours, and a browser that
// aborts and re-asks never cancels the query already running -- on 2026-09-25
// four hours were requested 24 times in one hour, 20 of them aborted, each a
// full event-table scan. Same TTLs as historicalV2OutcomeRows; bounded low
// because a peak hour is ~2,600 rows carrying their evidence.
const HISTORICAL_V2_HOUR_ROWS_CACHE_MAX = 8;
const historicalV2HourRowsCache = new Map();
const historicalV2HourRowsInFlight = new Map();

async function historicalV2HourRows(ctx, snapshotAsOf) {
  const finished = snapshotAsOf.getTime() >= ctx.snapshotAt.getTime();
  const cacheKey = `${ctx.hourStart.toISOString()}|${ctx.snapshotAt.toISOString()}`;
  const cached = historicalV2HourRowsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.rows;

  const pending = historicalV2HourRowsInFlight.get(cacheKey);
  if (pending) return pending;
  const build = historicalV2EventsOutcomeRows(ctx.hourStart, snapshotAsOf, {
    includeLocations: true,
    carryStanding: true,
  });
  historicalV2HourRowsInFlight.set(cacheKey, build);
  let rows;
  try {
    rows = await build;
  } finally {
    historicalV2HourRowsInFlight.delete(cacheKey);
  }

  historicalV2HourRowsCache.delete(cacheKey);
  historicalV2HourRowsCache.set(cacheKey, {
    rows,
    expiresAt: Date.now() + (finished ? HISTORICAL_V2_ROWS_TTL_MS : HISTORICAL_V2_ROWS_TTL_TODAY_MS),
  });
  if (historicalV2HourRowsCache.size > HISTORICAL_V2_HOUR_ROWS_CACHE_MAX) {
    historicalV2HourRowsCache.delete(historicalV2HourRowsCache.keys().next().value);
  }
  return rows;
}

async function sendHistoricalV2IssueMap(res, calendarDate, hour, query = {}) {
  const now = new Date();
  const ctx = getHistoricalV2HourContext(calendarDate, hour, now);

  const emptyResponse = (modeText) => res.json({
    date: calendarDate,
    operation_date: calendarDate,
    hour,
    mode: modeText,
    classification_authority: 'streetlight_rule_engine_v2',
    count_semantics: HISTORICAL_V2_MAP_COUNT_SEMANTICS,
    window: {
      from: ctx?.hourStart ? ctx.hourStart.toISOString() : new Date(`${calendarDate}T${String(hour).padStart(2, '0')}:00:00.000+08:00`).toISOString(),
      to: ctx?.snapshotAt ? ctx.snapshotAt.toISOString() : new Date(`${calendarDate}T${String(hour).padStart(2, '0')}:59:59.999+08:00`).toISOString(),
    },
    snapshot_at: ctx?.snapshotAt ? ctx.snapshotAt.toISOString() : null,
    available_hours: HISTORICAL_V2_HOURS,
    total_features: 0,
    total_aggregates: 0,
    summary: emptyHistoricalV2Counts(),
    data: { type: 'FeatureCollection', features: [] },
  });

  if (!ctx || ctx.isFuture) {
    return emptyResponse('Rule Engine V2 outcome (future window)');
  }

  // Faults the network was carrying in this hour: activated inside it, or
  // still standing at its close on a lantern that reported inside it. No
  // nightly aggregate and no raw status reading can enter this snapshot.
  const snapshotAsOf = ctx.snapshotAt.getTime() > now.getTime() ? now : ctx.snapshotAt;
  const eventRows = await historicalV2HourRows(ctx, snapshotAsOf);
  const allCandidateRows = eventRows;

  const snapshotRows = allCandidateRows.filter((row) => {
    if (query.parlimen && normalizeParlimenFilter(row.parlimen) !== normalizeParlimenFilter(query.parlimen)) return false;
    const lat = Number(row.lat);
    const lon = Number(row.lon);
    const bounds = [query.north, query.south, query.east, query.west].map(Number);
    if (bounds.every(Number.isFinite)) {
      const [north, south, east, west] = bounds;
      if (!(lat >= south && lat <= north && lon >= west && lon <= east)) return false;
    }
    return true;
  });
  const features = snapshotRows.map(historicalV2Feature).filter(Boolean);

  return res.json({
    date: calendarDate,
    operation_date: calendarDate,
    hour,
    mode: 'Rule Engine V2 heartbeat-classified issue window',
    classification_authority: 'streetlight_rule_engine_v2',
    count_semantics: HISTORICAL_V2_MAP_COUNT_SEMANTICS,
    window: {
      from: ctx.hourStart.toISOString(),
      to: ctx.snapshotAt.toISOString(),
    },
    snapshot_at: ctx.snapshotAt.toISOString(),
    available_hours: HISTORICAL_V2_HOURS,
    total_features: features.length,
    total_aggregates: 0,
    summary: countHistoricalV2Outcomes(snapshotRows),
    data: { type: 'FeatureCollection', features },
  });
}

/**
 * The hourly measure the map draws, for a whole operation day in one query.
 *
 * The map and this series sit in the same panel, so they must agree hour for
 * hour -- the panel read as self-contradicting once already, when the chart
 * plotted discrete daily outcomes against the map's hourly count. The rule
 * here is therefore a deliberate transcription of the map's own, and any
 * change to HISTORICAL_V2_MAP_COUNT_SEMANTICS has to land in both: a fault
 * counts for an hour when it activated inside it, or when it was still
 * standing at its close and the lantern reported inside it.
 *
 * Twenty-four point-in-time queries would be twenty-four scans of the event
 * log; the activation intervals are built once here and each hour is matched
 * against them.
 *
 * Returns hour-start epoch ms -> Map of "identity|rule" -> ruleId rather than
 * counts, because the caller needs both: a count per hour, and a day total
 * that does not count a lantern six times for carrying one fault through six
 * hours.
 */
async function historicalV2IssuesByHour(hourWindows = [], { parlimen = null } = {}) {
  const windows = hourWindows.filter((entry) => (
    entry?.hourStart instanceof Date
    && entry?.snapshotAt instanceof Date
    && Number.isFinite(entry.hourStart.getTime())
    && Number.isFinite(entry.snapshotAt.getTime())
    && entry.snapshotAt >= entry.hourStart
  ));
  if (!windows.length) return new Map();

  const dayEnd = new Date(Math.max(...windows.map((entry) => entry.snapshotAt.getTime())));
  const dayStart = new Date(Math.min(...windows.map((entry) => entry.hourStart.getTime())));
  const eventsFrom = new Date(
    dayStart.getTime()
    - HISTORICAL_V2_STANDING_LOOKBACK_DAYS * 24 * 60 * 60 * 1000
  );

  // The identity -> parliament resolution costs a scan apiece on OR-ed id
  // columns. Only join it when a filter actually needs it: on the unscoped
  // city trend it roughly doubles the query on this dataset.
  const scoped = Boolean(normalizeParlimenFilter(parlimen));
  const locationCte = scoped
    ? `, ids AS (SELECT DISTINCT identity_key FROM issues),
    loc AS (
      SELECT i.identity_key, coalesce(o.parlimen, s.parliament, '') AS parlimen
      FROM ids i
      LEFT JOIN selmos_node_statuses s ON s.node_id = i.identity_key OR s.lantern_id = i.identity_key
      LEFT JOIN devices d ON d.node_id = i.identity_key OR d.lantern_id = i.identity_key OR d.eui64 = i.identity_key
      LEFT JOIN otbrs o ON o.otbr_id = d.otbr_id
    )`
    : '';
  const locationJoin = scoped ? 'JOIN loc ON loc.identity_key = i.identity_key' : '';
  const locationFilter = scoped
    ? `WHERE upper(regexp_replace(coalesce(loc.parlimen, ''), '^PARLIMEN\\s+', '', 'i')) = :parlimen`
    : '';

  const rows = await sequelize.query(`
    -- ARRAY[...] rather than CAST(:hourStarts AS timestamptz[]): Sequelize
    -- expands an array replacement into a bare comma-separated list, which
    -- only parses inside an ARRAY constructor. The two arrays are unnested
    -- together so each hour keeps its own end, which matters for the hour
    -- that is still running and ends at "now".
    WITH hours AS (
      SELECT * FROM unnest(
        ARRAY[:hourStarts]::timestamptz[],
        ARRAY[:hourEnds]::timestamptz[]
      ) AS h(h_start, h_end)
    ),
    window_events AS (
      SELECT e.identity_key, e.rule_id, e.transition, e.id,
             ${HISTORICAL_V2_OBSERVED_AT} AS observed_at,
             -- See the map's copy of this window: every rule id participates,
             -- R10 included, because closing an interval is about the engine
             -- moving off a rule, not about which rules are counted. Both run
             -- on the reading's clock (HISTORICAL_V2_OBSERVED_AT), which is
             -- what keeps the series and the map agreeing hour for hour.
             lead(${HISTORICAL_V2_OBSERVED_AT}) OVER (
               PARTITION BY e.identity_key ORDER BY ${HISTORICAL_V2_OBSERVED_AT}, e.id
             ) AS superseded_at
      FROM streetlight_rule_events e
      WHERE ${HISTORICAL_V2_OBSERVED_AT} >= :eventsFrom
        AND ${HISTORICAL_V2_OBSERVED_AT} <= :dayEnd
    ),
    activations AS (
      SELECT * FROM window_events
      WHERE transition = 'ACTIVATED'
        -- R10 under-voltage is a warning, not a fault. Keep in step with
        -- HISTORICAL_V2_FAULT_RULES and the map's query.
        AND rule_id IN ('R04', 'R05', 'R06', 'R07', 'R08', 'R09', 'R11', 'R12', 'R13', 'R14', 'R15', 'R16', 'R17', 'R18')
    ),
    -- Which lanterns the engine actually ingested something from, per hour.
    -- received_at, not source_timestamp: see the note on the map's probe.
    --
    -- MATERIALIZED is load-bearing, not a hint. This CTE is referenced once,
    -- so Postgres inlines it by default -- and inlined into the carried-in
    -- branch below it became a per-candidate-row re-run of the whole
    -- hours x observations join: 82s for one day's trend against 1.4s
    -- materialized.
    --
    -- The constant day bounds are load-bearing too. They are implied by the
    -- join, but the planner cannot see through unnest(), so without them it
    -- parallel-seq-scanned all 11GB of observations on every call (~0.7s
    -- and ~330MB of index reads with them). Those scans evicted the page
    -- cache and saturated the disk: the 2026-09-25 afternoon VM stalls.
    reported AS MATERIALIZED (
      SELECT DISTINCT h.h_start, o.identity_key
      FROM hours h
      JOIN canonical_node_observations o
        ON o.source_timestamp >= h.h_start
       AND o.source_timestamp <= h.h_end
      WHERE o.source_timestamp >= :dayStart
        AND o.source_timestamp <= :dayEnd
    ),
    -- The two halves of the measure, kept apart so each is a plain join the
    -- planner can hash rather than one OR it has to evaluate row by row.
    -- UNION, not UNION ALL: a fault that both started in an hour and was
    -- still standing at its close is one issue.
    issues AS (
      -- (a) activated inside the hour.
      SELECT h.h_start, a.identity_key, a.rule_id
      FROM hours h
      JOIN activations a
        ON a.observed_at >= h.h_start
       AND a.observed_at <= h.h_end
      UNION
      -- (b) already standing when the hour opened, still unresolved at its
      -- close, and the lantern reported inside it.
      SELECT h.h_start, a.identity_key, a.rule_id
      FROM hours h
      JOIN activations a
        ON a.observed_at < h.h_start
       -- Each hour looks back exactly as far as the map does for that same
       -- hour. One window for the whole day (the earliest hour's) would let a
       -- later hour count faults the map itself excludes.
       AND a.observed_at >= h.h_start - CAST(:lookbackDays AS int) * interval '1 day'
       AND coalesce(a.superseded_at, 'infinity'::timestamptz) > h.h_end
      JOIN reported r
        ON r.h_start = h.h_start
       AND r.identity_key = a.identity_key
    )${locationCte}
    SELECT i.h_start, i.identity_key, i.rule_id
    FROM issues i
    ${locationJoin}
    ${locationFilter}
  `, {
    replacements: {
      eventsFrom,
      dayStart,
      dayEnd,
      hourStarts: windows.map((entry) => entry.hourStart.toISOString()),
      hourEnds: windows.map((entry) => entry.snapshotAt.toISOString()),
      lookbackDays: HISTORICAL_V2_STANDING_LOOKBACK_DAYS,
      ...(scoped ? { parlimen: normalizeParlimenFilter(parlimen) } : {}),
    },
    type: QueryTypes.SELECT,
  });

  const byHour = new Map();
  for (const row of rows) {
    const key = new Date(row.h_start).getTime();
    let issues = byHour.get(key);
    if (!issues) {
      issues = new Map();
      byHour.set(key, issues);
    }
    // Keyed by lantern AND rule: two V2 fault types on one lantern are two
    // legitimate issues, exactly as the map counts them.
    issues.set(`${String(row.identity_key).toUpperCase()}|${String(row.rule_id).toUpperCase()}`, row.rule_id);
  }
  return byHour;
}

// Counts an hour's issue map the same way countHistoricalV2Outcomes counts
// rows, so the two paths can never bucket a rule differently.
function countHistoricalV2RuleIds(ruleIdsByIssue) {
  const counts = emptyHistoricalV2Counts();
  if (!ruleIdsByIssue) return counts;
  for (const ruleId of ruleIdsByIssue.values()) {
    const key = historicalV2CountKey(historicalV2StatusForRule(ruleId));
    if (!key) continue;
    counts[key] += 1;
    counts.all_faults += 1;
  }
  return counts;
}

/*
 * The trend is one query over a whole operation day of observations (~20s on a
 * cold disk, several hundred MB of sort spill) and it had no cache: the Live
 * map's Historical warm-up asks for three days on every page load, so every
 * reload re-ran all three beside the live requests. Same TTL policy as the
 * rows cache above: a finished operation day is held for 10 minutes, the one
 * still running for 30 seconds. Concurrent identical requests share one build.
 */
const HISTORICAL_V2_TREND_CACHE_MAX = 64;
const historicalV2TrendCache = new Map();
const historicalV2TrendInFlight = new Map();

async function sendHistoricalV2IssueTrend(res, calendarDate, query = {}) {
  const cacheKey = `${calendarDate}|${normalizeParlimenFilter(query.parlimen) || ''}`;
  const cached = historicalV2TrendCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return res.json(cached.payload);

  let build = historicalV2TrendInFlight.get(cacheKey);
  if (!build) {
    build = buildHistoricalV2IssueTrend(calendarDate, query).then((result) => {
      historicalV2TrendCache.set(cacheKey, {
        payload: result.payload,
        expiresAt: Date.now() + (result.dayFinished ? HISTORICAL_V2_ROWS_TTL_MS : HISTORICAL_V2_ROWS_TTL_TODAY_MS),
      });
      if (historicalV2TrendCache.size > HISTORICAL_V2_TREND_CACHE_MAX) {
        historicalV2TrendCache.delete(historicalV2TrendCache.keys().next().value);
      }
      return result;
    }).finally(() => {
      historicalV2TrendInFlight.delete(cacheKey);
    });
    historicalV2TrendInFlight.set(cacheKey, build);
  }
  const { payload } = await build;
  return res.json(payload);
}

async function buildHistoricalV2IssueTrend(calendarDate, query = {}) {
  const now = new Date();
  const startOfDay = new Date(`${calendarDate}T07:00:00.000+08:00`);
  const nextDate = addDaysToMalaysiaDate(calendarDate, 1);
  const endOfDay = new Date(`${nextDate}T06:59:59.999+08:00`);
  const effectiveEnd = now < endOfDay ? now : endOfDay;

  const hourContexts = HISTORICAL_V2_HOURS.map((hour) => ({
    hour,
    ctx: getHistoricalV2HourContext(calendarDate, hour, now),
  }));

  const windows = hourContexts
    .filter(({ ctx }) => ctx && !ctx.isFuture && ctx.hourStart)
    .map(({ hour, ctx }) => ({
      hour,
      hourStart: ctx.hourStart,
      // An hour that is still running can only be reviewed up to now, the
      // same clamp the map applies to its own snapshot instant.
      snapshotAt: ctx.snapshotAt > now ? now : ctx.snapshotAt,
    }));

  const issuesByHour = await historicalV2IssuesByHour(windows, { parlimen: query.parlimen });

  // Union of the hours, so a lantern carrying one fault through six hours is
  // one lantern in the day headline rather than six.
  const dayIssues = new Map();

  const trendData = hourContexts.map(({ hour, ctx }) => {
    if (!ctx || ctx.isFuture) {
      return {
        hour,
        time: `${String(hour).padStart(2, '0')}:00`,
        critical: null,
        blackout: null,
        supply_fault: null,
        lantern_fault: null,
        day_burner: null,
        sensor_fault: null,
        node_fault: null,
        asset_fault: null,
        all_faults: null,
        total: null,
      };
    }

    const issues = issuesByHour.get(ctx.hourStart.getTime()) || new Map();
    issues.forEach((ruleId, key) => dayIssues.set(key, ruleId));
    const hourly = countHistoricalV2RuleIds(issues);

    return {
      hour,
      time: `${String(hour).padStart(2, '0')}:00`,
      ...hourly,
      total: hourly.all_faults,
    };
  });

  const summary = countHistoricalV2RuleIds(dayIssues);

  const peakStandingHour = trendData.reduce((max, current) => {
    if (current.all_faults === null || current.all_faults === undefined) return max;
    if (!max || current.all_faults > max.all_faults) return current;
    return max;
  }, null);

  const maxCriticalHour = trendData.reduce((max, current) => {
    if (current.critical === null || current.critical === undefined) return max;
    if (!max || current.critical > max.critical) return current;
    return max;
  }, null);

  const payload = {
    date: calendarDate,
    operation_date: calendarDate,
    mode: 'Rule Engine V2 hourly standing issues',
    classification_authority: 'streetlight_rule_engine_v2',
    count_semantics: HISTORICAL_V2_MAP_COUNT_SEMANTICS,
    series_semantics: HISTORICAL_V2_MAP_COUNT_SEMANTICS,
    // The day total is the union of the hours, not their sum.
    summary_semantics: 'operation_day_unique_lantern_faults',
    window: {
      from: startOfDay.toISOString(),
      to: endOfDay.toISOString(),
    },
    snapshot_at: effectiveEnd.toISOString(),
    available_hours: HISTORICAL_V2_HOURS,
    total_features: summary.all_faults,
    total_aggregates: 0,
    peak_critical_hour: maxCriticalHour?.hour ?? null,
    peak_heartbeat_issue_hour: peakStandingHour?.hour ?? null,
    peak_heartbeat_issue_count: peakStandingHour?.all_faults ?? null,
    summary,
    trend: trendData,
    trendData,
  };
  return { payload, dayFinished: now >= endOfDay };
}

/**
 * GET /analytics/historical-issue-map
 *
 * Query params:
 *   date         – YYYY-MM-DD (required)
 *   hour         – 0..23 (required)
 *   north, south, east, west – viewport bounds (optional)
 *   zoom         – map zoom level (optional, used for aggregate grid sizing)
 *   aggregate    – if truthy, also return aggregate bar features
 *   issues_only  – if truthy, only return lanterns with an active issue
 *   parlimen     – optional parliament filter
 */
export async function historicalIssueMap(req, res, next) {
  try {
    const query = req.query || {};
    const dateStr = String(query.date || '').trim();
    const hour = clampInt(query.hour, null, 0, 23);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || hour === null) {
      return res.status(400).json({ error: 'date (YYYY-MM-DD) and hour (0-23) are required' });
    }

    // There is one historical authority: the V2 heartbeat-window replay.
    // Never fall through to the retired raw telemetry classifier, even when an
    // old client sends snapshot=telemetry.
    const v2Response = await sendHistoricalV2IssueMap(res, dateStr, hour, query);
    if (v2Response) return v2Response;

    const numericHour = Number(hour);
    if (!Number.isFinite(numericHour) || numericHour < 0 || numericHour > 23) {
      return res.status(400).json({ error: 'Hour must be an integer between 0 and 23' });
    }

    // Build a 1-hour window in MYT (Asia/Kuala_Lumpur = UTC+8) for 7am to 7am operation day
    const nextDate = addDaysToMalaysiaDate(dateStr, 1);
    const hourDate = numericHour >= 7 ? dateStr : nextDate;
    const startIso = `${hourDate}T${String(numericHour).padStart(2, '0')}:00:00.000+08:00`;
    const endIso = `${hourDate}T${String(numericHour).padStart(2, '0')}:59:59.999+08:00`;
    let windowStart = new Date(startIso);
    let windowEnd = new Date(endIso);
    const now = new Date();

    const isFuture = windowStart.getTime() > now.getTime();

    if (isFuture) {
      return res.json({
        date: dateStr,
        operation_date: dateStr,
        hour: numericHour,
        mode: 'Rule Engine V2 outcome (future window)',
        classification_authority: 'streetlight_rule_engine_v2',
        count_semantics: 'hourly_discrete_confirmed_outcomes',
        window: {
          from: startIso,
          to: endIso,
        },
        snapshot_at: null,
        available_hours: HISTORICAL_V2_HOURS,
        total_features: 0,
        total_aggregates: 0,
        summary: {
          critical: 0,
          blackout: 0,
          supply_fault: 0,
          lantern_fault: 0,
          day_burner: 0,
          sensor_fault: 0,
          node_fault: 0,
          asset_fault: 0,
          all_faults: 0,
        },
        data: {
          type: 'FeatureCollection',
          features: [],
        },
      });
    }

    const currentMalaysiaDate = formatMalaysiaDate(now);
    const currentMalaysiaHour = Number(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kuala_Lumpur',
      hour: '2-digit',
      hour12: false,
    }).format(now));

    if (dateStr === currentMalaysiaDate && numericHour === currentMalaysiaHour) {
      windowEnd = now;
      windowStart = new Date(now.getTime() - 60 * 60 * 1000);
    }
    // Classify the latest reading selected from this hour against the end of
    // the same hour. Using the midpoint made readings from :35 onward appear
    // to come from the future and incorrectly converted them to OFFLINE.
    const referenceDate = new Date(windowEnd);

    if (!Number.isFinite(windowStart.getTime()) || !Number.isFinite(windowEnd.getTime())) {
      return res.status(400).json({ error: 'Invalid date/hour combination' });
    }

    // Optional viewport bounds
    const north = Number(query.north);
    const south = Number(query.south);
    const east = Number(query.east);
    const west = Number(query.west);
    const hasViewport = [north, south, east, west].every(Number.isFinite);

    const viewportFilter = hasViewport
      ? `AND coalesce(d.lat, od.lat)::numeric BETWEEN :south AND :north
         AND coalesce(d.lon, od.lon)::numeric BETWEEN :west AND :east`
      : '';

    const parlimen = normalizeParlimenFilter(query.parlimen);
    const parlimenFilter = parlimen
      ? `AND ${normalizedParlimenSql('coalesce(o.parlimen, od.parlimen)')} = :parlimen`
      : '';

    const issuesOnly = String(query.issues_only || '') === 'true';
    const shouldAggregate = String(query.aggregate || '') === 'true';
    const zoom = Number(query.zoom) || 14;

    const isNightHour = (hour >= 19 || hour < 7);
    const isDayBurnerHour = (hour >= 9 && hour < 18);

    // Query heartbeats within the hour window, de-duplicated per lantern
    const nativeRowsPromise = sequelize.query(
      `
        WITH ranked AS (
          SELECT
            coalesce(
              nullif(btrim(coalesce(d.lantern_id, od.lantern_id)), ''),
              nullif(btrim(coalesce(d.eui64, od.eui64)), ''),
              nullif(btrim(coalesce(d.node_id, od.eui64, h.node_id)), ''),
              nullif(btrim(coalesce(h.otbr_id, d.otbr_id, od.otbr_id)), '')
            ) AS identity_key,
            coalesce(d.lantern_id, od.lantern_id, h.node_id) AS lantern_id,
            coalesce(d.eui64, od.eui64, h.node_id) AS eui64,
            coalesce(d.node_id, od.eui64, h.node_id) AS node_id,
            coalesce(h.otbr_id, d.otbr_id, od.otbr_id) AS otbr_id,
            coalesce(d.group_id, od.group_id, '') AS group_id,
            coalesce(d.lat, od.lat) AS lat,
            coalesce(d.lon, od.lon) AS lon,
            coalesce(o.parlimen, od.parlimen, '') AS parlimen,
            coalesce(h.ack_code, '') AS ack_code,
            lower(coalesce(h.ack_code, '')) AS heartbeat_status,
            h.pwr,
            h.irms,
            h.vrms,
            h.pf,
            h.dim_ctrl AS brightness,
            h.created_at AS reported_time,
            (extract(epoch from h.created_at) * 1000)::bigint AS ts_ms,
            (
              upper(coalesce(h.ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
              OR (h.vrms IS NOT NULL AND h.vrms < ${POWER_LOSS_VOLTAGE_THRESHOLD})
            ) AS is_powercut,
            (
              NOT (
                upper(coalesce(h.ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
                OR (h.vrms IS NOT NULL AND h.vrms < ${POWER_LOSS_VOLTAGE_THRESHOLD})
              )
              AND h.vrms IS NOT NULL
              AND h.vrms > 0
              AND (h.vrms < ${LOW_VOLTAGE_THRESHOLD} OR h.vrms > ${HIGH_VOLTAGE_THRESHOLD})
            ) AS is_supply_fault,
            (
              ${isNightHour ? `
                NOT (
                  upper(coalesce(h.ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
                  OR (h.vrms IS NOT NULL AND h.vrms < ${POWER_LOSS_VOLTAGE_THRESHOLD})
                  OR (h.vrms IS NOT NULL AND (h.vrms < ${LOW_VOLTAGE_THRESHOLD} OR h.vrms > ${HIGH_VOLTAGE_THRESHOLD}))
                )
                AND h.pwr IS NOT NULL
                AND h.pwr < ${LANTERN_POWER_ON_WATTS}
              ` : 'false'}
            ) AS is_faulty,
            (
              ${isDayBurnerHour ? `
                (h.created_at AT TIME ZONE 'Asia/Kuala_Lumpur')::time > TIME '09:00:00'
                AND (h.created_at AT TIME ZONE 'Asia/Kuala_Lumpur')::time < TIME '18:00:00'
                AND h.vrms IS NOT NULL
                AND h.vrms BETWEEN 206 AND 260
                AND h.pwr IS NOT NULL
                AND h.pwr > 10
                AND h.irms IS NOT NULL
                AND h.irms > 0.100
                AND h.zcd = 1
                AND h.off_ctrl = 0
              ` : 'false'}
            ) AS is_day_burning,
            true AS has_lantern_data,
            CASE WHEN od.eui64 IS NOT NULL THEN 'node-otbr' ELSE 'node-ftd' END AS node_class,
            row_number() OVER (
              PARTITION BY coalesce(
                nullif(btrim(coalesce(d.lantern_id, od.lantern_id)), ''),
                nullif(btrim(coalesce(d.eui64, od.eui64)), ''),
                nullif(btrim(coalesce(d.node_id, od.eui64, h.node_id)), ''),
                nullif(btrim(coalesce(h.otbr_id, d.otbr_id, od.otbr_id)), '')
              )
              ORDER BY h.created_at DESC
            ) AS rn
          FROM heartbeats h
          LEFT JOIN devices d
            ON upper(d.node_id) = upper(h.node_id)
            OR upper(d.eui64) = upper(h.node_id)
          LEFT JOIN otbrs od
            ON upper(od.eui64) = upper(h.node_id)
            OR upper(od.otbr_id) = upper(h.node_id)
          LEFT JOIN otbrs o
            ON o.otbr_id = coalesce(h.otbr_id, d.otbr_id, od.otbr_id)
          WHERE h.created_at >= :windowStart
            AND h.created_at <= :windowEnd
            ${viewportFilter}
            ${parlimenFilter}
        )
        SELECT * FROM ranked WHERE rn = 1
      `,
      {
        type: QueryTypes.SELECT,
        replacements: {
          windowStart,
          windowEnd,
          ...(hasViewport ? { north, south, east, west } : {}),
          ...(parlimen ? { parlimen } : {}),
        },
      }
    );

    // SELMOS has its own high-volume heartbeat archive. The live map merges
    // it with native heartbeats, so Historical must do the same or most of the
    // network (and its issues) disappears from replay.
    const selmosViewportFilter = hasViewport
      ? `AND h.lat BETWEEN :south AND :north
         AND h.lon BETWEEN :west AND :east`
      : '';
    const selmosParlimenFilter = parlimen
      ? `AND ${normalizedParlimenSql('h.parliament')} = :parlimen`
      : '';
    const [rows, selmosRows] = await Promise.all([nativeRowsPromise, sequelize.query(
      `
        WITH ranked AS (
          SELECT
            coalesce(nullif(btrim(h.lantern_id), ''), nullif(btrim(h.node_id), '')) AS identity_key,
            coalesce(nullif(btrim(h.lantern_id), ''), h.node_id) AS lantern_id,
            h.node_id AS eui64,
            h.node_id,
            ''::text AS otbr_id,
            coalesce(h.street_code, '') AS group_id,
            h.lat,
            h.lon,
            coalesce(h.parliament, '') AS parlimen,
            coalesce(h.final_status, '') AS ack_code,
            lower(coalesce(h.final_status, '')) AS heartbeat_status,
            h.active_power AS pwr,
            h.current AS irms,
            h.voltage AS vrms,
            null::double precision AS pf,
            h.dim AS brightness,
            coalesce(h.refresh_time, h.generate_time) AS reported_time,
            (extract(epoch from coalesce(h.refresh_time, h.generate_time)) * 1000)::bigint AS ts_ms,
            (
              lower(coalesce(h.secondary_status, '')) IN ('cut', 'power_loss', 'power cut', 'ac_loss')
              OR (
                h.voltage IS NOT NULL
                AND h.voltage < ${POWER_LOSS_VOLTAGE_THRESHOLD}
                AND lower(coalesce(h.final_status, '')) NOT IN ('off', '0')
              )
            ) AS is_powercut,
            (
              h.voltage IS NOT NULL
              AND h.voltage >= ${POWER_LOSS_VOLTAGE_THRESHOLD}
              AND (h.voltage < ${LOW_VOLTAGE_THRESHOLD} OR h.voltage > ${HIGH_VOLTAGE_THRESHOLD})
            ) AS is_supply_fault,
            (
              ${isNightHour ? `
                h.active_power IS NOT NULL
                AND h.active_power < ${SELMOS_LANTERN_FAULT_MAX_POWER_WATTS}
                AND h.voltage IS NOT NULL
                AND h.voltage BETWEEN ${LOW_VOLTAGE_THRESHOLD} AND ${HIGH_VOLTAGE_THRESHOLD}
              ` : 'false'}
            ) AS is_faulty,
            (
              ${isDayBurnerHour ? `
                (coalesce(h.refresh_time, h.generate_time) AT TIME ZONE 'Asia/Kuala_Lumpur')::time > TIME '09:00:00'
                AND (coalesce(h.refresh_time, h.generate_time) AT TIME ZONE 'Asia/Kuala_Lumpur')::time < TIME '18:00:00'
                AND h.active_power IS NOT NULL
                AND h.active_power > 10
                AND h.voltage IS NOT NULL
                AND h.voltage BETWEEN 206 AND 260
                AND coalesce(h.irms, h.current) > 0.100
                AND h.zcd = 1
                AND h.off_ctrl = 0
              ` : 'false'}
            ) AS is_day_burning,
            null::boolean AS expected_lantern_on,
            true AS has_lantern_data,
            'selmos'::text AS node_class,
            row_number() OVER (
              PARTITION BY coalesce(nullif(btrim(h.lantern_id), ''), nullif(btrim(h.node_id), ''))
              ORDER BY h.refresh_time DESC NULLS LAST, h.generate_time DESC
            ) AS rn
          FROM selmos_heartbeats h
          WHERE (
              (h.refresh_time >= :windowStart AND h.refresh_time <= :windowEnd)
              OR (
                h.refresh_time IS NULL
                AND h.generate_time >= :windowStart
                AND h.generate_time <= :windowEnd
              )
            )
            ${selmosViewportFilter}
            ${selmosParlimenFilter}
        )
        SELECT * FROM ranked WHERE rn = 1
      `,
      {
        type: QueryTypes.SELECT,
        replacements: {
          windowStart,
          windowEnd,
          ...(hasViewport ? { north, south, east, west } : {}),
          ...(parlimen ? { parlimen } : {}),
        },
      }
    )]);

    const rowIndexByIdentity = new Map();
    rows.forEach((row, index) => {
      const identity = String(row.identity_key || row.lantern_id || row.node_id || '').trim().toUpperCase();
      if (identity) rowIndexByIdentity.set(identity, index);
    });
    selmosRows.forEach((row) => {
      const identity = String(row.identity_key || row.lantern_id || row.node_id || '').trim().toUpperCase();
      if (identity && rowIndexByIdentity.has(identity)) {
        rows[rowIndexByIdentity.get(identity)] = row;
      } else {
        if (identity) rowIndexByIdentity.set(identity, rows.length);
        rows.push(row);
      }
    });

    // Reconstruct the confirmed lifecycle state at the end of this hour, then
    // apply it only to lanterns that actually reported inside the hour. This
    // preserves ongoing confirmed faults without carrying stale devices into
    // every later snapshot.
    const hourlyLifecycleRows = await sequelize.query(`
      SELECT DISTINCT ON (e.identity_key)
        e.identity_key,
        e.rule_id,
        e.transition
      FROM streetlight_rule_events e
      WHERE coalesce(e.source_timestamp, e.occurred_at) <= :snapshotAt
      ORDER BY
        e.identity_key,
        coalesce(e.source_timestamp, e.occurred_at) DESC,
        e.id DESC
    `, {
      type: QueryTypes.SELECT,
      replacements: { snapshotAt: windowEnd },
    });
    // An ACTIVATED event latches until a matching RESOLVED event arrives, but
    // the engine emits no transition when it stops being able to classify a
    // lantern at all (stale source timestamp, unparseable heartbeat). Those
    // lanterns keep a latched ACTIVATED forever while the live overview counts
    // them as OFF, because the overview additionally requires the engine's
    // newest decision to be classifiable and VALID before treating a rule as a
    // live fault. Apply that same gate here so a historical hour that ends at
    // or after the engine's last evaluation agrees with the live map.
    //
    // Windows that end BEFORE the persisted evaluation instant are left alone:
    // the current decision says nothing about what the engine could confirm
    // back then, so past reporting keeps the unmodified latch.
    const ruleStateRows = await sequelize.query(`
      SELECT
        identity_key,
        last_evaluated_at,
        latest_decision #>> '{quality,status}' AS quality_status,
        latest_decision #>> '{quality,classifiable}' AS quality_classifiable
      FROM streetlight_rule_states
      WHERE last_evaluated_at IS NOT NULL
        AND last_evaluated_at <= :snapshotAt
    `, {
      type: QueryTypes.SELECT,
      replacements: { snapshotAt: windowEnd },
    });
    const unclassifiableIdentities = new Set(
      ruleStateRows
        .filter((row) => !(
          String(row.quality_classifiable) === 'true'
          && String(row.quality_status || '').toUpperCase() === 'VALID'
        ))
        .map((row) => String(row.identity_key || '').trim().toUpperCase())
    );

    const activeRuleByIdentity = new Map();
    hourlyLifecycleRows.forEach((event) => {
      if (String(event.transition || '').toUpperCase() !== 'ACTIVATED') return;
      const identity = String(event.identity_key || '').trim().toUpperCase();
      if (unclassifiableIdentities.has(identity)) return;
      activeRuleByIdentity.set(identity, event.rule_id);
    });

    // Classify each row and build GeoJSON features
    const features = [];
    const historicalIssueStatuses = new Set([
      'CRITICAL',
      'LANTERN_FAULT',
      'SUPPLY_FAULT',
      'DAY_BURNER',
      'SENSOR_FAULT',
      'NODE_FAULT',
      'ASSET_FAULT',
    ]);
    // Grid for aggregate clustering
    const gridDeg = zoom >= 16 ? 0.0004 : zoom >= 14 ? 0.001 : zoom >= 12 ? 0.004 : 0.01;
    const aggregateMap = new Map();

    for (const row of rows) {
      const lat = Number(row.lat);
      const lon = Number(row.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat === 0 || lon === 0) continue;

      const state = classifyLanternVisualizationRow(row, referenceDate);
      const identity = String(row.identity_key || row.lantern_id || row.node_id || '').trim().toUpperCase();
      const confirmedStatus = historicalV2StatusForRule(activeRuleByIdentity.get(identity));
      // Rule Engine V2 is the fault authority. When it holds an explicit
      // decision it could not classify, the raw voltage/power heuristic below
      // must not invent a fault in its place: a 0.8 V reading from a lantern
      // with an unparseable source timestamp is evidence of bad telemetry, not
      // of a power cut. Reporting it as CRITICAL is exactly what made this view
      // disagree with the live map for the same instant.
      const status = unclassifiableIdentities.has(identity)
        ? 'INCOMPLETE_TELEMETRY'
        : confirmedStatus === 'INCOMPLETE_TELEMETRY'
          ? historicalStatusForState(state)
          : (confirmedStatus || historicalStatusForState(state));

      // The historical map visualizes confirmed electrical/lamp issues. Do
      // not send normal OFF/ON, inferred late-on, or missing-data records as
      // issue bars; those can overwhelm the actual faults in this view.
      if (issuesOnly && !historicalIssueStatuses.has(status)) continue;

      const feature = {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [lon, lat] },
        properties: {
          id: row.lantern_id || row.eui64 || row.node_id || row.identity_key,
          lantern_id: row.lantern_id || row.node_id || row.eui64 || '-',
          eui64: row.eui64 || '',
          node_id: row.node_id || '',
          node_class: row.node_class || '',
          parlimen: row.parlimen || 'Unknown',
          group_id: row.group_id || '',
          otbr_id: row.otbr_id || '',
          status,
          color: HISTORICAL_STATUS_COLORS[status] || '#64748b',
          lamp_state: state.lampState,
          is_online: state.online,
          is_faulty: state.faulty,
          is_supply_fault: state.supplyFault,
          is_blackout: state.blackout,
          is_late_on: state.lateOn,
          is_day_burning: state.dayBurning,
          is_sensor_fault: state.sensorFault,
          is_node_fault: state.nodeFault,
          issue_status: state.issueStatus,
          expected_lantern_on: state.expectedOn,
          actual_lantern_on: state.actualOn,
          power: toNumber(row.pwr),
          voltage: toNumber(row.vrms),
          sampled_at: row.reported_time || null,
          source: row.node_class === 'selmos' ? 'selmos_historical' : 'historical',
        },
      };
      features.push(feature);

      // Accumulate into grid cells for aggregate bars
      if (shouldAggregate) {
        const gridKey = `${Math.floor(lat / gridDeg) * gridDeg}_${Math.floor(lon / gridDeg) * gridDeg}`;
        if (!aggregateMap.has(gridKey)) {
          aggregateMap.set(gridKey, {
            lat: Math.floor(lat / gridDeg) * gridDeg + gridDeg / 2,
            lon: Math.floor(lon / gridDeg) * gridDeg + gridDeg / 2,
            count: 0,
            statusCounts: {},
          });
        }
        const cell = aggregateMap.get(gridKey);
        cell.count += 1;
        cell.statusCounts[status] = (cell.statusCounts[status] || 0) + 1;
      }
    }

    const aggregateFeatures = [];
    if (shouldAggregate) {
      for (const [, cell] of aggregateMap) {
        let dominantStatus = 'CRITICAL';
        let maxCount = 0;
        for (const [s, c] of Object.entries(cell.statusCounts)) {
          if (c > maxCount) {
            maxCount = c;
            dominantStatus = s;
          }
        }
        aggregateFeatures.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [cell.lon, cell.lat] },
          properties: {
            kind: 'aggregate',
            count: cell.count,
            dominant_status: dominantStatus,
            color: HISTORICAL_STATUS_COLORS[dominantStatus] || '#64748b',
            status_counts: cell.statusCounts,
          },
        });
      }
    }

    return res.json({
      date: dateStr,
      hour,
      mode: 'Hourly telemetry state snapshot',
      classification_authority: 'streetlight_rule_engine_v2',
      count_semantics: 'hourly_latest_telemetry_state',
      window: {
        from: windowStart.toISOString(),
        to: windowEnd.toISOString(),
      },
      snapshot_at: windowEnd.toISOString(),
      summary: features.reduce((counts, feature) => {
        const key = historicalV2CountKey(feature.properties?.status);
        if (key) {
          counts[key] += 1;
          counts.all_faults += 1;
        }
        return counts;
      }, emptyHistoricalV2Counts()),
      total_features: features.length,
      total_aggregates: aggregateFeatures.length,
      data: {
        type: 'FeatureCollection',
        features: [...features, ...aggregateFeatures],
      },
    });
  } catch (e) {
    next(e);
  }
}

export async function historicalIssueTrend(req, res, next) {
  try {
    const query = req.query || {};
    const dateStr = String(query.date || '').trim();

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return res.status(400).json({ error: 'date (YYYY-MM-DD) is required' });
    }

    // The trend uses the same V2 heartbeat-window authority as the map. Never
    // fall through to the retired raw telemetry classifier, even when an old
    // client sends snapshot=telemetry.
    const v2Response = await sendHistoricalV2IssueTrend(res, dateStr, query);
    if (v2Response) return v2Response;

    const dayStart = new Date(`${dateStr}T07:00:00.000+08:00`);
    const nextDate = addDaysToMalaysiaDate(dateStr, 1);
    const dayEnd = new Date(`${nextDate}T06:59:59.999+08:00`);
    const now = new Date();
    const effectiveEnd = now < dayEnd ? now : dayEnd;

    if (!Number.isFinite(dayStart.getTime()) || !Number.isFinite(dayEnd.getTime())) {
      return res.status(400).json({ error: 'Invalid date format' });
    }

    const parlimen = normalizeParlimenFilter(query.parlimen);
    const parlimenFilter = parlimen
      ? `AND ${normalizedParlimenSql('coalesce(o.parlimen, od.parlimen)')} = :parlimen`
      : '';
    const selmosParlimenFilter = parlimen
      ? `AND ${normalizedParlimenSql('h.parliament')} = :parlimen`
      : '';

    const emptyHourlyCounts = () => ({
      critical: 0,
      supply_fault: 0,
      lantern_fault: 0,
      day_burner: 0,
      sensor_fault: 0,
      node_fault: 0,
      all_faults: 0,
    });

    const hourlyMap = {};
    HISTORICAL_V2_HOURS.forEach((h) => {
      hourlyMap[h] = emptyHourlyCounts();
    });

    const rows = await sequelize.query(
      `
        WITH native_hb AS (
          SELECT
            coalesce(
              nullif(btrim(coalesce(d.lantern_id, od.lantern_id)), ''),
              nullif(btrim(coalesce(d.eui64, od.eui64)), ''),
              nullif(btrim(coalesce(d.node_id, od.eui64, h.node_id)), ''),
              nullif(btrim(coalesce(h.otbr_id, d.otbr_id, od.otbr_id)), '')
            ) AS identity_key,
            extract(hour from h.created_at at time zone 'Asia/Kuala_Lumpur')::int AS hour,
            (
              upper(coalesce(h.ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
              OR (h.vrms IS NOT NULL AND h.vrms < ${POWER_LOSS_VOLTAGE_THRESHOLD})
            ) AS is_critical,
            (
              h.vrms IS NOT NULL
              AND h.vrms >= ${POWER_LOSS_VOLTAGE_THRESHOLD}
              AND (h.vrms < ${LOW_VOLTAGE_THRESHOLD} OR h.vrms > ${HIGH_VOLTAGE_THRESHOLD})
            ) AS is_supply_fault,
            (
              (extract(hour from h.created_at at time zone 'Asia/Kuala_Lumpur')::int >= 19 OR extract(hour from h.created_at at time zone 'Asia/Kuala_Lumpur')::int < 7)
              AND NOT (
                upper(coalesce(h.ack_code, '')) IN ('E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING')
                OR (h.vrms IS NOT NULL AND h.vrms < ${POWER_LOSS_VOLTAGE_THRESHOLD})
                OR (h.vrms IS NOT NULL AND (h.vrms < ${LOW_VOLTAGE_THRESHOLD} OR h.vrms > ${HIGH_VOLTAGE_THRESHOLD}))
              )
              AND h.pwr IS NOT NULL
              AND h.pwr < ${LANTERN_POWER_ON_WATTS}
            ) AS is_lantern_fault,
            (
              ((h.created_at AT TIME ZONE 'Asia/Kuala_Lumpur')::time > TIME '09:00:00'
                AND (h.created_at AT TIME ZONE 'Asia/Kuala_Lumpur')::time < TIME '18:00:00')
              AND h.vrms IS NOT NULL
              AND h.vrms BETWEEN 206 AND 260
              AND h.pwr IS NOT NULL
              AND h.pwr > 10
              AND h.irms IS NOT NULL
              AND h.irms > 0.100
              AND h.zcd = 1
              AND h.off_ctrl = 0
            ) AS is_day_burner,
            (
              (h.vrms IS NOT NULL AND h.vrms < ${POWER_LOSS_VOLTAGE_THRESHOLD} AND coalesce(h.zcd, 0) = 1)
              OR (h.vrms IS NOT NULL AND h.vrms BETWEEN ${LOW_VOLTAGE_THRESHOLD} AND ${HIGH_VOLTAGE_THRESHOLD} AND coalesce(h.zcd, 0) = 0)
              OR (upper(coalesce(h.ack_code, '')) LIKE '%SENSOR%')
            ) AS is_sensor_fault,
            (
              coalesce(h.gps_timefix, 1) = 0
            ) AS is_node_fault,
            row_number() OVER (
              PARTITION BY
                coalesce(
                  nullif(btrim(coalesce(d.lantern_id, od.lantern_id)), ''),
                  nullif(btrim(coalesce(d.eui64, od.eui64)), ''),
                  nullif(btrim(coalesce(d.node_id, od.eui64, h.node_id)), ''),
                  nullif(btrim(coalesce(h.otbr_id, d.otbr_id, od.otbr_id)), '')
                ),
                extract(hour from h.created_at at time zone 'Asia/Kuala_Lumpur')::int
              ORDER BY h.created_at DESC
            ) AS rn
          FROM heartbeats h
          LEFT JOIN devices d
            ON upper(d.node_id) = upper(h.node_id)
            OR upper(d.eui64) = upper(h.node_id)
          LEFT JOIN otbrs od
            ON upper(od.eui64) = upper(h.node_id)
            OR upper(od.otbr_id) = upper(h.node_id)
          LEFT JOIN otbrs o
            ON o.otbr_id = coalesce(h.otbr_id, d.otbr_id, od.otbr_id)
          WHERE h.created_at >= :dayStart
            AND h.created_at <= :effectiveEnd
            ${parlimenFilter}
        ),
        selmos_hb AS (
          SELECT
            coalesce(nullif(btrim(h.lantern_id), ''), nullif(btrim(h.node_id), '')) AS identity_key,
            extract(hour from coalesce(h.refresh_time, h.generate_time) at time zone 'Asia/Kuala_Lumpur')::int AS hour,
            (
              lower(coalesce(h.secondary_status, '')) IN ('cut', 'power_loss', 'power cut', 'ac_loss')
              OR (
                h.voltage IS NOT NULL
                AND h.voltage < ${POWER_LOSS_VOLTAGE_THRESHOLD}
                AND lower(coalesce(h.final_status, '')) NOT IN ('off', '0')
              )
            ) AS is_critical,
            (
              h.voltage IS NOT NULL
              AND h.voltage >= ${POWER_LOSS_VOLTAGE_THRESHOLD}
              AND (h.voltage < ${LOW_VOLTAGE_THRESHOLD} OR h.voltage > ${HIGH_VOLTAGE_THRESHOLD})
            ) AS is_supply_fault,
            (
              (extract(hour from coalesce(h.refresh_time, h.generate_time) at time zone 'Asia/Kuala_Lumpur')::int >= 19 OR extract(hour from coalesce(h.refresh_time, h.generate_time) at time zone 'Asia/Kuala_Lumpur')::int < 7)
              AND h.active_power IS NOT NULL
              AND h.active_power < ${SELMOS_LANTERN_FAULT_MAX_POWER_WATTS}
              AND h.voltage IS NOT NULL
              AND h.voltage BETWEEN ${LOW_VOLTAGE_THRESHOLD} AND ${HIGH_VOLTAGE_THRESHOLD}
            ) AS is_lantern_fault,
            (
              ((coalesce(h.refresh_time, h.generate_time) AT TIME ZONE 'Asia/Kuala_Lumpur')::time > TIME '09:00:00'
                AND (coalesce(h.refresh_time, h.generate_time) AT TIME ZONE 'Asia/Kuala_Lumpur')::time < TIME '18:00:00')
              AND h.active_power IS NOT NULL
              AND h.active_power > 10
              AND h.voltage IS NOT NULL
              AND h.voltage BETWEEN 206 AND 260
              AND coalesce(h.irms, h.current) > 0.100
              AND h.zcd = 1
              AND h.off_ctrl = 0
            ) AS is_day_burner,
            (
              (h.voltage IS NOT NULL AND h.voltage < ${POWER_LOSS_VOLTAGE_THRESHOLD} AND coalesce(h.zcd, 0) = 1)
              OR (h.voltage IS NOT NULL AND h.voltage BETWEEN ${LOW_VOLTAGE_THRESHOLD} AND ${HIGH_VOLTAGE_THRESHOLD} AND coalesce(h.zcd, 0) = 0)
            ) AS is_sensor_fault,
            false AS is_node_fault,
            row_number() OVER (
              PARTITION BY
                coalesce(nullif(btrim(h.lantern_id), ''), nullif(btrim(h.node_id), '')),
                extract(hour from coalesce(h.refresh_time, h.generate_time) at time zone 'Asia/Kuala_Lumpur')::int
              ORDER BY h.refresh_time DESC NULLS LAST, h.generate_time DESC
            ) AS rn
          FROM selmos_heartbeats h
          WHERE (
              (h.refresh_time >= :dayStart AND h.refresh_time <= :effectiveEnd)
              OR (
                h.refresh_time IS NULL
                AND h.generate_time >= :dayStart
                AND h.generate_time <= :effectiveEnd
              )
            )
            ${selmosParlimenFilter}
        ),
        combined AS (
          SELECT identity_key, hour, is_critical, is_supply_fault, is_lantern_fault, is_day_burner, is_sensor_fault, is_node_fault FROM native_hb WHERE rn = 1
          UNION ALL
          SELECT identity_key, hour, is_critical, is_supply_fault, is_lantern_fault, is_day_burner, is_sensor_fault, is_node_fault FROM selmos_hb WHERE rn = 1
        ),
        hourly_states AS (
          SELECT
            c.*,
            CASE WHEN lifecycle.transition = 'ACTIVATED' THEN lifecycle.rule_id ELSE NULL END AS active_rule_id,
            -- Rule Engine V2 is the fault authority. An ACTIVATED event latches
            -- until a RESOLVED arrives, but the engine emits no transition when
            -- it can no longer classify a lantern at all (stale source
            -- timestamp, unparseable heartbeat). The live overview additionally
            -- requires the newest decision to be classifiable and VALID before
            -- counting a rule as a live fault; without the same gate here, both
            -- the latch and the raw voltage heuristic below kept reporting
            -- faults the live map had already cleared.
            -- Only applied where the persisted decision is at or before the end
            -- of the hour being reported, so older hours keep the plain latch.
            (
              rule_state.identity_key IS NOT NULL
              AND NOT (
                rule_state.quality_classifiable = 'true'
                AND upper(coalesce(rule_state.quality_status, '')) = 'VALID'
              )
            ) AS engine_cannot_classify
          FROM combined c
          LEFT JOIN LATERAL (
            SELECT e.rule_id, e.transition
            FROM streetlight_rule_events e
            WHERE e.identity_key = c.identity_key
              AND coalesce(e.source_timestamp, e.occurred_at) <= LEAST(:effectiveEnd, :dayStart::timestamptz + ((c.hour + 1) || ' hours')::interval)
            ORDER BY coalesce(e.source_timestamp, e.occurred_at) DESC, e.id DESC
            LIMIT 1
          ) lifecycle ON true
          LEFT JOIN LATERAL (
            SELECT
              s.identity_key,
              s.latest_decision #>> '{quality,status}' AS quality_status,
              s.latest_decision #>> '{quality,classifiable}' AS quality_classifiable
            FROM streetlight_rule_states s
            WHERE s.identity_key = c.identity_key
              AND s.last_evaluated_at IS NOT NULL
              AND s.last_evaluated_at <= LEAST(:effectiveEnd, :dayStart::timestamptz + ((c.hour + 1) || ' hours')::interval)
            LIMIT 1
          ) rule_state ON true
        )
        SELECT
          hour,
          count(DISTINCT identity_key) FILTER (WHERE NOT engine_cannot_classify AND (active_rule_id = 'R12' OR is_critical = true))::int AS critical,
          count(DISTINCT identity_key) FILTER (WHERE NOT engine_cannot_classify AND (active_rule_id IN ('R11', 'R15') OR is_supply_fault = true))::int AS supply_fault,
          count(DISTINCT identity_key) FILTER (WHERE NOT engine_cannot_classify AND active_rule_id IN ('R08', 'R09', 'R17'))::int AS lantern_fault,
          count(DISTINCT identity_key) FILTER (WHERE NOT engine_cannot_classify AND (active_rule_id = 'R04' OR is_day_burner = true))::int AS day_burner,
          count(DISTINCT identity_key) FILTER (WHERE NOT engine_cannot_classify AND active_rule_id IN ('R05', 'R07'))::int AS sensor_fault,
          count(DISTINCT identity_key) FILTER (WHERE NOT engine_cannot_classify AND active_rule_id IN ('R06', 'R18'))::int AS node_fault,
          count(DISTINCT identity_key) FILTER (
            WHERE NOT engine_cannot_classify
              AND (
                active_rule_id IN ('R04', 'R05', 'R06', 'R07', 'R08', 'R09', 'R11', 'R12', 'R13', 'R14', 'R15', 'R17', 'R18')
                OR is_critical = true
                OR is_supply_fault = true
                OR is_day_burner = true
              )
          )::int AS all_faults
        FROM hourly_states
        GROUP BY hour
        ORDER BY hour;
      `,
      {
        type: QueryTypes.SELECT,
        replacements: {
          dayStart,
          effectiveEnd,
          ...(parlimen ? { parlimen } : {}),
        },
      }
    );

    rows.forEach((row) => {
      const h = Number(row.hour);
      if (hourlyMap[h] !== undefined) {
        hourlyMap[h] = {
          critical: Number(row.critical || 0),
          supply_fault: Number(row.supply_fault || 0),
          lantern_fault: Number(row.lantern_fault || 0),
          day_burner: Number(row.day_burner || 0),
          sensor_fault: Number(row.sensor_fault || 0),
          node_fault: Number(row.node_fault || 0),
          all_faults: Number(row.all_faults || 0),
        };
      }
    });

    const trendData = HISTORICAL_V2_HOURS.map((hour) => {
      const hourDate = hour >= 7 ? dateStr : nextDate;
      const hourStart = new Date(`${hourDate}T${String(hour).padStart(2, '0')}:00:00.000+08:00`);
      const isFutureHour = hourStart.getTime() > now.getTime();
      if (isFutureHour) {
        return {
          hour,
          time: `${hour.toString().padStart(2, '0')}:00`,
          critical: null,
          supply_fault: null,
          lantern_fault: null,
          day_burner: null,
          sensor_fault: null,
          node_fault: null,
          all_faults: null,
          total: null,
        };
      }
      const counts = hourlyMap[hour] || emptyHourlyCounts();
      return {
        hour,
        time: `${hour.toString().padStart(2, '0')}:00`,
        critical: counts.critical,
        supply_fault: counts.supply_fault,
        lantern_fault: counts.lantern_fault,
        day_burner: counts.day_burner,
        sensor_fault: counts.sensor_fault,
        node_fault: counts.node_fault,
        all_faults: counts.all_faults,
        total: counts.all_faults,
      };
    });

    const maxCriticalHour = trendData.reduce((max, current) => {
      if (current.critical === null || current.critical === undefined) return max;
      if (!max || current.critical > max.critical) return current;
      return max;
    }, null);

    const latestNonFuturePoint = trendData.slice().reverse().find(p => p.all_faults !== null) || trendData[0];

    return res.json({
      date: dateStr,
      mode: 'Hourly telemetry state snapshot',
      classification_authority: 'streetlight_rule_engine_v2',
      count_semantics: 'hourly_latest_telemetry_state',
      window: {
        from: dayStart.toISOString(),
        to: dayEnd.toISOString(),
      },
      available_hours: HISTORICAL_V2_HOURS,
      summary: latestNonFuturePoint || emptyHourlyCounts(),
      trendData,
      maxCriticalHour,
    });
  } catch (e) {
    next(e);
  }
}


function makeKwhQueryParts(query = {}, { paged = false, from: fromOverride, to: toOverride } = {}) {
  const targetClass = normalizeTargetClass(query.node_class);
  const replacements = {
    from: fromOverride !== undefined ? fromOverride : parseDateStart(query.from),
    to: toOverride !== undefined ? toOverride : parseDateEnd(query.to),
  };
  const filters = ['k.ts IS NOT NULL'];

  if (paged) {
    const limit = clampInt(query.limit, 50, 1, 200);
    const page = clampInt(query.page, 1, 1, 100000);
    replacements.limit = limit;
    replacements.offset = (page - 1) * limit;
  }

  const validGroupSql = (expr) => `
    CASE
      WHEN ${expr} IS NOT NULL
       AND btrim(${expr}) <> ''
       AND upper(btrim(${expr})) NOT IN ('0', '-', 'N/A', 'NULL')
      THEN btrim(${expr})
    END
  `;

  const resolvedGroupSql = `coalesce(
    ${validGroupSql('d.group_id')},
    ${validGroupSql('k.group_id')},
    ${validGroupSql('o_self.group_id')},
    ${validGroupSql('o_parent.group_id')}
  )`;

  const resolvedParlimenSql = "coalesce(o_parent.parlimen, o_self.parlimen, '')";
  const resolvedNodeClassSql = `CASE
    WHEN lower(coalesce(k.node_class, '')) IN ('node-otbr', 'otbr') THEN 'node-otbr'
    WHEN lower(coalesce(k.node_class, '')) IN ('node-ftd', 'ftd') THEN 'node-ftd'
    WHEN o_self.otbr_type = 'NODE_OTBR' THEN 'node-otbr'
    ELSE 'node-ftd'
  END`;

  const parlimen = normalizeParlimenFilter(query.parlimen);
  if (parlimen) {
    filters.push(`${normalizedParlimenSql(resolvedParlimenSql)} = :parlimen`);
    replacements.parlimen = parlimen;
  }

  if (query.group_id) {
    filters.push(`coalesce(${resolvedGroupSql}, '') = :group_id`);
    replacements.group_id = String(query.group_id).trim();
  }

  if (query.otbr_id) {
    filters.push("coalesce(k.otbr_id, d.otbr_id, o_self.otbr_id, '') = :otbr_id");
    replacements.otbr_id = String(query.otbr_id).trim();
  }

  if (targetClass !== 'all') {
    filters.push(`${resolvedNodeClassSql} = :node_class`);
    replacements.node_class = targetClass;
  }

  if (query.q) {
    filters.push(`(
      upper(coalesce(k.lantern_id, d.lantern_id, o_self.lantern_id, '')) LIKE :q OR
      upper(coalesce(k.eui64, k.node_id, d.eui64, d.node_id, o_self.eui64, o_self.otbr_id, '')) LIKE :q OR
      upper(coalesce(k.otbr_id, d.otbr_id, o_self.otbr_id, '')) LIKE :q
    )`);
    replacements.q = `%${String(query.q).trim().toUpperCase()}%`;
  }

  const baseCte = `
    WITH all_readings AS (
      SELECT
        k.*,
        coalesce(
          nullif(btrim(coalesce(k.lantern_id, d.lantern_id, o_self.lantern_id)), ''),
          nullif(btrim(coalesce(k.eui64, d.eui64, o_self.eui64)), ''),
          nullif(btrim(coalesce(k.node_id, d.node_id, o_self.otbr_id)), ''),
          nullif(btrim(coalesce(k.otbr_id, d.otbr_id, o_self.otbr_id)), '')
        ) AS identity_key,
        coalesce(k.lantern_id, d.lantern_id, o_self.lantern_id) AS resolved_lantern_id,
        coalesce(k.eui64, d.eui64, o_self.eui64) AS resolved_eui64,
        coalesce(k.node_id, d.node_id, o_self.otbr_id) AS resolved_node_id,
        coalesce(k.otbr_id, d.otbr_id, o_self.otbr_id) AS resolved_otbr_id,
        ${resolvedGroupSql} AS resolved_group_id,
        ${resolvedParlimenSql} AS resolved_parlimen,
        ${resolvedNodeClassSql} AS resolved_node_class
      FROM kwh_reports k
      LEFT JOIN devices d
        ON (
          upper(d.eui64) = upper(coalesce(k.eui64, k.node_id, ''))
          OR upper(d.node_id) = upper(coalesce(k.node_id, k.eui64, ''))
        )
      LEFT JOIN otbrs o_parent
        ON o_parent.otbr_id = coalesce(k.otbr_id, d.otbr_id)
      LEFT JOIN otbrs o_self
        ON (
          upper(o_self.eui64) = upper(coalesce(k.eui64, k.node_id, ''))
          OR upper(o_self.otbr_id) = upper(coalesce(k.eui64, k.node_id, ''))
        )
      WHERE ${filters.join(' AND ')}
    ),
    readings_in_range AS (
      SELECT *
      FROM all_readings
      WHERE (:from IS NULL OR ts >= :from)
        AND (:to IS NULL OR ts <= :to)
    ),
    grouped_raw AS (
      SELECT
        r.identity_key,
        (array_agg(r.resolved_lantern_id ORDER BY r.ts DESC))[1] AS lantern_id,
        (array_agg(r.resolved_eui64 ORDER BY r.ts DESC))[1] AS eui64,
        (array_agg(r.resolved_node_id ORDER BY r.ts DESC))[1] AS node_id,
        (array_agg(r.resolved_otbr_id ORDER BY r.ts DESC))[1] AS otbr_id,
        (array_agg(r.resolved_parlimen ORDER BY r.ts DESC))[1] AS parlimen,
        (array_agg(r.resolved_group_id ORDER BY r.ts DESC))[1] AS group_id,
        (array_agg(r.resolved_node_class ORDER BY r.ts DESC))[1] AS node_class,
        (array_agg(r.kwh_total ORDER BY r.ts DESC))[1] AS total_kwh,
        (array_agg(r.kwh_total ORDER BY r.ts DESC))[1] AS latest_range_kwh,
        (array_agg(r.kwh_total ORDER BY r.ts ASC))[1] AS first_range_kwh,
        (
          SELECT ar.kwh_total
          FROM all_readings ar
          WHERE ar.identity_key = r.identity_key
            AND :from IS NOT NULL
            AND ar.ts < :from
          ORDER BY ar.ts DESC
          LIMIT 1
        ) AS baseline_kwh,
        max(r.ts) AS latest_update_at,
        max(r.ts) FILTER (WHERE lower(coalesce(r.snapshot_type, '')) = 'morning') AS morning_update_at,
        max(r.ts) FILTER (WHERE lower(coalesce(r.snapshot_type, '')) = 'evening') AS evening_update_at,
        max(r.ts) FILTER (WHERE lower(coalesce(r.snapshot_type, '')) = 'boot') AS boot_update_at,
        (array_agg(r.kwh_total ORDER BY r.ts DESC) FILTER (WHERE lower(coalesce(r.snapshot_type, '')) = 'morning'))[1] AS morning_kwh,
        (array_agg(r.kwh_total ORDER BY r.ts DESC) FILTER (WHERE lower(coalesce(r.snapshot_type, '')) = 'evening'))[1] AS evening_kwh,
        (array_agg(r.kwh_total ORDER BY r.ts DESC) FILTER (WHERE lower(coalesce(r.snapshot_type, '')) = 'boot'))[1] AS boot_kwh,
        bool_or(r.measurement_valid IS TRUE) AS measurement_valid,
        bool_or(r.measurement_fresh IS TRUE) AS measurement_fresh
      FROM readings_in_range r
      WHERE r.identity_key IS NOT NULL
      GROUP BY r.identity_key
    ),
    grouped AS (
      SELECT
        g.*,
        greatest(
          coalesce(g.latest_range_kwh, 0) - coalesce(g.baseline_kwh, g.first_range_kwh, g.latest_range_kwh, 0),
          0
        )::float AS period_kwh,
        CASE
          WHEN g.morning_kwh IS NOT NULL AND night_evening.evening_kwh IS NOT NULL
          THEN greatest(coalesce(g.morning_kwh, 0) - coalesce(night_evening.evening_kwh, 0), 0)
          WHEN g.morning_kwh IS NOT NULL AND g.evening_kwh IS NOT NULL
          THEN greatest(coalesce(g.morning_kwh, 0) - coalesce(g.evening_kwh, 0), 0)
          ELSE 0
        END::float AS night_kwh,
        night_evening.evening_ts AS night_evening_update_at,
        (coalesce(g.latest_range_kwh, 0) <= coalesce(g.baseline_kwh, g.first_range_kwh, g.latest_range_kwh, 0)) AS zero_usage,
        (
          greatest(
            coalesce(g.latest_range_kwh, 0) - coalesce(g.baseline_kwh, g.first_range_kwh, g.latest_range_kwh, 0),
            0
          ) > ${HIGH_USAGE_KWH_THRESHOLD}
        ) AS abnormal_usage
      FROM grouped_raw g
      LEFT JOIN LATERAL (
        SELECT ar.kwh_total AS evening_kwh, ar.ts AS evening_ts
        FROM all_readings ar
        WHERE ar.identity_key = g.identity_key
          AND lower(coalesce(ar.snapshot_type, '')) = 'evening'
          AND g.morning_update_at IS NOT NULL
          AND ar.ts < g.morning_update_at
        ORDER BY ar.ts DESC
        LIMIT 1
      ) night_evening ON true
    )
  `;

  return { baseCte, replacements };
}


async function getKwhByParlimen(query = {}, from = null, to = null) {
  const { baseCte, replacements } = makeKwhQueryParts(query, { from, to });
  const rows = await sequelize.query(`${baseCte}
    SELECT
      coalesce(parlimen, '') AS parlimen,
      coalesce(sum(period_kwh), 0)::float AS kwh,
      coalesce(sum(period_kwh), 0)::float AS period_kwh,
      coalesce(sum(night_kwh), 0)::float AS night_kwh,
      count(*) FILTER (WHERE morning_update_at IS NULL)::int AS missing_morning,
      count(*) FILTER (WHERE evening_update_at IS NULL)::int AS missing_evening,
      count(*) FILTER (WHERE boot_update_at IS NULL)::int AS missing_boot,
      count(*) FILTER (WHERE zero_usage IS TRUE)::int AS zero_usage_count,
      count(*) FILTER (WHERE abnormal_usage IS TRUE)::int AS abnormal_usage_count,
      (
        count(*) FILTER (WHERE morning_update_at IS NULL) +
        count(*) FILTER (WHERE evening_update_at IS NULL) +
        count(*) FILTER (WHERE boot_update_at IS NULL)
      )::int AS missing_reports
    FROM grouped
    GROUP BY coalesce(parlimen, '')
  `, { replacements, type: QueryTypes.SELECT });

  return rows;
}

async function getKwhGlobalSummary(query = {}, from = null, to = null) {
  const { baseCte, replacements } = makeKwhQueryParts(query, { from, to });

  const summaryRows = await sequelize.query(`${baseCte}
    SELECT
      coalesce(sum(total_kwh), 0)::float AS total_energy,
      coalesce(sum(period_kwh), 0)::float AS period_energy,
      coalesce(sum(night_kwh), 0)::float AS night_energy,
      count(*)::int AS reporting_nodes,
      count(*) FILTER (WHERE morning_update_at IS NULL OR evening_update_at IS NULL OR boot_update_at IS NULL)::int AS incomplete_reports,
      count(*) FILTER (WHERE zero_usage IS TRUE)::int AS zero_usage_count,
      count(*) FILTER (WHERE abnormal_usage IS TRUE)::int AS abnormal_usage_count
    FROM grouped
  `, { replacements, type: QueryTypes.SELECT });

  const topRows = await sequelize.query(`${baseCte}
    SELECT
      lantern_id,
      eui64,
      node_id,
      otbr_id,
      parlimen,
      group_id,
      node_class,
      total_kwh,
      period_kwh,
      night_kwh,
      latest_update_at
    FROM grouped
    ORDER BY period_kwh DESC NULLS LAST, latest_update_at DESC NULLS LAST
    LIMIT 1
  `, { replacements, type: QueryTypes.SELECT });

  const summary = summaryRows[0] || {};
  return {
    total_energy: toNumber(summary.total_energy),
    period_energy: toNumber(summary.period_energy),
    night_energy: toNumber(summary.night_energy),
    reporting_nodes: toNumber(summary.reporting_nodes),
    incomplete_reports: toNumber(summary.incomplete_reports),
    zero_usage_count: toNumber(summary.zero_usage_count),
    abnormal_usage_count: toNumber(summary.abnormal_usage_count),
    highest_usage: topRows[0] || null,
  };
}

function identityKeysForRow(row = {}) {
  return [
    row.lantern_id,
    row.identity_key,
    row.eui64,
    row.node_id,
    row.otbr_id,
  ].map((value) => normalizeText(value)).filter(Boolean);
}

function mapKwhRowsByIdentity(rows = []) {
  const map = new Map();
  for (const row of rows) {
    identityKeysForRow(row).forEach((key) => map.set(key, row));
  }
  return map;
}

function hasRequiredNightKwhReports(row = {}) {
  if (!row || !Object.keys(row).length) return false;
  return !!row.morning_update_at && !!(row.night_evening_update_at || row.evening_update_at);
}

function isNightHeartbeatFault(row = {}) {
  const status = normalizeText(row.night_heartbeat_status || row.night_ack_code || row.heartbeat_status || row.ack_code);
  const lanternStatus = normalizeText(row.lantern_status);
  return (
    toNumber(row.lantern_fault) === 1 ||
    lanternStatus === 'FAULTY' ||
    ['E3', 'FAULT', 'FAULTED', 'SENSOR_FAULT', 'POWER_ANOMALY', 'ABNORMAL'].includes(status)
  );
}

function isNightPowerCut(row = {}) {
  const status = normalizeText(row.night_heartbeat_status || row.night_ack_code || row.heartbeat_status || row.ack_code);
  const voltage = toNumber(row.night_vrms ?? row.vrms);
  const acStatus = row.night_ac_status ?? row.ac_status;
  return (
    toBoolean(row.is_powercut) === true ||
    ['E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING'].includes(status) ||
    Number(acStatus) === 0 ||
    (voltage > 0 && voltage < POWER_LOSS_VOLTAGE_THRESHOLD)
  );
}

function isNightSupplyFault(row = {}) {
  if (isNightPowerCut(row)) return false;
  const voltage = toNumber(row.night_vrms ?? row.vrms);
  return (
    toBoolean(row.is_supply_fault) === true ||
    (voltage > 0 && (voltage < LOW_VOLTAGE_THRESHOLD || voltage > HIGH_VOLTAGE_THRESHOLD))
  );
}

function isNightSensorFault(row = {}) {
  const status = normalizeText(row.night_heartbeat_status || row.night_ack_code || row.heartbeat_status || row.ack_code);
  const hasVsensorReading = row.night_vsensor !== null && row.night_vsensor !== undefined;
  return status === 'SENSOR_FAULT' || (hasVsensorReading && toNumber(row.night_vsensor) <= 0);
}

function isNightNodeFault(row = {}) {
  const zcd = row.night_zcd ?? row.zcd;
  const voltage = toNumber(row.night_vrms ?? row.vrms);
  const isHealthyVoltage = voltage >= 206 && voltage <= 260;
  return isHealthyVoltage && zcd !== null && zcd !== undefined && toNumber(zcd) === 0;
}

function isNightLanternFault(row = {}) {
  const status = normalizeText(row.night_heartbeat_status || row.night_ack_code || row.heartbeat_status || row.ack_code);
  const lanternStatus = normalizeText(row.lantern_status);
  const power = toNumber(row.night_pwr ?? row.pwr);
  const brightness = toNumber(row.night_brightness ?? row.brightness);
  return (
    toBoolean(row.is_faulty) === true ||
    toNumber(row.lantern_fault) === 1 ||
    lanternStatus === 'FAULTY' ||
    ['E3', 'FAULT', 'FAULTED', 'POWER_ANOMALY', 'ABNORMAL'].includes(status) ||
    (brightness >= 100 && power < LANTERN_POWER_ON_WATTS)
  );
}

function nightSummaryStatusKey(status = '') {
  return status === 'lantern_fault' ? 'lantern_faults' : status;
}

function isNightFaultStatus(status = '') {
  return ['critical', 'lantern_fault', 'supply_fault', 'sensor_fault', 'node_fault', 'fault'].includes(status);
}

function classifyNightOperationRow(row = {}, kwh = {}) {
  const hasNightHeartbeat = row.has_night_heartbeat === true || row.has_night_heartbeat === 't';
  const kwhComplete = hasRequiredNightKwhReports(kwh);
  const expectedOn = true;

  if (!hasNightHeartbeat) {
    return {
      status: 'no_data',
      expectedOn,
      actualOn: null,
      missingHeartbeat: true,
      missingKwh: !kwhComplete,
    };
  }

  const actualPower = toNumber(row.night_pwr ?? row.pwr);
  const actualOn = actualPower > LANTERN_POWER_ON_WATTS;
  const actualDim = toNumber(row.night_brightness ?? row.brightness) > 0
    && toNumber(row.night_brightness ?? row.brightness) < 100;
  const powerCut = isNightPowerCut(row);
  const lanternFault = !powerCut && isNightLanternFault(row);
  const supplyFault = !powerCut && !lanternFault && isNightSupplyFault(row);
  const sensorFault = !powerCut && !lanternFault && !supplyFault && isNightSensorFault(row);
  const nodeFault = !powerCut && !lanternFault && !supplyFault && !sensorFault && isNightNodeFault(row);
  const failedToTurnOn = expectedOn && !actualOn && !powerCut && !lanternFault && !supplyFault && !sensorFault && !nodeFault;
  const warning = !kwhComplete || failedToTurnOn;

  if (powerCut) {
    return {
      status: 'critical',
      expectedOn,
      actualOn,
      missingHeartbeat: false,
      missingKwh: !kwhComplete,
    };
  }

  if (lanternFault) {
    return {
      status: 'lantern_fault',
      expectedOn,
      actualOn,
      missingHeartbeat: false,
      missingKwh: !kwhComplete,
    };
  }

  if (supplyFault) {
    return {
      status: 'supply_fault',
      expectedOn,
      actualOn,
      missingHeartbeat: false,
      missingKwh: !kwhComplete,
    };
  }

  if (sensorFault) {
    return {
      status: 'sensor_fault',
      expectedOn,
      actualOn,
      missingHeartbeat: false,
      missingKwh: !kwhComplete,
    };
  }

  if (nodeFault) {
    return {
      status: 'node_fault',
      expectedOn,
      actualOn,
      missingHeartbeat: false,
      missingKwh: !kwhComplete,
    };
  }

  if (warning) {
    return {
      status: 'warning',
      expectedOn,
      actualOn,
      missingHeartbeat: false,
      missingKwh: !kwhComplete,
    };
  }

  return {
    status: 'normal',
    expectedOn,
    actualOn,
    actualDim,
    missingHeartbeat: false,
    missingKwh: false,
  };
}

function normalizeAlertStatus(value) {
  const status = String(value || '').trim().toLowerCase();
  if (['active', 'resolved', 'acknowledged'].includes(status)) return status;
  return status || 'info';
}

function warningSeverity(type) {
  if (['FAILED_TO_TURN_ON', 'FAILED_TO_TURN_OFF', 'ZCD_FAULT', 'SENSOR_FAULT'].includes(type)) return 'high';
  if (['NO_HEARTBEAT_DURING_OPERATION', 'LOW_VOLTAGE', 'HIGH_VOLTAGE', 'HIGH_POWER_ANOMALY'].includes(type)) return 'medium';
  return 'low';
}

function warningActualReading(row = {}, patch = {}) {
  return {
    heartbeat_at: row.night_heartbeat_at || null,
    pwr: row.night_pwr ?? null,
    vrms: row.night_vrms ?? null,
    irms: row.night_irms ?? null,
    pf: row.night_pf ?? null,
    brightness: row.night_brightness ?? null,
    ack_code: row.night_ack_code || row.ack_code || null,
    gps_timefix: row.night_gps_timefix ?? null,
    zcd: row.night_zcd ?? null,
    vsensor: row.night_vsensor ?? null,
    ...patch,
  };
}

function makeWarningRow(type, row = {}, patch = {}) {
  const jalanId = row.jalan || row.group_id || null;
  const zone = row.parlimen || row.zone || null;

  return {
    time: patch.time || row.night_heartbeat_at || null,
    lantern_id: row.lantern_id || row.node_id || row.eui64 || null,
    eui64: row.eui64 || null,
    group_id: row.group_id || null,
    jalan_id: jalanId,
    zone,
    otbr_id: row.otbr_id || null,
    warning_type: type,
    severity: patch.severity || warningSeverity(type),
    expected_state: patch.expected_state || 'ON',
    actual_reading: warningActualReading(row, patch.actual_reading || {}),
    linked_event_id: row.linked_event_id ?? null,
    linked_alert_id: row.linked_alert_id ?? null,
    source: row.source || patch.source || 's5',
    status: normalizeAlertStatus(row.linked_alert_status || patch.status),
  };
}

function warningRowsForNightOperation(row = {}, kwh = {}, window = {}) {
  const warnings = [];
  const referenceDate = window.to instanceof Date ? window.to : new Date();
  const profileSource = profileArray(row.node_profiles).length ? 'lantern'
    : (profileArray(row.group_profiles).length ? 'group' : 'fallback');
  const activeProfile = row.node_active_profile ?? row.auto_profile ?? row.group_active_profile ?? 0;
  const profile = findProfile(
    profileSource === 'lantern' ? row.node_profiles : row.group_profiles,
    activeProfile,
  );
  const expected = profile ? profileExpectedForNow(profile, referenceDate) : {
    expectedOn: isExpectedLanternOn(row, referenceDate),
    dim: isExpectedLanternOn(row, referenceDate) ? 100 : 0,
  };
  const classification = classifyNightOperationRow(row, kwh);
  const hasNightHeartbeat = classification.missingHeartbeat === false;
  const kwhComplete = hasRequiredNightKwhReports(kwh);
  const actualPower = toNumber(row.night_pwr ?? row.pwr);
  const actualOn = hasNightHeartbeat ? actualPower > LANTERN_POWER_ON_WATTS : null;
  const expectedState = expected.expectedOn
    ? `ON${Number.isFinite(Number(expected.dim)) ? ` ${Number(expected.dim).toFixed(0)}%` : ''}`
    : 'OFF';

  if (classification.missingHeartbeat) {
    warnings.push(makeWarningRow('NO_HEARTBEAT_DURING_OPERATION', row, {
      time: window.to?.toISOString?.() || null,
      expected_state: 'Heartbeat report during operation window',
      actual_reading: { source: 'heartbeat', window_from: window.from?.toISOString?.() || null, window_to: window.to?.toISOString?.() || null },
      status: 'info',
    }));
  }

  if (!kwhComplete) {
    warnings.push(makeWarningRow('NO_KWH_REPORT', row, {
      time: kwh.latest_update_at || window.to?.toISOString?.() || null,
      expected_state: 'Evening and morning cumulative kWh reports',
      actual_reading: {
        source: 'kWh report',
        morning_update_at: kwh.morning_update_at || null,
        evening_update_at: kwh.night_evening_update_at || kwh.evening_update_at || null,
      },
      status: 'info',
    }));
  }

  if (hasNightHeartbeat && expected.expectedOn && !actualOn && !isNightHeartbeatFault(row) && !isNightPowerCut(row)) {
    warnings.push(makeWarningRow('FAILED_TO_TURN_ON', row, {
      expected_state: expectedState,
      actual_reading: {
        source: 'heartbeat',
        pwr: row.night_pwr ?? null,
        expected_profile_source: profileSource,
        expected_dim: expected.dim ?? null,
      },
    }));
  }

  if (hasNightHeartbeat && !expected.expectedOn && actualOn && !isNightHeartbeatFault(row) && !isNightPowerCut(row)) {
    warnings.push(makeWarningRow('FAILED_TO_TURN_OFF', row, {
      expected_state: expectedState,
      actual_reading: {
        source: 'heartbeat',
        pwr: row.night_pwr ?? null,
        expected_profile_source: profileSource,
        expected_dim: expected.dim ?? null,
      },
    }));
  }

  if (hasNightHeartbeat && expected.expectedOn && actualOn && actualPower < LANTERN_RATED_POWER_WATTS * LOW_POWER_RATIO) {
    warnings.push(makeWarningRow('LOW_POWER_WHILE_ON', row, {
      expected_state: expectedState,
      actual_reading: { source: 'heartbeat', pwr: row.night_pwr ?? null, threshold_w: Number((LANTERN_RATED_POWER_WATTS * LOW_POWER_RATIO).toFixed(2)) },
    }));
  }

  if (hasNightHeartbeat && expected.expectedOn && actualOn && actualPower > LANTERN_RATED_POWER_WATTS * HIGH_POWER_RATIO) {
    warnings.push(makeWarningRow('HIGH_POWER_ANOMALY', row, {
      expected_state: expectedState,
      actual_reading: { source: 'heartbeat', pwr: row.night_pwr ?? null, threshold_w: Number((LANTERN_RATED_POWER_WATTS * HIGH_POWER_RATIO).toFixed(2)) },
    }));
  }

  const voltage = toNumber(row.night_vrms);
  if (hasNightHeartbeat && voltage > 0 && voltage < LOW_VOLTAGE_THRESHOLD) {
    warnings.push(makeWarningRow('LOW_VOLTAGE', row, {
      actual_reading: { source: 'heartbeat', vrms: row.night_vrms, threshold_v: LOW_VOLTAGE_THRESHOLD },
    }));
  }

  if (hasNightHeartbeat && voltage > HIGH_VOLTAGE_THRESHOLD) {
    warnings.push(makeWarningRow('HIGH_VOLTAGE', row, {
      actual_reading: { source: 'heartbeat', vrms: row.night_vrms, threshold_v: HIGH_VOLTAGE_THRESHOLD },
    }));
  }

  const pf = toNumber(row.night_pf);
  if (hasNightHeartbeat && pf > 0 && pf < LOW_POWER_FACTOR_THRESHOLD) {
    warnings.push(makeWarningRow('ABNORMAL_POWER_FACTOR', row, {
      actual_reading: { source: 'heartbeat', pf: row.night_pf, threshold: LOW_POWER_FACTOR_THRESHOLD },
    }));
  }

  if (hasNightHeartbeat && toNumber(row.night_gps_timefix) === 0) {
    warnings.push(makeWarningRow('GPS_TIME_INVALID', row, {
      actual_reading: { source: 'heartbeat', gps_timefix: row.night_gps_timefix },
    }));
  }

  if (hasNightHeartbeat && toNumber(row.night_zcd) > 0) {
    warnings.push(makeWarningRow('ZCD_FAULT', row, {
      actual_reading: { source: 'heartbeat', zcd: row.night_zcd },
    }));
  }

  const hasVsensorReading = row.night_vsensor !== null && row.night_vsensor !== undefined;
  if (hasNightHeartbeat && ((hasVsensorReading && toNumber(row.night_vsensor) <= 0) || normalizeText(row.night_ack_code).includes('SENSOR'))) {
    warnings.push(makeWarningRow('SENSOR_FAULT', row, {
      actual_reading: { source: 'heartbeat', vsensor: row.night_vsensor ?? null, ack_code: row.night_ack_code || null },
    }));
  }

  return warnings;
}

function filterWarnings(items = [], query = {}) {
  const severity = String(query.severity || '').trim().toLowerCase();
  if (!severity || severity === 'all') return items;
  return items.filter((item) => item.severity === severity);
}

async function getNightOperationDataset(query = {}, window = nightOperationWindow(query)) {
  const { from, to } = window;
  const { whereSql, replacements: nodeReplacements } = makeNightOperationNodeFilter(query);

  const [nodeRows, kwhRows] = await Promise.all([
    sequelize.query(`${ANALYTICS_NODES_CTE}
      SELECT
        c.*,
        night_hb.ack_code AS night_ack_code,
        lower(coalesce(night_hb.ack_code, '')) AS night_heartbeat_status,
        night_hb.pwr AS night_pwr,
        night_hb.vrms AS night_vrms,
        night_hb.irms AS night_irms,
        night_hb.pf AS night_pf,
        night_hb.brightness AS night_brightness,
        night_hb.ac_status AS night_ac_status,
        night_hb.dc_status AS night_dc_status,
        night_hb.gps_timefix AS night_gps_timefix,
        night_hb.zcd AS night_zcd,
        night_hb.vsensor AS night_vsensor,
        night_hb.created_at AS night_heartbeat_at,
        (night_hb.created_at IS NOT NULL) AS has_night_heartbeat,
        lp_node.profiles AS node_profiles,
        lp_node.active_profile AS node_active_profile,
        lp_group.profiles AS group_profiles,
        lp_group.active_profile AS group_active_profile,
        linked_event.id AS linked_event_id,
        linked_alert.id AS linked_alert_id,
        linked_alert.status AS linked_alert_status
      FROM classified c
      LEFT JOIN lantern_profiles lp_node
        ON (
          upper(lp_node.lantern_id) = upper(coalesce(c.lantern_id, ''))
          OR upper(lp_node.eui64) = upper(coalesce(c.eui64, c.node_id, ''))
        )
      LEFT JOIN lantern_profiles lp_group
        ON upper(lp_group.lantern_id) = upper(concat('__GROUP__:', coalesce(c.group_id, '')))
      LEFT JOIN LATERAL (
        SELECT
          h.ack_code,
          h.pwr,
          h.vrms,
          h.irms,
          h.pf,
          h.dim_ctrl AS brightness,
          h.ac_status,
          h.dc_status,
          h.gps_timefix,
          h.zcd,
          h.vsensor,
          h.created_at
        FROM heartbeats h
        WHERE h.created_at >= :from
          AND h.created_at <= :to
          AND nullif(btrim(coalesce(h.node_id, h.otbr_id, '')), '') IS NOT NULL
          AND (
            upper(coalesce(h.node_id, '')) = upper(coalesce(c.node_id, '')) OR
            upper(coalesce(h.node_id, '')) = upper(coalesce(c.eui64, '')) OR
            upper(coalesce(h.node_id, '')) = upper(coalesce(c.otbr_id, '')) OR
            upper(coalesce(h.otbr_id, '')) = upper(coalesce(c.otbr_id, ''))
          )
        ORDER BY h.created_at DESC
        LIMIT 1
      ) night_hb ON true
      LEFT JOIN LATERAL (
        SELECT de.id
        FROM device_events de
        WHERE de.created_at >= :from
          AND de.created_at <= :to
          AND (
            upper(coalesce(de.eui64, '')) = upper(coalesce(c.eui64, c.node_id, '')) OR
            upper(coalesce(de.ftd_eui64, '')) = upper(coalesce(c.eui64, c.node_id, '')) OR
            upper(coalesce(de.node_id, '')) = upper(coalesce(c.node_id, c.eui64, '')) OR
            upper(coalesce(de.otbr_id, '')) = upper(coalesce(c.otbr_id, ''))
          )
        ORDER BY de.created_at DESC
        LIMIT 1
      ) linked_event ON true
      LEFT JOIN LATERAL (
        SELECT da.id, da.status
        FROM device_alerts da
        WHERE (
            upper(coalesce(da.eui64, '')) = upper(coalesce(c.eui64, c.node_id, '')) OR
            upper(coalesce(da.ftd_eui64, '')) = upper(coalesce(c.eui64, c.node_id, '')) OR
            upper(coalesce(da.node_id, '')) = upper(coalesce(c.node_id, c.eui64, '')) OR
            upper(coalesce(da.otbr_id, '')) = upper(coalesce(c.otbr_id, ''))
          )
          AND (
            da.status IN ('active', 'acknowledged') OR
            da.last_seen_at BETWEEN :from AND :to OR
            da.resolved_at BETWEEN :from AND :to
          )
        ORDER BY
          CASE WHEN da.status = 'active' THEN 0 WHEN da.status = 'acknowledged' THEN 1 ELSE 2 END,
          da.last_seen_at DESC NULLS LAST,
          da.updated_at DESC NULLS LAST
        LIMIT 1
      ) linked_alert ON true
      ${whereSql}
    `, {
      replacements: { ...nodeReplacements, from, to },
      type: QueryTypes.SELECT,
    }),
    (async () => {
      const { baseCte, replacements } = makeKwhQueryParts(query, { from, to });
      return sequelize.query(`${baseCte}
        SELECT
          identity_key,
          lantern_id,
          eui64,
          node_id,
          otbr_id,
          parlimen,
          group_id,
          node_class,
          night_kwh,
          latest_update_at,
          morning_update_at,
          evening_update_at,
          night_evening_update_at
        FROM grouped
      `, { replacements, type: QueryTypes.SELECT });
    })(),
  ]);

  const kwhByKey = mapKwhRowsByIdentity(kwhRows);
  const rows = nodeRows.map((row) => ({
    row,
    kwh: identityKeysForRow(row).map((key) => kwhByKey.get(key)).find(Boolean) || {},
  }));
  const warnings = rows.flatMap(({ row, kwh }) => warningRowsForNightOperation(row, kwh, { from, to }));

  return { from, to, rows, warnings };
}

function summarizeNightOperationDataset(dataset = {}) {
  const summary = {
    total_lanterns: 0,
    normal: 0,
    warning: 0,
    critical: 0,
    supply_fault: 0,
    sensor_fault: 0,
    node_fault: 0,
    lantern_faults: 0,
    fault: 0,
    no_data: 0,
    operation_compliance_pct: 0,
    heartbeat_reporting_rate_pct: 0,
    uptime_pct: 0,
    sla_target_pct: SLA_TARGET_PCT,
    sla_performance_pct: 0,
    sla_status: 'no_data',
    total_night_kwh: 0,
    avg_night_kwh: 0,
    missing_heartbeat: 0,
    missing_kwh_report: 0,
  };

  for (const { row, kwh } of dataset.rows || []) {
    const classification = classifyNightOperationRow(row, kwh);
    const statusKey = nightSummaryStatusKey(classification.status);
    summary.total_lanterns += 1;
    if (summary[statusKey] !== undefined) summary[statusKey] += 1;
    summary.missing_heartbeat += classification.missingHeartbeat ? 1 : 0;
    summary.missing_kwh_report += classification.missingKwh ? 1 : 0;
    summary.total_night_kwh += toNumber(kwh.night_kwh);
  }

  summary.fault = summary.critical
    + summary.supply_fault
    + summary.sensor_fault
    + summary.node_fault
    + summary.lantern_faults;
  summary.active_warnings = summary.warning + summary.fault;
  summary.power_loss = 0;
  summary.blackout = 0;

  const complianceBase = summary.total_lanterns - summary.no_data;
  summary.operation_compliance_pct = complianceBase > 0
    ? Number(((summary.normal / complianceBase) * 100).toFixed(1))
    : 0;
  summary.heartbeat_reporting_rate_pct = summary.total_lanterns > 0
    ? Number((((summary.total_lanterns - summary.missing_heartbeat) / summary.total_lanterns) * 100).toFixed(1))
    : 0;
  summary.uptime_pct = summary.heartbeat_reporting_rate_pct;
  summary.sla_performance_pct = summary.operation_compliance_pct;
  summary.sla_status = summary.total_lanterns > 0
    ? (summary.sla_performance_pct >= SLA_TARGET_PCT ? 'met' : 'missed')
    : 'no_data';
  summary.total_night_kwh = Number(summary.total_night_kwh.toFixed(3));
  summary.avg_night_kwh = summary.total_lanterns > 0
    ? Number((summary.total_night_kwh / summary.total_lanterns).toFixed(3))
    : 0;

  return summary;
}

function makeZoneBucket(map, zone, patch = {}) {
  const key = String(zone || 'Unknown').trim() || 'Unknown';
  if (!map.has(key)) {
    map.set(key, {
      zone: key,
      parlimen: patch.parlimen || key,
      warning_count: 0,
      high: 0,
      medium: 0,
      low: 0,
      active_alerts: 0,
      affected_lanterns: 0,
      warning_types: {},
      last_seen_at: null,
    });
  }
  return map.get(key);
}

function topWarningType(warningTypes = {}) {
  return Object.entries(warningTypes)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || null;
}

function operationDateFromNightQuery(query = {}) {
  const explicit = String(query.operation_date || query.operationDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(explicit)) return explicit;
  const window = nightOperationWindow(query);
  return formatMalaysiaDate(window.to);
}

function hasExplicitOperationDate(query = {}) {
  const explicit = String(query.operation_date || query.operationDate || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(explicit);
}

function makeDailyNightScopeFilter(query = {}, alias = 'd') {
  const filters = [];
  const replacements = {};
  const parlimen = normalizeParlimenFilter(query.parlimen);

  if (parlimen) {
    filters.push(`${normalizedParlimenSql(`${alias}.parlimen`)} = :parlimen`);
    replacements.parlimen = parlimen;
  }
  for (const field of ['group_id', 'otbr_id', 'lantern_id', 'eui64']) {
    if (query[field] !== undefined && query[field] !== null && String(query[field]).trim() !== '') {
      filters.push(`upper(coalesce(${alias}.${field}, '')) = :${field}`);
      replacements[field] = String(query[field]).trim().toUpperCase();
    }
  }
  const targetClass = normalizeTargetClass(query.node_class);
  if (targetClass !== 'all') {
    filters.push(`${alias}.node_class = :node_class`);
    replacements.node_class = targetClass;
  }

  return {
    whereSql: filters.length ? `WHERE ${filters.join(' AND ')}` : '',
    filters,
    replacements,
  };
}

function makeDailyNightFilter(query = {}, alias = 'd') {
  const scope = makeDailyNightScopeFilter(query, alias);
  const filters = [`${alias}.operation_date = :operation_date`, ...scope.filters];

  return {
    whereSql: `WHERE ${filters.join(' AND ')}`,
    replacements: scope.replacements,
  };
}

async function latestStoredNightOperationDate(query = {}) {
  const { whereSql, replacements } = makeDailyNightScopeFilter(query);
  const rows = await sequelize.query(`
    SELECT d.operation_date::text AS operation_date
    FROM night_operation_lantern_daily d
    ${whereSql}
    GROUP BY d.operation_date
    ORDER BY d.operation_date DESC
    LIMIT 1
  `, {
    replacements,
    type: QueryTypes.SELECT,
  });
  return rows[0]?.operation_date || null;
}

function dailySummaryFromRow(row = {}) {
  const totalLanterns = toNumber(row.total_lanterns);
  const noData = toNumber(row.no_data);
  const normal = toNumber(row.normal);
  const warning = toNumber(row.warning);
  // `warning` is two unrelated populations: R10 under-voltage, a measured
  // electrical condition, and the replay's "reported but no rule matched"
  // fallback, which is a telemetry-quality signal. Both halves travel so no
  // consumer has to re-derive the split, and `warning` stays their total.
  const underVoltage = toNumber(row.under_voltage);
  const unclassified = toNumber(row.unclassified);
  const pendingConfirmation = toNumber(row.pending_confirmation);
  const incompleteTelemetry = toNumber(row.incomplete_telemetry);
  const critical = toNumber(row.critical);
  const blackout = toNumber(row.blackout);
  const supplyFault = toNumber(row.supply_fault ?? row.supply_faults);
  const sensorFault = toNumber(row.sensor_fault ?? row.sensor_faults);
  const nodeFault = toNumber(row.node_fault ?? row.node_faults);
  const dayBurner = toNumber(row.day_burner ?? row.day_burners);
  const assetFault = toNumber(row.asset_fault ?? row.asset_faults);
  const lanternFault = toNumber(row.lantern_faults ?? row.lantern_faulty ?? row.lantern_fault);
  const fault = critical + blackout + supplyFault + sensorFault + nodeFault + dayBurner + assetFault + lanternFault;
  const totalNightKwh = Number(toNumber(row.total_night_kwh).toFixed(3));
  const complianceBase = totalLanterns - noData - incompleteTelemetry;
  const operationCompliancePct = complianceBase > 0
    ? Number(((normal / complianceBase) * 100).toFixed(1))
    : 0;
  const heartbeatReportingRatePct = totalLanterns > 0
    ? Number((((totalLanterns - noData) / totalLanterns) * 100).toFixed(1))
    : 0;

  return {
    total_lanterns: totalLanterns,
    normal_on: toNumber(row.normal_on),
    normal_off: toNumber(row.normal_off),
    other: toNumber(row.other),
    normal,
    warning,
    under_voltage: underVoltage,
    unclassified,
    critical,
    supply_fault: supplyFault,
    sensor_fault: sensorFault,
    node_fault: nodeFault,
    day_burner: dayBurner,
    asset_fault: assetFault,
    pending_confirmation: pendingConfirmation,
    incomplete_telemetry: incompleteTelemetry,
    lantern_faults: lanternFault,
    fault,
    no_data: noData,
    operation_compliance_pct: operationCompliancePct,
    total_night_kwh: totalNightKwh,
    avg_night_kwh: totalLanterns > 0 ? Number((totalNightKwh / totalLanterns).toFixed(3)) : 0,
    consumption_accumulator_kwh: totalNightKwh,
    avg_consumption_accumulator_kwh: totalLanterns > 0 ? Number((totalNightKwh / totalLanterns).toFixed(3)) : 0,
    heartbeat_reporting_rate_pct: heartbeatReportingRatePct,
    uptime_pct: heartbeatReportingRatePct,
    sla_target_pct: SLA_TARGET_PCT,
    sla_performance_pct: operationCompliancePct,
    sla_status: totalLanterns > 0 ? (operationCompliancePct >= SLA_TARGET_PCT ? 'met' : 'missed') : 'no_data',
    active_warnings: warning + pendingConfirmation + incompleteTelemetry + fault,
    repeated_fault_locations: 0,
    failed_on_duration_minutes: Number(toNumber(row.off_minutes).toFixed(1)),
    missing_heartbeat: noData,
    missing_kwh_report: toNumber(row.missing_kwh_report),
    on_time: toNumber(row.on_time),
    late_on: toNumber(row.late_on),
    never_on: toNumber(row.never_on),
    turn_on_no_data: toNumber(row.turn_on_no_data),
    on_by_cutoff: toNumber(row.on_by_cutoff),
    early_off: toNumber(row.early_off),
    early_off_event_count: toNumber(row.early_off_event_count),
    power_loss: critical,
    blackout,
    classification_authority: row.classification_authority || null,
    rule_version: row.rule_version || null,
    config_version: row.config_version || null,
    normalizer_version: row.normalizer_version || null,
    classification_replayed_at: row.classification_replayed_at || null,
    rule_counts: row.rule_counts || {},
    candidate_rule_counts: row.candidate_rule_counts || {},
  };
}

async function getStoredNightSummary(operationDate, query = {}) {
  const { whereSql, replacements } = makeDailyNightFilter(query);
  const [summaryRows, detailRows, uptimeByParlimen, uptimeByJalan, turnOnRows, turnOnTimelineRows, ruleCountRows] = await Promise.all([
    sequelize.query(`
    SELECT
      count(*)::int AS total_lanterns,
      count(*) FILTER (WHERE d.night_outcome_rule_id = 'R02')::int AS normal_on,
      count(*) FILTER (WHERE d.night_outcome_rule_id = 'R01')::int AS normal_off,
      count(*) FILTER (WHERE d.night_outcome_rule_id IS NULL OR d.night_outcome_rule_id NOT IN ('R01', 'R02'))::int AS other,
      count(*) FILTER (WHERE d.worst_state = 'normal')::int AS normal,
      count(*) FILTER (WHERE d.worst_state = 'warning')::int AS warning,
      /*
       * worst_state = 'warning' covers two unrelated things, so the split is
       * reported alongside the total rather than left for each consumer to
       * rediscover: R10 is a measured electrical condition (Vrms in the
       * 120-206 V band), while everything else in this bucket is the replay's
       * "reported, but at least one reading matched no rule" fallback -- a
       * telemetry-quality signal, not a lantern condition.
       */
      count(*) FILTER (WHERE d.worst_state = 'warning' AND d.night_outcome_rule_id = 'R10')::int AS under_voltage,
      count(*) FILTER (WHERE d.worst_state = 'warning' AND (d.night_outcome_rule_id IS NULL OR d.night_outcome_rule_id <> 'R10'))::int AS unclassified,
      count(*) FILTER (WHERE d.worst_state IN ('critical', 'power_cut'))::int AS critical,
      count(*) FILTER (WHERE d.worst_state = 'fault')::int AS fault,
      count(*) FILTER (WHERE d.worst_state IN ('lantern_fault', 'lantern_faulty', 'faulty'))::int AS lantern_faults,
      count(*) FILTER (WHERE d.worst_state = 'supply_fault')::int AS supply_fault,
      count(*) FILTER (WHERE d.worst_state = 'sensor_fault')::int AS sensor_fault,
      count(*) FILTER (WHERE d.worst_state = 'node_fault')::int AS node_fault,
      count(*) FILTER (WHERE d.worst_state = 'day_burner')::int AS day_burner,
      count(*) FILTER (WHERE d.worst_state = 'asset_fault')::int AS asset_fault,
      count(*) FILTER (WHERE d.worst_state = 'pending_confirmation')::int AS pending_confirmation,
      count(*) FILTER (WHERE d.worst_state = 'incomplete_telemetry')::int AS incomplete_telemetry,
      count(*) FILTER (WHERE d.worst_state = 'power_loss')::int AS power_loss,
      count(*) FILTER (WHERE d.worst_state = 'blackout')::int AS blackout,
      count(*) FILTER (WHERE d.worst_state = 'no_data')::int AS no_data,
      count(*) FILTER (WHERE d.turn_on_status = 'on_time')::int AS on_time,
      count(*) FILTER (WHERE d.turn_on_status = 'late_on')::int AS late_on,
      count(*) FILTER (WHERE d.turn_on_status = 'never_on')::int AS never_on,
      count(*) FILTER (WHERE d.turn_on_status IS NULL OR d.turn_on_status = 'no_data')::int AS turn_on_no_data,
      count(*) FILTER (WHERE d.first_on_at IS NOT NULL)::int AS on_by_cutoff,
      count(*) FILTER (WHERE d.early_off_status = 'early_off')::int AS early_off,
      coalesce(sum(d.early_off_event_count), 0)::int AS early_off_event_count,
      coalesce(sum(d.energy_kwh), 0)::float AS total_night_kwh,
      count(*) FILTER (WHERE coalesce(d.energy_kwh, 0) = 0)::int AS missing_kwh_report,
      coalesce(sum(d.off_minutes), 0)::float AS off_minutes,
      min(d.window_from) AS window_from,
      max(d.window_to) AS window_to
      ,CASE
        WHEN count(*) FILTER (WHERE d.classification_authority = 'streetlight_rule_engine_v2') = count(*)
          THEN 'streetlight_rule_engine_v2'
        WHEN count(*) FILTER (WHERE d.classification_authority = 'streetlight_rule_engine_v2') > 0
          THEN 'mixed'
        ELSE 'legacy_nightly_classifier'
      END AS classification_authority
      ,max(d.rule_version) AS rule_version
      ,max(d.config_version) AS config_version
      ,max(d.normalizer_version) AS normalizer_version
      ,max(d.classification_replayed_at) AS classification_replayed_at
    FROM night_operation_lantern_daily d
    ${whereSql}
  `, {
      replacements: { ...replacements, operation_date: operationDate },
      type: QueryTypes.SELECT,
    }),
    query.summary_only === 'true'
      ? Promise.resolve([])
      : sequelize.query(`
        SELECT
          d.lantern_id,
          d.eui64,
          d.node_id,
          d.otbr_id,
          d.group_id,
          d.parlimen,
          d.worst_state,
          d.classification_authority,
          d.rule_version,
          d.config_version,
          d.normalizer_version,
          d.active_rule_id,
          d.candidate_rule_id,
          d.night_outcome_rule_id,
          d.night_outcome_rule_id AS rule_id,
          d.lifecycle_status,
          d.rule_category,
          d.health_status,
          d.fault_code,
          d.fault_domain,
          d.severity,
          d.priority,
          d.classification_replayed_at,
          coalesce((d.classification_evidence->>'observation_count')::int, 0) AS observation_count,
          coalesce((d.classification_evidence->>'classifiable_count')::int, 0) AS classifiable_count,
          -- Evidence for the Unclassified Telemetry outcome: readings that
          -- arrived complete but matched no rule in the engine. Distinct from
          -- classifiable_count, which counts readings with the fields present.
          coalesce((d.classification_evidence->>'unclassified_count')::int, 0) AS unclassified_count,
          coalesce((d.classification_evidence->>'held_count')::int, 0) AS held_count,
          coalesce((d.classification_evidence#>>'{final_lifecycle,candidate_count}')::int, 0) AS candidate_count,
          d.heartbeat_count,
          d.first_heartbeat_at,
          d.last_heartbeat_at,
          d.avg_vrms,
          d.avg_pwr,
          d.peak_pwr,
          d.expected_state_snapshot,
          d.expected_pwm_snapshot,
          CASE
            WHEN d.node_class = 'selmos'
              AND (upper(coalesce(d.expected_state_snapshot, '')) = 'ON' OR coalesce(d.expected_pwm_snapshot, 0) > 0)
            THEN d.window_from
            ELSE NULL
          END AS expected_on_at,
          d.first_on_at,
          d.turn_on_status,
          d.turn_on_delay_minutes,
          d.early_off_at,
          d.early_off_status,
          d.early_off_event_count
        FROM night_operation_lantern_daily d
        ${whereSql}
        ORDER BY
          CASE d.worst_state
            WHEN 'critical' THEN 0
            WHEN 'supply_fault' THEN 1
            WHEN 'sensor_fault' THEN 2
            WHEN 'node_fault' THEN 3
            WHEN 'lantern_fault' THEN 4
            WHEN 'warning' THEN 5
            WHEN 'pending_confirmation' THEN 6
            WHEN 'incomplete_telemetry' THEN 7
            WHEN 'no_data' THEN 8
            ELSE 7
          END,
          d.parlimen NULLS LAST,
          d.group_id NULLS LAST,
          d.lantern_id NULLS LAST,
          d.eui64 NULLS LAST
      `, {
        replacements: { ...replacements, operation_date: operationDate },
        type: QueryTypes.SELECT,
      }),
    sequelize.query(`
      SELECT
        coalesce(nullif(d.parlimen, ''), 'Unknown') AS name,
        count(*)::int AS total_lanterns,
        round((sum(least(coalesce(d.online_minutes, 0), 720)) / nullif(count(*) * 720, 0) * 100)::numeric, 1)::float AS operational_uptime_pct,
        round((sum(least(coalesce(d.reporting_minutes, 0), 720)) / nullif(count(*) * 720, 0) * 100)::numeric, 1)::float AS reporting_availability_pct,
        greatest(0, (count(*) * 720) - sum(least(coalesce(d.online_minutes, 0), 720)))::float AS issue_minutes,
        /*
         * Evidence-based uptime.
         *
         * operational_uptime_pct above divides lit time by the whole 720-minute
         * night, so a lantern nobody polled scores the same as one that was
         * dark -- it reports "we did not look" as "it did not work". With the
         * SELMOS REST sweep delivering ~6 heartbeats per lantern per night,
         * that put every parliament under 25% while the lanterns were in fact
         * lit for ~99.8% of every minute actually observed.
         *
         * So the single figure is split into three that cannot be confused:
         *   lit_uptime_pct           of the time we OBSERVED, how much was lit
         *   observation_coverage_pct how much of the night we have evidence for
         *   silent_lantern_pct       how much of the fleet never reported
         *
         * lit_uptime_pct is NULL, never 0, when there is no evidence: 0 renders
         * as "all dark", which is the exact error this replaces. DIM counts as
         * lit, consistently with the map (see lanternPaint.js).
         */
        count(*) FILTER (WHERE coalesce(d.reporting_minutes, 0) > 0)::int AS observed_lanterns,
        sum(coalesce(d.heartbeat_count, 0))::int AS heartbeat_count,
        round((sum(coalesce(d.on_minutes, 0) + coalesce(d.dim_minutes, 0))
               / nullif(sum(coalesce(d.reporting_minutes, 0)), 0) * 100)::numeric, 1)::float AS lit_uptime_pct,
        round((sum(least(coalesce(d.reporting_minutes, 0), 720))
               / nullif(count(*) * 720, 0) * 100)::numeric, 1)::float AS observation_coverage_pct,
        round((count(*) FILTER (WHERE coalesce(d.heartbeat_count, 0) = 0) * 100.0
               / nullif(count(*), 0))::numeric, 1)::float AS silent_lantern_pct
      FROM night_operation_lantern_daily d
      ${whereSql}
      GROUP BY coalesce(nullif(d.parlimen, ''), 'Unknown')
      ORDER BY operational_uptime_pct ASC NULLS LAST, total_lanterns DESC
    `, {
      replacements: { ...replacements, operation_date: operationDate },
      type: QueryTypes.SELECT,
    }),
    sequelize.query(`
      SELECT
        coalesce(nullif(d.group_id, ''), 'Unknown road') AS name,
        coalesce(nullif(d.parlimen, ''), 'Unknown') AS parlimen,
        count(*)::int AS total_lanterns,
        round((sum(least(coalesce(d.online_minutes, 0), 720)) / nullif(count(*) * 720, 0) * 100)::numeric, 1)::float AS operational_uptime_pct,
        round((sum(least(coalesce(d.reporting_minutes, 0), 720)) / nullif(count(*) * 720, 0) * 100)::numeric, 1)::float AS reporting_availability_pct,
        greatest(0, (count(*) * 720) - sum(least(coalesce(d.online_minutes, 0), 720)))::float AS issue_minutes,
        /*
         * Evidence-based uptime.
         *
         * operational_uptime_pct above divides lit time by the whole 720-minute
         * night, so a lantern nobody polled scores the same as one that was
         * dark -- it reports "we did not look" as "it did not work". With the
         * SELMOS REST sweep delivering ~6 heartbeats per lantern per night,
         * that put every parliament under 25% while the lanterns were in fact
         * lit for ~99.8% of every minute actually observed.
         *
         * So the single figure is split into three that cannot be confused:
         *   lit_uptime_pct           of the time we OBSERVED, how much was lit
         *   observation_coverage_pct how much of the night we have evidence for
         *   silent_lantern_pct       how much of the fleet never reported
         *
         * lit_uptime_pct is NULL, never 0, when there is no evidence: 0 renders
         * as "all dark", which is the exact error this replaces. DIM counts as
         * lit, consistently with the map (see lanternPaint.js).
         */
        count(*) FILTER (WHERE coalesce(d.reporting_minutes, 0) > 0)::int AS observed_lanterns,
        sum(coalesce(d.heartbeat_count, 0))::int AS heartbeat_count,
        round((sum(coalesce(d.on_minutes, 0) + coalesce(d.dim_minutes, 0))
               / nullif(sum(coalesce(d.reporting_minutes, 0)), 0) * 100)::numeric, 1)::float AS lit_uptime_pct,
        round((sum(least(coalesce(d.reporting_minutes, 0), 720))
               / nullif(count(*) * 720, 0) * 100)::numeric, 1)::float AS observation_coverage_pct,
        round((count(*) FILTER (WHERE coalesce(d.heartbeat_count, 0) = 0) * 100.0
               / nullif(count(*), 0))::numeric, 1)::float AS silent_lantern_pct
      FROM night_operation_lantern_daily d
      ${whereSql}
      GROUP BY coalesce(nullif(d.group_id, ''), 'Unknown road'), coalesce(nullif(d.parlimen, ''), 'Unknown')
      ORDER BY lit_uptime_pct ASC NULLS LAST, observation_coverage_pct ASC, total_lanterns DESC
      LIMIT 250
    `, {
      replacements: { ...replacements, operation_date: operationDate },
      type: QueryTypes.SELECT,
    }),
    sequelize.query(`
      SELECT
        count(*)::int AS total_lanterns,
        count(*) FILTER (WHERE d.turn_on_status = 'on_time')::int AS on_time,
        count(*) FILTER (WHERE d.turn_on_status = 'late_on')::int AS late_on,
        count(*) FILTER (WHERE d.turn_on_status = 'never_on')::int AS never_on,
        count(*) FILTER (WHERE d.turn_on_status IS NULL OR d.turn_on_status = 'no_data')::int AS no_data,
        count(*) FILTER (WHERE d.first_on_at IS NOT NULL)::int AS on_by_cutoff,
        count(*) FILTER (WHERE d.early_off_status = 'early_off')::int AS early_off,
        coalesce(sum(d.early_off_event_count), 0)::int AS early_off_event_count
      FROM night_operation_lantern_daily d
      ${whereSql}
    `, {
      replacements: { ...replacements, operation_date: operationDate },
      type: QueryTypes.SELECT,
    }),
    sequelize.query(`
      SELECT
        to_char(date_trunc('hour', d.first_on_at AT TIME ZONE 'Asia/Kuala_Lumpur'), 'HH24:00') AS label,
        d.turn_on_status AS classification,
        count(*)::int AS lanterns
      FROM night_operation_lantern_daily d
      ${whereSql}
        AND d.first_on_at IS NOT NULL
      GROUP BY date_trunc('hour', d.first_on_at AT TIME ZONE 'Asia/Kuala_Lumpur'), d.turn_on_status
      ORDER BY
        date_trunc('hour', d.first_on_at AT TIME ZONE 'Asia/Kuala_Lumpur'),
        CASE d.turn_on_status WHEN 'on_time' THEN 0 ELSE 1 END
    `, {
      replacements: { ...replacements, operation_date: operationDate },
      type: QueryTypes.SELECT,
    }),
    sequelize.query(`
      WITH filtered AS (
        SELECT d.rule_counts, d.candidate_rule_counts
        FROM night_operation_lantern_daily d
        ${whereSql}
      ), active_counts AS (
        SELECT entry.key AS rule_id, sum((entry.value #>> '{}')::bigint)::bigint AS total
        FROM filtered
        CROSS JOIN LATERAL jsonb_each(coalesce(filtered.rule_counts, '{}'::jsonb)) AS entry
        GROUP BY entry.key
      ), candidate_counts AS (
        SELECT entry.key AS rule_id, sum((entry.value #>> '{}')::bigint)::bigint AS total
        FROM filtered
        CROSS JOIN LATERAL jsonb_each(coalesce(filtered.candidate_rule_counts, '{}'::jsonb)) AS entry
        GROUP BY entry.key
      )
      SELECT
        coalesce((SELECT jsonb_object_agg(rule_id, total) FROM active_counts), '{}'::jsonb) AS rule_counts,
        coalesce((SELECT jsonb_object_agg(rule_id, total) FROM candidate_counts), '{}'::jsonb) AS candidate_rule_counts
    `, {
      replacements: { ...replacements, operation_date: operationDate },
      type: QueryTypes.SELECT,
    }),
  ]);

  const row = summaryRows[0] || {};
  row.rule_counts = ruleCountRows[0]?.rule_counts || {};
  row.candidate_rule_counts = ruleCountRows[0]?.candidate_rule_counts || {};
  if (!toNumber(row.total_lanterns)) return null;
  const turnOn = turnOnRows[0] || {};
  const turnOnTotal = toNumber(turnOn.total_lanterns);
  const pct = (value) => turnOnTotal > 0 ? Number(((toNumber(value) / turnOnTotal) * 100).toFixed(1)) : 0;
  let cumulative = 0;
  const timeline = turnOnTimelineRows.map((bucket) => {
    cumulative += toNumber(bucket.lanterns);
    return {
      ...bucket,
      percentage: pct(bucket.lanterns),
      cumulative_percentage: pct(cumulative),
    };
  });

  return {
    window: {
      from: row.window_from ? new Date(row.window_from).toISOString() : null,
      to: row.window_to ? new Date(row.window_to).toISOString() : null,
    },
    summary: dailySummaryFromRow(row),
    turn_on_analysis: {
      total_lanterns: turnOnTotal,
      expected_on_time: '19:00',
      on_time_grace_minutes: SWITCH_ON_GRACE_MINUTES,
      on_time_until: `${String(19 + Math.floor(SWITCH_ON_GRACE_MINUTES / 60)).padStart(2, '0')}:${String(SWITCH_ON_GRACE_MINUTES % 60).padStart(2, '0')}`,
      late_on_until: '07:00',
      on_time: toNumber(turnOn.on_time),
      on_time_pct: pct(turnOn.on_time),
      late_on: toNumber(turnOn.late_on),
      late_on_pct: pct(turnOn.late_on),
      early_off_from: '05:00',
      early_off_until: '07:00',
      early_off: toNumber(turnOn.early_off),
      early_off_pct: pct(turnOn.early_off),
      early_off_event_count: toNumber(turnOn.early_off_event_count),
      never_on: toNumber(turnOn.never_on),
      never_on_pct: pct(turnOn.never_on),
      no_data: toNumber(turnOn.no_data),
      no_data_pct: pct(turnOn.no_data),
      on_by_cutoff: toNumber(turnOn.on_by_cutoff),
      on_by_cutoff_pct: pct(turnOn.on_by_cutoff),
      timeline,
      lanterns: detailRows,
    },
    uptime_by_parlimen: uptimeByParlimen,
    uptime_by_jalan: uptimeByJalan,
  };
}

export async function generateNightOperationDailyHandler(req, res, next) {
  try {
    const options = {
      operationDate: req.body?.operation_date || req.body?.operationDate || req.query?.operation_date || req.query?.operationDate,
      days: req.body?.days || req.query?.days || 1,
    };
    const result = await generateNightOperationDaily(options);
    return res.json({
      ok: true,
      ...result,
    });
  } catch (e) {
    next(e);
  }
}

export async function nightOperationSummary(req, res, next) {
  try {
    const { from, to } = nightOperationWindow(req.query || {});
    const operationDate = hasExplicitOperationDate(req.query || {})
      ? operationDateFromNightQuery(req.query || {})
      : (await latestStoredNightOperationDate(req.query || {})) || operationDateFromNightQuery(req.query || {});
    const stored = await getStoredNightSummary(operationDate, req.query || {});
    if (stored) {
      return res.json({
        window: stored.window,
        accumulator: {
          period: 'night',
          from: stored.window.from,
          to: stored.window.to,
        },
        filters: nightOperationFilters(req.query || {}),
        source: 'night_operation_lantern_daily',
        operation_date: operationDate,
        summary: stored.summary,
        turn_on_analysis: stored.turn_on_analysis,
        uptime_by_parlimen: stored.uptime_by_parlimen,
        uptime_by_jalan: stored.uptime_by_jalan,
      });
    }

    const accumulator = accumulatorWindow(req.query || {});
    const filters = nightOperationFilters(req.query || {});
    const { whereSql, replacements: nodeReplacements } = makeNightOperationNodeFilter(req.query || {});

    const [nodeRows, kwhRows, accumulatorRows] = await Promise.all([
      sequelize.query(`${ANALYTICS_NODES_CTE}
        SELECT
          c.*,
          night_hb.ack_code AS night_ack_code,
          lower(coalesce(night_hb.ack_code, '')) AS night_heartbeat_status,
          night_hb.pwr AS night_pwr,
          night_hb.vrms AS night_vrms,
          night_hb.irms AS night_irms,
          night_hb.pf AS night_pf,
          night_hb.brightness AS night_brightness,
          night_hb.ac_status AS night_ac_status,
          night_hb.dc_status AS night_dc_status,
          night_hb.gps_timefix AS night_gps_timefix,
          night_hb.zcd AS night_zcd,
          night_hb.vsensor AS night_vsensor,
          night_hb.created_at AS night_heartbeat_at,
          (night_hb.created_at IS NOT NULL) AS has_night_heartbeat,
          linked_alert.id AS linked_alert_id,
          linked_alert.status AS linked_alert_status
        FROM classified c
        LEFT JOIN LATERAL (
          SELECT
            h.ack_code,
            h.pwr,
            h.vrms,
            h.irms,
            h.pf,
            h.dim_ctrl AS brightness,
            h.ac_status,
            h.dc_status,
            h.gps_timefix,
            h.zcd,
            h.vsensor,
            h.created_at
          FROM heartbeats h
          WHERE h.created_at >= :from
            AND h.created_at <= :to
            AND nullif(btrim(coalesce(h.node_id, h.otbr_id, '')), '') IS NOT NULL
            AND (
              upper(coalesce(h.node_id, '')) = upper(coalesce(c.node_id, '')) OR
              upper(coalesce(h.node_id, '')) = upper(coalesce(c.eui64, '')) OR
              upper(coalesce(h.node_id, '')) = upper(coalesce(c.otbr_id, '')) OR
              upper(coalesce(h.otbr_id, '')) = upper(coalesce(c.otbr_id, ''))
            )
          ORDER BY h.created_at DESC
          LIMIT 1
        ) night_hb ON true
        LEFT JOIN LATERAL (
          SELECT da.id, da.status
          FROM device_alerts da
          WHERE (
              upper(coalesce(da.eui64, '')) = upper(coalesce(c.eui64, c.node_id, '')) OR
              upper(coalesce(da.ftd_eui64, '')) = upper(coalesce(c.eui64, c.node_id, '')) OR
              upper(coalesce(da.node_id, '')) = upper(coalesce(c.node_id, c.eui64, '')) OR
              upper(coalesce(da.otbr_id, '')) = upper(coalesce(c.otbr_id, ''))
            )
            AND da.status IN ('active', 'acknowledged')
          ORDER BY
            CASE WHEN da.status = 'active' THEN 0 WHEN da.status = 'acknowledged' THEN 1 ELSE 2 END,
            da.last_seen_at DESC NULLS LAST,
            da.updated_at DESC NULLS LAST
          LIMIT 1
        ) linked_alert ON true
        ${whereSql}
      `, {
        replacements: { ...nodeReplacements, from, to },
        type: QueryTypes.SELECT,
      }),
      (async () => {
        const { baseCte, replacements } = makeKwhQueryParts(req.query || {}, { from, to });
        return sequelize.query(`${baseCte}
          SELECT
            identity_key,
            lantern_id,
            eui64,
            node_id,
            otbr_id,
            parlimen,
            group_id,
            node_class,
            night_kwh,
            morning_update_at,
            evening_update_at,
            night_evening_update_at
          FROM grouped
        `, { replacements, type: QueryTypes.SELECT });
      })(),
      (async () => {
        const { baseCte, replacements } = makeKwhQueryParts(req.query || {}, {
          from: accumulator.from,
          to: accumulator.to,
        });
        return sequelize.query(`${baseCte}
          SELECT
            identity_key,
            lantern_id,
            eui64,
            node_id,
            otbr_id,
            period_kwh,
            night_kwh
          FROM grouped
        `, { replacements, type: QueryTypes.SELECT });
      })(),
    ]);

    const kwhByKey = mapKwhRowsByIdentity(kwhRows);
    const accumulatorByKey = mapKwhRowsByIdentity(accumulatorRows);
    const summary = {
      total_lanterns: nodeRows.length,
      normal_on: 0,
      normal_off: 0,
      other: 0,
      normal: 0,
      warning: 0,
      critical: 0,
      supply_fault: 0,
      sensor_fault: 0,
      node_fault: 0,
      lantern_faults: 0,
      fault: 0,
      no_data: 0,
      operation_compliance_pct: 0,
      total_night_kwh: 0,
      avg_night_kwh: 0,
      consumption_accumulator_kwh: 0,
      avg_consumption_accumulator_kwh: 0,
      heartbeat_reporting_rate_pct: 0,
      uptime_pct: 0,
      sla_target_pct: SLA_TARGET_PCT,
      sla_performance_pct: 0,
      sla_status: 'no_data',
      active_warnings: 0,
      repeated_fault_locations: 0,
      failed_on_duration_minutes: 0,
      missing_heartbeat: 0,
      missing_kwh_report: 0,
    };
    const repeatedFaultMap = new Map();

    for (const row of nodeRows) {
      const kwh = identityKeysForRow(row).map((key) => kwhByKey.get(key)).find(Boolean) || {};
      const accumulatorKwh = identityKeysForRow(row).map((key) => accumulatorByKey.get(key)).find(Boolean) || {};
      const classification = classifyNightOperationRow(row, kwh);
      summary[nightStatusBucket(classification)] += 1;
      const statusKey = nightSummaryStatusKey(classification.status);

      if (summary[statusKey] !== undefined) summary[statusKey] += 1;
      summary.missing_heartbeat += classification.missingHeartbeat ? 1 : 0;
      summary.missing_kwh_report += classification.missingKwh ? 1 : 0;
      summary.active_warnings += (
        classification.status === 'warning' ||
        isNightFaultStatus(classification.status) ||
        row.linked_alert_status === 'active' ||
        row.linked_alert_status === 'acknowledged'
      ) ? 1 : 0;
      summary.total_night_kwh += toNumber(kwh.night_kwh);
      summary.consumption_accumulator_kwh += accumulator.period === 'night'
        ? toNumber(accumulatorKwh.night_kwh)
        : toNumber(accumulatorKwh.period_kwh);

      if (isNightFaultStatus(classification.status)) {
        const faultKey = [
          normalizeText(row.parlimen || 'UNKNOWN'),
          normalizeText(row.group_id || row.jalan || row.otbr_id || row.lantern_id || row.eui64 || 'UNKNOWN'),
        ].join('|');
        repeatedFaultMap.set(faultKey, (repeatedFaultMap.get(faultKey) || 0) + 1);
      }
    }

    summary.fault = summary.critical
      + summary.supply_fault
      + summary.sensor_fault
      + summary.node_fault
      + summary.lantern_faults;

    const complianceBase = summary.total_lanterns - summary.no_data;
    summary.operation_compliance_pct = complianceBase > 0
      ? Number(((summary.normal / complianceBase) * 100).toFixed(1))
      : 0;
    summary.total_night_kwh = Number(summary.total_night_kwh.toFixed(3));
    summary.avg_night_kwh = summary.total_lanterns > 0
      ? Number((summary.total_night_kwh / summary.total_lanterns).toFixed(3))
      : 0;
    summary.consumption_accumulator_kwh = Number(summary.consumption_accumulator_kwh.toFixed(3));
    summary.avg_consumption_accumulator_kwh = summary.total_lanterns > 0
      ? Number((summary.consumption_accumulator_kwh / summary.total_lanterns).toFixed(3))
      : 0;
    summary.heartbeat_reporting_rate_pct = summary.total_lanterns > 0
      ? Number((((summary.total_lanterns - summary.missing_heartbeat) / summary.total_lanterns) * 100).toFixed(1))
      : 0;
    summary.uptime_pct = summary.heartbeat_reporting_rate_pct;
    summary.sla_performance_pct = summary.operation_compliance_pct;
    summary.sla_status = summary.total_lanterns > 0
      ? (summary.sla_performance_pct >= SLA_TARGET_PCT ? 'met' : 'missed')
      : 'no_data';
    summary.repeated_fault_locations = [...repeatedFaultMap.values()]
      .filter((count) => count > 1).length;
    summary.failed_on_duration_minutes = 0;

    return res.json({
      window: {
        from: from.toISOString(),
        to: to.toISOString(),
      },
      accumulator: {
        period: accumulator.period,
        from: accumulator.from.toISOString(),
        to: accumulator.to.toISOString(),
      },
      filters,
      summary,
    });
  } catch (e) {
    next(e);
  }
}

export async function nightOperationWarnings(req, res, next) {
  try {
    const { from, to } = nightOperationWindow(req.query || {});
    const filters = nightOperationFilters(req.query || {});
    const { whereSql, replacements: nodeReplacements } = makeNightOperationNodeFilter(req.query || {});

    const [nodeRows, kwhRows] = await Promise.all([
      sequelize.query(`${ANALYTICS_NODES_CTE}
        SELECT
          c.*,
          night_hb.ack_code AS night_ack_code,
          lower(coalesce(night_hb.ack_code, '')) AS night_heartbeat_status,
          night_hb.pwr AS night_pwr,
          night_hb.vrms AS night_vrms,
          night_hb.irms AS night_irms,
          night_hb.pf AS night_pf,
          night_hb.brightness AS night_brightness,
          night_hb.ac_status AS night_ac_status,
          night_hb.dc_status AS night_dc_status,
          night_hb.gps_timefix AS night_gps_timefix,
          night_hb.zcd AS night_zcd,
          night_hb.vsensor AS night_vsensor,
          night_hb.created_at AS night_heartbeat_at,
          (night_hb.created_at IS NOT NULL) AS has_night_heartbeat,
          lp_node.profiles AS node_profiles,
          lp_node.active_profile AS node_active_profile,
          lp_group.profiles AS group_profiles,
          lp_group.active_profile AS group_active_profile,
          linked_event.id AS linked_event_id,
          linked_alert.id AS linked_alert_id,
          linked_alert.status AS linked_alert_status
        FROM classified c
        LEFT JOIN lantern_profiles lp_node
          ON (
            upper(lp_node.lantern_id) = upper(coalesce(c.lantern_id, ''))
            OR upper(lp_node.eui64) = upper(coalesce(c.eui64, c.node_id, ''))
          )
        LEFT JOIN lantern_profiles lp_group
          ON upper(lp_group.lantern_id) = upper(concat('__GROUP__:', coalesce(c.group_id, '')))
        LEFT JOIN LATERAL (
          SELECT
            h.ack_code,
            h.pwr,
            h.vrms,
            h.irms,
            h.pf,
            h.dim_ctrl AS brightness,
            h.ac_status,
            h.dc_status,
            h.gps_timefix,
            h.zcd,
            h.vsensor,
            h.created_at
          FROM heartbeats h
          WHERE h.created_at >= :from
            AND h.created_at <= :to
            AND nullif(btrim(coalesce(h.node_id, h.otbr_id, '')), '') IS NOT NULL
            AND (
              upper(coalesce(h.node_id, '')) = upper(coalesce(c.node_id, '')) OR
              upper(coalesce(h.node_id, '')) = upper(coalesce(c.eui64, '')) OR
              upper(coalesce(h.node_id, '')) = upper(coalesce(c.otbr_id, '')) OR
              upper(coalesce(h.otbr_id, '')) = upper(coalesce(c.otbr_id, ''))
            )
          ORDER BY h.created_at DESC
          LIMIT 1
        ) night_hb ON true
        LEFT JOIN LATERAL (
          SELECT de.id
          FROM device_events de
          WHERE de.created_at >= :from
            AND de.created_at <= :to
            AND (
              upper(coalesce(de.eui64, '')) = upper(coalesce(c.eui64, c.node_id, '')) OR
              upper(coalesce(de.ftd_eui64, '')) = upper(coalesce(c.eui64, c.node_id, '')) OR
              upper(coalesce(de.node_id, '')) = upper(coalesce(c.node_id, c.eui64, '')) OR
              upper(coalesce(de.otbr_id, '')) = upper(coalesce(c.otbr_id, ''))
            )
          ORDER BY de.created_at DESC
          LIMIT 1
        ) linked_event ON true
        LEFT JOIN LATERAL (
          SELECT da.id, da.status
          FROM device_alerts da
          WHERE (
              upper(coalesce(da.eui64, '')) = upper(coalesce(c.eui64, c.node_id, '')) OR
              upper(coalesce(da.ftd_eui64, '')) = upper(coalesce(c.eui64, c.node_id, '')) OR
              upper(coalesce(da.node_id, '')) = upper(coalesce(c.node_id, c.eui64, '')) OR
              upper(coalesce(da.otbr_id, '')) = upper(coalesce(c.otbr_id, ''))
            )
            AND (
              da.status IN ('active', 'acknowledged') OR
              da.last_seen_at BETWEEN :from AND :to OR
              da.resolved_at BETWEEN :from AND :to
            )
          ORDER BY
            CASE WHEN da.status = 'active' THEN 0 WHEN da.status = 'acknowledged' THEN 1 ELSE 2 END,
            da.last_seen_at DESC NULLS LAST,
            da.updated_at DESC NULLS LAST
          LIMIT 1
        ) linked_alert ON true
        ${whereSql}
      `, {
        replacements: { ...nodeReplacements, from, to },
        type: QueryTypes.SELECT,
      }),
      (async () => {
        const { baseCte, replacements } = makeKwhQueryParts(req.query || {}, { from, to });
        return sequelize.query(`${baseCte}
          SELECT
            identity_key,
            lantern_id,
            eui64,
            node_id,
            otbr_id,
            parlimen,
            group_id,
            node_class,
            night_kwh,
            latest_update_at,
            morning_update_at,
            evening_update_at,
            night_evening_update_at
          FROM grouped
        `, { replacements, type: QueryTypes.SELECT });
      })(),
    ]);

    const kwhByKey = mapKwhRowsByIdentity(kwhRows);
    const items = [];

    for (const row of nodeRows) {
      const kwh = identityKeysForRow(row).map((key) => kwhByKey.get(key)).find(Boolean) || {};
      items.push(...warningRowsForNightOperation(row, kwh, { from, to }));
    }

    const severityWeight = { critical: 4, high: 3, medium: 2, low: 1 };
    const filteredItems = filterWarnings(items, req.query || {})
      .sort((a, b) => {
        const bySeverity = (severityWeight[b.severity] || 0) - (severityWeight[a.severity] || 0);
        if (bySeverity) return bySeverity;
        return String(b.time || '').localeCompare(String(a.time || ''));
      });

    return res.json({
      window: {
        from: from.toISOString(),
        to: to.toISOString(),
      },
      filters,
      items: filteredItems,
    });
  } catch (e) {
    next(e);
  }
}

export async function nightOperationTrend(req, res, next) {
  try {
    const dates = nightOperationTrendDates(req.query || {});
    const filters = nightOperationFilters(req.query || {});

    /*
     * Each date is an independent read, so they run concurrently.
     *
     * This was a `for ... await` loop: one getStoredNightSummary round trip per
     * date, strictly sequential. Each takes ~1.3s against the 2.4M-row daily
     * table, so 7 days cost ~9s and 30 days ~22s wall-clock -- while the
     * underlying Postgres aggregate for the same span measures ~250ms. The time
     * was spent waiting, not computing.
     *
     * Concurrency is bounded rather than unlimited: a 30-day request would
     * otherwise open 30 simultaneous connections and starve the pool for every
     * other caller. Six keeps the slowest span comfortably under a couple of
     * seconds without monopolising it.
     */
    const NIGHT_TREND_CONCURRENCY = 6;
    const buildRow = (date, stored) => (stored ? {
      date,
      window: stored.window,
      ...stored.summary,
      turn_on_analysis: stored.turn_on_analysis,
      late_on: stored.turn_on_analysis?.late_on ?? stored.summary?.late_on ?? 0,
      on_time: stored.turn_on_analysis?.on_time ?? stored.summary?.on_time ?? 0,
      never_on: stored.turn_on_analysis?.never_on ?? stored.summary?.never_on ?? 0,
      on_by_cutoff: stored.turn_on_analysis?.on_by_cutoff ?? stored.summary?.on_by_cutoff ?? 0,
      early_off: stored.turn_on_analysis?.early_off ?? stored.summary?.early_off ?? 0,
      warnings: stored.summary.active_warnings,
      source: 'night_operation_lantern_daily',
    } : null);

    const rowsByDate = new Array(dates.length).fill(null);
    for (let start = 0; start < dates.length; start += NIGHT_TREND_CONCURRENCY) {
      const slice = dates.slice(start, start + NIGHT_TREND_CONCURRENCY);
      const settled = await Promise.all(slice.map(async (date, offset) => {
        const stored = await getStoredNightSummary(date, { ...(req.query || {}), summary_only: 'true' });
        return { index: start + offset, row: buildRow(date, stored) };
      }));
      settled.forEach(({ index, row }) => { rowsByDate[index] = row; });
    }
    // Dates with no stored night are dropped, exactly as the loop did.
    const rows = rowsByDate.filter(Boolean);

    return res.json({
      filters,
      range: {
        from: dates[0] || null,
        to: dates[dates.length - 1] || null,
      },
      rows,
    });
  } catch (e) {
    next(e);
  }
}

export async function warningsByZone(req, res, next) {
  try {
    const window = nightOperationWindow(req.query || {});
    const dataset = await getNightOperationDataset(req.query || {}, window);
    const items = filterWarnings(dataset.warnings, req.query || {});
    const zoneMap = new Map();
    const lanternsByZone = new Map();

    for (const warning of items) {
      const zone = warning.zone || warning.group_id || 'Unknown';
      const bucket = makeZoneBucket(zoneMap, zone, { parlimen: warning.zone || 'Unknown' });
      const lanternKey = warning.lantern_id || warning.eui64 || warning.otbr_id || '';
      const lanternSet = lanternsByZone.get(zone) || new Set();
      if (lanternKey) lanternSet.add(lanternKey);
      lanternsByZone.set(zone, lanternSet);

      bucket.warning_count += 1;
      if (bucket[warning.severity] !== undefined) bucket[warning.severity] += 1;
      bucket.active_alerts += ['active', 'acknowledged'].includes(warning.status) ? 1 : 0;
      bucket.warning_types[warning.warning_type] = (bucket.warning_types[warning.warning_type] || 0) + 1;
      if (!bucket.last_seen_at || String(warning.time || '') > String(bucket.last_seen_at || '')) {
        bucket.last_seen_at = warning.time || null;
      }
    }

    const rows = [...zoneMap.values()].map((row) => ({
      ...row,
      affected_lanterns: lanternsByZone.get(row.zone)?.size || 0,
      top_warning_type: topWarningType(row.warning_types),
    })).sort((a, b) => b.warning_count - a.warning_count || a.zone.localeCompare(b.zone));

    return res.json({
      window: {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      },
      filters: nightOperationFilters(req.query || {}),
      rows,
    });
  } catch (e) {
    next(e);
  }
}

export async function repeatedFaultLocations(req, res, next) {
  try {
    const operationDates = nightOperationTrendDates(req.query || {});
    const firstNight = operationDates[0] ? nightOperationWindowForDate(operationDates[0]) : null;
    const lastNight = operationDates.at(-1) ? nightOperationWindowForDate(operationDates.at(-1)) : null;
    const window = firstNight && lastNight
      ? { from: firstNight.from, to: lastNight.to }
      : nightOperationWindow(req.query || {});
    const dataset = await getNightOperationDataset(req.query || {}, window);
    const faultWarnings = dataset.warnings.filter((warning) => (
      warning.severity === 'high' ||
      String(warning.warning_type || '').includes('FAULT') ||
      String(warning.warning_type || '').startsWith('FAILED_TO_TURN')
    ));

    const includeSelmos = req.query?.include_selmos !== 'false' && isSelmosMergeEnabled();
    if (includeSelmos) {
      let parlimenFilter = '';
      const parlimen = normalizeParlimenFilter(req.query.parlimen);
      const replacements = {
        from: window.from,
        to: window.to,
      };

      if (parlimen) {
        parlimenFilter = `AND ${normalizedParlimenSql('s.parliament')} = :parlimen`;
        replacements.parlimen = parlimen;
      }

      const selmosRows = await sequelize.query(`
        SELECT
          s.node_id AS identity_key,
          s.lantern_id,
          s.node_id AS eui64,
          s.node_id,
          s.street_code AS group_id,
          s.parliament AS parlimen,
          h.refresh_time AS operation_date,
          lower(h.secondary_status) AS selmos_fault
        FROM selmos_heartbeats h
        JOIN selmos_node_statuses s ON s.node_id = h.node_id
        WHERE h.refresh_time >= :from
          AND h.refresh_time <= :to
          ${parlimenFilter}
          AND lower(h.secondary_status) IN ('fault', 'cut')
      `, {
        replacements,
        type: QueryTypes.SELECT,
      });

      for (const row of selmosRows) {
        row.night_heartbeat_at = row.operation_date;
        row.zone = cleanParliamentName(row.parlimen);
        row.source = 'selmos';

        if (row.selmos_fault === 'cut') {
          faultWarnings.push(makeWarningRow('CRITICAL_FAULT', row, { severity: 'high', status: 'active', time: row.operation_date, source: 'selmos' }));
        } else if (row.selmos_fault === 'fault') {
          faultWarnings.push(makeWarningRow('LANTERN_FAULT', row, { severity: 'high', status: 'active', time: row.operation_date, source: 'selmos' }));
        }
      }
    }

    const locationMap = new Map();
    const dailyParliamentMap = new Map();
    const sourceCounts = {};

    const operationDateForWarningTime = (value) => {
      const date = value instanceof Date ? value : new Date(value || '');
      if (Number.isNaN(date.getTime())) return null;
      const parts = malaysiaDateParts(date);
      const malaysiaDate = `${parts.year}-${parts.month}-${parts.day}`;
      const hour = Number(parts.hour);
      return hour >= DEFAULT_EXPECTED_ON_START_HOUR
        ? addDaysToMalaysiaDate(malaysiaDate, 1)
        : malaysiaDate;
    };

    for (const warning of faultWarnings) {
      const zone = cleanParliamentName(warning.zone || 'Unknown');
      const jalanId = warning.jalan_id || warning.group_id || warning.otbr_id || 'Unknown';
      const source = String(warning.source || 's5').toLowerCase();
      const operationDate = operationDateForWarningTime(warning.time);
      const key = `${normalizeText(zone)}|${normalizeText(jalanId)}`;
      if (!locationMap.has(key)) {
        locationMap.set(key, {
          zone,
          parlimen: zone,
          jalan_id: jalanId,
          group_id: warning.group_id || null,
          occurrences: 0,
          affected_lanterns: new Set(),
          warning_types: {},
          source_counts: {},
          source_affected_lanterns: {},
          latest_warning_at: null,
          linked_event_ids: new Set(),
          linked_alert_ids: new Set(),
        });
      }

      const row = locationMap.get(key);
      row.occurrences += 1;
      row.source_counts[source] = (row.source_counts[source] || 0) + 1;
      if (!row.source_affected_lanterns[source]) row.source_affected_lanterns[source] = new Set();
      if (warning.lantern_id || warning.eui64) row.source_affected_lanterns[source].add(warning.lantern_id || warning.eui64);
      sourceCounts[source] = (sourceCounts[source] || 0) + 1;
      if (warning.lantern_id || warning.eui64) row.affected_lanterns.add(warning.lantern_id || warning.eui64);
      row.warning_types[warning.warning_type] = (row.warning_types[warning.warning_type] || 0) + 1;
      if (warning.linked_event_id) row.linked_event_ids.add(warning.linked_event_id);
      if (warning.linked_alert_id) row.linked_alert_ids.add(warning.linked_alert_id);
      if (!row.latest_warning_at || String(warning.time || '') > String(row.latest_warning_at || '')) {
        row.latest_warning_at = warning.time || null;
      }

      if (operationDate) {
        const dailyKey = `${operationDate}|${normalizeText(zone)}`;
        if (!dailyParliamentMap.has(dailyKey)) {
          dailyParliamentMap.set(dailyKey, {
            date: operationDate,
            parlimen: zone,
            faults: 0,
            affected_lanterns: new Set(),
            warning_types: {},
            source_counts: {},
            source_affected_lanterns: {},
            latest_warning_at: null,
          });
        }
        const dailyRow = dailyParliamentMap.get(dailyKey);
        dailyRow.faults += 1;
        dailyRow.source_counts[source] = (dailyRow.source_counts[source] || 0) + 1;
        if (!dailyRow.source_affected_lanterns[source]) dailyRow.source_affected_lanterns[source] = new Set();
        if (warning.lantern_id || warning.eui64) dailyRow.source_affected_lanterns[source].add(warning.lantern_id || warning.eui64);
        if (warning.lantern_id || warning.eui64) dailyRow.affected_lanterns.add(warning.lantern_id || warning.eui64);
        dailyRow.warning_types[warning.warning_type] = (dailyRow.warning_types[warning.warning_type] || 0) + 1;
        if (!dailyRow.latest_warning_at || String(warning.time || '') > String(dailyRow.latest_warning_at || '')) {
          dailyRow.latest_warning_at = warning.time || null;
        }
      }
    }

    const rows = [...locationMap.values()]
      .filter((row) => row.occurrences > 1)
      .map((row) => ({
        zone: row.zone,
        parlimen: row.parlimen,
        jalan_id: row.jalan_id,
        group_id: row.group_id,
        occurrences: row.occurrences,
        affected_lanterns: row.affected_lanterns.size,
        warning_types: row.warning_types,
        source_counts: row.source_counts,
        source_affected_counts: Object.fromEntries(
          Object.entries(row.source_affected_lanterns || {}).map(([source, lanterns]) => [source, lanterns.size])
        ),
        top_warning_type: topWarningType(row.warning_types),
        latest_warning_at: row.latest_warning_at,
        linked_event_ids: [...row.linked_event_ids],
        linked_alert_ids: [...row.linked_alert_ids],
      }))
      .sort((a, b) => b.occurrences - a.occurrences || a.zone.localeCompare(b.zone));

    const dailyByParliament = [...dailyParliamentMap.values()]
      .map((row) => ({
        date: row.date,
        parlimen: row.parlimen,
        faults: row.affected_lanterns.size,
        affected_lanterns: row.affected_lanterns.size,
        fault_samples: row.faults,
        source_affected_counts: Object.fromEntries(
          Object.entries(row.source_affected_lanterns || {}).map(([source, lanterns]) => [source, lanterns.size])
        ),
        warning_types: row.warning_types,
        source_counts: row.source_counts,
        top_warning_type: topWarningType(row.warning_types),
        latest_warning_at: row.latest_warning_at,
      }))
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || b.faults - a.faults || a.parlimen.localeCompare(b.parlimen));

    return res.json({
      window: {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      },
      filters: nightOperationFilters(req.query || {}),
      operation_dates: operationDates,
      source_counts: sourceCounts,
      daily_by_parliament: dailyByParliament,
      rows,
    });
  } catch (e) {
    next(e);
  }
}

/*
 * Night-by-night fault persistence, read from the stored rule-engine verdicts.
 *
 * repeated-fault-locations rebuilds seven nights of raw warnings on every call
 * (~60s, past the client's timeout) and counts heartbeat samples, so a lantern
 * that reported 30 times in one broken night looked like 30 repeats. This
 * answers the maintenance question per lantern-night instead: out of the last N
 * stored nights, how many was each lantern broken, and did the broken ones get
 * fixed. night_operation_lantern_daily holds exactly one verdict per lantern per
 * night, so the whole span is one indexed scan (~1s for 7 nights).
 *
 * "Broken" is the rule category, not worst_state: the two agree on a
 * consolidated night, but a consolidation pass that fails part-way can leave
 * worst_state holding a pre-rule classification while the rule columns are
 * right. A lantern whose health is UNKNOWN sent nothing usable that night; it
 * is neither broken nor fixed, and it is never counted as a repair.
 */
const PERSISTENCE_BROKEN_CATEGORIES = ['LANTERN_FAULT', 'POWER_FAULT', 'NODE_FAULT', 'AREA_FAULT'];
const PERSISTENCE_STREET_LIMIT = 50;
const PERSISTENCE_STREET_LANTERN_LIMIT = 200;

export async function faultPersistence(req, res, next) {
  try {
    const query = { ...(req.query || {}), days: req.query?.days || 7 };
    const dates = await storedNightOperationTrendDates(query);
    const filters = nightOperationFilters(req.query || {});
    const nightCount = dates.length;
    // "Still broken" is five of seven nights, scaled for longer spans (22 of 30).
    const stillBrokenMin = Math.max(2, Math.ceil((nightCount * 5) / 7));
    const empty = {
      filters,
      dates,
      night_count: nightCount,
      thresholds: { still_broken_min_nights: stillBrokenMin },
      summary: {
        total_lanterns: 0, ever_broken: 0, still_broken: 0, keeps_coming_back: 0,
        one_night: 0, on_and_off: 0, broken_last_night: 0, fixed: 0, newly_broken: 0, stopped_reporting: 0,
      },
      nights_broken: [],
      nightly_flow: [],
      problems: [],
      streets: [],
      parliaments: [],
    };
    if (!nightCount) return res.json(empty);

    const scope = makeDailyNightScopeFilter(req.query || {}, 'd');
    const replacements = {
      ...scope.replacements,
      dates,
      last_date: dates.at(-1),
      broken_categories: PERSISTENCE_BROKEN_CATEGORIES,
      still_broken_min: stillBrokenMin,
      street_limit: PERSISTENCE_STREET_LIMIT,
      street_lantern_limit: PERSISTENCE_STREET_LANTERN_LIMIT,
    };

    const [result] = await sequelize.query(`
      WITH w AS (
        SELECT
          d.identity_key,
          d.operation_date,
          coalesce(nullif(d.lantern_id, ''), nullif(d.eui64, ''), d.identity_key) AS lantern_id,
          nullif(d.group_id, '') AS group_id,
          d.parlimen,
          d.night_outcome_rule_id,
          -- R10 under-voltage was filed as POWER_FAULT until the 2026-09-18
          -- config and as POWER_WARNING since; it is a warning to the UI, so it
          -- is excluded outright to keep a 30-night span on one definition.
          coalesce(d.rule_category IN (:broken_categories) AND d.night_outcome_rule_id IS DISTINCT FROM 'R10', false) AS broken,
          (d.health_status IS NULL OR d.health_status = 'UNKNOWN') AS silent
        FROM night_operation_lantern_daily d
        WHERE d.operation_date IN (:dates)
          ${scope.filters.length ? `AND ${scope.filters.join(' AND ')}` : ''}
      ),
      seq AS (
        SELECT
          w.*,
          lag(w.broken) OVER lantern_nights AS prev_broken,
          lag(w.silent) OVER lantern_nights AS prev_silent,
          coalesce(bool_or(w.broken) OVER (lantern_nights ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), false) AS broken_before
        FROM w
        WINDOW lantern_nights AS (PARTITION BY w.identity_key ORDER BY w.operation_date)
      ),
      -- Broken, then seen working, then broken again. Silent nights are skipped
      -- so a lantern that merely went quiet between two broken nights is not
      -- mistaken for one that was repaired and failed again.
      reported AS (
        SELECT
          identity_key,
          broken,
          lag(broken) OVER (PARTITION BY identity_key ORDER BY operation_date) AS prev_reported_broken,
          coalesce(bool_or(broken) OVER (PARTITION BY identity_key ORDER BY operation_date ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), false) AS broken_before
        FROM w
        WHERE NOT silent
      ),
      on_off AS (
        SELECT DISTINCT identity_key
        FROM reported
        WHERE broken AND prev_reported_broken IS FALSE AND broken_before
      ),
      p AS (
        SELECT
          s.identity_key,
          max(s.lantern_id) AS lantern_id,
          max(s.group_id) AS group_id,
          max(s.parlimen) AS parlimen,
          count(*) FILTER (WHERE s.broken)::int AS broken_nights,
          bool_or(s.broken AND s.operation_date = :last_date::date) AS broken_last_night,
          max(s.operation_date) FILTER (WHERE s.broken)::text AS last_broken_date,
          mode() WITHIN GROUP (ORDER BY s.night_outcome_rule_id) FILTER (WHERE s.broken) AS main_rule,
          (o.identity_key IS NOT NULL) AS on_and_off
        FROM seq s
        LEFT JOIN on_off o ON o.identity_key = s.identity_key
        GROUP BY s.identity_key, o.identity_key
      ),
      pb AS (
        SELECT
          p.*,
          CASE
            WHEN p.broken_nights >= :still_broken_min THEN 'still_broken'
            WHEN p.broken_nights >= 2 THEN 'keeps_coming_back'
            WHEN p.broken_nights = 1 THEN 'one_night'
            ELSE NULL
          END AS bucket
        FROM p
      ),
      flow AS (
        SELECT
          operation_date::text AS date,
          count(*) FILTER (WHERE broken)::int AS broken,
          -- Seen working the night before; a light that was silent and comes back
          -- broken may have been broken all along, so it is not "new".
          count(*) FILTER (WHERE broken AND prev_broken IS FALSE AND prev_silent IS FALSE)::int AS newly_broken,
          count(*) FILTER (WHERE prev_broken AND NOT broken AND NOT silent)::int AS fixed,
          count(*) FILTER (WHERE prev_broken AND silent)::int AS stopped_reporting
        FROM seq
        GROUP BY operation_date
      ),
      street AS (
        SELECT
          pb.group_id,
          max(pb.parlimen) AS parlimen,
          count(*)::int AS lanterns,
          count(*) FILTER (WHERE pb.bucket = 'still_broken')::int AS still_broken,
          count(*) FILTER (WHERE pb.bucket = 'keeps_coming_back')::int AS keeps_coming_back,
          count(*) FILTER (WHERE pb.bucket = 'one_night')::int AS one_night,
          count(*) FILTER (WHERE pb.broken_last_night)::int AS broken_last_night,
          mode() WITHIN GROUP (ORDER BY pb.main_rule) FILTER (WHERE pb.broken_nights >= 2) AS main_rule,
          max(pb.last_broken_date) AS last_broken_date
        FROM pb
        WHERE pb.group_id IS NOT NULL
        GROUP BY pb.group_id
      ),
      top_street AS (
        SELECT *
        FROM street
        WHERE still_broken + keeps_coming_back > 0
        ORDER BY still_broken + keeps_coming_back DESC, still_broken DESC, group_id
        LIMIT :street_limit
      ),
      street_lanterns AS (
        SELECT group_id, json_agg(json_build_object(
          'lantern_id', lantern_id,
          'broken_nights', broken_nights,
          'broken_last_night', broken_last_night,
          'main_rule', main_rule,
          'last_broken_date', last_broken_date
        ) ORDER BY broken_nights DESC, lantern_id) AS lanterns
        FROM (
          SELECT pb.*, row_number() OVER (PARTITION BY pb.group_id ORDER BY pb.broken_nights DESC, pb.lantern_id) AS rn
          FROM pb
          JOIN top_street t ON t.group_id = pb.group_id
          WHERE pb.broken_nights >= 2
        ) ranked
        WHERE rn <= :street_lantern_limit
        GROUP BY group_id
      )
      SELECT
        (SELECT json_build_object(
          'total_lanterns', count(*),
          'ever_broken', count(*) FILTER (WHERE bucket IS NOT NULL),
          'still_broken', count(*) FILTER (WHERE bucket = 'still_broken'),
          'keeps_coming_back', count(*) FILTER (WHERE bucket = 'keeps_coming_back'),
          'one_night', count(*) FILTER (WHERE bucket = 'one_night'),
          'on_and_off', count(*) FILTER (WHERE on_and_off),
          'broken_last_night', count(*) FILTER (WHERE broken_last_night)
        ) FROM pb) AS summary,
        (SELECT coalesce(json_agg(x ORDER BY x.nights), '[]'::json) FROM (
          SELECT broken_nights AS nights, count(*)::int AS lanterns,
            count(*) FILTER (WHERE broken_last_night)::int AS broken_last_night
          FROM pb WHERE broken_nights > 0 GROUP BY broken_nights
        ) x) AS nights_broken,
        (SELECT coalesce(json_agg(f ORDER BY f.date), '[]'::json) FROM flow f) AS nightly_flow,
        (SELECT coalesce(json_agg(r ORDER BY r.still_broken + r.keeps_coming_back DESC), '[]'::json) FROM (
          SELECT main_rule AS rule_id,
            count(*) FILTER (WHERE bucket = 'still_broken')::int AS still_broken,
            count(*) FILTER (WHERE bucket = 'keeps_coming_back')::int AS keeps_coming_back,
            count(*) FILTER (WHERE bucket = 'one_night')::int AS one_night
          FROM pb WHERE bucket IS NOT NULL GROUP BY main_rule
        ) r) AS problems,
        (SELECT coalesce(json_agg(json_build_object(
          'group_id', t.group_id,
          'parlimen', t.parlimen,
          'lanterns', t.lanterns,
          'still_broken', t.still_broken,
          'keeps_coming_back', t.keeps_coming_back,
          'one_night', t.one_night,
          'broken_last_night', t.broken_last_night,
          'main_rule', t.main_rule,
          'last_broken_date', t.last_broken_date,
          'repeat_lanterns', coalesce(sl.lanterns, '[]'::json)
        ) ORDER BY t.still_broken + t.keeps_coming_back DESC, t.still_broken DESC, t.group_id), '[]'::json)
          FROM top_street t LEFT JOIN street_lanterns sl ON sl.group_id = t.group_id) AS streets,
        (SELECT coalesce(json_agg(z ORDER BY z.still_broken + z.keeps_coming_back DESC), '[]'::json) FROM (
          SELECT parlimen,
            count(*)::int AS lanterns,
            count(*) FILTER (WHERE bucket = 'still_broken')::int AS still_broken,
            count(*) FILTER (WHERE bucket = 'keeps_coming_back')::int AS keeps_coming_back,
            count(*) FILTER (WHERE bucket = 'one_night')::int AS one_night
          FROM pb GROUP BY parlimen
        ) z) AS parliaments
    `, { replacements, type: QueryTypes.SELECT });

    // The first night has no "night before" inside the span, so it has no flow.
    const nightlyFlow = (result?.nightly_flow || []).slice(1);
    const flowTotals = nightlyFlow.reduce((totals, row) => ({
      fixed: totals.fixed + row.fixed,
      newly_broken: totals.newly_broken + row.newly_broken,
      stopped_reporting: totals.stopped_reporting + row.stopped_reporting,
    }), { fixed: 0, newly_broken: 0, stopped_reporting: 0 });

    // Several raw spellings ("P.121 Lembah Pantai", "Parlimen Lembah Pantai")
    // collapse to one display name, so merge after cleaning.
    const parliamentMap = new Map();
    for (const row of result?.parliaments || []) {
      const name = cleanParliamentName(row.parlimen);
      const bucket = parliamentMap.get(name) || { parlimen: name, lanterns: 0, still_broken: 0, keeps_coming_back: 0, one_night: 0 };
      bucket.lanterns += row.lanterns;
      bucket.still_broken += row.still_broken;
      bucket.keeps_coming_back += row.keeps_coming_back;
      bucket.one_night += row.one_night;
      parliamentMap.set(name, bucket);
    }
    const parliaments = [...parliamentMap.values()]
      .filter((row) => row.still_broken + row.keeps_coming_back + row.one_night > 0)
      .sort((a, b) => (b.still_broken + b.keeps_coming_back) - (a.still_broken + a.keeps_coming_back) || a.parlimen.localeCompare(b.parlimen));

    return res.json({
      ...empty,
      summary: { ...empty.summary, ...(result?.summary || {}), ...flowTotals },
      nights_broken: result?.nights_broken || [],
      nightly_flow: nightlyFlow,
      problems: result?.problems || [],
      streets: (result?.streets || []).map((row) => ({ ...row, parlimen: cleanParliamentName(row.parlimen) })),
      parliaments,
    });
  } catch (e) {
    next(e);
  }
}

export async function nightEnergyPattern(req, res, next) {
  try {
    const dates = nightOperationTrendDates(req.query || {});

    // Same sequential-await problem as nightOperationTrend; see the note there.
    // The v2 frontend now derives this series from the trend response, but the
    // endpoint stays correct and bounded for any other caller.
    const ENERGY_PATTERN_CONCURRENCY = 6;
    const collected = new Array(dates.length).fill(null);
    for (let start = 0; start < dates.length; start += ENERGY_PATTERN_CONCURRENCY) {
      const slice = dates.slice(start, start + ENERGY_PATTERN_CONCURRENCY);
      const settled = await Promise.all(slice.map(async (date, offset) => {
        const stored = await getStoredNightSummary(date, { ...(req.query || {}), summary_only: 'true' });
        return {
          index: start + offset,
          row: stored ? {
            date,
            window: stored.window,
            total_night_kwh: stored.summary.total_night_kwh,
            avg_night_kwh: stored.summary.avg_night_kwh,
            reporting_lanterns: stored.summary.total_lanterns - stored.summary.missing_kwh_report,
            missing_kwh_report: stored.summary.missing_kwh_report,
            source: 'night_operation_lantern_daily',
          } : null,
        };
      }));
      settled.forEach(({ index, row }) => { collected[index] = row; });
    }
    const rows = collected.filter(Boolean);

    return res.json({
      filters: nightOperationFilters(req.query || {}),
      range: {
        from: dates[0] || null,
        to: dates[dates.length - 1] || null,
      },
      rows,
    });
  } catch (e) {
    next(e);
  }
}

export async function resolutionTime(req, res, next) {
  try {
    const { from, to } = nightOperationWindow(req.query || {});
    const filters = [];
    const replacements = { from, to };

    if (req.query?.severity) {
      filters.push('lower(coalesce(da.severity, :default_severity)) = :severity');
      replacements.severity = String(req.query.severity).trim().toLowerCase();
      replacements.default_severity = '';
    }
    if (req.query?.group_id) {
      filters.push("coalesce(da.group_id, '') = :group_id");
      replacements.group_id = String(req.query.group_id).trim();
    }
    if (req.query?.otbr_id) {
      filters.push("coalesce(da.otbr_id, da.parent_otbr_id, '') = :otbr_id");
      replacements.otbr_id = String(req.query.otbr_id).trim();
    }

    const whereSql = filters.length ? `AND ${filters.join(' AND ')}` : '';
    const rows = await sequelize.query(`
      SELECT
        coalesce(nullif(lower(da.severity), ''), 'info') AS priority,
        count(*)::int AS resolved_count,
        avg(extract(epoch from (da.resolved_at - coalesce(da.first_seen_at, da.created_at))) / 60)::float AS avg_resolution_minutes,
        percentile_cont(0.5) WITHIN GROUP (
          ORDER BY extract(epoch from (da.resolved_at - coalesce(da.first_seen_at, da.created_at))) / 60
        )::float AS median_resolution_minutes,
        max(extract(epoch from (da.resolved_at - coalesce(da.first_seen_at, da.created_at))) / 60)::float AS max_resolution_minutes
      FROM device_alerts da
      WHERE da.resolved_at IS NOT NULL
        AND da.resolved_at >= :from
        AND da.resolved_at <= :to
        ${whereSql}
      GROUP BY coalesce(nullif(lower(da.severity), ''), 'info')
      ORDER BY
        CASE coalesce(nullif(lower(da.severity), ''), 'info')
          WHEN 'critical' THEN 0
          WHEN 'high' THEN 1
          WHEN 'warning' THEN 2
          WHEN 'medium' THEN 3
          WHEN 'low' THEN 4
          ELSE 5
        END
    `, { replacements, type: QueryTypes.SELECT });

    return res.json({
      window: {
        from: from.toISOString(),
        to: to.toISOString(),
      },
      filters: nightOperationFilters(req.query || {}),
      rows: rows.map((row) => ({
        priority: row.priority,
        resolved_count: toNumber(row.resolved_count),
        avg_resolution_minutes: Number(toNumber(row.avg_resolution_minutes).toFixed(1)),
        median_resolution_minutes: Number(toNumber(row.median_resolution_minutes).toFixed(1)),
        max_resolution_minutes: Number(toNumber(row.max_resolution_minutes).toFixed(1)),
      })),
    });
  } catch (e) {
    next(e);
  }
}

export async function lanternReliability(req, res, next) {
  try {
    const window = nightOperationWindow(req.query || {});
    const dataset = await getNightOperationDataset(req.query || {}, window);
    const zoneMap = new Map();

    for (const { row, kwh } of dataset.rows) {
      const zone = row.parlimen || 'Unknown';
      const bucket = makeZoneBucket(zoneMap, zone, { parlimen: zone });
      const classification = classifyNightOperationRow(row, kwh);
      const statusKey = nightSummaryStatusKey(classification.status);
      bucket.total_lanterns = (bucket.total_lanterns || 0) + 1;
      bucket.normal = (bucket.normal || 0) + (classification.status === 'normal' ? 1 : 0);
      bucket.warning = (bucket.warning || 0) + (classification.status === 'warning' ? 1 : 0);
      bucket.critical = (bucket.critical || 0) + (classification.status === 'critical' ? 1 : 0);
      bucket.supply_fault = (bucket.supply_fault || 0) + (classification.status === 'supply_fault' ? 1 : 0);
      bucket.sensor_fault = (bucket.sensor_fault || 0) + (classification.status === 'sensor_fault' ? 1 : 0);
      bucket.node_fault = (bucket.node_fault || 0) + (classification.status === 'node_fault' ? 1 : 0);
      bucket.lantern_faults = (bucket.lantern_faults || 0) + (statusKey === 'lantern_faults' ? 1 : 0);
      bucket.fault = (bucket.fault || 0) + (isNightFaultStatus(classification.status) ? 1 : 0);
      bucket.no_data = (bucket.no_data || 0) + (classification.status === 'no_data' ? 1 : 0);
      bucket.missing_heartbeat = (bucket.missing_heartbeat || 0) + (classification.missingHeartbeat ? 1 : 0);
    }

    const rows = [...zoneMap.values()].map((row) => {
      const total = toNumber(row.total_lanterns);
      const reliable = toNumber(row.normal);
      return {
        zone: row.zone,
        parlimen: row.parlimen,
        total_lanterns: total,
        normal: reliable,
        warning: toNumber(row.warning),
        fault: toNumber(row.fault),
        no_data: toNumber(row.no_data),
        missing_heartbeat: toNumber(row.missing_heartbeat),
        reliability_pct: total > 0 ? Number(((reliable / total) * 100).toFixed(1)) : 0,
        heartbeat_reporting_rate_pct: total > 0
          ? Number((((total - toNumber(row.missing_heartbeat)) / total) * 100).toFixed(1))
          : 0,
      };
    }).sort((a, b) => a.reliability_pct - b.reliability_pct || b.total_lanterns - a.total_lanterns);

    return res.json({
      window: {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      },
      filters: nightOperationFilters(req.query || {}),
      rows,
    });
  } catch (e) {
    next(e);
  }
}

export async function nightOperationInsights(req, res, next) {
  try {
    const window = nightOperationWindow(req.query || {});
    const dataset = await getNightOperationDataset(req.query || {}, window);
    const summary = summarizeNightOperationDataset(dataset);
    const zoneRows = [];
    const zoneMap = new Map();

    for (const warning of dataset.warnings) {
      const bucket = makeZoneBucket(zoneMap, warning.zone || warning.group_id || 'Unknown', {
        parlimen: warning.zone || 'Unknown',
      });
      bucket.warning_count += 1;
      bucket.warning_types[warning.warning_type] = (bucket.warning_types[warning.warning_type] || 0) + 1;
    }

    for (const row of zoneMap.values()) {
      zoneRows.push({
        zone: row.zone,
        warning_count: row.warning_count,
        top_warning_type: topWarningType(row.warning_types),
      });
    }
    zoneRows.sort((a, b) => b.warning_count - a.warning_count || a.zone.localeCompare(b.zone));

    const recommendations = [];
    if (summary.missing_heartbeat > 0) {
      recommendations.push({
        priority: 'high',
        category: 'reporting',
        title: 'Investigate missing heartbeat reporting',
        metric: summary.missing_heartbeat,
        detail: `${summary.missing_heartbeat} lanterns did not report heartbeat during the night window.`,
      });
    }
    if (summary.missing_kwh_report > 0) {
      recommendations.push({
        priority: 'medium',
        category: 'energy_reporting',
        title: 'Follow up missing kWh reports',
        metric: summary.missing_kwh_report,
        detail: `${summary.missing_kwh_report} lanterns are missing evening or morning cumulative kWh reports.`,
      });
    }
    if (zoneRows[0]?.warning_count > 0) {
      recommendations.push({
        priority: 'medium',
        category: 'zone_focus',
        title: 'Prioritize highest-warning zone',
        metric: zoneRows[0].warning_count,
        detail: `${zoneRows[0].zone} has the highest warning count for this night window.`,
      });
    }
    if (summary.operation_compliance_pct < 95 && summary.total_lanterns > 0) {
      recommendations.push({
        priority: 'high',
        category: 'operation_compliance',
        title: 'Review non-compliant lantern operations',
        metric: summary.operation_compliance_pct,
        detail: `Night operation compliance is ${summary.operation_compliance_pct}%.`,
      });
    }

    return res.json({
      window: {
        from: window.from.toISOString(),
        to: window.to.toISOString(),
      },
      filters: nightOperationFilters(req.query || {}),
      summary,
      top_zones: zoneRows.slice(0, 5),
      recommendations,
    });
  } catch (e) {
    next(e);
  }
}


async function getEnergyTrend(req, from, to, range) {
  const query = req.query || {};
  const replacements = {
    from,
    to,
  };
  const filters = ['k.ts IS NOT NULL'];
  const targetClass = normalizeTargetClass(query.node_class);
  const bucketExpr = range === 'today'
    ? `date_trunc('hour', ts AT TIME ZONE '${MY_TIMEZONE}')`
    : `date_trunc('day', ts AT TIME ZONE '${MY_TIMEZONE}')`;
  const bucketLabel = range === 'today'
    ? "to_char(bucket, 'HH24:00')"
    : "to_char(bucket, 'YYYY-MM-DD')";

  const validGroupSql = (expr) => `
    CASE
      WHEN ${expr} IS NOT NULL
       AND btrim(${expr}) <> ''
       AND upper(btrim(${expr})) NOT IN ('0', '-', 'N/A', 'NULL')
      THEN btrim(${expr})
    END
  `;

  const resolvedGroupSql = `coalesce(
    ${validGroupSql('d.group_id')},
    ${validGroupSql('k.group_id')},
    ${validGroupSql('o_self.group_id')},
    ${validGroupSql('o_parent.group_id')}
  )`;

  const resolvedParlimenSql = "coalesce(o_parent.parlimen, o_self.parlimen, '')";
  const resolvedNodeClassSql = `CASE
    WHEN lower(coalesce(k.node_class, '')) IN ('node-otbr', 'otbr') THEN 'node-otbr'
    WHEN lower(coalesce(k.node_class, '')) IN ('node-ftd', 'ftd') THEN 'node-ftd'
    WHEN o_self.otbr_type = 'NODE_OTBR' THEN 'node-otbr'
    ELSE 'node-ftd'
  END`;

  const parlimen = normalizeParlimenFilter(query.parlimen);
  if (parlimen) {
    filters.push(`${normalizedParlimenSql(resolvedParlimenSql)} = :parlimen`);
    replacements.parlimen = parlimen;
  }

  if (query.group_id) {
    filters.push(`coalesce(${resolvedGroupSql}, '') = :group_id`);
    replacements.group_id = String(query.group_id).trim();
  }

  if (query.otbr_id) {
    filters.push("coalesce(k.otbr_id, d.otbr_id, o_self.otbr_id, '') = :otbr_id");
    replacements.otbr_id = String(query.otbr_id).trim();
  }

  if (targetClass !== 'all') {
    filters.push(`${resolvedNodeClassSql} = :node_class`);
    replacements.node_class = targetClass;
  }

  if (query.q) {
    filters.push(`(
      upper(coalesce(k.lantern_id, d.lantern_id, o_self.lantern_id, '')) LIKE :q OR
      upper(coalesce(k.eui64, k.node_id, d.eui64, d.node_id, o_self.eui64, o_self.otbr_id, '')) LIKE :q OR
      upper(coalesce(k.otbr_id, d.otbr_id, o_self.otbr_id, '')) LIKE :q
    )`);
    replacements.q = `%${String(query.q).trim().toUpperCase()}%`;
  }

  return sequelize.query(`
    WITH all_readings AS (
      SELECT
        k.*,
        coalesce(
          nullif(btrim(coalesce(k.lantern_id, d.lantern_id, o_self.lantern_id)), ''),
          nullif(btrim(coalesce(k.eui64, d.eui64, o_self.eui64)), ''),
          nullif(btrim(coalesce(k.node_id, d.node_id, o_self.otbr_id)), ''),
          nullif(btrim(coalesce(k.otbr_id, d.otbr_id, o_self.otbr_id)), '')
        ) AS identity_key
      FROM kwh_reports k
      LEFT JOIN devices d
        ON (
          upper(d.eui64) = upper(coalesce(k.eui64, k.node_id, ''))
          OR upper(d.node_id) = upper(coalesce(k.node_id, k.eui64, ''))
        )
      LEFT JOIN otbrs o_parent
        ON o_parent.otbr_id = coalesce(k.otbr_id, d.otbr_id)
      LEFT JOIN otbrs o_self
        ON (
          upper(o_self.eui64) = upper(coalesce(k.eui64, k.node_id, ''))
          OR upper(o_self.otbr_id) = upper(coalesce(k.eui64, k.node_id, ''))
        )
      WHERE ${filters.join(' AND ')}
    ),
    readings_in_range AS (
      SELECT
        ${bucketExpr} AS bucket,
        *
      FROM all_readings
      WHERE (:from IS NULL OR ts >= :from)
        AND (:to IS NULL OR ts <= :to)
    ),
    bucketed_raw AS (
      SELECT
        r.bucket,
        r.identity_key,
        (array_agg(r.kwh_total ORDER BY r.ts DESC))[1] AS latest_bucket_kwh,
        (array_agg(r.kwh_total ORDER BY r.ts ASC))[1] AS first_bucket_kwh,
        min(r.ts) AS bucket_first_ts,
        max(r.ts) AS bucket_last_ts
      FROM readings_in_range r
      WHERE r.identity_key IS NOT NULL
      GROUP BY r.bucket, r.identity_key
    ),
    bucketed AS (
      SELECT
        b.*,
        previous.kwh_total AS previous_kwh,
        greatest(
          coalesce(b.latest_bucket_kwh, 0) - coalesce(previous.kwh_total, b.first_bucket_kwh, b.latest_bucket_kwh, 0),
          0
        )::float AS kwh
      FROM bucketed_raw b
      LEFT JOIN LATERAL (
        SELECT ar.kwh_total
        FROM all_readings ar
        WHERE ar.identity_key = b.identity_key
          AND ar.ts < b.bucket_first_ts
        ORDER BY ar.ts DESC
        LIMIT 1
      ) previous ON true
    )
    SELECT ${bucketLabel} AS label, coalesce(sum(kwh), 0)::float AS kwh
    FROM bucketed
    GROUP BY bucket
    ORDER BY bucket ASC
  `, { replacements, type: QueryTypes.SELECT });
}

export async function dashboardSummary(req, res, next) {
  try {
    const { from, to, range } = dashboardDateRange(req.query);
    const { whereSql, replacements: nodeReplacements } = makeAnalyticsNodeFilter(req.query);

    const [nodeRows, kwhRows, kwhSummary, trendRows] = await Promise.all([
      sequelize.query(`${ANALYTICS_NODES_CTE}
        SELECT *
        FROM classified
        ${whereSql}
      `, { replacements: nodeReplacements, type: QueryTypes.SELECT }),
      getKwhByParlimen(req.query, from, to),
      getKwhGlobalSummary(req.query, from, to),
      getEnergyTrend(req, from, to, range),
    ]);

    const kwhByParlimen = new Map(
      kwhRows.map((row) => [normalizeParlimenFilter(row.parlimen), {
        kwh: toNumber(row.kwh),
        period_kwh: toNumber(row.period_kwh ?? row.kwh),
        night_kwh: toNumber(row.night_kwh),
        missing_reports: toNumber(row.missing_reports),
        zero_usage_count: toNumber(row.zero_usage_count),
        abnormal_usage_count: toNumber(row.abnormal_usage_count),
      }]),
    );

    const totals = {
      total_lanterns: nodeRows.length,
      lantern_on: 0,
      lantern_off: 0,
      faulty: 0,
      power_cut_events: 0,
      lantern_late_on: 0,
      lantern_blackout: 0,
      today_kwh: 0,
      period_kwh: 0,
      night_kwh: 0,
      missing_reports: 0,
      zero_usage_count: 0,
      abnormal_usage_count: 0,
    };

    const parliamentMap = new Map();

    const referenceDate = new Date();
    const enrichedNodeRows = [];

    for (const row of nodeRows) {
      const hasData = row.has_lantern_data === true;
      const powerCut = toBoolean(row.is_powercut) === true;
      const faulty = toBoolean(row.is_faulty) === true;
      const operationWindow = isLanternOperationWindow(referenceDate);
      const expectedOn = hasData && isExpectedLanternOn(row, referenceDate);
      const actualOn = hasData && isActualLanternOn(row);
      const lateOn = hasData && expectedOn && !actualOn && !powerCut && !faulty;
      const blackout = hasData && operationWindow && expectedOn && !actualOn && powerCut;
      const on = hasData && !faulty && !powerCut && actualOn;
      const off = hasData && !faulty && !powerCut && !actualOn && !lateOn;
      const parliament = String(row.parlimen || 'Unknown').trim() || 'Unknown';
      let issueStatus = null;

      if (faulty) issueStatus = 'faulty';
      else if (blackout) issueStatus = 'blackout';
      else if (lateOn) issueStatus = 'late_on';
      else if (powerCut) issueStatus = 'power_cut';

      const enrichedRow = {
        ...row,
        expected_lantern_on: expectedOn,
        actual_lantern_on: actualOn,
        lantern_late_on: lateOn,
        lantern_blackout: blackout,
        issue_status: issueStatus,
      };
      enrichedNodeRows.push(enrichedRow);

      totals.power_cut_events += powerCut ? 1 : 0;
      totals.faulty += faulty ? 1 : 0;
      totals.lantern_late_on += lateOn ? 1 : 0;
      totals.lantern_blackout += blackout ? 1 : 0;
      totals.lantern_on += on ? 1 : 0;
      totals.lantern_off += off ? 1 : 0;

      if (!parliamentMap.has(parliament)) {
        parliamentMap.set(parliament, {
          parlimen: parliament,
          total: 0,
          lantern_on: 0,
          lantern_off: 0,
          faulty: 0,
          power_cut_events: 0,
          lantern_late_on: 0,
          lantern_blackout: 0,
          kwh: 0,
          period_kwh: 0,
          night_kwh: 0,
          missing_reports: 0,
          zero_usage_count: 0,
          abnormal_usage_count: 0,
        });
      }

      const bucket = parliamentMap.get(parliament);
      bucket.total += 1;
      bucket.lantern_on += on ? 1 : 0;
      bucket.lantern_off += off ? 1 : 0;
      bucket.faulty += faulty ? 1 : 0;
      bucket.power_cut_events += powerCut ? 1 : 0;
      bucket.lantern_late_on += lateOn ? 1 : 0;
      bucket.lantern_blackout += blackout ? 1 : 0;
    }

    for (const [parliament, row] of parliamentMap.entries()) {
      const kwhStats = kwhByParlimen.get(normalizeParlimenFilter(parliament)) || {
        kwh: 0,
        period_kwh: 0,
        night_kwh: 0,
        missing_reports: 0,
        zero_usage_count: 0,
        abnormal_usage_count: 0,
      };
      row.kwh = kwhStats.kwh;
      row.period_kwh = kwhStats.period_kwh ?? kwhStats.kwh;
      row.night_kwh = kwhStats.night_kwh;
      row.missing_reports = kwhStats.missing_reports;
      row.zero_usage_count = kwhStats.zero_usage_count;
      row.abnormal_usage_count = kwhStats.abnormal_usage_count;
      totals.period_kwh += row.period_kwh;
      totals.night_kwh += row.night_kwh;
      totals.missing_reports += row.missing_reports;
      totals.zero_usage_count += row.zero_usage_count;
      totals.abnormal_usage_count += row.abnormal_usage_count;
    }

    totals.today_kwh = totals.period_kwh;
    // Keep dashboard-level energy KPIs aligned with the kWh grouped summary.
    // Parliament totals above are retained for area table breakdown.
    totals.period_kwh = kwhSummary.period_energy;
    totals.today_kwh = kwhSummary.period_energy;
    totals.night_kwh = kwhSummary.night_energy;
    totals.missing_reports = kwhSummary.incomplete_reports;
    totals.zero_usage_count = kwhSummary.zero_usage_count;
    totals.abnormal_usage_count = kwhSummary.abnormal_usage_count;

    const faultList = enrichedNodeRows
      .filter((row) => row.issue_status)
      .slice(0, 30)
      .map((row) => ({
        lantern_id: row.lantern_id || row.node_id || row.eui64 || '-',
        eui64: row.eui64 || '',
        parlimen: row.parlimen || '',
        group_id: row.group_id || '',
        otbr_id: row.otbr_id || '',
        node_class: row.node_class || '',
        status: row.issue_status,
        detail: issueDetailFor(row),
        vrms: row.vrms,
        irms: row.irms,
        pwr: row.pwr,
        pf: row.pf,
        brightness: row.brightness,
        latest_update_at: row.ts_ms ? new Date(Number(row.ts_ms)).toISOString() : row.reported_time,
      }));

    const parliamentStats = normalizeSummaryRows([...parliamentMap.values()])
      .sort((a, b) => a.parlimen.localeCompare(b.parlimen));

    res.json({
      kpis: totals,
      energy_trend: trendRows.map((row) => ({
        label: row.label,
        kwh: toNumber(row.kwh),
      })),
      fault_list: faultList,
      energy_by_parlimen: parliamentStats.map((row) => ({
        zone: row.parlimen,
        parlimen: row.parlimen,
        kwh: row.kwh,
        period_kwh: row.period_kwh,
        night_kwh: row.night_kwh,
        total: row.total,
        faulty: row.faulty,
        power_cut_events: row.power_cut_events,
        lantern_late_on: row.lantern_late_on,
        lantern_blackout: row.lantern_blackout,
        missing_reports: row.missing_reports,
        zero_usage_count: row.zero_usage_count,
        abnormal_usage_count: row.abnormal_usage_count,
      })),
      power_summary: {
        highest_usage: kwhSummary.highest_usage,
        total_energy: kwhSummary.total_energy,
        period_energy: kwhSummary.period_energy,
        night_energy: kwhSummary.night_energy,
        reporting_nodes: kwhSummary.reporting_nodes,
        incomplete_reports: kwhSummary.incomplete_reports,
        zero_usage_count: kwhSummary.zero_usage_count,
        abnormal_usage_count: kwhSummary.abnormal_usage_count,
      },
      parliament_stats: parliamentStats,
    });
  } catch (e) {
    next(e);
  }
}

function addOperationBreakdown(map, key, patch) {
  const name = String(key || 'Unknown').trim() || 'Unknown';
  if (!map.has(name)) {
    map.set(name, {
      name,
      total_lanterns: 0,
      lantern_on: 0,
      lantern_off: 0,
      faulty: 0,
      low_power: 0,
      high_power: 0,
      expected_on_but_off: 0,
      power_cut: 0,
      consumed_kwh: 0,
      consumption_accumulator_kwh: 0,
      expected_kwh: 0,
      saved_kwh: 0,
      saving_pct: 0,
    });
  }

  const row = map.get(name);
  Object.entries(patch).forEach(([field, value]) => {
    row[field] = toNumber(row[field]) + toNumber(value);
  });
}

function finalizeOperationBreakdown(rows = []) {
  return rows.map((row) => {
    const expected = toNumber(row.expected_kwh);
    const saved = toNumber(row.saved_kwh);
    return {
      ...row,
      saving_pct: expected > 0 ? Number(((saved / expected) * 100).toFixed(1)) : 0,
      consumed_kwh: Number(toNumber(row.consumed_kwh).toFixed(3)),
      consumption_accumulator_kwh: Number(toNumber(row.consumption_accumulator_kwh).toFixed(3)),
      avg_consumption_accumulator_kwh: toNumber(row.total_lanterns) > 0
        ? Number((toNumber(row.consumption_accumulator_kwh) / toNumber(row.total_lanterns)).toFixed(3))
        : 0,
      expected_kwh: Number(expected.toFixed(3)),
      saved_kwh: Number(saved.toFixed(3)),
    };
  });
}

export async function lanternOperations(req, res, next) {
  try {
    const { from, to, range } = dashboardDateRange(req.query);
    const accumulator = accumulatorWindow(req.query || {});
    const { whereSql, replacements: nodeReplacements } = makeLanternOperationNodeFilter(req.query);
    const page = clampInt(req.query.page, 1, 1, 100000);
    const limit = clampInt(req.query.limit, 50, 1, 500);

    const [nodeRows, kwhRows, accumulatorRows] = await Promise.all([
      sequelize.query(`${ANALYTICS_NODES_CTE}
        SELECT
          c.*,
          lp_node.profiles AS node_profiles,
          lp_node.active_profile AS node_active_profile,
          lp_group.profiles AS group_profiles,
          lp_group.active_profile AS group_active_profile
        FROM classified c
        LEFT JOIN lantern_profiles lp_node
          ON (
            upper(lp_node.lantern_id) = upper(coalesce(c.lantern_id, ''))
            OR upper(lp_node.eui64) = upper(coalesce(c.eui64, c.node_id, ''))
          )
        LEFT JOIN lantern_profiles lp_group
          ON upper(lp_group.lantern_id) = upper(concat('__GROUP__:', coalesce(c.group_id, '')))
        ${whereSql}
      `, { replacements: nodeReplacements, type: QueryTypes.SELECT }),
      (async () => {
        const { baseCte, replacements } = makeKwhQueryParts(req.query, { from, to });
        return sequelize.query(`${baseCte}
          SELECT
            identity_key,
            lantern_id,
            eui64,
            node_id,
            otbr_id,
            parlimen,
            group_id,
            node_class,
            total_kwh,
            period_kwh,
            night_kwh,
            latest_update_at
          FROM grouped
        `, { replacements, type: QueryTypes.SELECT });
      })(),
      (async () => {
        const { baseCte, replacements } = makeKwhQueryParts(req.query, {
          from: accumulator.from,
          to: accumulator.to,
        });
        return sequelize.query(`${baseCte}
          SELECT
            identity_key,
            lantern_id,
            eui64,
            node_id,
            otbr_id,
            period_kwh,
            night_kwh
          FROM grouped
        `, { replacements, type: QueryTypes.SELECT });
      })(),
    ]);

    const kwhByKey = new Map();
    for (const row of kwhRows) {
      const keys = [
        row.lantern_id,
        row.identity_key,
        row.eui64,
        row.node_id,
        row.otbr_id,
      ].map((value) => normalizeText(value)).filter(Boolean);
      keys.forEach((key) => kwhByKey.set(key, row));
    }
    const accumulatorByKey = mapKwhRowsByIdentity(accumulatorRows);

    const referenceDate = new Date();
    const periodHours = hoursBetween(from, to);
    const periodDays = periodHours > 0 ? periodHours / 24 : 1;
    const defaultDailyOnHours = EXPECTED_ON_START_HOUR === EXPECTED_ON_END_HOUR
      ? 24
      : ((EXPECTED_ON_END_HOUR - EXPECTED_ON_START_HOUR + 24) % 24 || 24);

    const totals = {
      total_lanterns: 0,
      lantern_on: 0,
      lantern_off: 0,
      faulty: 0,
      low_power: 0,
      high_power: 0,
      expected_on_but_off: 0,
      power_cut: 0,
      consumed_kwh: 0,
      consumption_accumulator_kwh: 0,
      avg_consumption_accumulator_kwh: 0,
      expected_kwh: 0,
      saved_kwh: 0,
      saving_pct: 0,
    };
    const parlimenMap = new Map();
    const groupMap = new Map();

    const rows = nodeRows.map((row) => {
      const kwh = [
        row.lantern_id,
        row.identity_key,
        row.eui64,
        row.node_id,
        row.otbr_id,
      ].map((value) => kwhByKey.get(normalizeText(value))).find(Boolean) || {};
      const accumulatorKwh = [
        row.lantern_id,
        row.identity_key,
        row.eui64,
        row.node_id,
        row.otbr_id,
      ].map((value) => accumulatorByKey.get(normalizeText(value))).find(Boolean) || {};

      const profileSource = profileArray(row.node_profiles).length ? 'lantern'
        : (profileArray(row.group_profiles).length ? 'group' : 'fallback');
      const activeProfile = row.node_active_profile ?? row.auto_profile ?? row.group_active_profile ?? 0;
      const profile = findProfile(
        profileSource === 'lantern' ? row.node_profiles : row.group_profiles,
        activeProfile,
      );

      const expectedNow = profileExpectedForNow(profile, referenceDate);
      const expectedOn = profile ? expectedNow.expectedOn : isExpectedLanternOn(row, referenceDate);
      const expectedDim = expectedNow.dim || (expectedOn ? 100 : 0);
      const lanternRatedPowerW = ratedPowerWatts(row.rated_power_w);
      const expectedPowerW = expectedOn ? lanternRatedPowerW * (expectedDim / 100) : 0;
      const actualPowerW = toNumber(row.pwr ?? row.power);
      const powerDeltaW = actualPowerW - expectedPowerW;
      const actualOn = isActualLanternOn(row);
      const powerCut = toBoolean(row.is_powercut) === true;
      const faulty = toBoolean(row.is_faulty) === true;
      const lowPower = expectedOn && actualOn && !faulty && !powerCut && expectedPowerW > 0
        && actualPowerW < (expectedPowerW * LOW_POWER_RATIO);
      const highPower = expectedOn && actualOn && !faulty && !powerCut && expectedPowerW > 0
        && actualPowerW > (expectedPowerW * HIGH_POWER_RATIO);
      const expectedOnButOff = expectedOn && !actualOn && !faulty && !powerCut;
      const lanternOn = actualOn && !faulty && !powerCut;
      const lanternOff = !actualOn && !faulty && !powerCut;

      const dailyOnHours = profile
        ? profileSegments(profile).reduce((sum, segment) => sum + segment.durationMinutes, 0) / 60
        : defaultDailyOnHours;
      const averageDim = profile ? profileAverageDim(profile) : 100;
      const expectedKwh = Math.max(
        0,
        (lanternRatedPowerW * (averageDim / 100) * dailyOnHours * periodDays) / 1000,
      );
      const consumedKwh = toNumber(kwh.period_kwh);
      const consumptionAccumulatorKwh = accumulator.period === 'night'
        ? toNumber(accumulatorKwh.night_kwh)
        : toNumber(accumulatorKwh.period_kwh);
      const savedKwh = Math.max(0, expectedKwh - consumedKwh);
      const status = faulty
        ? 'faulty'
        : (powerCut ? 'power_cut' : (lanternOn ? 'on' : (expectedOnButOff ? 'expected_on_but_off' : 'off')));
      const powerBand = lowPower ? 'low_power' : (highPower ? 'high_power' : 'normal');

      const patch = {
        total_lanterns: 1,
        lantern_on: lanternOn ? 1 : 0,
        lantern_off: lanternOff ? 1 : 0,
        faulty: faulty ? 1 : 0,
        low_power: lowPower ? 1 : 0,
        high_power: highPower ? 1 : 0,
        expected_on_but_off: expectedOnButOff ? 1 : 0,
        power_cut: powerCut ? 1 : 0,
        consumed_kwh: consumedKwh,
        consumption_accumulator_kwh: consumptionAccumulatorKwh,
        expected_kwh: expectedKwh,
        saved_kwh: savedKwh,
      };

      Object.entries(patch).forEach(([field, value]) => {
        totals[field] = toNumber(totals[field]) + toNumber(value);
      });
      addOperationBreakdown(parlimenMap, row.parlimen || 'Unknown', patch);
      addOperationBreakdown(groupMap, row.group_id || 'Ungrouped', patch);

      return {
        lantern_id: row.lantern_id || row.node_id || row.eui64 || '-',
        eui64: row.eui64 || '',
        node_id: row.node_id || '',
        otbr_id: row.otbr_id || '',
        parlimen: row.parlimen || 'Unknown',
        group_id: row.group_id || '',
        node_class: row.node_class || '',
        status,
        power_band: powerBand,
        rated_power_w: Number(lanternRatedPowerW.toFixed(2)),
        actual_power_w: Number(actualPowerW.toFixed(2)),
        expected_power_w: Number(expectedPowerW.toFixed(2)),
        power_delta_w: Number(powerDeltaW.toFixed(2)),
        expected_dim: Number(expectedDim.toFixed(1)),
        active_profile: activeProfile,
        profile_source: profileSource,
        consumed_kwh: Number(consumedKwh.toFixed(3)),
        consumption_accumulator_kwh: Number(consumptionAccumulatorKwh.toFixed(3)),
        accumulator_period: accumulator.period,
        expected_kwh: Number(expectedKwh.toFixed(3)),
        saved_kwh: Number(savedKwh.toFixed(3)),
        saving_pct: expectedKwh > 0 ? Number(((savedKwh / expectedKwh) * 100).toFixed(1)) : 0,
        latest_update_at: row.ts_ms ? new Date(Number(row.ts_ms)).toISOString() : row.reported_time,
      };
    });

    totals.consumed_kwh = Number(toNumber(totals.consumed_kwh).toFixed(3));
    totals.consumption_accumulator_kwh = Number(toNumber(totals.consumption_accumulator_kwh).toFixed(3));
    totals.avg_consumption_accumulator_kwh = totals.total_lanterns > 0
      ? Number((totals.consumption_accumulator_kwh / totals.total_lanterns).toFixed(3))
      : 0;
    totals.expected_kwh = Number(toNumber(totals.expected_kwh).toFixed(3));
    totals.saved_kwh = Number(toNumber(totals.saved_kwh).toFixed(3));
    totals.saving_pct = totals.expected_kwh > 0
      ? Number(((totals.saved_kwh / totals.expected_kwh) * 100).toFixed(1))
      : 0;

    const sortedRows = rows.sort((a, b) => {
      const severity = {
        faulty: 5,
        power_cut: 4,
        expected_on_but_off: 3,
        low_power: 2,
        high_power: 2,
        on: 1,
        off: 0,
      };
      const av = Math.max(severity[a.status] || 0, severity[a.power_band] || 0);
      const bv = Math.max(severity[b.status] || 0, severity[b.power_band] || 0);
      if (av !== bv) return bv - av;
      return String(a.lantern_id).localeCompare(String(b.lantern_id));
    });

    res.json({
      range,
      from,
      to,
      accumulator_period: accumulator.period,
      accumulator_window: {
        from: accumulator.from.toISOString(),
        to: accumulator.to.toISOString(),
      },
      page,
      limit,
      total: sortedRows.length,
      thresholds: {
        rated_power_w: LANTERN_RATED_POWER_WATTS,
        low_power_ratio: LOW_POWER_RATIO,
        high_power_ratio: HIGH_POWER_RATIO,
      },
      kpis: totals,
      parlimen_breakdown: finalizeOperationBreakdown([...parlimenMap.values()])
        .sort((a, b) => b.consumption_accumulator_kwh - a.consumption_accumulator_kwh),
      group_breakdown: finalizeOperationBreakdown([...groupMap.values()])
        .sort((a, b) => b.consumption_accumulator_kwh - a.consumption_accumulator_kwh),
      rows: sortedRows.slice((page - 1) * limit, page * limit),
    });
  } catch (e) {
    next(e);
  }
}

function projectionBucketMinutes(query = {}, from, to) {
  const explicit = clampInt(query.bucket_minutes, 0, 0, 1440);
  if (explicit > 0) return explicit;

  const hours = hoursBetween(from, to);
  if (hours <= 72) return 60;
  if (hours <= 24 * 14) return 180;
  return 1440;
}

function bucketStartMs(timestampMs, startMs, bucketMs) {
  if (!Number.isFinite(timestampMs)) return null;
  return startMs + Math.floor((timestampMs - startMs) / bucketMs) * bucketMs;
}

export async function groupPowerProjection(req, res, next) {
  try {
    const groupId = String(req.query.group_id || '').trim();
    if (!groupId) return res.status(400).json({ error: 'group_id is required' });

    const { from, to, range } = dashboardDateRange(req.query);
    if (!(from instanceof Date) || !(to instanceof Date) || to <= from) {
      return res.status(400).json({ error: 'Valid from/to date range is required' });
    }

    const bucketMinutes = projectionBucketMinutes(req.query, from, to);
    const bucketMs = bucketMinutes * 60 * 1000;
    const startMs = from.getTime();
    const endMs = to.getTime();
    const bucketCount = Math.max(1, Math.ceil((endMs - startMs) / bucketMs));
    const buckets = new Map();

    for (let index = 0; index < bucketCount; index += 1) {
      const ms = startMs + index * bucketMs;
      buckets.set(ms, {
        bucket_start: new Date(ms).toISOString(),
        bucket_end: new Date(Math.min(ms + bucketMs, endMs)).toISOString(),
        actual_power_w: 0,
        expected_power_w: 0,
        difference_w: 0,
        reporting_lanterns: 0,
        missing_rating_count: 0,
      });
    }

    const rows = await sequelize.query(
      `
        SELECT
          coalesce(
            nullif(btrim(coalesce(d.lantern_id, od.lantern_id)), ''),
            nullif(btrim(coalesce(d.eui64, od.eui64)), ''),
            nullif(btrim(coalesce(d.node_id, od.eui64, h.node_id)), '')
          ) AS identity_key,
          coalesce(d.lantern_id, od.lantern_id, h.node_id) AS lantern_id,
          coalesce(d.eui64, od.eui64, h.node_id) AS eui64,
          coalesce(d.node_id, od.eui64, h.node_id) AS node_id,
          coalesce(h.otbr_id, d.otbr_id, od.otbr_id) AS otbr_id,
          coalesce(d.group_id, od.group_id, '') AS group_id,
          h.pwr,
          h.created_at AS reported_time,
          h.auto_profile,
          ia.rated_power_w,
          lp_node.profiles AS node_profiles,
          lp_node.active_profile AS node_active_profile,
          lp_group.profiles AS group_profiles,
          lp_group.active_profile AS group_active_profile
        FROM heartbeats h
        LEFT JOIN devices d
          ON upper(d.node_id) = upper(h.node_id)
          OR upper(d.eui64) = upper(h.node_id)
        LEFT JOIN otbrs od
          ON upper(od.eui64) = upper(h.node_id)
          OR upper(od.otbr_id) = upper(h.node_id)
        LEFT JOIN LATERAL (
          SELECT rated_power_w
          FROM inventory_assets ia
          WHERE ia.asset_type = 'lantern'
            AND ia.status = 'installed'
            AND (
              upper(ia.lantern_id) = upper(coalesce(d.lantern_id, od.lantern_id, ''))
              OR upper(ia.eui64) = upper(coalesce(d.eui64, od.eui64, ''))
            )
          ORDER BY ia."updatedAt" DESC NULLS LAST, ia.id DESC
          LIMIT 1
        ) ia ON true
        LEFT JOIN lantern_profiles lp_node
          ON (
            upper(lp_node.lantern_id) = upper(coalesce(d.lantern_id, od.lantern_id, ''))
            OR upper(lp_node.eui64) = upper(coalesce(d.eui64, od.eui64, h.node_id, ''))
          )
        LEFT JOIN lantern_profiles lp_group
          ON upper(lp_group.lantern_id) = upper(concat('__GROUP__:', coalesce(d.group_id, od.group_id, '')))
        WHERE h.created_at >= :from
          AND h.created_at <= :to
          AND coalesce(d.group_id, od.group_id, '') = :group_id
          AND coalesce(
            nullif(btrim(coalesce(d.lantern_id, od.lantern_id)), ''),
            nullif(btrim(coalesce(d.eui64, od.eui64)), ''),
            nullif(btrim(coalesce(d.node_id, od.eui64, h.node_id)), '')
          ) IS NOT NULL
        ORDER BY h.created_at ASC
      `,
      {
        replacements: { from, to, group_id: groupId },
        type: QueryTypes.SELECT,
      },
    );

    const identityBuckets = new Map();
    for (const row of rows) {
      const rowDate = parseDateTime(row.reported_time);
      const rowMs = rowDate?.getTime();
      if (!Number.isFinite(rowMs) || rowMs < startMs || rowMs > endMs) continue;

      const start = bucketStartMs(rowMs, startMs, bucketMs);
      if (start === null || !buckets.has(start)) continue;

      const identity = normalizeText(row.identity_key || row.lantern_id || row.eui64 || row.node_id);
      if (!identity) continue;
      const key = `${start}:${identity}`;

      if (!identityBuckets.has(key)) {
        const profileSource = profileArray(row.node_profiles).length ? 'lantern'
          : (profileArray(row.group_profiles).length ? 'group' : 'fallback');
        const activeProfile = row.node_active_profile ?? row.auto_profile ?? row.group_active_profile ?? 0;
        const profile = findProfile(
          profileSource === 'lantern' ? row.node_profiles : row.group_profiles,
          activeProfile,
        );
        const referenceDate = new Date(start + Math.floor(bucketMs / 2));
        const expectedNow = profileExpectedForNow(profile, referenceDate);
        const expectedOn = profile ? expectedNow.expectedOn : isExpectedLanternOn(row, referenceDate);
        const expectedDim = expectedNow.dim || (expectedOn ? 100 : 0);
        const lanternRatedPowerW = ratedPowerWatts(row.rated_power_w);

        identityBuckets.set(key, {
          bucketStart: start,
          pwrSum: 0,
          pwrCount: 0,
          expectedPowerW: expectedOn ? lanternRatedPowerW * (expectedDim / 100) : 0,
          missingRating: !(Number.isFinite(Number(row.rated_power_w)) && Number(row.rated_power_w) > 0),
        });
      }

      const item = identityBuckets.get(key);
      const actualPower = Number(row.pwr);
      if (Number.isFinite(actualPower)) {
        item.pwrSum += actualPower;
        item.pwrCount += 1;
      }
    }

    for (const item of identityBuckets.values()) {
      const bucket = buckets.get(item.bucketStart);
      if (!bucket) continue;
      bucket.reporting_lanterns += 1;
      bucket.expected_power_w += item.expectedPowerW;
      bucket.actual_power_w += item.pwrCount > 0 ? item.pwrSum / item.pwrCount : 0;
      bucket.missing_rating_count += item.missingRating ? 1 : 0;
    }

    const outputRows = [...buckets.values()].map((bucket) => {
      const actual = toNumber(bucket.actual_power_w);
      const expected = toNumber(bucket.expected_power_w);
      return {
        ...bucket,
        actual_power_w: Number(actual.toFixed(2)),
        expected_power_w: Number(expected.toFixed(2)),
        difference_w: Number((actual - expected).toFixed(2)),
      };
    });

    res.json({
      range,
      from,
      to,
      group_id: groupId,
      bucket_minutes: bucketMinutes,
      rows: outputRows,
      summary: {
        buckets: outputRows.length,
        reporting_lanterns: Math.max(...outputRows.map((row) => row.reporting_lanterns), 0),
        missing_rating_count: Math.max(...outputRows.map((row) => row.missing_rating_count), 0),
      },
    });
  } catch (e) {
    next(e);
  }
}


export async function lanternKwhHistory(req, res, next) {
  try {
    const limit = clampInt(req.query.limit, 50, 1, 200);
    const page = clampInt(req.query.page, 1, 1, 100000);
    const { baseCte, replacements } = makeKwhQueryParts(req.query, { paged: true });
    replacements.limit = limit;
    replacements.offset = (page - 1) * limit;

    const rows = await sequelize.query(`${baseCte}
      SELECT
        identity_key,
        lantern_id,
        eui64,
        node_id,
        otbr_id,
        parlimen,
        group_id,
        node_class,
        total_kwh,
        period_kwh,
        night_kwh,
        latest_range_kwh,
        first_range_kwh,
        baseline_kwh,
        latest_update_at,
        morning_update_at,
        evening_update_at,
        boot_update_at,
        night_evening_update_at,
        measurement_valid,
        measurement_fresh,
        zero_usage,
        abnormal_usage
      FROM grouped
      ORDER BY latest_update_at DESC NULLS LAST
      LIMIT :limit OFFSET :offset
    `, { replacements, type: QueryTypes.SELECT });

    const countRows = await sequelize.query(`${baseCte}
      SELECT count(*)::int AS total
      FROM grouped
    `, { replacements, type: QueryTypes.SELECT });

    const summaryRows = await sequelize.query(`${baseCte}
      SELECT
        coalesce(sum(total_kwh), 0)::float AS total_energy,
        coalesce(sum(period_kwh), 0)::float AS period_energy,
        coalesce(sum(night_kwh), 0)::float AS night_energy,
        count(*)::int AS reporting_nodes,
        count(*) FILTER (WHERE morning_update_at IS NULL OR evening_update_at IS NULL OR boot_update_at IS NULL)::int AS incomplete_reports,
        count(*) FILTER (WHERE zero_usage IS TRUE)::int AS zero_usage_count,
        count(*) FILTER (WHERE abnormal_usage IS TRUE)::int AS abnormal_usage_count
      FROM grouped
    `, { replacements, type: QueryTypes.SELECT });

    const topRows = await sequelize.query(`${baseCte}
      SELECT
        lantern_id,
        eui64,
        node_id,
        otbr_id,
        parlimen,
        group_id,
        node_class,
        total_kwh,
        period_kwh,
        night_kwh,
        latest_update_at
      FROM grouped
      ORDER BY period_kwh DESC NULLS LAST, latest_update_at DESC NULLS LAST
      LIMIT 1
    `, { replacements, type: QueryTypes.SELECT });

    const summary = summaryRows[0] || {};

    res.json({
      rows,
      total: Number(countRows[0]?.total || 0),
      page,
      limit,
      summary: {
        total_energy: toNumber(summary.total_energy),
        period_energy: toNumber(summary.period_energy),
        night_energy: toNumber(summary.night_energy),
        reporting_nodes: toNumber(summary.reporting_nodes),
        incomplete_reports: toNumber(summary.incomplete_reports),
        zero_usage_count: toNumber(summary.zero_usage_count),
        abnormal_usage_count: toNumber(summary.abnormal_usage_count),
        highest_usage: topRows[0] || null,
      },
    });
  } catch (e) {
    next(e);
  }
}


export async function missingKwhReports(req, res, next) {
  try {
    const limit = clampInt(req.query.limit, 50, 1, 500);
    const { baseCte, replacements } = makeKwhQueryParts(req.query);
    replacements.limit = limit;

    const missingCte = `${baseCte}
      , missing AS (
        SELECT
          lantern_id,
          eui64,
          node_id,
          otbr_id,
          parlimen,
          group_id,
          node_class,
          latest_update_at AS last_report_at,
          total_kwh AS last_kwh,
          'Morning'::text AS expected_report,
          'missing'::text AS status
        FROM grouped
        WHERE morning_update_at IS NULL

        UNION ALL

        SELECT
          lantern_id,
          eui64,
          node_id,
          otbr_id,
          parlimen,
          group_id,
          node_class,
          latest_update_at AS last_report_at,
          total_kwh AS last_kwh,
          'Evening'::text AS expected_report,
          'missing'::text AS status
        FROM grouped
        WHERE evening_update_at IS NULL

        UNION ALL

        SELECT
          lantern_id,
          eui64,
          node_id,
          otbr_id,
          parlimen,
          group_id,
          node_class,
          latest_update_at AS last_report_at,
          total_kwh AS last_kwh,
          'Boot'::text AS expected_report,
          'missing'::text AS status
        FROM grouped
        WHERE boot_update_at IS NULL
      )
    `;

    const rows = await sequelize.query(`${missingCte}
      SELECT *
      FROM missing
      ORDER BY last_report_at DESC NULLS LAST, lantern_id ASC NULLS LAST, eui64 ASC NULLS LAST
      LIMIT :limit
    `, { replacements, type: QueryTypes.SELECT });

    const summaryRows = await sequelize.query(`${missingCte}
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE expected_report = 'Morning')::int AS missing_morning_count,
        count(*) FILTER (WHERE expected_report = 'Evening')::int AS missing_evening_count,
        count(*) FILTER (WHERE expected_report = 'Boot')::int AS missing_boot_count
      FROM missing
    `, { replacements, type: QueryTypes.SELECT });

    const summary = summaryRows[0] || {};
    const total = Number(summary.total || 0);

    res.json({
      rows,
      total,
      limit,
      summary: {
        missing_reports: total,
        total_missing: total,
        missing_morning_count: Number(summary.missing_morning_count || 0),
        missing_evening_count: Number(summary.missing_evening_count || 0),
        missing_boot_count: Number(summary.missing_boot_count || 0),
      },
    });
  } catch (e) {
    next(e);
  }
}
