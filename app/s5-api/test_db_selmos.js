import sequelize from './src/config/db.js';
import { QueryTypes } from 'sequelize';
const res = await sequelize.query(`
SELECT sum(fault_incident_count) as faults, sum(power_loss_incident_count) as pc, sum(blackout_incident_count) as bo
FROM night_operation_lantern_daily
WHERE node_class = 'selmos'
`, { type: QueryTypes.SELECT });
console.log('Totals:', res);

const count = await sequelize.query(`
SELECT count(*) as c
FROM night_operation_lantern_daily
WHERE node_class = 'selmos'
`, { type: QueryTypes.SELECT });
console.log('Selmos row count:', count);
process.exit(0);
