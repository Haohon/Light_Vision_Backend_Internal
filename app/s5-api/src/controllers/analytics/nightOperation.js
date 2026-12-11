/*
 * The night review: classification, the stored nights, the summary, warnings
 * and the 7/30-day trend.
 *
 * Moved verbatim out of analyticsController.js (split 30 Oct 2026). That file
 * still exports every name it did, so its importers are unchanged.
 */
import crypto from 'node:crypto';
import sequelize from '../../config/db.js';
import { QueryTypes } from 'sequelize';
import { generateNightOperationDaily } from '../../services/nightOperationDailyService.js';
import {
  forgetOtherLogic,
  keepNightLatePowerOn,
  keepNightSections,
  nightChangeCounts,
  nightTrendCacheReady,
  readNightSections,
  readNightTrendRows,
  storeNightTrendRow,
} from '../../services/nightTrendCache.js';
import { heavyAnalyticsLane } from '../../utils/requestLane.js';
import { nightStatusBucket } from '../../services/nightStatusAnalytics.js';
import { controllerOutputsAt } from '../../services/lampFaultNodeOutputs.js';
import { LAMP_DARK_BELOW_W, isLitByPower } from '../../services/engineLampBand.js';
import {
  classifyNightLantern,
  nightClassificationContext,
  nightControllerFaults,
  nightStateDimensions,
} from '../../services/nightStateDimensions.js';
import { groupRecord } from '../../services/blackoutClusterService.js';
import {
  accumulatorWindow,
  ANALYTICS_NODES_CTE,
  clampInt,
  findProfile,
  formatMalaysiaDate,
  HIGH_POWER_RATIO,
  HIGH_VOLTAGE_THRESHOLD,
  isExpectedLanternOn,
  LANTERN_RATED_POWER_WATTS,
  LOW_POWER_FACTOR_THRESHOLD,
  LOW_POWER_RATIO,
  LOW_VOLTAGE_THRESHOLD,
  makeNightOperationNodeFilter,
  nightOperationFilters,
  nightOperationTrendDates,
  nightOperationWindow,
  normalizedParlimenSql,
  normalizeParlimenFilter,
  normalizeTargetClass,
  normalizeText,
  POWER_LOSS_VOLTAGE_THRESHOLD,
  profileArray,
  profileExpectedForNow,
  SLA_TARGET_PCT,
  SWITCH_ON_GRACE_MINUTES,
  toBoolean,
  toNumber,
} from './shared.js';
import { historicalBlackoutGroups } from './historical.js';
import {
  hasRequiredNightKwhReports,
  identityKeysForRow,
  makeKwhQueryParts,
  mapKwhRowsByIdentity,
} from './kwh.js';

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
  const rows = await sequelize.query(
    `
    SELECT operation_date
    FROM (
      SELECT DISTINCT d.operation_date::text AS operation_date
      FROM night_operation_lantern_daily d
      ${whereFilters.length ? `WHERE ${whereFilters.join(' AND ')}` : ''}
      ORDER BY d.operation_date::text DESC
      ${explicitRange ? '' : 'LIMIT :requested_days'}
    ) completed_dates
    ORDER BY operation_date ASC
  `,
    {
      replacements: queryReplacements,
      type: QueryTypes.SELECT,
    },
  );

  return rows.map((row) => row.operation_date).filter(Boolean);
}

function isNightHeartbeatFault(row = {}) {
  const status = normalizeText(
    row.night_heartbeat_status || row.night_ack_code || row.heartbeat_status || row.ack_code,
  );
  const lanternStatus = normalizeText(row.lantern_status);
  return (
    toNumber(row.lantern_fault) === 1 ||
    lanternStatus === 'FAULTY' ||
    ['E3', 'FAULT', 'FAULTED', 'SENSOR_FAULT', 'POWER_ANOMALY', 'ABNORMAL'].includes(status)
  );
}

function isNightPowerCut(row = {}) {
  const status = normalizeText(
    row.night_heartbeat_status || row.night_ack_code || row.heartbeat_status || row.ack_code,
  );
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
  const status = normalizeText(
    row.night_heartbeat_status || row.night_ack_code || row.heartbeat_status || row.ack_code,
  );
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
  const status = normalizeText(
    row.night_heartbeat_status || row.night_ack_code || row.heartbeat_status || row.ack_code,
  );
  const lanternStatus = normalizeText(row.lantern_status);
  const power = toNumber(row.night_pwr ?? row.pwr);
  const brightness = toNumber(row.night_brightness ?? row.brightness);
  return (
    toBoolean(row.is_faulty) === true ||
    toNumber(row.lantern_fault) === 1 ||
    lanternStatus === 'FAULTY' ||
    ['E3', 'FAULT', 'FAULTED', 'POWER_ANOMALY', 'ABNORMAL'].includes(status) ||
    (brightness >= 100 && power < LAMP_DARK_BELOW_W)
  );
}

function nightSummaryStatusKey(status = '') {
  return status === 'lantern_fault' ? 'lantern_faults' : status;
}

function isNightFaultStatus(status = '') {
  return [
    'critical',
    'lantern_fault',
    'supply_fault',
    'sensor_fault',
    'node_fault',
    'fault',
  ].includes(status);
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
  const actualOn = isLitByPower(actualPower);
  const actualDim =
    toNumber(row.night_brightness ?? row.brightness) > 0 &&
    toNumber(row.night_brightness ?? row.brightness) < 100;
  const powerCut = isNightPowerCut(row);
  const lanternFault = !powerCut && isNightLanternFault(row);
  const supplyFault = !powerCut && !lanternFault && isNightSupplyFault(row);
  const sensorFault = !powerCut && !lanternFault && !supplyFault && isNightSensorFault(row);
  const nodeFault =
    !powerCut && !lanternFault && !supplyFault && !sensorFault && isNightNodeFault(row);
  const failedToTurnOn =
    expectedOn &&
    !actualOn &&
    !powerCut &&
    !lanternFault &&
    !supplyFault &&
    !sensorFault &&
    !nodeFault;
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
  const status = String(value || '')
    .trim()
    .toLowerCase();
  if (['active', 'resolved', 'acknowledged'].includes(status)) return status;
  return status || 'info';
}

