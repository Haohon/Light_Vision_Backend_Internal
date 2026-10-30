import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const LanternFaultState = sequelize.define(
  'LanternFaultState',
  {
    identity_key: { type: DataTypes.STRING, primaryKey: true },
    lantern_id: { type: DataTypes.STRING, allowNull: true },
    eui64: { type: DataTypes.STRING, allowNull: true },
    node_id: { type: DataTypes.STRING, allowNull: true },
    active_code: { type: DataTypes.STRING, allowNull: true },
    active_label: { type: DataTypes.STRING, allowNull: true },
    status: { type: DataTypes.STRING, allowNull: false, defaultValue: 'NORMAL' },
    first_seen_at: { type: DataTypes.DATE, allowNull: true },
    last_seen_at: { type: DataTypes.DATE, allowNull: true },
    candidate_code: { type: DataTypes.STRING, allowNull: true },
    candidate_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    normal_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    expected_pwm: { type: DataTypes.FLOAT, allowNull: true },
    expected_state: { type: DataTypes.STRING, allowNull: true },
    actual_state: { type: DataTypes.STRING, allowNull: true },
    availability_status: { type: DataTypes.STRING, allowNull: false, defaultValue: 'ONLINE' },
    classification_reason: { type: DataTypes.STRING, allowNull: true },
    latest_measurements: { type: DataTypes.JSONB, allowNull: true },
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
    tableName: 'lantern_fault_states',
    timestamps: true,
    underscored: true,
  },
);

export default LanternFaultState;
