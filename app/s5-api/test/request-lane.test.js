import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { createRequestLane } from '../src/utils/requestLane.js';

/*
 * 26 Oct 09:03: a burst of report requests took every database connection
 * and stalled the VM. A lane runs a few at a time.
 */
const fakeRes = () => {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.writableEnded = false;
  res.setHeader = (key, value) => {
    res.headers[key] = value;
  };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    res.writableEnded = true;
    return res;
  };
  return res;
};
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('no more than `max` run at once, and the rest run in turn', async () => {
  const lane = createRequestLane({ name: 't', max: 2 });
  let running = 0;
  let peak = 0;
  const releases = [];
  const handler = lane(async (req, res) => {
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((resolve) => releases.push(resolve));
    running -= 1;
    res.json({ ok: req.id });
  });
  const responses = [1, 2, 3, 4, 5].map((id) => {
    const res = fakeRes();
    return { res, done: handler({ id }, res) };
  });
  await tick();
  assert.equal(running, 2);
  assert.equal(lane.stats().waiting, 3);
  while (releases.length) {
    releases.shift()();
    await tick();
    await tick();
  }
  await Promise.all(responses.map((entry) => entry.done));
  assert.equal(peak, 2);
  assert.deepEqual(
    responses.map((entry) => entry.res.body.ok),
    [1, 2, 3, 4, 5],
  );
  assert.deepEqual(lane.stats(), { name: 't', max: 2, active: 0, waiting: 0 });
});

test('a request whose client left while it waited is never run', async () => {
  const lane = createRequestLane({ name: 't', max: 1 });
  let release;
  const ran = [];
  const handler = lane(async (req, res) => {
    ran.push(req.id);
    if (req.id === 1)
      await new Promise((resolve) => {
        release = resolve;
      });
    res.json({});
  });
  const first = handler({ id: 1 }, fakeRes());
  const goneRes = fakeRes();
  const gone = handler({ id: 2 }, goneRes);
  await tick();
  goneRes.emit('close');
  await gone;
  release();
  await first;
  assert.deepEqual(ran, [1]);
  assert.equal(lane.stats().active, 0);
});

test('a request that waits too long is answered busy, not held open', async () => {
  const lane = createRequestLane({ name: 't', max: 1, waitMs: 20 });
  let release;
  const handler = lane(async (req, res) => {
    await new Promise((resolve) => {
      release = resolve;
    });
    res.json({});
  });
  const first = handler({}, fakeRes());
  const late = fakeRes();
  await handler({}, late);
  assert.equal(late.statusCode, 503);
  assert.equal(late.headers['Retry-After'], '10');
  release();
  await first;
});

test('run() shares the slots with requests and frees its slot on failure', async () => {
  const lane = createRequestLane({ name: 't', max: 1, waitMs: 20 });
  let release;
  const first = lane.run(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await tick();
  await assert.rejects(
    lane.run(async () => 'late'),
    (error) => error.busy === true,
  );
  release('done');
  assert.equal(await first, 'done');
  await assert.rejects(
    lane.run(async () => {
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal(await lane.run(async () => 'next'), 'next');
  assert.equal(lane.stats().active, 0);
});
