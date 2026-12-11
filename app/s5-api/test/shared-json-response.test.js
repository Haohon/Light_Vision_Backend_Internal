import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { createRequestLane } from '../src/utils/requestLane.js';
import { sharedJsonResponse } from '../src/utils/sharedJsonResponse.js';

const response = () => {
  const res = { statusCode: null, body: null };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    return res;
  };
  return res;
};

const call = async (handler, url) => {
  const res = response();
  let error = null;
  await handler({ originalUrl: url }, res, (err) => {
    error = err;
  });
  return { res, error };
};

test('identical requests share one computation while it runs', async () => {
  let runs = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const handler = sharedJsonResponse(async (req, res) => {
    runs += 1;
    await gate;
    res.json({ url: req.originalUrl, runs });
  });
  const first = call(handler, '/a?parlimen=BATU');
  const second = call(handler, '/a?parlimen=BATU');
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(runs, 1);
  assert.deepEqual(a.res.body, b.res.body);
  assert.equal(a.res.statusCode, 200);
});

test('an answer is reused until it expires; other URLs are separate', async () => {
  let clock = 0;
  let runs = 0;
  const handler = sharedJsonResponse(
    (req, res) => {
      runs += 1;
      res.json({ runs });
    },
    { ttlMs: 1000, now: () => clock },
  );
  await call(handler, '/a');
  await call(handler, '/a');
  assert.equal(runs, 1);
  await call(handler, '/b');
  assert.equal(runs, 2);
  clock = 1500;
  const { res } = await call(handler, '/a');
  assert.equal(runs, 3);
  assert.deepEqual(res.body, { runs: 3 });
});

test('errors and non-2xx answers are passed on and never cached', async () => {
  let runs = 0;
  const failing = sharedJsonResponse((req, res, next) => {
    runs += 1;
    next(new Error('db down'));
  });
  const { error } = await call(failing, '/x');
  assert.equal(error.message, 'db down');
  await call(failing, '/x');
  assert.equal(runs, 2);

  let badRuns = 0;
  const bad = sharedJsonResponse((req, res) => {
    badRuns += 1;
    res.status(400).json({ error: 'bad' });
  });
  const { res } = await call(bad, '/y');
  assert.equal(res.statusCode, 400);
  await call(bad, '/y');
  assert.equal(badRuns, 2);
});

test('a thrown error reaches next()', async () => {
  const handler = sharedJsonResponse(async () => {
    throw new Error('boom');
  });
  const { error } = await call(handler, '/z');
  assert.equal(error.message, 'boom');
});

test('within its stale window an answer is served at once and recomputed behind it', async () => {
  let clock = 0;
  let runs = 0;
  let release = null;
  const handler = sharedJsonResponse(
    async (req, res) => {
      runs += 1;
      if (runs > 1)
        await new Promise((resolve) => {
          release = resolve;
        });
      res.json({ runs });
    },
    {
      ttlMs: 1000,
      staleMs: (req) => (req.originalUrl.includes('lanterns=0') ? 10_000 : 0),
      now: () => clock,
    },
  );
  await call(handler, '/n?lanterns=0');
  clock = 5000;
  // Stale: the previous answer straight away, one recompute started.
  const stale = await call(handler, '/n?lanterns=0');
  assert.deepEqual(stale.res.body, { runs: 1 });
  const again = await call(handler, '/n?lanterns=0');
  assert.deepEqual(again.res.body, { runs: 1 });
  assert.equal(runs, 2);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  const fresh = await call(handler, '/n?lanterns=0');
  assert.deepEqual(fresh.res.body, { runs: 2 });
  assert.equal(runs, 2);
  // Past ttl + stale it is computed again before answering.
  clock = 5000 + 20_000;
  release = null;
  const expired = call(handler, '/n?lanterns=0');
  await new Promise((resolve) => setImmediate(resolve));
  release();
  assert.deepEqual((await expired).res.body, { runs: 3 });
});

