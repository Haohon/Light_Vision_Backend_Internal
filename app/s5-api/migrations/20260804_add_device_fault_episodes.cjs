'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('device_fault_episodes', {
      id: { type: Sequelize.BIGINT, primaryKey: true, autoIncrement: true, allowNull: false },
      episode_key: { type: Sequelize.STRING, allowNull: false, unique: true },
      source_alert_id: { type: Sequelize.INTEGER, allowNull: false },
      identity_key: { type: Sequelize.STRING, allowNull: false },
      lantern_id: { type: Sequelize.STRING },
      eui64: { type: Sequelize.STRING },
      node_id: { type: Sequelize.STRING },
      group_id: { type: Sequelize.STRING },
      parliament: { type: Sequelize.STRING },
      source: { type: Sequelize.STRING },
      fault_type: { type: Sequelize.STRING },
      fault_code: { type: Sequelize.STRING },
      fault_label: { type: Sequelize.STRING },
      severity: { type: Sequelize.STRING },
      status: { type: Sequelize.STRING, allowNull: false, defaultValue: 'active' },
      started_at: { type: Sequelize.DATE, allowNull: false },
      last_fault_at: { type: Sequelize.DATE },
      recovered_at: { type: Sequelize.DATE },
      recovery_seconds: { type: Sequelize.INTEGER },
      recovery_method: { type: Sequelize.STRING },
      payload: { type: Sequelize.JSONB },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.fn('NOW') },
    });
    await queryInterface.addIndex('device_fault_episodes', ['identity_key', 'started_at']);
    await queryInterface.addIndex('device_fault_episodes', ['status', 'started_at']);
    await queryInterface.addIndex('device_fault_episodes', ['fault_code', 'started_at']);
    await queryInterface.addIndex('device_fault_episodes', ['parliament', 'started_at']);
    await queryInterface.addIndex('device_fault_episodes', ['recovered_at']);
    await queryInterface.addIndex('device_fault_episodes', ['source_alert_id']);
    await queryInterface.sequelize.query(`
      INSERT INTO device_fault_episodes (
        episode_key, source_alert_id, identity_key, lantern_id, eui64,
        node_id, group_id, parliament, source, fault_type, fault_code, fault_label,
        severity, status, started_at, last_fault_at, recovered_at,
        recovery_seconds, recovery_method, payload, created_at, updated_at
      )
      SELECT
        'device-alert:' || d.id || ':' || COALESCE(d.first_seen_at, d.created_at)::text,
        d.id,
        UPPER(COALESCE(NULLIF(d.eui64, ''), NULLIF(d.ftd_eui64, ''),
          NULLIF(d.node_id, ''), NULLIF(d.otbr_id, ''))),
        d.latest_payload->>'lantern_id', d.eui64, d.node_id, d.group_id,
        NULLIF(TRIM(COALESCE(d.latest_payload->>'parlimen', d.latest_payload->>'parliament')), ''),
        COALESCE(d.source, CASE WHEN d.alert_key ILIKE '%selmos%' THEN 'selmos' ELSE 'native' END),
        COALESCE(d.type, d.event, 'device_fault'), d.event_code,
        COALESCE(d.event_name, d.event_code, d.type, 'Device fault'),
        d.severity,
        CASE WHEN d.status = 'resolved' THEN 'resolved' ELSE 'active' END,
        COALESCE(d.first_seen_at, d.created_at), d.last_seen_at, d.resolved_at,
        CASE WHEN d.resolved_at IS NOT NULL THEN
          GREATEST(0, EXTRACT(EPOCH FROM (d.resolved_at - COALESCE(d.first_seen_at, d.created_at)))::INTEGER)
          ELSE NULL END,
        d.resolved_by, d.latest_payload, d.created_at, d.updated_at
      FROM device_alerts d
      WHERE COALESCE(d.type, '') <> 'blackout'
        AND COALESCE(NULLIF(d.eui64, ''), NULLIF(d.ftd_eui64, ''),
          NULLIF(d.node_id, ''), NULLIF(d.otbr_id, '')) IS NOT NULL
      ON CONFLICT (episode_key) DO NOTHING
    `);
  },

  async down(queryInterface) {
    await queryInterface.dropTable('device_fault_episodes');
  },
};
