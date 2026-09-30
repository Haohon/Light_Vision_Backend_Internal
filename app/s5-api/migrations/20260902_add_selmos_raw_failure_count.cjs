'use strict';

// Consecutive-failure counter driving the raw-telemetry sweep's exponential
// backoff. Uncommissioned nodes return a permanent HTTP 500 from
// /nodes/{id}/status-history; without a counter they re-enter the sweep's
// candidate pool on a flat retry interval forever and starve real nodes.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      'ALTER TABLE selmos_node_statuses ADD COLUMN IF NOT EXISTS raw_failure_count INTEGER NOT NULL DEFAULT 0'
    );
    // Seed the counter so the 7.4k nodes already failing back off immediately
    // instead of each needing a fresh failure to start climbing.
    await queryInterface.sequelize.query(
      "UPDATE selmos_node_statuses SET raw_failure_count = 1 WHERE raw_error IS NOT NULL AND raw_failure_count = 0"
    );
    // The backlog tier orders 40k rows by raw_synced_at on every sweep.
    await queryInterface.sequelize.query(
      `CREATE INDEX IF NOT EXISTS selmos_node_statuses_raw_sweep
         ON selmos_node_statuses (raw_synced_at ASC NULLS FIRST, raw_attempted_at ASC NULLS FIRST)`
    );
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP INDEX IF EXISTS selmos_node_statuses_raw_sweep');
    await queryInterface.removeColumn('selmos_node_statuses', 'raw_failure_count');
  },
};
