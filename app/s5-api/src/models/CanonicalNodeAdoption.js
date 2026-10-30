import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

/*
 * A node the canonical Kafka stream carries, as canonicalNodeAdoptionService
 * found it. 'adopted' means the node has been given a devices row under its
 * gateway and takes its telemetry from Kafka, exactly like a node listed in
 * canonical_owned_nodes.json. 'skipped' means it stays on SELMOS for the
 * reason given, and is looked at again on every run.
 */
const CanonicalNodeAdoption = sequelize.define(
  'CanonicalNodeAdoption',
  {
    // Upper-cased, as canonical_node_observations.identity_key stores it.
    node_id: { type: DataTypes.STRING, primaryKey: true },
    gateway_id: { type: DataTypes.STRING, allowNull: true },
    // adopted | skipped
    status: { type: DataTypes.STRING(16), allowNull: false },
    // Why a skipped node stays on SELMOS (see canonicalNodeAdoptionService).
    reason: { type: DataTypes.STRING(48), allowNull: true },
    lantern_id: { type: DataTypes.STRING, allowNull: true },
    parliament: { type: DataTypes.STRING, allowNull: true },
    last_heard_at: { type: DataTypes.DATE, allowNull: true },
    adopted_at: { type: DataTypes.DATE, allowNull: true },
  },
  {
    tableName: 'canonical_node_adoptions',
    timestamps: true,
    underscored: true,
    indexes: [{ name: 'canonical_node_adoptions_status', fields: ['status'] }],
  },
);

export default CanonicalNodeAdoption;
