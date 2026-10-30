import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// The night figures (nightOperationDailyService) and the night replay
// (nightOperationV2ReplayService) time legacy heartbeat rows by created_at.
// On 18-19 Oct the consumer ran 1-3 h behind and stamped rows with its own
// clock: readings crossed the 19:00/07:00 boundaries, and Kafka redeliveries
// after a restart became second rows at new times (0148's 07:03 E2 twice).
const consumer = readFileSync(
  new URL('../src/services/canonicalHeartbeatConsumer.js', import.meta.url),
  'utf8',
);
const model = readFileSync(new URL('../src/models/Heartbeat.js', import.meta.url), 'utf8');

test("legacy heartbeat rows are dated by the reading's arrival in Kafka", () => {
  assert.match(
    consumer,
    /saveHeartbeat\(\{ \.\.\.payload, created_at: arrivalOf\(normalized, receivedAt\) \}\)/,
  );
  assert.match(model, /created_at: data\.created_at \|\|/);
});

test('the socket payload carries no created_at for the client to spread onto device rows', () => {
  const payload = consumer.slice(
    consumer.indexOf('const payload = {'),
    consumer.indexOf('};', consumer.indexOf('const payload = {')),
  );
  assert.ok(!payload.includes('created_at'));
});
