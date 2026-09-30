import sequelize from './src/config/db.js';
import { QueryTypes } from 'sequelize';

const recent = await sequelize.query(`
SELECT refresh_time::date as day, count(*) as c 
FROM selmos_heartbeats 
WHERE refresh_time >= '2026-07-01'
GROUP BY 1 
ORDER BY 1 DESC
`, { type: QueryTypes.SELECT });
console.log('Selmos heartbeats per day in July 2026:', recent);

process.exit(0);
