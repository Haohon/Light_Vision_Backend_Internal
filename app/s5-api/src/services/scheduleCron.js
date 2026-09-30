// s5-api/src/services/scheduleCron.js
import cron from "node-cron";
import { Op } from "sequelize";
import fs from "fs";
import path from "path";

import Schedule from "../models/Schedule.js";
import Device from "../models/Device.js";
import ActiveProfileSchedule from "../models/ActiveProfileSchedule.js";
import Otbr from "../models/OTBR.js";
import { publishTimeProfile, publishSetActiveProfile, publishFtdHeartbeatPollAll, publishOtbrHeartbeatPoll } from "./mqttHandler.js";
import {
  FTD_TIME_PROFILE_BLOCK_REASON,
  FTD_TIME_PROFILE_PUSH_ENABLED,
  runDueActiveProfileJobs,
  runDueTimeProfileJobs,
} from "./timeProfileJobService.js";

console.log("[Scheduler] scheduleCron.js loaded");

// Local timezone
process.env.TZ = "Asia/Kuala_Lumpur";

const CONFIG_PATH = path.join(process.cwd(), "src/config/config.json");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const normEui64 = (v) => String(v || "")
  .trim()
  .replace(/^0x/i, "")
  .toUpperCase();


async function triggerNodeOtbrPollAllHeartbeats(reason = "scheduled_15min_poll") {
  try {
    const otbrs = await Otbr.findAll();

    if (!otbrs.length) {
      console.warn("[HEARTBEAT-POLL] No OTBR records found; poll-all skipped");
      return;
    }

    let published = 0;

    for (const otbr of otbrs) {
      if (!otbr.otbr_id) continue;

      try {
        const result = await publishFtdHeartbeatPollAll({
          otbrId: otbr.otbr_id,
          reason,
          intervalMs: 1000,
          timeoutMs: 3000,
        });

        published += 1;
        console.log(
          `[HEARTBEAT-POLL] queued poll-all otbr_id=${otbr.otbr_id} topic=${result.topic} request_id=${result.payload.request_id}`
        );
      } catch (err) {
        console.error(
          `[HEARTBEAT-POLL] failed to queue poll-all otbr_id=${otbr.otbr_id}:`,
          err.message
        );
      }
    }

    console.log(`[HEARTBEAT-POLL] poll-all trigger completed published=${published}`);
  } catch (err) {
    console.error("[HEARTBEAT-POLL] poll-all scheduler failed:", err.message);
  }
}

async function triggerNodeOtbrSelfHeartbeats(reason = "scheduled_15min_poll") {
  try {
    const otbrs = await Otbr.findAll();

    if (!otbrs.length) {
      console.warn("[HEARTBEAT-POLL] No OTBR records found; OTBR self poll skipped");
      return;
    }

    let published = 0;

    for (const otbr of otbrs) {
      if (!otbr.otbr_id) continue;

      try {
        const result = await publishOtbrHeartbeatPoll({
          otbrId: otbr.otbr_id,
          reason,
        });

        published += 1;

        console.log(
          `[HEARTBEAT-POLL] queued OTBR self poll otbr_id=${otbr.otbr_id} ` +
          `topic=${result.topic} request_id=${result.payload.request_id}`
        );
      } catch (err) {
        console.error(
          `[HEARTBEAT-POLL] failed to queue OTBR self poll otbr_id=${otbr.otbr_id}:`,
          err.message
        );
      }
    }

    console.log(`[HEARTBEAT-POLL] OTBR self poll trigger completed published=${published}`);
  } catch (err) {
    console.error("[HEARTBEAT-POLL] OTBR self poll scheduler failed:", err.message);
  }
}

function loadProfileFromConfig(profileIndex) {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, "utf-8");
    const config = JSON.parse(raw);

    if (!Array.isArray(config.p)) {
      console.warn("[SCHEDULE] config.json has no 'p' array");
      return null;
    }

    const profile = config.p.find((p) => p.p_id === profileIndex);
    if (!profile) {
      console.warn(
        `[SCHEDULE] No profile with p_id=${profileIndex} in config.json`
      );
      return null;
    }

    return profile;
  } catch (err) {
    console.error("[SCHEDULE] Failed to read config.json:", err);
    return null;
  }
}

