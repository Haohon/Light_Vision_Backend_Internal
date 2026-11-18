/*
 * Issues an operator adds by hand from a field report (user rule 6 Nov 2026).
 *
 * Every fault the system detects on a node is counted as a Lantern fault
 * ("all blame to lantern fault"), so the Node fault row is fed only by these
 * reports: an operator opens a lantern's Field report tab and picks the issue
 * the crew found. Every row of the right panel's Device faults and Site issues
 * sections can be added this way, one lantern per report, and the report
 * counts in its row -- on the live map, Historical and Statistics -- until
 * an operator closes it (repaired, or the wrong lantern).
 *
 * Unlike the Asset conditions types (project, accident, node_issue,
 * decommissioned) an issue report does not take the lantern out of service:
 * it keeps its own ON / OFF and is drawn as usual. On its section the report
 * wins over what the system detected, so a lantern is still counted once per
 * section.
 */
export const FIELD_ISSUE_TYPES = Object.freeze({
  lantern_fault: Object.freeze({ section: 'device', row: 'LANTERN' }),
  node_fault: Object.freeze({ section: 'device', row: 'NODE' }),
  node_degraded: Object.freeze({ section: 'device', row: 'NODE_DEGRADED' }),
  group_power_loss: Object.freeze({ section: 'site', row: 'GROUP_POWER_LOSS' }),
  supply_loss: Object.freeze({ section: 'site', row: 'POWER_LOSS' }),
  late_power_on: Object.freeze({ section: 'site', row: 'LATE_POWER_ON' }),
  under_voltage: Object.freeze({ section: 'site', row: 'UNDER_VOLTAGE' }),
  over_voltage: Object.freeze({ section: 'site', row: 'OVER_VOLTAGE' }),
});

// The Asset conditions types: the lantern is out of service while open.
export const LIFECYCLE_REPORT_TYPES = Object.freeze([
  'project',
  'accident',
  'node_issue',
  'decommissioned',
]);

/*
 * "Newly installed" (user, 16 Nov 2026: "please add Newly Installed option for
 * Field Report. Faulty lantern replaced on 8/11/2026 2:01am"): records that the
 * lantern was installed or replaced at a given time. It is saved closed, the
 * way the lifecycle review's "Replace asset" is (status 'replaced', closed at
 * the installation time), so the lantern is Newly Installed from then for the
 * highlight period (Settings > Asset conditions), stays in service with its
 * faults still counted, and never blocks another report on the same lantern.
 */
export const INSTALLATION_REPORT_TYPE = 'newly_installed';

export const isFieldIssueType = (type) =>
  Object.prototype.hasOwnProperty.call(FIELD_ISSUE_TYPES, String(type || ''));

// { section, row } for an issue type, else null.
export const fieldIssueOf = (type) => (isFieldIssueType(type) ? FIELD_ISSUE_TYPES[type] : null);
