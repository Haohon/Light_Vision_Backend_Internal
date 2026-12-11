import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

/*
 * One line of a field report's history (user, 23 Nov 2026: the Field Report
 * timeline). The report row keeps only its latest lifecycle answer and an
 * extension count, so a report extended twice and then changed to another type
 * would otherwise show the last step only. Each write the API makes to a report
 * adds one row here, in the same transaction.
 *
 * action: reported | installed | extended | decommissioned | updated |
 *         restored | replaced | repaired | cancelled | hidden | shown
 * data:   what the action changed (fieldReportEvents.js), e.g. an extension's
 *         old and new review dates, or the type before and after.
 *
 * Reports written before this table existed have no rows; the browser rebuilds
 * what it can of their history from the report's own fields.
 */
const LanternFieldReportEvent = sequelize.define(
  'LanternFieldReportEvent',
  {
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    report_id: { type: DataTypes.INTEGER, allowNull: false },
    action: { type: DataTypes.STRING(24), allowNull: false },
    at: { type: DataTypes.DATE, allowNull: false },
    by_id: { type: DataTypes.STRING, allowNull: true },
    by_name: { type: DataTypes.STRING(120), allowNull: true },
    note: { type: DataTypes.TEXT, allowNull: true },
    data: { type: DataTypes.JSONB, allowNull: true },
  },
  {
    tableName: 'lantern_field_report_events',
    timestamps: true,
    underscored: true,
    updatedAt: false,
    indexes: [{ name: 'lantern_field_report_events_report', fields: ['report_id', 'at'] }],
  },
);

export default LanternFieldReportEvent;
