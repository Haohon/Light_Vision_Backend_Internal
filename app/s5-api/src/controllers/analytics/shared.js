/*
 * Settings, date and profile helpers and the query filters every analytics
 * view uses.
 *
 * Moved verbatim out of analyticsController.js (split 30 Oct 2026). That file
 * still exports every name it did, so its importers are unchanged.
 */
import { LAMP_DARK_BELOW_W, isLitByPower } from '../../services/engineLampBand.js';
import { isAheadOfClock } from '../../utils/deviceClock.js';

// The gateway feed's data_source on canonical_node_observations.
const KAFKA_HEARTBEAT_SOURCE = 'CANONICAL_HEARTBEAT_V1';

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
// A record from a broken (far-ahead) clock cannot prove a lantern is
// currently online; one a second or two ahead is a node clock running fast
// (src/utils/deviceClock.js).
const LIVE_HEARTBEAT_FRESH_SECONDS = OFFLINE_THRESHOLD_MS / 1000;
const SWITCH_ON_GRACE_MINUTES = Math.max(
  0,
  Number(process.env.NIGHT_SWITCH_ON_GRACE_MINUTES || 120),
);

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
const LOW_POWER_RATIO = envNumber('ANALYTICS_LOW_POWER_RATIO', DEFAULT_LOW_POWER_RATIO, 0, 10);
const HIGH_POWER_RATIO = envNumber('ANALYTICS_HIGH_POWER_RATIO', DEFAULT_HIGH_POWER_RATIO, 0, 10);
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
const SLA_TARGET_PCT = envNumber('ANALYTICS_SLA_TARGET_PCT', DEFAULT_SLA_TARGET_PCT, 0, 100);

const PROFILE_STAGE_KEYS = ['t_on', 't1', 't2', 't3', 't4', 't5', 't_off'];

function normalizeTargetClass(value) {
  const text = String(value || 'all')
    .trim()
    .toLowerCase()
    .replace(/_/g, '-');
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
  str = str
    .replace(/^P\.?\s*\d+\s*/i, '')
    .replace(/^PARLIMEN\s+/i, '')
    .trim();
  if (!str) return 'Unknown';
  return str.replace(/\w\S*/g, (txt) => txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase());
}

