import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const LanternCommandExpectation = sequelize.define(
  'LanternCommandExpectation',
  {
    identity_key: { type: DataTypes.STRING, primaryKey: true },
    lantern_id: { type: DataTypes.STRING, allowNull: true },
    eui64: { type: DataTypes.STRING, allowNull: true },
    node_id: { type: DataTypes.STRING, allowNull: true },
    expected_pwm: { type: DataTypes.FLOAT, allowNull: false },
    command: { type: DataTypes.STRING, allowNull: false },
    commanded_at: { type: DataTypes.DATE, allowNull: false },
  },
  {
    tableName: 'lantern_command_expectations',
    timestamps: true,
    underscored: true,
  },
);

export default LanternCommandExpectation;
