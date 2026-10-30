// src/models/Heartbeat.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const Heartbeat = sequelize.define(
  'Heartbeat',
  {
    ack_code: { type: DataTypes.STRING, allowNull: true },
    node_id: { type: DataTypes.STRING, allowNull: true },
    time_stamp: { type: DataTypes.STRING, allowNull: true },
    vrms: { type: DataTypes.FLOAT, allowNull: true },
    irms: { type: DataTypes.FLOAT, allowNull: true },
    pwr: { type: DataTypes.FLOAT, allowNull: true },
    on_ctrl: { type: DataTypes.INTEGER, allowNull: true },
    off_ctrl: { type: DataTypes.INTEGER, allowNull: true },
    dim_ctrl: { type: DataTypes.INTEGER, allowNull: true },
    ctrl_mode: { type: DataTypes.INTEGER, allowNull: true },
    lamp_ctrl: { type: DataTypes.INTEGER, allowNull: true },
    ac_status: { type: DataTypes.INTEGER, allowNull: true },
    dc_status: { type: DataTypes.FLOAT, allowNull: true },
    msg_id: { type: DataTypes.STRING, allowNull: true },
    siv: { type: DataTypes.STRING, allowNull: true },
    hdop: { type: DataTypes.STRING, allowNull: true },
    gps_timefix: { type: DataTypes.INTEGER, allowNull: true },
    zcd: { type: DataTypes.INTEGER, allowNull: true },
    vsensor: { type: DataTypes.FLOAT, allowNull: true },
    auto_profile: { type: DataTypes.INTEGER, allowNull: true },
    queue_msg: { type: DataTypes.INTEGER, allowNull: true },
    pf: { type: DataTypes.FLOAT, allowNull: true },
    otbr_id: { type: DataTypes.STRING, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    tableName: 'heartbeats',
    timestamps: false,
  },
);

// ✅ Add helper function for saving heartbeat
export async function saveHeartbeatToDB(data) {
  return Heartbeat.create({
    ack_code: data.ack_code,
    node_id: data.node_id,
    time_stamp: data.time_stamp,
    vrms: data.vrms,
    irms: data.irms,
    pwr: data.pwr,
    on_ctrl: data.on_ctrl,
    off_ctrl: data.off_ctrl,
    dim_ctrl: data.dim_ctrl,
    ctrl_mode: data.ctrl_mode,
    lamp_ctrl: data.lamp_ctrl,
    ac_status: data.ac_status,
    dc_status: data.dc_status,
    msg_id: data.msg_id,
    siv: data.siv,
    hdop: data.hdop,
    gps_timefix: data.gps_timefix,
    zcd: data.zcd,
    vsensor: data.vsensor,
    auto_profile: data.auto_profile,
    queue_msg: data.queue_msg,
    pf: data.pf,
    otbr_id: data.otbr_id,
    created_at: data.created_at || new Date(),
  });
}

export default Heartbeat;
