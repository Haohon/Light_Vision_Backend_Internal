// src/models/InventoryItem.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const InventoryItem = sequelize.define(
  'InventoryItem',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    type: {
      type: DataTypes.ENUM('FTD', 'OTBR', 'Sensor', 'Driver', 'Other'),
      defaultValue: 'FTD',
    },
    model: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    sn: {
      type: DataTypes.STRING,
      allowNull: true,
      unique: true, // replaces index in Mongo
    },
    status: {
      type: DataTypes.ENUM('spare', 'installed', 'faulty', 'retired'),
      defaultValue: 'spare',
    },
    site: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    cost: {
      type: DataTypes.FLOAT, // use FLOAT or DECIMAL
      allowNull: true,
    },
    installed_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    tableName: 'inventory_items', // optional, default: pluralized model name
    timestamps: true, // adds createdAt & updatedAt
  },
);

export default InventoryItem;

/*import mongoose from 'mongoose';

const InventoryItem = new mongoose.Schema({
  type: { type: String, enum: ['FTD','OTBR','Sensor','Driver','Other'], default: 'FTD' },
  model: String,
  sn: { type: String, index: true },
  status: { type: String, enum: ['spare','installed','faulty','retired'], default: 'spare' },
  site: String,
  cost: Number,
  installed_at: Date
}, { timestamps: true });

export default mongoose.model('InventoryItem', InventoryItem);
*/
