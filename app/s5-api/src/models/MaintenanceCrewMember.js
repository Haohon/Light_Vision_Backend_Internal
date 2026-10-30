import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

/*
 * A person in a field crew. Members are named people, not app accounts: most
 * of the field team never signs in, but a ticket still records which of them
 * were sent. Removing a member only deactivates them, for the same reason a
 * crew is never deleted.
 */
const MaintenanceCrewMember = sequelize.define(
  'MaintenanceCrewMember',
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    crew_id: { type: DataTypes.INTEGER, allowNull: false },
    name: { type: DataTypes.STRING(120), allowNull: false },
    role: { type: DataTypes.STRING(60), allowNull: true },
    phone: { type: DataTypes.STRING(40), allowNull: true },
    active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  },
  {
    tableName: 'maintenance_crew_members',
    timestamps: true,
    underscored: true,
    indexes: [{ name: 'maintenance_crew_members_crew', fields: ['crew_id', 'active'] }],
  },
);

export default MaintenanceCrewMember;
