// src/models/Profile.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const Profile = sequelize.define(
  'Profile',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    name: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    index: {
      type: DataTypes.INTEGER,
      allowNull: false,
      validate: { min: 0, max: 5 },
    },
    stages: {
      type: DataTypes.JSONB,
      // Example structure:
      // {
      //   t_on: { h, m, d, en },
      //   t1: { h, m, d, en },
      //   ...
      //   t_off: { h, m, d, en }
      // }
      allowNull: true,
    },
    version: {
      type: DataTypes.INTEGER,
      defaultValue: 1,
    },
  },
  {
    tableName: 'profiles',
    timestamps: true, // adds createdAt & updatedAt
  },
);

export default Profile;
