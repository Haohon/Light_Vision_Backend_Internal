// SELMOS reuses placeholder lantern_ids across thousands of physically
// distinct nodes. Measured 2026-10-01: DEFAULT x1,842, '1' x468, NULL x74,
// '2' x67 -- 2,451 lanterns. Keyed on lantern_id, every one of them shared a
// single rule-state row (identity 'DEFAULT' was last written by node 5E53),
// so the map drew all 1,842 with one lantern's verdict, and a reading for any
// of them overwrote the others'. node_id is the table's primary key and the
// only stable identity these nodes have; lantern_id stays a display label.
//
// Same set as migrateCanonicalOwnedNodesToDevices.js.
export const PLACEHOLDER_LANTERN_IDS = Object.freeze(
  new Set(['', '0', '1', '2', '3', 'DEFAULT', 'NULL', 'NONE', 'N/A', '-']),
);

export function isPlaceholderLanternId(value) {
  return PLACEHOLDER_LANTERN_IDS.has(
    String(value ?? '')
      .trim()
      .toUpperCase(),
  );
}

// The lantern_id to identify a lantern by: its own, unless that is a
// placeholder, in which case its node_id.
export function usableLanternId(value, nodeId) {
  const token = String(value ?? '').trim();
  if (!token || isPlaceholderLanternId(token)) return nodeId ?? null;
  return token;
}
