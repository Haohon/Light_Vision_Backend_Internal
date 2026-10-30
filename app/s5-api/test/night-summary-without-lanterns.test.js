import assert from 'node:assert/strict';
import test from 'node:test';

import { wantsNightLanterns } from '../src/controllers/analyticsController.js';
import { analyticsSource } from './helpers/analyticsSource.js';

/*
 * The Statistics page asks for the night without its per-lantern rows
 * (lanterns=0) to paint the overview at once: the rows are 47.7 of the 47.8 MB
 * a city night weighs. Every other caller keeps getting them.
 */
test('the lantern rows are left out only when asked', () => {
  assert.equal(wantsNightLanterns({}), true);
  assert.equal(wantsNightLanterns({ lanterns: '1' }), true);
  assert.equal(wantsNightLanterns({ lanterns: '0' }), false);
  assert.equal(wantsNightLanterns({ lanterns: 'false' }), false);
});

test('a night without rows still carries its counts and says the rows were left out', () => {
  const source = analyticsSource();
  assert.match(
    source,
    /\{ \.\.\.stored\.turn_on_analysis, lanterns: undefined, lanterns_omitted: true \}/,
  );
  // Nor does it pay for classifying rows it will not send.
  assert.match(
    source,
    /for \(const detail of withLanterns \? stored\.turn_on_analysis\?\.lanterns \|\| \[\] : \[\]\)/,
  );
});
