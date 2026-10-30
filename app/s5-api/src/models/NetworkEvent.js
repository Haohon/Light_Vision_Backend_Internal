// src/models/NetworkEvent.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const NetworkEvent = sequelize.define(
  'NetworkEvent',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    node_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    type: {
      type: DataTypes.STRING,
      allowNull: true, // join_success, parent_change, detach, retry, etc
    },
    details: {
      type: DataTypes.JSONB, // stores arbitrary data like Mongoose's Mixed
      allowNull: true,
    },
    ts: {
      type: DataTypes.DATE,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    tableName: 'network_events',
    timestamps: true, // adds createdAt & updatedAt
  },
);

export default NetworkEvent;

/*import mongoose from 'mongoose';

const NetworkEvent = new mongoose.Schema({
  node_id: String,
  type: String,      // join_success, parent_change, detach, retry, etc
  details: mongoose.Schema.Types.Mixed,
  ts: { type: Date, default: Date.now }
}, { timestamps: true });

export default mongoose.model('NetworkEvent', NetworkEvent);
*/
