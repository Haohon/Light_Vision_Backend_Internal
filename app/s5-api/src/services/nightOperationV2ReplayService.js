import { QueryTypes } from 'sequelize';
import sequelize from '../config/db.js';
import NightOperationLanternDaily from '../models/NightOperationLanternDaily.js';
import {
  DEFAULT_V2_CONFIG,
  NORMALIZER_VERSION,
  correlateAreaBlackoutV2,
  isExplicitPowerCutAck,
  normalizeKafkaHeartbeat,
  normalizeSelmosObservation,
  reduceAreaLifecycleV2,
  isUninformedR08Decision,
} from './streetlightRuleEngineV2.js';
import {
  RULE_CATALOG,
  RULE_ENGINE_VERSION,
  classifyStreetlight,
  reduceStreetlightLifecycle,
} from './streetlightRuleEngine.js';

export const NIGHT_V2_AUTHORITY = 'streetlight_rule_engine_v2';

const BATCH_SIZE = Math.max(50, Number(process.env.NIGHT_V2_REPLAY_BATCH_SIZE || 500));
const RULE_IDS = Object.freeze(Object.keys(RULE_CATALOG));
const SELMOS_TELEMETRY_22_FIELDS = Object.freeze([
  'time_stamp',
  'dc_status',
  'vrms',
  'irms',
  'pwr',
  'pf',
  'node_id',
  'ack_code',
  'msg_id',
  'siv',
  'hdop',
  'gps_timefix',
  'ac_status',
  'zcd',
  'vsensor',
  'off_ctrl',
  'on_ctrl',
  'dim_ctrl',
  'auto_profile',
  'ctrl_mode',
  'lamp_ctrl',
  'queue_msg',
]);

const token = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase();
const asDate = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
};
const increment = (counts, key) => {
  if (!key) return;
  counts[key] = Number(counts[key] || 0) + 1;
};
const json = (value) => JSON.stringify(value ?? null);

export function normalizeHistoricalSelmosHeartbeat(row = {}) {
  const raw =
    row.raw_payload && typeof row.raw_payload === 'object' && !Array.isArray(row.raw_payload)
      ? row.raw_payload
      : {};
  const missingFields = SELMOS_TELEMETRY_22_FIELDS.filter(
    (field) =>
      !Object.hasOwn(raw, field) ||
      raw[field] === null ||
      raw[field] === undefined ||
      String(raw[field]).trim() === '',
  );
  // Diagnostic only, never used to gate classifiability below.
  // `raw_status_history` is one specific SELMOS export bundling all 22
  // fields into `raw_payload`; the routine "reduced bulk status" sync (97.6%
  // of heartbeats on a typical night) reports the exact same electrical
  // fields directly as columns on this row instead. Requiring the bundled
  // export was discarding real, valid telemetry this row already carries --
  // confirmed against production data: lanterns with 30+ healthy heartbeats
  // a night (normal voltage/current/power throughout) were being counted as
  // "Incomplete Telemetry" solely because that data arrived via columns
  // instead of the bundle. `vrms`/`irms`/`pwr`/`zcd`/`ack_code`/etc. below
  // fall back to `row.<field>` in normalizeSelmosObservation() regardless of
  // which shape it came in, so the row's own columns are picked up either
  // way -- and the rule engine's own qualityFor() already requires
  // vrms/irms/power_w to be present before it will classify anything, so
  // that stays the single source of truth for classifiability.
  const verifiedTelemetry22 = row.raw_source === 'raw_status_history' && missingFields.length === 0;
  const observedAt = asDate(
    row.observed_at || row.raw_reported_at || row.refresh_time || row.generate_time,
  );
  const observation = normalizeSelmosObservation(
    {
      ...row,
      raw_payload: Object.keys(raw).length ? raw : null,
      ack_code: raw.ack_code ?? row.ack_code ?? null,
      raw_reported_at: observedAt?.toISOString(),
    },
    {
      sourceTimezoneOffset: '+08:00',
      receivedAt: row.raw_synced_at || row.synced_at || row.refresh_time,
    },
  );
  observation.telemetry_22_verified = verifiedTelemetry22;
  observation.source_context = {
    ...observation.source_context,
    replay_source: 'selmos_heartbeats',
    telemetry_22_source: row.raw_source || 'reduced_bulk_status',
    telemetry_22_missing_fields: missingFields,
  };
  return observation;
}

