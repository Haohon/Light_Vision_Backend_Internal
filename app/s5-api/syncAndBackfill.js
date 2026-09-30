import sequelize from './src/config/db.js';
import * as models from './src/models/index.js';
import { generateNightOperationDaily } from './src/services/nightOperationDailyService.js';

async function main() {
  try {
    console.log('Syncing all models...');
    // Schema changes are handled by migrations. Sequelize's alter mode can
    // recreate equivalent unique constraints on repeated runs in PostgreSQL.
    await sequelize.sync();
    console.log('Models synced successfully.');

    const dates = [
      '2026-07-15',
      '2026-07-14',
      '2026-07-13',
      '2026-07-12',
      '2026-07-11',
      '2026-07-10',
      '2026-07-09',
      '2026-07-08',
      '2026-07-07',
    ];
    for (const operationDate of dates) {
      console.log(`Generating for ${operationDate}...`);
      try {
        const result = await generateNightOperationDaily({ operationDate });
        console.log(`Result for ${operationDate}: ${result.total_upserted} upserted`);
      } catch (e) {
        console.error(`Error for ${operationDate}:`, e.message);
      }
    }
  } catch (err) {
    console.error('Error:', err);
  } finally {
    process.exit(0);
  }
}

main();
