import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const InventoryAsset = sequelize.define(
  'InventoryAsset',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    asset_type: {
      type: DataTypes.ENUM('pole', 'lantern', 'node', 'driver', 'sensor', 'otbr', 'spare_part'),
      allowNull: false,
    },
    model: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    brand: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    lantern_model_id: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    serial_number: {
      type: DataTypes.STRING,
      allowNull: true,
      unique: true,
    },
    rated_power_w: {
      type: DataTypes.FLOAT,
      allowNull: true,
      validate: {
        min: 0.000001,
      },
    },
    status: {
      type: DataTypes.ENUM('spare', 'installed', 'faulty', 'retired'),
      allowNull: false,
      defaultValue: 'spare',
    },
    pole_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    arm_slot: {
      type: DataTypes.INTEGER,
      allowNull: true,
      validate: {
        min: 1,
        max: 4,
      },
    },
    lantern_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    eui64: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    cost: {
      type: DataTypes.DECIMAL(12, 2),
      allowNull: true,
    },
    installed_at: {
      type: DataTypes.DATE,
      allowNull: true,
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
    tableName: 'inventory_assets',
    timestamps: true,
    indexes: [
      { fields: ['asset_type'] },
      { fields: ['status'] },
      { fields: ['pole_id'] },
      { fields: ['pole_id', 'arm_slot'] },
      { fields: ['lantern_id'] },
      { fields: ['eui64'] },
      { fields: ['qr_code_id'], unique: true },
      { fields: ['serial_number'], unique: true },
    ],
  },
);

export default InventoryAsset;
