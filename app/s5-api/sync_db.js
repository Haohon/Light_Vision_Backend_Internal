import sequelize from './src/config/db.js';
import './src/models/index.js';

// Keep this helper non-destructive. Apply schema changes through migrations;
// repeated alter syncs can generate duplicate PostgreSQL constraints/indexes.
sequelize.sync().then(() => {
  console.log('Synced successfully!');
  process.exit(0);
}).catch(err => {
  console.error('Error syncing:', err);
  process.exit(1);
});
