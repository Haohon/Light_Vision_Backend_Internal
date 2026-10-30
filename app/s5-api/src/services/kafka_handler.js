
// src/services/kafka_handler.js
import dotenv from 'dotenv';
import kafka from '../config/kafka.js';
import { saveHeartbeat } from '../controllers/heartbeatController.js';
import { saveKwhReport } from '../controllers/kwhController.js';
import { findDeviceByNodeId, findDeviceByEui64 } from '../models/Device.js';
import LatestHeartbeat from '../models/LatestHeartbeat.js';
import { normalizeTsMs } from '../utils/time.js';
import { queryStatusSummaryForAliases } from './heartbeatStatusSummaryService.js';
import { evaluateAndPersistStreetlightHeartbeat } from './streetlightLiveEvaluationService.js';
import { evaluateAndPersistPowerLoss } from './blackoutService.js';
import { isLitByPower } from './engineLampBand.js';

dotenv.config();

let socket = null;

/**
 * In-memory caches
 * Keys are EUI64 (preferred), with fallback to node_id if EUI64 is missing.
 */
const latestHeartbeats = {};
const latestKwhReports = {};
const latestFindme = {};
const latestLocationRegistry = {}; // keyed by EUI64 only

/**
 * Normalize hex IDs (node_id / eui64):
 * - stringify
 * - trim
 * - remove leading 0x
 * - uppercase
 */
const normHex = (s) => String(s || '').trim().replace(/^0x/i, '').toUpperCase();

function parseBooleanLike(value) {
  if (value === true || value === false) return value;
  if (value === 1 || value === '1') return true;
  if (value === 0 || value === '0') return false;
  const text = String(value ?? '').trim().toLowerCase();
  if (['true', 'yes', 'on', 'present', 'ok'].includes(text)) return true;
  if (['false', 'no', 'off', 'absent', 'none'].includes(text)) return false;
  return null;
}

function expectedLampOnFromCommand(data = {}, ackCode = null) {
  const ctrl = Number(data.lamp_ctrl);
  if (Number.isFinite(ctrl) && (ctrl === 0 || ctrl === 1)) return ctrl === 1;

  const ack = String(ackCode ?? data.ack_code ?? data.status ?? '').trim().toUpperCase();
  if (ack === 'NO1') return true;
  if (ack === 'NO2') return false;
  return null;
}

function explicitMainsAvailable(data = {}) {
  for (const value of [
    data.ac_present,
    data.acPresent,
    data.mains_present,
    data.mainsAvailable,
    data.zcd,
    data.zcd_present,
    data.ZCD,
  ]) {
    const parsed = parseBooleanLike(value);
    if (parsed !== null) return parsed;
  }

  const vrms = Number(data.vrms);
  if (Number.isFinite(vrms)) return vrms >= 180;
  return null;
}

