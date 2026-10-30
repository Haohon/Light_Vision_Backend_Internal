// s5-api/src/models/ActiveProfileSchedule.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const ActiveProfileSchedule = sequelize.define(
  'ActiveProfileSchedule',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    targetType: {
      type: DataTypes.ENUM('node_id', 'group_id', 'eui64'),
      allowNull: false,
    },
    targetId: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    activeProfile: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    scheduledTime: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    status: {
      type: DataTypes.ENUM('scheduled', 'sending', 'sent', 'failed'),
      allowNull: false,
      defaultValue: 'scheduled',
    },
    sentAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    tableName: 'active_profile_schedules',
    timestamps: true,
  },
);

export default ActiveProfileSchedule;
