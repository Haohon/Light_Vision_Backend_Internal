// src/models/DeviceEvent.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const DeviceEvent = sequelize.define(
  'DeviceEvent',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    type: {
      type: DataTypes.STRING,
      defaultValue: 'tilt_alarm',
    },
    event: {
      type: DataTypes.STRING,
      defaultValue: 'tilt_alarm',
    },
    event_code: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    event_name: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    category: {
      type: DataTypes.STRING,
      defaultValue: 'device_event',
    },
    source: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    severity: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    state: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    alarm: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
    },
    alert_required: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
    },
    notification_required: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
    },
    otbr_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    parent_otbr_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    eui64: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    ftd_eui64: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    node_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    group_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    msg_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    seq: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    tilt_angle_deg: {
      type: DataTypes.FLOAT,
      allowNull: true,
    },
    roll_deg: {
      type: DataTypes.FLOAT,
      allowNull: true,
    },
    pitch_deg: {
      type: DataTypes.FLOAT,
      allowNull: true,
    },
    mag_mg: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    impact_shock_mg: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    impact_delta_mg: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    vibration_rms_mg: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    active_events: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    latched_events: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    impact_count: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    freefall_count: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    vibration_count: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    reject_count: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    sensor_ok: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
    },
    calibrated: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
    },
    fault: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    fault_name: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    topic: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    payload: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
  },
  {
    tableName: 'device_events',
    timestamps: true,
    underscored: true,
    indexes: [
      { fields: ['eui64'] },
      { fields: ['otbr_id'] },
      { fields: ['event_code'] },
      { fields: ['severity'] },
      { fields: ['state'] },
      { fields: ['created_at'] },
    ],
  },
);

export default DeviceEvent;
