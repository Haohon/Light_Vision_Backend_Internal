
// File: src/config/mqtt.js
// Description: MQTT client configuration and connection

import mqtt from 'mqtt';

const broker = process.env.MQTT_BROKER || 'localhost:1883';
// Accept values like "192.168.1.182:1883" or full URL "mqtt://192.168.1.182:1883"
const url = broker.startsWith('mqtt://') ? broker : `mqtt://${broker}`;
const testProcess = process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);

const client = mqtt.connect(url, {
  clientId: `s5-main-server-mqtt-${Math.random().toString(16).slice(2)}`,
  reconnectPeriod: testProcess ? 0 : 1000,
  connectTimeout: 30 * 1000,
  manualConnect: testProcess,
  // username: process.env.MQTT_USERNAME,
  // password: process.env.MQTT_PASSWORD,
});

client.on('connect', () => {
  console.log(`[MQTT] ✅ Connected to broker at ${url}`);
});

client.on('error', (err) => {
  console.error('[MQTT] ❌ Connection error:', err.message);
});

client.on('reconnect', () => {
  console.log('[MQTT] 🔄 Attempting reconnection...');
});

client.on('close', () => {
  console.log('[MQTT] 🔌 Connection closed');
});

export default client;
