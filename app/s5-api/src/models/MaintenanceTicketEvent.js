import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

/*
 * One line of a maintenance ticket's history: who did what, when. The rule
 * engine's own actions are recorded with actor_name 'System'.
 *
 * type: created | assigned | started | held | resumed | resolved |
 *       auto_resolved | reopened | note | fault_changed | lanterns_changed
 */
const MaintenanceTicketEvent = sequelize.define(
  'MaintenanceTicketEvent',
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    ticket_id: { type: DataTypes.INTEGER, allowNull: false },
    type: { type: DataTypes.STRING(24), allowNull: false },
    actor_name: { type: DataTypes.STRING(120), allowNull: true },
    actor_id: { type: DataTypes.STRING, allowNull: true },
    note: { type: DataTypes.TEXT, allowNull: true },
    data: { type: DataTypes.JSONB, allowNull: true },
  },
  {
    tableName: 'maintenance_ticket_events',
    timestamps: true,
    underscored: true,
    updatedAt: false,
    indexes: [{ name: 'maintenance_ticket_events_ticket', fields: ['ticket_id', 'created_at'] }],
  },
);

export default MaintenanceTicketEvent;
