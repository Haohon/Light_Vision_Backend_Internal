import test from 'node:test';
import assert from 'node:assert/strict';

import {
  faultIntervalsOf,
  faultSpansIn,
  lateVerdictsOf,
  nightHistory,
  openAt,
  statusCheckMs,
} from '../src/controllers/incidentNightMapController.js';

/*
 * The incident map's status rules (user, 3 Dec 2026), on the lanterns the
 * rules were agreed on: 4CC9, F14C, 61DC, 5DD6, 6AAF and 8EA6, night of
 * 1 Dec 2026 and the six nights before it.
 */

const at = (text) => `${text.replace(' ', 'T')}:00+08:00`;
const ms = (text) => Date.parse(at(text));
const ev = (rule_id, transition, when) => ({ rule_id, transition, occurred_at: at(when) });
const EVENINGS = [
  '2026-11-25',
  '2026-11-26',
  '2026-11-27',
  '2026-11-28',
  '2026-11-29',
  '2026-11-30',
  '2026-12-01',
];
// 27 and 28 Nov have no data at all (the server move).
const COVERED = new Set(EVENINGS.filter((day) => day !== '2026-11-27' && day !== '2026-11-28'));
const LATER = ms('2026-12-03 12:00');
const NIGHT_FROM = ms('2026-12-01 19:00');
const NIGHT_TO = ms('2026-12-02 07:00');

const history = (spans, extra = {}) =>
  nightHistory({ spans, evenings: EVENINGS, covered: COVERED, nowMs: LATER, ...extra });

test('a rule handed to another rule stays one fault; open faults stay open', () => {
  const spans = faultIntervalsOf([
    ev('R08', 'ACTIVATED', '2026-11-30 19:43'),
    ev('R08', 'RESOLVED_REPLACED', '2026-12-01 06:59'),
    ev('R12', 'ACTIVATED', '2026-12-01 06:59'),
    ev('R12', 'RESOLVED_REPLACED', '2026-12-01 19:43'),
    ev('R08', 'ACTIVATED', '2026-12-01 19:43'),
  ]);
  assert.deepEqual(
    spans.map((span) => [span.ruleId, span.toMs === Infinity]),
    [
      ['R08', false],
      ['R12', false],
      ['R08', true],
    ],
  );
});

test('a fault shorter than 10 minutes is not an incident (6AAF)', () => {
  const spans = faultIntervalsOf([
    ev('R12', 'ACTIVATED', '2026-12-01 19:00'),
    ev('R12', 'RESOLVED', '2026-12-01 19:01'),
  ]);
  assert.equal(faultSpansIn(spans, NIGHT_FROM, NIGHT_TO).length, 0);
});

test('the night is judged at 06:50, before the feeders switch off (8EA6)', () => {
  assert.equal(statusCheckMs(NIGHT_TO, LATER), ms('2026-12-02 06:50'));
  // While the night is still running, it is judged now.
  assert.equal(statusCheckMs(NIGHT_TO, ms('2026-12-01 23:00')), ms('2026-12-01 23:00'));
  const spans = faultIntervalsOf([ev('R12', 'ACTIVATED', '2026-12-02 06:59')]);
  assert.equal(openAt(spans, statusCheckMs(NIGHT_TO, LATER)).length, 0);
});

test('faulty every night with data is Continuous, even across the no-data nights (4CC9)', () => {
  const spans = faultIntervalsOf([ev('R08', 'ACTIVATED', '2026-11-25 19:43')]);
  assert.deepEqual(history(spans), { pattern: 'FF??FFF', runs: 1, history: 'continuous' });
});

test('faulty, a clean night, faulty again is Reoccurring (F14C)', () => {
  const spans = faultIntervalsOf([
    ev('R12', 'ACTIVATED', '2026-11-26 05:07'),
    ev('R12', 'RESOLVED', '2026-11-29 18:45'),
    ev('R10', 'ACTIVATED', '2026-12-01 19:07'),
    ev('R10', 'RESOLVED', '2026-12-01 22:05'),
  ]);
  assert.deepEqual(history(spans), { pattern: 'FF??..F', runs: 2, history: 'reoccurring' });
});

test('a first fault on the selected night is New (61DC)', () => {
  const spans = faultIntervalsOf([ev('R08', 'ACTIVATED', '2026-12-01 19:06')]);
  assert.deepEqual(history(spans), { pattern: '..??..F', runs: 1, history: 'new' });
});

test('late power ON counts as a fault night; three separate runs (5DD6)', () => {
  const lateEvenings = new Set(['2026-11-25', '2026-11-29', '2026-12-01']);
  assert.deepEqual(history([], { lateEvenings }), {
    pattern: 'F.??F.F',
    runs: 3,
    history: 'reoccurring',
  });
});

test('a night the lantern sent nothing is not a clean night', () => {
  const spans = faultIntervalsOf([
    ev('R10', 'ACTIVATED', '2026-11-25 20:00'),
    ev('R10', 'RESOLVED', '2026-11-25 23:00'),
  ]);
  // 26 Nov has a stored report and this lantern is not in it.
  const reporting = new Map([['2026-11-26', new Set(['OTHER'])]]);
  const night = history(spans, { reporting, keys: ['5D8B'] });
  assert.equal(night.pattern, 'F???..F');
  assert.equal(night.history, 'reoccurring');
  const silent = history(spans, {
    reporting: new Map(EVENINGS.slice(1, 6).map((day) => [day, new Set()])),
    keys: ['5D8B'],
  });
  assert.equal(silent.pattern, 'F?????F');
  assert.equal(silent.history, 'continuous');
});

test('late power ON verdicts remember each evening', () => {
  const verdict = { status: 'late', powerUpAt: at('2026-11-25 20:30') };
  const lateDec = { status: 'late', powerUpAt: at('2026-12-01 20:30') };
  const result = lateVerdictsOf(
    ['2026-11-25', '2026-12-01'],
    [new Map([['5dd6', verdict]]), new Map([['5dd6', lateDec]])],
  );
  assert.deepEqual([...result.nights.get('5DD6')], ['2026-11-25', '2026-12-01']);
  assert.equal(result.count.get('5DD6'), 2);
});
