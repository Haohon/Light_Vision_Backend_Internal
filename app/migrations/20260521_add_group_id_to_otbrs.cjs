'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('otbrs', 'group_id', {
      type: Sequelize.STRING,
      allowNull: true,
      defaultValue: null,
    });

    await queryInterface.addIndex('otbrs', ['group_id'], {
      name: 'otbrs_group_id_idx',
    });
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('otbrs', 'otbrs_group_id_idx');
    await queryInterface.removeColumn('otbrs', 'group_id');
  },
};
