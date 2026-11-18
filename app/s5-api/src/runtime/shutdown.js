/*
 * An orderly stop (16 Nov 2026, zero-downtime deploys).
 *
 * Until now a stop (docker compose up/stop sends SIGTERM) saved one cache and
 * exited within 5 s: requests in progress were cut, the Kafka readers never
 * left their groups (the next copy waited ~30 s for Kafka to give up on them)
 * and every browser lost its live connection at once.
 *
 * Now each part registers a step and a stop runs them in order:
 *   10  stop the work that must not run twice (Kafka/MQTT readers, scheduled jobs)
 *   20  save the caches the next copy reads back
 *   30  let go of the lead (runtime/leadership.js)
 *   40  if a stand-in copy is waiting, wait until it has taken over
 *   50  stop taking requests, move the browsers' live connections over,
 *       finish the requests in progress
 * then exit. Each step has its own time limit, and the whole stop stays within
 * the container's stop_grace_period (60 s).
 */
const steps = [];
let stopping = false;
let stopSignal = null;

export const isStopping = () => stopping;

export function onStop(order, name, run, { timeoutMs = 10_000 } = {}) {
  steps.push({ order, name, run, timeoutMs });
  steps.sort((a, b) => a.order - b.order);
}

const withLimit = (promise, ms, name) =>
  new Promise((resolve) => {
    const timer = setTimeout(() => {
      console.warn(`[stop] ${name}: still running after ${ms} ms; going on`);
      resolve();
    }, ms);
    Promise.resolve(promise)
      .catch((error) => console.warn(`[stop] ${name} failed: ${error.message}`))
      .finally(() => {
        clearTimeout(timer);
        resolve();
      });
  });

export async function runStop(signal, { exit = (code) => process.exit(code) } = {}) {
  if (stopping) return;
  stopping = true;
  stopSignal = signal;
  const started = Date.now();
  console.log(`[stop] ${signal}: stopping in order (${steps.map((s) => s.name).join(', ')})`);
  const context = { signal, handover: false };
  for (const step of steps) {
    const t0 = Date.now();
    await withLimit(step.run(context), step.timeoutMs, step.name);
    console.log(`[stop] ${step.name} done in ${Date.now() - t0} ms`);
  }
  console.log(`[stop] stopped in ${Date.now() - started} ms`);
  exit(signal === 'SIGINT' ? 130 : 0);
}

export function installStopHandlers() {
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      // A second signal while stopping: give up waiting.
      if (stopping) {
        console.warn(`[stop] second ${signal} during the ${stopSignal} stop; exiting now`);
        process.exit(1);
      }
      void runStop(signal);
    });
  }
}

// Test hook.
export function resetStopForTests() {
  steps.length = 0;
  stopping = false;
  stopSignal = null;
}
