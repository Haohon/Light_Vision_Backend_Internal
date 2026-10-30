const num = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
};

export const LANTERN_FAULT_CONFIG = Object.freeze({
  voltageMin: num('LANTERN_VOLTAGE_MIN', 180),
  voltageMax: num('LANTERN_VOLTAGE_MAX', 260),
  powerZero: num('LANTERN_POWER_ZERO_W', 5),
  powerActive: num('LANTERN_POWER_ACTIVE_W', 10),
  fullDimFaultPower: num('LANTERN_FULL_DIM_FAULT_POWER_W', 10),
  powerLossVoltage: num('POWER_LOSS_VOLTAGE', 50),
  irmsZero: num('LANTERN_IRMS_ZERO_A', 0.05),
  pfBad: num('LANTERN_PF_BAD', 0.3),
  dimTolerance: num('LANTERN_DIM_TOLERANCE_RATIO', 0.3),
  // 1 reading raises it, 1 clears it, like every other detector since
  // 2026-10-02 (DEFAULT_V2_CONFIG.confirmCount). Only the SELMOS fault
  // tracking still runs this lifecycle (were 2 and 3).
  activationReadings: Math.max(1, num('LANTERN_FAULT_ACTIVATION_READINGS', 1)),
  resolutionReadings: Math.max(1, num('LANTERN_FAULT_RESOLUTION_READINGS', 1)),
  settlingGraceSeconds: Math.max(0, num('LANTERN_COMMAND_SETTLING_GRACE_SECONDS', 60)),
  staleSeconds: Math.max(1, num('LANTERN_HEARTBEAT_STALE_SECONDS', 300)),
  absoluteVoltageMax: num('LANTERN_ABSOLUTE_VOLTAGE_MAX', 500),
  absoluteCurrentMax: num('LANTERN_ABSOLUTE_CURRENT_MAX', 100),
  absolutePowerMax: num('LANTERN_ABSOLUTE_POWER_MAX_W', 10000),
});

export const FAULT_LABELS = Object.freeze({
  'LF-01': 'Failed to Turn ON',
  'LF-02': 'Day-Burning / Failed OFF',
  'LF-03': 'Dimming Fault',
  'LF-04': 'Driver / Component Fault',
  'LF-05': 'Measurement Fault',
});

export function finiteLanternNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function availabilityFor(values, now, config) {
  if (values.isOnline === false || values.online === false) return 'OFFLINE';
  const timestamp = values.ts_ms ?? values.timestamp ?? values.time_stamp ?? values.last_seen_at;
  const ms = typeof timestamp === 'number' ? timestamp : new Date(timestamp).getTime();
  if (Number.isFinite(ms) && now.getTime() - ms > config.staleSeconds * 1000) return 'STALE';
  return 'ONLINE';
}

function invalidMeasurements(m, config) {
  return (
    m.vrms === null ||
    m.irms === null ||
    m.pwr === null ||
    m.pf === null ||
    m.vrms < 0 ||
    m.irms < 0 ||
    m.pwr < 0 ||
    m.pf < 0 ||
    m.pf > 1.2 ||
    m.vrms > config.absoluteVoltageMax ||
    m.irms > config.absoluteCurrentMax ||
    m.pwr > config.absolutePowerMax
  );
}