function evaluateLanternHealth(data) {
  const vrms = Number(data.vrms);
  const irms = Number(data.irms);
  const pwr = Number(data.pwr ?? data.powerW);
  const ackCode = String(data.ack_code ?? data.status ?? '').trim().toUpperCase();
  const explicitFault =
    ackCode === 'E3' ||
    Number(data.lantern_fault) === 1 ||
    String(data.lantern_status || '').trim().toUpperCase() === 'FAULTY';
  const expectedLampOn = expectedLampOnFromCommand(data, ackCode);
  const mainsAvailable = explicitMainsAvailable(data);
  const hasPowerReading = Number.isFinite(pwr);
  // The engine's lamp band (engineLampBand.js), not a line of its own.
  const isLampOn = hasPowerReading && isLitByPower(pwr);
  const measurementValidForFault =
    expectedLampOn === true &&
    mainsAvailable === true &&
    Number.isFinite(pwr) &&
    Number.isFinite(irms);

  let lantern_warning = null;

  if (Number.isFinite(vrms) && vrms < 215) {
    lantern_warning = 'LOW_VOLTAGE';
  } else if (Number.isFinite(vrms) && vrms > 250) {
    lantern_warning = 'HIGH_VOLTAGE';
  }

  let isFaulty = explicitFault;
  let faultReason = explicitFault ? 'explicit_fault' : null;

  if (!isFaulty && expectedLampOn === true && !isLampOn) {
    if (mainsAvailable === false) {
      faultReason = 'power_unavailable';
    } else if (!measurementValidForFault) {
      faultReason = 'measurement_unknown';
    } else if (irms < 0.02) {
      isFaulty = true;
      faultReason = 'lamp_fault_no_power';
    }
  }

  const isDaylightBurner = expectedLampOn === false && isLampOn;
  if (!lantern_warning && isDaylightBurner) lantern_warning = 'daylight_burner';
  if (!lantern_warning && !isFaulty && faultReason) lantern_warning = faultReason;

  return {
    lantern_status: isFaulty ? 'FAULTY' : 'HEALTHY',
    lantern_fault: isFaulty ? 1 : 0,
    lantern_warning,
    lamp_state: isFaulty ? 'fault' : (hasPowerReading ? (isLampOn ? 'on' : 'off') : 'unknown'),
    is_lamp_on: isLampOn,
    expected_lamp_on: expectedLampOn,
    mains_available: mainsAvailable,
    measurement_valid_for_fault: measurementValidForFault,
    is_daylight_burner: isDaylightBurner,
    lantern_fault_reason: faultReason,
    isFaultyLantern: isFaulty,
  };
}


/**
 * Keep Device.otbr_id in sync using heartbeat data.
 * Works for:
 * - Legacy: node_id = 'FCBB'
 * - New:    node_id = 'E4B323FFFE57ADE8' (EUI-as-node_id)
 */
async function upsertDeviceOtbrFromHeartbeat(data) {
  const hbKeyRaw = data.node_id;
  const hbOtbrRaw = data.otbr_id;

  const hbKey = normHex(hbKeyRaw);
  const hbOtbr = typeof hbOtbrRaw === 'string' ? hbOtbrRaw.trim() : null;

  if (!hbKey || !hbOtbr) {
    return;
  }

  try {
    let dev = await findDeviceByNodeId(hbKey);

    // If no device by node_id, try by eui64
    if (!dev) {
      dev = await findDeviceByEui64(hbKey);
    }

    if (!dev) {
      return;
    }

    if (!dev.otbr_id || dev.otbr_id !== hbOtbr) {
      dev.otbr_id = hbOtbr;
      await dev.save();
      console.log(`[Heartbeat] Updated Device.otbr_id for ${hbKey} -> ${hbOtbr}`);
    }
  } catch (err) {
    console.warn(
      `[Heartbeat] Failed to upsert Device.otbr_id from heartbeat for key=${hbKey}: ${err.message}`
    );
  }
}

async function ensureDeviceNodeIdForFk(eui64Raw, nodeIdRaw, hbOtbrRaw) {
  const eui64 = normHex(eui64Raw);
  const nodeId = normHex(nodeIdRaw);
  const hbOtbr = typeof hbOtbrRaw === 'string' ? hbOtbrRaw.trim() : null;

  // In current deployment, "node_id" is often the EUI64.
  const fkKey = nodeId || eui64;
  if (!fkKey) return null;

  let dev = await findDeviceByNodeId(fkKey);

  // If not found by node_id, try by eui64
  if (!dev && eui64) dev = await findDeviceByEui64(eui64);
  if (!dev && nodeId) dev = await findDeviceByEui64(nodeId); // nodeId-as-eui64 fallback

  if (!dev) {
    // Strict behavior: do not upsert latest_heartbeats if parent device row does not exist
    return null;
  }

  // Ensure node_id exists so FK passes
  if (!dev.node_id || normHex(dev.node_id) !== fkKey) {
    dev.node_id = fkKey;
  }

  // Keep OTBR in sync too
  if (hbOtbr && (!dev.otbr_id || dev.otbr_id !== hbOtbr)) {
    dev.otbr_id = hbOtbr;
  }

  await dev.save();
  return fkKey;
}

/**
 * Resolve the best device location:
 * 1) Try by EUI64
 * 2) Fallback to node_id
 */
