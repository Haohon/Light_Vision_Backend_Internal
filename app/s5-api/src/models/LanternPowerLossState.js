import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const LanternPowerLossState = sequelize.define(
  'LanternPowerLossState',
  {
    identity_key: { type: DataTypes.STRING, primaryKey: true },
    lantern_id: { type: DataTypes.STRING, allowNull: true },
    eui64: { type: DataTypes.STRING, allowNull: true },
    node_id: { type: DataTypes.STRING, allowNull: true },
    group_id: { type: DataTypes.STRING, allowNull: true },
    status: { type: DataTypes.STRING, allowNull: false, defaultValue: 'NORMAL' },
    mains_status: { type: DataTypes.STRING, allowNull: false, defaultValue: 'UNKNOWN' },
    reason: { type: DataTypes.STRING, allowNull: true },
    evidence_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    restored_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    expected_on: { type: DataTypes.BOOLEAN, allowNull: true },
    availability_status: { type: DataTypes.STRING, allowNull: false, defaultValue: 'ONLINE' },
    vrms: { type: DataTypes.FLOAT, allowNull: true },
    ac_status: { type: DataTypes.INTEGER, allowNull: true },
    first_seen_at: { type: DataTypes.DATE, allowNull: true },
    last_seen_at: { type: DataTypes.DATE, allowNull: true },
    last_heartbeat_ts_ms: {
      type: DataTypes.BIGINT,
      allowNull: true,
      get() {
        const value = this.getDataValue('last_heartbeat_ts_ms');
        return value == null ? null : Number(value);
      },
    },
  },
  {
    tableName: 'lantern_power_loss_states',
    timestamps: true,
    underscored: true,
  },
);

export default LanternPowerLossState;
