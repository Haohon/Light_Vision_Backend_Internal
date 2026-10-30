import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const DeviceFaultEpisode = sequelize.define(
  'DeviceFaultEpisode',
  {
    id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
    episode_key: { type: DataTypes.STRING, allowNull: false, unique: true },
    source_alert_id: { type: DataTypes.INTEGER, allowNull: false },
    identity_key: { type: DataTypes.STRING, allowNull: false },
    lantern_id: { type: DataTypes.STRING, allowNull: true },
    eui64: { type: DataTypes.STRING, allowNull: true },
    node_id: { type: DataTypes.STRING, allowNull: true },
    group_id: { type: DataTypes.STRING, allowNull: true },
    parliament: { type: DataTypes.STRING, allowNull: true },
    source: { type: DataTypes.STRING, allowNull: true },
    fault_type: { type: DataTypes.STRING, allowNull: true },
    fault_code: { type: DataTypes.STRING, allowNull: true },
    fault_label: { type: DataTypes.STRING, allowNull: true },
    severity: { type: DataTypes.STRING, allowNull: true },
    status: { type: DataTypes.STRING, allowNull: false, defaultValue: 'active' },
    started_at: { type: DataTypes.DATE, allowNull: false },
    last_fault_at: { type: DataTypes.DATE, allowNull: true },
    recovered_at: { type: DataTypes.DATE, allowNull: true },
    recovery_seconds: { type: DataTypes.INTEGER, allowNull: true },
    recovery_method: { type: DataTypes.STRING, allowNull: true },
    payload: { type: DataTypes.JSONB, allowNull: true },
  },
  {
    tableName: 'device_fault_episodes',
    timestamps: true,
    underscored: true,
    indexes: [
      { unique: true, fields: ['episode_key'] },
      { fields: ['identity_key', 'started_at'] },
      { fields: ['status', 'started_at'] },
      { fields: ['fault_code', 'started_at'] },
      { fields: ['parliament', 'started_at'] },
      { fields: ['recovered_at'] },
      { fields: ['source_alert_id'] },
    ],
  },
);

export default DeviceFaultEpisode;
