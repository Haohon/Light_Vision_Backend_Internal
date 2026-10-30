/*
 * Switch-on carry-over for S3 nodes (operators' rules, 2026-10-02).
 *
 * Rule 1 -- proof that the node is alive and has mains: its last message
 * before its switch-on is an E1 (Power Up), H1 (answering the gateway's poll)
 * or H2 (its own heartbeat), and all of these hold: it arrived in the hour
 * before the node's switch-on, mains was 206-260 V, the lamp was not on yet,
 * and the lantern has no active fault. H1/H2 were added the same day: many
 * nodes answer a poll after their 18:45 power-up, so the E1 was no longer their
 * latest message and the E1-only version skipped them -- 79 of 286 nodes on
 * 1 Oct, 62 of which would have been shown ON, with no wrong ON on 30 Sep or
 * 1 Oct.
 *
 * Rule 2 -- at the node's own switch-on time (its time profile's t_on, or the
 * first stage after it that lights the lamp; 19:00 when no profile resolves),
 * the lantern is shown as it ended the previous active cycle: lit, when the
 * last reading of that night was lit above 20 W and the night did not end in a
 * fault. Every profile in use on 2 Oct switched on at 19:00, so this changes
 * nothing until an operator gives a group another time.
 *
 * Rule 3 -- a fault from the previous cycle needs nothing here: the rule engine
 * still holds it at any hour (a lamp fault clears only on a lit reading above
 * 20 W), and an active fault is never overridden.
 *
 * Why: an S3 node boots when its feeder is energised just before dusk. On 1 Oct
 * 251 nodes powered up between 18:41 and 18:59, 242 of them with the lamp still
 * dark, and their next heartbeat came a median 12 minutes after 19:00 (up to
 * 86). Until then the map drew them by that dark reading: OFF.
 *
 * This is a state the backend SERVES. It writes no reading, so the rule
 * engine, alerts, the night report and the history stay on real readings. The
 * next heartbeat replaces it, and it lapses once the proof message is an hour
 * old -- the map's freshness window.
 */
import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import { isAheadOfClock } from '../utils/deviceClock.js';
import { isLitByPower } from './engineLampBand.js';
import { DEFAULT_V2_CONFIG } from './streetlightRuleEngineV2.js';
import { RULE_CATALOG } from './streetlightRuleEngine.js';
import {
  DEFAULT_SWITCH_ON_MINUTE,
  knownSwitchWindows,
  resetSwitchWindowCache,
} from './nodeSwitchWindowService.js';

const MYT_OFFSET_MS = 8 * 60 * 60 * 1000; // Malaysia keeps no daylight saving.
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const envHour = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 && value < 24 ? value : fallback;
};

// The overview's default start of the active cycle (EXPECTED_ON_START_HOUR in
// analyticsController.js), used only for a node whose profile cannot be read.
export const CYCLE_START_HOUR = envHour('ANALYTICS_EXPECTED_ON_START_HOUR', 19);
export { DEFAULT_SWITCH_ON_MINUTE };
// The end of the night the night report stores under its morning date
// (nightWindowForOperationDate: previous day 19:00 to this day 07:00).
const NIGHT_RECORD_END_MINUTE = 7 * 60;
// A proof counts only in the hour before the node's switch-on: nodes also send
// E1 when they reboot during the night and around the 07:00 switch-off, and
// H1/H2 all day.
export const POWER_UP_LEAD_MS = HOUR_MS;
// The map's freshness window (OFFLINE_THRESHOLD_MS).
export const POWER_UP_CARRY_MAX_AGE_MS = HOUR_MS;
// Rule 1's proof messages. Not E2 (power cut), E3 (the node reports a fault),
// E4 (manual override -- the S3 gateway's GPS fallback holds lamps off that
// way, so carrying last night's ON could hide a lamp held off) or H3/H4 (its
// profile or timetable was overridden, so last night is no guide).
export const PROOF_ACK_CODES = Object.freeze(new Set(['E1', 'H1', 'H2']));

const mytDate = (ms) => new Date(ms + MYT_OFFSET_MS).toISOString().slice(0, 10);
const mytMinuteOfDay = (ms) => {
  const date = new Date(ms + MYT_OFFSET_MS);
  return date.getUTCHours() * 60 + date.getUTCMinutes();
};
const mytMidnightMs = (ms) => Date.parse(`${mytDate(ms)}T00:00:00+08:00`);

const finiteNumber = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

