import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/*
 * Last Night after a page refresh (user, 27 Oct: "it still loads when I
 * refresh and click Last Night"). The summary is served stale while a fresh
 * one is built, and the city's latest night is kept warm under the URL the
 * Statistics page asks for.
 */
const routes = readFileSync(new URL('../src/routes/analyticsRoutes.js', import.meta.url), 'utf8');
const server = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const client = (() => {
  try {
    return readFileSync(
      '/opt/s5/my-react-project/src/features/statistics/hooks/useStatisticsData.js',
      'utf8',
    );
  } catch {
    return null;
  }
})();

test('only the full 48 MB answer is built on the request; the rest are served stale', () => {
  // lanterns=0 (Statistics) and lanterns=map (the Analytic map, 7 Dec 2026).
  assert.match(
    routes,
    /staleMs: \(req\) =>\s+wantsNightLanterns\(req\.query \|\| \{\}\) && !wantsNightLanternMap\(req\.query \|\| \{\}\)\s+\? 0\s+: NIGHT_SUMMARY_STALE_MS,/,
  );
  assert.match(server, /startNightSummaryWarmup\(\);/);
});

test('the warm-up fills the cache under the URL the page asks for', { skip: !client }, () => {
  // The area first (as the page's normalised name), then lanterns=0, through
  // URLSearchParams: '?lanterns=0' for the city, '?parlimen=BANDAR+TUN+RAZAK&lanterns=0'
  // for an area.
  // lanterns '0' unless asked otherwise (the map's warm-up asks for 'map').
  assert.match(
    routes,
    /const nightSummaryWarmQuery = \(parlimen = '', lanterns = '0'\) => \(\{\s+\.\.\.\(parlimen \? \{ parlimen \} : \{\}\),\s+lanterns,\s+\}\);/,
  );
  assert.match(
    routes,
    /`\/api\/analytics\/night-operation-summary\?\$\{new URLSearchParams\(nightSummaryWarmQuery\(parlimen, lanterns\)\)\}`/,
  );
  // The page's request: the area (no date for the latest night), then lanterns=0.
  assert.match(
    client,
    /getNightOperationSummary\(\{ \.\.\.nightParams\(area, night\), lanterns: 0, signal \}\)/,
  );
  assert.match(client, /\.\.\.\(area \? \{ parlimen: area \} : \{\}\),/);
});

test('every area is warmed too, one at a time, after the city', () => {
  assert.match(
    routes,
    /for \(const parlimen of await nightAreaFilters\(\)\) await warmNightSummary\(parlimen\);/,
  );
  assert.match(routes, /\.then\(\(\) => nightSummaryRoute\.whenSettled\(url\)\)/);
  // Out of the start-up rush (4 Nov: the restart's rebuilds froze the API).
  assert.match(routes, /areasFirstDelayMs = 15 \* 60_000/);
  assert.match(routes, /setTimeout\(warmAreaNightSummaries, areasFirstDelayMs\)/);
  // Its own lane: never queued behind the heavy dashboard reports (3 Nov).
  assert.match(routes, /sharedJsonResponse\(nightSummaryLane\(nightOperationSummary\)/);
});
