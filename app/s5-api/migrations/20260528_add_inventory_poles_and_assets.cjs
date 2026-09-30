'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('inventory_poles', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      pole_id: { type: Sequelize.STRING, allowNull: false, unique: true },
      site: { type: Sequelize.STRING, allowNull: true },
      area: { type: Sequelize.STRING, allowNull: true },
      lat: { type: Sequelize.DOUBLE, allowNull: true },
      lon: { type: Sequelize.DOUBLE, allowNull: true },
      status: {
        type: Sequelize.ENUM('planned', 'active', 'maintenance', 'retired'),
        allowNull: false,
        defaultValue: 'active',
      },
      notes: { type: Sequelize.TEXT, allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });

    await queryInterface.createTable('inventory_assets', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      asset_type: {
        type: Sequelize.ENUM('pole', 'lantern', 'node', 'driver', 'sensor', 'otbr', 'spare_part'),
        allowNull: false,
      },
      model: { type: Sequelize.STRING, allowNull: true },
      serial_number: { type: Sequelize.STRING, allowNull: true, unique: true },
      status: {
        type: Sequelize.ENUM('spare', 'installed', 'faulty', 'retired'),
        allowNull: false,
        defaultValue: 'spare',
      },
      pole_id: { type: Sequelize.STRING, allowNull: true },
      lantern_id: { type: Sequelize.STRING, allowNull: true },
      eui64: { type: Sequelize.STRING, allowNull: true },
      cost: { type: Sequelize.DECIMAL(12, 2), allowNull: true },
      installed_at: { type: Sequelize.DATE, allowNull: true },
      notes: { type: Sequelize.TEXT, allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });

    await queryInterface.addIndex('inventory_poles', ['pole_id'], { unique: true });
    await queryInterface.addIndex('inventory_poles', ['status']);
    await queryInterface.addIndex('inventory_assets', ['asset_type']);
    await queryInterface.addIndex('inventory_assets', ['status']);
    await queryInterface.addIndex('inventory_assets', ['pole_id']);
    await queryInterface.addIndex('inventory_assets', ['lantern_id']);
    await queryInterface.addIndex('inventory_assets', ['eui64']);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('inventory_assets');
    await queryInterface.dropTable('inventory_poles');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_inventory_assets_asset_type";');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_inventory_assets_status";');
    await queryInterface.sequelize.query('DROP TYPE IF EXISTS "enum_inventory_poles_status";');
  },
};
