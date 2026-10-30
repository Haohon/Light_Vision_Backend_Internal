import { readdirSync, readFileSync } from 'node:fs';

/*
 * The analytics controller's source, for the tests that read it: the
 * controller and the feature modules it was split into on 30 Oct 2026
 * (src/controllers/analytics/), as one text.
 */
const controllers = new URL('../../src/controllers/', import.meta.url);
const modules = new URL('analytics/', controllers);

export function analyticsSource() {
  const files = [new URL('analyticsController.js', controllers)].concat(
    readdirSync(modules)
      .filter((file) => file.endsWith('.js'))
      .sort()
      .map((file) => new URL(file, modules)),
  );
  return files.map((file) => readFileSync(file, 'utf8')).join('\n');
}
