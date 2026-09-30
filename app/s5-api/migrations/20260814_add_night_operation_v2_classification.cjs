'use strict';

const COLUMNS = {
  classification_authority: { type: 'VARCHAR(64)' },
  rule_version: { type: 'VARCHAR(64)' },
  config_version: { type: 'VARCHAR(64)' },
  normalizer_version: { type: 'VARCHAR(64)' },
  active_rule_id: { type: 'VARCHAR(8)' },
  candidate_rule_id: { type: 'VARCHAR(8)' },
  night_outcome_rule_id: { type: 'VARCHAR(8)' },
  lifecycle_status: { type: 'VARCHAR(24)' },
  rule_category: { type: 'VARCHAR(32)' },
  health_status: { type: 'VARCHAR(32)' },
  fault_code: { type: 'VARCHAR(64)' },
  fault_domain: { type: 'VARCHAR(64)' },
  severity: { type: 'VARCHAR(24)' },
  priority: { type: 'INTEGER' },
  classification_evidence: { type: 'JSONB' },
  rule_counts: { type: "JSONB NOT NULL DEFAULT '{}'::jsonb" },
  candidate_rule_counts: { type: "JSONB NOT NULL DEFAULT '{}'::jsonb" },
  lifecycle_counts: { type: "JSONB NOT NULL DEFAULT '{}'::jsonb" },
  classification_replayed_at: { type: 'TIMESTAMPTZ' },
};

module.exports = {
  async up(queryInterface) {
    for (const [column, definition] of Object.entries(COLUMNS)) {
      await queryInterface.sequelize.query(
        `ALTER TABLE night_operation_lantern_daily ADD COLUMN IF NOT EXISTS ${column} ${definition.type}`
      );
    }
    await queryInterface.sequelize.query(`
      CREATE INDEX IF NOT EXISTS night_operation_daily_v2_rule_idx
      ON night_operation_lantern_daily (
        operation_date,
        classification_authority,
        active_rule_id
      )
    `);
    await queryInterface.sequelize.query(`
      CREATE INDEX IF NOT EXISTS heartbeats_node_time_replay_idx
      ON heartbeats (node_id, created_at)
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query(
      'DROP INDEX IF EXISTS night_operation_daily_v2_rule_idx'
    );
    await queryInterface.sequelize.query(
      'DROP INDEX IF EXISTS heartbeats_node_time_replay_idx'
    );
    for (const column of Object.keys(COLUMNS).reverse()) {
      await queryInterface.removeColumn('night_operation_lantern_daily', column);
    }
  },
};
