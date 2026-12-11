import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

/*
 * 8 Dec 2026, user: "Clear out the dead code, the test endpoint and the
 * duplicate loggers" and "Split the giant files bit by bit, starting with
 * mqttHandler.js, one file per message type".
 */
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const exists = (path) => existsSync(new URL(`../${path}`, import.meta.url));

const MESSAGE_FILES = {
  "'mainserver/otbr_status/'": ['otbrStatus', 'handleOtbrStatusMessage'],
  "'mainserver/otbr_heartbeat/'": ['otbrHeartbeat', 'handleOtbrHeartbeat'],
  "'/heartbeat/'": ['otbrSelfHeartbeat', 'handleOtbrSelfHeartbeat'],
  "'/snode/heartbeat/'": ['deviceHeartbeat', 'handleDeviceHeartbeat'],
  "'/ftd_join_request'": ['ftdJoinRequest', 'handleNodeOtbrFtdJoinRequest'],
  "'/kwh_report/'": ['nodeOtbrKwhReport', 'handleNodeOtbrKwhReport'],
  "'/snode/kwh_report/'": ['snodeKwhReport', 'handleSnodeKwhReport'],
  "'/snode/tilt_alarm/'": ['tiltAlarm', 'handleSnodeTiltAlarm'],
  "'/snode/location_register/'": ['locationRegister', 'handleSnodeLocationRegister'],
  "'mainserver/ftd_response/'": ['ftdRegistrationResponse', 'handleFtdRegistrationResponse'],
  "'mainserver/ftd_delete_response/'": ['ftdDeleteResponse', 'handleFtdDeleteResponse'],
  "'mainserver/commission_status/'": ['commissionStatus', 'handleCommissionStatus'],
};

test('mqtt split: each message type is handled in its own file', () => {
  const entry = read('src/services/mqttHandler.js');
  for (const [topic, [file, handler]] of Object.entries(MESSAGE_FILES)) {
    assert.ok(entry.includes(topic), `mqttHandler.js still routes ${topic}`);
    assert.match(
      entry,
      new RegExp(`import \\{ ${handler} \\} from './mqtt/${file}\\.js';`),
      `${handler} comes from mqtt/${file}.js`,
    );
    assert.match(
      read(`src/services/mqtt/${file}.js`),
      new RegExp(`export async function ${handler}\\(`),
      `mqtt/${file}.js defines ${handler}`,
    );
  }
});

test('mqtt split: no giant file is left behind', () => {
  assert.ok(
    read('src/services/mqttHandler.js').split('\n').length < 300,
    'mqttHandler.js only routes',
  );
  for (const name of readdirSync(new URL('../src/services/mqtt/', import.meta.url))) {
    const lines = read(`src/services/mqtt/${name}`).split('\n').length;
    assert.ok(lines < 600, `mqtt/${name} has ${lines} lines`);
  }
});

test('mqtt split: callers still find every command in mqttHandler.js', async () => {
  const handler = await import('../src/services/mqttHandler.js');
  assert.deepEqual(Object.keys(handler).sort(), [
    'buildCleanTimeProfilePayload',
    'default',
    'normalizeTimeProfileForFirmware',
    'publish',
    'publishFTDRegistration',
    'publishFtdHeartbeatPoll',
    'publishFtdHeartbeatPollAll',
    'publishOtbrCommission',
    'publishOtbrHeartbeatPoll',
    'publishSetActiveProfile',
    'publishTimeProfile',
    'publishToOtbr',
    'requestFTDDeletion',
    'setupMQTT',
  ]);
  for (const name of Object.keys(handler.default)) {
    assert.equal(handler.default[name], handler[name], `default.${name}`);
  }
});

test('mqtt split: messages still reach their handlers (no database needed)', async () => {
  const { default: client } = await import('../src/config/mqtt.js');
  const { setupMQTT } = await import('../src/services/mqttHandler.js');
  const subscribed = [];
  const emitted = [];
  const originalSubscribe = client.subscribe;
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;
  client.subscribe = (topic) => subscribed.push(topic);
  console.log = console.warn = console.error = () => {};
  try {
    setupMQTT({ emit: (event, data) => emitted.push([event, data]) });
    const onMessage = client.listeners('message').at(-1);
    const send = (topic, payload) => onMessage(topic, Buffer.from(payload));

    await send('mainserver/ftd_response/x', JSON.stringify({ commissioned: 0, eui64: 'A' }));
    await send('mainserver/commission_status/OTBR1/T1', 'not json');
    await send(
      'mainserver/otbr_status/OTBR1',
      JSON.stringify({ event: 'delete_ftd_result', eui64: '00124B0001AABBCC', otbr_id: 'OTBR1' }),
    );
    await send('streetlight/abc/heartbeat', '{}');
  } finally {
    client.subscribe = originalSubscribe;
    console.log = originalLog;
    console.warn = originalWarn;
    console.error = originalError;
  }
  assert.equal(subscribed.length, 17, 'every topic is still subscribed');
  assert.ok(subscribed.includes('mainserver/node_otbr/+/ftd_join_request'));
  assert.deepEqual(
    emitted.map(([event]) => event),
    ['ftd_registration_response', 'commission_status_update', 'ftd_delete_response'],
  );
  assert.equal(emitted[1][1].status, 'INFO');
  assert.equal(emitted[2][1].source_topic, 'mainserver/otbr_status/OTBR1');
});

test('mqtt split: old commented-out copies of functions are gone', () => {
  const all = readdirSync(new URL('../src/services/mqtt/', import.meta.url))
    .map((name) => read(`src/services/mqtt/${name}`))
    .join('\n')
    .concat(read('src/services/mqttHandler.js'));
  assert.doesNotMatch(all, /^\/\/ (export )?(async )?function /m);
  assert.doesNotMatch(
    all,
    /export const (startMqttHandler|startMqtt|initMqtt|initMqttHandler|connectMqtt) /,
  );
});

test('cleanup: one log line per request, and no test endpoint', () => {
  const server = read('src/server.js');
  assert.doesNotMatch(
    server,
    /from 'pino-http'|pinoHttp\(/,
    'the pino-http request logger is gone',
  );
  assert.doesNotMatch(server, /console\.log\(`\[REQ\]/, 'the [REQ] console line is gone');
  assert.equal(
    server.match(/app\.use\(\s*morgan\(/g)?.length,
    1,
    'morgan is the one request logger',
  );
  assert.match(server, /from :req\[x-real-ip\]/, "the line keeps the caller's address");
  assert.doesNotMatch(server, /test-json/, 'the /test-json endpoint is gone');
});

test('cleanup: dead files and unused packages are gone', () => {
  for (const path of [
    'src/middleware/cors.js',
    'src/services/coap.js',
    'src/controllers/alertController.js',
  ]) {
    assert.ok(!exists(path), `${path} is removed`);
  }
  // Still used by scripts/reconcile-day-burners.js (npm run streetlight:v2:reconcile-day-burners).
  assert.ok(exists('src/services/streetlightDayBurnerReconciliationService.js'));
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.dependencies['@fastify/cors'], undefined);
  assert.equal(pkg.dependencies['pino-http'], undefined);
});
