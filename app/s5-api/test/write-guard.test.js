import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import express from 'express';

import {
  guardWrites,
  normalizedApiPath,
  writePermissionFor,
} from '../src/middleware/writeGuard.js';

/*
 * Every write through the API needs a signed-in account, and the writes that
 * reach the field need assets.manage / schedules.manage (user, 27 Oct). Run
 * through a real Express app, as server.js mounts it.
 */
const ACCOUNTS = {
  admin: { id: 1, role: 'admin', status: 'active' },
  manager: { id: 2, role: 'manager', status: 'active' },
  operator: { id: 3, role: 'operator', status: 'active' },
  viewer: { id: 4, role: 'viewer', status: 'active' },
};

async function withApp(options, run) {
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    guardWrites({
      resolveUser: async (req) => ACCOUNTS[req.headers['x-test-account']] || null,
      ...options,
    }),
  );
  app.all(/.*/, (req, res) => res.json({ reached: true }));
  const server = app.listen(0);
  try {
    const { port } = server.address();
    await run((method, path, headers = {}) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: ['GET', 'HEAD'].includes(method) ? undefined : '{}',
      }).then((res) => res.status),
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('without an account no write gets through, and reads still do', async () => {
  await withApp({}, async (call) => {
    assert.equal(await call('POST', '/api/devices/6A33/command'), 401);
    assert.equal(await call('POST', '/api/ota/start'), 401);
    assert.equal(await call('POST', '/api/profiles/3/distribute'), 401);
    assert.equal(await call('DELETE', '/api/devices/6A33'), 401);
    assert.equal(await call('POST', '/api/time_profile/send_time_profile'), 401);
    assert.equal(await call('PATCH', '/api/alerts/9/ack'), 401);
    // A route nobody thought to list is covered too.
    assert.equal(await call('POST', '/api/some-new-route'), 401);
    assert.equal(await call('GET', '/api/devices'), 200);
    assert.equal(await call('GET', '/api/analytics/lantern-overview'), 200);
  });
});

test('signing in, up and out need no account', async () => {
  await withApp({}, async (call) => {
    assert.equal(await call('POST', '/api/account/login'), 200);
    assert.equal(await call('POST', '/api/account/register'), 200);
    assert.equal(await call('POST', '/api/account/logout'), 200);
    // Nothing else under /api/account.
    assert.equal(await call('PATCH', '/api/account/profile'), 401);
    assert.equal(await call('POST', '/api/account/users'), 401);
  });
});

test('sending to lanterns needs assets.manage, timetables schedules.manage', async () => {
  await withApp({}, async (call) => {
    const as = (account) => ({ 'x-test-account': account });
    assert.equal(await call('POST', '/api/devices/6A33/command', as('admin')), 200);
    assert.equal(await call('POST', '/api/devices/6A33/command', as('manager')), 200);
    assert.equal(await call('POST', '/api/devices/6A33/command', as('operator')), 403);
    assert.equal(await call('POST', '/api/ota/start', as('viewer')), 403);
    assert.equal(await call('POST', '/api/time_profile/set_active', as('operator')), 403);
    assert.equal(await call('POST', '/api/time_profile/set_active', as('manager')), 200);
    // An operator still handles incidents and maintenance.
    assert.equal(await call('PATCH', '/api/alerts/9/ack', as('operator')), 200);
    assert.equal(await call('POST', '/api/maintenance/tickets', as('operator')), 200);
  });
});

test('another spelling of the same path is guarded the same', async () => {
  await withApp({}, async (call) => {
    const operator = { 'x-test-account': 'operator' };
    assert.equal(await call('POST', '/API/Devices/6A33/command', operator), 403);
    assert.equal(await call('POST', '/api/devices/6A33/command/', operator), 403);
    assert.equal(await call('POST', '/api//ota/start', operator), 403);
  });
  assert.equal(normalizedApiPath({ baseUrl: '/api', path: '/OTA/start/' }), '/api/ota/start');
  assert.equal(writePermissionFor('/api/otbrs/4/dataset'), 'assets.manage');
  assert.equal(writePermissionFor('/api/devicesx/1'), null);
});

test('a machine caller passes only with the configured service token', async () => {
  await withApp({ serviceToken: 'gateway-secret-1' }, async (call) => {
    assert.equal(
      await call('POST', '/api/otbr/4/status', { 'x-s5-service-token': 'gateway-secret-1' }),
      200,
    );
    assert.equal(await call('POST', '/api/otbr/4/status', { 'x-s5-service-token': 'wrong' }), 401);
  });
  // Unset, no token opens anything.
  await withApp({ serviceToken: undefined }, async (call) => {
    assert.equal(await call('POST', '/api/otbr/4/status', { 'x-s5-service-token': '' }), 401);
  });
});

test('server.js mounts the guard ahead of every route and no longer logs device bodies', () => {
  const server = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const guardAt = server.indexOf("app.use('/api', guardWrites());");
  assert.ok(guardAt > 0);
  // The first route that could take a write (a GET, like /api/health, is a read).
  const firstRoute = server.search(/app\.(use|post|put|patch|delete|all)\(\s*'\/api\//);
  assert.ok(firstRoute > guardAt, 'a route is mounted before the write guard');
  assert.doesNotMatch(server, /\[DEBUG\] Request body/);
});
