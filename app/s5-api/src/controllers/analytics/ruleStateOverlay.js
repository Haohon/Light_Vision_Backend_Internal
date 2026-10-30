/*
 * The rule engine's stored states laid over a snapshot: the state cache and
 * the newer-reading telemetry.
 *
 * Moved verbatim out of analyticsController.js (split 30 Oct 2026). That file
 * still exports every name it did, so its importers are unchanged.
 */
import sequelize from '../../config/db.js';
import { Op, QueryTypes } from 'sequelize';
import StreetlightRuleState from '../../models/StreetlightRuleState.js';
import { RULE_CATALOG } from '../../services/streetlightRuleEngine.js';
import {
  applyPowerUpCarryOver,
  powerUpCarryCandidate,
} from '../../services/powerUpCarryOverService.js';
import { isLitByPower } from '../../services/engineLampBand.js';
import { isPlaceholderLanternId } from '../../utils/selmosLanternIdentity.js';
import { isFreshObservationTime, lastReadingMs, toNumber } from './shared.js';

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
// The decision keys the overlay and its helpers read (applyNewerReadingTelemetry,
// powerUpCarryCandidate). The rest of latest_decision -- candidates, thresholds,
// source_context, active_rule, parse_errors -- is most of its ~3 KB, and parsing
// it for ~38k rows every 30 s was ~0.8 s of the API's main thread plus most of
// the 2.2 s of GC behind a city-overview refresh (profiled 7 Oct). Keys are
// copied as they are, missing ones stay missing, so a slim decision reads
// exactly like the full one for every field that is used.
// as_of (when the reading reached Kafka) dates the reading: without it the
// overlay fell back to received_at, which on decisions made before 19 Oct was
// our consumer's processing time -- A107's 06:55 reading read "Last seen 10:25".
export const RULE_STATE_OVERLAY_DECISION_KEYS = [
  'quality',
  'status',
  'primary_rule_id',
  'rule_category',
  'effective_command',
  'evidence',
  'secondary_faults',
  'source_timestamp',
  'received_at',
  'as_of',
  'data_source',
  'command_evidence',
  'ctrl_mode',
  'pf',
  'ack_code',
];
const RULE_STATE_OVERLAY_SELECT = `
  SELECT identity_key, node_id, group_id, expected_on, data_source, active_rule_id,
    status, first_active_at, last_source_timestamp, rule_version, config_version, updated_at,
    CASE WHEN latest_decision IS NULL THEN NULL ELSE (
      SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb)
      FROM jsonb_each(latest_decision) AS e
      WHERE e.key IN (${RULE_STATE_OVERLAY_DECISION_KEYS.map((key) => `'${key}'`).join(', ')})
    ) END AS latest_decision
  FROM streetlight_rule_states`;
// After the first full read only rows written since the last one are fetched
// (a handful a minute at night), and a full read every 10 minutes picks up
// deletions. The overlap absorbs a write whose timestamp was taken before a
// read but committed after it.
const RULE_STATE_FULL_REFRESH_MS = 10 * 60_000;
const RULE_STATE_INCREMENTAL_OVERLAP_MS = 2 * 60_000;
const normalizedStateKey = (value) =>
  String(value || '')
    .trim()
    .toUpperCase();
let ruleStateCache = null;
let ruleStateCacheRefresh = null;

