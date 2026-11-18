/*
 * A stand-in's warm-up (16 Nov 2026, zero-downtime deploys): a new API copy
 * builds its caches while the running copy still serves, one cache at a time
 * and each only once the disk is quiet. The running copy must not feel it:
 * on 4 Nov every warm-up of a cold start at once saturated the ~200-IOPS disk
 * and the API froze for ten minutes.
 */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitForQuietDisk({
  busyPercent,
  maxBusy = 50,
  checkEveryMs = 5_000,
  giveUpAfterMs = 10 * 60_000,
  log = console,
} = {}) {
  const started = Date.now();
  let warned = false;
  for (;;) {
    const busy = await busyPercent().catch(() => null);
    if (busy === null || busy <= maxBusy) return busy;
    if (Date.now() - started >= giveUpAfterMs) {
      log.warn(`[stand-in] disk still ${busy}% busy after ${giveUpAfterMs / 60_000} min; going on`);
      return busy;
    }
    if (!warned) {
      log.log(`[stand-in] disk ${busy}% busy; waiting for it to quieten`);
      warned = true;
    }
    await wait(checkEveryMs);
  }
}

// steps: [[name, () => Promise]]. A failing step is logged and skipped: the
// copy then builds that cache on first use, as a cold start would.
export async function runStandInWarmup(steps, { quiet = async () => null, log = console } = {}) {
  const started = Date.now();
  const done = [];
  for (const [name, run] of steps) {
    await quiet();
    const t0 = Date.now();
    try {
      await run();
      done.push(`${name} ${Date.now() - t0} ms`);
    } catch (error) {
      log.warn(`[stand-in] ${name} failed: ${error.message}`);
      done.push(`${name} failed`);
    }
  }
  log.log(`[stand-in] warm in ${Date.now() - started} ms (${done.join(', ')})`);
  return done;
}
