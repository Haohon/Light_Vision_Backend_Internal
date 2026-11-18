import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { createLeadership, LEAD_APP, STANDBY_APP } from '../src/runtime/leadership.js';
import { onStop, resetStopForTests, runStop } from '../src/runtime/shutdown.js';
import { runStandInWarmup, waitForQuietDisk } from '../src/runtime/standIn.js';

/*
 * A pretend Postgres: one advisory lock, sessions with an application_name.
 * Enough of pg.Client for runtime/leadership.js.
 */
function fakePostgres() {
  const server = { holder: null, sessions: new Set(), down: false };
  let nextPid = 100;
  const connect = async (applicationName) => {
    if (server.down) throw new Error('connection refused');
    const client = new EventEmitter();
    client.pid = nextPid++;
    client.app = applicationName;
    client.open = true;
    server.sessions.add(client);
    client.query = async (sql) => {
      if (!client.open) throw new Error('Client was closed');
      if (/pg_try_advisory_lock/.test(sql)) {
        if (server.holder === null || server.holder === client) {
          server.holder = client;
          return { rows: [{ ok: true }] };
        }
        return { rows: [{ ok: false }] };
      }
      if (/SET application_name TO '([^']+)'/.test(sql)) {
        client.app = sql.match(/SET application_name TO '([^']+)'/)[1];
        return { rows: [] };
      }
      if (/pg_advisory_unlock_all/.test(sql)) {
        if (server.holder === client) server.holder = null;
        return { rows: [{}] };
      }
      if (/FROM pg_stat_activity/.test(sql)) {
        const n = [...server.sessions].filter(
          (c) => c.open && c !== client && c.app === STANDBY_APP,
        ).length;
        return { rows: [{ n }] };
      }
      if (/FROM pg_locks/.test(sql)) {
        return { rows: [{ n: server.holder && server.holder !== client ? 1 : 0 }] };
      }
      return { rows: [] };
    };
    client.end = async () => {
      if (!client.open) return;
      client.open = false;
      server.sessions.delete(client);
      if (server.holder === client) server.holder = null;
      client.emit('end');
    };
    // The connection dies under us (database restart, network cut).
    client.kill = () => {
      client.open = false;
      server.sessions.delete(client);
      if (server.holder === client) server.holder = null;
      client.emit('error', new Error('terminating connection'));
    };
    return client;
  };
  return { server, connect };
}

const test = (name, fn) => nodeTest(name, { timeout: 5_000 }, fn);
const quietLog = { log() {}, warn() {}, error() {} };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('the first copy takes the lead; a second one stands in until the first lets go', async () => {
  const { server, connect } = fakePostgres();
  const a = createLeadership({ connect, log: quietLog });
  const b = createLeadership({ connect, log: quietLog });

  assert.equal(await a.start(), true);
  assert.equal(a.holdsLead(), true);
  assert.equal(a.status().role, 'lead');
  assert.equal(server.holder.app, LEAD_APP);

  assert.equal(await b.start(), false);
  assert.equal(b.holdsLead(), false);
  assert.equal(b.status().role, 'standby');

  // The running copy sees somebody waiting to take over.
  assert.equal(await a.successorWaiting(), true);

  let tookOver = false;
  const waiting = b.waitForLead({ pollMs: 5 }).then(() => {
    tookOver = true;
  });
  await wait(30);
  assert.equal(tookOver, false, 'never while the first copy holds the lead');

  a.stepDown();
  assert.equal(a.holdsLead(), false, 'stepping down stops the duties at once');
  assert.equal(server.holder !== null, true, 'but the lock is kept until release');
  await a.release();
  await waiting;
  assert.equal(b.holdsLead(), true);
  assert.equal(server.holder.app, LEAD_APP);
  assert.equal(await a.takenElsewhere(), true);
});

test('no stand-in waiting: the running copy does not wait for one', async () => {
  const { connect } = fakePostgres();
  const a = createLeadership({ connect, log: quietLog });
  await a.start();
  assert.equal(await a.successorWaiting(), false);
});