export function nightlyStateForRule(ruleId) {
  if (['R01', 'R02', 'R03'].includes(ruleId)) return 'normal';
  if (ruleId === 'R04') return 'day_burner';
  if (['R07', 'R19'].includes(ruleId)) return 'sensor_fault';
  if (['R06', 'R16', 'R17', 'R18', 'R20'].includes(ruleId)) return 'node_fault';
  if (['R08', 'R09'].includes(ruleId)) return 'lantern_fault';
  // R10 is a warning, not a fault, and RULE_CATALOG.R10 has always said so
  // (severity: 'warning', isWarning: true). Mapping it to 'supply_fault' here
  // contradicted its own catalogue entry and split the fleet across two
  // stories: the live map already treats R10 as warning-only
  // (analyticsController isWarningOnly) and the Statistics card counts it as a
  // warning, while summary.supply_fault counted the same 1,357 lanterns as a
  // supply fault. A sagging supply is worth chasing, but it is not the lantern
  // failing, and it must not sit in the same bucket as R11/R15.
  if (ruleId === 'R10') return 'warning';
  // Node Degraded (27 Oct): the node reported a failed command while its lamp
  // obeyed -- a warning, with its own line on the night report.
  // So is the failed voltage sensor since 29 Oct (R05, device fault layer 3).
  if (['R05', 'R21', 'R22'].includes(ruleId)) return 'warning';
  if (['R11', 'R15'].includes(ruleId)) return 'supply_fault';
  if (ruleId === 'R12') return 'critical';
  if (ruleId === 'R13') return 'blackout';
  if (ruleId === 'R14') return 'asset_fault';
  return 'no_data';
}

// The night's outcome: its most severe active rule. The workbook decides
// lamp fault (R08) against stuck OFF (R17) on each reading from the node's
// control bits, and R17 supersedes R08, so V2's tie-break between the two --
// an R08 from a reading without the bits -- has nothing left to settle.
function nightOutcomeRule(result, candidateRuleId) {
  return moreSevereRule(result.nightOutcomeRuleId, candidateRuleId);
}

function moreSevereRule(currentRuleId, candidateRuleId) {
  if (!candidateRuleId) return currentRuleId || null;
  if (!currentRuleId) return candidateRuleId;
  const current = RULE_CATALOG[currentRuleId];
  const candidate = RULE_CATALOG[candidateRuleId];
  if (!current) return candidateRuleId;
  if (!candidate) return currentRuleId;
  return candidate.priority < current.priority ? candidateRuleId : currentRuleId;
}

function commandEvidenceFor(node, observation) {
  const expected = token(node.expected_state_snapshot);
  const pwm = Number(node.expected_pwm_snapshot);
  const scheduled =
    expected === 'OFF'
      ? 'OFF'
      : expected === 'DIM' || (Number.isFinite(pwm) && pwm > 0 && pwm < 100)
        ? 'DIM'
        : expected === 'ON' || (Number.isFinite(pwm) && pwm >= 100)
          ? 'ON'
          : '';
  if (scheduled) {
    return {
      schedule_command: scheduled,
      schedule_time_valid: true,
      provenance: 'night_operation_expected_state_snapshot',
    };
  }
  const lampCtrl = Number(observation.lamp_ctrl_raw);
  if (Number.isFinite(lampCtrl)) {
    return {
      compact_lamp_ctrl_confirmed: true,
      lamp_ctrl: lampCtrl,
      provenance: 'persisted_compact_lamp_ctrl',
    };
  }
  return { provenance: 'unresolved_historical_command' };
}

