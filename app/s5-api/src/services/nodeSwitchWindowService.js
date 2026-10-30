/*
 * Each node's switch-on and switch-off minute (Malaysia time) from its own
 * time profile -- the profile getExpectedProfileState also reads (the last one
 * sent to the node, else its lantern's or group's, else config). A node whose
 * profile cannot be resolved gets the default 19:00 to 07:00 window.
 *
 * Used by the switch-on carry-over (powerUpCarryOverService) and the blackout
 * groups (blackoutClusterService). The lookup costs a few queries per node,
 * so results are cached for 10 minutes; the carry-over loads misses in the
 * background (it runs inside the map's overview and must not wait), the
 * blackout rule awaits them (it runs on the rare power-cut message).
 */
// Loaded on first use, not at import: timeProfileJobService pulls in
// mqttHandler, whose client (config/mqtt.js) connects to the broker as soon as
// it loads. It only subscribes when the API calls setupMQTT, so a script gets
// an idle connection, not a second consumer -- but a script that imports the
// night job (which imports this module) without needing a timetable should
// not open one at all.
const getProfileSwitchOnWindow = async (input) => {
  const profiles = await import('./timeProfileJobService.js');
  return profiles.getProfileSwitchOnWindow(input);
};

const envHour = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 && value < 24 ? value : fallback;
};

// The overview's default operating window (analyticsController.js).
export const DEFAULT_SWITCH_ON_MINUTE = Math.round(
  envHour('ANALYTICS_EXPECTED_ON_START_HOUR', 19) * 60,
);
export const DEFAULT_SWITCH_OFF_MINUTE = Math.round(
  envHour('ANALYTICS_EXPECTED_ON_END_HOUR', 7) * 60,
);
const DEFAULT_WINDOW = Object.freeze({
  onMinute: DEFAULT_SWITCH_ON_MINUTE,
  offMinute: DEFAULT_SWITCH_OFF_MINUTE,
  source: 'default_window',
});

const CACHE_TTL_MS = 10 * 60 * 1000;
const LOAD_CONCURRENCY = 6;
const cache = new Map(); // identityKey -> { at, onMinute, offMinute, source }
const queued = new Set();
const queue = [];
let active = 0;

const toWindow = (window) => ({
  onMinute: window?.on_minute ?? null,
  offMinute: window?.off_minute ?? null,
  source: window?.profile_source || 'profile',
});

function pump(loadWindow) {
  while (active < LOAD_CONCURRENCY && queue.length) {
    const { key, input } = queue.shift();
    active += 1;
    Promise.resolve()
      .then(() => loadWindow(input))
      .then(toWindow)
      .catch(() => DEFAULT_WINDOW)
      .then((value) => {
        cache.set(key, { at: Date.now(), ...value });
      })
      .finally(() => {
        active -= 1;
        queued.delete(key);
        pump(loadWindow);
      });
  }
}

/*
 * Never waits: returns the windows already known, and queues the rest (and
 * any older than the cache) to load in the background. `entries` are
 * { key, input } pairs; `input` is what the profile lookup resolves the node
 * by (eui64, lantern_id, node_id, group_id).
 */
export function knownSwitchWindows(entries = [], { loadWindow = getProfileSwitchOnWindow } = {}) {
  const known = new Map();
  for (const { key, input } of entries) {
    const cached = cache.get(key);
    if (cached) known.set(key, cached);
    const expired = !cached || Date.now() - cached.at >= CACHE_TTL_MS;
    if (expired && !queued.has(key)) {
      queued.add(key);
      queue.push({ key, input });
    }
  }
  pump(loadWindow);
  return known;
}

// Waits for the window (cached for 10 minutes).
export async function resolveSwitchWindow(
  key,
  input,
  { loadWindow = getProfileSwitchOnWindow } = {},
) {
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached;
  let value;
  try {
    value = toWindow(await loadWindow(input));
  } catch {
    value = DEFAULT_WINDOW;
  }
  const entry = { at: Date.now(), ...value };
  cache.set(key, entry);
  return entry;
}

export function resetSwitchWindowCache() {
  cache.clear();
}
