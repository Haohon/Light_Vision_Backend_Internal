// src/models/Alert.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const Alert = sequelize.define(
  'Alert',
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    type: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    message: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    severity: {
      type: DataTypes.STRING, // e.g. "info", "warning", "critical"
      allowNull: true,
    },
    scope: {
      type: DataTypes.JSONB, // stores site, group_id, node_id
      allowNull: true,
    },
    meta: {
      type: DataTypes.JSONB, // stores extra info
      allowNull: true,
    },
    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    tableName: 'alerts',
    timestamps: false, // keep your manual timestamps
  },
);

export default Alert;
