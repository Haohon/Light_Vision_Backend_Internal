export const ACCOUNT_ROLES = {
  admin: {
    id: 'admin',
    label: 'Administrator',
    description: 'Full system and user-administration access.',
    permissions: ['*'],
  },
  manager: {
    id: 'manager',
    label: 'Manager',
    description: 'Operational oversight with configuration and reporting access.',
    permissions: [
      'map.view',
      'statistics.view',
      'assets.view',
      'assets.manage',
      'maintenance.view',
      'maintenance.manage',
      'schedules.view',
      'schedules.manage',
      'incidents.view',
      'incidents.manage',
      'reports.view',
      'reports.export',
      'account.view',
      'account.edit',
    ],
  },
  operator: {
    id: 'operator',
    label: 'Operator',
    description: 'Day-to-day monitoring and incident response access.',
    permissions: [
      'map.view',
      'statistics.view',
      'assets.view',
      'maintenance.view',
      'maintenance.manage',
      'schedules.view',
      'incidents.view',
      'incidents.manage',
      'reports.view',
      'account.view',
      'account.edit',
    ],
  },
  control_room: {
    id: 'control_room',
    label: 'Control Room Display',
    description: 'Read-only 24/7 monitoring with a continuously renewed display session.',
    session_policy: 'continuous',
    permissions: [
      'map.view',
      'statistics.view',
      'assets.view',
      'maintenance.view',
      'incidents.view',
      'reports.view',
      'account.view',
    ],
  },
  viewer: {
    id: 'viewer',
    label: 'Viewer',
    description: 'Read-only monitoring and reporting access.',
    permissions: [
      'map.view',
      'statistics.view',
      'assets.view',
      'maintenance.view',
      'incidents.view',
      'reports.view',
      'account.view',
      'account.edit',
    ],
  },
};

export const ACCOUNT_PERMISSION_GROUPS = [
  { module: 'Live Map', permissions: ['map.view'] },
  { module: 'Statistics', permissions: ['statistics.view'] },
  { module: 'Assets', permissions: ['assets.view', 'assets.manage'] },
  { module: 'Maintenance', permissions: ['maintenance.view', 'maintenance.manage'] },
  { module: 'Schedules', permissions: ['schedules.view', 'schedules.manage'] },
  { module: 'Incidents', permissions: ['incidents.view', 'incidents.manage'] },
  { module: 'Reports', permissions: ['reports.view', 'reports.export'] },
  { module: 'Account', permissions: ['account.view', 'account.edit', 'users.manage'] },
];

export function permissionsForRole(role = 'viewer', additionalPermissions = []) {
  const roleDefinition = ACCOUNT_ROLES[String(role || '').toLowerCase()] || ACCOUNT_ROLES.viewer;
  if (roleDefinition.permissions.includes('*')) return ['*'];
  return [...new Set([...roleDefinition.permissions, ...(Array.isArray(additionalPermissions) ? additionalPermissions : [])])];
}

export function hasAccountPermission(user, permission) {
  if (!user || String(user.status || '').toLowerCase() !== 'active') return false;
  const permissions = permissionsForRole(user.role, user.permissions);
  return permissions.includes('*') || permissions.includes(permission);
}

export function publicRoleDefinitions() {
  return Object.values(ACCOUNT_ROLES).map((role) => ({ ...role }));
}
