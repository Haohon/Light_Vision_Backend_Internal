/*
 * The API's front door (16 Nov 2026, zero-downtime deploys).
 *
 * nginx sends every /api and /socket.io connection to 127.0.0.1:8181, which
 * is this small relay. It passes each connection, byte for byte, to whichever
 * s5-api copy is accepting connections. Only the copy holding the lead accepts
 * (s5-api runtime/leadership.js), so during a deploy the new copy can start,
 * warm up and take over while the door keeps every browser connected to the
 * running one -- no switch to make, no nginx reload, no sudo.
 *
 * When no copy accepts (a crash, an ordinary restart) the door holds the
 * connection and keeps trying for up to DOOR_HOLD_MS, so a request waits a
 * few seconds instead of failing. Nothing is sent to a copy before it has
 * accepted the connection, so a retry can never run a request twice.
 *
 * It does not read or change what passes through: HTTP, WebSockets and
 * nginx's X-Forwarded-For headers go straight through.
 */
import net from 'node:net';
import { lookup } from 'node:dns/promises';
import { pathToFileURL } from 'node:url';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Every running s5-api copy: Docker's DNS gives one address per container of
// the service, and none for a stopped one.
export const dockerServiceBackends = (host, port) => async () =>
  (await lookup(host, { all: true, family: 4 })).map(({ address }) => ({ host: address, port }));

function connectTo({ host, port }, timeoutMs) {
  return new Promise((resolve) => {
    const upstream = net.connect({ host, port, allowHalfOpen: true });
    const done = (ok) => {
      upstream.removeAllListeners('connect');
      upstream.removeAllListeners('error');
      upstream.setTimeout(0);
      if (!ok) upstream.destroy();
      resolve(ok ? upstream : null);
    };
    upstream.setTimeout(timeoutMs, () => done(false));
    upstream.once('connect', () => done(true));
    upstream.once('error', () => done(false));
  });
}

export function createDoor({
  backends,
  holdMs = 30_000,
  retryMs = 250,
  connectTimeoutMs = 2_000,
  log = console,
} = {}) {
  let lastGood = null; // 'host:port' that accepted last; tried first
  let holding = 0;
  let open = 0;
  let state = 'starting';

  const report = (next, detail) => {
    if (next === state) return;
    state = next;
    log.log(`[door] ${detail}`);
  };

  async function findUpstream(isGone) {
    const started = Date.now();
    let held = false;
    try {
      for (;;) {
        let candidates = [];
        try {
          candidates = await backends();
        } catch {
          candidates = [];
        }
        candidates.sort(
          (a, b) =>
            Number(`${b.host}:${b.port}` === lastGood) - Number(`${a.host}:${a.port}` === lastGood),
        );
        for (const candidate of candidates) {
          if (isGone()) return null;
          const upstream = await connectTo(candidate, connectTimeoutMs);
          if (upstream) {
            const key = `${candidate.host}:${candidate.port}`;
            if (key !== lastGood) log.log(`[door] passing connections to ${key}`);
            lastGood = key;
            report('open', 'an API copy is accepting');
            return upstream;
          }
        }
        if (isGone()) return null;
        if (Date.now() - started >= holdMs) {
          report('closed', `no API copy accepted for ${holdMs / 1000} s; turning connections away`);
          return null;
        }
        if (!held) {
          held = true;
          holding += 1;
          report('holding', 'no API copy is accepting; holding connections until one does');
        }
        await wait(retryMs);
      }
    } finally {
      if (held) holding -= 1;
    }
  }

  // While a copy is being found the client's bytes are read and kept (up to
  // MAX_EARLY_BYTES, then the client is slowed down), so a client that gives
  // up in the meantime is noticed and never passed on.
  const MAX_EARLY_BYTES = 8 * 1024 * 1024;
  const server = net.createServer({ allowHalfOpen: true }, async (client) => {
    open += 1;
    const early = [];
    let earlyBytes = 0;
    let ended = false;
    let gone = false;
    const onData = (chunk) => {
      early.push(chunk);
      earlyBytes += chunk.length;
      if (earlyBytes > MAX_EARLY_BYTES) client.pause();
    };
    const onEnd = () => {
      ended = true;
    };
    client.on('data', onData);
    client.on('end', onEnd);
    client.once('close', () => {
      open -= 1;
      gone = true;
    });
    client.on('error', () => {
      gone = true;
      client.destroy();
    });
    const upstream = await findUpstream(() => gone);
    if (!upstream) {
      client.destroy();
      return;
    }
    if (gone) {
      upstream.destroy();
      return;
    }
    // Stop the flow before taking the listener off, or bytes would be lost.
    client.pause();
    client.off('data', onData);
    client.off('end', onEnd);
    upstream.on('error', () => {
      upstream.destroy();
      client.destroy();
    });
    client.on('error', () => upstream.destroy());
    upstream.once('close', () => client.destroy());
    client.once('close', () => upstream.destroy());
    for (const chunk of early) upstream.write(chunk);
    // pipe() ends the other side when one side ends (half-close kept) and
    // slows the faster side down to the slower one.
    if (ended) upstream.end();
    else client.pipe(upstream);
    upstream.pipe(client);
  });

  return {
    server,
    listen: (port, host = '0.0.0.0') =>
      new Promise((resolve) => server.listen(port, host, () => resolve(server.address().port))),
    stats: () => ({ open, holding, state, lastGood }),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

// Run as the container's command.
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const port = Number(process.env.DOOR_PORT || 8081);
  const door = createDoor({
    backends: dockerServiceBackends(
      process.env.DOOR_BACKEND_HOST || 's5-api',
      Number(process.env.DOOR_BACKEND_PORT || 8081),
    ),
    holdMs: Number(process.env.DOOR_HOLD_MS || 30_000),
  });
  await door.listen(port);
  console.log(`[door] listening on ${port}`);
  // A stop: no new connections; the ones open finish or are cut at the end
  // of the container's grace period.
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
      console.log(`[door] ${signal}: closing (${JSON.stringify(door.stats())})`);
      door.server.close();
      setTimeout(() => process.exit(0), 10_000).unref();
      const check = setInterval(() => {
        if (door.stats().open === 0) process.exit(0);
      }, 200);
      check.unref();
    });
  }
}