async function refreshRuleStateCache() {
  const now = Date.now();
  const full = !ruleStateCache || now - ruleStateCache.fullAt >= RULE_STATE_FULL_REFRESH_MS;
  const since = full
    ? null
    : new Date(ruleStateCache.maxUpdatedMs - RULE_STATE_INCREMENTAL_OVERLAP_MS);
  const rows = await sequelize.query(
    since ? `${RULE_STATE_OVERLAY_SELECT} WHERE updated_at >= :since` : RULE_STATE_OVERLAY_SELECT,
    { type: QueryTypes.SELECT, ...(since ? { replacements: { since } } : {}) },
  );
  const byIdentity = full ? new Map() : ruleStateCache.byIdentity;
  let maxUpdatedMs = full ? 0 : ruleStateCache.maxUpdatedMs;
  for (const state of rows) {
    const identity = normalizedStateKey(state.identity_key);
    if (!identity) continue;
    byIdentity.set(identity, state);
    const updatedMs =
      state.updated_at instanceof Date ? state.updated_at.getTime() : Date.parse(state.updated_at);
    if (Number.isFinite(updatedMs) && updatedMs > maxUpdatedMs) maxUpdatedMs = updatedMs;
  }
  // node_id is a second way in. An identity_key match wins over a node_id one.
  const byNode = new Map();
  for (const state of byIdentity.values()) {
    const node = normalizedStateKey(state.node_id);
    if (node && !byNode.has(node)) byNode.set(node, state);
  }
  ruleStateCache = {
    at: now,
    fullAt: full ? now : ruleStateCache.fullAt,
    maxUpdatedMs,
    byIdentity,
    byNode,
  };
  return ruleStateCache;
}

// Shared by every caller within the TTL, as the full scan it replaces was.
function getRuleStateCacheShared() {
  if (ruleStateCache && Date.now() - ruleStateCache.at < RULE_STATE_FULL_SCAN_CACHE_TTL_MS) {
    return Promise.resolve(ruleStateCache);
  }
  if (!ruleStateCacheRefresh) {
    ruleStateCacheRefresh = refreshRuleStateCache().finally(() => {
      ruleStateCacheRefresh = null;
    });
  }
  return ruleStateCacheRefresh;
}

const lookupCachedRuleState = (cache, key) => cache.byIdentity.get(key) || cache.byNode.get(key);

// Every rule state, keyed by upper-cased identity_key, from the same shared
// cache (incremental after its first read). The maintenance ticket job reads
// it instead of scanning streetlight_rule_states itself every two minutes.
export async function getRuleStatesByIdentity() {
  const cache = await getRuleStateCacheShared();
  return cache.byIdentity;
}

// A SELMOS placeholder lantern_id ('DEFAULT', '1', ...) names thousands of
// lanterns at once, so it must never select a rule state: looked up first, it
// gave 1,842 lanterns the verdict of whichever one wrote 'DEFAULT' last. Such
// rows are matched on node_id, as the SELMOS merge above already keys them.
// The Rule Matrix's Lantern Fault: the lamp or driver only (user, 22 Oct).
const LANTERN_FAULT_RULE_IDS = new Set(['R08', 'R09']);
const SUPPLY_FAULT_RULE_IDS = new Set(['R11', 'R12', 'R15']);
const NORMAL_STATE_RULE_IDS = new Set(['R01', 'R02', 'R03']);
const overlayLanternKey = (row) => (isPlaceholderLanternId(row.lantern_id) ? null : row.lantern_id);