// When the reading reached us: the map dates canonical readings by receive
// time, and a clock-lost node's own timestamp says nothing.
function readingMs(decision = {}, state = {}) {
  // as_of is when it reached Kafka; received_at was our consumer's processing
  // time on decisions made before 19 Oct, hours late behind a backlog.
  const received = Date.parse(
    decision.as_of || decision.received_at || state.last_received_at || '',
  );
  if (Number.isFinite(received)) return received;
  return Date.parse(decision.source_timestamp || state.last_source_timestamp || '');
}

/*
 * Whether this lantern's latest reading is a Rule 1 proof that may carry the
 * previous cycle's state. Everything but the switch-on timing is checked here;
 * the timing needs the node's profile (switchOnTiming). Returns what the rest
 * of the carry needs, or null.
 */
export function powerUpCarryCandidate({
  state = {},
  decision = {},
  row = {},
  nowMs = Date.now(),
  config = DEFAULT_V2_CONFIG,
} = {}) {
  if (
    !String(state.data_source || decision.data_source || '')
      .toUpperCase()
      .startsWith('CANONICAL')
  )
    return null;
  if (
    !PROOF_ACK_CODES.has(
      String(decision.ack_code || '')
        .trim()
        .toUpperCase(),
    )
  )
    return null;
  if (decision.quality?.classifiable !== true) return null;
  // An active fault stands exactly as the engine has it. A warning rides
  // alongside the lit state, so it does not stop the carry.
  const activeRuleId =
    String(state.status || '').toUpperCase() === 'ACTIVE' ? state.active_rule_id : null;
  if (activeRuleId && !RULE_CATALOG[activeRuleId]?.isWarning) return null;

  const evidence = decision.evidence || {};
  const vrms = finiteNumber(evidence.vrms);
  const power = finiteNumber(evidence.power_w);
  // "Node and power OK": the message arrived on a supply inside the normal band.
  if (
    vrms === null ||
    vrms < config.voltageLowMaxExclusive ||
    vrms > config.voltageHighMaxInclusive
  )
    return null;
  // Already lit by its own reading (the engine's lamp band, engineLampBand.js;
  // until 23 Oct the retired V2 engine's 10 W): nothing to carry.
  if (power === null || isLitByPower(power)) return null;

  const at = readingMs(decision, state);
  if (!Number.isFinite(at) || isAheadOfClock(at, nowMs)) return null;
  if (nowMs - at > POWER_UP_CARRY_MAX_AGE_MS) return null;

  const identityKey = String(state.identity_key || '')
    .trim()
    .toUpperCase();
  if (!identityKey) return null;
  return {
    identityKey,
    powerUpAtMs: at,
    // What the profile lookup resolves the node by (eui64, then lantern, then node).
    profileInput: {
      eui64: row.eui64 || null,
      lantern_id: row.lantern_id || null,
      node_id: row.node_id || state.node_id || identityKey,
      group_id: row.group_id || state.group_id || null,
    },
  };
}

/*
 * The node's first switch-on after its proof message, and the night record to
 * read for "how it ended last night". Null unless the proof arrived in the hour
 * before that switch-on and the switch-on has been reached.
 */
export function switchOnTiming({ powerUpAtMs, onMinute, nowMs = Date.now() }) {
  if (onMinute === null || onMinute === undefined || !Number.isFinite(Number(onMinute)))
    return null;
  let switchOnMs = mytMidnightMs(powerUpAtMs) + Number(onMinute) * 60 * 1000;
  if (switchOnMs <= powerUpAtMs) switchOnMs += DAY_MS;
  if (switchOnMs - powerUpAtMs > POWER_UP_LEAD_MS) return null;
  if (nowMs < switchOnMs) return null;
  // The night that ended before this switch-on. The night report stores the
  // night ending at 07:00 under that morning's date, so a switch-on before
  // 07:00 belongs to the previous date's night.
  const operationDate =
    mytMinuteOfDay(switchOnMs) >= NIGHT_RECORD_END_MINUTE
      ? mytDate(switchOnMs)
      : mytDate(switchOnMs - DAY_MS);
  return { switchOnMs, operationDate };
}

/*
 * The state to show from how the previous cycle ended, or null. `ending` is the
 * night record's last reading and end-of-night lifecycle.
 */
export function carriedStateFromPreviousCycle(ending, config = DEFAULT_V2_CONFIG) {
  if (!ending) return null;
  // The night ended in a fault (or a pending one): nothing to vouch for.
  const endRule = String(ending.end_active_rule_id || '')
    .trim()
    .toUpperCase();
  if (endRule && !RULE_CATALOG[endRule]?.isWarning) return null;
  // Seen lit at the end, by the same proof that clears a lamp fault.
  const power = finiteNumber(ending.last_power_w);
  if (power === null || power <= config.lanternClearPowerMinExclusive) return null;
  return String(ending.last_command || '')
    .trim()
    .toUpperCase() === 'DIM'
    ? 'dim'
    : 'on';
}

