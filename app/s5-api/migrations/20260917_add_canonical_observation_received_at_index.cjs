'use strict';

/*
 * Historical review counts a fault as standing in an hour only when the
 * lantern reported inside that hour, and both halves of the measure are
 * bucketed on the reading's own clock -- `source_timestamp` -- not on when we
 * ingested it. (Ingest time answers a live-monitoring question; for the polled
 * SELMOS stream the two differ by ~20 minutes at the median, which filed 53%
 * of a night's fault events under the wrong hour.)
 *
 * The existing (identity_key, source_timestamp) index cannot serve a bare
 * source_timestamp range, so the per-hour "who reported" probe was a parallel
 * sequential scan of a 9GB table: 50s for one day's trend. With this index it
 * is an index-only scan. identity_key is carried so the probe never touches
 * the heap.
 */
const INDEX = 'canonical_node_observations_source_timestamp_identity_key';
// Superseded: an earlier revision of this migration indexed received_at, for a
// version of the review that bucketed on ingest time. Dropped, not left behind
// -- an unused index on a table this size is pure write cost.
const SUPERSEDED_INDEX = 'canonical_node_observations_received_at_identity_key';

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS ${INDEX}
      ON canonical_node_observations (source_timestamp, identity_key)
    `);
    await queryInterface.sequelize.query(`
      DROP INDEX CONCURRENTLY IF EXISTS ${SUPERSEDED_INDEX}
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP INDEX CONCURRENTLY IF EXISTS ${INDEX}
    `);
  },
};
