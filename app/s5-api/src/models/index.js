// src/models/index.js

import Device from './Device.js';
import DeviceAlert from './DeviceAlert.js';
import DeviceFaultEpisode from './DeviceFaultEpisode.js';
import DeviceEvent from './DeviceEvent.js';
import LatestHeartbeat from './LatestHeartbeat.js';
import Heartbeat from './Heartbeat.js';
import ActiveProfileSchedule from './ActiveProfileSchedule.js';
import Alert from './Alert.js';
import CommissionLog from './CommissionLog.js';
import InventoryItem from './InventoryItem.js';
import InventoryPole from './InventoryPole.js';
import InventoryAsset from './InventoryAsset.js';
import LanternModel from './LanternModel.js';
import KwhReport from './KwhReport.js';
import NetworkEvent from './NetworkEvent.js';
import OtaJob from './OtaJob.js';
import OTBR from './OTBR.js';
import Profile from './Profile.js';
import Schedule from './Schedule.js';
import Ticket from './Ticket.js';
import LanternProfile from './LanternProfile.js';
import TimeProfileJob from './TimeProfileJob.js';
import TimeProfileAttempt from './TimeProfileAttempt.js';
import ActiveProfileJob from './ActiveProfileJob.js';
import ActiveProfileAttempt from './ActiveProfileAttempt.js';
import LanternCommandExpectation from './LanternCommandExpectation.js';
import LanternFaultState from './LanternFaultState.js';
import LanternPowerLossState from './LanternPowerLossState.js';
import LanternState from './LanternState.js';
import LanternStateTransition from './LanternStateTransition.js';
import BlackoutState from './BlackoutState.js';
import NightOperationLanternDaily from './NightOperationLanternDaily.js';
import SelmosNodeStatus from './SelmosNodeStatus.js';
import SelmosHeartbeat from './SelmosHeartbeat.js';
import AccountUser from './AccountUser.js';

// ---------------------------------------------------------------------------
// Define Associations Here
// ---------------------------------------------------------------------------

// LatestHeartbeat → Device
// Meaning: each heartbeat belongs to 1 device record
LatestHeartbeat.belongsTo(Device, {
  foreignKey: 'node_id',   // column in latest_heartbeats table
  targetKey: 'node_id',    // column in devices table
  as: 'device'
});

// (Optional) If you want Device.hasOne(LatestHeartbeat)
Device.hasOne(LatestHeartbeat, {
  foreignKey: 'node_id',
  sourceKey: 'node_id',
  as: 'latest'
});

// ---------------------------------------------------------------------------
// Export all models
// ---------------------------------------------------------------------------
export {
  Device,
  DeviceAlert,
  DeviceFaultEpisode,
  DeviceEvent,
  LatestHeartbeat,
  Heartbeat,
  ActiveProfileSchedule,
  Alert,
  CommissionLog,
  InventoryItem,
  InventoryPole,
  InventoryAsset,
  LanternModel,
  KwhReport,
  NetworkEvent,
  OtaJob,
  OTBR,
  Profile,
  Schedule,
  Ticket,
  LanternProfile,
  TimeProfileJob,
  TimeProfileAttempt,
  ActiveProfileJob,
  ActiveProfileAttempt,
  LanternCommandExpectation,
  LanternFaultState,
  LanternPowerLossState,
  LanternState,
  LanternStateTransition,
  BlackoutState,
  NightOperationLanternDaily,
  SelmosNodeStatus,
  SelmosHeartbeat,
  AccountUser,
};
