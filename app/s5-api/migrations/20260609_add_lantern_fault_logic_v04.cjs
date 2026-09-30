'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('lantern_command_expectations', {
      identity_key: { type: Sequelize.STRING, primaryKey: true },
      lantern_id: { type: Sequelize.STRING, allowNull: true },
      eui64: { type: Sequelize.STRING, allowNull: true },
      node_id: { type: Sequelize.STRING, allowNull: true },
      expected_pwm: { type: Sequelize.FLOAT, allowNull: false },
      command: { type: Sequelize.STRING, allowNull: false },
      commanded_at: { type: Sequelize.DATE, allowNull: false },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });

    await queryInterface.createTable('lantern_fault_states', {
      identity_key: { type: Sequelize.STRING, primaryKey: true },
      lantern_id: { type: Sequelize.STRING, allowNull: true },
      eui64: { type: Sequelize.STRING, allowNull: true },
      node_id: { type: Sequelize.STRING, allowNull: true },
      active_code: { type: Sequelize.STRING, allowNull: true },
      active_label: { type: Sequelize.STRING, allowNull: true },
      status: { type: Sequelize.STRING, allowNull: false, defaultValue: 'NORMAL' },
      first_seen_at: { type: Sequelize.DATE, allowNull: true },
      last_seen_at: { type: Sequelize.DATE, allowNull: true },
      candidate_code: { type: Sequelize.STRING, allowNull: true },
      candidate_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      normal_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      expected_pwm: { type: Sequelize.FLOAT, allowNull: true },
      expected_state: { type: Sequelize.STRING, allowNull: true },
      actual_state: { type: Sequelize.STRING, allowNull: true },
      availability_status: { type: Sequelize.STRING, allowNull: false, defaultValue: 'ONLINE' },
      classification_reason: { type: Sequelize.STRING, allowNull: true },
      latest_measurements: { type: Sequelize.JSONB, allowNull: true },
      last_heartbeat_ts_ms: { type: Sequelize.BIGINT, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('lantern_command_expectations', ['lantern_id']);
    await queryInterface.addIndex('lantern_command_expectations', ['eui64']);
    await queryInterface.addIndex('lantern_command_expectations', ['node_id']);
    await queryInterface.addIndex('lantern_fault_states', ['active_code']);
    await queryInterface.addIndex('lantern_fault_states', ['status']);

    for (const [name, type] of [
      ['lantern_fault_code', Sequelize.STRING],
      ['lantern_fault_label', Sequelize.STRING],
      ['lantern_fault_status', Sequelize.STRING],
      ['lantern_expected_pwm', Sequelize.FLOAT],
      ['lantern_expected_state', Sequelize.STRING],
      ['lantern_actual_state', Sequelize.STRING],
      ['availability_status', Sequelize.STRING],
      ['lantern_fault_reason', Sequelize.STRING],
    ]) {
      await queryInterface.addColumn('latest_heartbeats', name, { type, allowNull: true });
    }
  },

  async down(queryInterface) {
    for (const name of [
      'lantern_fault_reason',
      'availability_status',
      'lantern_actual_state',
      'lantern_expected_state',
      'lantern_expected_pwm',
      'lantern_fault_status',
      'lantern_fault_label',
      'lantern_fault_code',
    ]) {
      await queryInterface.removeColumn('latest_heartbeats', name);
    }
    await queryInterface.dropTable('lantern_fault_states');
    await queryInterface.dropTable('lantern_command_expectations');
  },
};
