// src/config/ingestionKafka.js
//
// Second Kafka client, pointed at the light-vision-iot-ingestion broker.
//
// This is deliberately NOT config/kafka.js. That client talks to the S5-owned
// broker (KAFKA_BROKER) that carries the legacy `heartbeat` / `kwh_report` /
// `findme` topics we both produce to and consume from. The ingestion broker is
// owned by another service and we are a read-only downstream consumer of its
// canonical topics, so it gets its own client id, its own brokers list and its
// own connection lifecycle. One broker being down must never take the other's
// topics with it.
import { Kafka, logLevel } from 'kafkajs';

const brokers = String(
  process.env.KAFKA_INGESTION_BROKER || 'lightvision-kafka:29092'
)
  .split(',')
  .map((broker) => broker.trim())
  .filter(Boolean);

const ingestionKafka = new Kafka({
  clientId: process.env.KAFKA_INGESTION_CLIENT_ID || 's5-api-ingestion',
  brokers,
  logLevel: logLevel.WARN,
  // The ingestion stack restarts independently of ours. Retry long enough to
  // ride out a broker rollout instead of leaving the consumer dead until the
  // next API deploy.
  retry: { initialRetryTime: 1000, retries: 10 },
});

console.log(`[ingestion-kafka] configured for ${brokers.join(',')}`);

export default ingestionKafka;
