/*
 * A lane for heavy report requests: at most `max` run at once, the rest wait
 * their turn.
 *
 * On 26 Oct at 09:03 one dashboard visit started, together, the Incidents
 * 7-day map, two un-warmed Historical hours, the city overview and the area
 * prefetch. On this server's hard disk (about 200 reads a second) each made
 * the others slower: every one of the 25 database connections was taken, the
 * Incidents map waited 57 s and failed (it takes 0.6 s alone), background
 * checks timed out and the VM's load reached 79. In a lane they run a few at a
 * time and the rest of the system keeps its connections.
 *
 * A request whose client left while it waited is never run. One that waited
 * `waitMs` is answered 503 "busy" rather than held open.
 */
export function createRequestLane({ name, max = 3, queueMax = 100, waitMs = 60_000 } = {}) {
  let active = 0;
  const waiting = [];

  const pump = () => {
    while (active < max && waiting.length) {
      const job = waiting.shift();
      if (job.settled) continue;
      job.settled = true;
      clearTimeout(job.timer);
      active += 1;
      job.resolve('run');
    }
  };

  // Resolves 'run' with a slot taken, 'gone' if the client left, 'busy' on timeout.
  const acquire = (res) => {
    if (active < max) {
      active += 1;
      return Promise.resolve('run');
    }
    if (waiting.length >= queueMax) return Promise.resolve('busy');
    return new Promise((resolve) => {
      const job = { settled: false, resolve };
      job.timer = setTimeout(() => {
        if (job.settled) return;
        job.settled = true;
        resolve('busy');
      }, waitMs);
      res?.on?.('close', () => {
        if (job.settled || res.writableEnded) return;
        job.settled = true;
        clearTimeout(job.timer);
        resolve('gone');
      });
      waiting.push(job);
    });
  };

  const lane = (handler) =>
    async function laneHandler(req, res, next) {
      const outcome = await acquire(res);
      if (outcome === 'gone') return undefined;
      if (outcome === 'busy') {
        res.setHeader?.('Retry-After', '10');
        return res
          .status(503)
          .json({ error: 'The server is busy with other reports. Please try again in a moment.' });
      }
      try {
        return await handler(req, res, next);
      } finally {
        active -= 1;
        pump();
      }
    };
  /*
   * The same slots for work that is only part of a request, or no request at
   * all (a warm-up): a handler that answers from its cache first takes a slot
   * only for what it must still compute. Rejects with `busy: true` when no
   * slot came free within `waitMs`.
   */
  lane.run = async (work) => {
    const outcome = await acquire(null);
    if (outcome !== 'run')
      throw Object.assign(
        new Error('The server is busy with other reports. Please try again in a moment.'),
        { busy: true },
      );
    try {
      return await work();
    } finally {
      active -= 1;
      pump();
    }
  };
  lane.stats = () => ({ name, max, active, waiting: waiting.filter((job) => !job.settled).length });
  return lane;
}

// The analytics reports that read across the event log, the readings or a
// whole night: Historical, Incidents, Statistics, kWh.
export const heavyAnalyticsLane = createRequestLane({
  name: 'heavy-analytics',
  max: Math.max(1, Number(process.env.HEAVY_ANALYTICS_CONCURRENCY) || 3),
});

// The night report's summary (Statistics, Last Night): about a second for an
// area, read from the stored night. In the heavy lane it queued behind the
// 20-30 s dashboard reports and took 49 s, or 60 s and a 503 (3 Nov).
export const nightSummaryLane = createRequestLane({ name: 'night-summary', max: 2 });
