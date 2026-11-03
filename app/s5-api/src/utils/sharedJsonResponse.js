/*
 * One computation per identical request, kept for a short while.
 *
 * The Statistics page asks for an area's dashboard summary and lantern
 * operations on every area click (3-6 s of database work each). When the
 * operator clicks on before they answer, the browser abandons them -- but the
 * work does not stop here, and the next click queues two more. Ten quick
 * clicks left ~20 of them running, and the cheap area overview (normally
 * 0.06-0.4 s) waited behind them for about a minute (2026-10-05, 17:13).
 *
 * Wrapped in this, a request identical to one still running waits for that
 * one instead of starting its own, and an answer is reused for `ttlMs`. An
 * abandoned request still finishes and fills the cache, so going back to that
 * area is instant rather than another round of work.
 *
 * Unless it never started: once every client waiting on a computation has
 * left, its stand-in response reports 'close', and a request lane
 * (utils/requestLane.js) drops it while it still waits for a slot. Before,
 * the stand-in had no 'close' at all, so every abandoned Statistics click
 * kept its place in the heavy lane and ran: 26 of them in 35 s held the lane
 * for minutes, and an area's night summary (1 s alone) waited 49 s behind
 * them, or 60 s and a 503 (3 Nov, 14:45).
 *
 * `staleMs` (a number, or a function of the request): how long past `ttlMs`
 * an answer may still be served while a fresh one is computed behind it
 * (stale-while-revalidate). The night report's summary (27 Oct): a stored
 * night changes only when the morning passes rewrite it, and rebuilding it on
 * the request after every minute made a page refresh wait 1-14 s for it.
 *
 * Only for handlers whose answer depends on the URL alone -- not on who asks
 * -- and that answer with res.json or next(error).
 */
export function sharedJsonResponse(
  handler,
  { ttlMs = 30_000, staleMs = 0, maxEntries = 200, now = Date.now } = {},
) {
  // url -> { result, at, keepMs, pending, run }: the last good answer (if any)
  // and the computation running for it (if any; `run` counts its waiters).
  const entries = new Map();
  const staleFor = typeof staleMs === 'function' ? staleMs : () => staleMs;

  const prune = () => {
    const at = now();
    for (const [key, entry] of entries) {
      if (!entry.pending && entry.result && at - entry.at >= ttlMs + entry.keepMs)
        entries.delete(key);
    }
    while (entries.size > maxEntries) entries.delete(entries.keys().next().value);
  };

  // Computes the answer for `key`. A failure keeps the answer the entry
  // already had (served stale), or drops an entry that had none.
  const compute = (key, req, entry) => {
    const run = runCaptured(handler, req);
    const { pending } = run;
    entry.pending = pending;
    entry.run = run;
    pending.then(
      (result) => {
        if (entries.get(key) !== entry || entry.pending !== pending) return;
        entry.pending = null;
        if (result.statusCode >= 200 && result.statusCode < 300) {
          entry.result = result;
          entry.at = now();
          entry.keepMs = Math.max(0, Number(staleFor(req)) || 0);
          prune();
        } else if (!entry.result) {
          entries.delete(key);
        }
      },
      () => {
        if (entries.get(key) !== entry || entry.pending !== pending) return;
        entry.pending = null;
        if (!entry.result) entries.delete(key);
      },
    );
    return pending;
  };

  // Resolves once nothing is being computed for `key` -- a warm-up waits on it
  // so that its stale-while-revalidate rebuilds run one after another.
  sharedHandler.whenSettled = (key) =>
    Promise.resolve(entries.get(key)?.pending).then(
      () => undefined,
      () => undefined,
    );
  return sharedHandler;

  async function sharedHandler(req, res, next) {
    const key = req.originalUrl || req.url;
    let entry = entries.get(key);
    const age = entry?.result ? now() - entry.at : Infinity;
    if (entry?.result && age >= ttlMs + entry.keepMs && !entry.pending) {
      entries.delete(key);
      entry = null;
    }
    try {
      if (entry?.result) {
        // Fresh, or within its stale window: answered at once. A stale one is
        // recomputed behind it for the next caller (stale-while-revalidate).
        if (age >= ttlMs && !entry.pending) compute(key, req, entry).catch(() => {});
        return res.status(entry.result.statusCode).json(entry.result.body);
      }
      if (!entry) {
        entry = { result: null, at: 0, keepMs: 0, pending: null, run: null };
        entries.set(key, entry);
        compute(key, req, entry);
      }
      const result = await waitFor(entry.run, res);
      return res.status(result.statusCode).json(result.body);
    } catch (error) {
      // Dropped because every client waiting on it had left: no one to answer.
      if (error?.abandoned) return undefined;
      return next(error);
    }
  }
}

// One client waiting on a computation. When the last one leaves before it
// answers, the computation is abandoned (a lane drops it if not yet started).
async function waitFor(run, res) {
  run.waiters += 1;
  let waiting = true;
  const leave = () => {
    if (!waiting) return false;
    waiting = false;
    run.waiters -= 1;
    return true;
  };
  res.on?.('close', () => {
    if (res.writableEnded || !leave()) return;
    if (run.waiters === 0) run.abandon();
  });
  try {
    return await run.pending;
  } finally {
    leave();
  }
}

// Runs an Express handler against a stand-in response that records the one
// res.json() it makes. `abandon()` emits the stand-in's 'close'; a handler
// that then returns without answering (a lane dropping it) rejects with
// `abandoned: true`.
function runCaptured(handler, req) {
  const closeListeners = [];
  let answered = false;
  let abandoned = false;
  const pending = new Promise((resolve, reject) => {
    const captured = {
      statusCode: 200,
      status(code) {
        captured.statusCode = code;
        return captured;
      },
      json(body) {
        answered = true;
        resolve({ statusCode: captured.statusCode, body });
        return captured;
      },
      on(event, listener) {
        if (event === 'close') closeListeners.push(listener);
        return captured;
      },
    };
    const fail = (error) =>
      reject(error || new Error('Handler passed the request on without answering'));
    Promise.resolve()
      .then(() => handler(req, captured, fail))
      .then(() => {
        if (abandoned && !answered)
          reject(Object.assign(new Error('Every client left before it ran'), { abandoned: true }));
      })
      .catch(fail);
  });
  return {
    pending,
    waiters: 0,
    abandon() {
      if (abandoned || answered) return;
      abandoned = true;
      closeListeners.splice(0).forEach((listener) => listener());
    },
  };
}
