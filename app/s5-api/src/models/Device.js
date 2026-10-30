// src/models/Device.js
import { DataTypes, fn, col, where } from 'sequelize';
import sequelize from '../config/db.js';

const Device = sequelize.define(
  'Device',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    eui64: {
      type: DataTypes.STRING,
      allowNull: false,
      unique: true,
    },
    node_id: {
      type: DataTypes.STRING,
      allowNull: true,
      unique: true,
    },
    group_id: {
      type: DataTypes.STRING, //group name
      allowNull: true,
    },
    otbr_id: {
      type: DataTypes.STRING,
    },
    status: {
      type: DataTypes.ENUM('commissioned', 'registered'),
      defaultValue: 'registered',
    },
    lat: {
      type: DataTypes.FLOAT,
    },
    lon: {
      type: DataTypes.FLOAT,
    },
    registered_at: {
      type: DataTypes.DATE,
    },
    lantern_id: {
      type: DataTypes.STRING,
      allowNull: true,
      unique: true,
    },
    // The parliament the lantern itself stands in. Empty means the gateway's
    // (otbrs.parlimen), which is right for a natively commissioned node; a node
    // adopted from the Kafka stream carries the one SELMOS files it under, since
    // a gateway can serve lanterns across a parliament boundary (s3-gw-53 and
    // s3-gw-56 are Seputeh rows carrying 107 Lembah Pantai lanterns). Every
    // query reads coalesce(nullif(btrim(d.parlimen), ''), o.parlimen).
    parlimen: {
      type: DataTypes.STRING,
      allowNull: true,
    },
  },
  {
    tableName: 'devices',
    timestamps: true,
    indexes: [
      { fields: ['eui64'] },
      { fields: ['node_id'] },
      { fields: ['otbr_id'] },
      { fields: ['group_id'] },
      { fields: ['status'] },
      { fields: ['otbr_id', 'group_id'] },
      { fields: ['group_id', 'status'] },
    ],
  },
);

// Normalize hex IDs consistently
const normHex = (s) =>
  String(s || '')
    .trim()
    .replace(/^0x/i, '')
    .toUpperCase();

// Case-insensitive by comparing UPPER(column) = UPPER(value)
export async function findDeviceByNodeId(nodeId) {
  const v = normHex(nodeId);
  if (!v) return null;

  return Device.findOne({
    where: where(fn('upper', col('node_id')), v),
  });
}

export async function findDeviceByEui64(eui64) {
  const v = normHex(eui64);
  if (!v) return null;

  return Device.findOne({
    where: where(fn('upper', col('eui64')), v),
  });
}

export default Device;
