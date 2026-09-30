'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('inventory_poles', 'parlimen', {
      type: Sequelize.STRING,
      allowNull: true,
    });

    await queryInterface.addIndex('inventory_poles', ['parlimen']);
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('inventory_poles', ['parlimen']);
    await queryInterface.removeColumn('inventory_poles', 'parlimen');
  },
};
