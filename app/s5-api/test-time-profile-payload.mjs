import assert from 'node:assert/strict';

import {
  buildCleanTimeProfilePayload,
} from './src/services/timeProfilePayload.js';

const flatInput = {
  index: 2,
  profile_index: 1,
  p_id: 0,
  target_type: 'eui64',
  target_value: '9888E0FFFE7A1DFC',
  eui64: '9888E0FFFE7A1DFC',
  node_id: '9888E0FFFE7A1DFC',
  lantern_id: 'RND TESTING 03',
  group_id: 'RND TEST GROUP',
  node_class: 'NODE_FTD',
  otbr_id: 'OTBR-01',
  t_on: { h: 19, m: 0, d: 10 },
  t1: { h: 19, m: 5, d: 100, en: true },
  t2: { h: 23, m: 59, d: 20, en: true },
  t3: { h: 1, m: 0, d: 20, en: true },
  t4: { h: 3, m: 0, d: 20, en: true },
  t5: { h: 5, m: 30, d: 20, en: true },
  t_off: { h: 7, m: 0, d: 0 },
};

const envelope = buildCleanTimeProfilePayload('OTBR-01', flatInput);

assert.equal(envelope.cmd, 'set_time_profile');
assert.equal(envelope.target_type, 'eui64');
assert.equal(envelope.target_value, '9888E0FFFE7A1DFC');
assert.equal(envelope.eui64, '9888E0FFFE7A1DFC');
assert.equal(envelope.profile.p_id, 0);
assert.deepEqual(envelope.profile.t_off, { h: 7, m: 0 });

for (const forbidden of [
  'index',
  'profile_index',
  'target_type',
  'target_value',
  'eui64',
  'node_id',
  'lantern_id',
  'group_id',
  'node_class',
  'cmd',
  'otbr_id',
]) {
  assert.equal(
    Object.hasOwn(envelope.profile, forbidden),
    false,
    `profile should not contain ${forbidden}`
  );
}

assert.equal(buildCleanTimeProfilePayload('OTBR-01', {
  ...flatInput,
  p_id: undefined,
  profile_index: 4,
  index: 3,
}).profile.p_id, 4);

assert.equal(buildCleanTimeProfilePayload('OTBR-01', {
  ...flatInput,
  p_id: undefined,
  profile_index: undefined,
  index: 3,
}).profile.p_id, 3);

assert.throws(() => buildCleanTimeProfilePayload('OTBR-01', {
  ...flatInput,
  p_id: undefined,
  profile_index: undefined,
  index: undefined,
}), /profile\.p_id/);

assert.throws(() => buildCleanTimeProfilePayload('OTBR-01', {
  ...flatInput,
  p_id: 6,
}), /profile\.p_id/);

assert.throws(() => buildCleanTimeProfilePayload('OTBR-01', {
  ...flatInput,
  t_on: undefined,
}), /t_on is required/);

assert.throws(() => buildCleanTimeProfilePayload('OTBR-01', {
  ...flatInput,
  t_off: undefined,
}), /t_off is required/);

assert.throws(() => buildCleanTimeProfilePayload('OTBR-01', {
  ...flatInput,
  target_type: undefined,
  target_value: undefined,
  eui64: undefined,
  group_id: undefined,
  node_id: undefined,
  lantern_id: undefined,
}), /target_type is required/);

console.log(JSON.stringify(envelope, null, 2));
console.log('time profile payload helper tests passed');
