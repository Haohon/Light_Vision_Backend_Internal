// s5-api/src/services/historicalPointMatch.js
/*
 * Which lanterns of a Historical hour to send when the map draws only one
 * panel row (9 Dec 2026, user: "if i select the lantern fault filter at
 * historical map view, then i scroll fastly ... it is slow ... please
 * optimize it and make it fast and smooth with no wait").
 *
 * The city view with a row picked downloaded every lantern of the city for
 * each hour (40,423 lanterns, ~620 KB gzipped) only to draw that row's few
 * hundred as hex bars, and a fast drag queued one such download per hour on
 * the browser's six connections. historical-area-state?points=1&match=A,B
 * now sends the lanterns matching ANY of the tokens instead.
 *
 * The website still applies its own exact filter (rows of different
 * sections must all hold), so the lanterns sent only have to include the
 * answer. That is why any token this file does not know turns matching off:
 * every lantern is sent, as before.
 *
 * The tokens and their tests mirror the website's matchesHistoricalFilter
 * (my-react-project src/features/map/historicalStateDimensions.js), and run
 * on the packed point the website would decode, so both read the same values.
 */

const SITE_VALUES = Object.freeze({
  'SITE:GROUP_POWER_LOSS': ['GROUP_POWER_LOSS'],
  // Every lantern that lost power, in a group or not.
  'SITE:POWER_LOSS': ['POWER_LOSS', 'GROUP_POWER_LOSS'],
  'SITE:LATE_POWER_ON': ['LATE_POWER_ON'],
  'SITE:VOLTAGE': ['OVER_VOLTAGE', 'UNDER_VOLTAGE'],
});

const LIFECYCLE_VALUES = Object.freeze({
  'LIFECYCLE:PROJECT': 'PROJECT',
  'LIFECYCLE:ACCIDENT': 'ACCIDENT',
  'LIFECYCLE:DECOMMISSIONED': 'DECOMMISSIONED',
});

// Longest list a request may carry; the panel has fewer rows than this.
const MAX_TOKENS = 24;

/** The tokens of a `match` query value, sorted and without repeats, or null. */
export function parseHistoricalMatch(raw) {
  if (raw === undefined || raw === null) return null;
  const tokens = [
    ...new Set(
      String(raw)
        .split(',')
        .map((token) => token.trim().toUpperCase())
        .filter(Boolean),
    ),
  ].sort();
  if (!tokens.length || tokens.length > MAX_TOKENS) return null;
  return tokens;
}

// One token's test on a decoded-style record, or null for a token not known.
function tokenTest(token) {
  switch (token) {
    case 'ON':
    case 'OFF':
    case 'UNKNOWN':
      return (record) => record.operating === token;
    case 'LIFECYCLE':
      return (record) => record.operating === 'LIFECYCLE';
    case 'NEW:INSTALLED':
      return (record) => record.newly_installed === true;
    case 'DEVICE:LANTERN':
    case 'DEVICE:NODE':
    case 'DEVICE:NODE_DEGRADED': {
      const device = token.slice('DEVICE:'.length);
      return (record) => record.device === device;
    }
    case 'CONTROL:ON':
    case 'CONTROL:DIM':
    case 'CONTROL:OFF': {
      const target = token.slice('CONTROL:'.length);
      return (record) => record.control_target === target;
    }
    case 'CONTROL:TIMETABLE':
    case 'CONTROL:MANUAL': {
      const source = token.slice('CONTROL:'.length);
      return (record) => record.control_source === source;
    }
    case 'LIFECYCLE:REVIEW_DUE':
      return (record) => record.review_due === true;
    default:
      if (SITE_VALUES[token]) {
        const sites = SITE_VALUES[token];
        return (record) => sites.includes(record.site);
      }
      if (LIFECYCLE_VALUES[token]) {
        const lifecycle = LIFECYCLE_VALUES[token];
        return (record) => record.lifecycle === lifecycle;
      }
      return null;
  }
}

/**
 * A test on packed points (arrays in `fields` order): true when the point
 * matches any token. Null when matching must stay off -- no tokens, a token
 * not known, or a field a test needs missing -- and every point is sent.
 */
export function historicalPointMatcher(tokens, fields) {
  if (!Array.isArray(tokens) || !tokens.length) return null;
  const tests = tokens.map(tokenTest);
  if (tests.some((check) => !check)) return null;
  const column = new Map(fields.map((field, index) => [field, index]));
  const needed = [
    'operating',
    'device',
    'site',
    'lifecycle',
    'newly_installed',
    'control_target',
    'control_source',
    'review_due',
  ];
  if (needed.some((field) => !column.has(field))) return null;
  const valueAt = (point, field) => {
    const value = point[column.get(field)];
    return value === undefined ? null : value;
  };
  return (point) => {
    const record = {
      operating: valueAt(point, 'operating'),
      device: valueAt(point, 'device'),
      site: valueAt(point, 'site'),
      lifecycle: valueAt(point, 'lifecycle'),
      newly_installed: valueAt(point, 'newly_installed'),
      control_target: valueAt(point, 'control_target'),
      control_source: valueAt(point, 'control_source'),
      review_due: valueAt(point, 'review_due'),
    };
    return tests.some((check) => check(record));
  };
}
