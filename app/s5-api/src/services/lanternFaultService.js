import { Op } from 'sequelize';
import InventoryAsset from '../models/InventoryAsset.js';
import LanternCommandExpectation from '../models/LanternCommandExpectation.js';
import LanternModel from '../models/LanternModel.js';
import { getExpectedProfileState } from './timeProfileJobService.js';
import { finiteLanternNumber as finite } from './lanternFaultClassifier.js';
export {
  classifyLanternFault,
  FAULT_LABELS,
  LANTERN_FAULT_CONFIG,
  nextFaultLifecycle,
} from './lanternFaultClassifier.js';

export function canonicalLanternIdentity(values = {}) {
  const value =
    values.lantern_id || values.lanternId || values.eui64 || values.node_id || values.otbr_id;
  return value == null ? null : String(value).trim().toUpperCase() || null;
}

async function resolveExpectedPwm(identity, at) {
  const manual = await LanternCommandExpectation.findOne({
    where: {
      [Op.or]: [
        { identity_key: identity.identity_key },
        identity.lantern_id ? { lantern_id: identity.lantern_id } : null,
        identity.eui64 ? { eui64: identity.eui64 } : null,
        identity.node_id ? { node_id: identity.node_id } : null,
      ].filter(Boolean),
    },
    order: [['commanded_at', 'DESC']],
  });
  if (manual) {
    return {
      expected_pwm: finite(manual.expected_pwm),
      source: 'manual_command',
      changed_at: manual.commanded_at,
    };
  }
  try {
    const profile = await getExpectedProfileState({ ...identity, at });
    return {
      expected_pwm: finite(profile.expected_brightness),
      source: profile.profile_source,
      changed_at: null,
    };
  } catch {
    return { expected_pwm: null, source: 'unknown', changed_at: null };
  }
}

export async function resolveExpectedLanternState(values = {}, at = new Date()) {
  const identityKey = canonicalLanternIdentity(values);
  if (!identityKey)
    return { expected_pwm: null, expected_on: null, source: 'unknown', changed_at: null };
  const expected = await resolveExpectedPwm(
    {
      identity_key: identityKey,
      lantern_id: values.lantern_id || null,
      eui64: values.eui64 || null,
      node_id: values.node_id || null,
      group_id: values.group_id || null,
    },
    at,
  );
  return {
    ...expected,
    expected_on: expected.expected_pwm == null ? null : expected.expected_pwm > 0,
  };
}

export async function resolveRatedPower(identity) {
  const identifiers = [
    identity.lantern_id ? { lantern_id: identity.lantern_id } : null,
    identity.eui64 ? { eui64: identity.eui64 } : null,
  ].filter(Boolean);
  if (!identifiers.length) return null;
  const asset = await InventoryAsset.findOne({
    where: {
      asset_type: 'lantern',
      [Op.or]: identifiers,
    },
    order: [['updatedAt', 'DESC']],
  });
  if (!asset) return null;
  if (finite(asset.rated_power_w) !== null) return finite(asset.rated_power_w);
  if (!asset.lantern_model_id) return null;
  const model = await LanternModel.findByPk(asset.lantern_model_id);
  return finite(model?.rated_power_w);
}