/*
 * Each node's switch-on minute, from its own time profile (the shared,
 * cached lookup in nodeSwitchWindowService). Never waits: a node whose profile
 * is still loading is carried from the next overlay build. Proof messages
 * arrive before the switch-on, so the cache is warm by then.
 */
export function knownSwitchOnMinutes(entries = [], { loadWindow } = {}) {
  const windows = knownSwitchWindows(
    entries.map(({ carry }) => ({ key: carry.identityKey, input: carry.profileInput })),
    loadWindow ? { loadWindow } : {},
  );
  const minutes = new Map();
  for (const [key, window] of windows) minutes.set(key, window.onMinute);
  return minutes;
}

// Night records change twice a morning (07:05 and the 09:20 consolidation)
// and not at all in the evening, so a few minutes' cache is plenty.
const ENDINGS_CACHE_TTL_MS = 10 * 60 * 1000;
const endingsCache = new Map(); // `${date}|${key}` -> { at, ending }

export function resetPowerUpCarryCache() {
  endingsCache.clear();
  resetSwitchWindowCache();
}

async function loadPreviousCycleEndings(operationDate, identityKeys, nowMs) {
  const result = new Map();
  const missing = [];
  for (const key of identityKeys) {
    const cached = endingsCache.get(`${operationDate}|${key}`);
    if (cached && nowMs - cached.at < ENDINGS_CACHE_TTL_MS) result.set(key, cached.ending);
    else missing.push(key);
  }
  if (missing.length) {
    const rows = await sequelize.query(
      `
      SELECT upper(identity_key) AS identity_key,
        classification_evidence #>> '{final_lifecycle,latest_decision,evidence,power_w}' AS last_power_w,
        classification_evidence #>> '{final_lifecycle,latest_decision,effective_command}' AS last_command,
        classification_evidence #>> '{final_lifecycle,active_rule_id}' AS end_active_rule_id,
        classification_evidence ->> 'last_classified_at' AS last_classified_at
      FROM night_operation_lantern_daily
      WHERE operation_date = :operationDate
        AND classification_authority = 'streetlight_rule_engine_v2'
        AND upper(identity_key) IN (:keys)
    `,
      { replacements: { operationDate, keys: missing }, type: QueryTypes.SELECT },
    );
    const byKey = new Map(rows.map((row) => [row.identity_key, row]));
    for (const key of missing) {
      const ending = byKey.get(key) || null;
      endingsCache.set(`${operationDate}|${key}`, { at: nowMs, ending });
      result.set(key, ending);
    }
  }
  return result;
}

/*
 * Applies the carry to overview rows. `candidates` are { row, carry } pairs
 * from powerUpCarryCandidate. Sets row.power_up_carry_state ('on' | 'dim'),
 * which overviewStatusForFeature honours after its fault checks, and
 * row.power_up_carry (the proof message's time) for the browser.
 */
export async function applyPowerUpCarryOver(
  candidates = [],
  {
    nowMs = Date.now(),
    config = DEFAULT_V2_CONFIG,
    loadEndings = loadPreviousCycleEndings,
    switchOnMinutes = knownSwitchOnMinutes,
  } = {},
) {
  if (!candidates.length) return 0;
  const minutes = switchOnMinutes(candidates, { nowMs });
  const byDate = new Map();
  for (const entry of candidates) {
    if (!minutes.has(entry.carry.identityKey)) continue; // profile still loading
    const timing = switchOnTiming({
      powerUpAtMs: entry.carry.powerUpAtMs,
      onMinute: minutes.get(entry.carry.identityKey),
      nowMs,
    });
    if (!timing) continue;
    const list = byDate.get(timing.operationDate) || [];
    list.push(entry);
    byDate.set(timing.operationDate, list);
  }
  let applied = 0;
  for (const [operationDate, entries] of byDate) {
    const keys = [...new Set(entries.map((entry) => entry.carry.identityKey))];
    const endings = await loadEndings(operationDate, keys, nowMs);
    for (const { row, carry } of entries) {
      const state = carriedStateFromPreviousCycle(endings.get(carry.identityKey), config);
      if (!state) continue;
      row.power_up_carry_state = state;
      row.power_up_carry = new Date(carry.powerUpAtMs).toISOString();
      applied += 1;
    }
  }
  return applied;
}