function evaluationContext(node, observation) {
  const observedAt = asDate(observation.source_timestamp);
  return {
    now: observedAt ? new Date(observedAt.getTime() + 1) : new Date(),
    command_evidence: commandEvidenceFor(node, observation),
    gps_time_valid: Number(observation.gps_timefix) > 0,
  };
}

function emptyReplay(node) {
  return {
    identityKey: token(node.identity_key),
    node,
    state: {},
    observationCount: 0,
    classifiableCount: 0,
    classifiedDecisionCount: 0,
    unclassifiedCount: 0,
    heldCount: 0,
    ruleCounts: {},
    candidateRuleCounts: {},
    lifecycleCounts: {},
    nightOutcomeRuleId: null,
    latestNormalRuleId: null,
    latestDecision: null,
    worstDecision: null,
    explicitE2Count: 0,
    // Consecutive explicit E2s, and whether a run reached confirmCount.
    explicitE2Run: 0,
    explicitE2Confirmed: false,
    firstExplicitE2At: null,
    lastExplicitE2At: null,
    explicitE2Decision: null,
    firstClassifiedAt: null,
    lastClassifiedAt: null,
    // Whether any R08 this night came from a reading that reported the node's
    // outputs (see nightOutcomeRule).
    informedR08: false,
    // Whether the current run of R08/R17 readings (candidate or active)
    // contains an informed R08; see nightOutcomeRule.
    informedR08InRun: false,
    r12Timeline: [],
  };
}

function hasExplicitE2(observation = {}) {
  const raw =
    observation.raw_input && typeof observation.raw_input === 'object' ? observation.raw_input : {};
  // Controller acknowledgements only. SELMOS's status / final_status columns
  // are its own derived verdict ('power_loss', 'cut', ...), not an E2 the node
  // sent, and counting them here inflated the nightly R12 outcome with
  // lanterns the rule table never classified as a power loss.
  return [observation.ack_code_label, observation.ack_code_raw, raw.ack_code].some(
    isExplicitPowerCutAck,
  );
}

