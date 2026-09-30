'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const table = 'night_operation_lantern_daily';
    const columns = await queryInterface.describeTable(table);

    if (!columns.first_on_at) {
      await queryInterface.addColumn(table, 'first_on_at', {
        type: Sequelize.DATE,
        allowNull: true,
      });
    }

    if (!columns.turn_on_status) {
      await queryInterface.addColumn(table, 'turn_on_status', {
        type: Sequelize.STRING(255),
        allowNull: false,
        defaultValue: 'no_data',
      });
    }

    if (!columns.turn_on_delay_minutes) {
      await queryInterface.addColumn(table, 'turn_on_delay_minutes', {
        type: Sequelize.DOUBLE,
        allowNull: true,
      });
    }
  },

  async down(queryInterface) {
    await queryInterface.removeColumn(
      'night_operation_lantern_daily',
      'turn_on_delay_minutes'
    );
    await queryInterface.removeColumn(
      'night_operation_lantern_daily',
      'turn_on_status'
    );
    await queryInterface.removeColumn(
      'night_operation_lantern_daily',
      'first_on_at'
    );
  },
};
