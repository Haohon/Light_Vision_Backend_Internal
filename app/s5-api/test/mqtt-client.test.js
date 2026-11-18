import assert from 'node:assert/strict';
import test from 'node:test';

import mqtt from '../src/config/mqtt.js';

// 13 Nov: a command sent while the broker is unreachable used to wait in
// memory and go out whenever a broker answered, however old. It is refused.
test('nothing is sent or queued while the broker is not connected', async () => {
  assert.equal(mqtt.connected, false);
  const error = await new Promise((resolve) => {
    mqtt.publish('otbr/test/ota_update', '{}', { qos: 1 }, resolve);
  });
  assert.match(String(error?.message), /not connected/);
  const viaShortForm = await new Promise((resolve) => mqtt.publish('t', 'm', resolve));
  assert.match(String(viaShortForm?.message), /not connected/);
});

test('the client never queues QoS 0 messages', () => {
  assert.equal(mqtt.options.queueQoSZero, false);
});