function replayObservation(result, observation, config) {
  result.observationCount += 1;
  const decision = classifyStreetlight(
    observation,
    evaluationContext(result.node, observation),
    config,
  );
  const previous = result.state;
  const transition = reduceStreetlightLifecycle(previous, decision, config);
  result.state = transition;
  result.latestDecision = decision;
  increment(result.lifecycleCounts, transition.action || 'unknown');

  // An explicit controller E2 is direct power-cut evidence. Preserve it as the
  // final nightly R12 outcome even when the surrounding Telemetry 22 payload is
  // incomplete and the ordinary quality gate must hold every other rule.
  //
  // It takes confirmCount E2s in a row, as every other fault takes
  // confirmCount readings (1 by default, so one E2 still makes the night a
  // power cut). A usable reading that is neither an E2 nor R12 ends the run;
  // an unusable one does not.
  const explicitE2 = hasExplicitE2(observation);
  if (explicitE2) {
    result.explicitE2Count += 1;
    result.explicitE2Run += 1;
    result.firstExplicitE2At ||= decision.source_timestamp;
    result.lastExplicitE2At = decision.source_timestamp;
    if (result.explicitE2Run >= config.confirmCount) result.explicitE2Confirmed = true;
  } else if (decision.quality?.classifiable && decision.primary_rule_id !== 'R12') {
    result.explicitE2Run = 0;
  }
  if (explicitE2 && result.explicitE2Confirmed) {
    result.nightOutcomeRuleId = 'R12';
    result.explicitE2Decision = {
      ...decision,
      primary_rule_id: 'R12',
      ...RULE_CATALOG.R12,
      evidence: {
        ...(decision.evidence || {}),
        explicit_e2_nightly_override: true,
        original_quality: decision.quality || null,
      },
    };
    if (!decision.quality?.classifiable || decision.primary_rule_id !== 'R12') {
      increment(result.ruleCounts, 'R12');
    }
  }

  if (!decision.quality?.classifiable) {
    result.heldCount += 1;
    return;
  }
  result.classifiableCount += 1;
  result.firstClassifiedAt ||= decision.source_timestamp;
  result.lastClassifiedAt = decision.source_timestamp;

  const decisionRuleId = decision.primary_rule_id;
  if (decisionRuleId === 'R08' && !isUninformedR08Decision(decision)) result.informedR08 = true;
  if (decisionRuleId) result.classifiedDecisionCount += 1;
  else result.unclassifiedCount += 1;
  if (RULE_CATALOG[decisionRuleId]?.health === 'NORMAL') {
    increment(result.ruleCounts, decisionRuleId);
    result.latestNormalRuleId = decisionRuleId;
  }

  const symptomRun =
    ['R08', 'R17'].includes(transition.candidate_rule_id) ||
    ['R08', 'R17'].includes(transition.active_rule_id);
  if (!symptomRun) result.informedR08InRun = false;
  else if (decisionRuleId === 'R08' && !isUninformedR08Decision(decision))
    result.informedR08InRun = true;

  const activeRuleId = transition.active_rule_id;
  if (activeRuleId) {
    increment(result.ruleCounts, activeRuleId);
    const nextWorst = nightOutcomeRule(result, activeRuleId);
    if (nextWorst !== result.nightOutcomeRuleId) {
      result.nightOutcomeRuleId = nextWorst;
      result.worstDecision = decision;
    }
  } else if (decisionRuleId && RULE_CATALOG[decisionRuleId]?.health !== 'NORMAL') {
    increment(result.candidateRuleCounts, decisionRuleId);
  }

  const previousR12 = previous.active_rule_id === 'R12';
  const currentR12 = transition.active_rule_id === 'R12';
  if (currentR12 || previousR12 !== currentR12) {
    result.r12Timeline.push({
      identityKey: result.identityKey,
      groupId: result.node.group_id || null,
      timestamp: decision.source_timestamp,
      active: currentR12,
      qualityStatus: decision.quality?.status,
    });
  }
}

export function replayNightlyV2Node(node, observations, suppliedConfig = {}) {
  const config = { ...DEFAULT_V2_CONFIG, ...suppliedConfig };
  const result = emptyReplay(node);
  [...observations]
    .filter((observation) => asDate(observation.source_timestamp))
    .sort(
      (left, right) =>
        asDate(left.source_timestamp).getTime() - asDate(right.source_timestamp).getTime() ||
        String(left.message_id || '').localeCompare(String(right.message_id || '')),
    )
    .forEach((observation) => replayObservation(result, observation, config));
  return result;
}