async function getBestLocationFromDB(eui64Raw, nodeIdRaw) {
  const eui64 = normHex(eui64Raw);
  const nodeId = normHex(nodeIdRaw);

  try {
    if (eui64) {
      const devByEui = await findDeviceByEui64(eui64);
      if (devByEui && Number.isFinite(devByEui.lat) && Number.isFinite(devByEui.lon)) {
        return { lat: devByEui.lat, lon: devByEui.lon, source: 'db-eui64' };
      }
    }

    if (nodeId) {
      const devByNode = await findDeviceByNodeId(nodeId);
      if (devByNode && Number.isFinite(devByNode.lat) && Number.isFinite(devByNode.lon)) {
        return { lat: devByNode.lat, lon: devByNode.lon, source: 'db-node' };
      }
    }

    return { lat: null, lon: null, source: 'db-null' };
  } catch (err) {
    console.warn(
      `[Kafka] ⚠️ DB lookup failed for eui64=${eui64 || '-'} / node_id=${nodeId || '-'}: ${err.message}`
    );
    return { lat: null, lon: null, source: 'db-error' };
  }
}

/**
 * For 'findme' messages:
 * - Prefer payload lat/lon if valid
 * - Else fallback to DB: EUI64 -> node_id
 */
async function enrichLocationFallbackFindme(data) {
  const eui64 = normHex(data.eui64 || data.EUI64 || data.eui_64);
  const nodeId = normHex(data.node_id);

  const lat = Number(data.lat);
  const lon = Number(data.lon);

  if (Number.isFinite(lat) && Number.isFinite(lon) && lat !== 0 && lon !== 0) {
    return { ...data, eui64, node_id: nodeId };
  }

  const loc = await getBestLocationFromDB(eui64, nodeId);
  if (loc.lat != null && loc.lon != null) {
    console.log(`[FindMe] Using DB coordinates for eui64=${eui64 || '-'} / node_id=${nodeId || '-'}`);
    return {
      ...data,
      eui64,
      node_id: nodeId,
      lat: loc.lat,
      lon: loc.lon,
      _fallback: true,
    };
  }

  console.warn(`[FindMe] No coordinates in DB for eui64=${eui64 || '-'} / node_id=${nodeId || '-'}`);
  return { ...data, eui64, node_id: nodeId };
}

/**
 * Simple retry helper
 */
async function retry(fn, retries = 5, delayMs = 2000) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      console.warn(`[Kafka] ⚠️ Attempt ${attempt} failed: ${err.message}`);
      if (attempt === retries) throw err;
      await new Promise((res) => setTimeout(res, delayMs));
    }
  }
}

async function upsertDeviceLocationFromRegistry(data) {
  const eui64 = normHex(data.eui64 || data.EUI64 || data.eui_64);
  if (!eui64) {
    console.warn('[LocationRegistry] ⚠️ Missing eui64 – ignored');
    return null;
  }

  const lat = Number(data.lat ?? data.latitude);
  const lon = Number(data.lon ?? data.longitude);

  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat === 0 || lon === 0) {
    console.warn(`[LocationRegistry] ⚠️ Invalid lat/lon for eui64=${eui64} – ignored`);
    return null;
  }

  const otbrId = typeof data.otbr_id === 'string' ? data.otbr_id.trim() : null;

  let dev = await findDeviceByEui64(eui64);

  if (!dev) {
    console.warn(`[LocationRegistry] Device not found by eui64=${eui64} – skipped`);
    return null;
  }

  dev.lat = lat;
  dev.lon = lon;

  if (otbrId) dev.otbr_id = otbrId;
  if (!dev.registered_at) dev.registered_at = new Date();

  // Keep node_id filled for convenience
  if (!dev.node_id) {
    const existing = await findDeviceByNodeId(eui64);
    if (!existing || existing.id === dev.id) {
      dev.node_id = eui64;
    }
  }

  await dev.save();

  console.log(`[LocationRegistry] ✅ Updated devices.lat/lon for eui64=${eui64} (${lat}, ${lon})`);
  return { eui64, lat, lon, otbr_id: dev.otbr_id ?? null };
}

