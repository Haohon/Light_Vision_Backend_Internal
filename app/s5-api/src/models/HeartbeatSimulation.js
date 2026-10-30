import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

// One row per simulated heartbeat, for the simulator's History tab.
// mode 'live': sent into the live system; `observation_id` is the
//   canonical_node_observations row it created, and undo deletes it.
// mode 'test': a Test run, logged only -- it changed no lantern, so undo and
//   every "still simulated" count must filter on mode = 'live'.
const HeartbeatSimulation = sequelize.define(
  'HeartbeatSimulation',
  {
    id: { type: DataTypes.BIGINT, autoIncrement: true, primaryKey: true },
    mode: { type: DataTypes.STRING(8), allowNull: false, defaultValue: 'live' },
    identity_key: { type: DataTypes.STRING, allowNull: false },
    node_id: { type: DataTypes.STRING, allowNull: false },
    lantern_id: { type: DataTypes.STRING, allowNull: true },
    group_id: { type: DataTypes.STRING, allowNull: true },
    parliament: { type: DataTypes.STRING, allowNull: true },
    event: { type: DataTypes.JSONB, allowNull: false },
    result: { type: DataTypes.JSONB, allowNull: true },
    observation_id: { type: DataTypes.BIGINT, allowNull: true },
    created_by: { type: DataTypes.STRING, allowNull: true },
    undone_at: { type: DataTypes.DATE, allowNull: true },
  },
  {
    tableName: 'heartbeat_simulations',
    timestamps: true,
    underscored: true,
    indexes: [
      {
        name: 'heartbeat_simulations_identity_key_undone_at',
        fields: ['identity_key', 'undone_at'],
      },
      { name: 'heartbeat_simulations_node_id_created_at', fields: ['node_id', 'created_at'] },
    ],
  },
);

export default HeartbeatSimulation;