function addAreaBlackouts(results, windowTo, suppliedConfig = {}) {
  const config = { ...DEFAULT_V2_CONFIG, ...suppliedConfig };
  const resultByIdentity = new Map(results.map((result) => [result.identityKey, result]));
  const groups = new Map();
  results.forEach((result) => {
    const groupId = token(result.node.group_id);
    if (!groupId) return;
    const group = groups.get(groupId) || { members: [], events: [] };
    group.members.push(result);
    group.events.push(...result.r12Timeline);
    groups.set(groupId, group);
  });

  groups.forEach((group, groupId) => {
    if (!group.events.length) return;
    const stateByIdentity = new Map();
    let areaState = {};
    const events = [...group.events].sort(
      (left, right) => asDate(left.timestamp).getTime() - asDate(right.timestamp).getTime(),
    );
    const evaluate = (timestamp) => {
      const evaluatedAt = asDate(timestamp);
      const nodes = group.members.map((member) => {
        const state = stateByIdentity.get(member.identityKey);
        return {
          node_id: member.identityKey,
          expected_on: token(member.node.expected_state_snapshot) !== 'OFF',
          topology_member: true,
          confirmed: state?.active === true,
          rule_id: state?.active ? 'R12' : null,
          quality_status: state?.qualityStatus || 'VALID',
          source_timestamp: state?.timestamp || null,
        };
      });
      const evaluation = correlateAreaBlackoutV2(
        nodes,
        {
          now: evaluatedAt,
          topology_valid: true,
          topology_version: `night:${groupId}`,
          otbr_online: true,
        },
        config,
      );
      areaState = reduceAreaLifecycleV2(areaState, evaluation, config, evaluatedAt);
      if (areaState.status === 'ACTIVE' && evaluation.rule_id === 'R13') {
        evaluation.affected_node_ids.forEach((identityKey) => {
          const result = resultByIdentity.get(identityKey);
          if (!result) return;
          result.nightOutcomeRuleId = moreSevereRule(result.nightOutcomeRuleId, 'R13');
          result.worstDecision = {
            engine_version: RULE_ENGINE_VERSION,
            config_version: config.version,
            normalizer_version: result.latestDecision?.normalizer_version || NORMALIZER_VERSION,
            evaluated_at: evaluatedAt.toISOString(),
            source_timestamp: evaluatedAt.toISOString(),
            primary_rule_id: 'R13',
            ...RULE_CATALOG.R13,
            evidence: evaluation,
          };
          increment(result.ruleCounts, 'R13');
        });
      }
    };

    events.forEach((event) => {
      stateByIdentity.set(event.identityKey, event);
      evaluate(event.timestamp);
    });
    evaluate(windowTo);
  });
}

export function nightlyReplayRecord(result, replayedAt = new Date()) {
  const hasExplicitE2Evidence = result.explicitE2Confirmed === true;
  const outcomeRuleId = hasExplicitE2Evidence
    ? 'R12'
    : result.nightOutcomeRuleId || result.latestNormalRuleId || null;
  const outcomeRule = outcomeRuleId ? RULE_CATALOG[outcomeRuleId] : null;
  const finalDecision = result.latestDecision || {};
  const evidenceDecision = hasExplicitE2Evidence
    ? result.explicitE2Decision || result.worstDecision || finalDecision
    : result.worstDecision || finalDecision;
  const hasPendingCandidate = !result.nightOutcomeRuleId && Boolean(result.state.candidate_rule_id);
  const hasUnconfirmedEvidence =
    !result.nightOutcomeRuleId && Object.keys(result.candidateRuleCounts).length > 0;
  const worstState =
    result.observationCount === 0
      ? 'no_data'
      : hasExplicitE2Evidence
        ? 'critical'
        : result.classifiableCount === 0
          ? 'incomplete_telemetry'
          : result.nightOutcomeRuleId
            ? nightlyStateForRule(result.nightOutcomeRuleId)
            : // Fault readings that never ran to confirmCount in a row -- whether the
              // run was still open at dawn or a normal reading ended it. Only possible
              // with confirmCount above 1. They are not faults, and they are not "no
              // rule matched" either: filing them under 'warning' put them in the
              // statistics page's Unclassified Telemetry bucket.
              hasPendingCandidate || hasUnconfirmedEvidence
              ? 'pending_confirmation'
              : // A reading no rule matched is not a lantern condition. Checked on 27
                // Oct: of 880 such nights, 879 were healthy lamps (a lit dim reading,
                // or a lit E1 power-up, which no rule names normal). The user
                // dropped the "Unclassified Telemetry" outcome, so such a night is
                // normal; the count stays in the evidence for diagnosis.
                'normal';
  return {
    identity_key: result.identityKey,
    worst_state: worstState,
    classification_authority: NIGHT_V2_AUTHORITY,
    rule_version: finalDecision.engine_version || RULE_ENGINE_VERSION,
    config_version: finalDecision.config_version || DEFAULT_V2_CONFIG.version,
    normalizer_version: finalDecision.normalizer_version || NORMALIZER_VERSION,
    active_rule_id: result.state.active_rule_id || null,
    candidate_rule_id: result.state.candidate_rule_id || null,
    night_outcome_rule_id: outcomeRuleId,
    lifecycle_status:
      result.state.status ||
      (['no_data', 'incomplete_telemetry'].includes(worstState) ? 'HELD' : 'NORMAL'),
    rule_category:
      outcomeRule?.category || (worstState === 'incomplete_telemetry' ? 'DATA_QUALITY' : null),
    health_status:
      outcomeRule?.health ||
      (['no_data', 'incomplete_telemetry'].includes(worstState) ? 'UNKNOWN' : 'NORMAL'),
    fault_code:
      outcomeRule?.health === 'NORMAL'
        ? null
        : outcomeRule?.label ||
          (worstState === 'incomplete_telemetry'
            ? 'INCOMPLETE_TELEMETRY'
            : finalDecision.fault_code || null),
    fault_domain:
      outcomeRule?.domain || (worstState === 'incomplete_telemetry' ? 'data_quality' : null),
    severity:
      outcomeRule?.severity ||
      (hasPendingCandidate ||
      hasUnconfirmedEvidence ||
      ['no_data', 'incomplete_telemetry', 'warning'].includes(worstState)
        ? 'warning'
        : 'normal'),
    priority: outcomeRule?.priority || null,
    classification_evidence: {
      operation_replay: true,
      observation_count: result.observationCount,
      classifiable_count: result.classifiableCount,
      classified_decision_count: result.classifiedDecisionCount,
      unclassified_count: result.unclassifiedCount,
      held_count: result.heldCount,
      explicit_e2_count: Number(result.explicitE2Count || 0),
      explicit_e2_confirmed: result.explicitE2Confirmed === true,
      first_explicit_e2_at: result.firstExplicitE2At,
      last_explicit_e2_at: result.lastExplicitE2At,
      first_classified_at: result.firstClassifiedAt,
      last_classified_at: result.lastClassifiedAt,
      final_lifecycle: result.state,
      outcome_decision: evidenceDecision,
    },
    rule_counts: Object.fromEntries(
      RULE_IDS.map((ruleId) => [ruleId, Number(result.ruleCounts[ruleId] || 0)]),
    ),
    candidate_rule_counts: Object.fromEntries(
      RULE_IDS.map((ruleId) => [ruleId, Number(result.candidateRuleCounts[ruleId] || 0)]),
    ),
    lifecycle_counts: result.lifecycleCounts,
    classification_replayed_at: replayedAt,
  };
}

