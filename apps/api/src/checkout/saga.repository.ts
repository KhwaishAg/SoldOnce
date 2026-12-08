import { Queryable } from '../common/database.service';

export type SagaState =
  | 'PAYMENT_PENDING'
  | 'PAID'
  | 'PAYMENT_DECLINED'
  | 'PAYMENT_UNKNOWN'
  | 'NEEDS_REVIEW'
  | 'ALLOCATED'
  | 'CONFIRMED'
  | 'COMPENSATING'
  | 'FAILED';

export const TERMINAL: ReadonlySet<SagaState> = new Set([
  'CONFIRMED',
  'PAYMENT_DECLINED',
  'FAILED',
]);

export interface SagaRow {
  orderId: string;
  state: SagaState;
  version: number;
  leaseOwner: string | null;
  attempts: number;
}

export interface OrderRow {
  id: string;
  reservationId: string;
  status: string;
  totalMinor: number;
}

/**
 * HELD -> LOCKED for checkout, only while the hold has not expired. The expiry sweeper changes
 * HELD -> EXPIRED under the same row lock, so exactly one of them wins.
 */
export async function lockReservation(q: Queryable, reservationId: string): Promise<boolean> {
  const res = await q.query(
    `UPDATE reservations SET status = 'LOCKED'
     WHERE id = $1 AND status = 'HELD' AND expires_at > clock_timestamp()`,
    [reservationId],
  );
  return res.rowCount === 1;
}

export async function reservationState(
  q: Queryable,
  reservationId: string,
): Promise<{ status: string; expired: boolean } | null> {
  const { rows } = await q.query(
    `SELECT status, expires_at <= clock_timestamp() AS expired FROM reservations WHERE id = $1`,
    [reservationId],
  );
  return rows.length === 0 ? null : { status: rows[0].status, expired: rows[0].expired };
}

/** Order lines and total from the reservation's lines, priced from products. */
export async function insertOrder(
  q: Queryable,
  orderId: string,
  reservationId: string,
): Promise<number> {
  const { rows } = await q.query(
    `WITH lines AS (
       SELECT l.sku, sum(l.qty)::int AS qty FROM reservation_lines l WHERE l.reservation_id = $2 GROUP BY l.sku
     ), total AS (
       SELECT COALESCE(sum(lines.qty * p.price_minor), 0)::bigint AS total_minor
       FROM lines JOIN products p ON p.sku = lines.sku
     ), ins AS (
       INSERT INTO orders (id, reservation_id, status, total_minor)
       SELECT $1, $2, 'PAYMENT_PENDING', total_minor FROM total
       RETURNING total_minor
     )
     SELECT total_minor FROM ins`,
    [orderId, reservationId],
  );
  await q.query(
    `INSERT INTO order_lines (order_id, sku, qty)
     SELECT $1, sku, sum(qty)::int FROM reservation_lines WHERE reservation_id = $2 GROUP BY sku`,
    [orderId, reservationId],
  );
  return Number(rows[0].total_minor);
}

export async function insertPayment(
  q: Queryable,
  reference: string,
  orderId: string,
  amountMinor: number,
) {
  await q.query(
    `INSERT INTO payments (reference, order_id, status, amount_minor) VALUES ($1, $2, 'PENDING', $3)`,
    [reference, orderId, amountMinor],
  );
}

/** Creates the saga already in PAYMENT_PENDING, leased to this replica. */
export async function insertSaga(
  q: Queryable,
  orderId: string,
  owner: string,
  leaseSeconds: number,
) {
  await q.query(
    `INSERT INTO sagas (order_id, state, version, lease_owner, lease_until, next_run_at, attempts)
     VALUES ($1, 'PAYMENT_PENDING', 0, $2, clock_timestamp() + make_interval(secs => $3), clock_timestamp(), 0)`,
    [orderId, owner, leaseSeconds],
  );
}

export async function appendStep(
  q: Queryable,
  orderId: string,
  from: string | null,
  to: string,
  replica: string,
) {
  await q.query(
    `INSERT INTO saga_steps (order_id, from_state, to_state, replica) VALUES ($1, $2, $3, $4)`,
    [orderId, from, to, replica],
  );
}

