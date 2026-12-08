CREATE TABLE idempotency_records (
  client_id     text        NOT NULL CHECK (char_length(client_id) BETWEEN 1 AND 64),
  route         text        NOT NULL,
  key           text        NOT NULL CHECK (char_length(key) BETWEEN 1 AND 255),
  request_hash  text        NOT NULL,
  status        text        NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED')),
  response_code integer,
  response_body jsonb,
  resource_id   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, route, key),
  CONSTRAINT idempotency_completed_has_response CHECK (
    status <> 'COMPLETED' OR (response_code IS NOT NULL AND response_body IS NOT NULL)
  )
);

-- Append-only movement log. Replaying it rebuilds on_hand, reserved and sold (I5):
--   SEED, ADJUST : on_hand  += qty                       (ADJUST may be negative)
--   HOLD         : reserved += qty
--   RELEASE      : reserved -= qty
--   MOVE         : reserved += qty                       (negative at the old node, positive at the new)
--   SALE         : on_hand -= qty, reserved -= qty, sold += qty
CREATE TABLE stock_ledger (
  id           bigserial PRIMARY KEY,
  sku          text        NOT NULL,
  node_id      text        NOT NULL,
  type         text        NOT NULL CHECK (type IN ('SEED', 'HOLD', 'RELEASE', 'MOVE', 'SALE', 'ADJUST')),
  qty          integer     NOT NULL CHECK (qty <> 0),
  reference_id text        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (sku, node_id) REFERENCES inventory (sku, node_id),
  CONSTRAINT stock_ledger_qty_sign CHECK (type IN ('ADJUST', 'MOVE') OR qty > 0)
);

CREATE INDEX stock_ledger_stock_idx ON stock_ledger (sku, node_id, id);
CREATE INDEX stock_ledger_reference_idx ON stock_ledger (reference_id);

CREATE FUNCTION stock_ledger_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'stock_ledger is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER stock_ledger_no_update_delete
  BEFORE UPDATE OR DELETE ON stock_ledger
  FOR EACH ROW EXECUTE FUNCTION stock_ledger_append_only();
