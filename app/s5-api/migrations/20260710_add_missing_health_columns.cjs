'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const columns = {
      health_status: Sequelize.STRING(255),
      fault_code: Sequelize.STRING(255),
      fault_domain: Sequelize.STRING(255),
      severity: Sequelize.STRING(255),
      lantern_faulty: Sequelize.BOOLEAN,
      confirmed: Sequelize.BOOLEAN,
      reason: Sequelize.TEXT,
      expected_power_w: Sequelize.DOUBLE,
      load_ratio: Sequelize.DOUBLE,
    };

    for (const [columnName, type] of Object.entries(columns)) {
      await queryInterface.addColumn('latest_heartbeats', columnName, {
        type,
        allowNull: true,
      }).catch(err => console.log(`Column ${columnName} already exists or error:`, err.message));
    }
  },

  async down(queryInterface, Sequelize) {
    const columns = [
      'health_status',
      'fault_code',
      'fault_domain',
      'severity',
      'lantern_faulty',
      'confirmed',
      'reason',
      'expected_power_w',
      'load_ratio'
    ];

    for (const columnName of columns) {
      await queryInterface.removeColumn('latest_heartbeats', columnName)
        .catch(err => console.log(`Error removing ${columnName}:`, err.message));
    }
  }
};
