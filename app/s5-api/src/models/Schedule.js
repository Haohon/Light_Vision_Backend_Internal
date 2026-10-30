// // src/models/Schedule.js
// import { DataTypes } from 'sequelize';
// import sequelize from '../config/db.js';

// const Schedule = sequelize.define('Schedule', {
//   id: {
//     type: DataTypes.INTEGER,
//     primaryKey: true,
//     autoIncrement: true,
//   },
//   profileId: {
//     type: DataTypes.INTEGER,
//     allowNull: false,
//   },
//   targetType: {
//     type: DataTypes.ENUM('node_id','group_id','eui64'),
//     allowNull: false,
//   },
//   targetId: {
//     type: DataTypes.STRING,
//     allowNull: false,
//   },
//   scheduledTime: {
//     type: DataTypes.DATE,
//     allowNull: false,
//   },
//   status: {
//     type: DataTypes.ENUM('scheduled','sent','cancelled'),
//     defaultValue: 'scheduled',
//   },
// }, {
//   tableName: 'schedules',
//   timestamps: true,
// });

// export default Schedule;

// src/models/Schedule.js
import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const Schedule = sequelize.define(
  'Schedule',
  {
    id: {
      type: DataTypes.INTEGER,
      primaryKey: true,
      autoIncrement: true,
    },
    profileId: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    targetType: {
      type: DataTypes.ENUM('node_id', 'group_id', 'eui64'),
      allowNull: false,
    },
    targetId: {
      type: DataTypes.STRING,
      allowNull: false,
    },
    scheduledTime: {
      type: DataTypes.DATE,
      allowNull: false,
    },
    status: {
      type: DataTypes.ENUM('scheduled', 'sending', 'sent', 'failed', 'cancelled'),
      allowNull: false,
      defaultValue: 'scheduled',
    },
  },
  {
    tableName: 'schedules',
    timestamps: true,
  },
);

export default Schedule;