function normalizeText(value) {
  return String(value || '')
    .trim()
    .toUpperCase();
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
  const text = String(value || '')
    .trim()
    .toLowerCase();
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

// The last instant asked about, by value. The overview's per-lantern passes ask
// for the same "now" ~40k times, each through a new Date, so the WeakMap keyed
// on the Date object below never hit: formatToParts was ~0.4 s of every
// city-overview refresh (profiled 7 Oct). Callers must not mutate the parts.
let lastMalaysiaDateParts = { ms: NaN, parts: null };

function malaysiaDateParts(date = new Date()) {
  const cacheableDate = date instanceof Date ? date : null;
  const ms = cacheableDate ? cacheableDate.getTime() : NaN;
  if (Number.isFinite(ms) && ms === lastMalaysiaDateParts.ms) return lastMalaysiaDateParts.parts;
  const cached = cacheableDate ? malaysiaDatePartsCache.get(cacheableDate) : null;
  if (cached) return cached;
  const parts = MALAYSIA_DATE_PARTS_FORMATTER.formatToParts(date).reduce((acc, part) => {
    acc[part.type] = part.value;
    return acc;
  }, {});
  if (cacheableDate) malaysiaDatePartsCache.set(cacheableDate, parts);
  if (Number.isFinite(ms)) lastMalaysiaDateParts = { ms, parts };
  return parts;
}

function malaysiaHourFraction(date = new Date()) {
  const parts = malaysiaDateParts(date);

  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  const second = Number(parts.second);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return 0;
  return hour + minute / 60 + (Number.isFinite(second) ? second / 3600 : 0);
}

function malaysiaMinuteOfDay(date = new Date()) {
  const parts = malaysiaDateParts(date);
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return 0;
  return hour * 60 + minute;
}

function isWithinHourWindow(hour, startHour, endHour) {
  if (startHour === endHour) return true;
  if (startHour < endHour) return hour >= startHour && hour < endHour;
  return hour >= startHour || hour < endHour;
}

export function isExpectedLanternOn(row = {}, referenceDate = new Date()) {
  const explicit = toBoolean(row.expected_lantern_on ?? row.expected_on ?? row.should_be_on);
  if (explicit !== null) return explicit;
  const expectedState = String(row.lantern_expected_state || '')
    .trim()
    .toUpperCase();
  if (expectedState === 'ON') return true;
  if (expectedState === 'OFF') return false;
  const expectedPwmValue = row.lantern_expected_pwm;
  if (
    expectedPwmValue !== null &&
    expectedPwmValue !== undefined &&
    String(expectedPwmValue).trim() !== ''
  ) {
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
  const stages = PROFILE_STAGE_KEYS.map((key) => {
    const stage = profile[key];
    const minute = stageMinute(stage);
    if (minute === null) return null;
    return { key, minute, dim: stageDim(stage, key === 't_off' ? 0 : 100) };
  }).filter(Boolean);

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

  const offOffset =
    offStage.minute >= onMinute ? offStage.minute - onMinute : offStage.minute + 1440 - onMinute;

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
  const active = segments.find(
    (segment) =>
      nowOffset >= segment.offset && nowOffset < segment.offset + segment.durationMinutes,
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
  const weighted = segments.reduce(
    (sum, segment) => sum + segment.dim * segment.durationMinutes,
    0,
  );
  return weighted / minutes;
}

function hoursBetween(from, to) {
  const start = from instanceof Date ? from.getTime() : null;
  const end = to instanceof Date ? to.getTime() : null;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  return (end - start) / 3600000;
}

function isActualLanternOn(row = {}) {
  const authoritativeState = String(row.lamp_state || '')
    .trim()
    .toLowerCase();
  if (authoritativeState === 'on' || authoritativeState === 'dim') return true;
  if (authoritativeState === 'off' || authoritativeState === 'unknown') return false;
  return isLitByPower(row.pwr ?? row.power);
}

function issueDetailFor(row = {}) {
  if (row.issue_status === 'blackout') return 'Expected ON but power/lamp output is missing';
  if (row.issue_status === 'late_on') return 'Expected ON but lantern is still OFF';
  if (row.issue_status === 'power_cut')
    return row.ack_code || row.heartbeat_status || 'Power cut / AC missing';
  return row.lantern_status || row.ack_code || row.heartbeat_status || 'faulty';
}

function dashboardDateRange(query = {}) {
  const range = String(query.range || 'today')
    .trim()
    .toLowerCase();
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
  })
    .formatToParts(now)
    .reduce((acc, part) => {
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
  return formatMalaysiaDate(new Date(base.getTime() + days * 24 * 60 * 60 * 1000));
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

function nightOperationWindow(query = {}) {
  const operationDate = String(query.operation_date || query.operationDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(operationDate)) {
    return nightOperationWindowForDate(operationDate);
  }

  const defaultWindow = defaultNightOperationWindow();
  const days = Number(query.days || query.historicalDays || 0);
  if (days > 0 && !query.from) {
    const to = parseDateTime(query.to) || defaultWindow.to;
    const from = new Date(to.getTime() - days * 24 * 60 * 60 * 1000);
    return { from, to };
  }
  const from = parseDateTime(query.from) || defaultWindow.from;
  const to = parseDateTime(query.to) || defaultWindow.to;
  return to > from ? { from, to } : defaultWindow;
}

function normalizeAccumulatorPeriod(value) {
  const period = String(value || 'night')
    .trim()
    .toLowerCase();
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
    from = new Date(todayStart.getTime() - daysSinceMonday * 24 * 60 * 60 * 1000);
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
    filters.push("upper(coalesce(lantern_fault_code, '')) = :fault_code");
    replacements.fault_code = String(query.fault_code).trim().toUpperCase();
  }

  if (
    ['ACTIVE', 'NORMAL', 'RESOLVED'].includes(
      String(query.power_loss_status || '')
        .trim()
        .toUpperCase(),
    )
  ) {
    filters.push("upper(coalesce(power_loss_status, '')) = :power_loss_status");
    replacements.power_loss_status = String(query.power_loss_status).trim().toUpperCase();
  }
  if (
    ['ACTIVE', 'NORMAL', 'RESOLVED'].includes(
      String(query.blackout_status || '')
        .trim()
        .toUpperCase(),
    )
  ) {
    filters.push("upper(coalesce(blackout_status, '')) = :blackout_status");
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
    filters.push("upper(coalesce(c.lantern_fault_code, '')) = :fault_code");
    replacements.fault_code = String(query.fault_code).trim().toUpperCase();
  }

  if (
    ['ACTIVE', 'NORMAL', 'RESOLVED'].includes(
      String(query.power_loss_status || '')
        .trim()
        .toUpperCase(),
    )
  ) {
    filters.push("upper(coalesce(c.power_loss_status, '')) = :power_loss_status");
    replacements.power_loss_status = String(query.power_loss_status).trim().toUpperCase();
  }
  if (
    ['ACTIVE', 'NORMAL', 'RESOLVED'].includes(
      String(query.blackout_status || '')
        .trim()
        .toUpperCase(),
    )
  ) {
    filters.push("upper(coalesce(c.blackout_status, '')) = :blackout_status");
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
      -- The lantern's own parliament, else its gateway's (models/Device.js).
      coalesce(nullif(btrim(d.parlimen), ''), o.parlimen, '') AS parlimen,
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
    -- The newest raw reading under either key: one backward index probe per
    -- key (heartbeats_upper_node_created_idx), never an OR. The OR fetched and
    -- sorted every reading the lantern ever sent -- 4,946 pages against 8 for
    -- one device -- and once the disk was busy that held the Live overview for
    -- minutes (user, 11 Nov 2026: "the live map keeps loading").
    LEFT JOIN LATERAL (
      SELECT k.zcd, k.ctrl_mode, k.lamp_ctrl
      FROM (
        (SELECT hb.zcd, hb.ctrl_mode, hb.lamp_ctrl, hb.created_at
         FROM heartbeats hb
         WHERE upper(hb.node_id) = upper(coalesce(d.node_id, ''))
         ORDER BY hb.created_at DESC
         LIMIT 1)
        UNION ALL
        (SELECT hb.zcd, hb.ctrl_mode, hb.lamp_ctrl, hb.created_at
         FROM heartbeats hb
         WHERE upper(hb.node_id) = upper(coalesce(d.eui64, ''))
         ORDER BY hb.created_at DESC
         LIMIT 1)
      ) k
      ORDER BY k.created_at DESC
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
    -- The newest raw reading under either key: one backward index probe per
    -- key (heartbeats_upper_node_created_idx), never an OR. The OR fetched and
    -- sorted every reading the lantern ever sent -- 4,946 pages against 8 for
    -- one device -- and once the disk was busy that held the Live overview for
    -- minutes (user, 11 Nov 2026: "the live map keeps loading").
    LEFT JOIN LATERAL (
      SELECT k.zcd, k.ctrl_mode, k.lamp_ctrl
      FROM (
        (SELECT hb.zcd, hb.ctrl_mode, hb.lamp_ctrl, hb.created_at
         FROM heartbeats hb
         WHERE upper(hb.node_id) = upper(coalesce(o.eui64, ''))
         ORDER BY hb.created_at DESC
         LIMIT 1)
        UNION ALL
        (SELECT hb.zcd, hb.ctrl_mode, hb.lamp_ctrl, hb.created_at
         FROM heartbeats hb
         WHERE upper(hb.node_id) = upper(coalesce(o.otbr_id, ''))
         ORDER BY hb.created_at DESC
         LIMIT 1)
      ) k
      ORDER BY k.created_at DESC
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
        AND coalesce(pwr, 0)::numeric < ${LAMP_DARK_BELOW_W}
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
          AND coalesce(pwr, 0)::numeric < ${LAMP_DARK_BELOW_W}
        )
        AND coalesce(pwr, 0)::numeric >= ${LAMP_DARK_BELOW_W}
      ) AS is_lantern_on
    FROM ranked_nodes
    WHERE identity_rank = 1
  )
`;

function isUsableObservationTime(updateMs, nowMs = Date.now()) {
  return Number.isFinite(updateMs) && !isAheadOfClock(updateMs, nowMs);
}

/*
 * "Fresh telemetry" (user, 17 Nov 2026, replacing the 12 Nov "since 18:30"
 * rule): a lantern counts when its last reading is less than 60 minutes old,
 * at any time of day. Same one-hour window as the lantern's state check
 * (isFreshObservationTime). Browser mirror: utils/lanternStatus.js
 * isFreshTelemetry.
 */
const FRESH_TELEMETRY_WINDOW_MS = 60 * 60 * 1000;

function freshTelemetrySinceMs(nowMs = Date.now()) {
  return nowMs - FRESH_TELEMETRY_WINDOW_MS;
}

function isFreshTelemetryTime(updateMs, nowMs = Date.now()) {
  return isUsableObservationTime(updateMs, nowMs) && updateMs > freshTelemetrySinceMs(nowMs);
}

function isFreshObservationTime(updateMs, nowMs = Date.now()) {
  return (
    isUsableObservationTime(updateMs, nowMs) &&
    Math.max(0, nowMs - updateMs) <= OFFLINE_THRESHOLD_MS
  );
}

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

// Used by the other analytics modules.
export {
  accumulatorWindow,
  addDaysToMalaysiaDate,
  ANALYTICS_NODES_CTE,
  clampInt,
  cleanParliamentName,
  dashboardDateRange,
  DEFAULT_EXPECTED_ON_START_HOUR,
  EXPECTED_ON_END_HOUR,
  EXPECTED_ON_START_HOUR,
  findProfile,
  formatMalaysiaDate,
  HIGH_POWER_RATIO,
  HIGH_USAGE_KWH_THRESHOLD,
  HIGH_VOLTAGE_THRESHOLD,
  hoursBetween,
  isActualLanternOn,
  isFreshObservationTime,
  isFreshTelemetryTime,
  freshTelemetrySinceMs,
  isLanternOperationWindow,
  issueDetailFor,
  isUsableObservationTime,
  isWithinHourWindow,
  KAFKA_HEARTBEAT_SOURCE,
  LANTERN_RATED_POWER_WATTS,
  lastReadingMs,
  LIVE_HEARTBEAT_FRESH_SECONDS,
  LOW_POWER_FACTOR_THRESHOLD,
  LOW_POWER_RATIO,
  LOW_VOLTAGE_THRESHOLD,
  makeAnalyticsNodeFilter,
  makeLanternOperationNodeFilter,
  makeNightOperationNodeFilter,
  malaysiaDateParts,
  malaysiaHourFraction,
  MY_TIMEZONE,
  NIGHT_DETECTION_START_HOUR,
  nightOperationFilters,
  nightOperationTrendDates,
  nightOperationWindow,
  nightOperationWindowForDate,
  normalizedParlimenSql,
  normalizeParlimenFilter,
  normalizeTargetClass,
  normalizeText,
  nullableRegister,
  parseDateEnd,
  parseDateStart,
  parseDateTime,
  POST_WINDOW_RESET_HOUR,
  POWER_LOSS_VOLTAGE_THRESHOLD,
  profileArray,
  profileAverageDim,
  profileExpectedForNow,
  profileSegments,
  ratedPowerWatts,
  SLA_TARGET_PCT,
  SWITCH_ON_GRACE_MINUTES,
  toBoolean,
  toNumber,
};
