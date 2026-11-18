import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  MAP_HEX_MID_LAT,
  MAP_HEX_ORIGIN_LAT,
  MAP_HEX_ORIGIN_LNG,
  MAP_HEX_RADIUS_METERS,
  mapHexCoordinates,
  mapHexDistance,
} from '../src/utils/mapHexGrid.js';

/*
 * The map's hex grid: the 3D issue columns' cells (frontend getHexBin, 45 m)
 * and, since 4 Nov, the late power ON peers. The cells below are the ones the
 * frontend's getHexBin gives for the same positions (checked 4 Nov), so a
 * change on either side shows up here.
 */
test('the cells are the ones the map draws its columns in', () => {
  for (const [lng, lat, cell] of [
    [101.65441, 3.06831, [224, 278]], // 010E, Seputeh
    [101.6547, 3.06859, [224, 278]], // 010F, its neighbour: the same cell
    [101.71, 3.15, [236, 412]],
    [101.6, 3.0, [203, 165]],
    [101.73, 3.2, [223, 495]],
    [101.4, 2.9, [0, 0]],
  ])
    assert.deepEqual(mapHexCoordinates(lng, lat), cell, `${lng},${lat}`);
});

test('cells apart: 0 the same, 1 for each of the six touching, 2 beyond', () => {
  assert.equal(mapHexDistance([5, 5], [5, 5]), 0);
  for (const [dq, dr] of [
    [1, 0],
    [1, -1],
    [0, -1],
    [-1, 0],
    [-1, 1],
    [0, 1],
  ])
    assert.equal(mapHexDistance([5, 5], [5 + dq, 5 + dr]), 1);
  assert.equal(mapHexDistance([5, 5], [7, 5]), 2);
  assert.equal(mapHexDistance([5, 5], [6, 6]), 2);
});

const frontend = (() => {
  try {
    return {
      geo: readFileSync('/opt/s5/my-react-project/src/features/map/mapGeoJson.js', 'utf8'),
      settings: readFileSync(
        '/opt/s5/my-react-project/src/features/map/mapViewSettings.js',
        'utf8',
      ),
    };
  } catch {
    return null;
  }
})();

test('the frontend uses the same radius, origin and latitude', { skip: !frontend }, () => {
  assert.match(
    frontend.settings,
    new RegExp(`CITY_ISSUE_HEX_RADIUS_M = ${MAP_HEX_RADIUS_METERS};`),
  );
  assert.match(frontend.geo, new RegExp(`HEX_GRID_ORIGIN_LNG = ${MAP_HEX_ORIGIN_LNG};`));
  assert.match(frontend.geo, new RegExp(`HEX_GRID_ORIGIN_LAT = ${MAP_HEX_ORIGIN_LAT};`));
  assert.match(frontend.geo, new RegExp(`KL_MID_LAT = ${MAP_HEX_MID_LAT};`));
});
