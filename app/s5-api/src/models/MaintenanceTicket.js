import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

/*
 * A maintenance work ticket, shared by everyone who opens the Maintenance page.
 *
 * Automatic tickets come from the rule engine (maintenanceTicketService): one
 * per lantern for a lantern fault, one per street for a power or supply
 * fault. They resolve themselves when the engine sees the lantern(s) working
 * again, and a ticket the crew closed is reopened if a later reading still
 * shows the fault. Manual tickets are raised by an operator and only an
 * operator closes them.
 *
 * Replaces the board the browser used to assemble from the newest 100 alerts,
 * which moved anything older than 24 h to Resolved and kept every crew action
 * in one browser's localStorage. The old `tickets` table (Ticket.js) belongs
 * to the v1 site and is left alone.
 */
const MaintenanceTicket = sequelize.define(
  'MaintenanceTicket',
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    // todo | in_progress | on_hold | resolved
    status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'todo' },
    // auto (rule engine) | manual (operator)
    source: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'manual' },
    // lantern (one lantern) | street (several lanterns on one street)
    scope: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'lantern' },
    // site (power / supply) | lantern (the lantern itself) | other (manual)
    category: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'other' },
    // The engine rule behind an automatic ticket; null for a manual one.
    rule_id: { type: DataTypes.STRING(8), allowNull: true },
    title: { type: DataTypes.STRING(200), allowNull: false },
    description: { type: DataTypes.TEXT, allowNull: true },
    // P1 urgent | P2 high | P3 normal
    priority: { type: DataTypes.STRING(4), allowNull: false, defaultValue: 'P2' },

    // One open ticket per key: 'lantern:<identity>' or 'street:<group>:<category>'.
    // Null on manual tickets, which may overlap.
    dedupe_key: { type: DataTypes.STRING(160), allowNull: true },
    identity_key: { type: DataTypes.STRING, allowNull: true },
    node_id: { type: DataTypes.STRING, allowNull: true },
    lantern_id: { type: DataTypes.STRING, allowNull: true },
    group_id: { type: DataTypes.STRING, allowNull: true },
    parlimen: { type: DataTypes.STRING, allowNull: true },
    lat: { type: DataTypes.DOUBLE, allowNull: true },
    lng: { type: DataTypes.DOUBLE, allowNull: true },
    // A street ticket's lanterns: [{ identity_key, node_id, lantern_id, rule_id, active }].
    lanterns: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },

    crew_id: { type: DataTypes.INTEGER, allowNull: true },
    member_ids: { type: DataTypes.JSONB, allowNull: false, defaultValue: [] },

    hold_reason: { type: DataTypes.STRING(40), allowNull: true },
    hold_note: { type: DataTypes.TEXT, allowNull: true },

    // fault_cleared (engine saw it working) | repaired | no_fault_found | duplicate | cancelled
    resolution: { type: DataTypes.STRING(24), allowNull: true },
    resolution_note: { type: DataTypes.TEXT, allowNull: true },

    // When the fault began (the engine's first_active_at), or when a manual
    // ticket was raised. The board's "open for" counts from here.
    opened_at: { type: DataTypes.DATE, allowNull: false },
    // The engine episode this ticket was opened for; a new episode after the
    // ticket closed is a new ticket.
    fault_episode_start: { type: DataTypes.DATE, allowNull: true },
    // The newest reading that still showed the fault.
    fault_last_seen_at: { type: DataTypes.DATE, allowNull: true },
    // The newest classified reading of the lantern(s), fault or not, so the
    // board can say a lantern has gone quiet.
    last_reading_at: { type: DataTypes.DATE, allowNull: true },
    started_at: { type: DataTypes.DATE, allowNull: true },
    held_at: { type: DataTypes.DATE, allowNull: true },
    resolved_at: { type: DataTypes.DATE, allowNull: true },
    resolved_by_name: { type: DataTypes.STRING(120), allowNull: true },
    created_by_name: { type: DataTypes.STRING(120), allowNull: true },
    // Free-form link back to where a manual ticket was raised (an incident id).
    incident_ref: { type: DataTypes.STRING(120), allowNull: true },
  },
  {
    tableName: 'maintenance_tickets',
    timestamps: true,
    underscored: true,
    indexes: [
      {
        name: 'maintenance_tickets_one_open_per_key',
        unique: true,
        fields: ['dedupe_key'],
        where: { status: ['todo', 'in_progress', 'on_hold'] },
      },
      { name: 'maintenance_tickets_status', fields: ['status'] },
      { name: 'maintenance_tickets_key_resolved', fields: ['dedupe_key', 'resolved_at'] },
      { name: 'maintenance_tickets_crew', fields: ['crew_id'] },
    ],
  },
);

export default MaintenanceTicket;
