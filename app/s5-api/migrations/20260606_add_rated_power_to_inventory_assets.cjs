'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('inventory_assets', 'rated_power_w', {
      type: Sequelize.FLOAT,
      allowNull: true,
    });

    await queryInterface.sequelize.query(`
      ALTER TABLE inventory_assets
      ADD CONSTRAINT inventory_assets_rated_power_w_check
      CHECK (rated_power_w IS NULL OR rated_power_w > 0)
    `);
  },

  async down(queryInterface) {
    await queryInterface.removeConstraint('inventory_assets', 'inventory_assets_rated_power_w_check');
    await queryInterface.removeColumn('inventory_assets', 'rated_power_w');
  },
};
