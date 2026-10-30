import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const StreetlightAreaRuleState = sequelize.define(
  'StreetlightAreaRuleState',
  {
    scope_key: { type: DataTypes.STRING, primaryKey: true },
    group_id: { type: DataTypes.STRING, allowNull: false },
    status: { type: DataTypes.STRING(24), allowNull: false, defaultValue: 'NORMAL' },
    incident_id: { type: DataTypes.STRING, allowNull: true },
    first_active_at: { type: DataTypes.DATE, allowNull: true },
    recovery_started_at: { type: DataTypes.DATE, allowNull: true },
    last_evaluated_at: { type: DataTypes.DATE, allowNull: true },
    topology_version: { type: DataTypes.STRING, allowNull: true },
    config_version: { type: DataTypes.STRING, allowNull: true },
    latest_evaluation: { type: DataTypes.JSONB, allowNull: true },
  },
  {
    tableName: 'streetlight_area_rule_states',
    timestamps: true,
    underscored: true,
  },
);

export default StreetlightAreaRuleState;
