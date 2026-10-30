import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

const SelmosNodeStatus = sequelize.define(
  'SelmosNodeStatus',
  {
    node_id: { type: DataTypes.STRING, primaryKey: true },
    lantern_id: { type: DataTypes.STRING, allowNull: true },
    parliament_id: { type: DataTypes.STRING, allowNull: true },
    parliament: { type: DataTypes.STRING, allowNull: true },
    street_code: { type: DataTypes.STRING, allowNull: true },
    pole_id: { type: DataTypes.STRING, allowNull: true },
    node_type: { type: DataTypes.STRING, allowNull: true },
    lat: { type: DataTypes.FLOAT, allowNull: true },
    lon: { type: DataTypes.FLOAT, allowNull: true },
    status: { type: DataTypes.STRING(32), allowNull: true },
    current: { type: DataTypes.FLOAT, allowNull: true },
    voltage: { type: DataTypes.FLOAT, allowNull: true },
    active_power: { type: DataTypes.FLOAT, allowNull: true },
    dim: { type: DataTypes.FLOAT, allowNull: true },
    manual: { type: DataTypes.STRING, allowNull: true },
    final_status: { type: DataTypes.STRING, allowNull: true },
    secondary_status: { type: DataTypes.STRING, allowNull: true },
    site_inspect: { type: DataTypes.STRING, allowNull: true },
    refresh_time: { type: DataTypes.DATE, allowNull: true },
    generate_time: { type: DataTypes.DATE, allowNull: true },
    heartbeat_age_seconds: { type: DataTypes.INTEGER, allowNull: true },
    node_payload: { type: DataTypes.JSONB, allowNull: true },
    status_payload: { type: DataTypes.JSONB, allowNull: true },
    ack_code: { type: DataTypes.STRING, allowNull: true },
    raw_reported_at: { type: DataTypes.DATE, allowNull: true },
    vrms: { type: DataTypes.FLOAT, allowNull: true },
    irms: { type: DataTypes.FLOAT, allowNull: true },
    pwr: { type: DataTypes.FLOAT, allowNull: true },
    pf: { type: DataTypes.FLOAT, allowNull: true },
    on_ctrl: { type: DataTypes.FLOAT, allowNull: true },
    off_ctrl: { type: DataTypes.FLOAT, allowNull: true },
    dim_ctrl: { type: DataTypes.FLOAT, allowNull: true },
    ctrl_mode: { type: DataTypes.FLOAT, allowNull: true },
    lamp_ctrl: { type: DataTypes.FLOAT, allowNull: true },
    ac_status: { type: DataTypes.FLOAT, allowNull: true },
    dc_status: { type: DataTypes.FLOAT, allowNull: true },
    msg_id: { type: DataTypes.STRING, allowNull: true },
    siv: { type: DataTypes.STRING, allowNull: true },
    hdop: { type: DataTypes.STRING, allowNull: true },
    gps_timefix: { type: DataTypes.FLOAT, allowNull: true },
    zcd: { type: DataTypes.FLOAT, allowNull: true },
    vsensor: { type: DataTypes.FLOAT, allowNull: true },
    auto_profile: { type: DataTypes.FLOAT, allowNull: true },
    queue_msg: { type: DataTypes.FLOAT, allowNull: true },
    raw_payload: { type: DataTypes.JSONB, allowNull: true },
    raw_source: { type: DataTypes.STRING(32), allowNull: true },
    raw_synced_at: { type: DataTypes.DATE, allowNull: true },
    raw_attempted_at: { type: DataTypes.DATE, allowNull: true },
    raw_error: { type: DataTypes.TEXT, allowNull: true },
    raw_failure_count: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    // HTTP status of the most recent raw-sweep failure, distinct from
    // raw_failure_count (how many). A vendor-side 404/500 means the endpoint
    // will not serve this node soon; a 502/503/504 means our own request
    // failed to complete (congestion, timeout) and tells us nothing about the
    // node itself. The sweep backoff below treats these very differently.
    raw_error_status: { type: DataTypes.INTEGER, allowNull: true },
    last_synced_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
  },
  {
    tableName: 'selmos_node_statuses',
    timestamps: true,
    underscored: true,
    indexes: [
      { fields: ['parliament'] },
      { fields: ['parliament_id'] },
      { fields: ['lantern_id'] },
      { fields: ['status'] },
      { fields: ['refresh_time'] },
    ],
  },
);

export default SelmosNodeStatus;
