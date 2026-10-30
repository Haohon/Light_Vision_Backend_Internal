import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  countNightStatusBuckets,
  nightStatusBucket,
} from '../src/services/nightStatusAnalytics.js';

test('maps V2 nightly outcomes to Normal ON, Normal OFF, and Other', () => {
  assert.equal(nightStatusBucket({ night_outcome_rule_id: 'R01' }), 'normal_off');
  assert.equal(nightStatusBucket({ night_outcome_rule_id: 'R02' }), 'normal_on');
  assert.equal(nightStatusBucket({ night_outcome_rule_id: 'R03' }), 'other');
  assert.equal(nightStatusBucket({ night_outcome_rule_id: 'R10' }), 'other');
  assert.equal(nightStatusBucket({ status: 'warning', actualOn: true }), 'other');
});

test('uses fallback normal classification when V2 outcome is unavailable', () => {
  assert.equal(nightStatusBucket({ status: 'normal', actualOn: true }), 'normal_on');
  assert.equal(nightStatusBucket({ status: 'normal', actualOn: false }), 'normal_off');
  assert.equal(nightStatusBucket({ status: 'normal', actualOn: true, actualDim: true }), 'other');
  assert.deepEqual(
    countNightStatusBuckets([
      { status: 'normal', actualOn: true },
      { status: 'normal', actualOn: false },
      { status: 'no_data' },
    ]),
    {
      normal_on: 1,
      normal_off: 1,
      other: 1,
    },
  );
});
