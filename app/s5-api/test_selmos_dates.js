import sequelize from './src/config/db.js';
import { QueryTypes } from 'sequelize';

const dates = await sequelize.query(`
SELECT min(refresh_time) as min_t, max(refresh_time) as max_t FROM selmos_heartbeats
`, { type: QueryTypes.SELECT });
console.log('Selmos heartbeat date range:', dates);

process.exit(0);
