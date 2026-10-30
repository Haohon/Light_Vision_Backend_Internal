import { Op } from 'sequelize';
import AccountUser from '../models/AccountUser.js';
import {
  clearSessionCookie,
  createSessionToken,
  hashPassword,
  normalizeUsername,
  readSessionToken,
  sessionTokenFromRequest,
  setSessionCookie,
  validatePassword,
  validateUsername,
  verifyPassword,
} from '../utils/accountAuth.js';
import { revokeSession } from '../services/accountSessionRevocation.js';
import {
  ACCOUNT_PERMISSION_GROUPS,
  ACCOUNT_ROLES,
  hasAccountPermission,
  permissionsForRole,
  publicRoleDefinitions,
} from '../config/accountPermissions.js';

const USER_STATUSES = new Set(['active', 'invited', 'suspended']);
const PROFILE_FIELDS = ['display_name', 'title', 'department', 'phone'];
const USER_EDIT_FIELDS = [...PROFILE_FIELDS, 'email', 'role', 'status', 'permissions'];

const cleanText = (value, max = 254) =>
  String(value ?? '')
    .trim()
    .slice(0, max);

function serializeUser(user) {
  const value = user?.toJSON ? user.toJSON() : user;
  const isInternalEmail = String(value?.email || '').endsWith('@account.local');
  if (!value) return null;
  return {
    id: value.id,
    username: value.username,
    email: isInternalEmail ? null : value.email,
    display_name: value.display_name,
    title: value.title,
    department: value.department,
    phone: value.phone,
    role: value.role,
    role_label: ACCOUNT_ROLES[value.role]?.label || value.role,
    status: value.status,
    permissions: Array.isArray(value.permissions) ? value.permissions : [],
    effective_permissions: permissionsForRole(value.role, value.permissions),
    preferences:
      value.preferences && typeof value.preferences === 'object' ? value.preferences : {},
    last_active_at: value.last_active_at,
    created_at: value.created_at,
    updated_at: value.updated_at,
  };
}

function validateRole(role) {
  return Object.prototype.hasOwnProperty.call(ACCOUNT_ROLES, role);
}

function userPayload(body = {}, fields = USER_EDIT_FIELDS) {
  const payload = {};
  fields.forEach((field) => {
    if (!Object.prototype.hasOwnProperty.call(body, field)) return;
    if (field === 'permissions') {
      payload.permissions = Array.isArray(body.permissions)
        ? [...new Set(body.permissions.map((item) => cleanText(item, 80)).filter(Boolean))]
        : [];
      return;
    }
    payload[field] = cleanText(body[field], field === 'email' ? 254 : 120);
  });
  if (payload.email) payload.email = payload.email.toLowerCase();
  return payload;
}

async function ensureAdminContinuity(target, changes) {
  const removingActiveAdmin =
    target.role === 'admin' &&
    target.status === 'active' &&
    ((changes.role && changes.role !== 'admin') || (changes.status && changes.status !== 'active'));
  if (!removingActiveAdmin) return;
  const activeAdmins = await AccountUser.count({ where: { role: 'admin', status: 'active' } });
  if (activeAdmins <= 1) {
    const error = new Error('At least one active administrator must remain');
    error.status = 409;
    throw error;
  }
}

const sessionPayload = (user) => ({
  user: serializeUser(user),
  can_manage_users: hasAccountPermission(user, 'users.manage'),
});

export async function register(req, res, next) {
  try {
    const username = normalizeUsername(req.body?.username);
    const password = req.body?.password;
    if (!validateUsername(username)) {
      return res.status(400).json({
        error:
          'Username must be 3–32 characters and use only letters, numbers, dots, dashes, or underscores',
      });
    }
    if (!validatePassword(password)) {
      return res.status(400).json({ error: 'Password must be between 8 and 128 characters' });
    }

    const user = await AccountUser.create({
      username,
      password_hash: hashPassword(password),
      email: `${username}@account.local`,
      display_name: username,
      role: 'viewer',
      status: 'active',
      permissions: [],
      preferences: {},
    });
    setSessionCookie(req, res, createSessionToken(user.id, user.role), user.role);
    return res.status(201).json(sessionPayload(user));
  } catch (error) {
    if (error?.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({ error: 'That username is already registered' });
    }
    if (error?.status) return res.status(error.status).json({ error: error.message });
    return next(error);
  }
}

