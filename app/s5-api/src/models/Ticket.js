// src/models/Ticket.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const Ticket = sequelize.define(
  'Ticket',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    title: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    device_id: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    site: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    status: {
      type: DataTypes.ENUM('open', 'in_progress', 'on_hold', 'resolved', 'verified'),
      defaultValue: 'open',
    },
    description: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    action_note: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    root_cause: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    parts_used: {
      type: DataTypes.ARRAY(DataTypes.STRING), // PostgreSQL array of strings
      allowNull: true,
    },
    photos: {
      type: DataTypes.ARRAY(DataTypes.STRING), // PostgreSQL array of strings
      allowNull: true,
    },
  },
  {
    tableName: 'tickets',
    timestamps: true, // adds createdAt & updatedAt
  },
);

export default Ticket;

/*import mongoose from 'mongoose';

const Ticket = new mongoose.Schema({
  title: String,
  device_id: String,
  site: String,
  status: { type: String, enum: ['open','in_progress','on_hold','resolved','verified'], default: 'open' },
  description: String,
  root_cause: String,
  parts_used: [String],
  photos: [String]
}, { timestamps: true });

export default mongoose.model('Ticket', Ticket);
*/
