import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const StreetlightRuleState = sequelize.define(
  'StreetlightRuleState',
  {
    identity_key: { type: DataTypes.STRING, primaryKey: true },
    node_id: { type: DataTypes.STRING, allowNull: true },
    group_id: { type: DataTypes.STRING, allowNull: true },
    expected_on: { type: DataTypes.BOOLEAN, allowNull: true },
    data_source: { type: DataTypes.STRING(32), allowNull: true },
    active_rule_id: { type: DataTypes.STRING(8), allowNull: true },
    status: { type: DataTypes.STRING(24), allowNull: false, defaultValue: 'NORMAL' },
    candidate_rule_id: { type: DataTypes.STRING(8), allowNull: true },
    candidate_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    clear_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    first_active_at: { type: DataTypes.DATE, allowNull: true },
    last_source_timestamp: { type: DataTypes.DATE, allowNull: true },
    last_evaluated_at: { type: DataTypes.DATE, allowNull: true },
    rule_version: { type: DataTypes.STRING, allowNull: true },
    config_version: { type: DataTypes.STRING, allowNull: true },
    latest_decision: { type: DataTypes.JSONB, allowNull: true },
  },
  {
    tableName: 'streetlight_rule_states',
    timestamps: true,
    underscored: true,
    indexes: [{ fields: ['group_id', 'active_rule_id'] }],
  },
);

export default StreetlightRuleState;
