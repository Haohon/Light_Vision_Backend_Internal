// src/models/OtaJob.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const OtaJob = sequelize.define(
  'OtaJob',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    fw_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    targets: {
      type: DataTypes.ARRAY(DataTypes.STRING), // stores array of node IDs or group IDs
      allowNull: true,
    },
    rollout: {
      type: DataTypes.JSONB, // { percent: Number, group_id: String }
      allowNull: true,
    },
    progress: {
      type: DataTypes.JSONB, // { success: [String], fail: [String], pending: [String] }
      allowNull: true,
    },
    status: {
      type: DataTypes.ENUM('created', 'running', 'completed', 'failed'),
      defaultValue: 'created',
    },
  },
  {
    tableName: 'ota_jobs',
    timestamps: true, // adds createdAt & updatedAt
  },
);

export default OtaJob;

/*import mongoose from 'mongoose';

const OtaJob = new mongoose.Schema({
  fw_id: String,
  targets: [String], // node IDs or group IDs
  rollout: { percent: Number, group_id: String },
  progress: { success: [String], fail: [String], pending: [String] },
  status: { type: String, enum: ['created','running','completed','failed'], default: 'created' }
}, { timestamps: true });

export default mongoose.model('OtaJob', OtaJob);
*/
