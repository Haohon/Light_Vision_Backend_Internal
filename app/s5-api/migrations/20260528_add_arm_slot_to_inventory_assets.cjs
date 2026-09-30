'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('inventory_assets', 'arm_slot', {
      type: Sequelize.INTEGER,
      allowNull: true,
    });

    await queryInterface.sequelize.query(`
      ALTER TABLE inventory_assets
      ADD CONSTRAINT inventory_assets_arm_slot_check
      CHECK (arm_slot IS NULL OR arm_slot IN (1, 2, 3, 4))
    `);

    await queryInterface.addIndex('inventory_assets', ['pole_id', 'arm_slot']);
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('inventory_assets', ['pole_id', 'arm_slot']);
    await queryInterface.removeConstraint('inventory_assets', 'inventory_assets_arm_slot_check');
    await queryInterface.removeColumn('inventory_assets', 'arm_slot');
  },
};
