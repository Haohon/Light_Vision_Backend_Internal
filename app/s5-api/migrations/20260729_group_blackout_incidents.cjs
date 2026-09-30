'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    const table = 'device_alerts';
    const columns = await queryInterface.describeTable(table);
    const additions = {
      scope_key: { type: Sequelize.STRING(255), allowNull: true },
      source: { type: Sequelize.STRING(64), allowNull: true },
      archived_at: { type: Sequelize.DATE, allowNull: true },
      archived_reason: { type: Sequelize.STRING(255), allowNull: true },
      merged_into_id: { type: Sequelize.INTEGER, allowNull: true },
    };
    for (const [name, definition] of Object.entries(additions)) {
      if (!columns[name]) await queryInterface.addColumn(table, name, definition);
    }

    await queryInterface.sequelize.query(`
      UPDATE device_alerts
      SET source = CASE
        WHEN alert_key LIKE 'blackout:selmos:%' OR latest_payload->>'source' = 'selmos_api' THEN 'selmos'
        WHEN alert_key LIKE 'blackout:derived:%' THEN 'derived'
        ELSE 'native'
      END
      WHERE type = 'blackout' AND source IS NULL
    `);
    await queryInterface.sequelize.query(`
      UPDATE device_alerts
      SET scope_key =
        LOWER(COALESCE(source, 'native')) || ':' ||
        UPPER(REGEXP_REPLACE(COALESCE(latest_payload->>'parlimen', 'UNKNOWN'), '[^A-Za-z0-9]+', '_', 'g')) || ':' ||
        UPPER(REGEXP_REPLACE(COALESCE(group_id, latest_payload->>'group_id', 'UNKNOWN'), '[^A-Za-z0-9]+', '_', 'g'))
      WHERE type = 'blackout' AND scope_key IS NULL
    `);

    // Known load-test incidents remain auditable but are removed from normal
    // operator views and cannot remain falsely active.
    await queryInterface.sequelize.query(`
      UPDATE device_alerts
      SET archived_at = COALESCE(archived_at, NOW()),
          archived_reason = COALESCE(archived_reason, 'test_group'),
          status = CASE WHEN status IN ('active', 'acknowledged') THEN 'resolved' ELSE status END,
          state = CASE WHEN status IN ('active', 'acknowledged') THEN 'cleared' ELSE state END,
          alarm = CASE WHEN status IN ('active', 'acknowledged') THEN FALSE ELSE alarm END,
          resolved_at = CASE WHEN status IN ('active', 'acknowledged') THEN COALESCE(resolved_at, NOW()) ELSE resolved_at END,
          resolved_by = CASE WHEN status IN ('active', 'acknowledged') THEN 'system:test-data-recovery' ELSE resolved_by END
      WHERE type = 'blackout'
        AND UPPER(COALESCE(group_id, latest_payload->>'group_id', '')) = 'RND TEST GROUP'
    `);

    // Preserve the newest valid open row and link every stale concurrent open
    // duplicate to it. No audit row is deleted.
    await queryInterface.sequelize.query(`
      WITH ranked AS (
        SELECT id, scope_key,
          FIRST_VALUE(id) OVER (
            PARTITION BY scope_key
            ORDER BY last_seen_at DESC NULLS LAST, id DESC
          ) AS keeper_id,
          ROW_NUMBER() OVER (
            PARTITION BY scope_key
            ORDER BY last_seen_at DESC NULLS LAST, id DESC
          ) AS position
        FROM device_alerts
        WHERE type = 'blackout'
          AND status IN ('active', 'acknowledged')
          AND scope_key IS NOT NULL
      )
      UPDATE device_alerts d
      SET status = 'resolved',
          state = 'cleared',
          alarm = FALSE,
          resolved_at = COALESCE(d.resolved_at, NOW()),
          resolved_by = 'system:duplicate-recovery',
          merged_into_id = ranked.keeper_id,
          archived_at = COALESCE(d.archived_at, NOW()),
          archived_reason = COALESCE(d.archived_reason, 'duplicate_active_incident')
      FROM ranked
      WHERE d.id = ranked.id AND ranked.position > 1
    `);

    // Mark episodes created by the same scope within two seconds as merged.
    await queryInterface.sequelize.query(`
      WITH ordered AS (
        SELECT id, scope_key, first_seen_at,
          LAG(id) OVER (PARTITION BY scope_key ORDER BY first_seen_at, id) AS previous_id,
          LAG(first_seen_at) OVER (PARTITION BY scope_key ORDER BY first_seen_at, id) AS previous_started
        FROM device_alerts
        WHERE type = 'blackout' AND scope_key IS NOT NULL AND merged_into_id IS NULL
      )
      UPDATE device_alerts d
      SET merged_into_id = ordered.previous_id,
          archived_at = COALESCE(d.archived_at, NOW()),
          archived_reason = COALESCE(d.archived_reason, 'concurrent_duplicate')
      FROM ordered
      WHERE d.id = ordered.id
        AND ordered.previous_id IS NOT NULL
        AND ordered.first_seen_at - ordered.previous_started BETWEEN INTERVAL '0 seconds' AND INTERVAL '2 seconds'
    `);

    await queryInterface.sequelize.query(`
      WITH matches AS (
        SELECT d.id AS duplicate_id,
          (
            SELECT k.id
            FROM device_alerts k
            WHERE k.type = 'blackout'
              AND k.source <> 'derived'
              AND k.status IN ('active', 'acknowledged')
              AND SUBSTRING(k.scope_key FROM POSITION(':' IN k.scope_key) + 1)
                = SUBSTRING(d.scope_key FROM POSITION(':' IN d.scope_key) + 1)
            ORDER BY k.last_seen_at DESC
            LIMIT 1
          ) AS keeper_id
        FROM device_alerts d
        WHERE d.type = 'blackout'
          AND d.source = 'derived'
          AND d.status IN ('active', 'acknowledged')
      )
      UPDATE device_alerts d
      SET status = 'resolved',
          state = 'cleared',
          alarm = FALSE,
          resolved_at = NOW(),
          resolved_by = 'system:cross-source-merge',
          merged_into_id = matches.keeper_id,
          archived_at = NOW(),
          archived_reason = 'cross_source_duplicate'
      FROM matches
      WHERE d.id = matches.duplicate_id AND matches.keeper_id IS NOT NULL
    `);

    await queryInterface.sequelize.query(
      'CREATE INDEX IF NOT EXISTS device_alerts_scope_key_idx ON device_alerts (scope_key)'
    );
    await queryInterface.sequelize.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS device_alerts_one_open_blackout_scope
      ON device_alerts (scope_key)
      WHERE type = 'blackout'
        AND status IN ('active', 'acknowledged')
        AND merged_into_id IS NULL
        AND scope_key IS NOT NULL
    `);
  },

  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP INDEX IF EXISTS device_alerts_one_open_blackout_scope');
    await queryInterface.sequelize.query('DROP INDEX IF EXISTS device_alerts_scope_key_idx');
  },
};
