import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../src/config/db.js';
import { DEFAULT_V2_CONFIG } from '../src/services/streetlightRuleEngineV2.js';
import {
  buildStoredSelmosRecoveryObservation,
  evaluateLanternRecoveryObservation,
  planLanternRecoveryObservations,
} from '../src/services/streetlightLanternRecoveryService.js';
import { analyticsSource } from './helpers/analyticsSource.js';

after(async () => {
  await sequelize.close();
});

const healthyOnObservation = (overrides = {}) => ({
  id: 42,
  data_source: 'SELMOS_DB',
  source_timestamp: '2026-08-19T14:26:49.000Z',
  received_at: '2026-08-19T14:42:46.000Z',
  canonical_payload: {
    schema_version: 'test',
    data_source: 'SELMOS_DB',
    source_timestamp: '2026-08-19T14:26:49.000Z',
    received_at: '2026-08-19T14:42:46.000Z',
    parse_ok: true,
    parse_errors: [],
    node_id: 'D12B',
    vrms: 240.91,
    irms: 0.737,
    power_w: 171.7,
    zcd: 1,
    // The node's applied command and control bits (workbook engine, 21 Oct).
    lamp_ctrl: 1,
    on_ctrl: 1,
    dim_ctrl: 1,
    off_ctrl: 1,
  },
  ...overrides,
});
// A healthy lit reading at 14:mm (UTC), received half a minute later.
const healthyAt = (minute, id) =>
  healthyOnObservation({
    id,
    source_timestamp: `2026-08-19T14:${minute}:00.000Z`,
    received_at: `2026-08-19T14:${minute}:30.000Z`,
    canonical_payload: {
      ...healthyOnObservation().canonical_payload,
      source_timestamp: `2026-08-19T14:${minute}:00.000Z`,
      received_at: `2026-08-19T14:${minute}:30.000Z`,
    },
  });

// One lit reading above 20 W clears a lamp fault (user, 21 Oct).
test('a delayed healthy SELMOS heartbeat globally resolves active R08', () => {
  const result = evaluateLanternRecoveryObservation(
    {
      identity_key: 'D12B',
      active_rule_id: 'R08',
      status: 'ACTIVE',
      last_source_timestamp: '2026-08-19T11:47:35.000Z',
    },
    healthyOnObservation(),
  );
  assert.equal(result.eligible, true);
  assert.equal(result.decision.primary_rule_id, 'R02');
  assert.equal(result.transition.action, 'resolved');
});

test('three delayed healthy heartbeats resolve active R08', () => {
  const result = planLanternRecoveryObservations(
    {
      identity_key: 'D12B',
      active_rule_id: 'R08',
      status: 'ACTIVE',
      last_source_timestamp: '2026-08-19T11:47:35.000Z',
    },
    [healthyAt(10, 41), healthyAt(20, 42), healthyAt(26, 43)],
  );
  assert.equal(result.reason, 'eligible');
  assert.equal(result.proposal.recovery.decision.primary_rule_id, 'R02');
});

test('stored SELMOS raw snapshot is eligible for global recovery repair', () => {
  const state = {
    identity_key: '61E1',
    node_id: '61E1',
    active_rule_id: 'R08',
    status: 'ACTIVE',
    last_source_timestamp: '2026-08-19T11:38:27.000Z',
  };
  const observation = buildStoredSelmosRecoveryObservation(
    {
      node_id: '61E1',
      raw_reported_at: new Date('2026-08-19T15:25:06.000Z'),
      raw_synced_at: new Date('2026-08-19T15:29:11.000Z'),
      raw_payload: {
        node_id: '61E1',
        time_stamp: '2026-08-19 23:25:06',
        vrms: 245.35,
        irms: 0.717,
        pwr: 166.2,
        zcd: 1,
        msg_id: '1001',
        lamp_ctrl: 1,
        on_ctrl: 1,
        dim_ctrl: 1,
        off_ctrl: 1,
      },
    },
    state,
  );
  const result = evaluateLanternRecoveryObservation(state, observation);

  assert.equal(observation.reconciliation_source, 'selmos_node_status_raw_snapshot');
  assert.equal(observation.source_timestamp, '2026-08-19T15:25:06.000Z');
  assert.equal(result.eligible, true);
  assert.equal(result.decision.primary_rule_id, 'R02');
});

test('SELMOS recovery rejects an observation received past the SELMOS stale window', () => {
  // The reading itself is 2026-08-19T14:26:49Z; this receives it a minute past
  // the configured SELMOS ceiling, derived rather than hardcoded so tuning the
  // ceiling cannot quietly turn a rejected clear into an accepted one. A fault
  // must not be cleared by a reading too old for the engine to classify.
  const lateBy = (DEFAULT_V2_CONFIG.selmosStaleSeconds + 60) * 1000;
  const receivedAt = new Date(Date.parse('2026-08-19T14:26:49.000Z') + lateBy).toISOString();
  const result = evaluateLanternRecoveryObservation(
    {
      active_rule_id: 'R08',
      status: 'ACTIVE',
      last_source_timestamp: '2026-08-19T11:47:35.000Z',
    },
    healthyOnObservation({ received_at: receivedAt }),
  );
  assert.equal(result.eligible, false);
  assert.equal(result.reason, 'heartbeat_stale');
});

test('recovery rejects duplicate and out-of-order observations', () => {
  const result = evaluateLanternRecoveryObservation(
    {
      active_rule_id: 'R08',
      status: 'ACTIVE',
      last_source_timestamp: '2026-08-19T14:26:49.000Z',
    },
    healthyOnObservation(),
  );
  assert.equal(result.eligible, false);
  assert.equal(result.reason, 'not_newer_than_state');
});

const laterFaultAt = (minute, id) =>
  healthyOnObservation({
    id,
    source_timestamp: `2026-08-19T14:${minute}:00.000Z`,
    received_at: `2026-08-19T14:${minute}:30.000Z`,
    canonical_payload: {
      ...healthyOnObservation().canonical_payload,
      source_timestamp: `2026-08-19T14:${minute}:00.000Z`,
      received_at: `2026-08-19T14:${minute}:30.000Z`,
      // A lantern fault by device fault layer 1 (user, 29 Oct).
      irms: 0.14,
      power_w: 10,
    },
  });
const r08Latched = {
  active_rule_id: 'R08',
  status: 'ACTIVE',
  last_source_timestamp: '2026-08-19T11:47:35.000Z',
};

test('reconciliation does not clear when later heartbeats reactivate R08', () => {
  // A lit reading clears R08 and a later fault reading raises it again.
  const result = planLanternRecoveryObservations(r08Latched, [
    healthyAt(10, 41),
    healthyAt(20, 42),
    healthyAt(26, 43),
    laterFaultAt(30, 44),
    laterFaultAt(31, 45),
    laterFaultAt(32, 46),
  ]);
  assert.equal(result.proposal, null);
  assert.equal(result.reason, 'later_active_rule_R08');
});

test('analytics controller has no rule classification or persistence writes', async () => {
  const source = analyticsSource();
  assert.doesNotMatch(source, /evaluateAndPersistStreetlightV2/);
  assert.doesNotMatch(source, /classifyStreetlightV2/);
  assert.doesNotMatch(source, /reduceRuleLifecycle/);
});
