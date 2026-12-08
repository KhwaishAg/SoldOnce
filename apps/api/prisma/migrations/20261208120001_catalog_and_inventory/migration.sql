CREATE TABLE products (
  sku         text PRIMARY KEY,
  name        text   NOT NULL,
  price_minor bigint NOT NULL CHECK (price_minor >= 0)
);

CREATE TABLE nodes (
  id   text PRIMARY KEY,
  type text             NOT NULL CHECK (type IN ('WAREHOUSE', 'STORE')),
  lat  double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng  double precision NOT NULL CHECK (lng BETWEEN -180 AND 180)
);

-- Stock per (sku, node). The CHECK constraints are invariants I1 to I3: the database itself
-- refuses a write that would oversell, go negative or dip into safety stock.
CREATE TABLE inventory (
  sku          text    NOT NULL REFERENCES products (sku),
  node_id      text    NOT NULL REFERENCES nodes (id),
  initial_qty  integer NOT NULL,
  on_hand      integer NOT NULL,
  reserved     integer NOT NULL DEFAULT 0,
  sold         integer NOT NULL DEFAULT 0,
  safety_stock integer NOT NULL DEFAULT 0,
  PRIMARY KEY (sku, node_id),
  CONSTRAINT inventory_non_negative CHECK (
    initial_qty >= 0 AND on_hand >= 0 AND reserved >= 0 AND sold >= 0 AND safety_stock >= 0
  ),
  -- I1: sold + reserved + free = initial_qty, where free = on_hand - reserved
  CONSTRAINT inventory_i1_adds_up CHECK (sold + reserved + (on_hand - reserved) = initial_qty),
  -- I2: on_hand >= reserved
  CONSTRAINT inventory_i2_reserved_within_on_hand CHECK (on_hand >= reserved),
  -- I3: free >= safety_stock
  CONSTRAINT inventory_i3_safety_stock CHECK (on_hand - reserved >= safety_stock)
);
