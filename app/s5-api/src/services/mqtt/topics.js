// s5-api/src/services/mqtt/topics.js
// Reading the parts out of MQTT topic names.
// Split out of services/mqttHandler.js on 8 Dec 2026, code unchanged (user:
// "one file per message type"). mqttHandler.js subscribes and routes.
import { normalizeEui64, normalizeString } from './common.js';

export function extractSnodeHeartbeatTopicParts(topic) {
  // Legacy compatibility only:
  // mainserver/otbr/{otbr_id}/snode/heartbeat/{eui64}
  const parts = topic.split('/');

  if (
    parts.length >= 6 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'otbr' &&
    parts[3] === 'snode' &&
    parts[4] === 'heartbeat'
  ) {
    return {
      otbr_id: parts[2],
      eui64: normalizeEui64(parts[5]),
      topic_family: 'legacy_otbr_snode_heartbeat',
    };
  }

  return {
    otbr_id: null,
    eui64: null,
    topic_family: null,
  };
}

export function extractSnodeTiltAlarmTopicParts(topic) {
  // Node-OTBR relayed Node-FTD tilt alarm:
  // mainserver/otbr/{otbr_id}/snode/tilt_alarm/{ftd_eui64}
  // Direct compatibility alias:
  // mainserver/tilt_alarm/{otbr_id}/{ftd_eui64}
  // Optional class-separated compatibility:
  // mainserver/node_ftd/{parent_otbr_id}/snode/tilt_alarm/{ftd_eui64}
  const parts = topic.split('/');

  if (parts.length >= 4 && parts[0] === 'mainserver' && parts[1] === 'tilt_alarm') {
    return {
      otbr_id: normalizeString(parts[2]),
      parent_otbr_id: normalizeString(parts[2]),
      eui64: normalizeEui64(parts[3]),
      topic_family: 'direct_tilt_alarm',
    };
  }

  if (
    parts.length >= 6 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'otbr' &&
    parts[3] === 'snode' &&
    parts[4] === 'tilt_alarm'
  ) {
    return {
      otbr_id: normalizeString(parts[2]),
      parent_otbr_id: normalizeString(parts[2]),
      eui64: normalizeEui64(parts[5]),
      topic_family: 'legacy_otbr_snode_tilt_alarm',
    };
  }

  if (
    parts.length >= 6 &&
    parts[0] === 'mainserver' &&
    parts[1] === 'node_ftd' &&
    parts[3] === 'snode' &&
    parts[4] === 'tilt_alarm'
  ) {
    return {
      otbr_id: normalizeString(parts[2]),
      parent_otbr_id: normalizeString(parts[2]),
      eui64: normalizeEui64(parts[5]),
      topic_family: 'node_ftd_relayed_tilt_alarm',
    };
  }

  return {
    otbr_id: null,
    parent_otbr_id: null,
    eui64: null,
    topic_family: null,
  };
}
