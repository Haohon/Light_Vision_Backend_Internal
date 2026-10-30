import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const CanonicalNodeObservation = sequelize.define(
  'CanonicalNodeObservation',
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    identity_key: { type: DataTypes.STRING, allowNull: false },
    node_id: { type: DataTypes.STRING, allowNull: true },
    data_source: { type: DataTypes.STRING(32), allowNull: false },
    source_timestamp: { type: DataTypes.DATE, allowNull: true },
    received_at: { type: DataTypes.DATE, allowNull: false },
    message_id: { type: DataTypes.STRING, allowNull: true },
    parse_ok: { type: DataTypes.BOOLEAN, allowNull: false },
    parse_errors: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },
    normalizer_version: { type: DataTypes.STRING, allowNull: false },
    canonical_payload: { type: DataTypes.JSONB, allowNull: false },
    raw_payload: { type: DataTypes.JSONB, allowNull: true },
    raw_text: { type: DataTypes.TEXT, allowNull: true },
  },
  {
    tableName: 'canonical_node_observations',
    timestamps: true,
    underscored: true,
    indexes: [
      { fields: ['identity_key', 'source_timestamp'] },
      { fields: ['data_source', 'source_timestamp'] },
    ],
  },
);

export default CanonicalNodeObservation;
