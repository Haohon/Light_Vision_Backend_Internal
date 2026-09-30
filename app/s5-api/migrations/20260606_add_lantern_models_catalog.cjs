'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('lantern_models', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true },
      model_code: { type: Sequelize.STRING, allowNull: false, unique: true },
      brand: { type: Sequelize.STRING, allowNull: true },
      model_name: { type: Sequelize.STRING, allowNull: true },
      rated_power_w: { type: Sequelize.FLOAT, allowNull: false },
      notes: { type: Sequelize.TEXT, allowNull: true },
      createdAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updatedAt: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });

    await queryInterface.sequelize.query(`
      ALTER TABLE lantern_models
      ADD CONSTRAINT lantern_models_rated_power_w_check
      CHECK (rated_power_w > 0)
    `);

    await queryInterface.addIndex('lantern_models', ['model_code'], { unique: true });
    await queryInterface.addColumn('inventory_assets', 'brand', {
      type: Sequelize.STRING,
      allowNull: true,
    });
    await queryInterface.addColumn('inventory_assets', 'lantern_model_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
      references: { model: 'lantern_models', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'SET NULL',
    });
    await queryInterface.addIndex('inventory_assets', ['lantern_model_id']);
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('inventory_assets', ['lantern_model_id']);
    await queryInterface.removeColumn('inventory_assets', 'lantern_model_id');
    await queryInterface.removeColumn('inventory_assets', 'brand');
    await queryInterface.removeIndex('lantern_models', ['model_code']);
    await queryInterface.removeConstraint('lantern_models', 'lantern_models_rated_power_w_check');
    await queryInterface.dropTable('lantern_models');
  },
};
