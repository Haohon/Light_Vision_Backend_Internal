import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const StreetlightRuleEvent = sequelize.define(
  'StreetlightRuleEvent',
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    identity_key: { type: DataTypes.STRING, allowNull: false },
    node_id: { type: DataTypes.STRING, allowNull: true },
    data_source: { type: DataTypes.STRING(32), allowNull: true },
    rule_id: { type: DataTypes.STRING(8), allowNull: false },
    transition: { type: DataTypes.STRING(24), allowNull: false },
    occurred_at: { type: DataTypes.DATE, allowNull: false },
    source_timestamp: { type: DataTypes.DATE, allowNull: true },
    rule_version: { type: DataTypes.STRING, allowNull: true },
    config_version: { type: DataTypes.STRING, allowNull: true },
    evidence: { type: DataTypes.JSONB, allowNull: true },
    observation_id: { type: DataTypes.BIGINT, allowNull: true },
  },
  {
    tableName: 'streetlight_rule_events',
    timestamps: true,
    underscored: true,
    indexes: [{ fields: ['identity_key', 'occurred_at'] }, { fields: ['rule_id', 'occurred_at'] }],
  },
);

export default StreetlightRuleEvent;
