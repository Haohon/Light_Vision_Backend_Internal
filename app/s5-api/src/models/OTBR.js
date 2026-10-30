// src/models/OTBR.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const OTBR_OFFLINE_TIMEOUT_MS = Number(process.env.OTBR_OFFLINE_TIMEOUT_MS || 60 * 60 * 1000);

function isFreshLastSeen(value) {
  if (!value) return false;

  const lastSeenMs = new Date(value).getTime();
  return Number.isFinite(lastSeenMs) && Date.now() - lastSeenMs <= OTBR_OFFLINE_TIMEOUT_MS;
}

const OTBR = sequelize.define(
  'OTBR',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },

    otbr_type: {
      type: DataTypes.ENUM('NODE_OTBR', 'R5_OTBR'),
      allowNull: false,
      defaultValue: 'NODE_OTBR',
    },

    otbr_id: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
    },

    eui64: {
      type: DataTypes.STRING(16),
      allowNull: true,
      unique: true,
    },

    lantern_id: {
      type: DataTypes.STRING,
      allowNull: true,
      unique: true,
    },

    group_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },

    hostname: {
      type: DataTypes.STRING,
      allowNull: true,
    },

    ip: {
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

    parlimen: {
      type: DataTypes.STRING,
      allowNull: true,
    },

    role: {
      type: DataTypes.ENUM('BR', 'Child'),
      defaultValue: 'BR',
    },

    rcp: {
      type: DataTypes.STRING,
      allowNull: true,
    },

    dataset: {
      type: DataTypes.JSONB,
      allowNull: true,
    },

    nat64_prefix: {
      type: DataTypes.STRING,
      allowNull: true,
    },

    uptime_s: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },

    online: {
      type: DataTypes.BOOLEAN,
      defaultValue: false,
    },

    last_seen_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },

    last_ping_at: {
      type: DataTypes.DATE,
      allowNull: true,
    },

    last_ping_ok: {
      type: DataTypes.BOOLEAN,
      allowNull: true,
    },

    status: {
      type: DataTypes.VIRTUAL,
      get() {
        const lastSeenAt = this.getDataValue('last_seen_at');

        if (this.getDataValue('online') === true && isFreshLastSeen(lastSeenAt)) {
          return 'online';
        }

        if (lastSeenAt) {
          return 'offline';
        }

        return 'pending';
      },
    },
  },
  {
    tableName: 'otbrs',
    timestamps: true,
    indexes: [
      { fields: ['otbr_id'], unique: true },
      { fields: ['eui64'], unique: true },
      { fields: ['lantern_id'], unique: true },
      { fields: ['group_id'] },
      { fields: ['otbr_type'] },
      { fields: ['parlimen'] },
      { fields: ['online'] },
      { fields: ['last_seen_at'] },
    ],
  },
);

export default OTBR;
