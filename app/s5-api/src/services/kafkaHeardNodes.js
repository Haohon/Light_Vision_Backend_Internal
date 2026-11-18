/*
 * Which lanterns the gateway feed (Kafka, CANONICAL_HEARTBEAT_V1) has carried,
 * held in memory so a request can answer that without reading
 * canonical_node_observations.
 *
 * The lantern drawer asks for each lantern's newest Kafka reading. That table
 * has no index on data_source per identity, so for a lantern Kafka never
 * carried the lookup walks every one of its SELMOS rows -- ~96 a day since
 * July, thousands of random reads on the 200-IOPS disk. Asking this set first
 * answers those lanterns at no cost.
 *
 * Filled at first use from canonical_node_adoptions (every node the adoption
 * job has heard since 7 Oct, adopted or skipped) and the owned-node list, and
 * by the Kafka consumer for every message after that.
 */
import { canonicalOwnedNodeIds } from '../config/canonicalOwnedNodes.js';
import CanonicalNodeAdoption from '../models/CanonicalNodeAdoption.js';

const norm = (value) =>
  String(value ?? '')
    .trim()
    .replace(/^0x/i, '')
    .toUpperCase();

const HEARD = new Set();
let loading = null;

export function noteKafkaHeard(...identities) {
  for (const identity of identities) {
    const key = norm(identity);
    if (key) HEARD.add(key);
  }
}

export function loadKafkaHeardNodes() {
  if (!loading) {
    loading = CanonicalNodeAdoption.findAll({ attributes: ['node_id', 'lantern_id'], raw: true })
      .then((rows) => {
        rows.forEach((row) => noteKafkaHeard(row.node_id, row.lantern_id));
        noteKafkaHeard(...canonicalOwnedNodeIds());
        return HEARD.size;
      })
      .catch((error) => {
        // Retried on the next request rather than leaving the set half empty.
        loading = null;
        throw error;
      });
  }
  return loading;
}

export async function isKafkaHeard(identities = []) {
  await loadKafkaHeardNodes().catch((error) => {
    console.warn('[kafka-heard] could not load heard nodes:', error.message);
  });
  return identities.some((identity) => HEARD.has(norm(identity)));
}

// Read the adoption table again (16 Nov 2026): a copy taking over from a
// running one (runtime/leadership.js) may have loaded it before the other
// copy adopted more nodes. The set only grows, so nothing is lost meanwhile.
export function reloadKafkaHeardNodes() {
  loading = null;
  return loadKafkaHeardNodes();
}
