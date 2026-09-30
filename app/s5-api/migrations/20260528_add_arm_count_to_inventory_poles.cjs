'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('inventory_poles', 'arm_count', {
      type: Sequelize.INTEGER,
      allowNull: false,
      defaultValue: 1,
    });

    await queryInterface.sequelize.query(`
      ALTER TABLE inventory_poles
      ADD CONSTRAINT inventory_poles_arm_count_check
      CHECK (arm_count IN (1, 2, 3, 4))
    `);

    await queryInterface.addIndex('inventory_poles', ['arm_count']);
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('inventory_poles', ['arm_count']);
    await queryInterface.removeConstraint('inventory_poles', 'inventory_poles_arm_count_check');
    await queryInterface.removeColumn('inventory_poles', 'arm_count');
  },
};
