import { after, before } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../src/config/db.js';
import {
  findStreetlightStateByIdentifier,
  getStreetlightHealth,
} from '../src/controllers/streetlightHealthController.js';
import StreetlightRuleState from '../src/models/StreetlightRuleState.js';
import { DATABASE_TESTS, databaseTest } from './helpers/databaseTests.js';

const TEST_IDENTITY = 'TEST_IDENTITY_KEY_001';
const TEST_NODE_ID = '404CCAFFFE57AD90';

before(async () => {
  if (!DATABASE_TESTS) return;
  await StreetlightRuleState.destroy({
    where: { identity_key: TEST_IDENTITY },
  }).catch(() => {});

  await StreetlightRuleState.create({
    identity_key: TEST_IDENTITY,
    node_id: TEST_NODE_ID,
    status: 'ACTIVE',
    active_rule_id: 'R06',
    latest_decision: { primary_rule_id: 'R06' },
  });
});

after(async () => {
  if (!DATABASE_TESTS) return;
  await StreetlightRuleState.destroy({
    where: { identity_key: TEST_IDENTITY },
  }).catch(() => {});
  await sequelize.close();
});

databaseTest(
  'findStreetlightStateByIdentifier matches by node_id when identity_key is different',
  async () => {
    const stateByNodeId = await findStreetlightStateByIdentifier(TEST_NODE_ID);
    assert.ok(stateByNodeId);
    assert.equal(stateByNodeId.node_id, TEST_NODE_ID);
    assert.equal(stateByNodeId.identity_key, TEST_IDENTITY);

    const stateByIdentity = await findStreetlightStateByIdentifier(TEST_IDENTITY);
    assert.ok(stateByIdentity);
    assert.equal(stateByIdentity.identity_key, TEST_IDENTITY);

    const stateByLowerNodeId = await findStreetlightStateByIdentifier(TEST_NODE_ID.toLowerCase());
    assert.ok(stateByLowerNodeId);
    assert.equal(stateByLowerNodeId.node_id, TEST_NODE_ID);
  },
);

databaseTest(
  'getStreetlightHealth returns HTTP 200 with state: null when state_only=true and node does not exist',
  async () => {
    let responseData = null;
    let responseStatus = 200;
    const mockReq = {
      params: { identityKey: 'NON_EXISTENT_NODE_XYZ_999' },
      query: { state_only: 'true' },
    };
    const mockRes = {
      set: () => mockRes,
      status: (code) => {
        responseStatus = code;
        return mockRes;
      },
      json: (data) => {
        responseData = data;
        return mockRes;
      },
    };
    let errorPassed = null;
    const mockNext = (err) => {
      errorPassed = err;
    };

    await getStreetlightHealth(mockReq, mockRes, mockNext);

    assert.equal(errorPassed, null);
    assert.equal(responseStatus, 200);
    assert.deepEqual(responseData, { state: null });
  },
);

databaseTest('getStreetlightHealth returns state for node_id when state_only=true', async () => {
  let responseData = null;
  let responseStatus = 200;
  const mockReq = {
    params: { identityKey: TEST_NODE_ID },
    query: { state_only: 'true' },
  };
  const mockRes = {
    set: () => mockRes,
    status: (code) => {
      responseStatus = code;
      return mockRes;
    },
    json: (data) => {
      responseData = data;
      return mockRes;
    },
  };
  let errorPassed = null;
  const mockNext = (err) => {
    errorPassed = err;
  };

  await getStreetlightHealth(mockReq, mockRes, mockNext);

  assert.equal(errorPassed, null);
  assert.equal(responseStatus, 200);
  assert.ok(responseData.state);
  assert.equal(responseData.state.node_id, TEST_NODE_ID);
  assert.equal(responseData.state.identity_key, TEST_IDENTITY);
});
