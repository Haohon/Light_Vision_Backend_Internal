'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('canonical_node_observations', {
      id: { type: Sequelize.BIGINT, autoIncrement: true, primaryKey: true, allowNull: false },
      identity_key: { type: Sequelize.STRING, allowNull: false },
      node_id: { type: Sequelize.STRING, allowNull: true },
      data_source: { type: Sequelize.STRING(32), allowNull: false },
      source_timestamp: { type: Sequelize.DATE, allowNull: true },
      received_at: { type: Sequelize.DATE, allowNull: false },
      message_id: { type: Sequelize.STRING, allowNull: true },
      parse_ok: { type: Sequelize.BOOLEAN, allowNull: false },
      parse_errors: { type: Sequelize.JSONB, allowNull: false, defaultValue: [] },
      normalizer_version: { type: Sequelize.STRING, allowNull: false },
      canonical_payload: { type: Sequelize.JSONB, allowNull: false },
      raw_payload: { type: Sequelize.JSONB, allowNull: true },
      raw_text: { type: Sequelize.TEXT, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('canonical_node_observations', ['identity_key', 'source_timestamp']);
    await queryInterface.addIndex('canonical_node_observations', ['data_source', 'source_timestamp']);
    await queryInterface.sequelize.query(`
      CREATE UNIQUE INDEX canonical_node_observations_ingest_identity_uq
      ON canonical_node_observations (
        identity_key,
        data_source,
        source_timestamp,
        COALESCE(message_id, '')
      )
      WHERE source_timestamp IS NOT NULL
    `);

    await queryInterface.createTable('streetlight_rule_states', {
      identity_key: { type: Sequelize.STRING, primaryKey: true, allowNull: false },
      node_id: { type: Sequelize.STRING, allowNull: true },
      group_id: { type: Sequelize.STRING, allowNull: true },
      expected_on: { type: Sequelize.BOOLEAN, allowNull: true },
      data_source: { type: Sequelize.STRING(32), allowNull: true },
      active_rule_id: { type: Sequelize.STRING(8), allowNull: true },
      status: { type: Sequelize.STRING(24), allowNull: false, defaultValue: 'NORMAL' },
      candidate_rule_id: { type: Sequelize.STRING(8), allowNull: true },
      candidate_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      clear_count: { type: Sequelize.INTEGER, allowNull: false, defaultValue: 0 },
      first_active_at: { type: Sequelize.DATE, allowNull: true },
      last_source_timestamp: { type: Sequelize.DATE, allowNull: true },
      last_evaluated_at: { type: Sequelize.DATE, allowNull: true },
      rule_version: { type: Sequelize.STRING, allowNull: true },
      config_version: { type: Sequelize.STRING, allowNull: true },
      latest_decision: { type: Sequelize.JSONB, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('streetlight_rule_states', ['group_id', 'active_rule_id']);

    await queryInterface.createTable('streetlight_area_rule_states', {
      scope_key: { type: Sequelize.STRING, primaryKey: true, allowNull: false },
      group_id: { type: Sequelize.STRING, allowNull: false },
      status: { type: Sequelize.STRING(24), allowNull: false, defaultValue: 'NORMAL' },
      incident_id: { type: Sequelize.STRING, allowNull: true },
      first_active_at: { type: Sequelize.DATE, allowNull: true },
      recovery_started_at: { type: Sequelize.DATE, allowNull: true },
      last_evaluated_at: { type: Sequelize.DATE, allowNull: true },
      topology_version: { type: Sequelize.STRING, allowNull: true },
      config_version: { type: Sequelize.STRING, allowNull: true },
      latest_evaluation: { type: Sequelize.JSONB, allowNull: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });

    await queryInterface.createTable('streetlight_rule_events', {
      id: { type: Sequelize.BIGINT, autoIncrement: true, primaryKey: true, allowNull: false },
      identity_key: { type: Sequelize.STRING, allowNull: false },
      node_id: { type: Sequelize.STRING, allowNull: true },
      data_source: { type: Sequelize.STRING(32), allowNull: true },
      rule_id: { type: Sequelize.STRING(8), allowNull: false },
      transition: { type: Sequelize.STRING(24), allowNull: false },
      occurred_at: { type: Sequelize.DATE, allowNull: false },
      source_timestamp: { type: Sequelize.DATE, allowNull: true },
      rule_version: { type: Sequelize.STRING, allowNull: true },
      config_version: { type: Sequelize.STRING, allowNull: true },
      evidence: { type: Sequelize.JSONB, allowNull: true },
      observation_id: {
        type: Sequelize.BIGINT,
        allowNull: true,
        references: { model: 'canonical_node_observations', key: 'id' },
        onDelete: 'SET NULL',
      },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('streetlight_rule_events', ['identity_key', 'occurred_at']);
    await queryInterface.addIndex('streetlight_rule_events', ['rule_id', 'occurred_at']);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('streetlight_rule_events');
    await queryInterface.dropTable('streetlight_area_rule_states');
    await queryInterface.dropTable('streetlight_rule_states');
    await queryInterface.dropTable('canonical_node_observations');
  },
};