test('a URL with no stale window expires as before, and a failed recompute keeps the stale answer', async () => {
  let clock = 0;
  let runs = 0;
  let fail = false;
  const handler = sharedJsonResponse(
    (req, res, next) => {
      runs += 1;
      if (fail) return next(new Error('db busy'));
      return res.json({ runs });
    },
    { ttlMs: 1000, staleMs: (req) => (req.originalUrl === '/keep' ? 10_000 : 0), now: () => clock },
  );
  await call(handler, '/full');
  clock = 1500;
  assert.deepEqual((await call(handler, '/full')).res.body, { runs: 2 });

  await call(handler, '/keep');
  clock = 4000;
  fail = true;
  assert.deepEqual((await call(handler, '/keep')).res.body, { runs: 3 });
  await new Promise((resolve) => setImmediate(resolve));
  // The recompute failed: the stale answer still stands.
  assert.deepEqual((await call(handler, '/keep')).res.body, { runs: 3 });
});

/*
 * 3 Nov 14:45: every abandoned Statistics click kept its place in the heavy
 * lane and ran, because the stand-in response the handler sees had no
 * 'close'. 26 of them held the lane for minutes and an area's night summary
 * waited 49 s behind them.
 */
const leavingRes = () => {
  const res = new EventEmitter();
  res.statusCode = null;
  res.body = null;
  res.writableEnded = false;
  res.setHeader = () => {};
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
// A lane with its one slot taken until release().
const busyLane = () => {
  const lane = createRequestLane({ name: 't', max: 1 });
  let release;
  const blocker = lane.run(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  return { lane, release: () => release(), blocker };
};

test('a request every client left before its turn in the lane never runs', async () => {
  const { lane, release, blocker } = busyLane();
  let runs = 0;
  const handler = sharedJsonResponse(
    lane(async (req, res) => {
      runs += 1;
      res.json({ runs });
    }),
  );
  const first = leavingRes();
  const second = leavingRes();
  const waits = [
    handler({ originalUrl: '/d?parlimen=BATU' }, first, () => {}),
    handler({ originalUrl: '/d?parlimen=BATU' }, second, () => {}),
  ];
  await tick();
  first.emit('close');
  second.emit('close');
  await Promise.all(waits);
  release();
  await blocker;
  await tick();
  assert.equal(runs, 0);
  assert.equal(lane.stats().waiting, 0);
  assert.equal(first.body, null);
  // Asked again later, it is computed afresh rather than waiting on the dropped one.
  const again = await call(handler, '/d?parlimen=BATU');
  assert.deepEqual(again.res.body, { runs: 1 });
});

test('one client leaving while another still waits keeps the computation', async () => {
  const { lane, release } = busyLane();
  let runs = 0;
  const handler = sharedJsonResponse(
    lane(async (req, res) => {
      runs += 1;
      res.json({ runs });
    }),
  );
  const leaving = leavingRes();
  const staying = leavingRes();
  handler({ originalUrl: '/d' }, leaving, () => {});
  const stays = handler({ originalUrl: '/d' }, staying, () => {});
  await tick();
  leaving.emit('close');
  release();
  await stays;
  assert.equal(runs, 1);
  assert.deepEqual(staying.body, { runs: 1 });
});

test('a computation that had started still finishes and fills the cache after its client left', async () => {
  const lane = createRequestLane({ name: 't', max: 1 });
  let runs = 0;
  let release;
  const handler = sharedJsonResponse(
    lane(async (req, res) => {
      runs += 1;
      await new Promise((resolve) => {
        release = resolve;
      });
      res.json({ runs });
    }),
  );
  const leaving = leavingRes();
  const left = handler({ originalUrl: '/d' }, leaving, () => {});
  await tick();
  leaving.emit('close');
  release();
  await left;
  await tick();
  const cached = await call(handler, '/d');
  assert.deepEqual(cached.res.body, { runs: 1 });
  assert.equal(runs, 1);
});

test('whenSettled waits for the rebuild a stale answer started', async () => {
  let clock = 0;
  let runs = 0;
  let release = null;
  const handler = sharedJsonResponse(
    async (req, res) => {
      runs += 1;
      if (runs > 1)
        await new Promise((resolve) => {
          release = resolve;
        });
      res.json({ runs });
    },
    { ttlMs: 1000, staleMs: 10_000, now: () => clock },
  );
  await call(handler, '/n');
  clock = 5000;
  await call(handler, '/n');
  let settled = false;
  const waiting = handler.whenSettled('/n').then(() => {
    settled = true;
  });
  await tick();
  assert.equal(settled, false);
  release();
  await waiting;
  assert.equal(settled, true);
  assert.deepEqual((await call(handler, '/n')).res.body, { runs: 2 });
  // Nothing running: settled at once.
  await handler.whenSettled('/n');
  await handler.whenSettled('/never-asked');
});
