import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../src/config/db.js';

import { isKafkaHeard, noteKafkaHeard } from '../src/services/kafkaHeardNodes.js';

after(async () => {
  await sequelize.close().catch(() => {});
});

/*
 * The drawer's newest-Kafka-reading lookup is answered from memory for a
 * lantern the gateway feed never carried (7CBF: SELMOS only, last heard
 * 10 Aug), so its months of SELMOS rows are never read to find nothing.
 */
test('a lantern the consumer has heard is known by any spelling of its id', async () => {
  noteKafkaHeard('d1d1', null, '');
  assert.equal(await isKafkaHeard(['D1D1']), true);
  assert.equal(await isKafkaHeard(['0xD1D1']), true);
  assert.equal(await isKafkaHeard(['7CBF', 'SP-2149-01']), false);
  assert.equal(await isKafkaHeard([]), false);
});