const producer = kafka.producer();
const consumer = kafka.consumer({ groupId: process.env.KAFKA_GROUP_ID || 'main-server-group' });
const isDevReadonlyMode = () => process.env.DEV_READONLY_MODE === 'true';
const isKafkaProducerDisabled = () =>
  isDevReadonlyMode() || process.env.DEV_DISABLE_KAFKA_PRODUCER === 'true';

/**
 * Resolve lantern state for current heartbeat.
 *
 * Evaluate physical lamp state from measured power and use electrical context
 * to separate real lamp faults from power loss or unknown measurements.
 */
async function resolveLanternState(cacheKey, fkNodeId, data, ackCode) {
  const eui64 = normHex(data.eui64 || data.EUI64 || data.eui_64) || null;
  const device = eui64 ? await findDeviceByEui64(eui64) : await findDeviceByNodeId(fkNodeId);
  const evaluated = await evaluateAndPersistStreetlightHeartbeat({
    ...data,
    lantern_id: device?.lantern_id || null,
    group_id: device?.group_id || null,
    eui64,
    node_id: fkNodeId,
    ack_code: ackCode,
    isOnline: true,
    ts_ms: data.ts_ms ?? data.ts ?? data.timestamp ?? data.time_stamp ?? Date.now(),
  }, { io: socket });
  const powerState = await evaluateAndPersistPowerLoss({
    ...data,
    raw_status: data.ack_code ?? data.status,
    ack_code: ackCode,
    availability_status: evaluated.availability_status,
    lantern_id: device?.lantern_id || null,
    group_id: device?.group_id || null,
    eui64,
    node_id: fkNodeId,
    isOnline: true,
    ts_ms: data.ts_ms ?? data.ts ?? data.timestamp ?? data.time_stamp ?? Date.now(),
  }, { io: socket });
  console.log(
    `[Lantern] measured evaluate: cacheKey=${cacheKey}, ack=${ackCode}, status=${evaluated.lantern_status}, fault=${evaluated.lantern_fault}, warning=${evaluated.lantern_warning}, reason=${evaluated.lantern_fault_reason || '-'}`
  );
  return {
    ...evaluated,
    ...powerState,
    lantern_state_source: 'measured',
  };
}

