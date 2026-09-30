import sequelize from './src/config/db.js';
import { QueryTypes } from 'sequelize';
const count = await sequelize.query(`
SELECT count(*) as c FROM selmos_heartbeats
`, { type: QueryTypes.SELECT });
console.log('Selmos heartbeats count:', count);
process.exit(0);
