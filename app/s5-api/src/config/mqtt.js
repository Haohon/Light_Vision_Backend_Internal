// File: src/config/mqtt.js
// Description: MQTT client configuration and connection

import mqtt from 'mqtt';

const broker = process.env.MQTT_BROKER || 'localhost:1883';
// Accept values like "192.168.1.182:1883" or full URL "mqtt://192.168.1.182:1883"
const url = broker.startsWith('mqtt://') ? broker : `mqtt://${broker}`;
const testProcess = process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);

/*
 * Reconnecting with growing gaps, and logging only when something changes
 * (13 Nov 2026). The broker at this address has refused every attempt: the
 * client retried every second and wrote ~159 log lines a minute, ~230,000 a
 * day, all saying the same thing. It now waits 1 s, 2 s, 4 s ... up to 5
 * minutes between attempts, says why once, and reminds every 30 minutes.
 * Which broker it connects to is unchanged (see the note on publish below).
 */
const BASE_RECONNECT_MS = 1000;
const MAX_RECONNECT_MS = 5 * 60_000;
const REMINDER_MS = 30 * 60_000;

const client = mqtt.connect(url, {
  clientId: `s5-main-server-mqtt-${Math.random().toString(16).slice(2)}`,
  reconnectPeriod: testProcess ? 0 : BASE_RECONNECT_MS,
  connectTimeout: 30 * 1000,
  manualConnect: testProcess,
  // A QoS 0 message is never held back to be sent once a broker answers.
  queueQoSZero: false,
  // username: process.env.MQTT_USERNAME,
  // password: process.env.MQTT_PASSWORD,
});

let attempts = 0;
let lastError = '';
let lastReminderAt = 0;
let connectedOnce = false;

client.on('connect', () => {
  attempts = 0;
  lastError = '';
  connectedOnce = true;
  if (!testProcess) client.options.reconnectPeriod = BASE_RECONNECT_MS;
  console.log(`[MQTT] ✅ Connected to broker at ${url}`);
});

client.on('error', (err) => {
  const message = err?.message || String(err);
  const now = Date.now();
  if (message !== lastError) {
    lastError = message;
    lastReminderAt = now;
    console.error(
      `[MQTT] ❌ Connection error: ${message} (retrying with growing gaps, up to every ${MAX_RECONNECT_MS / 60_000} min)`,
    );
  } else if (now - lastReminderAt >= REMINDER_MS) {
    lastReminderAt = now;
    console.warn(`[MQTT] still not connected after ${attempts} attempts: ${message}`);
  }
});

client.on('reconnect', () => {
  attempts += 1;
  if (!testProcess) {
    client.options.reconnectPeriod = Math.min(
      MAX_RECONNECT_MS,
      BASE_RECONNECT_MS * 2 ** Math.min(attempts, 20),
    );
  }
});

client.on('close', () => {
  // Said once when an established connection drops; a refused attempt is
  // already reported by 'error'.
  if (connectedOnce && client.connected === false && attempts === 0) {
    console.log('[MQTT] 🔌 Connection closed');
  }
});

/*
 * A message is only sent while the broker is connected. Before, a command sent
 * while disconnected waited in memory, and the moment a broker finally
 * answered every waiting command -- however old -- would have gone out to the
 * field at once (FTD join responses, registrations, OTA updates). Refused now,
 * so the caller's own error path runs and nothing stale is ever delivered.
 */
const rawPublish = client.publish.bind(client);
client.publish = (topic, message, options, callback) => {
  let opts = options;
  let done = callback;
  if (typeof opts === 'function') {
    done = opts;
    opts = {};
  }
  if (!client.connected) {
    const error = new Error(`MQTT broker not connected: ${topic} not sent`);
    if (typeof done === 'function') process.nextTick(() => done(error));
    return client;
  }
  return rawPublish(topic, message, opts, done);
};

export default client;
