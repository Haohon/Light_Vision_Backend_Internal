'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('latest_heartbeats', 'auto_profile', {
      type: Sequelize.INTEGER,
      allowNull: true,
    });

    await queryInterface.addColumn('latest_heartbeats', 'control_profile', {
      type: Sequelize.STRING(16),
      allowNull: true,
    });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('latest_heartbeats', 'control_profile');
    await queryInterface.removeColumn('latest_heartbeats', 'auto_profile');
  },
};
