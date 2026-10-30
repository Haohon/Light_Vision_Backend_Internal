import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

/*
 * Every change of a lantern's health or operating state, append-only: what it
 * changed from and to, what changed it (a heartbeat or the schedule), and
 * when it took effect. The historical views read operating state from here.
 */
const LanternStateTransition = sequelize.define(
  'LanternStateTransition',
  {
    id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
    identity_key: { type: DataTypes.STRING, allowNull: false },
    // OPERATING or HEALTH.
    kind: { type: DataTypes.STRING(16), allowNull: false },
    from_state: { type: DataTypes.STRING(16), allowNull: true },
    to_state: { type: DataTypes.STRING(16), allowNull: false },
    source: { type: DataTypes.STRING(16), allowNull: false },
    confirmed: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    reason: { type: DataTypes.STRING(48), allowNull: true },
    rule_id: { type: DataTypes.STRING(8), allowNull: true },
    effective_at: { type: DataTypes.DATE, allowNull: false },
    reading_at: { type: DataTypes.DATE, allowNull: true },
    cycle_key: { type: DataTypes.STRING(32), allowNull: true },
  },
  {
    tableName: 'lantern_state_transitions',
    timestamps: true,
    updatedAt: false,
    underscored: true,
    indexes: [
      { name: 'lantern_state_tr_identity_idx', fields: ['identity_key', 'effective_at'] },
      { name: 'lantern_state_tr_effective_idx', fields: ['effective_at'] },
    ],
  },
);

export default LanternStateTransition;
