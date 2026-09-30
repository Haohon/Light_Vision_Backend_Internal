'use strict';

const TARGET_TABLES = ['devices', 'otbrs', 'inventory_assets'];
const DROP_BATCH_SIZE = 40;

const quoteIdentifier = (value) => `"${String(value).replace(/"/g, '""')}"`;

module.exports = {
  async up(queryInterface) {
    const [duplicates] = await queryInterface.sequelize.query(`
      WITH candidates AS (
        SELECT
          n.nspname AS schema_name,
          t.relname AS table_name,
          c.conname AS constraint_name,
          c.conrelid,
          c.contype,
          pg_get_constraintdef(c.oid) AS constraint_definition,
          EXISTS (
            SELECT 1
            FROM pg_depend d
            WHERE d.refobjid = c.conindid
              AND d.objid <> c.oid
          ) AS has_dependents
        FROM pg_constraint c
        JOIN pg_class t ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'public'
          AND t.relname IN ('devices', 'otbrs', 'inventory_assets')
          AND c.contype = 'u'
      ),
      ranked AS (
        SELECT
          candidates.*,
          row_number() OVER (
            PARTITION BY conrelid, contype, constraint_definition
            ORDER BY
              has_dependents DESC,
              CASE WHEN constraint_name ~ '[0-9]+$' THEN 1 ELSE 0 END,
              length(constraint_name),
              constraint_name
          ) AS duplicate_rank
        FROM candidates
      )
      SELECT schema_name, table_name, constraint_name
      FROM ranked
      WHERE duplicate_rank > 1
        AND NOT has_dependents
      ORDER BY schema_name, table_name, constraint_name
    `);

    for (const tableName of TARGET_TABLES) {
      const tableConstraints = duplicates.filter((row) => row.table_name === tableName);
      for (let offset = 0; offset < tableConstraints.length; offset += DROP_BATCH_SIZE) {
        const batch = tableConstraints.slice(offset, offset + DROP_BATCH_SIZE);
        if (!batch.length) continue;
        const schemaName = batch[0].schema_name;
        const clauses = batch.map((row) =>
          `DROP CONSTRAINT IF EXISTS ${quoteIdentifier(row.constraint_name)}`
        );
        await queryInterface.sequelize.query(`
          ALTER TABLE ${quoteIdentifier(schemaName)}.${quoteIdentifier(tableName)}
          ${clauses.join(',\n')}
        `);
      }
      await queryInterface.sequelize.query(
        `ANALYZE ${quoteIdentifier('public')}.${quoteIdentifier(tableName)}`
      );
    }
  },

  async down() {
    // Duplicate constraints are intentionally not recreated. One canonical
    // unique constraint for each exact column set remains in place.
  },
};
