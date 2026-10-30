// src/models/OtaAttempt.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const OtaAttempt = sequelize.define(
  'OtaAttempt',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    job_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    otbr_id: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    target_class: {
      type: DataTypes.STRING(32),
      allowNull: false,
      defaultValue: 'node-otbr',
    },
    target_type: {
      type: DataTypes.STRING(32),
      allowNull: false,
      defaultValue: 'otbr_id',
    },
    target_value: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    parent_otbr_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    node_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    group_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    sequence: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    version: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    url: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    sha256: {
      type: DataTypes.STRING(64),
      allowNull: false,
    },
    image_size: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    hw: {
      type: DataTypes.STRING(64),
      allowNull: true,
    },
    image_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    chunk_size: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    force: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
    },
    status: {
      type: DataTypes.STRING(32),
      allowNull: false,
      defaultValue: 'pending',
    },
    progress: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
    detail: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    topic: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    published_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    last_status_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    completed_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    raw_status: {
      type: DataTypes.JSONB,
      allowNull: true,
    },
  },
  {
    tableName: 'ota_attempts',
    timestamps: true,
    indexes: [
      { fields: ['job_id'] },
      { fields: ['otbr_id'] },
      { fields: ['target_class'] },
      { fields: ['target_value'] },
      { fields: ['parent_otbr_id'] },
      { fields: ['status'] },
      { fields: ['job_id', 'sequence'] },
    ],
  },
);

export default OtaAttempt;
