/*
 * Reads made by web requests run on their own small pool whose connections
 * carry a statement time limit (createWebReadSequelize in db.js).
 *
 * Why (13 Nov 2026): a Statistics request at 10:01 gave up after 12 s, but its
 * database query ran on for over four hours, holding a CPU core while nobody
 * waited for the answer; the same afternoon the API stalled under load. Postgres
 * does not stop a query when the client that asked for it goes away, and
 * nothing here limited it.
 *
 * Why only GET (and HEAD) requests: every long job is either a background task
 * (night passes, Kafka, warm-ups -- single statements of 30+ minutes) or a POST
 * (night generate, the sync endpoints, decision replay). Those keep the main
 * pool, unchanged and unlimited. So do queries that pass a transaction: a
 * transaction lives on one connection of the main pool, and its advisory locks
 * with it (deviceAlertController).
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const webRead = new AsyncLocalStorage();
const READ_METHODS = new Set(['GET', 'HEAD']);

export const isInWebRead = () => webRead.getStore() === true;

/** Express middleware: everything a GET request does runs as a web read. */
export function webReadQueries() {
  return (req, res, next) => {
    if (!READ_METHODS.has(req.method)) return next();
    return webRead.run(true, next);
  };
}

/** Run `task` as if it were a web read (tests, and nothing else). */
export const runAsWebRead = (task) => webRead.run(true, task);

/**
 * Sends the web reads of `sequelize` to the pool `createWebSequelize()` makes,
 * created on first use (a script that never serves a request never opens it).
 * Everything else goes to `sequelize` exactly as before.
 */
export function limitWebReads(sequelize, createWebSequelize) {
  if (!sequelize || sequelize.webReadsLimited) return sequelize;
  const mainQuery = sequelize.query.bind(sequelize);
  let webSequelize = null;
  sequelize.query = function query(sql, options) {
    if (options?.transaction || webRead.getStore() !== true) return mainQuery(sql, options);
    webSequelize ||= createWebSequelize();
    return webSequelize.query(sql, options);
  };
  sequelize.webReadsLimited = true;
  sequelize.closeWebReads = async () => {
    if (webSequelize) await webSequelize.close();
    webSequelize = null;
  };
  return sequelize;
}
