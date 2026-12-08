CREATE TABLE reservations (
  id          uuid PRIMARY KEY,
  customer_id text             NOT NULL,
  status      text             NOT NULL CHECK (status IN ('HELD', 'LOCKED', 'EXPIRED', 'RELEASED', 'CONSUMED')),
  -- the customer's location, kept because allocation at checkout needs it
  lat         double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng         double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  expires_at  timestamptz      NOT NULL,
  created_at  timestamptz      NOT NULL DEFAULT now()
);

-- the expiry sweeper scans HELD rows by expires_at
CREATE INDEX reservations_status_expires_at_idx ON reservations (status, expires_at);

CREATE TABLE reservation_lines (
  reservation_id uuid    NOT NULL REFERENCES reservations (id),
  sku            text    NOT NULL,
  node_id        text    NOT NULL,
  qty            integer NOT NULL CHECK (qty > 0),
  PRIMARY KEY (reservation_id, sku, node_id),
  FOREIGN KEY (sku, node_id) REFERENCES inventory (sku, node_id)
);

-- I4 checks sum the lines of open holds per (sku, node)
CREATE INDEX reservation_lines_stock_idx ON reservation_lines (sku, node_id);
