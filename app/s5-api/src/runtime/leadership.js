import pg from 'pg';

/*
 * Which API copy is "the one" (user, 16 Nov 2026: zero-downtime deploys).
 *
 * Normally one copy runs. During a deploy a second one starts beside it
 * (scripts/s5-api-deploy.sh), warms its caches while the first keeps serving,
 * and takes over when the first stops -- no gap, no cold start. Only one of
 * them may answer the website and do the work that must not run twice: the
 * Kafka and MQTT readers, the scheduled jobs, the night report. That one is
 * the copy holding a Postgres advisory lock.
 *
 * The lock lives on its own connection, outside the Sequelize pools. A
 * session lock is held exactly as long as that connection is open, so a copy
 * that crashes or is killed lets go of it at once and can never leave it held.
 *
 * The waiting copy's connection is named STANDBY_APP, so the running copy can
 * see that somebody is ready to take over before it stops serving.
 */
export const LEAD_LOCK = Object.freeze([21301, 1]); // 0x5335 'S5', API lead
export const LEAD_APP = 's5-api-lead';
export const STANDBY_APP = 's5-api-standby';

const RECONNECT_MS = 2_000;
const KEEPALIVE_MS = 30_000;

const defaultConnect = (applicationName) => {
  const client = new pg.Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT || 5432),
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: String(process.env.DB_PASS),
    application_name: applicationName,
    keepAlive: true,
    connectionTimeoutMillis: 10_000,
  });
  // Until attach() adds the real handler: an unhandled 'error' would end the
  // process.
  client.on('error', () => {});
  return client.connect().then(() => client);
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/*
 * One per process (see the default export below); tests make their own with
 * a fake connect().
 */
export function createLeadership({ connect = defaultConnect, log = console } = {}) {
  let client = null;
  let holding = false;
  let since = null;
  let role = 'starting';
  let keepalive = null;
  let onLost = () => {};
  let closing = false;
  const attached = new WeakSet();

  const tryLock = async (conn) => {
    const { rows } = await conn.query('SELECT pg_try_advisory_lock($1, $2) AS ok', LEAD_LOCK);
    return rows[0]?.ok === true;
  };

  const forget = (conn) => {
    if (client === conn) client = null;
    conn?.end().catch(() => {});
  };

  // The lock connection broke while this copy held the lead (a database
  // restart, a cut network). Reconnect and take the lock back; if another copy
  // took it meanwhile, this one must stop, so hand it to onLost.
  const recover = async (reason) => {
    if (!holding || closing) return;
    log.warn(`[lead] lock connection lost (${reason}); taking the lock back`);
    holding = false;
    clearInterval(keepalive);
    for (;;) {
      if (closing) return;
      try {
        const conn = await connect(LEAD_APP);
        if (await tryLock(conn)) {
          attach(conn);
          holding = true;
          log.log('[lead] lock taken back');
          return;
        }
        forget(conn);
        role = 'lost';
        log.error('[lead] another copy holds the lead now; this copy stops');
        onLost();
        return;
      } catch (error) {
        log.warn(`[lead] reconnect failed: ${error.message}`);
        await wait(RECONNECT_MS);
      }
    }
  };

  const attach = (conn) => {
    client = conn;
    if (attached.has(conn)) return;
    attached.add(conn);
    conn.on('error', (error) => {
      if (client === conn) void recover(error.message);
    });
    conn.on('end', () => {
      if (client === conn) void recover('closed');
    });
    clearInterval(keepalive);
    keepalive = setInterval(() => {
      conn.query('SELECT 1').catch(() => {});
    }, KEEPALIVE_MS);
    keepalive.unref?.();
  };

  const becomeLead = async (conn) => {
    attach(conn);
    holding = true;
    since = new Date();
    role = 'lead';
    await conn.query(`SET application_name TO '${LEAD_APP}'`).catch(() => {});
  };

  return {
    // One try: true when this copy is the lead now, false when another holds it.
    async start() {
      const conn = await connect(LEAD_APP);
      if (await tryLock(conn)) {
        await becomeLead(conn);
        return true;
      }
      await conn.query(`SET application_name TO '${STANDBY_APP}'`);
      attach(conn);
      role = 'standby';
      return false;
    },

    // Waits for the running copy to let go. The connection is kept open and
    // named STANDBY_APP so the running copy can see this one is waiting.
    async waitForLead({ pollMs = 250 } = {}) {
      for (;;) {
        if (closing) throw new Error('stopping');
        try {
          if (!client) {
            const conn = await connect(STANDBY_APP);
            attach(conn);
          }
          if (await tryLock(client)) {
            await becomeLead(client);
            return;
          }
        } catch (error) {
          if (closing) throw error;
          log.warn(`[lead] waiting: ${error.message}`);
          if (client) forget(client);
          await wait(RECONNECT_MS);
          continue;
        }
        await wait(pollMs);
      }
    },

    // The lock could not be reached at start (the database down): run as the
    // only copy, as before 16 Nov, and take the lock as soon as it can be
    // reached. If another copy got it first, this one stops (onLost).
    runSolo({ retryMs = 10_000 } = {}) {
      holding = true;
      role = 'solo';
      since = new Date();
      const retry = setInterval(async () => {
        if (closing || client) {
          clearInterval(retry);
          return;
        }
        let conn = null;
        try {
          conn = await connect(LEAD_APP);
          const locked = await tryLock(conn);
          clearInterval(retry);
          if (locked) {
            await becomeLead(conn);
            log.log('[lead] lock taken');
            return;
          }
          forget(conn);
          holding = false;
          role = 'lost';
          log.error('[lead] another copy holds the lead; this copy stops');
          onLost();
        } catch {
          // Still unreachable: try again.
          if (conn && client !== conn) forget(conn);
        }
      }, retryMs);
      retry.unref?.();
    },

    holdsLead: () => holding,

    // Whether a stand-in copy is waiting to take over.
    async successorWaiting() {
      const conn = client;
      if (!conn) return false;
      const { rows } = await conn.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE application_name = $1 AND pid <> pg_backend_pid()`,
        [STANDBY_APP],
      );
      return rows[0]?.n > 0;
    },

    // Stops counting as the lead (every duty checks holdsLead() first); the
    // lock itself is kept until release(), after the caches are saved.
    stepDown() {
      holding = false;
      role = 'stepping-down';
    },

    // Lets go of the lock. Returns a function telling whether another copy has
    // taken it, read on a short-lived connection of its own.
    async release() {
      closing = true;
      holding = false;
      clearInterval(keepalive);
      const conn = client;
      client = null;
      if (!conn) return;
      try {
        await conn.query('SELECT pg_advisory_unlock_all()');
      } finally {
        await conn.end().catch(() => {});
      }
    },

    async takenElsewhere() {
      const conn = await connect('s5-api-handover-check');
      try {
        const { rows } = await conn.query(
          `SELECT count(*)::int AS n FROM pg_locks
            WHERE locktype = 'advisory' AND granted
              AND classid = $1 AND objid = $2 AND objsubid = 2`,
          LEAD_LOCK,
        );
        return rows[0]?.n > 0;
      } finally {
        await conn.end().catch(() => {});
      }
    },

    onLeadLost(callback) {
      onLost = callback;
    },

    status: () => ({ role, since: since?.toISOString() ?? null }),
  };
}

const leadership = createLeadership();
export default leadership;
export const holdsLead = () => leadership.holdsLead();
