/*
 * The lantern rows the maps are built from: the database query, the per-row
 * classification and the visualization response.
 *
 * Moved verbatim out of analyticsController.js (split 30 Oct 2026). That file
 * still exports every name it did, so its importers are unchanged.
 */
import sequelize from '../../config/db.js';
import { QueryTypes } from 'sequelize';
import { getStoredOrLiveSelmosOverviewPoints } from '../../services/selmosSyncService.js';
import { isSelmosMergeEnabled } from '../../services/selmosService.js';
import { isCanonicalOwnedNode } from '../../config/canonicalOwnedNodes.js';
import {
  ANALYTICS_NODES_CTE,
  clampInt,
  HIGH_VOLTAGE_THRESHOLD,
  isActualLanternOn,
  isExpectedLanternOn,
  isFreshObservationTime,
  isUsableObservationTime,
  LOW_VOLTAGE_THRESHOLD,
  makeAnalyticsNodeFilter,
  nullableRegister,
  toBoolean,
  toNumber,
} from './shared.js';
import { applyFreshRuleStateOverlay } from './ruleStateOverlay.js';
import { withoutReplacedEntries } from '../../services/replacedRegisterEntries.js';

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

// Lantern state and data freshness are two separate facts, and this resolver
// only answers the first one. A silent controller does not change what the
// lantern was last observed doing, so the state below is the last reading's
// state whether that reading arrived a minute or a day ago. "Is this reading
// current?" is answered by `stale`/`availability_status`/`telemetry_time_status`
// alongside it. Only a lantern that has never reported has no state to keep.
function currentStateForLanternRow(
  row = {},
  state = classifyLanternVisualizationRow(row),
  nowMs = Date.now(),
) {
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
  const activeRuleId = String(row.active_rule_id || '')
    .trim()
    .toUpperCase();
  if (row.classification_authority === 'streetlight_rule_engine_v2') {
    const issueByRule = {
      R04: 'day_burning',
      R05: 'sensor_fault',
      R06: 'node_fault',
      R07: 'sensor_fault',
      R08: 'faulty',
      R09: 'faulty',
      R10: 'supply_fault',
      R11: 'supply_fault',
      R12: 'power_loss',
      R13: 'blackout',
      R14: 'asset_fault',
      R15: 'supply_fault',
      R16: 'incomplete_telemetry',
      R18: 'faulty',
      R17: 'node_fault',
      // Node Degraded (27 Oct): drawn as the node problem, counted on its own row.
      R21: 'node_fault',
      R22: 'node_fault',
    };
    const ruleActive = row.lifecycle_status === 'ACTIVE' && Boolean(activeRuleId);
    const issueStatus = evaluated && ruleActive ? issueByRule[activeRuleId] || null : null;
    return {
      hasData,
      powerCut: evaluated && ruleActive && activeRuleId === 'R12',
      // R10 is absent on purpose -- under-voltage is a warning, not a supply
      // fault, so it must not raise this flag or any rollup built from it.
      supplyFault: evaluated && ruleActive && ['R11', 'R12', 'R15'].includes(activeRuleId),
      faulty: evaluated && ruleActive && ['R08', 'R09'].includes(activeRuleId),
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
  // A day burner is the rule engine's (R04, above); a row it has not judged
  // is not one.
  const dayBurning = false;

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
  if (type === 'power_loss')
    return row.power_loss_reason || 'Individual electrical power loss confirmed';
  if (type === 'supply_fault')
    return `Measured voltage ${toNumber(row.vrms)}V is outside the ${LOW_VOLTAGE_THRESHOLD}-${HIGH_VOLTAGE_THRESHOLD}V range`;
  if (type === 'late_on') return 'Expected ON but lantern output is still OFF';
  if (type === 'day_burning')
    return `Electrically ON at ${toNumber(row.pwr)}W while the timetable expects OFF`;
  if (type === 'power_cut') return row.ack_code || row.heartbeat_status || 'Power cut / AC missing';
  if (type === 'faulty')
    return row.lantern_status || row.ack_code || row.heartbeat_status || 'Lantern fault';
  return row.lantern_status || row.ack_code || row.heartbeat_status || 'Incident';
}

function incidentSeverity(type) {
  if (type === 'blackout') return 'critical';
  if (type === 'power_loss') return 'critical';
  if (
    type === 'supply_fault' ||
    type === 'late_on' ||
    type === 'power_cut' ||
    type === 'day_burning'
  )
    return 'warning';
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

  const features = rows
    .map((row) => {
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
      bucket.affected_count +=
        state.blackout || state.lateOn || state.faulty || state.supplyFault || state.powerCut
          ? 1
          : 0;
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
        geometry:
          Number.isFinite(lat) && Number.isFinite(lon)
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
          health_status: state.dayBurning ? 'NODE_FAULT' : row.health_status || null,
          fault_code: state.dayBurning ? 'DAY_BURNING_OBSERVED' : row.fault_code || null,
          fault_domain: state.dayBurning ? 'node_controller' : row.fault_domain || null,
          severity: state.dayBurning ? 'major' : row.severity || null,
          confidence: row.confidence ?? null,
          confidence_level: row.confidence_level || null,
          state_reason: state.dayBurning
            ? `Electrically ON at ${toNumber(row.pwr)}W while timetable expects OFF; reported dim is ${row.dim_level ?? row.brightness ?? 'unknown'}%`
            : row.state_reason || null,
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
    })
    .filter((feature) => feature.geometry);

  const parlimen_breakdown = [...parlimenMap.values()].sort(
    (a, b) => b.lantern_blackout - a.lantern_blackout || a.parlimen.localeCompare(b.parlimen),
  );
  const affected_zones = [...parlimenMap.values()]
    .filter((row) => row.affected_count > 0 || row.lantern_blackout > 0 || row.lantern_late_on > 0)
    .map(({ latest_update_ms, ...row }) => row)
    .sort(
      (a, b) =>
        b.lantern_blackout + b.lantern_late_on - (a.lantern_blackout + a.lantern_late_on) ||
        b.affected_count - a.affected_count ||
        a.parlimen.localeCompare(b.parlimen),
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
    worst_area:
      affected_zones[0] || parlimen_breakdown.find((row) => row.lantern_blackout > 0) || null,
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
  const rows = await sequelize.query(
    `${ANALYTICS_NODES_CTE}
    SELECT *
    FROM classified
    ${whereSql}
  `,
    { replacements, type: QueryTypes.SELECT },
  );

  if (isSelmosMergeEnabled() && query?.include_selmos !== 'false')
    try {
      const selmosPoints = await getStoredOrLiveSelmosOverviewPoints(query, {
        includeDetails: false,
      });
      const existing = new Map();
      rows.forEach((row, index) => {
        const identity = String(row.lantern_id || row.node_id || row.eui64 || '')
          .trim()
          .toUpperCase();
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
        const key = String(point.node_id || point.lantern_id || '')
          .trim()
          .toUpperCase();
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
          lantern_fault_label:
            point.lantern_fault_label ||
            (point.lantern_faulty ? 'Full dim with active power below 10W' : null),
          lantern_fault_status:
            point.lantern_fault_status || (point.lantern_faulty ? 'ACTIVE' : 'NORMAL'),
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

  // A silent entry on a pole another node now reports from (a swapped node)
  // is neither drawn nor counted, as in Historical (replacedRegisterEntries).
  const kept = await withoutReplacedEntries(rows);

  await applyFreshRuleStateOverlay(kept);

  return kept;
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

// Used by the other analytics modules.
export {
  buildLanternVisualizationResponse,
  incidentSeverity,
  latestUpdateMs,
  makeEmptyLanternFrame,
  normalizeSummaryRows,
  parseVisualizationReplayRange,
  queryLanternVisualizationRows,
};
