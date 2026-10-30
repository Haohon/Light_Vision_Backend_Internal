// src/models/Group.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const Group = sequelize.define(
  'Group',
  {
    id: {
      type: DataTypes.BIGINT,
      primaryKey: true,
      autoIncrement: true,
    },

    group_id: {
      type: DataTypes.TEXT,
      allowNull: false,
      unique: true,
      validate: { len: [1, 255] },
    },

    // Keep for legacy compatibility (DB column exists)
    name: {
      type: DataTypes.TEXT,
      allowNull: true,
    },

    eui64: {
      type: DataTypes.STRING(32),
      allowNull: true,
    },

    nodes: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },

    created_at: {
      type: DataTypes.DATE,
      allowNull: false,
      defaultValue: DataTypes.NOW,
    },
  },
  {
    tableName: 'groups',
    timestamps: false,
  },
);

export default Group;