function aliasesFor(node) {
  return [
    ...new Set(
      [node.identity_key, node.lantern_id, node.eui64, node.node_id, node.otbr_id]
        .map(token)
        .filter(Boolean),
    ),
  ];
}

function nodeAliasIndex(nodes) {
  const result = new Map();
  nodes.forEach((node) =>
    aliasesFor(node).forEach((alias) => {
      if (!result.has(alias)) result.set(alias, node);
    }),
  );
  return result;
}

async function rawObservationsForBatch(nodes, from, to, transaction) {
  const aliases = [...new Set(nodes.flatMap(aliasesFor))];
  if (!aliases.length) return new Map();
  const [heartbeatRows, selmosRows] = await Promise.all([
    sequelize.query(
      `
      SELECT h.*
      FROM heartbeats h
      WHERE h.created_at >= :from AND h.created_at <= :to
        AND (
          coalesce(h.node_id, '') IN (:aliases)
          OR coalesce(h.otbr_id, '') IN (:aliases)
        )
      ORDER BY h.created_at ASC, h.node_id ASC
    `,
      { replacements: { from, to, aliases }, type: QueryTypes.SELECT, transaction },
    ),
    sequelize.query(
      `
      SELECT s.*,
        coalesce(s.refresh_time, s.generate_time) AS observed_at
      FROM selmos_heartbeats s
      WHERE s.refresh_time >= :from
        AND s.refresh_time <= :to
        AND coalesce(s.node_id, '') IN (:aliases)
      ORDER BY observed_at ASC, s.node_id ASC
    `,
      { replacements: { from, to, aliases }, type: QueryTypes.SELECT, transaction },
    ),
  ]);
  const index = nodeAliasIndex(nodes);
  const byIdentity = new Map(nodes.map((node) => [token(node.identity_key), []]));

  heartbeatRows.forEach((row) => {
    const node = index.get(token(row.node_id)) || index.get(token(row.otbr_id));
    if (!node) return;
    const observation = normalizeKafkaHeartbeat(
      {
        ...row,
        timestamp: asDate(row.created_at)?.toISOString(),
        time_stamp: undefined,
      },
      { receivedAt: row.created_at },
    );
    observation.data_source = 'HISTORICAL_HEARTBEAT_DB';
    observation.source_context = {
      ...observation.source_context,
      replay_source: 'heartbeats',
      original_time_stamp: row.time_stamp || null,
    };
    byIdentity.get(token(node.identity_key)).push(observation);
  });

  selmosRows.forEach((row) => {
    const node = index.get(token(row.node_id));
    if (!node) return;
    const observation = normalizeHistoricalSelmosHeartbeat(row);
    observation.data_source = 'HISTORICAL_SELMOS_DB';
    byIdentity.get(token(node.identity_key)).push(observation);
  });

  /*
   * Fallback for nodes whose telemetry never reached the legacy tables.
   *
   * The two queries above are the only sources this replay had, and a node
   * that publishes solely on the canonical stream has rows in neither: it
   * replays with zero observations and lands on `worst_state = 'no_data'`,
   * whatever it actually reported. RND TESTING 01 spent the whole of
   * 2026-09-16 carrying an ACTIVE R12 power loss, sent 50 canonical
   * heartbeats, and the night review filed it under No Data -- while its
   * `heartbeat_count` column, written by a service that DOES see the
   * canonical stream, read 75.
   *
   * Measured for that night: 24,742 identities had legacy rows, 20,813 had
   * canonical observations, and 11 had canonical ONLY. The overlap is why
   * this is a per-node fallback and not a third source merged for everyone --
   * for the 20,802 nodes written to both, the same heartbeat would be
   * classified twice.
   *
   * The stored `canonical_payload` is the very observation the live engine
   * classified, in the engine's own vocabulary, so it needs no
   * re-normalisation the way the two legacy shapes do.
   */
  const canonicalOnly = nodes.filter((node) => !byIdentity.get(token(node.identity_key))?.length);
  if (canonicalOnly.length) {
    const canonicalAliases = [...new Set(canonicalOnly.flatMap(aliasesFor))];
    const canonicalRows = await sequelize.query(
      `
      SELECT o.identity_key, o.canonical_payload
      FROM canonical_node_observations o
      WHERE o.source_timestamp >= :from
        AND o.source_timestamp <= :to
        -- Bare equality, no upper(): identity keys are stored already
        -- uppercased (same convention the two queries above rely on) and this
        -- is what lets the (identity_key, source_timestamp) index serve it.
        AND coalesce(o.identity_key, '') IN (:aliases)
      ORDER BY o.source_timestamp ASC, o.id ASC
    `,
      {
        replacements: { from, to, aliases: canonicalAliases },
        type: QueryTypes.SELECT,
        transaction,
      },
    );

    const canonicalIndex = nodeAliasIndex(canonicalOnly);
    canonicalRows.forEach((row) => {
      const node = canonicalIndex.get(token(row.identity_key));
      if (!node) return;
      const payload = row.canonical_payload;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
      byIdentity.get(token(node.identity_key)).push({ ...payload });
    });
  }

  return byIdentity;
}

