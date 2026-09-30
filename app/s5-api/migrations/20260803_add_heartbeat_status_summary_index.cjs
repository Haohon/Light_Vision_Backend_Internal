'use strict';

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS
        heartbeats_normalized_node_created_at_ack_idx
      ON heartbeats (
        upper(regexp_replace(btrim(node_id), '^0x', '', 'i')),
        created_at
      )
      INCLUDE (ack_code)
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP INDEX CONCURRENTLY IF EXISTS
        heartbeats_normalized_node_created_at_ack_idx
    `);
  },
};
