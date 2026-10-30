import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const TimeProfileAttempt = sequelize.define(
  'TimeProfileAttempt',
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    job_id: { type: DataTypes.INTEGER, allowNull: false },
    profile_index: { type: DataTypes.INTEGER, allowNull: false },
    lantern_id: { type: DataTypes.STRING, allowNull: true },
    eui64: { type: DataTypes.STRING, allowNull: true },
    otbr_id: { type: DataTypes.STRING, allowNull: true },
    node_id: { type: DataTypes.STRING, allowNull: true },
    node_class: { type: DataTypes.STRING, allowNull: true },
    group_id: { type: DataTypes.STRING, allowNull: true },
    payload_snapshot: { type: DataTypes.JSONB, allowNull: true },
    status: {
      type: DataTypes.ENUM('pending', 'sending', 'sent', 'failed', 'skipped', 'cancelled'),
      allowNull: false,
      defaultValue: 'pending',
    },
    detail: { type: DataTypes.TEXT, allowNull: true },
    sent_at: { type: DataTypes.DATE, allowNull: true },
  },
  {
    tableName: 'time_profile_attempts',
    timestamps: true,
    indexes: [
      { fields: ['job_id'] },
      { fields: ['status'] },
      { fields: ['eui64'] },
      { fields: ['otbr_id'] },
    ],
  },
);

export default TimeProfileAttempt;
