import sequelize from './src/config/db.js';
import { QueryTypes } from 'sequelize';

const parliaments = await sequelize.query(`
SELECT parliament, count(*) as count
FROM selmos_node_statuses
GROUP BY 1
ORDER BY 2 DESC
`, { type: QueryTypes.SELECT });
console.log('Selmos Parliaments in DB:', parliaments);

const heartbeatFaultsByParliament = await sequelize.query(`
SELECT s.parliament, count(*) as fault_count
FROM selmos_heartbeats h
JOIN selmos_node_statuses s ON s.node_id = h.node_id
WHERE lower(h.secondary_status) IN ('fault', 'cut')
GROUP BY 1
ORDER BY 2 DESC
`, { type: QueryTypes.SELECT });
console.log('Faults by Parliament in selmos_heartbeats:', heartbeatFaultsByParliament);

process.exit(0);