function warningSeverity(type) {
  if (['FAILED_TO_TURN_ON', 'FAILED_TO_TURN_OFF', 'ZCD_FAULT', 'SENSOR_FAULT'].includes(type))
    return 'high';
  if (
    ['NO_HEARTBEAT_DURING_OPERATION', 'LOW_VOLTAGE', 'HIGH_VOLTAGE', 'HIGH_POWER_ANOMALY'].includes(
      type,
    )
  )
    return 'medium';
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
    linked_alert_id: row.linked_alert_id ?? null,
    source: row.source || patch.source || 's5',
    status: normalizeAlertStatus(row.linked_alert_status || patch.status),
  };
}

function warningRowsForNightOperation(row = {}, kwh = {}, window = {}) {
  const warnings = [];
  const referenceDate = window.to instanceof Date ? window.to : new Date();
  const profileSource = profileArray(row.node_profiles).length
    ? 'lantern'
    : profileArray(row.group_profiles).length
      ? 'group'
      : 'fallback';
  const activeProfile =
    row.node_active_profile ?? row.auto_profile ?? row.group_active_profile ?? 0;
  const profile = findProfile(
    profileSource === 'lantern' ? row.node_profiles : row.group_profiles,
    activeProfile,
  );
  const expected = profile
    ? profileExpectedForNow(profile, referenceDate)
    : {
        expectedOn: isExpectedLanternOn(row, referenceDate),
        dim: isExpectedLanternOn(row, referenceDate) ? 100 : 0,
      };
  const classification = classifyNightOperationRow(row, kwh);
  const hasNightHeartbeat = classification.missingHeartbeat === false;
  const kwhComplete = hasRequiredNightKwhReports(kwh);
  const actualPower = toNumber(row.night_pwr ?? row.pwr);
  const actualOn = hasNightHeartbeat ? isLitByPower(actualPower) : null;
  const expectedState = expected.expectedOn
    ? `ON${Number.isFinite(Number(expected.dim)) ? ` ${Number(expected.dim).toFixed(0)}%` : ''}`
    : 'OFF';

  if (classification.missingHeartbeat) {
    warnings.push(
      makeWarningRow('NO_HEARTBEAT_DURING_OPERATION', row, {
        time: window.to?.toISOString?.() || null,
        expected_state: 'Heartbeat report during operation window',
        actual_reading: {
          source: 'heartbeat',
          window_from: window.from?.toISOString?.() || null,
          window_to: window.to?.toISOString?.() || null,
        },
        status: 'info',
      }),
    );
  }

  if (!kwhComplete) {
    warnings.push(
      makeWarningRow('NO_KWH_REPORT', row, {
        time: kwh.latest_update_at || window.to?.toISOString?.() || null,
        expected_state: 'Evening and morning cumulative kWh reports',
        actual_reading: {
          source: 'kWh report',
          morning_update_at: kwh.morning_update_at || null,
          evening_update_at: kwh.night_evening_update_at || kwh.evening_update_at || null,
        },
        status: 'info',
      }),
    );
  }

  if (
    hasNightHeartbeat &&
    expected.expectedOn &&
    !actualOn &&
    !isNightHeartbeatFault(row) &&
    !isNightPowerCut(row)
  ) {
    warnings.push(
      makeWarningRow('FAILED_TO_TURN_ON', row, {
        expected_state: expectedState,
        actual_reading: {
          source: 'heartbeat',
          pwr: row.night_pwr ?? null,
          expected_profile_source: profileSource,
          expected_dim: expected.dim ?? null,
        },
      }),
    );
  }

  if (
    hasNightHeartbeat &&
    !expected.expectedOn &&
    actualOn &&
    !isNightHeartbeatFault(row) &&
    !isNightPowerCut(row)
  ) {
    warnings.push(
      makeWarningRow('FAILED_TO_TURN_OFF', row, {
        expected_state: expectedState,
        actual_reading: {
          source: 'heartbeat',
          pwr: row.night_pwr ?? null,
          expected_profile_source: profileSource,
          expected_dim: expected.dim ?? null,
        },
      }),
    );
  }

  if (
    hasNightHeartbeat &&
    expected.expectedOn &&
    actualOn &&
    actualPower < LANTERN_RATED_POWER_WATTS * LOW_POWER_RATIO
  ) {
    warnings.push(
      makeWarningRow('LOW_POWER_WHILE_ON', row, {
        expected_state: expectedState,
        actual_reading: {
          source: 'heartbeat',
          pwr: row.night_pwr ?? null,
          threshold_w: Number((LANTERN_RATED_POWER_WATTS * LOW_POWER_RATIO).toFixed(2)),
        },
      }),
    );
  }

  if (
    hasNightHeartbeat &&
    expected.expectedOn &&
    actualOn &&
    actualPower > LANTERN_RATED_POWER_WATTS * HIGH_POWER_RATIO
  ) {
    warnings.push(
      makeWarningRow('HIGH_POWER_ANOMALY', row, {
        expected_state: expectedState,
        actual_reading: {
          source: 'heartbeat',
          pwr: row.night_pwr ?? null,
          threshold_w: Number((LANTERN_RATED_POWER_WATTS * HIGH_POWER_RATIO).toFixed(2)),
        },
      }),
    );
  }

  const voltage = toNumber(row.night_vrms);
  if (hasNightHeartbeat && voltage > 0 && voltage < LOW_VOLTAGE_THRESHOLD) {
    warnings.push(
      makeWarningRow('LOW_VOLTAGE', row, {
        actual_reading: {
          source: 'heartbeat',
          vrms: row.night_vrms,
          threshold_v: LOW_VOLTAGE_THRESHOLD,
        },
      }),
    );
  }

  if (hasNightHeartbeat && voltage > HIGH_VOLTAGE_THRESHOLD) {
    warnings.push(
      makeWarningRow('HIGH_VOLTAGE', row, {
        actual_reading: {
          source: 'heartbeat',
          vrms: row.night_vrms,
          threshold_v: HIGH_VOLTAGE_THRESHOLD,
        },
      }),
    );
  }

  const pf = toNumber(row.night_pf);
  if (hasNightHeartbeat && pf > 0 && pf < LOW_POWER_FACTOR_THRESHOLD) {
    warnings.push(
      makeWarningRow('ABNORMAL_POWER_FACTOR', row, {
        actual_reading: {
          source: 'heartbeat',
          pf: row.night_pf,
          threshold: LOW_POWER_FACTOR_THRESHOLD,
        },
      }),
    );
  }

  if (hasNightHeartbeat && toNumber(row.night_gps_timefix) === 0) {
    warnings.push(
      makeWarningRow('GPS_TIME_INVALID', row, {
        actual_reading: { source: 'heartbeat', gps_timefix: row.night_gps_timefix },
      }),
    );
  }

  if (hasNightHeartbeat && toNumber(row.night_zcd) > 0) {
    warnings.push(
      makeWarningRow('ZCD_FAULT', row, {
        actual_reading: { source: 'heartbeat', zcd: row.night_zcd },
      }),
    );
  }

  const hasVsensorReading = row.night_vsensor !== null && row.night_vsensor !== undefined;
  if (
    hasNightHeartbeat &&
    ((hasVsensorReading && toNumber(row.night_vsensor) <= 0) ||
      normalizeText(row.night_ack_code).includes('SENSOR'))
  ) {
    warnings.push(
      makeWarningRow('SENSOR_FAULT', row, {
        actual_reading: {
          source: 'heartbeat',
          vsensor: row.night_vsensor ?? null,
          ack_code: row.night_ack_code || null,
        },
      }),
    );
  }

  return warnings;
}

