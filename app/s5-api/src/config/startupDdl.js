import { QueryTypes } from 'sequelize';
import sequelize from './db.js';

/**
 * A start-up schema step that can never keep the API off the network (29 Oct).
 * PostgreSQL takes ALTER TABLE's exclusive lock even when every IF NOT EXISTS
 * column is already there, so one long read of the table -- a night review,
 * an overview query the previous container left running -- held the new API
 * before it listened: 18 Sep, 12 and 19 Oct, and 29 Oct for 13 minutes (the
 * login page read "The server returned an HTML page"). A step whose columns or
 * index already exist is now skipped without touching the table; one with
 * work to do waits at most STARTUP_DDL_LOCK_TIMEOUT for its lock and is left
 * for the next start.
 */
const STARTUP_DDL_LOCK_TIMEOUT = '5s';
const ALTER_ADD_ONLY = /^ALTER\s+TABLE\s+(IF\s+EXISTS\s+)?("?[\w$.]+"?)\s+/i;
const OTHER_ALTER_ACTIONS =
  /\b(ALTER\s+COLUMN|DROP|RENAME|ADD\s+CONSTRAINT|OWNER|SET\s+(SCHEMA|TABLESPACE|LOGGED|UNLOGGED|WITH)|VALIDATE)\b/i;

export async function startupSchemaStepIsDone(text) {
  const index = text.match(/^CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS\s+("?[\w$]+"?)/i);
  if (index) {
    const [row] = await sequelize.query('SELECT to_regclass(:name) IS NOT NULL AS present', {
      replacements: { name: index[1].replace(/"/g, '') },
      type: QueryTypes.SELECT,
    });
    return Boolean(row?.present);
  }
  const alter = text.match(ALTER_ADD_ONLY);
  if (!alter || OTHER_ALTER_ACTIONS.test(text.slice(alter[0].length))) return false;
  const columns = [...text.matchAll(/ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+("?[\w$]+"?)/gi)].map(
    (match) => match[1].replace(/"/g, ''),
  );
  if (!columns.length) return false;
  const table = alter[2].replace(/"/g, '').split('.').pop();
  const rows = await sequelize.query(
    `
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = :table
  `,
    { replacements: { table }, type: QueryTypes.SELECT },
  );
  // ALTER TABLE IF EXISTS on a table that is not there has nothing to do.
  if (!rows.length) return Boolean(alter[1]);
  const present = new Set(rows.map((row) => row.column_name));
  return columns.every((column) => present.has(column));
}

export async function startupDdl(sql) {
  const text = String(sql).trim();
  if (await startupSchemaStepIsDone(text)) return 'present';
  try {
    await sequelize.transaction(async (transaction) => {
      await sequelize.query(`SET LOCAL lock_timeout = '${STARTUP_DDL_LOCK_TIMEOUT}'`, {
        transaction,
      });
      await sequelize.query(text, { transaction });
    });
    return 'applied';
  } catch (error) {
    if ((error?.original?.code || error?.parent?.code) === '55P03') {
      console.warn(
        `[startup] schema step left for the next start, its table is busy: ${text.replace(/\s+/g, ' ').slice(0, 90)}`,
      );
      return 'busy';
    }
    throw error;
  }
}
