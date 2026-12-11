'use strict';

/*
 * A field report's history, one row per write (user, 23 Nov 2026: the Field
 * Report timeline). The report row keeps only its latest lifecycle answer, so
 * a report extended twice and then changed to another type showed the last
 * step only.
 *
 * server.js's sequelize.sync() creates the table from the model
 * (LanternFieldReportEvent). This records the same schema.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE IF NOT EXISTS lantern_field_report_events (
        id SERIAL PRIMARY KEY,
        report_id INTEGER NOT NULL,
        action VARCHAR(24) NOT NULL,
        at TIMESTAMPTZ NOT NULL,
        by_id VARCHAR(255),
        by_name VARCHAR(120),
        note TEXT,
        data JSONB,
        created_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS lantern_field_report_events_report
        ON lantern_field_report_events (report_id, at);
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS lantern_field_report_events;');
  },
};