function filterWarnings(items = [], query = {}) {
  const severity = String(query.severity || '')
    .trim()
    .toLowerCase();
  if (!severity || severity === 'all') return items;
  return items.filter((item) => item.severity === severity);
}

async function getNightOperationDataset(query = {}, window = nightOperationWindow(query)) {
  const { from, to } = window;
  const { whereSql, replacements: nodeReplacements } = makeNightOperationNodeFilter(query);

  const [nodeRows, kwhRows] = await Promise.all([
    sequelize.query(
      `${ANALYTICS_NODES_CTE}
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
    `,
      {
        replacements: { ...nodeReplacements, from, to },
        type: QueryTypes.SELECT,
      },
    ),
    (async () => {
      const { baseCte, replacements } = makeKwhQueryParts(query, { from, to });
      return sequelize.query(
        `${baseCte}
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
      `,
        { replacements, type: QueryTypes.SELECT },
      );
    })(),
  ]);

  const kwhByKey = mapKwhRowsByIdentity(kwhRows);
  const rows = nodeRows.map((row) => ({
    row,
    kwh:
      identityKeysForRow(row)
        .map((key) => kwhByKey.get(key))
        .find(Boolean) || {},
  }));
  const warnings = rows.flatMap(({ row, kwh }) =>
    warningRowsForNightOperation(row, kwh, { from, to }),
  );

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

  summary.fault =
    summary.critical +
    summary.supply_fault +
    summary.sensor_fault +
    summary.node_fault +
    summary.lantern_faults;
  summary.active_warnings = summary.warning + summary.fault;
  summary.power_loss = 0;
  summary.blackout = 0;

  const complianceBase = summary.total_lanterns - summary.no_data;
  summary.operation_compliance_pct =
    complianceBase > 0 ? Number(((summary.normal / complianceBase) * 100).toFixed(1)) : 0;
  summary.heartbeat_reporting_rate_pct =
    summary.total_lanterns > 0
      ? Number(
          (
            ((summary.total_lanterns - summary.missing_heartbeat) / summary.total_lanterns) *
            100
          ).toFixed(1),
        )
      : 0;
  summary.uptime_pct = summary.heartbeat_reporting_rate_pct;
  summary.sla_performance_pct = summary.operation_compliance_pct;
  summary.sla_status =
    summary.total_lanterns > 0
      ? summary.sla_performance_pct >= SLA_TARGET_PCT
        ? 'met'
        : 'missed'
      : 'no_data';
  summary.total_night_kwh = Number(summary.total_night_kwh.toFixed(3));
  summary.avg_night_kwh =
    summary.total_lanterns > 0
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
  return (
    Object.entries(warningTypes).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ||
    null
  );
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
  const rows = await sequelize.query(
    `
    SELECT d.operation_date::text AS operation_date
    FROM night_operation_lantern_daily d
    ${whereSql}
    GROUP BY d.operation_date
    ORDER BY d.operation_date DESC
    LIMIT 1
  `,
    {
      replacements,
      type: QueryTypes.SELECT,
    },
  );
  return rows[0]?.operation_date || null;
}

/*
 * Every night with a stored report, for the Statistics calendar. A date
 * without one makes /night-operation-summary rebuild the night live from raw
 * heartbeats, so the calendar offers only these. A loose index scan (one
 * probe of the operation_date index per night, ~15 ms) because a DISTINCT
 * reads all of the 5.8 GB table. Fleet-wide: the night job stores every
 * lantern for a date at once. Cached briefly; the 07:05 and 09:20 jobs add
 * at most one date a day.
 */
const STORED_NIGHT_DATES_TTL_MS = 2 * 60 * 1000;
let storedNightDatesCache = null;

async function storedNightOperationDates() {
  if (storedNightDatesCache && Date.now() - storedNightDatesCache.at < STORED_NIGHT_DATES_TTL_MS) {
    return storedNightDatesCache.dates;
  }
  const rows = await sequelize.query(
    `
    WITH RECURSIVE stored AS (
      (SELECT operation_date FROM night_operation_lantern_daily ORDER BY operation_date LIMIT 1)
      UNION ALL
      SELECT (
        SELECT n.operation_date
        FROM night_operation_lantern_daily n
        WHERE n.operation_date > stored.operation_date
        ORDER BY n.operation_date
        LIMIT 1
      )
      FROM stored
      WHERE stored.operation_date IS NOT NULL
    )
    SELECT operation_date::text AS operation_date
    FROM stored
    WHERE operation_date IS NOT NULL
    ORDER BY operation_date
  `,
    { type: QueryTypes.SELECT },
  );
  const dates = rows.map((row) => row.operation_date).filter(Boolean);
  storedNightDatesCache = { at: Date.now(), dates };
  return dates;
}

