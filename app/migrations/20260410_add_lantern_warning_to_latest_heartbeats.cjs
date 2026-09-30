'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('latest_heartbeats', 'lantern_warning', {
      type: Sequelize.STRING(32),
      allowNull: true,
      defaultValue: null,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('latest_heartbeats', 'lantern_warning');
  },
};
