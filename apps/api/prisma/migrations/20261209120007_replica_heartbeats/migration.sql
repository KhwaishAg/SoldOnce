-- One row per API replica, refreshed every few seconds. The dashboard needs it because /health
-- through nginx only ever reaches one replica at a time.
CREATE TABLE replica_heartbeats (
  replica    text PRIMARY KEY,
  started_at timestamptz NOT NULL,
  last_seen  timestamptz NOT NULL
);
