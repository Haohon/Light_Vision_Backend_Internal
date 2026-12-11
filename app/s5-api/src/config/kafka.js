// src/config/kafka.js
import { Kafka } from 'kafkajs';

const kafka = new Kafka({
  clientId: 's5-main-server',
  brokers: [process.env.KAFKA_BROKER],
});

console.log('Kafka configured');
export default kafka;
