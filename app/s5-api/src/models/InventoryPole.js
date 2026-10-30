import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const InventoryPole = sequelize.define(
  'InventoryPole',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    pole_id: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
    },
    site: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    area: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    parlimen: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    lat: {
      type: DataTypes.DOUBLE,
      allowNull: true,
    },
    lon: {
      type: DataTypes.DOUBLE,
      allowNull: true,
    },
    arm_count: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 1,
      validate: {
        min: 1,
        max: 4,
      },
    },
    status: {
      type: DataTypes.ENUM('planned', 'active', 'maintenance', 'retired'),
      allowNull: false,
      defaultValue: 'active',
    },
    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    qr_code_id: {
      type: DataTypes.STRING,
      allowNull: true,
      unique: true,
    },
    qr_payload_url: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    qr_printed_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    last_scanned_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    last_scanned_by: {
      type: DataTypes.STRING,
      allowNull: true,
    },
  },
  {
    tableName: 'inventory_poles',
    timestamps: true,
    indexes: [
      { fields: ['pole_id'], unique: true },
      { fields: ['status'] },
      { fields: ['site'] },
      { fields: ['area'] },
      { fields: ['parlimen'] },
      { fields: ['arm_count'] },
      { fields: ['qr_code_id'], unique: true },
    ],
  },
);

export default InventoryPole;