async function applyFreshRuleStateOverlay(rows) {
  if (!Array.isArray(rows) || !rows.length) return rows;
  try {
    // A large set (every parliament and the city) reads the shared cache; a
    // small one (a group, a search) asks for exactly its own rows.
    let lookup;
    if (rows.length > RULE_STATE_OVERLAY_FULL_SCAN_THRESHOLD) {
      const cache = await getRuleStateCacheShared();
      lookup = (key) => lookupCachedRuleState(cache, key);
    } else {
      const identities = [
        ...new Set(
          rows
            .flatMap((row) => [overlayLanternKey(row), row.eui64, row.node_id, row.identity_key])
            .filter(Boolean)
            .map((value) => String(value).trim().toUpperCase()),
        ),
      ];
      const states = !identities.length
        ? []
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
          const key = String(value || '')
            .trim()
            .toUpperCase();
          if (key) stateByIdentity.set(key, state);
        }
      }
      lookup = (key) => stateByIdentity.get(key);
    }
    const nowMs = Date.now();
    const powerUpCandidates = [];
    for (const row of rows) {
      // First alias that has a rule state, in this order; no arrays per row.
      let state = null;
      for (const value of [overlayLanternKey(row), row.eui64, row.node_id, row.identity_key]) {
        const key = value ? String(value).trim().toUpperCase() : '';
        state = key ? lookup(key) : null;
        if (state) break;
      }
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
      const currentQuality = decision.quality?.classifiable === true && qualityStatus === 'VALID';
      const unverifiedEvidence = !currentQuality;
      const active = state.status === 'ACTIVE' && Boolean(rule);
      const unclassified =
        !active && !unverifiedEvidence && decision.status === 'HELD' && !decision.primary_rule_id;
      const lifecycleStatus = active
        ? 'ACTIVE'
        : state.status === 'CANDIDATE'
          ? 'NORMAL'
          : unclassified
            ? 'UNKNOWN'
            : state.status;
      // Field by field rather than Object.assign(row, {...}): a fresh literal
      // per lantern, assigned onto ~40k copies of one shape, cost ~1.8 s of
      // the API's main thread per city refresh (most of it V8 store dispatch
      // and GC; profiled 7 Oct). The fields and values are unchanged.
      const lanternFault = active && LANTERN_FAULT_RULE_IDS.has(ruleId);
      const powerLoss = active && ruleId === 'R12';
      row.rule_id =
        ruleId ||
        (lifecycleStatus === 'NORMAL' && NORMAL_STATE_RULE_IDS.has(decision.primary_rule_id)
          ? decision.primary_rule_id
          : null);
      row.active_rule_id = ruleId;
      row.candidate_rule_id = null;
      row.lifecycle_status = lifecycleStatus;
      row.rule_version = state.rule_version;
      row.config_version = state.config_version;
      row.rule_category = rule?.category || decision.rule_category || null;
      row.health_status = active ? rule.health : unclassified ? 'UNKNOWN' : 'NORMAL';
      row.classification_status = decision.status || null;
      // FRESH: this decision was made on a heartbeat the engine classified.
      // STALE: it is the last decision the engine could make, retained
      // because nothing valid has arrived since. Consumers render a STALE
      // classification in its own (last-known) state, visually
      // de-emphasised -- they must not rewrite it to OFFLINE.
      row.classification_freshness = unverifiedEvidence ? 'STALE' : 'FRESH';
      // A warning rides alongside the state rather than replacing it: the
      // lantern reports ON/OFF as usual and this says what is also true of
      // it. Only R10 under-voltage is a warning today (see RULE_CATALOG).
      row.warning_rule_id = active && rule?.isWarning ? ruleId : null;
      row.warning_label = active && rule?.isWarning ? rule.label : null;
      row.fault_code = active ? rule.label : null;
      row.fault_domain = active ? rule.domain : null;
      row.severity = active ? rule.severity : 'normal';
      row.priority = active ? rule.priority : null;
      row.lantern_faulty = lanternFault;
      row.lantern_fault = lanternFault ? 1 : 0;
      row.lantern_fault_code = lanternFault ? ruleId : null;
      row.lantern_fault_label = lanternFault ? rule.label : null;
      row.lantern_fault_status = lanternFault ? 'ACTIVE' : 'NORMAL';
      row.is_powercut = powerLoss;
      row.is_supply_fault = active && SUPPLY_FAULT_RULE_IDS.has(ruleId);
      row.is_faulty = lanternFault;
      row.power_loss_status = powerLoss ? 'ACTIVE' : 'NORMAL';
      row.power_loss_reason = powerLoss ? rule.label : null;
      row.mains_status = powerLoss ? 'UNAVAILABLE' : 'AVAILABLE';
      row.effective_command = decision.effective_command;
      row.classification_evidence = decision.evidence;
      row.secondary_faults = decision.secondary_faults;
      row.classification_authority = 'streetlight_rule_engine_v2';
      // The timetable's answer when this reading was judged, kept apart
      // from expected_state, which carries the lamp command the reading
      // reported. Read only for a FRESH reading (isTimetableOffAt).
      row.timetable_expected_on = typeof state.expected_on === 'boolean' ? state.expected_on : null;
      if (currentQuality) applyNewerReadingTelemetry(row, state, decision);
      const carry = powerUpCarryCandidate({ state, decision, row, nowMs });
      if (carry) powerUpCandidates.push({ row, carry });
    }
    // An S3 node whose last message before its own switch-on (E1, H1 or H2)
    // proved it alive on mains is shown as it ended the previous cycle, from
    // that switch-on until its first reading of this cycle (see the service).
    // Its own try: a failure here must not cost the rule overlay above.
    try {
      await applyPowerUpCarryOver(powerUpCandidates, { nowMs });
    } catch (carryErr) {
      console.warn('[streetlight-v2] power-up carry-over failed:', carryErr.message);
    }
    // No controller outputs on live points any more (user, 22 Oct: one
    // meaning per rule): the engine itself grades a controller that will not
    // switch the lamp on as R17, so the map shows the engine's rule as it is.
  } catch (err) {
    console.warn('[streetlight-v2] overview enrichment failed:', err.message);
  }

  return rows;
}

