import sequelize from './src/config/db.js';
import { QueryTypes } from 'sequelize';
const res = await sequelize.query(`SELECT node_class, sum(lantern_fault) as faults FROM night_operation_daily_nodes GROUP BY 1`, { type: QueryTypes.SELECT });
console.log(res);
process.exit(0);