export async function login(req, res, next) {
  try {
    const username = normalizeUsername(req.body?.username);
    const password = req.body?.password;
    const user = validateUsername(username)
      ? await AccountUser.findOne({ where: { username } })
      : null;
    if (!user || !validatePassword(password) || !verifyPassword(password, user.password_hash)) {
      return res.status(403).json({ error: 'Incorrect username or password' });
    }
    if (user.status !== 'active') {
      return res.status(403).json({ error: 'This account is not active' });
    }
    await user.update({ last_active_at: new Date() }, { silent: true });
    setSessionCookie(req, res, createSessionToken(user.id, user.role), user.role);
    return res.json(sessionPayload(user));
  } catch (error) {
    if (error?.status) return res.status(error.status).json({ error: error.message });
    return next(error);
  }
}

// Ends this session for good, not just in this browser: the token's id is
// revoked, so a copy of the cookie stops working too.
export async function logout(req, res) {
  const session = readSessionToken(sessionTokenFromRequest(req));
  if (session) {
    try {
      await revokeSession({ jti: session.jti, exp: session.exp, accountUserId: session.sub });
    } catch (error) {
      console.warn('[account] could not record a sign-out:', error?.message);
    }
  }
  clearSessionCookie(req, res);
  return res.status(204).end();
}

export async function getSession(req, res) {
  if (!req.accountUser) {
    return res.json({ user: null, can_manage_users: false });
  }
  try {
    await req.accountUser.update({ last_active_at: new Date() }, { silent: true });
  } catch (error) {
    // last_active_at is bookkeeping; a busy DB must not fail the session check.
    console.warn('[account] last_active_at update failed:', error?.message);
  }
  if (req.accountUser.role === 'control_room') {
    // Renewed on every check. The replaced token is NOT revoked: requests
    // already in flight still carry it, and failing them would surface as
    // sign-in errors on a 24/7 display. It simply runs to its own expiry.
    setSessionCookie(
      req,
      res,
      createSessionToken(req.accountUser.id, req.accountUser.role),
      req.accountUser.role,
    );
  }
  return res.json(sessionPayload(req.accountUser));
}

export async function getRoles(req, res) {
  return res.json({
    roles: publicRoleDefinitions(),
    permission_groups: ACCOUNT_PERMISSION_GROUPS,
  });
}

export async function updateProfile(req, res, next) {
  try {
    const changes = userPayload(req.body, PROFILE_FIELDS);
    const preferences =
      req.body?.preferences && typeof req.body.preferences === 'object'
        ? { ...(req.accountUser.preferences || {}), ...req.body.preferences }
        : req.accountUser.preferences;
    await req.accountUser.update({ ...changes, preferences });
    return res.json({ user: serializeUser(req.accountUser) });
  } catch (error) {
    return next(error);
  }
}

export async function listUsers(req, res, next) {
  try {
    const search = cleanText(req.query?.search || '', 100);
    const where = search
      ? {
          [Op.or]: [
            { display_name: { [Op.iLike]: `%${search}%` } },
            { email: { [Op.iLike]: `%${search}%` } },
            { department: { [Op.iLike]: `%${search}%` } },
          ],
        }
      : {};
    const users = await AccountUser.findAll({
      where,
      order: [
        ['display_name', 'ASC'],
        ['email', 'ASC'],
      ],
    });
    return res.json({ users: users.map(serializeUser), total: users.length });
  } catch (error) {
    return next(error);
  }
}

export async function createUser(req, res, next) {
  try {
    const payload = userPayload(req.body);
    if (!payload.display_name || !payload.email) {
      return res.status(400).json({ error: 'Display name and email are required' });
    }
    payload.role = payload.role || 'viewer';
    payload.status = payload.status || 'invited';
    if (!validateRole(payload.role)) return res.status(400).json({ error: 'Invalid role' });
    if (!USER_STATUSES.has(payload.status))
      return res.status(400).json({ error: 'Invalid status' });
    payload.created_by = req.accountUser.id;
    const user = await AccountUser.create(payload);
    return res.status(201).json({ user: serializeUser(user) });
  } catch (error) {
    if (error?.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }
    return next(error);
  }
}

export async function updateUser(req, res, next) {
  try {
    const user = await AccountUser.findByPk(req.params.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const changes = userPayload(req.body);
    if (changes.role && !validateRole(changes.role))
      return res.status(400).json({ error: 'Invalid role' });
    if (changes.status && !USER_STATUSES.has(changes.status))
      return res.status(400).json({ error: 'Invalid status' });
    await ensureAdminContinuity(user, changes);
    await user.update(changes);
    return res.json({ user: serializeUser(user) });
  } catch (error) {
    if (error?.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }
    if (error?.status) return res.status(error.status).json({ error: error.message });
    return next(error);
  }
}
