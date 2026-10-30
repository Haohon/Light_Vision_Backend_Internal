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

test('only the summary without rows is served stale', () => {
  assert.match(
    routes,
    /staleMs: \(req\) => \(wantsNightLanterns\(req\.query \|\| \{\}\) \? 0 : NIGHT_SUMMARY_STALE_MS\)/,
  );
  assert.match(server, /startNightSummaryWarmup\(\);/);
});

test('the warm-up fills the cache under the URL the page asks for', { skip: !client }, () => {
  assert.match(
    routes,
    /NIGHT_SUMMARY_WARM_URL = '\/api\/analytics\/night-operation-summary\?lanterns=0'/,
  );
  // The page's city request: no area, no date, then lanterns=0.
  assert.match(
    client,
    /getNightOperationSummary\(\{ \.\.\.nightParams\(area, night\), lanterns: 0, signal \}\)/,
  );
});