export function startScheduleCron() {
  console.log("[Scheduler] startScheduleCron called");

  const HEARTBEAT_POLL_CRON = "*/15 * * * *";

  cron.schedule(HEARTBEAT_POLL_CRON, async () => {
    const now = new Date();
    const reason = "scheduled_15min_poll";

    console.log(
      `[HEARTBEAT-POLL] Cron at ${now.toLocaleString()} (local time) ` +
      `cron=${HEARTBEAT_POLL_CRON}`
    );

    // 1. Poll Node-OTBR own heartbeat.
    await triggerNodeOtbrSelfHeartbeats(reason);

    // Small gap to avoid command burst to LTE modem.
    await sleep(500);

    // 2. Ask Node-OTBR to poll all registered Node-FTDs.
    await triggerNodeOtbrPollAllHeartbeats(reason);
  });


  // ======================================================================
  //  TIME PROFILE SCHEDULE
  //  - Durable jobs are the source of truth for new schedules.
  //  - Schedule table rows are legacy compatibility rows only; do not create
  //    new rows there from the v2 API.
  // ======================================================================
  cron.schedule("0 * * * * *", async () => {
    const now = new Date();
    console.log(
      `[SCHEDULE] Cron (time-profile) at ${now.toLocaleString()} (local time)`
    );

    try {
      const dueJobCount = await runDueTimeProfileJobs(now);
      if (dueJobCount > 0) {
        console.log(`[SCHEDULE] Processed ${dueJobCount} durable time-profile job(s)`);
      }

      const dueSchedules = await Schedule.findAll({
        where: {
          status: "scheduled",
          scheduledTime: { [Op.lte]: now },
        },
      });

      console.log(
        `[SCHEDULE] Found ${dueSchedules.length} pending time-profile schedules`
      );

      if (!dueSchedules.length) return;

      for (const s of dueSchedules) {
        const scheduleTimeLocal = new Date(s.scheduledTime);
        const gapSeconds = s.gapSeconds || 5;

        console.log(
          `\n[SCHEDULE] Processing time-profile ID: ${s.id}, profileId: ${
            s.profileId
          }, ` +
            `targetType: ${s.targetType}, targetId: ${
              s.targetId
            }, scheduledTime: ${scheduleTimeLocal.toLocaleString()}, gap=${gapSeconds}s`
        );

        try {
          s.status = "sending";
          await s.save();

          const profileIndex = s.profileId;
          if (
            profileIndex == null ||
            Number.isNaN(Number(profileIndex))
          ) {
            console.warn(
              `[SCHEDULE] Invalid profileId/index "${s.profileId}" for schedule ${s.id}, skipping`
            );
            s.status = "failed";
            s.sentAt = new Date();
            await s.save();
            continue;
          }

          const profile = loadProfileFromConfig(Number(profileIndex));
          if (!profile) {
            console.warn(
              `[SCHEDULE] Profile data not found in config.json for index ${profileIndex}, skipping schedule ${s.id}`
            );
            s.status = "failed";
            s.sentAt = new Date();
            await s.save();
            continue;
          }

          console.log(
            "[SCHEDULE] Loaded stages for profile index",
            profileIndex,
            ":",
            profile
          );

          if (!FTD_TIME_PROFILE_PUSH_ENABLED) {
            console.warn(
              `TIME_PROFILE_JOB|event=blocked reason=ftd_time_profile_push_disabled target_type=${s.targetType} target_value=${s.targetId}`
            );
            console.warn(
              `[SCHEDULE] Time-profile schedule ${s.id} blocked: ${FTD_TIME_PROFILE_BLOCK_REASON}`
            );
            s.status = "failed";
            s.sentAt = new Date();
            await s.save();
            continue;
          }

          // ----------------------------------------------------------
          // CASE 1: New flow – single EUI-64
          // ----------------------------------------------------------
          if (s.targetType === "eui64") {
            const eui64 = normEui64(s.targetId);
            if (!eui64) {
              console.warn(
                `[SCHEDULE] Empty eui64 for schedule ${s.id}, skipping`
              );
              s.status = "failed";
              s.sentAt = new Date();
              await s.save();
              continue;
            }

            const device = await Device.findOne({ where: { eui64 } });
            if (!device) {
              console.warn(
                `[SCHEDULE] Device with eui64=${eui64} not found, skipping schedule ${s.id}`
              );
              s.status = "failed";
              s.sentAt = new Date();
              await s.save();
              continue;
            }

            const otbrId = device.otbr_id;
            if (!otbrId) {
              console.warn(
                `[SCHEDULE] OTBR not found for eui64=${eui64}, skipping schedule ${s.id}`
              );
              s.status = "failed";
              s.sentAt = new Date();
              await s.save();
              continue;
            }

            console.log(`[SCHEDULE] OTBR determined: ${otbrId}`);

            const payload = {
              index: Number(profileIndex),
              t_on: profile.t_on,
              t1: profile.t1,
              t2: profile.t2,
              t3: profile.t3,
              t4: profile.t4,
              t5: profile.t5,
              t_off: profile.t_off,
              eui64, // ✅ new identity
            };

            console.log("[SCHEDULE] Payload ready (eui64):", payload);
            console.log(
              `[SCHEDULE] Publishing time-profile to OTBR ${otbrId} for eui64:${eui64}`
            );

            await publishTimeProfile(otbrId, payload);
            console.log(
              `[SCHEDULE] MQTT publish successful for schedule ${s.id}`
            );

            s.status = "sent";
            s.sentAt = new Date();
            await s.save();
            console.log(
              `[SCHEDULE] Schedule ${s.id} status updated to 'sent'`
            );
          }

          // ----------------------------------------------------------
          // CASE 2: Legacy – single node_id (kept for backward compat)
          // ----------------------------------------------------------
          else if (s.targetType === "node_id") {
            const device = await Device.findOne({
              where: { node_id: s.targetId },
            });
            if (!device) {
              console.warn(
                `[SCHEDULE] Device ${s.targetId} not found, skipping schedule ${s.id}`
              );
              s.status = "failed";
              s.sentAt = new Date();
              await s.save();
              continue;
            }

            const otbrId = device.otbr_id;
            if (!otbrId) {
              console.warn(
                `[SCHEDULE] OTBR not found for device ${s.targetId}, skipping schedule ${s.id}`
              );
              s.status = "failed";
              s.sentAt = new Date();
              await s.save();
              continue;
            }

            const eui64 = normEui64(device.eui64);

            console.log(`[SCHEDULE] OTBR determined: ${otbrId}`);

            const payload = {
              index: Number(profileIndex),
              t_on: profile.t_on,
              t1: profile.t1,
              t2: profile.t2,
              t3: profile.t3,
              t4: profile.t4,
              t5: profile.t5,
              t_off: profile.t_off,
              node_id: s.targetId, // legacy field
              eui64,               // ✅ new field (preferred by OTBR)
            };

            console.log("[SCHEDULE] Payload ready (legacy node_id):", payload);
            console.log(
              `[SCHEDULE] Publishing time-profile to OTBR ${otbrId} for node_id:${s.targetId}`
            );

            await publishTimeProfile(otbrId, payload);
            console.log(
              `[SCHEDULE] MQTT publish successful for schedule ${s.id}`
            );

            s.status = "sent";
            s.sentAt = new Date();
            await s.save();
            console.log(
              `[SCHEDULE] Schedule ${s.id} status updated to 'sent'`
            );
          }

          // ----------------------------------------------------------
          // CASE 3: group_id – fan out to devices in group
          // (If you changed createSchedule to fan-out per device (eui64),
          //  this path will rarely be used, but it is kept for safety.)
          // ----------------------------------------------------------
          else if (s.targetType === "group_id") {
            const devices = await Device.findAll({
              where: { group_id: s.targetId },
            });

            if (!devices || devices.length === 0) {
              console.warn(
                `[SCHEDULE] No devices found for group_id=${s.targetId}, schedule ${s.id}`
              );
              s.status = "failed";
              s.sentAt = new Date();
              await s.save();
              continue;
            }

            console.log(
              `[SCHEDULE] Group ${s.targetId} → ${devices.length} devices, gap=${gapSeconds}s`
            );

            for (const dev of devices) {
              const otbrId = dev.otbr_id;
              const eui64 = normEui64(dev.eui64);

              if (!otbrId) {
                console.warn(
                  `[SCHEDULE] Device ${dev.node_id || eui64} has no otbr_id, skipping this device`
                );
                continue;
              }
              if (!eui64) {
                console.warn(
                  `[SCHEDULE] Device ${dev.node_id} has no eui64, skipping this device`
                );
                continue;
              }

              const payload = {
                index: Number(profileIndex),
                t_on: profile.t_on,
                t1: profile.t1,
                t2: profile.t2,
                t3: profile.t3,
                t4: profile.t4,
                t5: profile.t5,
                t_off: profile.t_off,
                eui64, // ✅ send by eui64
              };

              console.log(
                `[SCHEDULE] Group send (time-profile) → OTBR ${otbrId}, eui64 ${eui64}`
              );
              await publishTimeProfile(otbrId, payload);
              await sleep(gapSeconds * 1000);
            }

            s.status = "sent";
            s.sentAt = new Date();
            await s.save();
            console.log(
              `[SCHEDULE] Schedule ${s.id} for group ${s.targetId} marked as 'sent'`
            );
          } else {
            console.warn(
              `[SCHEDULE] Unknown targetType "${s.targetType}" for schedule ${s.id}, skipping`
            );
            s.status = "failed";
            s.sentAt = new Date();
            await s.save();
          }
        } catch (err) {
          console.error(
            `[SCHEDULE] Failed to process schedule ${s.id}:`,
            err
          );
          try {
            s.status = "failed";
            s.sentAt = new Date();
            await s.save();
          } catch (saveErr) {
            console.error(
              `[SCHEDULE] Also failed to mark schedule ${s.id} as failed:`,
              saveErr
            );
          }
        }
      }

      const remainingProcessing = await Schedule.count({
        where: { status: { [Op.in]: ["scheduled", "sending"] } },
      });

      console.log(
        `[SCHEDULE] Remaining time-profile jobs (scheduled/sending): ${remainingProcessing}`
      );
    } catch (err) {
      console.error("[SCHEDULE] Cron execution error (time-profile):", err);
    }
  });

  // ======================================================================
  //  ACTIVE PROFILE SCHEDULE
  //  - Durable jobs are the source of truth for new schedules.
  //  - ActiveProfileSchedule rows are legacy compatibility rows only.
  // ======================================================================
  const ACTIVE_GROUP_GAP_SEC = 1;

  cron.schedule("10 * * * * *", async () => {
    const now = new Date();
    console.log(
      `[ACTIVE-SCHEDULE] Cron (active-profile) at ${now.toLocaleString()} (local time)`
    );

    try {
      const dueJobCount = await runDueActiveProfileJobs(now);
      if (dueJobCount > 0) {
        console.log(`[ACTIVE-SCHEDULE] Processed ${dueJobCount} durable active-profile job(s)`);
      }

      const due = await ActiveProfileSchedule.findAll({
        where: {
          status: "scheduled",
          scheduledTime: { [Op.lte]: now },
        },
      });

      console.log(
        `[ACTIVE-SCHEDULE] Found ${due.length} pending active-profile schedules`
      );

      if (!due.length) return;

      for (const s of due) {
        const scheduleTimeLocal = new Date(s.scheduledTime);

        console.log(
          `\n[ACTIVE-SCHEDULE] Processing ID: ${s.id}, activeProfile: ${
            s.activeProfile
          }, targetType: ${s.targetType}, targetId: ${
            s.targetId
          }, scheduledTime: ${scheduleTimeLocal.toLocaleString()}`
        );

        try {
          s.status = "sending";
          await s.save();

          const activeProfile = Number(s.activeProfile);
          if (
            Number.isNaN(activeProfile) ||
            activeProfile < 0 ||
            activeProfile > 5
          ) {
            console.warn(
              `[ACTIVE-SCHEDULE] Invalid activeProfile "${s.activeProfile}" for schedule ${s.id}, skipping`
            );
            s.status = "failed";
            s.sentAt = new Date();
            await s.save();
            continue;
          }

          // ------------------------------------------------------
          // CASE 1: New flow – single EUI-64
          // ------------------------------------------------------
          if (s.targetType === "eui64") {
            const eui64 = normEui64(s.targetId);
            if (!eui64) {
              console.warn(
                `[ACTIVE-SCHEDULE] Empty eui64 for schedule ${s.id}, skipping`
              );
              s.status = "failed";
              s.sentAt = new Date();
              await s.save();
              continue;
            }

            const device = await Device.findOne({ where: { eui64 } });
            if (!device) {
              console.warn(
                `[ACTIVE-SCHEDULE] Device with eui64=${eui64} not found, skipping schedule ${s.id}`
              );
              s.status = "failed";
              s.sentAt = new Date();
              await s.save();
              continue;
            }

            const otbrId = device.otbr_id;
            if (!otbrId) {
              console.warn(
                `[ACTIVE-SCHEDULE] OTBR not found for eui64=${eui64}, skipping schedule ${s.id}`
              );
              s.status = "failed";
              s.sentAt = new Date();
              await s.save();
              continue;
            }

            console.log(
              `[ACTIVE-SCHEDULE] Publishing set_active_profile to OTBR ${otbrId} for eui64:${eui64}, profile=${activeProfile}`
            );

            await publishSetActiveProfile(
              otbrId,
              "eui64",
              eui64,
              activeProfile
            );

            s.status = "sent";
            s.sentAt = new Date();
            await s.save();
            console.log(
              `[ACTIVE-SCHEDULE] Schedule ${s.id} status updated to 'sent'`
            );
          }

          // ------------------------------------------------------
          // CASE 2: Legacy – single node_id
          // ------------------------------------------------------
          else if (s.targetType === "node_id") {
            const device = await Device.findOne({
              where: { node_id: s.targetId },
            });
            if (!device) {
              console.warn(
                `[ACTIVE-SCHEDULE] Device ${s.targetId} not found, skipping schedule ${s.id}`
              );
              s.status = "failed";
              s.sentAt = new Date();
              await s.save();
              continue;
            }

            const otbrId = device.otbr_id;
            const eui64 = normEui64(device.eui64);

            if (!otbrId) {
              console.warn(
                `[ACTIVE-SCHEDULE] OTBR not found for device ${s.targetId}, skipping schedule ${s.id}`
              );
              s.status = "failed";
              s.sentAt = new Date();
              await s.save();
              continue;
            }

            console.log(
              `[ACTIVE-SCHEDULE] Publishing set_active_profile to OTBR ${otbrId} for node_id:${s.targetId}, eui64:${eui64}, profile=${activeProfile}`
            );

            // ✅ Notify OTBR using eui64 (primary), still pass node_id if your payload supports it.
            await publishSetActiveProfile(
              otbrId,
              "eui64",
              eui64,
              activeProfile
            );

            s.status = "sent";
            s.sentAt = new Date();
            await s.save();
            console.log(
              `[ACTIVE-SCHEDULE] Schedule ${s.id} status updated to 'sent'`
            );
          }

          // ------------------------------------------------------
          // CASE 3: group_id – expand to devices and stagger
          // ------------------------------------------------------
          else if (s.targetType === "group_id") {
            const devices = await Device.findAll({
              where: { group_id: s.targetId },
            });

            if (!devices || devices.length === 0) {
              console.warn(
                `[ACTIVE-SCHEDULE] No devices found for group_id=${s.targetId}, schedule ${s.id}`
              );
              s.status = "failed";
              s.sentAt = new Date();
              await s.save();
              continue;
            }

            console.log(
              `[ACTIVE-SCHEDULE] Group ${s.targetId} → ${devices.length} devices, gap=${ACTIVE_GROUP_GAP_SEC}s`
            );

            for (const dev of devices) {
              const otbrId = dev.otbr_id;
              const eui64 = normEui64(dev.eui64);

              if (!otbrId) {
                console.warn(
                  `[ACTIVE-SCHEDULE] Device ${dev.node_id || eui64} has no otbr_id, skipping this device`
                );
                continue;
              }
              if (!eui64) {
                console.warn(
                  `[ACTIVE-SCHEDULE] Device ${dev.node_id} has no eui64, skipping this device`
                );
                continue;
              }

              console.log(
                `[ACTIVE-SCHEDULE] Group send (active-profile) → OTBR ${otbrId}, eui64 ${eui64}, profile=${activeProfile}`
              );

              await publishSetActiveProfile(
                otbrId,
                "eui64",
                eui64,
                activeProfile
              );
              await sleep(ACTIVE_GROUP_GAP_SEC * 1000);
            }

            s.status = "sent";
            s.sentAt = new Date();
            await s.save();
            console.log(
              `[ACTIVE-SCHEDULE] Schedule ${s.id} for group ${s.targetId} marked as 'sent'`
            );
          } else {
            console.warn(
              `[ACTIVE-SCHEDULE] Unknown targetType "${s.targetType}" for schedule ${s.id}, skipping`
            );
            s.status = "failed";
            s.sentAt = new Date();
            await s.save();
          }
        } catch (err) {
          console.error(
            `[ACTIVE-SCHEDULE] Failed to process schedule ${s.id}:`,
            err
          );
          try {
            s.status = "failed";
            s.sentAt = new Date();
            await s.save();
          } catch (saveErr) {
            console.error(
              `[ACTIVE-SCHEDULE] Also failed to mark schedule ${s.id} as failed:`,
              saveErr
            );
          }
        }
      }

      const remaining = await ActiveProfileSchedule.count({
        where: { status: { [Op.in]: ["scheduled", "sending"] } },
      });

      console.log(
        `[ACTIVE-SCHEDULE] Remaining jobs (scheduled/sending): ${remaining}`
      );
    } catch (err) {
      console.error(
        "[ACTIVE-SCHEDULE] Cron execution error (active-profile):",
        err
      );
    }
  });

  console.log(
    "⏰ Schedule cron initialized: time-profile @ sec 0, active-profile @ sec 10"
  );
}
