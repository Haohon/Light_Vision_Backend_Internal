import {
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'crypto';

const COOKIE_NAME = 's5_session';
const SESSION_SECONDS = 12 * 60 * 60;
const CONTROL_ROOM_SESSION_SECONDS = 30 * 24 * 60 * 60;
const CONTROL_ROOM_ROLE = 'control_room';

const sessionSecret = () => {
  const secret = String(
    process.env.ACCOUNT_SESSION_SECRET
    || [process.env.DB_PASS, process.env.DB_NAME, process.env.DB_USER].filter(Boolean).join(':')
    || ''
  );
  if (secret.length < 16) {
    const error = new Error('ACCOUNT_SESSION_SECRET must contain at least 16 characters');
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

const signatureFor = (payload) => (
  createHmac('sha256', sessionSecret()).update(payload).digest('base64url')
);

export const isContinuousSessionRole = (role) => (
  String(role || '').toLowerCase() === CONTROL_ROOM_ROLE
);

export function createSessionToken(userId, role = 'viewer') {
  const continuous = isContinuousSessionRole(role);
  const sessionSeconds = continuous ? CONTROL_ROOM_SESSION_SECONDS : SESSION_SECONDS;
  const payload = Buffer.from(JSON.stringify({
    sub: userId,
    exp: Math.floor(Date.now() / 1000) + sessionSeconds,
    ...(continuous ? { mode: 'continuous' } : {}),
  })).toString('base64url');
  return `${payload}.${signatureFor(payload)}`;
}

export function readSessionToken(token) {
  try {
    const [payload, signature] = String(token || '').split('.');
    if (!payload || !signature) return null;
    const expected = Buffer.from(signatureFor(payload));
    const actual = Buffer.from(signature);
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!value.sub || !value.exp || value.exp <= Math.floor(Date.now() / 1000)) return null;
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
