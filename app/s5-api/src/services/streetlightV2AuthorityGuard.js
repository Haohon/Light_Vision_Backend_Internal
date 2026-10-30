import { Op, col, fn, where } from 'sequelize';
import DeviceAlert from '../models/DeviceAlert.js';
import StreetlightAreaRuleState from '../models/StreetlightAreaRuleState.js';
import StreetlightRuleState from '../models/StreetlightRuleState.js';

let installed = false;

const normalize = (value) =>
  String(value || '')
    .trim()
    .replace(/^0x/i, '')
    .toUpperCase();
const guardedTypes = new Set([
  'blackout',
  'lantern_fault',
  'power_loss',
  'supply_fault',
  'sensor_fault',
  'node_fault',
]);

function markSuperseded(alert) {
  const now = new Date();
  alert.set({
    status: 'resolved',
    state: 'cleared',
    alarm: false,
    resolved_at: alert.resolved_at || now,
    resolved_by: 'streetlight_rule_engine_v2',
    latest_payload: {
      ...(alert.latest_payload || {}),
      authority: 'streetlight_rule_engine_v2',
      legacy_result_suppressed_at: now.toISOString(),
    },
  });
}

async function hasNodeAuthority(alert, transaction) {
  const identities = [alert.eui64, alert.node_id, alert.latest_payload?.lantern_id]
    .map(normalize)
    .filter(Boolean);
  if (!identities.length) return false;
  return Boolean(
    await StreetlightRuleState.findOne({
      where: {
        [Op.or]: [
          { identity_key: { [Op.in]: identities } },
          where(fn('upper', col('node_id')), { [Op.in]: identities }),
        ],
      },
      attributes: ['identity_key'],
      transaction,
    }),
  );
}

async function hasAreaAuthority(alert, transaction) {
  const groupId = String(alert.group_id || alert.latest_payload?.group_id || '').trim();
  if (!groupId) return false;
  return Boolean(
    await StreetlightAreaRuleState.findOne({
      where: where(fn('upper', col('group_id')), groupId.toUpperCase()),
      attributes: ['scope_key'],
      transaction,
    }),
  );
}

export function installStreetlightV2AuthorityGuard() {
  if (installed) return;
  installed = true;
  DeviceAlert.addHook('beforeSave', 'streetlight-v2-single-authority', async (alert, options) => {
    const source = String(alert.source || '')
      .trim()
      .toLowerCase();
    const type = String(alert.type || '')
      .trim()
      .toLowerCase();
    if (source === 'streetlight_v2' || String(alert.alert_key || '').startsWith('streetlight:v2:'))
      return;
    if (!guardedTypes.has(type)) return;
    const authoritative =
      type === 'blackout'
        ? await hasAreaAuthority(alert, options.transaction)
        : await hasNodeAuthority(alert, options.transaction);
    if (authoritative) markSuperseded(alert);
  });
  console.log('[streetlight-v2] legacy alert authority guard installed');
}
