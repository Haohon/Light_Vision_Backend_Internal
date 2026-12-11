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
      'map.diagnostics',
      'statistics.view',
      'assets.view',
      'assets.manage',
      'maintenance.view',
      'maintenance.manage',
      'schedules.view',
      'schedules.manage',
      'incidents.view',
      'incidents.manage',
      'fieldreports.create',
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
      'map.diagnostics',
      'statistics.view',
      'assets.view',
      'maintenance.view',
      'maintenance.manage',
      'schedules.view',
      'incidents.view',
      'incidents.manage',
      'fieldreports.create',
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
      'map.diagnostics',
      'statistics.view',
      'assets.view',
      'maintenance.view',
      'incidents.view',
      'reports.view',
      'account.view',
    ],
  },
  // DBKL's own staff: the live map as the public sees the service -- lanterns
  // ON, OFF and the dispatchable issues (Site issue, Lantern fault, Day
  // burner). Without map.diagnostics the map treats controller and sensor
  // diagnostics (R05/R06/R07/R16/R17/R19/R20) as normal lanterns and shows no warnings
  // (R10): see hideDiagnosticsOnPoint in analyticsController.js.
  dbkl: {
    id: 'dbkl',
    label: 'DBKL',
    description:
      'Monitoring and reporting, and can add field reports. The live map shows every issue; statuses not yet confirmed by a heartbeat are not ringed.',
    // Read-only, like viewer, minus Schedules (2026-10-01, at the user's
    // request). map.diagnostics since 26 Oct (user: DBKL sees all issues).
    // fieldreports.create since 1 Dec 2026 (user: DBKL can add a field
    // report); closing, reviewing or hiding one still needs incidents.manage.
    permissions: [
      'map.view',
      'map.diagnostics',
      'fieldreports.create',
      'statistics.view',
      'assets.view',
      'maintenance.view',
      'incidents.view',
      'reports.view',
      'account.view',
      'account.edit',
    ],
  },
  viewer: {
    id: 'viewer',
    label: 'Viewer',
    description: 'Read-only monitoring and reporting access.',
    permissions: [
      'map.view',
      'map.diagnostics',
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
  // map.diagnostics: see controller/sensor diagnostics and warnings on the
  // live map. Every role has it except DBKL.
  // fieldreports.create: add a field report from a lantern's Field report tab
  // (and its photos). Closing, reviewing or hiding one is incidents.manage.
  { module: 'Live Map', permissions: ['map.view', 'map.diagnostics', 'fieldreports.create'] },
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
  return [
    ...new Set([
      ...roleDefinition.permissions,
      ...(Array.isArray(additionalPermissions) ? additionalPermissions : []),
    ]),
  ];
}

export function hasAccountPermission(user, permission) {
  if (!user || String(user.status || '').toLowerCase() !== 'active') return false;
  const permissions = permissionsForRole(user.role, user.permissions);
  return permissions.includes('*') || permissions.includes(permission);
}

export function publicRoleDefinitions() {
  return Object.values(ACCOUNT_ROLES).map((role) => ({ ...role }));
}

// Whether the live map should show controller/sensor diagnostics and warnings
// to this account. No account (the warm cron, a scripted call) keeps the full
// view, which is what every cache below was built for.
export function seesMapDiagnostics(user) {
  if (!user) return true;
  return hasAccountPermission(user, 'map.diagnostics');
}
