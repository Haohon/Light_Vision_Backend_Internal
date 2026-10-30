import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const BlackoutState = sequelize.define(
  'BlackoutState',
  {
    group_id: { type: DataTypes.STRING, primaryKey: true },
    status: { type: DataTypes.STRING, allowNull: false, defaultValue: 'NORMAL' },
    incident_id: { type: DataTypes.STRING, allowNull: true },
    affected_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    denominator_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    affected_ratio: { type: DataTypes.FLOAT, allowNull: false, defaultValue: 0 },
    affected_lantern_ids: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    activation_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    restoration_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    first_seen_at: { type: DataTypes.DATE, allowNull: true },
    last_seen_at: { type: DataTypes.DATE, allowNull: true },
    resolved_at: { type: DataTypes.DATE, allowNull: true },
  },
  {
    tableName: 'blackout_states',
    timestamps: true,
    underscored: true,
  },
);

export default BlackoutState;
