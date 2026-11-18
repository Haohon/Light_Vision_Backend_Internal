import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isInWebRead,
  limitWebReads,
  runAsWebRead,
  webReadQueries,
} from '../src/config/webReadQueries.js';

const fakeSequelize = (name) => {
  const calls = [];
  return {
    name,
    calls,
    query(sql, options) {
      calls.push({ sql, options });
      return Promise.resolve(`${name}:${sql}`);
    },
    close: async () => {},
  };
};

const install = () => {
  const main = fakeSequelize('main');
  let created = 0;
  const web = fakeSequelize('web');
  limitWebReads(main, () => {
    created += 1;
    return web;
  });
  return { main, web, created: () => created };
};

test('a query outside a web request stays on the main pool (jobs, crons, Kafka)', async () => {
  const { main, web, created } = install();
  assert.equal(await main.query('SELECT 1'), 'main:SELECT 1');
  assert.equal(web.calls.length, 0);
  assert.equal(created(), 0, 'no web pool is opened by a process that serves no request');
});

test('a web read goes to the time-limited pool, opened once', async () => {
  const { main, web, created } = install();
  await runAsWebRead(async () => {
    assert.equal(await main.query('SELECT 1'), 'web:SELECT 1');
    // The context survives awaits inside the request.
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(await main.query('SELECT 2', { type: 'SELECT' }), 'web:SELECT 2');
  });
  assert.equal(web.calls.length, 2);
  assert.deepEqual(web.calls[1].options, { type: 'SELECT' }, 'options pass through unchanged');
  assert.equal(created(), 1);
});

test('a query inside a transaction stays on the main pool even in a web read', async () => {
  const { main, web } = install();
  const transaction = { id: 't1' };
  await runAsWebRead(async () => {
    assert.equal(
      await main.query('SELECT pg_advisory_xact_lock(1)', { transaction }),
      'main:SELECT pg_advisory_xact_lock(1)',
    );
  });
  assert.equal(web.calls.length, 0);
});

test('only GET and HEAD requests are web reads; writes keep the main pool', async () => {
  const middleware = webReadQueries();
  const seen = {};
  for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
    await new Promise((resolve) => {
      middleware({ method }, {}, () => {
        seen[method] = isInWebRead();
        resolve();
      });
    });
  }
  assert.deepEqual(seen, {
    GET: true,
    HEAD: true,
    POST: false,
    PUT: false,
    PATCH: false,
    DELETE: false,
  });
  assert.equal(isInWebRead(), false, 'nothing leaks out of the request');
});

test('installing twice does not wrap twice', async () => {
  const { main, web } = install();
  limitWebReads(main, () => {
    throw new Error('second factory must not be used');
  });
  await runAsWebRead(() => main.query('SELECT 1'));
  assert.equal(web.calls.length, 1);
});

test('the web pool carries the 5-minute statement limit and its own name', async () => {
  const { createWebReadSequelize, WEB_READ_STATEMENT_TIMEOUT_MS } = await import(
    '../src/config/db.js'
  );
  assert.equal(WEB_READ_STATEMENT_TIMEOUT_MS, 5 * 60_000);
  const web = createWebReadSequelize();
  const dialectOptions = web.options.dialectOptions;
  assert.equal(dialectOptions.statement_timeout, 5 * 60_000);
  assert.equal(dialectOptions.idle_in_transaction_session_timeout, 5 * 60_000);
  assert.equal(dialectOptions.application_name, 's5-api-web-read');
  await web.close();
});
