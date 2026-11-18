/*
 * The live map endpoint (lantern-overview): the base snapshot build and the
 * background refresh.
 *
 * Moved verbatim out of analyticsController.js (split 30 Oct 2026). That file
 * still exports every name it did, so its importers are unchanged.
 */
import { Op } from 'sequelize';
import DeviceAlert from '../../models/DeviceAlert.js';
import { RULE_CATALOG, RULESET_VERSION } from '../../services/streetlightRuleEngine.js';
import { CLUSTER_KIND } from '../../services/blackoutClusterService.js';
import { optionalAccountUser } from '../../middleware/accountAccess.js';
import { seesMapDiagnostics } from '../../config/accountPermissions.js';
import {
  BLACKOUT_CONFIG,
  isWithinBlackoutActiveWindow,
} from '../../services/blackoutClassifier.js';
import {
  isFreshObservationTime,
  isFreshTelemetryTime,
  isUsableObservationTime,
  lastReadingMs,
  LIVE_HEARTBEAT_FRESH_SECONDS,
  toNumber,
} from './shared.js';
import {
  buildLanternVisualizationResponse,
  incidentSeverity,
  queryLanternVisualizationRows,
} from './visualizationRows.js';
import { sendOverviewWire, withFreshOverviewOverlay } from './overviewOverlay.js';
import {
  countOverviewWarnings,
  lanternDataFreshness,
  minutesSince,
  OVERVIEW_STATUS_SOURCE,
  overviewSeverity,
  overviewStatusCountBucket,
  resolveOverviewControllerStatus,
  resolveOverviewLanternStatus,
  secondsSince,
  sumOverviewIssueCounts,
} from './overviewStatus.js';
import {
  beginOverviewSnapshotBuild,
  buildMapDensitySnapshot,
  cacheOverviewSnapshot,
  failOverviewSnapshotBuild,
  getCachedOverviewSnapshot,
  waitForOverviewRestore,
} from './overviewSnapshot.js';

// Rebuilds a slot without a caller waiting on it. One at a time per key --
// the in-flight marker the build itself sets is what stops a burst of
// requests each starting their own.
const overviewBackgroundRefreshes = new Set();
// And one at a time across all slots (30 Oct). The warm cron only starts a
// stale slot's rebuild and moves on, so when every slot went stale at once --
// the twelve restored after a restart (overviewSnapshotStore) -- twelve city
// and area builds ran together, each a CPU core and ~3 GB, and the VM swapped
// with a load of 40. Queued slots are still served from what they have.
let overviewRefreshLane = Promise.resolve();

function refreshOverviewSnapshotInBackground(query, key) {
  if (overviewBackgroundRefreshes.has(key)) return;
  overviewBackgroundRefreshes.add(key);
  // Same handler, discarded response: the side effect wanted is the cache
  // write, exactly as overviewWarmCron does it.
  const res = {
    json: () => {},
    status() {
      return this;
    },
  };
  overviewRefreshLane = overviewRefreshLane
    .then(() => lanternOverview({ query: { ...query }, forceOverviewRebuild: true }, res, () => {}))
    .catch((error) => {
      console.warn('[overview] background refresh failed:', error?.message || error);
    })
    .finally(() => overviewBackgroundRefreshes.delete(key));
}

