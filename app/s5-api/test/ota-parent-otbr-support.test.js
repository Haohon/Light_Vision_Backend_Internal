import test from 'node:test';
import assert from 'node:assert/strict';
import { isSupportedFtdParentOtbrType } from '../src/services/otaParentOtbrSupport.js';

test('accepts R5_OTBR as a supported parent OTBR type for Node-FTD OTA', () => {
  assert.equal(isSupportedFtdParentOtbrType('R5_OTBR'), true);
  assert.equal(isSupportedFtdParentOtbrType('R5-OTBR'), true);
  assert.equal(isSupportedFtdParentOtbrType('NODE_OTBR'), true);
  assert.equal(isSupportedFtdParentOtbrType('NODE-OTBR'), true);
  assert.equal(isSupportedFtdParentOtbrType('UNKNOWN'), false);
  assert.equal(isSupportedFtdParentOtbrType(''), false);
});
