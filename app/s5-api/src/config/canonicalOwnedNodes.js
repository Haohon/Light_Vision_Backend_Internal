// src/config/canonicalOwnedNodes.js
//
// Which nodes have been migrated off the SELMOS poll and onto the canonical
// Kafka heartbeat stream. See canonical_owned_nodes.json for the list itself
// and CANONICAL_HEARTBEAT_FLOW.md for how the overlay works.
//
// The list says *which* nodes are migrated; the canonical stream says what
// their telemetry is. It deliberately does not say where they are: the
// canonical schema carries no coordinates, so each node's SELMOS row is still
// the source of lat/lon, lantern_id and parliament.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const catalog = require('./canonical_owned_nodes.json');

const normalize = (value) =>
  String(value || '')
    .trim()
    .replace(/^0x/i, '')
    .toUpperCase();

const OWNED = new Set();
const GATEWAYS = [];
for (const gateway of catalog.gateways || []) {
  const nodes = [];
  for (const node of gateway.nodes || []) {
    const key = normalize(node);
    if (key) {
      OWNED.add(key);
      nodes.push(key);
    }
  }
  GATEWAYS.push({
    gateway_id: String(gateway.gateway_id || '').trim(),
    label: gateway.label || null,
    parliament: gateway.parliament || null,
    nodes,
  });
}

// Escape hatch for staging/rollback without editing the list: setting
// CANONICAL_OWNED_NODES_ENABLED=false hands every node straight back to SELMOS.
const ENABLED = !['0', 'false', 'no', 'off'].includes(
  String(process.env.CANONICAL_OWNED_NODES_ENABLED || 'true')
    .trim()
    .toLowerCase(),
);

// Nodes adopted automatically from the Kafka stream since this list was last
// edited (canonicalNodeAdoptionService). They are owned exactly like listed
// nodes; the service loads them from canonical_node_adoptions at startup and
// adds each node it adopts, so a new gateway needs no edit here.
const ADOPTED = new Set();

export function setAdoptedCanonicalNodes(nodeIds = []) {
  ADOPTED.clear();
  for (const node of nodeIds) {
    const key = normalize(node);
    if (key) ADOPTED.add(key);
  }
}

export function isCanonicalOwnedNode(...identities) {
  if (!ENABLED) return false;
  return identities.some((identity) => {
    const key = normalize(identity);
    return key !== '' && (OWNED.has(key) || ADOPTED.has(key));
  });
}

export function canonicalOwnedNodeIds() {
  return [...new Set([...OWNED, ...ADOPTED])];
}

// Per gateway, for the position handover in migrateCanonicalOwnedNodesToDevices.js,
// which stamps each node's devices row with the gateway it hangs off.
export function canonicalOwnedGateways() {
  return GATEWAYS.map((gateway) => ({ ...gateway, nodes: [...gateway.nodes] }));
}

export function canonicalOwnedNodeCount() {
  return ENABLED ? canonicalOwnedNodeIds().length : 0;
}

export function isCanonicalOwnershipEnabled() {
  return ENABLED;
}

console.log(
  `[canonical-owned] ${OWNED.size} node(s) take telemetry from the canonical stream` +
    `${ENABLED ? '' : ' (disabled by CANONICAL_OWNED_NODES_ENABLED)'}`,
);
