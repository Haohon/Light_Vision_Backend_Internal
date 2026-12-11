import sequelize from './src/config/db.js';
import { QueryTypes } from 'sequelize';
const statuses = await sequelize.query(`
SELECT status, secondary_status, count(*) as c 
FROM selmos_heartbeats 
GROUP BY 1, 2 
ORDER BY 3 DESC
`, { type: QueryTypes.SELECT });
console.log('Statuses:', statuses);
process.exit(0);
