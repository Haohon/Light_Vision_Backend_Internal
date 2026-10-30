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
  // url -> { result, at, keepMs, pending }: the last good answer (if any) and
  // the computation running for it (if any).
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
    const pending = runCaptured(handler, req);
    entry.pending = pending;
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

  return async function sharedHandler(req, res, next) {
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
        entry = { result: null, at: 0, keepMs: 0, pending: null };
        entries.set(key, entry);
        compute(key, req, entry);
      }
      const result = await entry.pending;
      return res.status(result.statusCode).json(result.body);
    } catch (error) {
      return next(error);
    }
  };
}

// Runs an Express handler against a stand-in response that records the one
// res.json() it makes.
function runCaptured(handler, req) {
  return new Promise((resolve, reject) => {
    const captured = {
      statusCode: 200,
      status(code) {
        captured.statusCode = code;
        return captured;
      },
      json(body) {
        resolve({ statusCode: captured.statusCode, body });
        return captured;
      },
    };
    const fail = (error) =>
      reject(error || new Error('Handler passed the request on without answering'));
    Promise.resolve()
      .then(() => handler(req, captured, fail))
      .catch(fail);
  });
}
