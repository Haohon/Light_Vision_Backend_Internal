import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import jwt from 'jsonwebtoken';

const SECRET = 'test-secret-0123456789-abcdefghijklmnopqrstuvwxyz';
process.env.ACCOUNT_JWT_SECRET = SECRET;

const { createSessionToken, readSessionToken } = await import('../src/utils/accountAuth.js');

const decodePart = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

test('a session is a standard HS256 JWT with subject, expiry, issuer, audience and id', () => {
  const token = createSessionToken('user-1', 'viewer');
  const parts = token.split('.');
  assert.equal(parts.length, 3, 'header.payload.signature');
  assert.deepEqual(decodePart(parts[0]), { alg: 'HS256', typ: 'JWT' });
  const claims = readSessionToken(token);
  assert.equal(claims.sub, 'user-1');
  assert.equal(claims.iss, 's5-api');
  assert.equal(claims.aud, 's5-web');
  assert.match(claims.jti, /^[0-9a-f-]{36}$/);
  const hours = (claims.exp - claims.iat) / 3600;
  assert.equal(hours, 12);
  assert.equal(claims.mode, undefined);
});

test('the control-room display gets a long continuous session', () => {
  const claims = readSessionToken(createSessionToken('display-1', 'control_room'));
  assert.equal(claims.mode, 'continuous');
  assert.equal((claims.exp - claims.iat) / 86400, 30);
});

test('every token has its own id, so one session can be ended alone', () => {
  const a = readSessionToken(createSessionToken('user-1'));
  const b = readSessionToken(createSessionToken('user-1'));
  assert.notEqual(a.jti, b.jti);
});

test('a tampered payload is refused', () => {
  const [header, payload, signature] = createSessionToken('user-1').split('.');
  const forged = Buffer.from(JSON.stringify({ ...decodePart(payload), sub: 'admin-id' })).toString(
    'base64url',
  );
  assert.equal(readSessionToken(`${header}.${forged}.${signature}`), null);
});

test('a token signed with another key is refused', () => {
  const other = jwt.sign({}, 'some-other-secret-0123456789-abcdefghij', {
    algorithm: 'HS256',
    subject: 'user-1',
    issuer: 's5-api',
    audience: 's5-web',
    expiresIn: 600,
    jwtid: 'x',
  });
  assert.equal(readSessionToken(other), null);
});

test('an unsigned (alg none) token is refused', () => {
  const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      sub: 'user-1',
      iss: 's5-api',
      aud: 's5-web',
      jti: 'x',
      iat: now,
      exp: now + 600,
    }),
  ).toString('base64url');
  assert.equal(readSessionToken(`${header}.${payload}.`), null);
});

test('an expired token is refused', () => {
  const expired = jwt.sign({}, SECRET, {
    algorithm: 'HS256',
    subject: 'user-1',
    issuer: 's5-api',
    audience: 's5-web',
    expiresIn: -10,
    jwtid: 'x',
  });
  assert.equal(readSessionToken(expired), null);
});

test('a token for another audience or issuer is refused', () => {
  const options = { algorithm: 'HS256', subject: 'user-1', expiresIn: 600, jwtid: 'x' };
  assert.equal(
    readSessionToken(jwt.sign({}, SECRET, { ...options, issuer: 's5-api', audience: 'elsewhere' })),
    null,
  );
  assert.equal(
    readSessionToken(jwt.sign({}, SECRET, { ...options, issuer: 'elsewhere', audience: 's5-web' })),
    null,
  );
});

test('the pre-JWT session format is no longer accepted', () => {
  const payload = Buffer.from(
    JSON.stringify({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 600 }),
  ).toString('base64url');
  const signature = createHmac('sha256', SECRET).update(payload).digest('base64url');
  assert.equal(readSessionToken(`${payload}.${signature}`), null);
});

test('without a proper secret no session can be signed', () => {
  const saved = process.env.ACCOUNT_JWT_SECRET;
  try {
    process.env.ACCOUNT_JWT_SECRET = 'short';
    assert.throws(
      () => createSessionToken('user-1'),
      (error) => error.status === 503,
    );
    delete process.env.ACCOUNT_JWT_SECRET;
    assert.throws(
      () => createSessionToken('user-1'),
      (error) => error.status === 503,
    );
    assert.equal(readSessionToken('anything'), null);
  } finally {
    process.env.ACCOUNT_JWT_SECRET = saved;
  }
});
