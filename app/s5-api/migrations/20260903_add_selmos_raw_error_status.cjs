'use strict';

// Distinguishes *why* a raw-telemetry sweep attempt failed. Until now every
// failure -- a vendor 404 for a node that will never have history, and a
// 504 timeout caused by nothing more than 16 concurrent requests contending
// for a slow endpoint -- climbed the exact same exponential backoff, up to
// its 24h cap (see 20260902_add_selmos_raw_failure_count.cjs). A node that
// timed out even once could then go most of a day before the sweep tried it
// again, and the only way to see its current state sooner was for someone to
// open its lantern detail drawer, which calls the same endpoint directly and
// bypasses backoff entirely. Recording the HTTP status lets the sweep apply a
// short retry to connection-layer failures (502/503/504) while keeping the
// long backoff for a real vendor 404/500.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(
      'ALTER TABLE selmos_node_statuses ADD COLUMN IF NOT EXISTS raw_error_status INTEGER'
    );
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('selmos_node_statuses', 'raw_error_status');
  },
};