/**
 * Moves the saga to `to`, but only if nobody changed it since we read `version` and we still hold
 * an unexpired lease. Returns false otherwise, and the caller must change nothing else.
 * `keepLease` false clears the lease, for terminal states and states a worker picks up later
 * (after `delayMs`).
 */
export async function transition(
  q: Queryable,
  s: {
    orderId: string;
    version: number;
    owner: string;
    to: SagaState;
    keepLease: boolean;
    delayMs?: number;
  },
): Promise<boolean> {
  const res = await q.query(
    `UPDATE sagas
     SET state = $4, version = version + 1,
         lease_owner = CASE WHEN $5 THEN lease_owner END,
         lease_until = CASE WHEN $5 THEN lease_until END,
         next_run_at = clock_timestamp() + make_interval(secs => $6::float8 / 1000)
     WHERE order_id = $1 AND version = $2 AND lease_owner = $3 AND lease_until > clock_timestamp()`,
    [s.orderId, s.version, s.owner, s.to, s.keepLease, s.delayMs ?? 0],
  );
  return res.rowCount === 1;
}

/**
 * Gives the saga back, unchanged, to be tried again after `delayMs`. Same version and lease check
 * as a transition, so a stale worker cannot reschedule a saga it no longer owns.
 */
export async function reschedule(
  q: Queryable,
  s: { orderId: string; version: number; owner: string; delayMs: number },
): Promise<boolean> {
  const res = await q.query(
    `UPDATE sagas
     SET version = version + 1, lease_owner = NULL, lease_until = NULL,
         next_run_at = clock_timestamp() + make_interval(secs => $4::float8 / 1000)
     WHERE order_id = $1 AND version = $2 AND lease_owner = $3 AND lease_until > clock_timestamp()`,
    [s.orderId, s.version, s.owner, s.delayMs],
  );
  return res.rowCount === 1;
}

/**
 * FR-9. Claims sagas that are not finished, whose lease is gone (expired, or released for a later
 * retry) and whose retry time has come. SKIP LOCKED means two workers never claim the same saga.
 * The claim bumps the version, so the previous owner's late writes all fail their version check.
 */
export async function claimDue(
  q: Queryable,
  owner: string,
  leaseSeconds: number,
  limit: number,
): Promise<Array<{ orderId: string; state: SagaState; previousOwner: string | null }>> {
  const { rows } = await q.query(
    `WITH due AS (
       SELECT order_id, lease_owner AS previous_owner FROM sagas
       WHERE state NOT IN ('CONFIRMED', 'PAYMENT_DECLINED', 'FAILED')
         AND (lease_until IS NULL OR lease_until < clock_timestamp())
         AND next_run_at <= clock_timestamp()
       ORDER BY next_run_at
       LIMIT $3
       FOR UPDATE SKIP LOCKED
     )
     UPDATE sagas s
     SET lease_owner = $1, lease_until = clock_timestamp() + make_interval(secs => $2),
         version = s.version + 1, attempts = s.attempts + 1
     FROM due WHERE s.order_id = due.order_id
     RETURNING s.order_id, s.state, due.previous_owner`,
    [owner, leaseSeconds, limit],
  );
  return rows.map((r) => ({
    orderId: r.order_id,
    state: r.state,
    previousOwner: r.previous_owner,
  }));
}

/** Seconds since the payment reference was created, by the database clock. */
export async function paymentAgeSeconds(q: Queryable, orderId: string): Promise<number> {
  const { rows } = await q.query(
    `SELECT EXTRACT(EPOCH FROM clock_timestamp() - created_at)::float8 AS age FROM payments WHERE order_id = $1`,
    [orderId],
  );
  return Number(rows[0].age);
}

export async function loadSaga(q: Queryable, orderId: string): Promise<SagaRow | null> {
  const { rows } = await q.query(
    `SELECT order_id, state, version, lease_owner, attempts FROM sagas WHERE order_id = $1`,
    [orderId],
  );
  if (rows.length === 0) return null;
  return {
    orderId: rows[0].order_id,
    state: rows[0].state,
    version: rows[0].version,
    leaseOwner: rows[0].lease_owner,
    attempts: rows[0].attempts,
  };
}

