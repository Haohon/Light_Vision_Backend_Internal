// src/models/DeviceAlert.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';
import { recordDeviceAlertTransition } from '../services/deviceFaultEpisodeService.js';

const DeviceAlert = sequelize.define(
  'DeviceAlert',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    alert_key: {
      type: DataTypes.STRING,
      allowNull: false,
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
    severity: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    status: {
      type: DataTypes.STRING,
      allowNull: false,
      defaultValue: 'active',
    },
    state: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    alarm: {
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
    scope_key: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    source: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    archived_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    archived_reason: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    merged_into_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    first_seen_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    last_seen_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    acknowledged_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    acknowledged_by: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    resolved_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    resolved_by: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    count: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 1,
    },
    latest_event_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    latest_payload: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
  },
  {
    tableName: 'device_alerts',
    timestamps: true,
    underscored: true,
    indexes: [
      { unique: true, fields: ['alert_key'] },
      { fields: ['status'] },
      { fields: ['severity'] },
      { fields: ['eui64'] },
      { fields: ['otbr_id'] },
      { fields: ['last_seen_at'] },
      { fields: ['scope_key'] },
      { fields: ['archived_at'] },
    ],
    hooks: {
      afterCreate: async (alert, options) => {
        try {
          await recordDeviceAlertTransition(alert, {
            created: true,
            transaction: options.transaction,
          });
        } catch (error) {
          console.error('[fault-episode] create transition failed:', error.message);
        }
      },
      afterUpdate: async (alert, options) => {
        try {
          await recordDeviceAlertTransition(alert, {
            previousStatus: alert.previous('status'),
            previousLastSeenAt: alert.previous('last_seen_at'),
            transaction: options.transaction,
          });
        } catch (error) {
          console.error('[fault-episode] update transition failed:', error.message);
        }
      },
    },
  },
);

export default DeviceAlert;