export async function lanternOverview(req, res, next) {
  let cachedOverview;
  let pendingBuild;
  try {
    const restoring = waitForOverviewRestore();
    if (restoring) await restoring;
    const query = req.query || {};
    // Decided from the session, never from the query: the base snapshot cache
    // is keyed on the query, so a per-audience parameter would split it.
    const overlayOptions = {
      hideDiagnostics: !seesMapDiagnostics(await optionalAccountUser(req)),
    };
    // A background refresh must actually rebuild rather than being handed
    // the same stale snapshot that triggered it.
    cachedOverview = getCachedOverviewSnapshot(query, {
      allowStale: !req.forceOverviewRebuild,
    });
    if (cachedOverview.snapshot) {
      // Past its TTL and nobody is rebuilding it: answer from what we have
      // and start the rebuild behind the response, so this caller does not
      // pay for it and the next one finds the slot warm.
      if (cachedOverview.shouldRefresh) {
        refreshOverviewSnapshotInBackground(query, cachedOverview.key);
      }
      const freshSnapshot = await withFreshOverviewOverlay(
        cachedOverview.snapshot,
        cachedOverview.key,
        overlayOptions,
      );
      return sendOverviewWire(req, res, freshSnapshot, query, cachedOverview.key, overlayOptions);
    }
    if (cachedOverview.inFlight) {
      const sharedSnapshot = await cachedOverview.inFlight;
      const freshSnapshot = await withFreshOverviewOverlay(
        sharedSnapshot,
        cachedOverview.key,
        overlayOptions,
      );
      return sendOverviewWire(req, res, freshSnapshot, query, cachedOverview.key, overlayOptions);
    }
    pendingBuild = beginOverviewSnapshotBuild(cachedOverview.key);

    // Evaluate every row against one instant so edge-of-boundary heartbeats
    // cannot be stale in one field and live in another within the same response.
    const evaluatedAt = new Date();
    const nowMs = evaluatedAt.getTime();
    const rows = await queryLanternVisualizationRows(query);
    const visualization = buildLanternVisualizationResponse(rows, {
      replayTime: evaluatedAt.toISOString(),
    });

    // Lantern Overview is normalized by lantern_id.
    // Unbound devices may exist in analytics/device views, but they are not lantern assets yet.
    const features = (visualization.geojson.features || []).filter((feature) => {
      const lanternId = String(feature.properties?.lantern_id || '').trim();
      return lanternId && lanternId !== '-';
    });

    const zoneMap = new Map();
    const incidentMap = new Map();
    for (const feature of features) {
      const props = feature.properties || {};
      const [lng, lat] = feature.geometry?.coordinates || [];
      const parlimenName = String(props.parlimen || 'Unknown').trim() || 'Unknown';
      const jalanName = String(props.jalan || '').trim();
      const operationalGroup = String(props.blackout_group_id || props.group_id || '').trim();
      const zoneName = operationalGroup || jalanName || parlimenName || 'Unknown';
      const zoneKey = `${parlimenName.toUpperCase()}|${zoneName.toUpperCase()}`;
      const status = resolveOverviewLanternStatus(
        props,
        resolveOverviewControllerStatus(props, nowMs),
        nowMs,
      );
      const latestMs = Date.parse(props.latest_update_at || '');

      if (!zoneMap.has(zoneKey)) {
        zoneMap.set(zoneKey, {
          zone_id: zoneKey.replace(/[^A-Z0-9]+/g, '_'),
          zone_name: zoneName,
          jalan: jalanName || null,
          parlimen: parlimenName,
          total: 0,
          expected_on: 0,
          active: 0,
          on: 0,
          off: 0,
          offline: 0,
          blackout: 0,
          power_loss: 0,
          supply_fault: 0,
          day_burner: 0,
          node_fault: 0,
          sensor_fault: 0,
          asset_fault: 0,
          dim: 0,
          faulty: 0,
          under_observation: 0,
          lon_sum: 0,
          lat_sum: 0,
          coord_count: 0,
          latest_ms: 0,
        });
      }

      const zone = zoneMap.get(zoneKey);
      zone.total += 1;
      zone.expected_on += props.expected_lantern_on === true ? 1 : 0;
      zone.active += status === 'on' ? 1 : 0;
      zone.active += status === 'dim' ? 1 : 0;
      zone.on += status === 'on' ? 1 : 0;
      zone.off += status === 'off' ? 1 : 0;
      // 'unknown' means V2 deliberately held classification on valid-but-
      // contradictory evidence. It is still a lantern with no usable state, and
      // the frontend already folds unknown/stale in with offline
      // (utils/lanternStatus.js), so mirror that here. Without this the status
      // buckets do not sum to zone.total and the panel appears to lose lanterns.
      zone.offline += status === 'offline' || status === 'unknown' ? 1 : 0;
      zone.blackout += status === 'blackout' ? 1 : 0;
      zone.power_loss += status === 'power_loss' ? 1 : 0;
      zone.supply_fault += status === 'supply_fault' ? 1 : 0;
      zone.day_burner += status === 'day_burning' ? 1 : 0;
      zone.node_fault += status === 'node_fault' ? 1 : 0;
      zone.sensor_fault += status === 'sensor_fault' ? 1 : 0;
      zone.asset_fault += status === 'asset_fault' ? 1 : 0;
      zone.dim += status === 'dim' ? 1 : 0;
      zone.faulty += status === 'faulty' ? 1 : 0;
      zone.under_observation += status === 'pending_confirmation' ? 1 : 0;
      if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
        zone.lat_sum += Number(lat);
        zone.lon_sum += Number(lng);
        zone.coord_count += 1;
      }
      if (!Number.isNaN(latestMs)) zone.latest_ms = Math.max(zone.latest_ms, latestMs);

      const rawIssue = String(status || '').toLowerCase();
      const isDisplayIssue = [
        'blackout',
        'power_loss',
        'supply_fault',
        'faulty',
        'day_burning',
        'node_fault',
        'sensor_fault',
        'asset_fault',
      ].includes(rawIssue);

      if (isDisplayIssue) {
        const type = rawIssue === 'power_cut' ? 'power_loss' : rawIssue;
        const key = `${zoneName}:${type}`;
        if (!incidentMap.has(key)) {
          incidentMap.set(key, {
            id: `INC-${incidentMap.size + 1}`,
            title: `${zoneName} ${String(type).replace(/_/g, ' ')} cluster`,
            zone: zoneName,
            jalan: jalanName || null,
            parlimen: parlimenName,
            severity: incidentSeverity(type),
            type,
            count: 0,
            lat_sum: 0,
            lon_sum: 0,
            coord_count: 0,
            earliest_ms: Number.isNaN(latestMs) ? nowMs : latestMs,
            latest_ms: 0,
          });
        }

        const incident = incidentMap.get(key);
        incident.count += 1;
        if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
          incident.lat_sum += Number(lat);
          incident.lon_sum += Number(lng);
          incident.coord_count += 1;
        }
        if (!Number.isNaN(latestMs)) {
          incident.earliest_ms = Math.min(incident.earliest_ms, latestMs);
          incident.latest_ms = Math.max(incident.latest_ms, latestMs);
        }
      }
    }

    let zones = [...zoneMap.values()]
      .map((zone) => {
        const availability = zone.total > 0 ? ((zone.total - zone.offline) / zone.total) * 100 : 0;
        return {
          zone_id: zone.zone_id,
          zone_name: zone.zone_name,
          jalan: zone.jalan,
          parlimen: zone.parlimen,
          total: zone.total,
          expected_on: zone.expected_on,
          active: zone.active,
          on: zone.on,
          off: zone.off,
          offline: zone.offline,
          blackout: zone.blackout,
          power_loss: zone.power_loss,
          supply_fault: zone.supply_fault,
          day_burner: zone.day_burner,
          node_fault: zone.node_fault,
          sensor_fault: zone.sensor_fault,
          asset_fault: zone.asset_fault,
          dim: zone.dim,
          faulty: zone.faulty,
          under_observation: zone.under_observation,
          availability_percent: Number(availability.toFixed(1)),
          severity: overviewSeverity({
            blackout: zone.blackout,
            powerLoss: zone.power_loss,
            supplyFault: zone.supply_fault,
            faulty: zone.faulty,
            total: zone.total,
          }),
          center: zone.coord_count
            ? {
                lat: Number((zone.lat_sum / zone.coord_count).toFixed(6)),
                lng: Number((zone.lon_sum / zone.coord_count).toFixed(6)),
              }
            : null,
          latest_update: zone.latest_ms ? new Date(zone.latest_ms).toISOString() : null,
        };
      })
      .sort(
        (a, b) =>
          b.blackout - a.blackout ||
          b.power_loss - a.power_loss ||
          b.supply_fault - a.supply_fault ||
          b.faulty - a.faulty ||
          b.blackout + b.faulty - (a.blackout + a.faulty) ||
          a.zone_name.localeCompare(b.zone_name),
      );

    // Blackout is a persisted group lifecycle. Overlay active database
    // incidents onto the live electrical snapshot so all screens consume the
    // same confirmed group status.
    try {
      const activeBlackouts = await DeviceAlert.findAll({
        where: {
          type: 'blackout',
          event_code: 'R13',
          source: 'streetlight_v2',
          status: { [Op.in]: ['active', 'acknowledged'] },
          last_seen_at: {
            [Op.gte]: new Date(nowMs - BLACKOUT_CONFIG.blackoutActiveWindowSeconds * 1000),
            [Op.lte]: evaluatedAt,
          },
        },
        order: [['last_seen_at', 'DESC']],
        raw: true,
      });
      const normalizedScope = (value) =>
        String(value || '')
          .trim()
          .toUpperCase()
          .replace(/^PARLIMEN\s+/, '')
          .replace(/[^A-Z0-9]+/g, '');
      // Stored blackout rows are lifecycle history. More than one older row
      // can remain active/acknowledged for the same group, but the live
      // overview must expose only the newest lifecycle per parliament/group.
      const liveBlackouts = [];
      for (const candidate of activeBlackouts) {
        const candidatePayload = candidate.latest_payload || {};
        // A blackout group (blackoutClusterService) is its own list, not a
        // street's blackout: it can span streets and is sent separately.
        if (candidatePayload.kind === CLUSTER_KIND) continue;
        const candidateSource = String(candidate.source || candidatePayload.source || '')
          .trim()
          .toLowerCase();
        if (
          candidateSource.includes('selmos') &&
          !isWithinBlackoutActiveWindow(
            candidatePayload.latest_supporting_observation_at,
            evaluatedAt,
          )
        ) {
          continue;
        }
        const candidateGroup = normalizedScope(candidate.group_id || candidatePayload.group_id);
        const candidateParlimen = normalizedScope(
          candidatePayload.parlimen || candidatePayload.parliament,
        );
        if (!candidateGroup) continue;
        const duplicate = liveBlackouts.some((existing) => {
          const existingPayload = existing.latest_payload || {};
          const existingGroup = normalizedScope(existing.group_id || existingPayload.group_id);
          const existingParlimen = normalizedScope(
            existingPayload.parlimen || existingPayload.parliament,
          );
          return (
            existingGroup === candidateGroup &&
            (!existingParlimen || !candidateParlimen || existingParlimen === candidateParlimen)
          );
        });
        if (!duplicate) liveBlackouts.push(candidate);
      }
      const matchedAlertIds = new Set();

      zones = zones.map((zone) => {
        const zoneGroup = normalizedScope(zone.zone_name || zone.jalan);
        const zoneParlimen = normalizedScope(zone.parlimen);
        const alert = liveBlackouts.find((candidate) => {
          const payload = candidate.latest_payload || {};
          const candidateGroup = normalizedScope(candidate.group_id || payload.group_id);
          const candidateParlimen = normalizedScope(payload.parlimen || payload.parliament);
          return (
            candidateGroup &&
            candidateGroup === zoneGroup &&
            (!candidateParlimen || !zoneParlimen || candidateParlimen === zoneParlimen)
          );
        });
        if (!alert) return zone;

        matchedAlertIds.add(alert.id);
        const payload = alert.latest_payload || {};
        const affected = Number(
          payload.affected_count ?? payload.peak_affected_count ?? alert.count ?? 0,
        );
        const required = Number(payload.denominator_count ?? payload.total ?? zone.total ?? 0);
        return {
          ...zone,
          blackout: 1,
          blackout_status: String(alert.status || 'active').toUpperCase(),
          blackout_affected_count: affected,
          blackout_required_count: required,
          blackout_largest_continuous_cluster: Number(
            payload.largest_continuous_cluster || affected,
          ),
          blackout_incident_id: payload.incident_id || alert.alert_key,
          latest_update: alert.last_seen_at || zone.latest_update,
          severity: 'critical',
        };
      });

      for (const alert of liveBlackouts) {
        if (matchedAlertIds.has(alert.id)) continue;
        const payload = alert.latest_payload || {};
        const groupId = alert.group_id || payload.group_id;
        if (!groupId) continue;
        const affected = Number(
          payload.affected_count ?? payload.peak_affected_count ?? alert.count ?? 0,
        );
        const required = Number(payload.denominator_count ?? payload.total ?? 0);
        zones.push({
          zone_id: `BLACKOUT_${normalizedScope(payload.parlimen)}_${normalizedScope(groupId)}`,
          zone_name: groupId,
          jalan: payload.jalan || groupId,
          parlimen: payload.parlimen || payload.parliament || 'Unknown',
          total: required,
          expected_on: 0,
          active: 0,
          on: 0,
          off: 0,
          offline: 0,
          blackout: 1,
          blackout_status: String(alert.status || 'active').toUpperCase(),
          blackout_affected_count: affected,
          blackout_required_count: required,
          blackout_largest_continuous_cluster: Number(
            payload.largest_continuous_cluster || affected,
          ),
          blackout_incident_id: payload.incident_id || alert.alert_key,
          power_loss: Number(payload.status_counts?.power_loss || affected),
          supply_fault: Number(payload.status_counts?.supply_fault || 0),
          day_burner: Number(payload.status_counts?.day_burner || 0),
          node_fault: Number(payload.status_counts?.node_fault || 0),
          sensor_fault: Number(payload.status_counts?.sensor_fault || 0),
          dim: 0,
          faulty: Number(payload.status_counts?.faulty || 0),
          under_observation: 0,
          availability_percent:
            required > 0 ? Number((((required - affected) / required) * 100).toFixed(1)) : 0,
          severity: 'critical',
          center: null,
          latest_update: alert.last_seen_at || null,
        });
      }
    } catch (blackoutError) {
      console.warn('[analytics] active blackout overlay failed:', blackoutError.message);
    }

    const incidents = [...incidentMap.values()]
      .map((incident) => ({
        id: incident.id,
        title: incident.title,
        zone: incident.zone,
        jalan: incident.jalan,
        parlimen: incident.parlimen,
        severity: incident.severity,
        type: incident.type,
        count: incident.count,
        duration_minutes: minutesSince(new Date(incident.earliest_ms).toISOString(), nowMs),
        lat: incident.coord_count
          ? Number((incident.lat_sum / incident.coord_count).toFixed(6))
          : null,
        lng: incident.coord_count
          ? Number((incident.lon_sum / incident.coord_count).toFixed(6))
          : null,
        last_seen: incident.latest_ms ? new Date(incident.latest_ms).toISOString() : null,
      }))
      .sort((a, b) => {
        const weight = { critical: 4, major: 3, warning: 2, watch: 1, normal: 0 };
        return (weight[b.severity] || 0) - (weight[a.severity] || 0) || b.count - a.count;
      });

    const lanternLightPoints = features
      .map((feature) => {
        const props = feature.properties || {};
        const [lng, lat] = feature.geometry?.coordinates || [];
        const lanternId = String(props.lantern_id || '').trim();
        if (!lanternId || lanternId === '-') return null;

        const hasV2Authority =
          String(props.classification_authority || '').toLowerCase() ===
          'streetlight_rule_engine_v2';
        const expectedOn = props.expected_lantern_on === true;
        const brightness = Math.max(0, Math.min(100, toNumber(props.brightness)));
        const latestMs = Date.parse(props.latest_update_at || '');
        const hasUsableTimestamp = isUsableObservationTime(latestMs, nowMs);
        const heartbeatAgeSeconds = hasUsableTimestamp
          ? secondsSince(props.latest_update_at, nowMs)
          : null;
        const hasFreshHeartbeat = isFreshObservationTime(latestMs, nowMs);
        const controllerStatus = resolveOverviewControllerStatus(props, nowMs);
        const status = resolveOverviewLanternStatus(props, controllerStatus, nowMs);
        const lampOutputState = String(
          hasV2Authority ? props.lamp_state || status : status,
        ).toLowerCase();
        const glowIntensity =
          lampOutputState === 'on' || lampOutputState === 'dim'
            ? Math.max(0.45, Math.min(1, brightness > 0 ? brightness / 100 : 0.72))
            : 0;

        return {
          lantern_id: lanternId,
          eui64: props.eui64 || '',
          node_id: props.node_id || '',
          node_class: props.node_class || '',
          group_id: props.group_id || '',
          otbr_id: props.otbr_id || '',
          lat,
          lng,
          status,
          current_state: status,
          lamp_state: lampOutputState,
          controller_status: controllerStatus,
          status_source: OVERVIEW_STATUS_SOURCE,
          supply_status: props.supply_status || null,
          health_status: hasV2Authority ? props.health_status || null : null,
          fault_code: hasV2Authority ? props.fault_code || null : null,
          fault_domain: hasV2Authority ? props.fault_domain || null : null,
          severity: hasV2Authority ? props.severity || null : null,
          rule_id: hasV2Authority ? props.rule_id || null : null,
          active_rule_id: hasV2Authority ? props.active_rule_id || null : null,
          candidate_rule_id: hasV2Authority ? props.candidate_rule_id || null : null,
          lifecycle_status: hasV2Authority ? props.lifecycle_status || null : null,
          rule_version: hasV2Authority ? props.rule_version || null : null,
          config_version: hasV2Authority ? props.config_version || null : null,
          rule_category: hasV2Authority ? props.rule_category || null : null,
          priority: hasV2Authority ? (props.priority ?? null) : null,
          lantern_faulty: hasV2Authority && props.lantern_faulty === true,
          effective_command: hasV2Authority ? props.effective_command || null : null,
          classification_evidence: hasV2Authority ? props.classification_evidence || null : null,
          secondary_faults: hasV2Authority ? props.secondary_faults || null : null,
          classification_authority: hasV2Authority ? 'streetlight_rule_engine_v2' : null,
          unverified_fault_code: null,
          unverified_fault_evidence: false,
          confidence: props.confidence ?? null,
          confidence_level: props.confidence_level || null,
          state_reason: props.state_reason || null,
          brightness,
          dim_level: props.dim_level ?? props.brightness ?? null,
          brightness_source: props.brightness_source || null,
          expected_on: expectedOn,
          last_seen: props.latest_update_at || null,
          heartbeat_age_seconds: heartbeatAgeSeconds,
          glow_intensity: Number(glowIntensity.toFixed(2)),
          parlimen: props.parlimen || 'Unknown',
          jalan: props.jalan || null,
          active_profile: props.auto_profile ?? null,
          auto_profile: props.auto_profile ?? null,
          control_profile: props.control_profile ?? null,
          lamp_mode: props.lamp_state || '',
          vrms: props.vrms ?? null,
          irms: props.irms ?? null,
          power: props.pwr ?? null,
          pwr: props.pwr ?? null,
          pf: props.pf ?? null,
          power_factor_source: props.power_factor_source || null,
          power_factor_confidence: props.power_factor_confidence || null,
          issue_status: props.issue_status || null,
          is_day_burning: props.is_day_burning === true,
          lantern_fault_code: hasV2Authority ? props.lantern_fault_code || null : null,
          lantern_fault_label: hasV2Authority ? props.lantern_fault_label || null : null,
          lantern_fault_status: hasV2Authority ? props.lantern_fault_status || null : 'UNVERIFIED',
          expected_pwm: props.lantern_expected_pwm ?? null,
          expected_state: props.lantern_expected_state || null,
          actual_state: props.lantern_actual_state || null,
          control_mode: props.ctrl_mode ?? null,
          lamp_ctrl: props.lamp_ctrl ?? null,
          // Set by refreshOverviewPointStatuses against the request's clock,
          // which every response passes through (see overviewOffReason).
          off_reason: null,
          availability_status: hasFreshHeartbeat ? 'ONLINE' : 'STALE',
          // The freshness half of the state/freshness split. `status` above is
          // the last observed lantern state and never changes because the radio
          // went quiet; these three say how old that observation is, and they
          // are what the map dims and the detail card reports as OFFLINE.
          data_freshness: lanternDataFreshness(props, nowMs),
          is_stale: !hasFreshHeartbeat,
          is_online: hasFreshHeartbeat,
          classification_freshness: hasV2Authority
            ? props.classification_freshness || (hasFreshHeartbeat ? 'FRESH' : 'STALE')
            : null,
          warning_rule_id: hasV2Authority ? props.warning_rule_id || null : null,
          warning_label: hasV2Authority ? props.warning_label || null : null,
          telemetry_time_status: !Number.isFinite(latestMs)
            ? 'MISSING'
            : !hasUsableTimestamp
              ? 'FUTURE'
              : hasFreshHeartbeat
                ? 'VALID'
                : 'STALE',
          lantern_fault_reason: props.lantern_fault_reason || null,
          mains_status: props.mains_status || null,
          power_loss_status: props.power_loss_status || null,
          power_loss_reason: props.power_loss_reason || null,
          blackout_status: props.blackout_status || null,
          blackout_group_id: props.blackout_group_id || null,
          blackout_incident_id: props.blackout_incident_id || null,
        };
      })
      .filter(
        (point) =>
          point && Number.isFinite(Number(point.lat)) && Number.isFinite(Number(point.lng)),
      );

    const expectedOnCount = features.reduce(
      (sum, feature) => sum + (feature.properties?.expected_lantern_on === true ? 1 : 0),
      0,
    );
    const totalLanterns = features.length;
    const telemetryCounts = lanternLightPoints.reduce(
      (counts, point) => {
        const status = String(point.telemetry_time_status || 'MISSING').toUpperCase();
        if (status in counts) {
          counts[status] += 1;
        } else {
          counts.MISSING += 1;
        }
        return counts;
      },
      {
        VALID: 0,
        STALE: 0,
        FUTURE: 0,
        MISSING: 0,
      },
    );
    // Fresh telemetry: reported since the last 18:30 (user, 12 Nov 2026;
    // shared.js isFreshTelemetryTime). Availability keeps the one-hour count.
    const recentHeartbeatCount = lanternLightPoints.filter((point) =>
      isFreshTelemetryTime(lastReadingMs(point), nowMs),
    ).length;
    const noRecentHeartbeatCount = totalLanterns - recentHeartbeatCount;
    const activeTonight = lanternLightPoints.filter((point) =>
      ['on', 'dim'].includes(point.current_state),
    ).length;
    const offlineCount = lanternLightPoints.filter(
      (point) => point.current_state === 'offline',
    ).length;
    const availability = totalLanterns > 0 ? (telemetryCounts.VALID / totalLanterns) * 100 : 0;
    // Freshness is no longer a gate here. A lantern that stopped reporting
    // keeps the fault it last held (see applyFreshRuleStateOverlay), so its
    // code must keep being counted -- dropping it made this breakdown
    // disagree with status_counts, which counts the same retained fault.
    const faultCodes = lanternLightPoints.reduce(
      (counts, point) => {
        if (
          point.classification_authority !== 'streetlight_rule_engine_v2' ||
          String(point.lifecycle_status || '').toUpperCase() !== 'ACTIVE'
        )
          return counts;
        if (point.lantern_fault_code)
          counts[point.lantern_fault_code] = (counts[point.lantern_fault_code] || 0) + 1;
        return counts;
      },
      { 'LF-01': 0, 'LF-02': 0, 'LF-03': 0, 'LF-04': 0, 'LF-05': 0 },
    );

    const blackoutZoneCount = zones.filter((zone) => zone.blackout > 0).length;
    // Canonical, mutually-exclusive live status snapshot.  Every consumer
    // (map, statistics, exports) can now display the exact same classification
    // without reconstructing electrical rules in the browser.
    // The authoritative label was resolved once per lantern in the point
    // projection above. Counting is only a regrouping of that label, so the
    // summary counters can never disagree with the zone rollups again.
    const statusCountKey = (point) => overviewStatusCountBucket(point.status);
    const emptyStatusCounts = () => ({
      on: 0,
      dim: 0,
      off: 0,
      critical: 0,
      lantern_fault: 0,
      supply_fault: 0,
      day_burner: 0,
      node_fault: 0,
      sensor_fault: 0,
      asset_fault: 0,
      incomplete_telemetry: 0,
      offline: 0,
    });
    const statusCounts = lanternLightPoints.reduce((counts, point) => {
      counts[statusCountKey(point)] += 1;
      return counts;
    }, emptyStatusCounts());
    const emptyRuleCounts = () =>
      Object.fromEntries(Object.keys(RULE_CATALOG).map((ruleId) => [ruleId, 0]));
    const ruleCounts = emptyRuleCounts();
    const candidateRuleCounts = emptyRuleCounts();
    for (const point of lanternLightPoints) {
      if (point.classification_authority !== 'streetlight_rule_engine_v2') continue;
      const lifecycle = String(point.lifecycle_status || '').toUpperCase();
      const activeRuleId = String(point.active_rule_id || '').toUpperCase();
      const candidateRuleId = String(point.candidate_rule_id || '').toUpperCase();
      const normalRuleId = String(point.rule_id || '').toUpperCase();
      if (lifecycle === 'ACTIVE' && Object.hasOwn(ruleCounts, activeRuleId)) {
        ruleCounts[activeRuleId] += 1;
      } else if (lifecycle === 'NORMAL' && ['R01', 'R02', 'R03'].includes(normalRuleId)) {
        const presentedStatus = statusCountKey(point);
        const presentedRuleId =
          presentedStatus === 'off'
            ? 'R01'
            : presentedStatus === 'on'
              ? 'R02'
              : presentedStatus === 'dim'
                ? 'R03'
                : presentedStatus === 'day_burner'
                  ? 'R04'
                  : normalRuleId;
        ruleCounts[presentedRuleId] += 1;
      }
      if (lifecycle === 'CANDIDATE' && Object.hasOwn(candidateRuleCounts, candidateRuleId)) {
        candidateRuleCounts[candidateRuleId] += 1;
      }
    }

    // Small, authoritative parliament aggregates are always returned, even
    // when points_scope=issues only transfers fault markers. The browser must
    // never infer full coverage totals from a partial point collection.
    const parliamentMap = new Map();
    for (const point of lanternLightPoints) {
      const parlimen = String(point.parlimen || 'Unknown').trim() || 'Unknown';
      const key = parlimen
        .replace(/^PARLIMEN\s+/i, '')
        .trim()
        .toUpperCase();
      const bucket = parliamentMap.get(key) || {
        parlimen,
        total_lanterns: 0,
        status_counts: emptyStatusCounts(),
        // The freshness axis, per parliament. status_counts partitions the
        // same lanterns by last-known state, so these two overlap on purpose
        // and must never be subtracted from one another.
        fresh_count: 0,
        stale_count: 0,
        blackout_group_count: 0,
      };
      bucket.total_lanterns += 1;
      bucket.status_counts[statusCountKey(point)] += 1;
      if (isFreshTelemetryTime(lastReadingMs(point), nowMs)) bucket.fresh_count += 1;
      else bucket.stale_count += 1;
      parliamentMap.set(key, bucket);
    }
    for (const zone of zones) {
      if (!(Number(zone.blackout) > 0)) continue;
      const key = String(zone.parlimen || 'Unknown')
        .replace(/^PARLIMEN\s+/i, '')
        .trim()
        .toUpperCase();
      const bucket = parliamentMap.get(key);
      if (bucket) bucket.blackout_group_count += 1;
    }
    const parliamentBreakdown = [...parliamentMap.values()]
      .map((bucket) => ({
        ...bucket,
        issues: sumOverviewIssueCounts(bucket.status_counts),
      }))
      .sort((a, b) => a.parlimen.localeCompare(b.parlimen));

    const v2EvaluatedLanterns = lanternLightPoints.filter(
      (point) => point.classification_authority === 'streetlight_rule_engine_v2',
    ).length;
    const suppressedLegacyIssueEvidence = 0;

    const response = {
      summary: {
        // The ruleset every fault on this map was judged by (one engine, on top).
        ruleset: RULESET_VERSION,
        total_lanterns: totalLanterns,
        expected_on: expectedOnCount,
        active_tonight: activeTonight,
        offline: offlineCount,
        recent_heartbeats: recentHeartbeatCount,
        no_recent_heartbeats: noRecentHeartbeatCount,
        stale_heartbeats: telemetryCounts.STALE,
        future_heartbeats: telemetryCounts.FUTURE,
        missing_heartbeats: telemetryCounts.MISSING,
        // status_counts above is a partition by last-known lantern state and
        // says nothing about how current those readings are. This is the
        // other axis: how many of the same lanterns are reporting now. The
        // two are independent on purpose -- a lantern counted under `on` may
        // also be counted here as stale.
        freshness_counts: {
          fresh: recentHeartbeatCount,
          stale: Math.max(0, noRecentHeartbeatCount - telemetryCounts.MISSING),
          missing: telemetryCounts.MISSING,
        },
        stale_lanterns: telemetryCounts.STALE + telemetryCounts.FUTURE,
        // Warnings are counted apart from issues on purpose: they are not
        // dispatchable conditions and are not in status_counts, so summing
        // them into `issues` would put them back where they were.
        warning_counts: countOverviewWarnings(lanternLightPoints),
        evaluated_at: evaluatedAt.toISOString(),
        snapshot_id: `live-${evaluatedAt.getTime()}`,
        data_source: 'canonical_database_snapshot',
        classification_authority: 'streetlight_rule_engine_v2',
        fault_classification_policy: 'active_v2_rules_only',
        v2_evaluated_lanterns: v2EvaluatedLanterns,
        v2_unavailable_lanterns: totalLanterns - v2EvaluatedLanterns,
        suppressed_legacy_issue_evidence: suppressedLegacyIssueEvidence,
        freshness_window_seconds: LIVE_HEARTBEAT_FRESH_SECONDS,
        status_counts: statusCounts,
        rule_counts: ruleCounts,
        candidate_rule_counts: candidateRuleCounts,
        parliament_breakdown: parliamentBreakdown,

        // Zone-level metric. Counts zones/groups with at least one blackout lantern.
        blackout_zone_count: blackoutZoneCount,

        // Backward-compatible alias for older frontend code.
        blackout_areas: blackoutZoneCount,

        critical: statusCounts.critical,
        power_loss: statusCounts.critical,
        supply_fault: statusCounts.supply_fault,
        day_burner: statusCounts.day_burner,
        node_fault: statusCounts.node_fault,
        sensor_fault: statusCounts.sensor_fault,
        asset_fault: statusCounts.asset_fault,
        availability_percent: Number(availability.toFixed(1)),
        lantern_faults: statusCounts.lantern_fault,
        fault_codes: faultCodes,
        last_updated: visualization.last_updated_at || visualization.generated_at,
      },
      zones,
      incidents,
    };

    const snapshot = {
      response,
      points: lanternLightPoints,
      density: buildMapDensitySnapshot(lanternLightPoints),
    };
    cacheOverviewSnapshot(cachedOverview.key, snapshot);
    pendingBuild.resolve(snapshot);
    // The base snapshot may have taken a few seconds to build (the CTE query,
    // SELMOS merge, and blackout overlay all run before this point), so
    // re-apply the cheap rule-state overlay once more immediately before
    // responding to close that window too.
    const freshSnapshot = await withFreshOverviewOverlay(
      snapshot,
      cachedOverview.key,
      overlayOptions,
    );
    return sendOverviewWire(req, res, freshSnapshot, query, cachedOverview.key, overlayOptions);
  } catch (e) {
    if (cachedOverview && pendingBuild) {
      failOverviewSnapshotBuild(cachedOverview.key, pendingBuild, e);
    }
    next(e);
  }
}