export async function nightOperationDates(req, res, next) {
  try {
    const dates = await storedNightOperationDates();
    res.json({
      // operation_date D is the night from D-1 19:00 to D 07:00 (MYT).
      dates,
      earliest: dates[0] || null,
      latest: dates.at(-1) || null,
    });
  } catch (error) {
    next(error);
  }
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
  const nodeDegraded = toNumber(row.node_degraded);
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
  const fault =
    critical +
    blackout +
    supplyFault +
    sensorFault +
    nodeFault +
    dayBurner +
    assetFault +
    lanternFault;
  const totalNightKwh = Number(toNumber(row.total_night_kwh).toFixed(3));
  const complianceBase = totalLanterns - noData - incompleteTelemetry;
  const operationCompliancePct =
    complianceBase > 0 ? Number(((normal / complianceBase) * 100).toFixed(1)) : 0;
  const heartbeatReportingRatePct =
    totalLanterns > 0 ? Number((((totalLanterns - noData) / totalLanterns) * 100).toFixed(1)) : 0;

  return {
    total_lanterns: totalLanterns,
    normal_on: toNumber(row.normal_on),
    normal_off: toNumber(row.normal_off),
    other: toNumber(row.other),
    normal,
    warning,
    under_voltage: underVoltage,
    node_degraded: nodeDegraded,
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
    avg_consumption_accumulator_kwh:
      totalLanterns > 0 ? Number((totalNightKwh / totalLanterns).toFixed(3)) : 0,
    heartbeat_reporting_rate_pct: heartbeatReportingRatePct,
    uptime_pct: heartbeatReportingRatePct,
    sla_target_pct: SLA_TARGET_PCT,
    sla_performance_pct: operationCompliancePct,
    sla_status:
      totalLanterns > 0 ? (operationCompliancePct >= SLA_TARGET_PCT ? 'met' : 'missed') : 'no_data',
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
  const [
    summaryRows,
    detailRows,
    uptimeByParlimen,
    uptimeByJalan,
    turnOnRows,
    turnOnTimelineRows,
    ruleCountRows,
    controllerRows,
  ] = await Promise.all([
    sequelize.query(
      `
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
      -- Node Degraded (R21 / R22, 27 Oct): a node reporting a failed command
      -- while its lamp obeyed. A warning of its own, not under-voltage.
      count(*) FILTER (WHERE d.worst_state = 'warning' AND d.night_outcome_rule_id IN ('R05', 'R21', 'R22'))::int AS node_degraded,
      count(*) FILTER (WHERE d.worst_state = 'warning' AND (d.night_outcome_rule_id IS NULL OR d.night_outcome_rule_id NOT IN ('R05', 'R10', 'R21', 'R22')))::int AS unclassified,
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
  `,
      {
        replacements: { ...replacements, operation_date: operationDate },
        type: QueryTypes.SELECT,
      },
    ),
    query.summary_only === 'true'
      ? Promise.resolve([])
      : sequelize.query(
          `
        SELECT
          d.identity_key,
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
          -- Stored by the night job since 2026-10-05 (S3: the lantern's own
          -- profile switch-on); the SELMOS derivation for older nights.
          coalesce(d.expected_on_at, CASE
            WHEN d.node_class = 'selmos'
              AND (upper(coalesce(d.expected_state_snapshot, '')) = 'ON' OR coalesce(d.expected_pwm_snapshot, 0) > 0)
            THEN d.window_from
            ELSE NULL
          END) AS expected_on_at,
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
      `,
          {
            replacements: { ...replacements, operation_date: operationDate },
            type: QueryTypes.SELECT,
          },
        ),
    // The two uptime breakdowns are the night report's; the trend never shows them.
    query.summary_only === 'true'
      ? Promise.resolve([])
      : sequelize.query(
          `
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
    `,
          {
            replacements: { ...replacements, operation_date: operationDate },
            type: QueryTypes.SELECT,
          },
        ),
    query.summary_only === 'true'
      ? Promise.resolve([])
      : sequelize.query(
          `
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
    `,
          {
            replacements: { ...replacements, operation_date: operationDate },
            type: QueryTypes.SELECT,
          },
        ),
    sequelize.query(
      `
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
    `,
      {
        replacements: { ...replacements, operation_date: operationDate },
        type: QueryTypes.SELECT,
      },
    ),
    // Each lantern in the hour it switched on AS CLASSIFIED, so the hourly bars
    // add up to the On time and Late On cards. An on-time lantern first heard
    // after the grace, already lit, has no known switch-on time (its delay is
    // null): the report calls it on time, so it is placed at its scheduled
    // switch-on. Bucketed by when it was first heard, it stood among the late
    // hours -- 7 Oct: 76 on s3-gw-58 at 02:00, 92 in all, beside a Late On of 10.
    sequelize.query(
      `
      WITH switched AS (
        SELECT
          d.turn_on_status,
          CASE
            WHEN d.turn_on_status = 'on_time'
              AND d.turn_on_delay_minutes IS NULL
              AND d.expected_on_at IS NOT NULL
            THEN d.expected_on_at
            ELSE d.first_on_at
          END AS switched_on_at
        FROM night_operation_lantern_daily d
        ${whereSql}
          AND d.first_on_at IS NOT NULL
      )
      SELECT
        to_char(date_trunc('hour', switched_on_at AT TIME ZONE 'Asia/Kuala_Lumpur'), 'HH24:00') AS label,
        turn_on_status AS classification,
        count(*)::int AS lanterns
      FROM switched
      GROUP BY date_trunc('hour', switched_on_at AT TIME ZONE 'Asia/Kuala_Lumpur'), turn_on_status
      ORDER BY
        date_trunc('hour', switched_on_at AT TIME ZONE 'Asia/Kuala_Lumpur'),
        CASE turn_on_status WHEN 'on_time' THEN 0 ELSE 1 END
    `,
      {
        replacements: { ...replacements, operation_date: operationDate },
        type: QueryTypes.SELECT,
      },
    ),
    sequelize.query(
      `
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
    `,
      {
        replacements: { ...replacements, operation_date: operationDate },
        type: QueryTypes.SELECT,
      },
    ),
    // The night's lamp faults that may be the controller's (nightStateDimensions).
    sequelize.query(
      `
      SELECT d.identity_key, d.night_outcome_rule_id, d.window_to
      FROM night_operation_lantern_daily d
      ${whereSql}
        AND d.worst_state = 'lantern_fault'
        AND d.night_outcome_rule_id IN ('R08', 'R18')
    `,
      {
        replacements: { ...replacements, operation_date: operationDate },
        type: QueryTypes.SELECT,
      },
    ),
  ]);

  /*
   * A lamp fault the controller caused is a node fault (user rule 2026-10-13,
   * as on the live map): every R18, and an R08 whose controller was holding
   * the lamp off. The stored night files both as lantern_fault, so they move
   * here, in the totals and on each lantern's row.
   */
  // `complete` is false when the controller lookup failed: those lamps then
  // count as the lantern's, and such a night is not kept (nightTrendCache).
  let controllerLookupFailed = false;
  const controllerFaults = await nightControllerFaults(controllerRows, {
    lookup: (pairs) =>
      controllerOutputsAt(pairs).catch((error) => {
        controllerLookupFailed = true;
        throw error;
      }),
  });
  const row = summaryRows[0] || {};
  if (controllerFaults.size) {
    row.lantern_faults = Math.max(0, toNumber(row.lantern_faults) - controllerFaults.size);
    row.node_fault = toNumber(row.node_fault) + controllerFaults.size;
    for (const detail of detailRows) {
      const controller = controllerFaults.get(String(detail.identity_key || '').toUpperCase());
      if (controller && detail.worst_state === 'lantern_fault') {
        detail.worst_state = 'node_fault';
        detail.node_outputs = controller.nodeOutputs;
      }
    }
  }
  row.rule_counts = ruleCountRows[0]?.rule_counts || {};
  row.candidate_rule_counts = ruleCountRows[0]?.candidate_rule_counts || {};
  if (!toNumber(row.total_lanterns)) return null;
  const turnOn = turnOnRows[0] || {};
  const turnOnTotal = toNumber(turnOn.total_lanterns);
  const pct = (value) =>
    turnOnTotal > 0 ? Number(((toNumber(value) / turnOnTotal) * 100).toFixed(1)) : 0;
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
    controllerFaults,
    complete: !controllerLookupFailed,
  };
}

