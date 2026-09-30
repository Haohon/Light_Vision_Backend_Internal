'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const table = await queryInterface.describeTable('device_fault_episodes');
    if (!table.parliament) {
      await queryInterface.addColumn('device_fault_episodes', 'parliament', {
        type: Sequelize.STRING,
        allowNull: true,
      });
    }

    await queryInterface.sequelize.query(`
      UPDATE device_fault_episodes
      SET parliament = NULLIF(TRIM(COALESCE(payload->>'parlimen', payload->>'parliament')), '')
      WHERE parliament IS NULL
    `);
    await queryInterface.sequelize.query(`
      UPDATE device_fault_episodes e
      SET parliament = NULLIF(TRIM(s.parliament), '')
      FROM selmos_node_statuses s
      WHERE e.parliament IS NULL
        AND UPPER(COALESCE(e.node_id, e.identity_key)) = UPPER(s.node_id)
        AND NULLIF(TRIM(s.parliament), '') IS NOT NULL
    `);
    await queryInterface.sequelize.query(`
      UPDATE device_fault_episodes e
      SET parliament = NULLIF(TRIM(p.parlimen), '')
      FROM inventory_assets a
      JOIN inventory_poles p ON p.pole_id = a.pole_id
      WHERE e.parliament IS NULL
        AND UPPER(COALESCE(e.eui64, e.identity_key)) = UPPER(a.eui64)
        AND NULLIF(TRIM(p.parlimen), '') IS NOT NULL
    `);
    await queryInterface.sequelize.query(`
      UPDATE device_fault_episodes
      SET parliament = 'Parlimen ' || INITCAP(TRIM(REGEXP_REPLACE(parliament, '^parlimen\\s+', '', 'i')))
      WHERE NULLIF(TRIM(parliament), '') IS NOT NULL
    `);

    const indexes = await queryInterface.showIndex('device_fault_episodes');
    if (!indexes.some((index) => index.name === 'device_fault_episodes_parliament_started_at')) {
      await queryInterface.addIndex('device_fault_episodes', ['parliament', 'started_at'], {
        name: 'device_fault_episodes_parliament_started_at',
      });
    }
  },

  async down(queryInterface) {
    const indexes = await queryInterface.showIndex('device_fault_episodes');
    if (indexes.some((index) => index.name === 'device_fault_episodes_parliament_started_at')) {
      await queryInterface.removeIndex('device_fault_episodes', 'device_fault_episodes_parliament_started_at');
    }
    const table = await queryInterface.describeTable('device_fault_episodes');
    if (table.parliament) await queryInterface.removeColumn('device_fault_episodes', 'parliament');
  },
};
