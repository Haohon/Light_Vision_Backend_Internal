import AccountUser from '../models/AccountUser.js';
import { hasAccountPermission } from '../config/accountPermissions.js';
import { readSessionToken, sessionTokenFromRequest } from '../utils/accountAuth.js';
import { isSessionRevoked } from '../services/accountSessionRevocation.js';

async function accountUserFromRequest(req) {
  const session = readSessionToken(sessionTokenFromRequest(req));
  if (!session) return null;
  // Signed out before it expired (see accountSessionRevocation).
  if (await isSessionRevoked(session.jti)) return null;
  const accountUser = await AccountUser.findByPk(session.sub);
  if (session.mode === 'continuous' && accountUser?.role !== 'control_room') return null;
  return accountUser?.status === 'active' ? accountUser : null;
}

// The signed-in account if there is one, else null -- never an error. For
// routes that serve everyone but tailor the answer to the account.
export async function optionalAccountUser(req) {
  try {
    return await accountUserFromRequest(req);
  } catch {
    return null;
  }
}

export async function resolveAccountSession(req, res, next) {
  try {
    req.accountUser = await accountUserFromRequest(req);
    return next();
  } catch (error) {
    if (error?.status) return res.status(error.status).json({ error: error.message });
    return next(error);
  }
}

export async function resolveAccountUser(req, res, next) {
  try {
    req.accountUser = await accountUserFromRequest(req);
    if (!req.accountUser) return res.status(403).json({ error: 'Authentication required' });
    return next();
  } catch (error) {
    if (error?.status) return res.status(error.status).json({ error: error.message });
    return next(error);
  }
}

// Passes when the account holds any one of `permissions`.
export function requireAnyAccountPermission(...permissions) {
  return (req, res, next) => {
    if (!permissions.some((permission) => hasAccountPermission(req.accountUser, permission))) {
      return res.status(403).json({
        error: 'Permission denied',
        required_permission: permissions.join(' or '),
      });
    }
    return next();
  };
}

export function requireAccountPermission(permission) {
  return (req, res, next) => {
    if (!hasAccountPermission(req.accountUser, permission)) {
      return res.status(403).json({
        error: 'Permission denied',
        required_permission: permission,
      });
    }
    return next();
  };
}
