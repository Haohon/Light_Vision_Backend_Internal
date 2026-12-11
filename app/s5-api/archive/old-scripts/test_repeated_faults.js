import sequelize from './src/config/db.js';
import { QueryTypes } from 'sequelize';
import { isSelmosMergeEnabled } from './src/services/selmosService.js';

function normalizeText(value) {
  return String(value || '').trim().toUpperCase();
}

function cleanParliamentName(val) {
  if (!val) return 'Unknown';
  let str = String(val).trim();
  str = str.replace(/^P\.?\s*\d+\s*/i, '').replace(/^PARLIMEN\s+/i, '').trim();
  if (!str) return 'Unknown';
  return str.replace(/\w\S*/g, (txt) => txt.charAt(0).toUpperCase() + txt.slice(1).toLowerCase());
}

const now = new Date();
const from = new Date(now.getTime() - 7 * 86400 * 1000);
const to = now;

const selmosRows = await sequelize.query(`
  SELECT 
    s.node_id AS identity_key, 
    s.lantern_id, 
    s.node_id AS eui64, 
    s.node_id, 
    s.street_code AS group_id, 
    s.parliament AS parlimen, 
    h.refresh_time AS operation_date,
    lower(h.secondary_status) as selmos_fault
  FROM selmos_heartbeats h
  JOIN selmos_node_statuses s ON s.node_id = h.node_id
  WHERE h.refresh_time >= :from
    AND h.refresh_time <= :to
    AND lower(h.secondary_status) IN ('fault', 'cut')
`, {
  replacements: { from, to },
  type: QueryTypes.SELECT
});

console.log('Selmos Fault Rows fetched:', selmosRows.length);

const zoneCounts = {};
for (const row of selmosRows) {
  const z = cleanParliamentName(row.parlimen);
  zoneCounts[z] = (zoneCounts[z] || 0) + 1;
}
console.log('Selmos Faults by Zone:', zoneCounts);

process.exit(0);
