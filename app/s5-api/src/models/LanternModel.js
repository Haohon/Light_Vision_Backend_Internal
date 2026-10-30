import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const LanternModel = sequelize.define(
  'LanternModel',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    model_code: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
    },
    brand: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    model_name: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    rated_power_w: {
      type: DataTypes.FLOAT,
      allowNull: false,
      validate: {
        min: 0.000001,
      },
    },
    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
  },
  {
    tableName: 'lantern_models',
    timestamps: true,
    indexes: [{ fields: ['model_code'], unique: true }],
  },
);

export default LanternModel;