export async function generateNightOperationDailyHandler(req, res, next) {
  try {
    const options = {
      operationDate:
        req.body?.operation_date ||
        req.body?.operationDate ||
        req.query?.operation_date ||
        req.query?.operationDate,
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

/*
 * The night's blackout groups (blackoutClusterService), each with the critical
 * faults inside it: its lanterns whose night was a power loss. Those lanterns
 * stay one Critical Fault each in the night's counts (user, 8 Oct); the groups
 * are listed on their own, as the Live Map showed them while they stood.
 */
async function nightBlackoutGroupsRaw(window = {}, query = {}) {
  const parlimenFilter = normalizeParlimenFilter(query.parlimen);
  return (await historicalBlackoutGroups(window.from, window.to)).filter(
    (group) => !parlimenFilter || normalizeParlimenFilter(group.parlimen) === parlimenFilter,
  );
}

async function nightBlackoutGroups(operationDate, window = {}, query = {}, preloaded = null) {
  const groups = preloaded || (await nightBlackoutGroupsRaw(window, query));
  const keys = [
    ...new Set(groups.flatMap((group) => group.members.flatMap((member) => member.keys))),
  ];
  if (!keys.length) return [];
  const rows = await sequelize.query(
    `
    SELECT identity_key, lantern_id, node_id, eui64
    FROM night_operation_lantern_daily
    WHERE operation_date = :operation_date::date
      AND (worst_state IN ('critical', 'power_cut') OR night_outcome_rule_id IN ('R12', 'R13'))
      AND (
        upper(identity_key) IN (:keys)
        OR upper(coalesce(lantern_id, '')) IN (:keys)
        OR upper(coalesce(node_id, '')) IN (:keys)
      )
  `,
    { replacements: { operation_date: operationDate, keys }, type: QueryTypes.SELECT },
  );
  const criticalByKey = new Map();
  for (const row of rows) {
    for (const key of [row.identity_key, row.lantern_id, row.node_id]) {
      const id = String(key ?? '')
        .trim()
        .toUpperCase();
      if (id && !criticalByKey.has(id)) criticalByKey.set(id, row.lantern_id || row.identity_key);
    }
  }
  return groups.map((group) => {
    const lanterns = [];
    for (const member of group.members) {
      const lantern = member.keys.map((key) => criticalByKey.get(key)).find(Boolean);
      if (lantern)
        lanterns.push({ lantern_id: lantern, cut_at: new Date(member.cutMs).toISOString() });
    }
    lanterns.sort(
      (a, b) =>
        a.cut_at.localeCompare(b.cut_at) ||
        String(a.lantern_id).localeCompare(String(b.lantern_id)),
    );
    return { ...groupRecord(group), critical_count: lanterns.length, critical_lanterns: lanterns };
  });
}

/*
 * `lanterns=0` leaves out turn_on_analysis.lanterns: one row per lantern,
 * 47.7 of the 47.8 MB a city night weighs (27 Oct, 38,212 rows). The
 * Statistics page paints its overview from the rest (~80 KB) and loads the
 * rows on their own for the lantern tables.
 */
export const wantsNightLanterns = (query = {}) =>
  !['0', 'false', 'no'].includes(
    String(query.lanterns ?? '')
      .trim()
      .toLowerCase(),
  );

/*
 * `lanterns=map`: the rows cut to what the Analytic map reads (user, 7 Dec
 * 2026: "for someone new to the website ... it takes very long time to load").
 * The page keeps 11 of a row's ~50 fields and no empty ones; the night of
 * 6 -> 7 Dec then weighs 7.1 MB instead of 48.7 MB, and the page's figures
 * come out identical (checked field for field). Built from the same night as
 * the full answer, and served from the cache like `lanterns=0`.
 */
export const NIGHT_LANTERN_MAP_FIELDS = Object.freeze([
  'identity_key',
  'node_id',
  'lantern_id',
  'eui64',
  'parlimen',
  'group_id',
  'operating_state',
  'device_fault',
  'site_condition',
  'lifecycle',
  'worst_state',
]);
export const wantsNightLanternMap = (query = {}) =>
  String(query.lanterns ?? '')
    .trim()
    .toLowerCase() === 'map';
export const nightLanternsForMap = (rows = []) =>
  rows.map((row) => {
    const slim = {};
    for (const field of NIGHT_LANTERN_MAP_FIELDS) {
      if (row?.[field] !== null && row?.[field] !== undefined) slim[field] = row[field];
    }
    return slim;
  });

/*
 * A night on the live map's four sections (nightStateDimensions) for one
 * scope: the context its lanterns are judged in and the counts. Shared by the
 * night summary and each night of the 7/30-day charts (user, 10 Nov: the trend
 * showed the old outcomes -- Critical, Supply, Sensor, Day burner, Asset).
 */
const lateKeptNights = new Set();

async function nightDimensionsOf(operationDate, stored, query = {}, preloaded = {}) {
  const rawGroups =
    preloaded.rawGroups ?? (await nightBlackoutGroupsRaw(stored.window, query).catch(() => []));
  const blackoutGroupCount =
    preloaded.blackoutGroupCount ??
    (await nightBlackoutGroups(operationDate, stored.window, query, rawGroups).catch(() => []))
      .length;
  const context = await nightClassificationContext({
    operationDate,
    window: stored.window,
    controllerFaults: stored.controllerFaults,
    blackoutGroups: rawGroups,
  });
  const { whereSql, replacements } = makeDailyNightFilter(query || {});
  const dimensions = await nightStateDimensions({
    whereSql,
    replacements: { ...replacements, operation_date: operationDate },
    context,
    blackoutGroupCount,
    window: stored.window,
  });
  return { context, dimensions };
}

export async function nightOperationSummary(req, res, next) {
  try {
    const withLanterns = wantsNightLanterns(req.query || {});
    const { from, to } = nightOperationWindow(req.query || {});
    const operationDate = hasExplicitOperationDate(req.query || {})
      ? operationDateFromNightQuery(req.query || {})
      : (await latestStoredNightOperationDate(req.query || {})) ||
        operationDateFromNightQuery(req.query || {});
    const stored = await getStoredNightSummary(operationDate, req.query || {});
    if (stored) {
      // Never at the cost of the report itself.
      const rawGroups = await nightBlackoutGroupsRaw(stored.window, req.query || {}).catch(
        () => [],
      );
      const blackoutGroups = await nightBlackoutGroups(
        operationDate,
        stored.window,
        req.query || {},
        rawGroups,
      ).catch((error) => {
        console.warn('[analytics] night blackout groups unavailable:', error.message);
        return [];
      });
      // The night on the live map's four lines (nightStateDimensions): the
      // counts, and the same verdict on each lantern's row.
      let stateDimensions = null;
      try {
        // Read before counting, as the trend rows do: a rewrite landing in
        // between leaves the kept counts already out of date, never stale.
        const changes = stored.complete
          ? await nightChangeCounts([operationDate]).catch(() => null)
          : null;
        const { context, dimensions } = await nightDimensionsOf(operationDate, stored, req.query, {
          rawGroups,
          blackoutGroupCount: blackoutGroups.length,
        });
        stateDimensions = dimensions;
        // The evening's late power ON lanterns, for each lantern's Incidents
        // tab (city-wide verdicts: written once per night per process).
        if (stored.complete && context?.lateReady && !lateKeptNights.has(operationDate)) {
          lateKeptNights.add(operationDate);
          keepNightLatePowerOn({ date: operationDate, lateMinutes: context.lateMinutes }).catch(
            (error) => {
              lateKeptNights.delete(operationDate);
              console.warn('[night-late] keep failed:', error.message);
            },
          );
        }
        if (changes?.has(operationDate) && dimensions) {
          keepNightSections({
            scope: nightTrendScopeOf(req.query || {}),
            logic: NIGHT_SECTIONS_LOGIC,
            date: operationDate,
            changes: changes.get(operationDate),
            dimensions,
          }).catch((error) => console.warn('[night-sections] keep failed:', error.message));
        }
        for (const detail of withLanterns ? stored.turn_on_analysis?.lanterns || [] : []) {
          const verdict = classifyNightLantern(detail, context);
          detail.operating_state = verdict.operating;
          detail.device_fault = verdict.device;
          detail.site_condition = verdict.site;
          detail.lifecycle = verdict.lifecycle;
          // The row an operator reported it under by hand, or null.
          detail.field_issue = verdict.field_issue;
          if (verdict.late_power_on_min !== null)
            detail.late_power_on_min = verdict.late_power_on_min;
        }
      } catch (error) {
        console.warn('[analytics] night state dimensions unavailable:', error.message);
      }
      return res.json({
        state_dimensions: stateDimensions,
        blackout_groups: blackoutGroups,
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
        turn_on_analysis: !stored.turn_on_analysis
          ? stored.turn_on_analysis
          : !withLanterns
            ? { ...stored.turn_on_analysis, lanterns: undefined, lanterns_omitted: true }
            : wantsNightLanternMap(req.query || {})
              ? {
                  ...stored.turn_on_analysis,
                  lanterns: nightLanternsForMap(stored.turn_on_analysis.lanterns || []),
                  lanterns_fields: 'map',
                }
              : stored.turn_on_analysis,
        uptime_by_parlimen: stored.uptime_by_parlimen,
        uptime_by_jalan: stored.uptime_by_jalan,
      });
    }

    const accumulator = accumulatorWindow(req.query || {});
    const filters = nightOperationFilters(req.query || {});
    const { whereSql, replacements: nodeReplacements } = makeNightOperationNodeFilter(
      req.query || {},
    );

    const [nodeRows, kwhRows, accumulatorRows] = await Promise.all([
      sequelize.query(
        `${ANALYTICS_NODES_CTE}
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
      `,
        {
          replacements: { ...nodeReplacements, from, to },
          type: QueryTypes.SELECT,
        },
      ),
      (async () => {
        const { baseCte, replacements } = makeKwhQueryParts(req.query || {}, { from, to });
        return sequelize.query(
          `${baseCte}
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
        `,
          { replacements, type: QueryTypes.SELECT },
        );
      })(),
      (async () => {
        const { baseCte, replacements } = makeKwhQueryParts(req.query || {}, {
          from: accumulator.from,
          to: accumulator.to,
        });
        return sequelize.query(
          `${baseCte}
          SELECT
            identity_key,
            lantern_id,
            eui64,
            node_id,
            otbr_id,
            period_kwh,
            night_kwh
          FROM grouped
        `,
          { replacements, type: QueryTypes.SELECT },
        );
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
      const kwh =
        identityKeysForRow(row)
          .map((key) => kwhByKey.get(key))
          .find(Boolean) || {};
      const accumulatorKwh =
        identityKeysForRow(row)
          .map((key) => accumulatorByKey.get(key))
          .find(Boolean) || {};
      const classification = classifyNightOperationRow(row, kwh);
      summary[nightStatusBucket(classification)] += 1;
      const statusKey = nightSummaryStatusKey(classification.status);

      if (summary[statusKey] !== undefined) summary[statusKey] += 1;
      summary.missing_heartbeat += classification.missingHeartbeat ? 1 : 0;
      summary.missing_kwh_report += classification.missingKwh ? 1 : 0;
      summary.active_warnings +=
        classification.status === 'warning' ||
        isNightFaultStatus(classification.status) ||
        row.linked_alert_status === 'active' ||
        row.linked_alert_status === 'acknowledged'
          ? 1
          : 0;
      summary.total_night_kwh += toNumber(kwh.night_kwh);
      summary.consumption_accumulator_kwh +=
        accumulator.period === 'night'
          ? toNumber(accumulatorKwh.night_kwh)
          : toNumber(accumulatorKwh.period_kwh);

      if (isNightFaultStatus(classification.status)) {
        const faultKey = [
          normalizeText(row.parlimen || 'UNKNOWN'),
          normalizeText(
            row.group_id || row.jalan || row.otbr_id || row.lantern_id || row.eui64 || 'UNKNOWN',
          ),
        ].join('|');
        repeatedFaultMap.set(faultKey, (repeatedFaultMap.get(faultKey) || 0) + 1);
      }
    }

    summary.fault =
      summary.critical +
      summary.supply_fault +
      summary.sensor_fault +
      summary.node_fault +
      summary.lantern_faults;

    const complianceBase = summary.total_lanterns - summary.no_data;
    summary.operation_compliance_pct =
      complianceBase > 0 ? Number(((summary.normal / complianceBase) * 100).toFixed(1)) : 0;
    summary.total_night_kwh = Number(summary.total_night_kwh.toFixed(3));
    summary.avg_night_kwh =
      summary.total_lanterns > 0
        ? Number((summary.total_night_kwh / summary.total_lanterns).toFixed(3))
        : 0;
    summary.consumption_accumulator_kwh = Number(summary.consumption_accumulator_kwh.toFixed(3));
    summary.avg_consumption_accumulator_kwh =
      summary.total_lanterns > 0
        ? Number((summary.consumption_accumulator_kwh / summary.total_lanterns).toFixed(3))
        : 0;
    summary.heartbeat_reporting_rate_pct =
      summary.total_lanterns > 0
        ? Number(
            (
              ((summary.total_lanterns - summary.missing_heartbeat) / summary.total_lanterns) *
              100
            ).toFixed(1),
          )
        : 0;
    summary.uptime_pct = summary.heartbeat_reporting_rate_pct;
    summary.sla_performance_pct = summary.operation_compliance_pct;
    summary.sla_status =
      summary.total_lanterns > 0
        ? summary.sla_performance_pct >= SLA_TARGET_PCT
          ? 'met'
          : 'missed'
        : 'no_data';
    summary.repeated_fault_locations = [...repeatedFaultMap.values()].filter(
      (count) => count > 1,
    ).length;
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
    const { whereSql, replacements: nodeReplacements } = makeNightOperationNodeFilter(
      req.query || {},
    );

    const [nodeRows, kwhRows] = await Promise.all([
      sequelize.query(
        `${ANALYTICS_NODES_CTE}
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
      `,
        {
          replacements: { ...nodeReplacements, from, to },
          type: QueryTypes.SELECT,
        },
      ),
      (async () => {
        const { baseCte, replacements } = makeKwhQueryParts(req.query || {}, { from, to });
        return sequelize.query(
          `${baseCte}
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
        `,
          { replacements, type: QueryTypes.SELECT },
        );
      })(),
    ]);

    const kwhByKey = mapKwhRowsByIdentity(kwhRows);
    const items = [];

    for (const row of nodeRows) {
      const kwh =
        identityKeysForRow(row)
          .map((key) => kwhByKey.get(key))
          .find(Boolean) || {};
      items.push(...warningRowsForNightOperation(row, kwh, { from, to }));
    }

    const severityWeight = { critical: 4, high: 3, medium: 2, low: 1 };
    const filteredItems = filterWarnings(items, req.query || {}).sort((a, b) => {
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

/*
 * One night's row of Statistics' 7/30-day charts, kept per night and area in
 * nightTrendCache (28 Oct: 30 days took 271 s to rebuild beside the backup).
 */
const nightTrendRowOf = (date, stored) =>
  stored
    ? {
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
      }
    : null;

/*
 * The code a kept row was built by. Bump the revision when a helper these
 * functions call changes what a night sums to.
 */
const NIGHT_TREND_REVISION = 1;
const NIGHT_TREND_LOGIC = crypto
  .createHash('sha1')
  .update(
    [
      NIGHT_TREND_REVISION,
      getStoredNightSummary,
      dailySummaryFromRow,
      nightControllerFaults,
      nightTrendRowOf,
    ]
      .map(String)
      .join('\n'),
  )
  .digest('hex')
  .slice(0, 16);

// The code kept section counts were computed by: a change to how a night is
// classified retires them (they are counted again when the night is opened).
const NIGHT_SECTIONS_LOGIC = crypto
  .createHash('sha1')
  .update([1, nightDimensionsOf, nightStateDimensions, classifyNightLantern].map(String).join('\n'))
  .digest('hex')
  .slice(0, 16);

// The area and filters a night is summed over, as getStoredNightSummary
// applies them -- so 'Seputeh' and 'P.121 SEPUTEH' share their rows.
const nightTrendScopeOf = (query = {}) =>
  JSON.stringify(
    Object.entries(makeDailyNightScopeFilter(query).replacements).sort(([a], [b]) =>
      a.localeCompare(b),
    ),
  );

/*
 * Two nights summed at a time, each taking one heavy-report slot: the old six
 * at once (7 queries each) held 42 connections' worth of disk reads and
 * stalled everything else on the HDD. Each night is kept as soon as it is
 * done, so a request the browser abandons still leaves its nights built.
 */
const NIGHT_TREND_BUILD_CONCURRENCY = 2;

async function nightTrendRows(query = {}, dates = []) {
  const scope = nightTrendScopeOf(query);
  const rowsByDate = await readNightTrendRows({ scope, logic: NIGHT_TREND_LOGIC, dates });
  const missing = dates.filter((date) => !rowsByDate.has(date));
  if (missing.length) {
    const changes = await nightChangeCounts(missing);
    for (let start = 0; start < missing.length; start += NIGHT_TREND_BUILD_CONCURRENCY) {
      await Promise.all(
        missing.slice(start, start + NIGHT_TREND_BUILD_CONCURRENCY).map((date) =>
          heavyAnalyticsLane.run(async () => {
            const stored = await getStoredNightSummary(date, { ...query, summary_only: 'true' });
            const row = nightTrendRowOf(date, stored);
            rowsByDate.set(date, row);
            if (changes?.has(date) && (!stored || stored.complete)) {
              await storeNightTrendRow({
                scope,
                logic: NIGHT_TREND_LOGIC,
                date,
                changes: changes.get(date),
                row,
              }).catch((error) => console.warn('[night-trend-cache] keep failed:', error.message));
            }
          }),
        ),
      );
    }
  }
  // Each night's live-map sections, as the night summary kept them (one small
  // read; a night not yet counted is served without them).
  const sections = await readNightSections({
    scope,
    logic: NIGHT_SECTIONS_LOGIC,
    dates,
  }).catch((error) => {
    console.warn('[night-sections] read failed:', error.message);
    return new Map();
  });
  // Dates with no stored night are dropped.
  return dates
    .map((date) => {
      const row = rowsByDate.get(date);
      return row ? { ...row, state_dimensions: sections.get(date) || null } : row;
    })
    .filter(Boolean);
}

export async function nightOperationTrend(req, res, next) {
  try {
    const query = req.query || {};
    const dates = nightOperationTrendDates(query);
    const rows = await nightTrendRows(query, dates);
    return res.json({
      filters: nightOperationFilters(query),
      range: {
        from: dates[0] || null,
        to: dates[dates.length - 1] || null,
      },
      rows,
    });
  } catch (e) {
    if (e?.busy) return res.status(503).json({ error: e.message });
    next(e);
  }
}

/*
 * The last 30 nights for the city and every area, built ahead of the first
 * click (30 days covers the 7). Newest night first, each night for every
 * scope in turn while its rows are still in memory. After the first run only
 * a night the morning passes rewrote is built again. One night at a time.
 */
let nightTrendAreas = { at: 0, names: [] };
async function nightTrendAreaNames() {
  if (Date.now() - nightTrendAreas.at < 6 * 60 * 60_000) return nightTrendAreas.names;
  const latest = await latestStoredNightOperationDate({});
  if (!latest) return [];
  const rows = await sequelize.query(
    `
    SELECT DISTINCT d.parlimen FROM night_operation_lantern_daily d
    WHERE d.operation_date = :latest AND nullif(btrim(d.parlimen), '') IS NOT NULL
  `,
    { replacements: { latest }, type: QueryTypes.SELECT },
  );
  const names = [
    ...new Map(
      rows
        .map((row) => [normalizeParlimenFilter(row.parlimen), row.parlimen])
        .filter(([key]) => key),
    ).values(),
  ];
  nightTrendAreas = { at: Date.now(), names };
  return names;
}
// Every area as the Statistics page names it in its requests ('SEPUTEH',
// 'BANDAR TUN RAZAK'), for warming the night summary cache it is keyed on.
export async function nightAreaFilters() {
  return [...new Set((await nightTrendAreaNames()).map(normalizeParlimenFilter).filter(Boolean))];
}

let nightTrendWarming = false;
export async function warmNightTrends({ days = 30 } = {}) {
  if (nightTrendWarming || !(await nightTrendCacheReady())) return;
  nightTrendWarming = true;
  try {
    const dates = nightOperationTrendDates({ days });
    const scopes = [{}, ...(await nightTrendAreaNames()).map((parlimen) => ({ parlimen }))];
    for (const date of [...dates].reverse()) {
      for (const query of scopes) {
        try {
          await nightTrendRows(query, [date]);
        } catch (error) {
          console.warn(`[night-trend-warm] ${date} ${query.parlimen || 'city'}:`, error.message);
        }
      }
    }
    await forgetOtherLogic(NIGHT_TREND_LOGIC);
  } finally {
    nightTrendWarming = false;
  }
}

// Used by the other analytics modules.
export {
  classifyNightOperationRow,
  filterWarnings,
  getNightOperationDataset,
  getStoredNightSummary,
  isNightFaultStatus,
  makeDailyNightScopeFilter,
  makeWarningRow,
  makeZoneBucket,
  nightSummaryStatusKey,
  storedNightOperationTrendDates,
  summarizeNightOperationDataset,
  topWarningType,
};
