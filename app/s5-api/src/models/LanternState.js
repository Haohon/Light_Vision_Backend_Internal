import { DataTypes } from 'sequelize';
import sequelize from '../config/db.js';

/*
 * One lantern's state, kept as two independent variables (Schedule-Triggered
 * Backend State Transition, 2026-10-14):
 *
 *   health     GOOD / FAULTY, from the rule engine's hysteresis
 *              (streetlight_rule_states). UNKNOWN is not stored: it is a
 *              stored health whose last validation is older than the
 *              freshness policy (lanternStateService.HEALTH_FRESH_MS).
 *   operating  ON / OFF / UNKNOWN, changed by a heartbeat (TELEMETRY,
 *              confirmed) or by the lantern's own lit cycle starting or ending
 *              (SCHEDULE, inferred until a heartbeat reconciles it).
 *
 * The display state the screens show is resolved from both
 * (lanternStateService.resolveDisplayState); a schedule never resets health.
 */
const LanternState = sequelize.define(
  'LanternState',
  {
    identity_key: { type: DataTypes.STRING, primaryKey: true },
    node_id: { type: DataTypes.STRING, allowNull: true },

    health_state: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'GOOD' },
    health_rule_id: { type: DataTypes.STRING(8), allowNull: true },
    health_since: { type: DataTypes.DATE, allowNull: true },
    // The device time of the last VALID reading the engine classified.
    health_validated_at: { type: DataTypes.DATE, allowNull: true },
    // An open fault's own record (lanternStateService.faultFreshness): when the
    // rule engine raised it, and the last reading that could actually test it
    // and found it still failing -- a reading with the lamp switched off cannot
    // re-check a lamp that does not light. The cycle that reading belongs to.
    fault_since: { type: DataTypes.DATE, allowNull: true },
    fault_checked_at: { type: DataTypes.DATE, allowNull: true },
    fault_checked_cycle: { type: DataTypes.STRING(32), allowNull: true },
    // Node Fault Matrix (19 Oct): the current sensor's history -- when it last
    // read a lit lamp (>= 0.1 A, outside a power-up or power-cut message) and
    // since when it has been watched. Together they tell a dead sensor from a
    // relay that will not close.
    isen_alive_at: { type: DataTypes.DATE, allowNull: true },
    isen_watch_since: { type: DataTypes.DATE, allowNull: true },
    // What an open R17 is: 'current_unverified' when the lighting cannot be
    // verified (shown Unverified, judged as UNKNOWN).
    fault_detail: { type: DataTypes.STRING(32), allowNull: true },
    // When the node was first heard on the network, for Newly Installed
    // (lanternStateService.installationOf). `first_heard_source` says how it is
    // known: 'heartbeat' (its first reading, seen live), 'engine_history' (the
    // rule engine's first record of it, after tracking began), 'selmos_history'
    // or 'legacy_history' (an earlier sighting in SELMOS or the old heartbeats
    // table, after tracking began) or 'baseline' (already there when tracking
    // began: not new).
    first_heard_at: { type: DataTypes.DATE, allowNull: true },
    first_heard_source: { type: DataTypes.STRING(16), allowNull: true },

    operating_state: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'UNKNOWN' },
    // TELEMETRY (heartbeat-driven) or SCHEDULE (backend-initiated).
    state_source: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'TELEMETRY' },
    // False while a SCHEDULE state waits for its first heartbeat.
    confirmed: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    state_reason: { type: DataTypes.STRING(48), allowNull: true },
    // When the operating state took effect: the reading's device time, or the
    // cycle boundary.
    state_since: { type: DataTypes.DATE, allowNull: true },

    // The last reading applied, for ordering: a reading older than this, or
    // than a schedule boundary already applied, cannot reverse the state.
    reading_at: { type: DataTypes.DATE, allowNull: true },
    reading_counter: { type: DataTypes.BIGINT, allowNull: true },

    // The lit cycle the state belongs to: its evening (YYYY-MM-DD), whether it
    // was set as the cycle's start or end, and the boundary instants.
    cycle_key: { type: DataTypes.STRING(32), allowNull: true },
    cycle_on_at: { type: DataTypes.DATE, allowNull: true },
    cycle_off_at: { type: DataTypes.DATE, allowNull: true },
  },
  {
    tableName: 'lantern_states',
    timestamps: true,
    underscored: true,
    indexes: [{ name: 'lantern_states_node_idx', fields: ['node_id'] }],
  },
);

export default LanternState;