async function persistReplayRecords(operationDate, records, transaction) {
  if (!records.length) return;
  await sequelize.query(
    `
      UPDATE night_operation_lantern_daily AS daily
      SET
        worst_state = replay.worst_state,
        classification_authority = replay.classification_authority,
        rule_version = replay.rule_version,
        config_version = replay.config_version,
        normalizer_version = replay.normalizer_version,
        active_rule_id = replay.active_rule_id,
        candidate_rule_id = replay.candidate_rule_id,
        night_outcome_rule_id = replay.night_outcome_rule_id,
        lifecycle_status = replay.lifecycle_status,
        rule_category = replay.rule_category,
        health_status = replay.health_status,
        fault_code = replay.fault_code,
        fault_domain = replay.fault_domain,
        severity = replay.severity,
        priority = replay.priority,
        classification_evidence = replay.classification_evidence,
        rule_counts = replay.rule_counts,
        candidate_rule_counts = replay.candidate_rule_counts,
        lifecycle_counts = replay.lifecycle_counts,
        classification_replayed_at = replay.classification_replayed_at,
        updated_at = now()
      FROM jsonb_to_recordset(CAST(:records AS jsonb)) AS replay(
        identity_key text,
        worst_state text,
        classification_authority text,
        rule_version text,
        config_version text,
        normalizer_version text,
        active_rule_id text,
        candidate_rule_id text,
        night_outcome_rule_id text,
        lifecycle_status text,
        rule_category text,
        health_status text,
        fault_code text,
        fault_domain text,
        severity text,
        priority integer,
        classification_evidence jsonb,
        rule_counts jsonb,
        candidate_rule_counts jsonb,
        lifecycle_counts jsonb,
        classification_replayed_at timestamptz
      )
      WHERE daily.operation_date = :operation_date::date
        AND upper(daily.identity_key) = replay.identity_key
    `,
    {
      replacements: {
        operation_date: operationDate,
        records: json(records),
      },
      type: QueryTypes.UPDATE,
      transaction,
    },
  );
}

