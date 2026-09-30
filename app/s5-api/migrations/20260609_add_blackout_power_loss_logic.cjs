'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('lantern_power_loss_states', {
      identity_key: { type: Sequelize.STRING, primaryKey: true },
      lantern_id: { type: Sequelize.STRING, allowNull: true },
      eui64: { type: Sequelize.STRING, allowNull: true },
      node_id: { type: Sequelize.STRING, allowNull: true },
      group_id: { type: Sequelize.STRING, allowNull: true },
      status: { type: Sequelize.STRING, allowNull: false, defaultValue: 'NORMAL' },
      mains_status: { type: Sequelize.STRING, allowNull: false, defaultValue: 'UNKNOWN' },
      reason: { type: Sequelize.STRING, allowNull: true },
      evidence_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      restored_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      expected_on: { type: Sequelize.BOOLEAN, allowNull: true },
      availability_status: { type: Sequelize.STRING, allowNull: false, defaultValue: 'ONLINE' },
      vrms: { type: Sequelize.FLOAT, allowNull: true },
      ac_status: { type: Sequelize.INTEGER, allowNull: true },
      first_seen_at: { type: Sequelize.DATE, allowNull: true },
      last_seen_at: { type: Sequelize.DATE, allowNull: true },
      last_heartbeat_ts_ms: { type: Sequelize.BIGINT, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('lantern_power_loss_states', ['group_id']);
    await queryInterface.addIndex('lantern_power_loss_states', ['status']);

    await queryInterface.createTable('blackout_states', {
      group_id: { type: Sequelize.STRING, primaryKey: true },
      status: { type: Sequelize.STRING, allowNull: false, defaultValue: 'NORMAL' },
      incident_id: { type: Sequelize.STRING, allowNull: true },
      affected_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      denominator_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      affected_ratio: { type: Sequelize.FLOAT, allowNull: false, defaultValue: 0 },
      affected_lantern_ids: { type: Sequelize.JSONB, allowNull: false, defaultValue: [] },
      activation_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      restoration_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      first_seen_at: { type: Sequelize.DATE, allowNull: true },
      last_seen_at: { type: Sequelize.DATE, allowNull: true },
      resolved_at: { type: Sequelize.DATE, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('blackout_states', ['status']);

    for (const [name, type] of [
      ['mains_status', Sequelize.STRING],
      ['power_loss_status', Sequelize.STRING],
      ['power_loss_reason', Sequelize.STRING],
      ['blackout_status', Sequelize.STRING],
      ['blackout_group_id', Sequelize.STRING],
      ['blackout_incident_id', Sequelize.STRING],
    ]) {
      await queryInterface.addColumn('latest_heartbeats', name, { type, allowNull: true });
    }
  },

  async down(queryInterface) {
    for (const name of [
      'blackout_incident_id',
      'blackout_group_id',
      'blackout_status',
      'power_loss_reason',
      'power_loss_status',
      'mains_status',
    ]) {
      await queryInterface.removeColumn('latest_heartbeats', name);
    }
    await queryInterface.dropTable('blackout_states');
    await queryInterface.dropTable('lantern_power_loss_states');
  },
};
