import {
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from 'crypto';
import jwt from 'jsonwebtoken';

const COOKIE_NAME = 's5_session';
const SESSION_SECONDS = 12 * 60 * 60;
const CONTROL_ROOM_SESSION_SECONDS = 30 * 24 * 60 * 60;
const CONTROL_ROOM_ROLE = 'control_room';

/*
 * Sessions are standard JWTs (RFC 7519): HS256, signed with
 * ACCOUNT_JWT_SECRET, carried in the HttpOnly `s5_session` cookie.
 *
 * The secret has no fallback. The token this replaced (2026-10-01) fell back
 * to the database name, user and password when no secret was set -- and none
 * was -- so anyone holding the database password could mint a session for any
 * account. A missing or short secret now refuses sign-in (503) rather than
 * signing with something guessable.
 */
const JWT_ALGORITHM = 'HS256';
const JWT_ISSUER = 's5-api';
const JWT_AUDIENCE = 's5-web';
const MIN_SECRET_LENGTH = 32;

const jwtSecret = () => {
  const secret = String(process.env.ACCOUNT_JWT_SECRET || '');
  if (secret.length < MIN_SECRET_LENGTH) {
    const error = new Error(`ACCOUNT_JWT_SECRET must contain at least ${MIN_SECRET_LENGTH} characters`);
    error.status = 503;
    throw error;
  }
  return secret;
};

export const normalizeUsername = (value) => String(value || '').trim().toLowerCase();

export const validateUsername = (username) => (
  username.length >= 3
  && username.length <= 32
  && /^[a-z0-9._-]+$/.test(username)
);

export const validatePassword = (password) => (
  typeof password === 'string'
  && password.length >= 8
  && password.length <= 128
);

export function hashPassword(password) {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

export function verifyPassword(password, encoded) {
  try {
    const [algorithm, saltValue, hashValue] = String(encoded || '').split('$');
    if (algorithm !== 'scrypt' || !saltValue || !hashValue) return false;
    const expected = Buffer.from(hashValue, 'base64url');
    const actual = scryptSync(password, Buffer.from(saltValue, 'base64url'), expected.length);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export const isContinuousSessionRole = (role) => (
  String(role || '').toLowerCase() === CONTROL_ROOM_ROLE
);

// Claims: sub (account id), iat, exp, iss, aud, jti (unique per token, so a
// single session can be revoked at sign-out), and `mode: 'continuous'` for
// the control-room display's long session.
export function createSessionToken(userId, role = 'viewer') {
  const continuous = isContinuousSessionRole(role);
  const sessionSeconds = continuous ? CONTROL_ROOM_SESSION_SECONDS : SESSION_SECONDS;
  return jwt.sign(
    continuous ? { mode: 'continuous' } : {},
    jwtSecret(),
    {
      algorithm: JWT_ALGORITHM,
      subject: String(userId),
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      expiresIn: sessionSeconds,
      jwtid: randomUUID(),
    },
  );
}

// The verified claims, or null for anything that is not a current token this
// API issued: a bad signature, another algorithm (including `none`), the wrong
// issuer or audience, an expired token, or the pre-JWT format.
export function readSessionToken(token) {
  try {
    const value = jwt.verify(String(token || ''), jwtSecret(), {
      algorithms: [JWT_ALGORITHM],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    if (!value || typeof value !== 'object' || !value.sub || !value.exp || !value.jti) return null;
    return value;
  } catch {
    return null;
  }
}

export function sessionTokenFromRequest(req) {
  const cookies = String(req.headers.cookie || '').split(';');
  for (const cookie of cookies) {
    const separator = cookie.indexOf('=');
    if (separator < 0) continue;
    if (cookie.slice(0, separator).trim() === COOKIE_NAME) {
      return decodeURIComponent(cookie.slice(separator + 1).trim());
    }
  }
  return '';
}

const isSecureRequest = (req) => (
  req.secure
  || String(req.get('x-forwarded-proto') || '').split(',')[0].trim() === 'https'
);

export function setSessionCookie(req, res, token, role = 'viewer') {
  const secure = isSecureRequest(req) ? '; Secure' : '';
  const sessionSeconds = isContinuousSessionRole(role)
    ? CONTROL_ROOM_SESSION_SECONDS
    : SESSION_SECONDS;
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=${encodeURIComponent(token)}; Max-Age=${sessionSeconds}; Path=/; HttpOnly; SameSite=Lax${secure}`);
}

export function clearSessionCookie(req, res) {
  const secure = isSecureRequest(req) ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`);
}
