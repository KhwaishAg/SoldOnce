-- Every response point of a checkout saga finds its key by (route, resource_id). Without this
-- index that lookup scans the whole table, which grows by one row per request.
CREATE INDEX idempotency_records_route_resource_idx
  ON idempotency_records (route, resource_id)
  WHERE resource_id IS NOT NULL;
