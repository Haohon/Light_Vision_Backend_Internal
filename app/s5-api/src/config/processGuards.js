// src/config/processGuards.js
//
// Imported first by server.js so it is installed before any other module runs.
//
// When the disk saturates, Sequelize cannot hand out a connection within
// `acquire` ms and rejects with ConnectionAcquireTimeoutError. A route handler
// that awaits the DB without its own try/catch turns that into an unhandled
// rejection, which Node 18 treats as fatal: the whole API exits, restarts, and
// its startup warm-up adds more load to the already saturated disk.
//
// Only transient DB connection errors are kept alive here. Any other unhandled
// rejection is rethrown, so it still crashes the process exactly as before.

const TRANSIENT_DB_ERRORS = new Set([
  'SequelizeConnectionAcquireTimeoutError',
  'SequelizeConnectionError',
  'SequelizeConnectionTimedOutError',
  'SequelizeConnectionRefusedError',
]);

process.on('unhandledRejection', (reason) => {
  if (TRANSIENT_DB_ERRORS.has(reason?.name)) {
    console.error(
      `[process] unhandled ${reason.name} (kept running): ${reason.message}\n${reason.stack || ''}`,
    );
    return;
  }
  throw reason;
});
