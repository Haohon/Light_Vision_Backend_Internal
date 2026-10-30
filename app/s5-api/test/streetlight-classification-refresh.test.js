import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../src/config/db.js';
import { buildStreetlightClassificationUpdate } from '../src/services/streetlightLiveEvaluationService.js';
import { describeStreetlightClassificationChange } from '../src/services/streetlightRulePersistenceService.js';

after(async () => {
  await sequelize.close();
});

const normalDecision = (ruleId) => ({
  primary_rule_id: ruleId,
  data_source: 'SELMOS_DB',
  source_timestamp: '2026-08-19T15:49:42.000Z',
  evaluated_at: '2026-08-19T16:01:51.000Z',
});

test('R08 recovery is reported as a persisted classification change', () => {
  const change = describeStreetlightClassificationChange(
    {
      active_rule_id: 'R08',
      status: 'ACTIVE',
      latest_decision: { primary_rule_id: 'R08' },
    },
    {
      active_rule_id: null,
      candidate_rule_id: null,
      status: 'RESOLVED',
      action: 'resolved',
    },
    normalDecision('R02'),
  );

  assert.equal(change.before.active_rule_id, 'R08');
  assert.equal(change.after.active_rule_id, null);
  assert.equal(change.after.normal_rule_id, 'R02');
  assert.equal(change.after.lifecycle_status, 'RESOLVED');
});

test('R09 recovery and normal-rule changes are refresh-worthy', () => {
  const recovered = describeStreetlightClassificationChange(
    {
      active_rule_id: 'R09',
      status: 'ACTIVE',
      latest_decision: { primary_rule_id: 'R09' },
    },
    {
      active_rule_id: null,
      status: 'RESOLVED',
      action: 'resolved',
    },
    normalDecision('R03'),
  );
  assert.equal(recovered.after.normal_rule_id, 'R03');

  const normalChanged = describeStreetlightClassificationChange(
    {
      active_rule_id: null,
      status: 'NORMAL',
      latest_decision: normalDecision('R01'),
    },
    {
      active_rule_id: null,
      status: 'NORMAL',
      action: 'normal',
    },
    normalDecision('R02'),
  );
  assert.equal(normalChanged.before.normal_rule_id, 'R01');
  assert.equal(normalChanged.after.normal_rule_id, 'R02');
});

test('held and unchanged observations do not request a frontend refresh', () => {
  const previous = {
    active_rule_id: 'R08',
    status: 'ACTIVE',
    latest_decision: { primary_rule_id: 'R08' },
  };
  for (const action of [
    'duplicate_held',
    'out_of_order_held',
    'quality_held',
    'recovery_mismatch_held',
  ]) {
    assert.equal(
      describeStreetlightClassificationChange(
        previous,
        {
          active_rule_id: 'R08',
          status: 'ACTIVE',
          action,
        },
        normalDecision('R02'),
      ),
      null,
      action,
    );
  }
  assert.equal(
    describeStreetlightClassificationChange(
      previous,
      {
        active_rule_id: 'R08',
        status: 'ACTIVE',
        action: 'updated',
      },
      { ...normalDecision('R08'), primary_rule_id: 'R08' },
    ),
    null,
  );
});

test('socket payload carries scope and the committed lifecycle result', () => {
  const payload = buildStreetlightClassificationUpdate(
    {
      lantern_id: 'A2B8',
      node_id: 'A2B8',
      group_id: 'BTR_JJP5',
      parlimen: 'Parlimen Bandar Tun Razak',
    },
    {
      classification_changed: true,
      classification_change: {
        before: { active_rule_id: 'R08' },
        after: { active_rule_id: null, normal_rule_id: 'R02' },
      },
      decision: {
        ...normalDecision('R02'),
        active_rule_id: null,
        lifecycle_status: 'RESOLVED',
        lifecycle_action: 'resolved',
      },
      state: { identity_key: 'A2B8', status: 'RESOLVED', action: 'resolved' },
    },
  );

  assert.equal(payload.identity_key, 'A2B8');
  assert.equal(payload.rule_id, 'R02');
  assert.equal(payload.active_rule_id, null);
  assert.equal(payload.lifecycle_status, 'RESOLVED');
  assert.equal(payload.parlimen, 'Parlimen Bandar Tun Razak');
});
