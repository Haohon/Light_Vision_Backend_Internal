import sequelize from './src/config/db.js';
import { QueryTypes } from 'sequelize';
const res = await sequelize.query(`
SELECT column_name 
FROM information_schema.columns 
WHERE table_name = 'night_operation_lantern_daily'`, 
{ type: QueryTypes.SELECT });
console.log(res.map(r => r.column_name));
process.exit(0);