test('a lead whose lock connection breaks takes the lock back', async () => {
  const { server, connect } = fakePostgres();
  const a = createLeadership({ connect, log: quietLog });
  await a.start();
  const first = server.holder;
  first.kill();
  await wait(20);
  assert.equal(a.holdsLead(), true);
  assert.notEqual(server.holder, first);
  assert.equal(server.holder.app, LEAD_APP);
});

test('a lead whose lock was taken by a stand-in while disconnected stops', async () => {
  const { server, connect } = fakePostgres();
  const a = createLeadership({ connect, log: quietLog });
  const b = createLeadership({ connect, log: quietLog });
  await a.start();
  await b.start();
  let lost = false;
  a.onLeadLost(() => {
    lost = true;
  });
  const waiting = b.waitForLead({ pollMs: 1 });
  // A's connection dies and A cannot reconnect at once; B, still connected,
  // gets the lock on its next try. A's retry (2 s later) finds it taken.
  server.down = true;
  server.holder.kill();
  await waiting;
  server.down = false;
  assert.equal(b.holdsLead(), true);
  await wait(2_300);
  assert.equal(lost, true);
  assert.equal(a.holdsLead(), false);
});

test('with the database down at start a copy runs alone and takes the lock later', async () => {
  const { server, connect } = fakePostgres();
  server.down = true;
  const a = createLeadership({ connect, log: quietLog });
  await assert.rejects(a.start());
  a.runSolo({ retryMs: 5 });
  assert.equal(a.holdsLead(), true, 'duties run as before 16 Nov');
  server.down = false;
  await wait(40);
  assert.equal(a.status().role, 'lead');
  assert.equal(server.holder.app, LEAD_APP);
});

test('a stand-in told to stop while waiting gives up the wait', async () => {
  const { connect } = fakePostgres();
  const a = createLeadership({ connect, log: quietLog });
  const b = createLeadership({ connect, log: quietLog });
  await a.start();
  await b.start();
  const waiting = b.waitForLead({ pollMs: 5 });
  await b.release();
  await assert.rejects(waiting, /stopping/);
  assert.equal(a.holdsLead(), true);
});

test('the stop runs its steps in order, each within its limit, then exits', async () => {
  resetStopForTests();
  const ran = [];
  onStop(50, 'close', async () => ran.push('close'));
  onStop(10, 'duties', async (context) => {
    context.wasLead = true;
    ran.push('duties');
  });
  onStop(20, 'save', async (context) => ran.push(`save:${context.wasLead}`));
  onStop(30, 'hangs', () => new Promise(() => {}), { timeoutMs: 20 });
  onStop(40, 'fails', async () => {
    throw new Error('boom');
  });
  const exits = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try {
    await runStop('SIGTERM', { exit: (code) => exits.push(code) });
    await runStop('SIGTERM', { exit: (code) => exits.push(code) });
  } finally {
    console.log = originalLog;
    console.warn = originalWarn;
  }
  assert.deepEqual(ran, ['duties', 'save:true', 'close']);
  assert.deepEqual(exits, [0], 'a second signal does not run the steps again');
  resetStopForTests();
});

test('the stand-in warms one cache at a time, each after the quiet check', async () => {
  const order = [];
  await runStandInWarmup(
    [
      ['one', async () => order.push('one')],
      [
        'two',
        async () => {
          throw new Error('cold');
        },
      ],
      ['three', async () => order.push('three')],
    ],
    { quiet: async () => order.push('quiet'), log: quietLog },
  );
  assert.deepEqual(order, ['quiet', 'one', 'quiet', 'quiet', 'three']);
});

test('the quiet check waits while the disk is busy, then goes on', async () => {
  const readings = [80, 70, 30];
  const busy = await waitForQuietDisk({
    busyPercent: async () => readings.shift(),
    checkEveryMs: 1,
    log: quietLog,
  });
  assert.equal(busy, 30);
  assert.equal(readings.length, 0);
  // Gives up rather than never warming.
  const stuck = await waitForQuietDisk({
    busyPercent: async () => 99,
    checkEveryMs: 1,
    giveUpAfterMs: 10,
    log: quietLog,
  });
  assert.equal(stuck, 99);
  // A failed reading does not hold the warm-up.
  assert.equal(
    await waitForQuietDisk({
      busyPercent: async () => {
        throw new Error('no /proc');
      },
      log: quietLog,
    }),
    null,
  );
});