export async function replayNightOperationV2ForDate(operationDate, options = {}) {
  const transaction = options.transaction || null;
  const from = asDate(options.from);
  const to = asDate(options.to);
  if (!from || !to || from >= to)
    throw new Error('Night V2 replay requires a valid from/to window');
  const nodes = await NightOperationLanternDaily.findAll({
    where: { operation_date: operationDate },
    raw: true,
    transaction,
    order: [['identity_key', 'ASC']],
  });
  const results = [];
  for (let offset = 0; offset < nodes.length; offset += BATCH_SIZE) {
    const batch = nodes.slice(offset, offset + BATCH_SIZE);
    const observations = await rawObservationsForBatch(batch, from, to, transaction);
    batch.forEach((node) => {
      results.push(
        replayNightlyV2Node(node, observations.get(token(node.identity_key)) || [], options.config),
      );
    });
  }
  addAreaBlackouts(results, to, options.config);
  const replayedAt = new Date();
  const records = results.map((result) => nightlyReplayRecord(result, replayedAt));
  if (options.persist !== false) {
    for (let offset = 0; offset < records.length; offset += BATCH_SIZE) {
      await persistReplayRecords(
        operationDate,
        records.slice(offset, offset + BATCH_SIZE),
        transaction,
      );
    }
  }
  const counts = records.reduce((summary, record) => {
    increment(summary, record.worst_state);
    return summary;
  }, {});
  const ruleCounts = Object.fromEntries(
    RULE_IDS.map((ruleId) => [
      ruleId,
      records.reduce((sum, record) => sum + Number(record.rule_counts[ruleId] || 0), 0),
    ]),
  );
  const candidateRuleCounts = Object.fromEntries(
    RULE_IDS.map((ruleId) => [
      ruleId,
      records.reduce((sum, record) => sum + Number(record.candidate_rule_counts[ruleId] || 0), 0),
    ]),
  );
  return {
    operation_date: operationDate,
    classification_authority: NIGHT_V2_AUTHORITY,
    rule_version: RULE_ENGINE_VERSION,
    config_version: options.config?.version || DEFAULT_V2_CONFIG.version,
    replayed_at: replayedAt.toISOString(),
    persisted: options.persist !== false,
    processed: records.length,
    counts,
    rule_counts: ruleCounts,
    candidate_rule_counts: candidateRuleCounts,
  };
}
