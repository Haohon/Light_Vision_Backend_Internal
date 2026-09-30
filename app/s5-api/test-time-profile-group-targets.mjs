import assert from 'node:assert/strict';

import {
  buildTimeProfileGroupTargets,
} from './src/services/timeProfileJobService.js';

const ftd = {
  lantern_id: 'L-001',
  eui64: '9888e0fffe7a1dfc',
  node_id: 'n-001',
  otbr_id: 'otbr-01',
  group_id: 'GROUP-A',
};

const otbr = {
  lantern_id: 'GW-001',
  eui64: 'e4b323fffe876164',
  otbr_id: 'otbr-01',
  group_id: 'GROUP-A',
};

assert.deepEqual(buildTimeProfileGroupTargets([ftd], []), [{
  lantern_id: 'L-001',
  eui64: '9888E0FFFE7A1DFC',
  node_id: 'n-001',
  otbr_id: 'otbr-01',
  group_id: 'GROUP-A',
  node_class: 'NODE_FTD',
}]);

assert.deepEqual(buildTimeProfileGroupTargets([], [otbr]), [{
  lantern_id: 'GW-001',
  eui64: 'E4B323FFFE876164',
  node_id: null,
  otbr_id: 'otbr-01',
  group_id: 'GROUP-A',
  node_class: 'NODE_OTBR',
}]);

const mixed = buildTimeProfileGroupTargets([ftd], [otbr]);
assert.equal(mixed.length, 2);
assert.deepEqual(mixed.map((target) => target.node_class), ['NODE_FTD', 'NODE_OTBR']);

const duplicate = buildTimeProfileGroupTargets([ftd], [{ ...otbr, eui64: ftd.eui64 }]);
assert.equal(duplicate.length, 1);
assert.equal(duplicate[0].node_class, 'NODE_FTD');

const missingEui64 = buildTimeProfileGroupTargets([], [{ ...otbr, eui64: null }]);
assert.equal(missingEui64.length, 1);
assert.equal(missingEui64[0].node_class, 'NODE_OTBR');
assert.equal(missingEui64[0].eui64, '');
assert.equal(missingEui64[0].otbr_id, 'otbr-01');

console.log('time profile group target tests passed');
process.exit(0);
