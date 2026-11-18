/*
 * The map's hex grid: the cells the Live Map's 3D issue columns are binned in
 * (frontend mapGeoJson.getHexBin with CITY_ISSUE_HEX_RADIUS_M), and the
 * density bins the overview sends for them (overviewSnapshot). Pointy-top
 * cells of a 45 m radius, axial coordinates (q, r) counted from a fixed
 * origin west and south of Kuala Lumpur, on a flat projection at KL's
 * latitude. Change nothing here without the frontend's copy: a column clicked
 * on the map has to be the same cell the server counted.
 *
 * Also the peers of a late power ON lantern (latePowerOnService, user 4 Nov):
 * the late lanterns in its own cell or one of the six around it.
 */
export const MAP_HEX_RADIUS_METERS = 45;
export const MAP_HEX_ORIGIN_LNG = 101.4;
export const MAP_HEX_ORIGIN_LAT = 2.9;
export const MAP_HEX_MID_LAT = 3.14;
const METERS_PER_DEGREE_LAT = 111320;
const METERS_PER_DEGREE_LNG = METERS_PER_DEGREE_LAT * Math.cos((MAP_HEX_MID_LAT * Math.PI) / 180);

// The [q, r] of the cell holding (lng, lat).
export function mapHexCoordinates(lng, lat, radiusMeters = MAP_HEX_RADIUS_METERS) {
  const dx = (lng - MAP_HEX_ORIGIN_LNG) * METERS_PER_DEGREE_LNG;
  const dy = (lat - MAP_HEX_ORIGIN_LAT) * METERS_PER_DEGREE_LAT;
  const q = ((Math.sqrt(3) / 3) * dx - (1 / 3) * dy) / radiusMeters;
  const r = ((2 / 3) * dy) / radiusMeters;
  const s = -q - r;
  let roundedQ = Math.round(q);
  let roundedR = Math.round(r);
  const roundedS = Math.round(s);
  const qDiff = Math.abs(roundedQ - q);
  const rDiff = Math.abs(roundedR - r);
  const sDiff = Math.abs(roundedS - s);
  if (qDiff > rDiff && qDiff > sDiff) roundedQ = -roundedR - roundedS;
  else if (rDiff > sDiff) roundedR = -roundedQ - roundedS;
  return [roundedQ, roundedR];
}

// How many cells apart two cells are: 0 the same, 1 touching.
export function mapHexDistance([q1, r1], [q2, r2]) {
  return (Math.abs(q1 - q2) + Math.abs(r1 - r2) + Math.abs(q1 + r1 - q2 - r2)) / 2;
}
