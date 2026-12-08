CREATE TABLE orders (
  id             uuid PRIMARY KEY,
  reservation_id uuid        NOT NULL UNIQUE REFERENCES reservations (id),
  status         text        NOT NULL CHECK (status IN (
    'PAYMENT_PENDING', 'PAYMENT_UNKNOWN', 'PAID', 'ALLOCATED', 'CONFIRMED',
    'PAYMENT_DECLINED', 'COMPENSATING', 'FAILED', 'NEEDS_REVIEW'
  )),
  total_minor    bigint      NOT NULL CHECK (total_minor >= 0),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE order_lines (
  order_id uuid    NOT NULL REFERENCES orders (id),
  sku      text    NOT NULL REFERENCES products (sku),
  qty      integer NOT NULL CHECK (qty > 0),
  PRIMARY KEY (order_id, sku)
);

-- One row per order. Every transition is UPDATE ... WHERE order_id = $1 AND version = $2.
-- STARTED is never stored: it exists only inside the transaction that creates the saga.
CREATE TABLE sagas (
  order_id     uuid PRIMARY KEY REFERENCES orders (id),
  state        text        NOT NULL CHECK (state IN (
    'PAYMENT_PENDING', 'PAID', 'PAYMENT_DECLINED', 'PAYMENT_UNKNOWN', 'NEEDS_REVIEW',
    'ALLOCATED', 'CONFIRMED', 'COMPENSATING', 'FAILED'
  )),
  version      integer     NOT NULL DEFAULT 0 CHECK (version >= 0),
  lease_owner  text,
  lease_until  timestamptz,
  next_run_at  timestamptz NOT NULL DEFAULT now(),
  attempts     integer     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  CONSTRAINT sagas_lease_pair CHECK ((lease_owner IS NULL) = (lease_until IS NULL))
);

-- recovery claims non-terminal sagas whose lease has expired
CREATE INDEX sagas_recovery_idx ON sagas (state, lease_until)
  WHERE state NOT IN ('CONFIRMED', 'PAYMENT_DECLINED', 'FAILED');

CREATE TABLE saga_steps (
  id         bigserial PRIMARY KEY,
  order_id   uuid        NOT NULL REFERENCES orders (id),
  from_state text,
  to_state   text        NOT NULL,
  replica    text        NOT NULL,
  at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX saga_steps_order_idx ON saga_steps (order_id, id);

CREATE TABLE payments (
  reference    text PRIMARY KEY,
  order_id     uuid        NOT NULL REFERENCES orders (id),
  status       text        NOT NULL CHECK (status IN (
    'PENDING', 'CHARGED', 'DECLINED', 'UNKNOWN', 'VOIDED', 'REFUNDED'
  )),
  amount_minor bigint      NOT NULL CHECK (amount_minor >= 0),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX payments_order_idx ON payments (order_id);
