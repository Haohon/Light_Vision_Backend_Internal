import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

/*
 * A field crew: a named team that maintenance tickets are assigned to. Crews
 * are created and edited from the Maintenance page by anyone with
 * maintenance.manage; nothing seeds them. Removing a crew only deactivates it,
 * so the tickets it worked keep saying who did the work.
 */
const MaintenanceCrew = sequelize.define(
  'MaintenanceCrew',
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    name: { type: DataTypes.STRING(80), allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    // One of the board's crew colours (a token name, not a hex value).
    color: { type: DataTypes.STRING(16), allowNull: true },
    active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    created_by_name: { type: DataTypes.STRING(120), allowNull: true },
  },
  {
    tableName: 'maintenance_crews',
    timestamps: true,
    underscored: true,
    indexes: [{ name: 'maintenance_crews_active', fields: ['active'] }],
  },
);

export default MaintenanceCrew;
