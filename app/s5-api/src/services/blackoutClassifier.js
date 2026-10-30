const envNumber = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) ? value : fallback;
};

export const BLACKOUT_CONFIG = Object.freeze({
  powerLossVoltage: envNumber('POWER_LOSS_VOLTAGE', 50),
  voltageNormalMin: envNumber('VOLTAGE_NORMAL_MIN', 180),
  // 1 reading raises it, 1 clears it -- the same as every map fault
  // (DEFAULT_V2_CONFIG.confirmCount), the operators' rule since 2026-10-02.
  // Were 2 to raise and 3 to clear, so the bell and the map disagreed about
  // when a power cut started and ended.
  activationReadings: Math.max(1, envNumber('POWER_LOSS_ACTIVATION_READINGS', 1)),
  resolutionReadings: Math.max(1, envNumber('POWER_LOSS_RESOLUTION_READINGS', 1)),
  blackoutMinAffected: Math.max(1, envNumber('BLACKOUT_MIN_AFFECTED', 3)),
  blackoutMinRatio: envNumber('BLACKOUT_MIN_RATIO', 0.3),
  // Same rule for a group blackout: 1 evaluation raises it, 1 clears it (were
  // 2 and 3).
  blackoutActivationEvaluations: Math.max(1, envNumber('BLACKOUT_ACTIVATION_EVALUATIONS', 1)),
  blackoutResolutionEvaluations: Math.max(1, envNumber('BLACKOUT_RESOLUTION_EVALUATIONS', 1)),
  // A blackout is live only while its supporting telemetry is less than one
  // hour old. Keep this separate from the five-minute lantern-fault window.
  blackoutActiveWindowSeconds: Math.max(1, envNumber('BLACKOUT_ACTIVE_WINDOW_SECONDS', 60 * 60)),
});

export function isWithinBlackoutActiveWindow(value, now = new Date(), config = BLACKOUT_CONFIG) {
  const observedMs = new Date(value || 0).getTime();
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  return (
    Number.isFinite(observedMs) &&
    Number.isFinite(nowMs) &&
    observedMs <= nowMs &&
    nowMs - observedMs < config.blackoutActiveWindowSeconds * 1000
  );
}

const finite = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const explicitPowerCut = (value) =>
  ['E2', 'POWER_CUT', 'POWERCUT', 'AC_LOSS', 'AC_MISSING'].includes(
    String(value || '')
      .trim()
      .toUpperCase(),
  );

export function classifyPowerLoss(input = {}, config = BLACKOUT_CONFIG) {
  const availability = String(input.availability_status || 'ONLINE').toUpperCase();
  const vrms = finite(input.vrms);
  const acStatus = finite(input.ac_status ?? input.ac_present);
  const codeEvidence = explicitPowerCut(input.raw_status ?? input.ack_code ?? input.status);
  const acLossEvidence = acStatus === 0 || codeEvidence;
  const lowVoltageEvidence = vrms !== null && vrms <= config.powerLossVoltage;
  const restored = acStatus === 1 && vrms !== null && vrms >= config.voltageNormalMin;
  const hold = availability !== 'ONLINE' || vrms === null || (acStatus === null && !codeEvidence);
  const mainsStatus = hold
    ? 'UNKNOWN'
    : restored
      ? 'AVAILABLE'
      : acLossEvidence && lowVoltageEvidence
        ? 'UNAVAILABLE'
        : 'UNKNOWN';

  return {
    evidence: !hold && acLossEvidence && lowVoltageEvidence,
    restored: !hold && restored,
    hold,
    mains_status: mainsStatus,
    reason: hold
      ? 'availability_or_measurement_unknown'
      : acLossEvidence && lowVoltageEvidence
        ? 'explicit_ac_loss_with_low_voltage'
        : restored
          ? 'ac_restored'
          : 'unconfirmed_power_loss',
    vrms,
    ac_status: acStatus,
  };
}

export function nextPowerLossLifecycle(
  current = {},
  classification = {},
  config = BLACKOUT_CONFIG,
) {
  if (classification.hold) return { ...current, action: 'held' };
  let status = current.status || 'NORMAL';
  let evidenceCount = Number(current.evidence_count || 0);
  let restoredCount = Number(current.restored_count || 0);
  let action = 'counted';

  if (classification.evidence) {
    evidenceCount += 1;
    restoredCount = 0;
    if (evidenceCount >= config.activationReadings && status !== 'ACTIVE') {
      status = 'ACTIVE';
      evidenceCount = 0;
      action = 'activated';
    } else if (status === 'ACTIVE') {
      action = 'updated';
    }
  } else if (classification.restored) {
    evidenceCount = 0;
    if (status === 'ACTIVE') {
      restoredCount += 1;
      if (restoredCount >= config.resolutionReadings) {
        status = 'RESOLVED';
        restoredCount = 0;
        action = 'resolved';
      }
    } else {
      restoredCount = 0;
      status = status === 'RESOLVED' ? 'RESOLVED' : 'NORMAL';
    }
  } else {
    evidenceCount = 0;
    restoredCount = 0;
  }
  return { status, evidence_count: evidenceCount, restored_count: restoredCount, action };
}

export function nextBlackoutLifecycle(current = {}, snapshot = {}, config = BLACKOUT_CONFIG) {
  const denominator = Number(snapshot.denominator_count || 0);
  const affected = Number(snapshot.affected_count || 0);
  const ratio = denominator > 0 ? affected / denominator : 0;
  const cluster = affected >= config.blackoutMinAffected && ratio >= config.blackoutMinRatio;
  let status = current.status || 'NORMAL';
  let activationCount = Number(current.activation_count || 0);
  let restorationCount = Number(current.restoration_count || 0);
  let action = 'counted';

  if (cluster) {
    activationCount += 1;
    restorationCount = 0;
    if (activationCount >= config.blackoutActivationEvaluations && status !== 'ACTIVE') {
      status = 'ACTIVE';
      activationCount = 0;
      action = 'activated';
    } else if (status === 'ACTIVE') action = 'updated';
  } else {
    activationCount = 0;
    if (status === 'ACTIVE') {
      restorationCount += 1;
      if (restorationCount >= config.blackoutResolutionEvaluations) {
        status = 'RESOLVED';
        restorationCount = 0;
        action = 'resolved';
      }
    } else {
      restorationCount = 0;
      status = status === 'RESOLVED' ? 'RESOLVED' : 'NORMAL';
    }
  }
  return {
    status,
    activation_count: activationCount,
    restoration_count: restorationCount,
    affected_count: affected,
    denominator_count: denominator,
    affected_ratio: ratio,
    action,
  };
}
