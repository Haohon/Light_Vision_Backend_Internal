import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import sequelize from '../src/config/db.js';

import {
  eveningSwitchOnHeldState,
  isBeforeEveningSwitchOn,
  overviewOffReason,
  resolveOverviewLanternStatus,
} from '../src/controllers/analyticsController.js';

after(async () => {
  await sequelize.close().catch(() => {});
});

const myt = (hhmmss) => Date.parse(`2026-10-06T${hhmmss}+08:00`);

// Node 8F1B (Jalan Radin) on 6 Oct: lit by the node itself at 18:53, before
// its 19:00 switch-on -- lamp_ctrl 1 with no GPS time fix.
const litAt1853 = () => ({
  classification_authority: 'streetlight_rule_engine_v2',
  lifecycle_status: 'NORMAL',
  rule_id: 'R02',
  effective_command: 'ON',
  lamp_state: 'on',
  expected_lantern_on: false,
  pwr: 172.5,
  vrms: 245.08,
  irms: 0.736,
  latest_update_at: new Date(myt('18:53:22')).toISOString(),
});

test('the hold covers 18:00 up to the 19:00 switch-on, and nothing else', () => {
  assert.equal(isBeforeEveningSwitchOn(new Date(myt('17:59:59'))), false);
  assert.equal(isBeforeEveningSwitchOn(new Date(myt('18:00:00'))), true);
  assert.equal(isBeforeEveningSwitchOn(new Date(myt('18:59:59.999'))), true);
  assert.equal(isBeforeEveningSwitchOn(new Date(myt('19:00:00'))), false);
  assert.equal(isBeforeEveningSwitchOn(new Date(myt('03:00:00'))), false);
});

test('a lantern lit before 19:00 reads OFF until 19:00, then ON on the same reading', () => {
  assert.equal(resolveOverviewLanternStatus(litAt1853(), 'online', myt('18:58:00')), 'off');
  assert.equal(eveningSwitchOnHeldState(litAt1853(), 'on', myt('18:58:00')), 'on');
  // No new heartbeat: 19:00 alone turns it on.
  assert.equal(resolveOverviewLanternStatus(litAt1853(), 'online', myt('19:00:00')), 'on');
  assert.equal(eveningSwitchOnHeldState(litAt1853(), 'on', myt('19:00:00')), null);
});

test('DIM is held like ON', () => {
  assert.equal(eveningSwitchOnHeldState(litAt1853(), 'dim', myt('18:30:00')), 'dim');
});

test('a fault before 19:00 still shows as a fault', () => {
  // 982A on 6 Oct: lit at full mains at 18:43 with the node holding the lamp
  // off, so the engine raised R18 "won't switch off".
  const r17 = {
    ...litAt1853(),
    lifecycle_status: 'ACTIVE',
    active_rule_id: 'R18',
    rule_id: 'R18',
    effective_command: 'OFF',
    pwr: 205.2,
    latest_update_at: new Date(myt('18:43:42')).toISOString(),
  };
  // R18 is the controller's fault (Rule Matrix: Node Degraded), not the lamp's.
  assert.equal(resolveOverviewLanternStatus(r17, 'online', myt('18:45:00')), 'node_fault');
  assert.equal(eveningSwitchOnHeldState(r17, 'node_fault', myt('18:45:00')), null);
});

test('the switch-on carry-over is never held', () => {
  // The carry is only set once the node's own switch-on has passed, so it is
  // already past the moment the hold exists for.
  assert.equal(
    eveningSwitchOnHeldState({ ...litAt1853(), power_up_carry_state: 'on' }, 'on', myt('18:40:00')),
    null,
  );
});

test('a held lantern is counted as Scheduled OFF', () => {
  const point = {
    ...litAt1853(),
    status: 'off',
    data_freshness: 'FRESH',
    last_seen: litAt1853().latest_update_at,
    timetable_expected_on: false,
  };
  assert.equal(overviewOffReason(point, myt('18:58:00')), 'scheduled');
});
