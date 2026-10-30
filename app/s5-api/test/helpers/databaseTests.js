import test from 'node:test';

/*
 * Tests that need a real database run only when asked: S5_DB_TESTS=1. The
 * default suite (npm test, CI) has no database, and on this VM the only
 * database is production, which some of these tests write to.
 */
export const DATABASE_TESTS = process.env.S5_DB_TESTS === '1';
const SKIP_REASON = 'needs a database: set S5_DB_TESTS=1 (they write test rows)';

// `test`, skipped without a database.
export const databaseTest = (name, fn) =>
  test(name, DATABASE_TESTS ? {} : { skip: SKIP_REASON }, fn);
