import { Queryable } from '../common/database.service';

export interface ReservationRow {
  id: string;
  customerId: string;
  status: string;
  expiresAt: Date;
}

export interface LineRow {
  sku: string;
  nodeId: string;
  qty: number;
}

export async function skusThatExist(q: Queryable, skus: string[]): Promise<Set<string>> {
  const { rows } = await q.query(`SELECT sku FROM products WHERE sku = ANY($1::text[])`, [skus]);
  return new Set(rows.map((r) => r.sku as string));
}

/** Inserts a HELD reservation. Its expiry comes from the database clock, never from the app. */
export async function insertReservation(
  q: Queryable,
  r: { id: string; customerId: string; lat: number; lng: number; ttlSeconds: number },
): Promise<Date> {
  const { rows } = await q.query(
    `INSERT INTO reservations (id, customer_id, status, lat, lng, expires_at)
     VALUES ($1, $2, 'HELD', $3, $4, clock_timestamp() + make_interval(secs => $5))
     RETURNING expires_at`,
    [r.id, r.customerId, r.lat, r.lng, r.ttlSeconds],
  );
  return rows[0].expires_at;
}

export async function insertLines(
  q: Queryable,
  reservationId: string,
  lines: LineRow[],
): Promise<void> {
  await q.query(
    `INSERT INTO reservation_lines (reservation_id, sku, node_id, qty)
     SELECT $1, * FROM unnest($2::text[], $3::text[], $4::int[])`,
    [reservationId, lines.map((l) => l.sku), lines.map((l) => l.nodeId), lines.map((l) => l.qty)],
  );
}

export async function findReservation(q: Queryable, id: string): Promise<ReservationRow | null> {
  const { rows } = await q.query(
    `SELECT id, customer_id, status, expires_at FROM reservations WHERE id = $1`,
    [id],
  );
  if (rows.length === 0) return null;
  return {
    id: rows[0].id,
    customerId: rows[0].customer_id,
    status: rows[0].status,
    expiresAt: rows[0].expires_at,
  };
}

export async function findLines(q: Queryable, id: string): Promise<LineRow[]> {
  const { rows } = await q.query(
    `SELECT sku, node_id, qty FROM reservation_lines WHERE reservation_id = $1 ORDER BY sku, node_id`,
    [id],
  );
  return rows.map((r) => ({ sku: r.sku, nodeId: r.node_id, qty: r.qty }));
}

/** Moves HELD to a new status. Returns false if it was not HELD, so only one caller can win. */
export async function claimHeld(q: Queryable, id: string, to: 'RELEASED'): Promise<boolean> {
  const res = await q.query(
    `UPDATE reservations SET status = $2 WHERE id = $1 AND status = 'HELD'`,
    [id, to],
  );
  return res.rowCount === 1;
}
