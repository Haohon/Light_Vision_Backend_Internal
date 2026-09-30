'use strict';

/*
 * Assets > SELMOS Feed lists selmos_node_statuses ORDER BY parliament,
 * lantern_id, node_id, 100 rows at a time. With only a single-column index on
 * parliament, Postgres read and sorted every row of the first parliament to
 * return the first page -- 3,909 pages from disk for 100 rows of ~1.5 KB --
 * which on this HDD-backed host ran past the page's 30 s timeout whenever the
 * disk was busy. An index in the listing's own order lets a page read only
 * the rows it returns.
 */
const INDEX = 'selmos_node_statuses_list_order';

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE INDEX CONCURRENTLY IF NOT EXISTS ${INDEX}
      ON selmos_node_statuses (parliament, lantern_id, node_id)
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP INDEX CONCURRENTLY IF EXISTS ${INDEX}
    `);
  },
};