export function classifyLanternFault(input = {}, config = LANTERN_FAULT_CONFIG) {
  const now = input.now instanceof Date ? input.now : new Date(input.now || Date.now());
  const expectedPwm = finiteLanternNumber(input.expected_pwm);
  const measurements = {
    vrms: finiteLanternNumber(input.vrms),
    irms: finiteLanternNumber(input.irms),
    pwr: finiteLanternNumber(input.pwr ?? input.powerW),
    pf: finiteLanternNumber(input.pf),
  };
  const reportedDim = finiteLanternNumber(
    input.dim ?? input.dim_ctrl ?? input.brightness ?? input.brightness_percent,
  );
  const statusToken = String(input.raw_status ?? input.ack_code ?? input.status ?? '')
    .trim()
    .toUpperCase();
  const acStatus = finiteLanternNumber(input.ac_status ?? input.ac_present);
  const powerCut =
    ['E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING'].includes(statusToken) ||
    acStatus === 0 ||
    (measurements.vrms !== null && measurements.vrms < config.powerLossVoltage);
  const availabilityStatus = input.availability_status || availabilityFor(input, now, config);
  const expectedState = expectedPwm === null ? 'UNKNOWN' : expectedPwm > 0 ? 'ON' : 'OFF';
  const invalid = invalidMeasurements(measurements, config);
  const actualState = invalid
    ? 'UNKNOWN'
    : measurements.pwr > config.powerActive
      ? 'ON'
      : measurements.pwr <= config.powerZero
        ? 'OFF'
        : 'UNKNOWN';
  const result = (code, reason) => ({
    classification_code: code,
    classification_label: code ? FAULT_LABELS[code] : null,
    classification_reason: reason,
    expected_pwm: expectedPwm,
    expected_state: expectedState,
    actual_state: actualState,
    availability_status: availabilityStatus,
    measurements,
    reported_dim: reportedDim,
  });

  if (availabilityStatus !== 'ONLINE') return result(null, 'availability_only');
  // Power cut is always CRITICAL in the power-loss classifier and must never
  // simultaneously create a lantern-fault record.
  if (powerCut) return result(null, 'power_cut_priority');
  // Shared backend rule for both API-derived and MQTT/S5 telemetry.
  if (
    reportedDim !== null &&
    reportedDim >= 100 &&
    measurements.pwr !== null &&
    measurements.pwr < config.fullDimFaultPower
  ) {
    return result('LF-01', 'full_dim_below_10w');
  }
  if (invalid) return result('LF-05', 'invalid_measurement');
  if (expectedPwm === null) return result(null, 'expected_pwm_unknown');
  if (input.in_settling_grace === true) return result(null, 'settling_grace');
  if (expectedPwm === 0 && measurements.pwr > config.powerActive)
    return result('LF-02', 'power_active_while_expected_off');
  if (
    expectedPwm > 0 &&
    measurements.vrms >= config.voltageMin &&
    measurements.vrms <= config.voltageMax &&
    (measurements.pwr <= config.powerZero || measurements.irms <= config.irmsZero)
  ) {
    return result('LF-01', 'no_load_while_expected_on');
  }
  if (expectedPwm > 0 && measurements.pwr > config.powerActive && measurements.pf < config.pfBad) {
    return result('LF-04', 'power_factor_below_threshold');
  }
  const ratedPower = finiteLanternNumber(input.rated_power_w);
  if (
    expectedPwm > 0 &&
    ratedPower !== null &&
    ratedPower > 0 &&
    measurements.pwr > config.powerZero
  ) {
    const expectedPower = ratedPower * (expectedPwm / 100);
    if (
      measurements.pwr < expectedPower * (1 - config.dimTolerance) ||
      measurements.pwr > expectedPower * (1 + config.dimTolerance)
    ) {
      return result('LF-03', 'load_outside_pwm_tolerance');
    }
  }
  return result(null, 'normal');
}

export function nextFaultLifecycle(
  current = {},
  classification = {},
  config = LANTERN_FAULT_CONFIG,
) {
  const activeCode = current.active_code || null;
  const code = classification.classification_code || null;
  const hold =
    classification.availability_status !== 'ONLINE' ||
    ['settling_grace', 'expected_pwm_unknown'].includes(classification.classification_reason);
  if (hold) return { ...current, action: 'held', activate_code: null, resolve_code: null };

  let candidateCode = current.candidate_code || null;
  let candidateCount = Number(current.candidate_count || 0);
  let normalCount = Number(current.normal_count || 0);
  let status = current.status || 'NORMAL';
  let nextActiveCode = activeCode;
  let activateCode = null;
  let resolveCode = null;

  if (code && code !== activeCode) {
    candidateCount = candidateCode === code ? candidateCount + 1 : 1;
    candidateCode = code;
    normalCount = 0;
    if (candidateCount >= config.activationReadings) {
      resolveCode = activeCode;
      activateCode = code;
      nextActiveCode = code;
      status = 'ACTIVE';
      candidateCode = null;
      candidateCount = 0;
    }
  } else if (code && code === activeCode) {
    candidateCode = null;
    candidateCount = 0;
    normalCount = 0;
    status = 'ACTIVE';
  } else if (activeCode) {
    candidateCode = null;
    candidateCount = 0;
    normalCount += 1;
    if (normalCount >= config.resolutionReadings) {
      resolveCode = activeCode;
      nextActiveCode = null;
      status = 'RESOLVED';
      normalCount = 0;
    }
  } else {
    candidateCode = null;
    candidateCount = 0;
    normalCount = 0;
    status = 'NORMAL';
  }

  return {
    active_code: nextActiveCode,
    status,
    candidate_code: candidateCode,
    candidate_count: candidateCount,
    normal_count: normalCount,
    activate_code: activateCode,
    resolve_code: resolveCode,
    action: activateCode
      ? 'activated'
      : resolveCode
        ? 'resolved'
        : code === activeCode && code
          ? 'updated'
          : 'counted',
  };
}
