import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

/*
 * A problem the field team found on site that the system did not detect, such
 * as a node found broken during a maintenance check. While a report is open
 * the lantern is out of service: the live map draws it with an X and counts
 * it under OFF > Project / construction, whatever the rule engine says about
 * its last reading. Only an operator closes one, as repaired or as the wrong
 * lantern; nothing clears it automatically.
 *
 * Deliberately not a DeviceAlert. streetlightV2AuthorityGuard resolves any
 * non-engine alert of the fault types on save when the engine has state for
 * the node, which it has for nearly every lantern, so a manual node_fault
 * alert would be closed the moment it was written.
 */
const LanternFieldReport = sequelize.define('LanternFieldReport', {
  id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  // The lantern's map identity, upper-cased: the point's node_id, else its
  // eui64. Never lantern_id, which is not unique (see fieldReportIdentities).
  identity_key: { type: DataTypes.STRING, allowNull: false },
  lantern_id: { type: DataTypes.STRING, allowNull: true },
  node_id: { type: DataTypes.STRING, allowNull: true },
  eui64: { type: DataTypes.STRING, allowNull: true },
  // Where the lantern was when it was reported, kept so the report still
  // reads correctly if the lantern is later moved or re-registered.
  pole_id: { type: DataTypes.STRING, allowNull: true },
  parlimen: { type: DataTypes.STRING, allowNull: true },
  group_id: { type: DataTypes.STRING, allowNull: true },
  jalan: { type: DataTypes.STRING, allowNull: true },
  lat: { type: DataTypes.DOUBLE, allowNull: true },
  lng: { type: DataTypes.DOUBLE, allowNull: true },
  problem_type: { type: DataTypes.STRING(32), allowNull: false, defaultValue: 'node_issue' },
  note: { type: DataTypes.TEXT, allowNull: true },
  // When the crew found it, which is not when the operator entered it: the
  // first report was found at 23:40 and entered at 09:22 the next morning.
  found_at: { type: DataTypes.DATE, allowNull: false },
  // open | repaired | cancelled
  status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'open' },
  reported_by_id: { type: DataTypes.STRING, allowNull: true },
  reported_by_name: { type: DataTypes.STRING(120), allowNull: true },
  closed_at: { type: DataTypes.DATE, allowNull: true },
  closed_by_id: { type: DataTypes.STRING, allowNull: true },
  closed_by_name: { type: DataTypes.STRING(120), allowNull: true },
  close_note: { type: DataTypes.TEXT, allowNull: true },
}, {
  tableName: 'lantern_field_reports',
  timestamps: true,
  underscored: true,
  indexes: [
    // One open report per lantern. A second report on the same lantern is
    // refused rather than stacked, so closing one always puts it back.
    {
      name: 'lantern_field_reports_one_open',
      unique: true,
      fields: ['identity_key'],
      where: { status: 'open' },
    },
    { fields: ['status'] },
    { fields: ['identity_key', 'created_at'] },
  ],
});

export default LanternFieldReport;
