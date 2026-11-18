import assert from 'node:assert/strict';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';

import {
  NotStorableError,
  decodeStored,
  encodeStored,
  isFillHour,
  packStored,
  storeLogicOf,
  unpackStored,
} from '../src/services/historicalNightStore.js';

// The shapes a night's inputs take: Maps of Maps keyed by hour, rows with
// Dates, Sets, arrays of plain objects, and the odd missing value.
const sampleNight = () => {
  const hour = Date.UTC(2026, 10, 4, 10);
  const nullProto = Object.create(null);
  nullProto.kind = 'bare';
  return {
    heardHours: new Map([
      ['6224', new Set([hour, hour + 3_600_000])],
      ['61CD', new Set()],
    ]),
    readingsByHour: new Map([
      [
        hour,
        new Map([
          [
            '6224',
            {
              identity_key: '6224',
              bucket: new Date(hour),
              source_timestamp: new Date(hour + 61_000),
              power_w: 31.5,
              ctrl_mode: null,
              lamp_ctrl: undefined,
            },
          ],
        ]),
      ],
    ]),
    issuesByHour: new Map([[hour, new Map([['6224|R08', 'R08']])]]),
    transitions: new Map([['6224', [{ at: new Date(hour), state: 'OFF' }]]]),
    groups: [{ id: 'g1', members: ['6224', '61CD'], since: new Date(hour) }],
    outputs: new Map(),
    lateLists: [new Map([['6224', { status: 'late', delayMinutes: 21 }]]), new Map()],
    odd: [NaN, Infinity, -Infinity, -0, 0, '', false, null, undefined, 12n, nullProto],
    $m: ['looks like a tag', 'but is data'],
  };
};

test('a kept night reads back exactly as it was built', async () => {
  const night = sampleNight();
  const roundTrip = decodeStored(JSON.parse(JSON.stringify(encodeStored(night))));
  assert.ok(isDeepStrictEqual(roundTrip, night), 'codec round trip');
  const unpacked = await unpackStored(await packStored(night));
  assert.ok(isDeepStrictEqual(unpacked, night), 'gzip round trip');
  // The details deepStrictEqual would gloss over if they went wrong.
  assert.ok(unpacked.heardHours instanceof Map);
  assert.ok(unpacked.heardHours.get('6224') instanceof Set);
  assert.ok(
    unpacked.readingsByHour.get(Date.UTC(2026, 10, 4, 10)).get('6224').bucket instanceof Date,
  );
  assert.ok('lamp_ctrl' in unpacked.readingsByHour.get(Date.UTC(2026, 10, 4, 10)).get('6224'));
  assert.ok(Object.is(unpacked.odd[3], -0));
  // node's deep equality calls two invalid Dates different, so this one alone.
  const invalid = await unpackStored(await packStored({ at: new Date(NaN) }));
  assert.ok(invalid.at instanceof Date && Number.isNaN(invalid.at.getTime()));
});

test('anything that is not plain data is refused, so such a night is simply not kept', () => {
  class Row {
    constructor() {
      this.a = 1;
    }
  }
  assert.throws(() => encodeStored({ row: new Row() }), NotStorableError);
  assert.throws(() => encodeStored([Buffer.from('x')]), NotStorableError);
  assert.throws(() => encodeStored(new Map([['f', () => 1]])), NotStorableError);
  assert.throws(() => encodeStored({ s: Symbol('x') }), NotStorableError);
});

test('the code version follows the loaders and the revision', () => {
  const a = () => 1;
  const b = () => 2;
  assert.equal(storeLogicOf(a, b), storeLogicOf(a, b));
  assert.notEqual(
    storeLogicOf(a, b),
    storeLogicOf(a, () => 3),
  );
  assert.match(storeLogicOf(a), /^[0-9a-f]{40}$/);
});

test('the background fill only runs in the quiet windows (MYT)', () => {
  const at = (h, m) => Date.UTC(2026, 10, 13, h - 8, m);
  assert.equal(isFillHour(at(10, 29)), false);
  assert.equal(isFillHour(at(10, 30)), true);
  assert.equal(isFillHour(at(13, 19)), true);
  assert.equal(isFillHour(at(13, 20)), false, 'backup window');
  assert.equal(isFillHour(at(14, 29)), false);
  assert.equal(isFillHour(at(14, 30)), true);
  assert.equal(isFillHour(at(16, 59)), true);
  assert.equal(isFillHour(at(17, 0)), false, 'evening');
  assert.equal(isFillHour(at(2, 0)), false, 'night');
});
