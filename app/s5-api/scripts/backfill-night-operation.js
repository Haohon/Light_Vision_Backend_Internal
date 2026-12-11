import sequelize from '../src/config/db.js';
import {
  addDaysToMalaysiaDate,
  generateNightOperationDailyForDate,
  nightWindowForOperationDate,
  resolveOperationDate,
} from '../src/services/nightOperationDailyService.js';
import { replayNightOperationV2ForDate } from '../src/services/nightOperationV2ReplayService.js';

function argument(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
}

function dateRange(from, to) {
  const dates = [];
  let cursor = from;
  while (cursor <= to && dates.length < 91) {
    dates.push(cursor);
    cursor = addDaysToMalaysiaDate(cursor, 1);
  }
  if (cursor <= to) throw new Error('Backfill is limited to 90 operation nights per run');
  return dates;
}

async function main() {
  const singleDate = argument('date');
  const from = singleDate || argument('from');
  const to = singleDate || argument('to');
  if (!validDate(from) || !validDate(to) || from > to) {
    throw new Error('Use --date YYYY-MM-DD or --from YYYY-MM-DD --to YYYY-MM-DD');
  }
  const apply = hasFlag('apply');
  const dates = dateRange(resolveOperationDate(from), resolveOperationDate(to));
  console.log(
    `${apply ? 'Applying' : 'Previewing'} Rule Engine V2 for ${dates.length} operation night(s)`,
  );

  for (const operationDate of dates) {
    let result;
    if (apply) {
      result = await generateNightOperationDailyForDate(operationDate);
    } else {
      const window = nightWindowForOperationDate(operationDate);
      result = await replayNightOperationV2ForDate(operationDate, {
        from: window.from,
        to: window.to,
        persist: false,
      });
    }
    console.log(JSON.stringify({ operation_date: operationDate, ...result }));
  }
}

main()
  .catch((error) => {
    console.error(error.stack || error.message || error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await sequelize.close();
  });