export async function loadOrder(q: Queryable, orderId: string): Promise<OrderRow | null> {
  const { rows } = await q.query(
    `SELECT id, reservation_id, status, total_minor FROM orders WHERE id = $1`,
    [orderId],
  );
  if (rows.length === 0) return null;
  return {
    id: rows[0].id,
    reservationId: rows[0].reservation_id,
    status: rows[0].status,
    totalMinor: Number(rows[0].total_minor),
  };
}

export async function setOrderStatus(q: Queryable, orderId: string, status: string) {
  await q.query(`UPDATE orders SET status = $2 WHERE id = $1`, [orderId, status]);
}

export async function setPaymentStatus(q: Queryable, orderId: string, status: string) {
  await q.query(`UPDATE payments SET status = $2 WHERE order_id = $1`, [orderId, status]);
}

export async function paymentOf(
  q: Queryable,
  orderId: string,
): Promise<{ reference: string; status: string; amountMinor: number }> {
  const { rows } = await q.query(
    `SELECT reference, status, amount_minor FROM payments WHERE order_id = $1`,
    [orderId],
  );
  return {
    reference: rows[0].reference,
    status: rows[0].status,
    amountMinor: Number(rows[0].amount_minor),
  };
}

export async function setReservationStatus(
  q: Queryable,
  reservationId: string,
  from: string,
  to: string,
) {
  const res = await q.query(`UPDATE reservations SET status = $3 WHERE id = $1 AND status = $2`, [
    reservationId,
    from,
    to,
  ]);
  return res.rowCount === 1;
}

/** Turns held stock into sold stock, in lock order, with a SALE ledger row per line. */
export async function sellLines(q: Queryable, orderId: string, reservationId: string) {
  const { rows } = await q.query(
    `SELECT sku, node_id, qty FROM reservation_lines WHERE reservation_id = $1 ORDER BY sku, node_id`,
    [reservationId],
  );
  for (const r of rows) {
    await q.query(
      `UPDATE inventory SET reserved = reserved - $3, on_hand = on_hand - $3, sold = sold + $3
       WHERE sku = $1 AND node_id = $2`,
      [r.sku, r.node_id, r.qty],
    );
  }
  await q.query(
    `INSERT INTO stock_ledger (sku, node_id, type, qty, reference_id)
     SELECT sku, node_id, 'SALE', qty, $2 FROM reservation_lines WHERE reservation_id = $1`,
    [reservationId, orderId],
  );
}

/**
 * Last fallback of FR-8: the order ships from the nodes its reservation already holds. Writes
 * the allocation rows with each node's real distance to the customer, and a run record that
 * says why the search's plan was not used.
 */
export async function allocateFromHolds(
  q: Queryable,
  orderId: string,
  reservationId: string,
  reason: string,
) {
  const { rows } = await q.query(
    `INSERT INTO allocations (order_id, sku, node_id, qty, distance_km)
     SELECT $1, l.sku, l.node_id, l.qty,
            2 * 6371 * asin(sqrt(
              power(sin(radians(n.lat - r.lat) / 2), 2) +
              cos(radians(r.lat)) * cos(radians(n.lat)) * power(sin(radians(n.lng - r.lng) / 2), 2)))
     FROM reservation_lines l
     JOIN reservations r ON r.id = l.reservation_id
     JOIN nodes n ON n.id = l.node_id
     WHERE l.reservation_id = $2
     RETURNING node_id, distance_km`,
    [orderId, reservationId],
  );
  const nodes = new Map<string, number>();
  for (const r of rows) nodes.set(r.node_id, Number(r.distance_km));
  const totalKm = [...nodes.values()].reduce((a, b) => a + b, 0);
  await q.query(
    `INSERT INTO allocation_runs (order_id, algorithm, optimal, explored, duration_ms, explanation)
     VALUES ($1, 'existing-holds', false, 0, 0, $2::jsonb)`,
    [
      orderId,
      JSON.stringify({
        shipments: nodes.size,
        totalDistanceKm: Number(totalKm.toFixed(3)),
        selected: [...nodes.keys()].map((node) => ({
          node,
          reason,
        })),
        rejected: [],
      }),
    ],
  );
}