export async function initKafka(io) {
  socket = io;

  try {
    if (isKafkaProducerDisabled()) {
      console.log('[DEV] Kafka producer disabled');
    } else {
      await retry(() => producer.connect());
      console.log('[Kafka] ✅ Producer connected to broker');
    }

    await retry(() => consumer.connect());
    console.log('[Kafka] ✅ Consumer connected to broker');

    // Give the cluster a moment to be ready
    await new Promise((res) => setTimeout(res, 2000));

    if (isDevReadonlyMode() || process.env.DEV_DISABLE_KAFKA_PRODUCER === 'true') {
      console.log('[DEV] Kafka topic pre-create skipped');
    } else {
      const admin = kafka.admin();
      try {
        await admin.createTopics({
          waitForLeaders: true,
          topics: [
            { topic: 'heartbeat', numPartitions: 1, replicationFactor: 1 },
            { topic: 'kwh_report', numPartitions: 1, replicationFactor: 1 },
            { topic: 'findme', numPartitions: 1, replicationFactor: 1 },
            { topic: 'location_register', numPartitions: 1, replicationFactor: 1 },
          ],
        });
        console.log('[Kafka] ✅ Topics pre-created');
      } catch (error) {
        if (!String(error.message || '').includes('TopicAlreadyExists')) throw error;
        console.log('[Kafka] ✅ Topics already exist');
      } finally {
        await admin.disconnect();
      }
    }

    await consumer.subscribe({ topic: 'heartbeat', fromBeginning: false });
    await consumer.subscribe({ topic: 'kwh_report', fromBeginning: false });
    await consumer.subscribe({ topic: 'findme', fromBeginning: false });
    await consumer.subscribe({ topic: 'location_register', fromBeginning: false });

    console.log('[Kafka] Subscribed to topics: heartbeat, kwh_report, findme, location_register');

    await consumer.run({
      eachMessage: async ({ topic, message }) => {
        const value = message.value?.toString();
        console.log(`[Kafka] Message on ${topic}: ${value}`);

        try {
          const data = JSON.parse(value || '{}');

          // Prefer EUI64, keep node_id as secondary
          const eui64 = normHex(data.eui64 || data.EUI64 || data.eui_64);
          const nodeId = normHex(data.node_id);

          if (!eui64 && !nodeId) {
            console.warn('[Kafka] ⚠️ Missing both eui64 and node_id – message ignored');
            return;
          }

          const cacheKey = eui64 || nodeId;

          switch (topic) {
            case 'heartbeat': {
              // 1) Keep Device.otbr_id in sync
              await upsertDeviceOtbrFromHeartbeat(data);

              // 2) Resolve best known location
              const loc = await getBestLocationFromDB(eui64, nodeId);

              const ts_ms_raw =
                data.ts_ms ??
                data.ts ??
                data.timestamp ??
                data.time_stamp ??
                data.created_at ??
                Date.now();

              const ts_ms = normalizeTsMs(ts_ms_raw) || Date.now();

              // Normalize to { H1, H2, H3, H4, E1, E2, E3, E4 }
              const ackCode = String(data.ack_code ?? data.status ?? 'H1').toUpperCase();

              const fkNodeId = await ensureDeviceNodeIdForFk(eui64, nodeId, data.otbr_id);

              if (!fkNodeId) {
                console.warn(`[LatestHeartbeat] Skipped upsert: no Device row for key=${cacheKey}`);
                break;
              }

              // 3) Lantern state resolution
              const {
                lantern_status,
                lantern_fault,
                lantern_warning,
                lantern_state_source,
                lamp_state,
                is_lamp_on,
                expected_lamp_on,
                mains_available,
                measurement_valid_for_fault,
                is_daylight_burner,
                lantern_fault_reason,
                isFaultyLantern,
                lantern_fault_code,
                lantern_fault_label,
                lantern_fault_status,
                lantern_expected_pwm,
                lantern_expected_state,
                lantern_actual_state,
                availability_status,
                mains_status,
                power_loss_status,
                power_loss_reason,
                blackout_status,
                blackout_group_id,
                blackout_incident_id,
              } = await resolveLanternState(cacheKey, fkNodeId, data, ackCode);

              const payload = {
                ...data,
                eui64,
                node_id: nodeId || null,
                lat: loc.lat,
                lon: loc.lon,
                _loc_source: loc.source,
                lantern_status,
                lantern_fault,
                lantern_warning,
                lantern_state_source,
                lamp_state,
                is_lamp_on,
                expected_lamp_on,
                mains_available,
                measurement_valid_for_fault,
                is_daylight_burner,
                lantern_fault_reason,
                isFaultyLantern,
                lantern_fault_code,
                lantern_fault_label,
                lantern_fault_status,
                lantern_expected_pwm,
                lantern_expected_state,
                lantern_actual_state,
                availability_status,
                mains_status,
                power_loss_status,
                power_loss_reason,
                blackout_status,
                blackout_group_id,
                blackout_incident_id,
                gps_timefix: data.gps_timefix != null ? Number(data.gps_timefix) : null,
              };

              if (loc.source === 'db-eui64') {
                console.info(`[Kafka] 📍 Location from DB by EUI64 for ${eui64}`);
              } else if (loc.source === 'db-node') {
                console.info(`[Kafka] 📍 Location from DB by node_id for ${nodeId}`);
              } else if (loc.source === 'db-null') {
                console.info(
                  `[Kafka] ℹ️ No coordinates in DB for eui64=${eui64 || '-'} / node_id=${nodeId || '-'}`
                );
              } else {
                console.info(
                  `[Kafka] ℹ️ DB lookup error for eui64=${eui64 || '-'} / node_id=${nodeId || '-'}`
                );
              }

              console.info(
                `[Kafka] 💡 Lantern status for ${eui64 || nodeId}: ${lantern_status} (fault=${lantern_fault}, warning=${lantern_warning}, source=${lantern_state_source}, ack=${ackCode})`
              );

              // 4) Persist full heartbeat
              await saveHeartbeat(payload);

              // 5) Upsert latest heartbeat snapshot
              await LatestHeartbeat.upsert({
                node_id: fkNodeId,
                status: ackCode,
                ack_code: ackCode,
                brightness: data.brightness ?? null,
                vrms: data.vrms ?? null,
                irms: data.irms ?? null,
                pwr: data.pwr ?? data.powerW ?? null,
                pf: data.pf ?? null,
                lat: loc.lat ?? null,
                lon: loc.lon ?? null,
                reported_time: data.time_stamp ?? null,
                ts_ms,
                gps_timefix: data.gps_timefix != null ? Number(data.gps_timefix) : null,
                auto_profile: data.auto_profile ?? null,
                control_profile: data.control_profile ?? data.ctrl_profile ?? null,
                lantern_status,
                lantern_fault,
                lantern_warning, // requires DB/model column if you want to persist warning
                lantern_fault_code,
                lantern_fault_label,
                lantern_fault_status,
                lantern_expected_pwm,
                lantern_expected_state,
                lantern_actual_state,
                availability_status,
                lantern_fault_reason,
                mains_status,
                power_loss_status,
                power_loss_reason,
                blackout_status,
                blackout_group_id,
                blackout_incident_id,
              });

              // 6) Query the persisted operational-window summary after the
              // heartbeat row has been committed. PostgreSQL is authoritative;
              // a failed query is represented as null rather than false zeros.
              let status_counts_24h = null;
              try {
                status_counts_24h = await queryStatusSummaryForAliases([
                  cacheKey,
                  eui64,
                  nodeId,
                  fkNodeId,
                ]);
              } catch (summaryError) {
                console.error(
                  `[Kafka] status summary query failed for ${cacheKey}:`,
                  summaryError.message
                );
              }

              const enriched = {
                ...payload,
                ts_ms,
                status_counts_24h,
              };

              latestHeartbeats[cacheKey] = enriched;
              if (socket) socket.emit('heartbeat', enriched);

              break;
            }

            case 'kwh_report': {
              const payload = {
                ...data,
                eui64,
                node_id: nodeId || null,
              };

              await saveKwhReport(payload);
              latestKwhReports[cacheKey] = payload;
              if (socket) socket.emit('kwh_report', payload);
              break;
            }

            case 'findme': {
              const enriched = await enrichLocationFallbackFindme({
                ...data,
                eui64,
                node_id: nodeId || null,
              });

              latestFindme[cacheKey] = enriched;
              if (socket) socket.emit('findme', enriched);
              break;
            }

            case 'location_register': {
              // STRICT: must be based on EUI64 (no node_id fallback)
              if (!eui64) {
                console.warn('[Kafka] ⚠️ location_registry missing eui64 – ignored');
                break;
              }

              const updated = await upsertDeviceLocationFromRegistry({
                ...data,
                eui64,
                node_id: nodeId || null,
              });

              if (!updated) break;

              const payload = {
                ...data,
                eui64,
                node_id: nodeId || null,
                lat: updated.lat,
                lon: updated.lon,
                otbr_id: updated.otbr_id ?? data.otbr_id ?? null,
              };

              latestLocationRegistry[eui64] = payload;

              console.log(`[Kafka] 📍 location_registry applied for eui64=${eui64}`);

              if (socket) socket.emit('location_registry', payload);
              break;
            }

            default:
              console.warn(`[Kafka] ⚠️ Unhandled topic: ${topic}`);
          }
        } catch (err) {
          console.error(`[Kafka] ❌ Error processing ${topic}:`, err?.message);
        }
      },
    });
  } catch (err) {
    console.error('[Kafka] ❌ Initialization error after retries:', err.message);
  }
}

export function getLatestHeartbeats() {
  const snapshot = {};

  for (const [cacheKey, hb] of Object.entries(latestHeartbeats)) {
    snapshot[cacheKey] = {
      ...hb,
    };
  }

  return snapshot;
}

export function getLatestKwhReports() {
  return latestKwhReports;
}

export function getLatestFindme() {
  return latestFindme;
}
