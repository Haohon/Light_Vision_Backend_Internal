import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const TimeProfileJob = sequelize.define(
  'TimeProfileJob',
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    target_mode: { type: DataTypes.STRING, allowNull: false, defaultValue: 'single' },
    target_type: { type: DataTypes.STRING, allowNull: false },
    target_value: { type: DataTypes.STRING, allowNull: false },
    profile_index: { type: DataTypes.INTEGER, allowNull: true },
    scope: { type: DataTypes.STRING, allowNull: false, defaultValue: 'single' },
    scheduled_time: { type: DataTypes.DATE, allowNull: true },
    gap_seconds: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 2 },
    profile_snapshot: { type: DataTypes.JSONB, allowNull: true },
    target_snapshot: { type: DataTypes.JSONB, allowNull: true },
    status: {
      type: DataTypes.ENUM(
        'created',
        'scheduled',
        'running',
        'completed',
        'partial',
        'failed',
        'cancelled',
      ),
      allowNull: false,
      defaultValue: 'created',
    },
    detail: { type: DataTypes.TEXT, allowNull: true },
    started_at: { type: DataTypes.DATE, allowNull: true },
    completed_at: { type: DataTypes.DATE, allowNull: true },
  },
  {
    tableName: 'time_profile_jobs',
    timestamps: true,
    indexes: [
      { fields: ['status'] },
      { fields: ['target_type', 'target_value'] },
      { fields: ['scheduled_time'] },
    ],
  },
);

export default TimeProfileJob;
