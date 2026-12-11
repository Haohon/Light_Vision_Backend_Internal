// s5-api/src/services/mqttHandler.js
//
// The MQTT entry point: subscribes to the topics and hands each message to the
// file for its type in services/mqtt/ (split 8 Dec 2026, user: "one file per
// message type"). The commands the server sends are in services/mqtt/publish.js;
// this file still exports them, so every caller imports from here as before.
import mqtt from '../config/mqtt.js';
import { handleCommissionStatus } from './mqtt/commissionStatus.js';
import { handleDeviceHeartbeat } from './mqtt/deviceHeartbeat.js';
import { handleFtdDeleteResponse } from './mqtt/ftdDeleteResponse.js';
import { handleNodeOtbrFtdJoinRequest } from './mqtt/ftdJoinRequest.js';
import { handleFtdRegistrationResponse } from './mqtt/ftdRegistrationResponse.js';
import { logIncomingMqttMessage } from './mqtt/incomingLog.js';
import { handleSnodeLocationRegister } from './mqtt/locationRegister.js';
import { handleNodeOtbrKwhReport } from './mqtt/nodeOtbrKwhReport.js';
import { handleOtbrHeartbeat } from './mqtt/otbrHeartbeat.js';
import { handleOtbrSelfHeartbeat } from './mqtt/otbrSelfHeartbeat.js';
import { handleOtbrStatusMessage } from './mqtt/otbrStatus.js';
import { handleSnodeKwhReport } from './mqtt/snodeKwhReport.js';
import { handleSnodeTiltAlarm } from './mqtt/tiltAlarm.js';
import {
  publish,
  publishFTDRegistration,
  requestFTDDeletion,
  publishFtdHeartbeatPoll,
  publishOtbrHeartbeatPoll,
  publishFtdHeartbeatPollAll,
  publishToOtbr,
  publishSetActiveProfile,
  publishTimeProfile,
  publishOtbrCommission,
} from './mqtt/publish.js';
import {
  buildCleanTimeProfilePayload,
  normalizeTimeProfileForFirmware,
} from './timeProfilePayload.js';

let mqttInitialized = false;

/* =========================================================
   Main MQTT Setup
   ========================================================= */

