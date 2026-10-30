import { timingSafeEqual } from 'node:crypto';
import { hasAccountPermission } from '../config/accountPermissions.js';
import { optionalAccountUser } from './accountAccess.js';

/*
 * Every change made through the API needs a signed-in account (user, 27 Oct:
 * "anyone on the network can control lanterns without logging in"). Until
 * then a request from anywhere on the network could send a lantern command
 * (POST /api/devices/:id/command), start a firmware update (/api/ota/start),
 * push a lighting profile or delete a device: those routes had no check, and
 * nothing in front of them did either.
 *
 * Mounted once on /api, ahead of every route, so a route added later is
 * covered without remembering to guard it. Reads (GET/HEAD/OPTIONS) pass;
 * so do signing in, signing up and signing out.
 *
 * The writes that reach the field need more than an account (WRITE_PERMISSIONS,
 * first match): sending to lanterns and gateways or changing the asset
 * register is assets.manage, timetables and profiles schedules.manage --
 * administrators and managers only.
 *
 * A machine caller (a gateway posting its status, say) has no session: it
 * sends S5_SERVICE_TOKEN in the x-s5-service-token header. With the variable
 * unset no request can pass that way.
 */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const PUBLIC_WRITES = [/^\/api\/account\/(login|register|logout)$/];

export const WRITE_PERMISSIONS = Object.freeze([
  [
    /^\/api\/(devices|ota|lamp_control|commission|commissioning|otbrs?|lanterns|groups|inventory)(\/|$)/,
    'assets.manage',
  ],
  [/^\/api\/(profiles|time_profile)(\/|$)/, 'schedules.manage'],
  [/^\/api\/alerts(\/|$)/, 'incidents.manage'],
  [/^\/api\/analytics\/night-operation-daily\/generate$/, 'reports.export'],
]);

// The path a route sees, in one spelling: Express matches routes without
// regard to case or a trailing slash, so neither may slip past the patterns.
export function normalizedApiPath(req) {
  const raw =
    `${req.baseUrl || ''}${req.path || ''}` ||
    String(req.originalUrl || req.url || '').split('?')[0];
  return (
    raw
      .toLowerCase()
      .replace(/\/{2,}/g, '/')
      .replace(/\/+$/, '') || '/'
  );
}

export function writePermissionFor(path) {
  const match = WRITE_PERMISSIONS.find(([pattern]) => pattern.test(path));
  return match ? match[1] : null;
}

const tokenMatches = (given, expected) => {
  if (!given || !expected) return false;
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
};

export function guardWrites({
  serviceToken = process.env.S5_SERVICE_TOKEN,
  resolveUser = optionalAccountUser,
} = {}) {
  return async function writeGuard(req, res, next) {
    if (READ_METHODS.has(String(req.method || '').toUpperCase())) return next();
    const path = normalizedApiPath(req);
    if (PUBLIC_WRITES.some((pattern) => pattern.test(path))) return next();
    if (tokenMatches(req.get?.('x-s5-service-token'), serviceToken)) return next();
    const user = await resolveUser(req);
    if (!user) return res.status(401).json({ error: 'Sign in required' });
    const permission = writePermissionFor(path);
    if (permission && !hasAccountPermission(user, permission)) {
      return res.status(403).json({ error: 'Permission denied', required_permission: permission });
    }
    if (!req.accountUser) req.accountUser = user;
    return next();
  };
}
