// src/models/LanternProfile.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';  // same place your other models use

const LanternProfile = sequelize.define(
  'LanternProfile',
  {
    id: {
      type: DataTypes.BIGINT,
      primaryKey: true,
      autoIncrement: true,
    },

    // Physical lantern ID, e.g. "JRB3-01-A"
    lantern_id: {
      type: DataTypes.STRING(64),
      allowNull: false,
      unique: true,
    },

    // Optional: bound FTD identity (EUI-64, node_id, etc.)
    eui64: {
      type: DataTypes.STRING(64),
      allowNull: true,
    },

    // This holds the SAME structure as config.json.p
    // [
    //   { p_id: 0, t_on:{h,m,d}, t1:{...}, ..., t_off:{...} },
    //   ...
    // ]
    profiles: {
      type: DataTypes.JSONB,
      allowNull: false,
      defaultValue: [],
    },

    // Current active profile index (0–5) for this lantern
    active_profile: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 0,
    },
  },
  {
    tableName: 'lantern_profiles',
    underscored: true,
  }
);

export default LanternProfile;