// The rule fields above are not enough on their own to move a cached point.
// For a NORMAL lantern overviewStatusForFeature decides ON/OFF from the
// point's own power value (and its lamp_state and expected_on), and freshness
// and the morning reset read its last_seen -- all of which ride the base
// snapshot, which a parliament keeps for 7-13 minutes. So a reading the engine
// had already classified R02 still drew OFF until the next rebuild: node F606
// lit at 22:02:07 (stored 22:02:14, R01 -> R02) and the map kept the 1.9 W of
// its 07:01 switch-off reading, flagged STALE, because that was what the
// snapshot held.
//
// The rule state row carries the reading it classified, so when that reading
// is newer than the point's, its telemetry replaces the point's here. Only a
// VALID decision qualifies: a stale or unparseable reading changes nothing
// about the lamp (see the note above). The reading time follows the base
// snapshot's own convention -- receive time for canonical heartbeats, the
// SELMOS report time otherwise, since a SELMOS decision's received_at is the
// sync that re-evaluated it, often days after the reading.
export function applyNewerReadingTelemetry(row, state = {}, decision = {}, nowMs = Date.now()) {
  const sourceMs = Date.parse(decision.source_timestamp || state.last_source_timestamp || '');
  if (!Number.isFinite(sourceMs)) return;
  const rowMs = lastReadingMs(row);
  if (Number.isFinite(rowMs) && sourceMs <= rowMs) return;
  const evidence = decision.evidence || {};
  const power = Number(evidence.power_w);
  if (evidence.power_w === null || evidence.power_w === undefined || !Number.isFinite(power))
    return;

  const isCanonical = String(decision.data_source || state.data_source || '').startsWith(
    'CANONICAL',
  );
  // as_of: when the reading reached Kafka. A decision's received_at was, until
  // 19 Oct, when our consumer got to the reading -- hours late behind a
  // backlog, which the map took for a lantern heard minutes ago.
  const receivedMs = Date.parse(decision.as_of || decision.received_at || '');
  const readingMs =
    isCanonical && Number.isFinite(receivedMs) && receivedMs >= sourceMs ? receivedMs : sourceMs;
  const readingIso = new Date(readingMs).toISOString();
  const fresh = isFreshObservationTime(readingMs, nowMs);
  const command = String(decision.effective_command || '').toUpperCase();
  const actual = !isLitByPower(power) ? 'OFF' : command === 'DIM' ? 'DIM' : 'ON';
  const has = (key) => Object.prototype.hasOwnProperty.call(row, key);
  const setIfPresent = (key, value) => {
    if (has(key)) row[key] = value;
  };
  const finiteOr = (value, fallback) =>
    value === null || value === undefined || !Number.isFinite(Number(value))
      ? fallback
      : Number(value);

  // A snapshot point carries last_seen; a visualization row latest_update_at.
  if (has('last_seen') || !has('latest_update_at')) row.last_seen = readingIso;
  if (has('latest_update_at')) row.latest_update_at = readingIso;
  row.pwr = power;
  setIfPresent('power', power);
  setIfPresent('active_power', power);
  row.vrms = finiteOr(evidence.vrms, row.vrms ?? null);
  row.irms = finiteOr(evidence.irms, row.irms ?? null);
  // The power factor belongs to the reading like the three values above. Left
  // behind, a lantern still on the SELMOS side of the merge showed the one
  // derived from its frozen SELMOS row beside the gateway's V/I/P (9D7F on
  // 7 Oct: 0.407 from 28 Sep, against the 0.628 its 06:07 heartbeat
  // reported). A decision stored before it carried pf gets one derived from
  // the copied values, labelled as derived.
  const reportedPf = finiteOr(decision.pf, null);
  const derivedPf = (() => {
    const apparent = Math.abs(Number(row.vrms) * Number(row.irms));
    if (!Number.isFinite(apparent) || apparent < 1) return null;
    const ratio = Math.abs(power) / apparent;
    return Number.isFinite(ratio) && ratio <= 1.2 ? Number(Math.min(1, ratio).toFixed(3)) : null;
  })();
  const pf = reportedPf ?? derivedPf;
  row.pf = pf;
  setIfPresent('power_factor', pf);
  setIfPresent(
    'power_factor_source',
    reportedPf !== null
      ? 'canonical_reported_pf'
      : derivedPf !== null
        ? 'derived_from_active_power_voltage_current'
        : null,
  );
  setIfPresent(
    'power_factor_confidence',
    reportedPf !== null ? 'high' : derivedPf !== null ? 'medium' : 'unknown',
  );
  if (has('zcd')) row.zcd = finiteOr(evidence.zcd, row.zcd);
  const lampCtrl = decision.command_evidence?.evidence?.lamp_ctrl;
  if (has('lamp_ctrl') && Number.isFinite(Number(lampCtrl))) row.lamp_ctrl = Number(lampCtrl);
  // Manual vs automatic control, for the OFF breakdown: without it a fresh
  // manual switch-off kept the snapshot's older ctrl_mode.
  const ctrlMode = decision.ctrl_mode;
  if (ctrlMode !== null && ctrlMode !== undefined && Number.isFinite(Number(ctrlMode))) {
    setIfPresent('control_mode', Number(ctrlMode));
    setIfPresent('ctrl_mode', Number(ctrlMode));
  }
  if (command) setIfPresent('expected_state', command);
  row.lamp_state = actual.toLowerCase();
  setIfPresent('lamp_mode', actual.toLowerCase());
  setIfPresent('actual_state', actual);
  setIfPresent('lantern_actual_state', actual);
  if (typeof state.expected_on === 'boolean') {
    setIfPresent('expected_on', state.expected_on);
    setIfPresent('expected_lantern_on', state.expected_on);
  }
  setIfPresent('heartbeat_age_seconds', Math.max(0, Math.floor((nowMs - readingMs) / 1000)));
  setIfPresent('telemetry_time_status', fresh ? 'VALID' : 'STALE');
  if (['online', 'stale'].includes(row.controller_status))
    row.controller_status = fresh ? 'online' : 'stale';
  if (has('glow_intensity')) {
    const brightness = Math.max(0, Math.min(100, toNumber(row.brightness)));
    row.glow_intensity =
      actual === 'OFF'
        ? 0
        : Number(Math.max(0.45, Math.min(1, brightness > 0 ? brightness / 100 : 0.72)).toFixed(2));
  }
}

// Used by the other analytics modules.
export { applyFreshRuleStateOverlay };
