/*
 * Renumber stored history between V2 and the workbook (user, 21 Oct 2026):
 * the workbook's R17 is control stuck OFF and its R18 control stuck ON, the
 * reverse of V2. Swaps every stored R17 <-> R18, so it is its own inverse --
 * run it again to go back. Run it only while s5-api is stopped: nothing may
 * write a rule id in either numbering meanwhile.
 *
 *   node swapR17R18.js           counts what would change
 *   node swapR17R18.js --apply   swaps, one transaction per table
 *
 * Not touched: streetlight_rule_events.evidence (the V2 decision as it was
 * made, engine version included), and night rule counts where R17 and R18
 * are equal (swapping changes nothing there).
 */
import sequelize from './src/config/db.js';

const APPLY = process.argv.includes('--apply');
const swapCase = (column) => `CASE ${column} WHEN 'R17' THEN 'R18' WHEN 'R18' THEN 'R17' ELSE ${column} END`;
// The two ids as whole JSON string values, through a placeholder.
const swapJsonText = (column) => `replace(replace(replace(${column}::text, '"R17"', '"R1~"'), '"R18"', '"R17"'), '"R1~"', '"R18"')::jsonb`;

const steps = [
  {
    table: 'streetlight_rule_events',
    count: "SELECT count(*)::int AS n FROM streetlight_rule_events WHERE rule_id IN ('R17', 'R18')",
    update: [`UPDATE streetlight_rule_events SET rule_id = ${swapCase('rule_id')} WHERE rule_id IN ('R17', 'R18')`],
  },
  {
    table: 'streetlight_rule_states',
    count: `SELECT count(*)::int AS n FROM streetlight_rule_states
      WHERE active_rule_id IN ('R17', 'R18') OR candidate_rule_id IN ('R17', 'R18') OR latest_decision::text ~ '"R1[78]"'`,
    update: [`UPDATE streetlight_rule_states SET
        active_rule_id = ${swapCase('active_rule_id')},
        candidate_rule_id = ${swapCase('candidate_rule_id')},
        latest_decision = ${swapJsonText('latest_decision')}
      WHERE active_rule_id IN ('R17', 'R18') OR candidate_rule_id IN ('R17', 'R18') OR latest_decision::text ~ '"R1[78]"'`],
  },
  {
    table: 'lantern_states',
    count: "SELECT count(*)::int AS n FROM lantern_states WHERE health_rule_id IN ('R17', 'R18')",
    update: [`UPDATE lantern_states SET health_rule_id = ${swapCase('health_rule_id')} WHERE health_rule_id IN ('R17', 'R18')`],
  },
  {
    table: 'lantern_state_transitions',
    count: "SELECT count(*)::int AS n FROM lantern_state_transitions WHERE rule_id IN ('R17', 'R18')",
    update: [`UPDATE lantern_state_transitions SET rule_id = ${swapCase('rule_id')} WHERE rule_id IN ('R17', 'R18')`],
  },
  {
    table: 'maintenance_tickets',
    count: "SELECT count(*)::int AS n FROM maintenance_tickets WHERE rule_id IN ('R17', 'R18')",
    update: [
      "UPDATE maintenance_tickets SET rule_id = 'R1~' WHERE rule_id = 'R17'",
      "UPDATE maintenance_tickets SET rule_id = 'R17' WHERE rule_id = 'R18'",
      "UPDATE maintenance_tickets SET rule_id = 'R18' WHERE rule_id = 'R1~'",
    ],
  },
  {
    table: 'device_alerts',
    count: "SELECT count(*)::int AS n FROM device_alerts WHERE event_code IN ('R17', 'R18') OR alert_key ~ ':R1[78]$'",
    // alert_key is unique and ends in the rule id: through a placeholder.
    update: [
      "UPDATE device_alerts SET alert_key = regexp_replace(alert_key, ':R17$', ':R1~') WHERE alert_key ~ ':R17$'",
      "UPDATE device_alerts SET alert_key = regexp_replace(alert_key, ':R18$', ':R17') WHERE alert_key ~ ':R18$'",
      "UPDATE device_alerts SET alert_key = regexp_replace(alert_key, ':R1~$', ':R18') WHERE alert_key ~ ':R1~$'",
      `UPDATE device_alerts SET event_code = ${swapCase('event_code')} WHERE event_code IN ('R17', 'R18')`,
    ],
  },
  {
    table: 'night_operation_lantern_daily',
    count: `SELECT count(*)::int AS n FROM night_operation_lantern_daily
      WHERE active_rule_id IN ('R17', 'R18') OR candidate_rule_id IN ('R17', 'R18') OR night_outcome_rule_id IN ('R17', 'R18')
         OR coalesce((rule_counts->>'R17')::int, 0) <> coalesce((rule_counts->>'R18')::int, 0)
         OR coalesce((candidate_rule_counts->>'R17')::int, 0) <> coalesce((candidate_rule_counts->>'R18')::int, 0)`,
    update: [
      `UPDATE night_operation_lantern_daily SET
          active_rule_id = ${swapCase('active_rule_id')},
          candidate_rule_id = ${swapCase('candidate_rule_id')},
          night_outcome_rule_id = ${swapCase('night_outcome_rule_id')}
        WHERE active_rule_id IN ('R17', 'R18') OR candidate_rule_id IN ('R17', 'R18') OR night_outcome_rule_id IN ('R17', 'R18')`,
      `UPDATE night_operation_lantern_daily SET
          rule_counts = rule_counts || jsonb_build_object('R17', rule_counts->'R18', 'R18', rule_counts->'R17')
        WHERE rule_counts ? 'R17' AND rule_counts ? 'R18'
          AND coalesce((rule_counts->>'R17')::int, 0) <> coalesce((rule_counts->>'R18')::int, 0)`,
      `UPDATE night_operation_lantern_daily SET
          candidate_rule_counts = candidate_rule_counts || jsonb_build_object('R17', candidate_rule_counts->'R18', 'R18', candidate_rule_counts->'R17')
        WHERE candidate_rule_counts ? 'R17' AND candidate_rule_counts ? 'R18'
          AND coalesce((candidate_rule_counts->>'R17')::int, 0) <> coalesce((candidate_rule_counts->>'R18')::int, 0)`,
    ],
  },
];

for (const step of steps) {
  const [{ n }] = await sequelize.query(step.count, { type: sequelize.QueryTypes.SELECT });
  console.log(`${step.table}: ${n} row(s)${APPLY ? '' : ' would change'}`);
  if (!APPLY || !n) continue;
  const started = Date.now();
  // One transaction per table: a failure leaves that table as it was, so
  // the script can be run again without swapping anything twice.
  await sequelize.transaction(async (transaction) => {
    for (const sql of step.update) await sequelize.query(sql, { transaction });
  });
  console.log(`  swapped in ${Date.now() - started} ms`);
}
await sequelize.close();
