CREATE TABLE allocations (
  order_id    uuid             NOT NULL REFERENCES orders (id),
  sku         text             NOT NULL,
  node_id     text             NOT NULL,
  qty         integer          NOT NULL CHECK (qty > 0),
  distance_km double precision NOT NULL CHECK (distance_km >= 0),
  PRIMARY KEY (order_id, sku, node_id),
  FOREIGN KEY (sku, node_id) REFERENCES inventory (sku, node_id)
);

CREATE TABLE allocation_runs (
  id          bigserial PRIMARY KEY,
  order_id    uuid        NOT NULL REFERENCES orders (id),
  algorithm   text        NOT NULL,
  optimal     boolean     NOT NULL,
  explored    integer     NOT NULL CHECK (explored >= 0),
  duration_ms integer     NOT NULL CHECK (duration_ms >= 0),
  explanation jsonb       NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX allocation_runs_order_idx ON allocation_runs (order_id);