export function setupMQTT(io) {
  if (mqttInitialized) {
    console.log('[MQTT Handler] Already initialized');
    return;
  }

  mqttInitialized = true;

  console.log('[MQTT Handler] Setting up MQTT...');

  /*
   * Old subscriptions - DO NOT REMOVE.
   */
  mqtt.subscribe('mainserver/ftd_response/+');
  mqtt.subscribe('mainserver/ftd_delete_response/+');
  mqtt.subscribe('streetlight/+/heartbeat');
  mqtt.subscribe('mainserver/commission_status/#');

  /*
   * New OTBR subscriptions.
   */
  mqtt.subscribe('mainserver/otbr_status/+');
  mqtt.subscribe('mainserver/otbr_heartbeat/+');

  // Class-separated heartbeat topics. These are the preferred topics.
  mqtt.subscribe('mainserver/node_otbr/+/heartbeat/+');
  mqtt.subscribe('mainserver/node_ftd/+/snode/heartbeat/+');

  // Legacy compatibility topic only. New firmware should not publish here.
  mqtt.subscribe('mainserver/otbr/+/snode/heartbeat/+');

  mqtt.subscribe('mainserver/otbr/+/snode/location_register/+');
  mqtt.subscribe('mainserver/otbr/+/snode/tilt_alarm/+');
  mqtt.subscribe('mainserver/node_ftd/+/snode/tilt_alarm/+');
  mqtt.subscribe('mainserver/tilt_alarm/+/+');
  mqtt.subscribe('mainserver/otbr/+/snode/kwh_report/+');
  mqtt.subscribe('mainserver/node_ftd/+/snode/kwh_report/+');
  mqtt.subscribe('mainserver/node_otbr/+/kwh_report/+');
  mqtt.subscribe('mainserver/node_otbr/+/ftd_join_request');

  mqtt.removeAllListeners('message');

  mqtt.on('message', async (topic, message) => {
    const msgStr = message.toString();
    logIncomingMqttMessage(topic, msgStr);

    try {
      /*
       * New OTBR gateway status handler.
       * This fixes Pending -> Online.
       */
      if (topic.startsWith('mainserver/otbr_status/')) {
        await handleOtbrStatusMessage(topic, msgStr, io);
        return;
      }

      /*
       * Optional OTBR heartbeat handler.
       */
      if (topic.startsWith('mainserver/otbr_heartbeat/')) {
        await handleOtbrHeartbeat(topic, msgStr, io);
        return;
      }

      /*
       * Preferred Node-OTBR self compact heartbeat.
       * This updates only the OTBR table/popup dataset.
       */
      if (topic.startsWith('mainserver/node_otbr/') && topic.includes('/heartbeat/')) {
        await handleOtbrSelfHeartbeat({ topic, msgStr, io });
        return;
      }

      /*
       * Preferred Node-FTD heartbeat relayed by a parent Node-OTBR.
       * This updates only the Device/FTD table/popup dataset after binding validation.
       */
      if (topic.startsWith('mainserver/node_ftd/') && topic.includes('/snode/heartbeat/')) {
        await handleDeviceHeartbeat(topic, msgStr, io);
        return;
      }

      /*
       * Node-OTBR relayed FTD join request.
       * Server validates FTD ownership, generates/reuses PSKd, then publishes:
       *   otbr/{otbr_id}/ftd_join_response
       */
      if (topic.startsWith('mainserver/node_otbr/') && topic.endsWith('/ftd_join_request')) {
        await handleNodeOtbrFtdJoinRequest(topic, msgStr, io);
        return;
      }

      /*
       * Node-OTBR own cumulative kWh report.
       */
      if (topic.startsWith('mainserver/node_otbr/') && topic.includes('/kwh_report/')) {
        await handleNodeOtbrKwhReport(topic, msgStr, io);
        return;
      }

      /*
       * Node-OTBR relayed Node-FTD cumulative kWh report.
       */
      if (
        (topic.startsWith('mainserver/otbr/') || topic.startsWith('mainserver/node_ftd/')) &&
        topic.includes('/snode/kwh_report/')
      ) {
        await handleSnodeKwhReport(topic, msgStr, io);
        return;
      }

      /*
       * Node-OTBR relayed Node-FTD tilt alarm.
       * This is separate from heartbeat so the tilt alert path handles it on its own.
       */
      if (
        topic.startsWith('mainserver/tilt_alarm/') ||
        ((topic.startsWith('mainserver/otbr/') || topic.startsWith('mainserver/node_ftd/')) &&
          topic.includes('/snode/tilt_alarm/'))
      ) {
        await handleSnodeTiltAlarm(topic, msgStr, io);
        return;
      }

      /*
       * S-NODE / Node-OTBR / Node-LTE location registration.
       * Must be before heartbeat routing because it shares the mainserver/otbr prefix.
       */
      if (topic.startsWith('mainserver/otbr/') && topic.includes('/snode/location_register/')) {
        await handleSnodeLocationRegister(topic, msgStr, io);
        return;
      }

      /*
       * Legacy S-NODE heartbeat compatibility route.
       * Preferred firmware no longer uses this ambiguous topic.
       * Resolver is kept only to support older deployed devices safely.
       */
      if (topic.startsWith('mainserver/otbr/') && topic.includes('/snode/heartbeat/')) {
        const handledAsOtbr = await handleOtbrSelfHeartbeat({ topic, msgStr, io });

        if (!handledAsOtbr) {
          await handleDeviceHeartbeat(topic, msgStr, io);
        }

        return;
      }

      /*
       * Old FTD registration response handler - DO NOT REMOVE.
       */
      if (topic.startsWith('mainserver/ftd_response/')) {
        await handleFtdRegistrationResponse(msgStr, io);
        return;
      }

      /*
       * Old FTD delete response handler - DO NOT REMOVE.
       *
       * R5/Raspberry Pi OTBR keeps using:
       *   mainserver/ftd_delete_response/{eui64}
       *
       * This helper only normalizes ACK handling and does not change
       * the R5 topic or payload arrangement.
       */
      if (topic.startsWith('mainserver/ftd_delete_response/')) {
        handleFtdDeleteResponse(topic, msgStr, io);
        return;
      }

      /*
       * Old streetlight heartbeat placeholder - DO NOT REMOVE.
       */
      if (topic.startsWith('streetlight/') && topic.endsWith('/heartbeat')) {
        return;
      }

      /*
       * Old commission status handler - DO NOT REMOVE.
       */
      if (topic.startsWith('mainserver/commission_status/')) {
        await handleCommissionStatus(topic, msgStr, io);
        return;
      }
    } catch (err) {
      console.error('[MQTT Handler] Unhandled message error:', {
        topic,
        error: err.message,
        payload: msgStr.slice(0, 500),
      });
    }
  });
}

export {
  publish,
  publishFTDRegistration,
  requestFTDDeletion,
  publishFtdHeartbeatPoll,
  publishOtbrHeartbeatPoll,
  publishFtdHeartbeatPollAll,
  publishToOtbr,
  publishSetActiveProfile,
  publishTimeProfile,
  publishOtbrCommission,
  buildCleanTimeProfilePayload,
  normalizeTimeProfileForFirmware,
};

export default {
  setupMQTT,

  publish,
  publishFTDRegistration,
  requestFTDDeletion,
  publishFtdHeartbeatPoll,
  publishOtbrHeartbeatPoll,
  publishFtdHeartbeatPollAll,
  publishToOtbr,
  publishSetActiveProfile,
  publishTimeProfile,
  publishOtbrCommission,
};
