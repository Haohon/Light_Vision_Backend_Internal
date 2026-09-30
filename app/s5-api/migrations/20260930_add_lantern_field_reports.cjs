'use strict';

/*
 * Field reports: a problem the field team found on site that the system did
 * not detect (first case: a broken node at Jalan Sultan Abdul Samad, found
 * during a maintenance check on 29 Sept). An operator marks the lantern, and
 * while the report is open the live map shows it out of service.
 *
 * server.js's sequelize.sync() creates both tables from the models
 * (LanternFieldReport, LanternFieldReportPhoto). This records the same schema.
 */
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      CREATE TABLE IF NOT EXISTS lantern_field_reports (
        id SERIAL PRIMARY KEY,
        identity_key VARCHAR(255) NOT NULL,
        lantern_id VARCHAR(255),
        node_id VARCHAR(255),
        eui64 VARCHAR(255),
        pole_id VARCHAR(255),
        parlimen VARCHAR(255),
        group_id VARCHAR(255),
        jalan VARCHAR(255),
        lat DOUBLE PRECISION,
        lng DOUBLE PRECISION,
        problem_type VARCHAR(32) NOT NULL DEFAULT 'node_issue',
        note TEXT,
        found_at TIMESTAMPTZ NOT NULL,
        status VARCHAR(16) NOT NULL DEFAULT 'open',
        reported_by_id VARCHAR(255),
        reported_by_name VARCHAR(120),
        closed_at TIMESTAMPTZ,
        closed_by_id VARCHAR(255),
        closed_by_name VARCHAR(120),
        close_note TEXT,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS lantern_field_reports_one_open
        ON lantern_field_reports (identity_key) WHERE status = 'open';
      CREATE INDEX IF NOT EXISTS lantern_field_reports_status
        ON lantern_field_reports (status);
      CREATE INDEX IF NOT EXISTS lantern_field_reports_identity_key_created_at
        ON lantern_field_reports (identity_key, created_at);

      CREATE TABLE IF NOT EXISTS lantern_field_report_photos (
        id SERIAL PRIMARY KEY,
        report_id INTEGER NOT NULL,
        kind VARCHAR(16) NOT NULL DEFAULT 'report',
        content_type VARCHAR(32) NOT NULL,
        byte_size INTEGER NOT NULL,
        data BYTEA NOT NULL,
        uploaded_by_name VARCHAR(120),
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS lantern_field_report_photos_report_id
        ON lantern_field_report_photos (report_id);
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      DROP TABLE IF EXISTS lantern_field_report_photos;
      DROP TABLE IF EXISTS lantern_field_reports;
    `);
  },
};
