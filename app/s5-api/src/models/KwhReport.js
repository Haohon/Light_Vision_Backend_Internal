// src/models/KwhReport.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const KwhReport = sequelize.define(
  'KwhReport',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    node_id: {
      type: DataTypes.STRING,
      allowNull: true,
      // unique or index not automatically created, we can add via `indexes` below
    },
    eui64: {
      type: DataTypes.STRING(32),
      allowNull: true,
    },
    lantern_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    otbr_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    group_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    node_class: {
      type: DataTypes.STRING(32),
      allowNull: true,
    },
    ts: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    kwh_total: {
      type: DataTypes.FLOAT,
      allowNull: true,
    },
    total_wh: {
      type: DataTypes.FLOAT,
      allowNull: true,
    },
    report_type: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    report_slot: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    snapshot_type: {
      type: DataTypes.STRING(32),
      defaultValue: 'adhoc',
    },
    node_running_hours: {
      type: DataTypes.FLOAT,
      allowNull: true,
    },
    lantern_running_hours: {
      type: DataTypes.FLOAT,
      allowNull: true,
    },
    measurement_valid: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
    },
    measurement_fresh: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
    },
    raw_payload: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
  },
  {
    tableName: 'kwh_reports',
    timestamps: true, // adds createdAt & updatedAt
    indexes: [
      { fields: ['node_id'] },
      { fields: ['eui64'] },
      { fields: ['otbr_id'] },
      { fields: ['group_id'] },
      { fields: ['node_class'] },
      { fields: ['snapshot_type'] },
      { fields: ['ts'] },
    ],
  },
);

export default KwhReport;

/*import mongoose from 'mongoose';

const KwhReport = new mongoose.Schema({
  node_id: { type: String, index: true },
  ts: { type: Date, index: true },
  kwh_total: Number,
  snapshot_type: { type: String, enum: ['morning','evening','adhoc'], default: 'adhoc' }
}, { timestamps: true });

export default mongoose.model('KwhReport', KwhReport);
*/
