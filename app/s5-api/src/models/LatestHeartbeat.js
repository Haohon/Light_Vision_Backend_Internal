import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const LatestHeartbeat = sequelize.define(
  'LatestHeartbeat',
  {
    node_id: { type: DataTypes.STRING, primaryKey: true },
    status: { type: DataTypes.STRING },
    ack_code: { type: DataTypes.STRING },
    brightness: { type: DataTypes.INTEGER },
    vrms: { type: DataTypes.FLOAT },
    irms: { type: DataTypes.FLOAT },
    pwr: { type: DataTypes.FLOAT },
    pf: { type: DataTypes.FLOAT },
    lat: { type: DataTypes.FLOAT, allowNull: true },
    lon: { type: DataTypes.FLOAT, allowNull: true },
    reported_time: { type: DataTypes.STRING },
    ts_ms: {
      type: DataTypes.BIGINT,
      allowNull: false,
      get() {
        const v = this.getDataValue('ts_ms');
        return v == null ? null : Number(v); // <-- force number
      },
    },

    gps_timefix: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },

    auto_profile: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },

    control_profile: {
      type: DataTypes.STRING(16),
      allowNull: true,
    },

    // ✅ NEW FIELDS
    lantern_status: {
      type: DataTypes.STRING(32),
      allowNull: true,
    },
    lantern_fault: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    lantern_warning: {
      type: DataTypes.STRING(32),
      allowNull: true,
      defaultValue: null,
    },
    lantern_fault_code: { type: DataTypes.STRING, allowNull: true },
    lantern_fault_label: { type: DataTypes.STRING, allowNull: true },
    lantern_fault_status: { type: DataTypes.STRING, allowNull: true },
    lantern_expected_pwm: { type: DataTypes.FLOAT, allowNull: true },
    lantern_expected_state: { type: DataTypes.STRING, allowNull: true },
    lantern_actual_state: { type: DataTypes.STRING, allowNull: true },
    availability_status: { type: DataTypes.STRING, allowNull: true },
    lantern_fault_reason: { type: DataTypes.STRING, allowNull: true },
    mains_status: { type: DataTypes.STRING, allowNull: true },
    power_loss_status: { type: DataTypes.STRING, allowNull: true },
    power_loss_reason: { type: DataTypes.STRING, allowNull: true },
    blackout_status: { type: DataTypes.STRING, allowNull: true },
    blackout_group_id: { type: DataTypes.STRING, allowNull: true },
    blackout_incident_id: { type: DataTypes.STRING, allowNull: true },
  },
  {
    tableName: 'latest_heartbeats',
    timestamps: true,
    underscored: true,
  },
);

export default LatestHeartbeat;
