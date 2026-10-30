import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

// What a row looked like before the first simulated heartbeat touched it, so
// undo can put it back. One open snapshot per (entity_type, entity_key):
// a second send to the same lantern must not overwrite the true "before".
// `existed = false` means the row did not exist, and undo deletes it.
const HeartbeatSimulationSnapshot = sequelize.define(
  'HeartbeatSimulationSnapshot',
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    entity_type: { type: DataTypes.STRING(32), allowNull: false },
    entity_key: { type: DataTypes.STRING, allowNull: false },
    identity_key: { type: DataTypes.STRING, allowNull: true },
    group_id: { type: DataTypes.STRING, allowNull: true },
    existed: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    snapshot: { type: DataTypes.JSONB, allowNull: true },
    restored_at: { type: DataTypes.DATE, allowNull: true },
  },
  {
    tableName: 'heartbeat_simulation_snapshots',
    timestamps: true,
    underscored: true,
    // Named explicitly: the generated name is 65 characters, Postgres cuts it
    // to 63, and sync() then fails every later boot looking for the full name
    // ("relation ... already exists"), skipping the rest of startup's schema
    // steps.
    indexes: [
      {
        name: 'heartbeat_sim_snapshots_open',
        fields: ['entity_type', 'entity_key', 'restored_at'],
      },
    ],
  },
);

export default HeartbeatSimulationSnapshot;
