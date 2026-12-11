import { generateNightOperationDaily } from './src/services/nightOperationDailyService.js';
import sequelize from './src/config/db.js';

generateNightOperationDaily({ operationDate: '2026-07-13' }).then((result) => {
  console.log('Result:', result);
  process.exit(0);
}).catch(err => {
  console.error('Error generating:', err);
  process.exit(1);
});
