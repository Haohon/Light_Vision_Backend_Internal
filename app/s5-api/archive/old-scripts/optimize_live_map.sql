-- Live Map performance fix.
--
-- ANALYTICS_NODES_CTE filters heartbeats with upper(hb.node_id) = upper(...).
-- Wrapping the column in a function makes the existing plain index on
-- (node_id, created_at) unusable, so each of the two LATERAL subqueries fell
-- back to a parallel sequential scan over ~353k heartbeat rows, per device row.
-- Measured: 60ms per lookup seq-scanned vs 0.064ms index-scanned, which is the
-- bulk of the ~11.7s the CTE took to return 44 rows.
--
-- This functional index matches the expression the query actually uses, so the
-- existing SQL can use an index with no code change. Additive and reversible:
--   DROP INDEX public.heartbeats_upper_node_created_idx;
CREATE INDEX CONCURRENTLY IF NOT EXISTS heartbeats_upper_node_created_idx
  ON public.heartbeats (upper(node_id), created_at);

-- Same expression pattern, much smaller tables, but free to cover.
CREATE INDEX CONCURRENTLY IF NOT EXISTS latest_heartbeats_upper_node_idx
  ON public.latest_heartbeats (upper(node_id));
