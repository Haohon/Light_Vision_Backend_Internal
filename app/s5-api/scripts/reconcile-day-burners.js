import sequelize from '../src/config/db.js';
import { reconcileActiveDayBurners } from '../src/services/streetlightDayBurnerReconciliationService.js';

function argument(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

async function main() {
  const identityKeys = String(argument('identity') || '')
    .split(',')
    .map((value) => value.trim().toUpperCase())
    .filter(Boolean);
  const rawLimit = Number(argument('limit'));
  const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? rawLimit : null;
  const result = await reconcileActiveDayBurners({
    apply: hasFlag('apply'),
    identityKeys,
    limit,
  });
  console.log(JSON.stringify(result, null, 2));
}

main()
  .catch((error) => {
    console.error(error.stack || error.message || error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await sequelize.close();
  });
