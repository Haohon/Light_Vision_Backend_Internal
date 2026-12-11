import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  ACCOUNT_PERMISSION_GROUPS,
  hasAccountPermission,
} from '../src/config/accountPermissions.js';
import { requireAnyAccountPermission } from '../src/middleware/accountAccess.js';

/*
 * User, 1 Dec 2026: the DBKL role can add a field report. Adding one -- with
 * the photos of what was found -- is fieldreports.create; closing, reviewing
 * or hiding a report stays incidents.manage.
 */

const user = (role) => ({ role, status: 'active', permissions: [] });
const readSource = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('DBKL, operators, managers and admins can add a report; viewers cannot', () => {
  for (const role of ['dbkl', 'operator', 'manager', 'admin']) {
    assert.equal(hasAccountPermission(user(role), 'fieldreports.create'), true, role);
  }
  for (const role of ['viewer', 'control_room']) {
    assert.equal(hasAccountPermission(user(role), 'fieldreports.create'), false, role);
  }
  // Adding is all DBKL gets: managing reports and incidents stays with operators.
  assert.equal(hasAccountPermission(user('dbkl'), 'incidents.manage'), false);
  assert.ok(
    ACCOUNT_PERMISSION_GROUPS.some((group) => group.permissions.includes('fieldreports.create')),
  );
});

test('only adding a report and its photos accept fieldreports.create', () => {
  const routes = readSource('src/routes/fieldReportRoutes.js');
  assert.match(
    routes,
    /const canAddReport = requireAnyAccountPermission\('incidents\.manage', 'fieldreports\.create'\);/,
  );
  assert.match(routes, /r\.post\('\/', canAddReport, createFieldReport\);/);
  assert.match(routes, /r\.post\('\/:id\/photos', canAddReport, addFieldReportPhoto\);/);
  for (const path of ['close', 'lifecycle', 'visibility']) {
    assert.match(
      routes,
      new RegExp(`'/:id/${path}',\\s*requireAccountPermission\\('incidents\\.manage'\\)`),
      path,
    );
  }
  // Repair and review photos go with closing and reviewing.
  assert.match(
    readSource('src/controllers/fieldReportController.js'),
    /kind !== 'report' && !hasAccountPermission\(req\.accountUser, 'incidents\.manage'\)/,
  );
});

test('the any-of guard lets either permission through and refuses the rest', () => {
  const guard = requireAnyAccountPermission('incidents.manage', 'fieldreports.create');
  const run = (role) => {
    let status = 200;
    let passed = false;
    guard(
      { accountUser: role ? user(role) : null },
      {
        status(code) {
          status = code;
          return { json: () => null };
        },
      },
      () => {
        passed = true;
      },
    );
    return passed ? 200 : status;
  };
  assert.equal(run('dbkl'), 200);
  assert.equal(run('operator'), 200);
  assert.equal(run('viewer'), 403);
  assert.equal(run(null), 403);
});
