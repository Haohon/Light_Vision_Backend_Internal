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
const LanternFieldReport = sequelize.define(
  'LanternFieldReport',
  {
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
    // open | repaired | cancelled, and from a lifecycle review restored (back
    // in service) | replaced (a new lantern or node fitted: Newly Installed).
    status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'open' },
    reported_by_id: { type: DataTypes.STRING, allowNull: true },
    reported_by_name: { type: DataTypes.STRING(120), allowNull: true },
    closed_at: { type: DataTypes.DATE, allowNull: true },
    closed_by_id: { type: DataTypes.STRING, allowNull: true },
    closed_by_name: { type: DataTypes.STRING(120), allowNull: true },
    close_note: { type: DataTypes.TEXT, allowNull: true },
    // Project / construction / accident run for a period (user, 2026-10-15;
    // assetLifecycleSettingsService): copied from the setting when the report is
    // made, from when the problem was found. At its end the lantern stays out of
    // service exactly as it is and the operator is asked to extend the period
    // or decommission the lantern. Null for the types without a period.
    lifecycle_days: { type: DataTypes.INTEGER, allowNull: true },
    lifecycle_ends_at: { type: DataTypes.DATE, allowNull: true },
    extended_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    // The operator's last answer at the end of a period: 'extended' or
    // 'decommissioned' / 'updated' (the report then becomes one of another
    // type, and previous_problem_type keeps what it was) / 'restored' /
    // 'replaced' (the report is closed).
    lifecycle_action: { type: DataTypes.STRING(16), allowNull: true },
    lifecycle_action_at: { type: DataTypes.DATE, allowNull: true },
    lifecycle_action_by_id: { type: DataTypes.STRING, allowNull: true },
    lifecycle_action_by_name: { type: DataTypes.STRING(120), allowNull: true },
    lifecycle_note: { type: DataTypes.TEXT, allowNull: true },
    previous_problem_type: { type: DataTypes.STRING(32), allowNull: true },
    // Replace asset: the node fitted in its place, when it has a new id. The
    // replaced lantern (and this node) is Newly Installed from closed_at.
    replacement_node_id: { type: DataTypes.STRING(64), allowNull: true },
    // A decommissioned lantern an operator chose to take off the live map
    // (user, 2026-10-16): not drawn and not in the operating counts, still
    // listed under Asset conditions > Decommissioned. Only a decommissioned
    // report can be hidden.
    hidden_from_map: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
    hidden_at: { type: DataTypes.DATE, allowNull: true },
    hidden_by_name: { type: DataTypes.STRING(120), allowNull: true },
  },
  {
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
  },
);

export default LanternFieldReport;
