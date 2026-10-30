import DeviceFaultEpisode from '../models/DeviceFaultEpisode.js';

const OPEN_STATUSES = new Set(['active', 'acknowledged']);
const normalized = (value) => String(value ?? '').trim();
const upper = (value) => normalized(value).toUpperCase();
const normalizeParliament = (value) => {
  const body = normalized(value)
    .replace(/^parlimen\s+/i, '')
    .trim();
  if (!body) return null;
  const title = body
    .toLocaleLowerCase('en-MY')
    .replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
  return `Parlimen ${title}`;
};
const parliamentForAlert = (alert = {}) =>
  normalizeParliament(
    alert.latest_payload?.parlimen ||
      alert.latest_payload?.parliament ||
      alert.parlimen ||
      alert.parliament,
  );

const identityForAlert = (alert = {}) =>
  upper(alert.lantern_id || alert.eui64 || alert.ftd_eui64 || alert.node_id || alert.otbr_id);

const isTrackableDeviceFault = (alert = {}) =>
  normalized(alert.type).toLowerCase() !== 'blackout' && Boolean(identityForAlert(alert));

const episodeStart = (alert = {}) =>
  new Date(alert.first_seen_at || alert.createdAt || alert.created_at || Date.now());

const episodeKey = (alert = {}) => `device-alert:${alert.id}:${episodeStart(alert).toISOString()}`;

const sourceForAlert = (alert = {}) =>
  normalized(alert.source) ||
  (normalized(alert.alert_key).toLowerCase().includes('selmos') ? 'selmos' : 'native');

async function openEpisode(alert, transaction) {
  const identityKey = identityForAlert(alert);
  if (!identityKey) return;
  const startedAt = episodeStart(alert);

  // episode_key carries a millisecond-precision start time, so an alert whose
  // first_seen_at shifts by even 1ms between transitions produces a second
  // episode_key and findOrCreate opens a duplicate. The earlier row is then
  // never closed (closeEpisode only ever touched one), which pinned the
  // lantern to "Still faulty" forever. One alert may only have one open
  // episode at a time.
  const alreadyOpen = await DeviceFaultEpisode.findOne({
    where: { source_alert_id: alert.id, status: 'active' },
    transaction,
  });
  if (alreadyOpen) return;

  await DeviceFaultEpisode.findOrCreate({
    where: { episode_key: episodeKey(alert) },
    defaults: {
      episode_key: episodeKey(alert),
      source_alert_id: alert.id,
      identity_key: identityKey,
      lantern_id: alert.lantern_id || alert.latest_payload?.lantern_id || null,
      eui64: alert.eui64 || alert.ftd_eui64 || null,
      node_id: alert.node_id || null,
      group_id: alert.group_id || alert.latest_payload?.group_id || null,
      parliament: parliamentForAlert(alert),
      source: sourceForAlert(alert),
      fault_type: alert.type || alert.event || 'device_fault',
      fault_code: alert.event_code || null,
      fault_label: alert.event_name || alert.event_code || alert.type || 'Device fault',
      severity: alert.severity || null,
      status: 'active',
      started_at: startedAt,
      last_fault_at: alert.last_seen_at || startedAt,
      payload: alert.latest_payload || null,
    },
    transaction,
  });
}

async function closeEpisode(alert, { previousLastSeenAt, transaction } = {}) {
  // Close every open episode for this alert. Historically only the newest was
  // closed, so any duplicate opened by a sub-millisecond start-time shift was
  // orphaned as permanently 'active'.
  const episodes = await DeviceFaultEpisode.findAll({
    where: { source_alert_id: alert.id, status: 'active' },
    order: [['started_at', 'DESC']],
    transaction,
  });
  if (!episodes.length) return;
  const recoveredAt = new Date(alert.resolved_at || alert.updatedAt || Date.now());
  await Promise.all(
    episodes.map((episode) => {
      const startedAt = new Date(episode.started_at);
      const recoverySeconds = Math.max(
        0,
        Math.round((recoveredAt.getTime() - startedAt.getTime()) / 1000),
      );
      return episode.update(
        {
          status: 'resolved',
          last_fault_at: previousLastSeenAt || episode.last_fault_at,
          recovered_at: recoveredAt,
          recovery_seconds: recoverySeconds,
          recovery_method: alert.resolved_by || 'system_telemetry',
          parliament: episode.parliament || parliamentForAlert(alert),
          payload: alert.latest_payload || episode.payload,
        },
        { transaction },
      );
    }),
  );
}

export async function recordDeviceAlertTransition(
  alertModel,
  { created = false, previousStatus = null, previousLastSeenAt = null, transaction = null } = {},
) {
  const alert =
    typeof alertModel?.get === 'function' ? alertModel.get({ plain: true }) : alertModel;
  if (!alert || !isTrackableDeviceFault(alert)) return;
  const currentStatus = normalized(alert.status).toLowerCase();
  const previous = normalized(previousStatus).toLowerCase();
  if ((created || !OPEN_STATUSES.has(previous)) && OPEN_STATUSES.has(currentStatus)) {
    await openEpisode(alert, transaction);
    return;
  }
  if (OPEN_STATUSES.has(previous) && currentStatus === 'resolved') {
    await closeEpisode(alert, { previousLastSeenAt, transaction });
  }
}
