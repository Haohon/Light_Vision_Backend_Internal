'use strict';

module.exports = {
  async up(queryInterface) {
    // The historical map normally uses refresh_time. Keep the rare
    // generate_time fallback index tiny by indexing only missing refresh rows.
    await queryInterface.sequelize.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS
        selmos_heartbeats_generate_time_when_refresh_null_idx
      ON selmos_heartbeats (generate_time)
      WHERE refresh_time IS NULL
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP INDEX CONCURRENTLY IF EXISTS
        selmos_heartbeats_generate_time_when_refresh_null_idx
    `);
  },
};
