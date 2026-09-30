'use strict';

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.sequelize.query(`
        CREATE TEMP TABLE simulation_cleanup_nodes (
          node_id VARCHAR PRIMARY KEY,
          device_id BIGINT,
          lantern_id VARCHAR
        ) ON COMMIT DROP
      `, { transaction });

      await queryInterface.sequelize.query(`
        DO $$
        BEGIN
          IF to_regclass('public.simulation_lanterns') IS NOT NULL THEN
            INSERT INTO simulation_cleanup_nodes (node_id, device_id, lantern_id)
            SELECT node_id, device_id, lantern_id
            FROM simulation_lanterns
            ON CONFLICT (node_id) DO NOTHING;
          END IF;
        END
        $$
      `, { transaction });

      // Also capture orphaned generator rows whose mapping/scenario was
      // already removed. The patterns exactly match makeIdentity().
      await queryInterface.sequelize.query(`
        INSERT INTO simulation_cleanup_nodes (node_id, lantern_id)
        SELECT DISTINCT node_id, lantern_id
        FROM night_operation_lantern_daily
        WHERE node_id ~ '^SIM-[0-9A-F]{8}-N[0-9]{5}$'
          AND lantern_id ~ '^SIM-[0-9A-F]{8}-L[0-9]{5}$'
          AND group_id LIKE 'SIM-%'
        ON CONFLICT (node_id) DO NOTHING
      `, { transaction });

      for (const statement of [
        `DELETE FROM kwh_reports
         WHERE node_id IN (SELECT node_id FROM simulation_cleanup_nodes)
            OR report_type = 'simulation'
            OR raw_payload @> '{"synthetic": true}'::jsonb`,
        `DELETE FROM night_operation_lantern_daily
         WHERE node_id IN (SELECT node_id FROM simulation_cleanup_nodes)`,
        `DELETE FROM heartbeats
         WHERE node_id IN (SELECT node_id FROM simulation_cleanup_nodes)`,
        `DELETE FROM latest_heartbeats
         WHERE node_id IN (SELECT node_id FROM simulation_cleanup_nodes)`,
        `DELETE FROM devices
         WHERE id IN (
           SELECT device_id
           FROM simulation_cleanup_nodes
           WHERE device_id IS NOT NULL
         )
            OR node_id IN (SELECT node_id FROM simulation_cleanup_nodes)`,
        'DROP TABLE IF EXISTS simulation_lanterns',
        'DROP TABLE IF EXISTS simulation_scenarios',
        'DROP TYPE IF EXISTS enum_simulation_scenarios_status',
      ]) {
        await queryInterface.sequelize.query(statement, { transaction });
      }
    });
  },

  // Simulation management and its synthetic data are intentionally removed.
  // Recreating deleted operational rows would be unsafe and misleading.
  async down() {},
};
