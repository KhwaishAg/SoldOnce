import { Queryable } from '../common/database.service';
import { StockCandidate } from '../reservation/planner';

export type LedgerType = 'SEED' | 'HOLD' | 'RELEASE' | 'MOVE' | 'SALE' | 'ADJUST';

export interface LedgerEntry {
  sku: string;
  nodeId: string;
  type: LedgerType;
  qty: number;
  referenceId: string;
}

/** Nodes that still have sellable stock for these SKUs, read without locking. */
export async function findCandidates(q: Queryable, skus: string[]): Promise<StockCandidate[]> {
  const { rows } = await q.query(
    `SELECT i.sku, i.node_id, i.on_hand - i.reserved - i.safety_stock AS sellable, n.lat, n.lng
     FROM inventory i JOIN nodes n ON n.id = i.node_id
     WHERE i.sku = ANY($1::text[]) AND i.on_hand - i.reserved - i.safety_stock > 0`,
    [skus],
  );
  return rows.map((r) => ({
    sku: r.sku,
    nodeId: r.node_id,
    sellable: r.sellable,
    lat: r.lat,
    lng: r.lng,
  }));
}

/**
 * Like findCandidates, but locks the rows, in (sku, node_id) order like every other stock write.
 * Used for the last attempt of a reservation, so the plan it makes cannot lose a race.
 */
export async function lockCandidates(q: Queryable, skus: string[]): Promise<StockCandidate[]> {
  const { rows } = await q.query(
    `SELECT i.sku, i.node_id, i.on_hand - i.reserved - i.safety_stock AS sellable, n.lat, n.lng
     FROM inventory i JOIN nodes n ON n.id = i.node_id
     WHERE i.sku = ANY($1::text[]) AND i.on_hand - i.reserved - i.safety_stock > 0
     ORDER BY i.sku, i.node_id
     FOR UPDATE OF i`,
    [skus],
  );
  return rows.map((r) => ({
    sku: r.sku,
    nodeId: r.node_id,
    sellable: r.sellable,
    lat: r.lat,
    lng: r.lng,
  }));
}

/**
 * FR-1: the only way stock is taken. One conditional UPDATE, so PostgreSQL locks just this
 * (sku, node) row and a second request sees zero rows changed. Returns false if stock was not taken.
 */
export async function tryHold(
  q: Queryable,
  sku: string,
  nodeId: string,
  qty: number,
): Promise<boolean> {
  const res = await q.query(
    `UPDATE inventory SET reserved = reserved + $1
     WHERE sku = $2 AND node_id = $3 AND on_hand - reserved - safety_stock >= $1`,
    [qty, sku, nodeId],
  );
  return res.rowCount === 1;
}

/** Gives held stock back. The CHECK constraints refuse a release that would go below zero. */
export async function releaseStock(
  q: Queryable,
  sku: string,
  nodeId: string,
  qty: number,
): Promise<void> {
  await q.query(`UPDATE inventory SET reserved = reserved - $1 WHERE sku = $2 AND node_id = $3`, [
    qty,
    sku,
    nodeId,
  ]);
}

export async function appendLedger(q: Queryable, entries: LedgerEntry[]): Promise<void> {
  if (entries.length === 0) return;
  await q.query(
    `INSERT INTO stock_ledger (sku, node_id, type, qty, reference_id)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::int[], $5::text[])`,
    [
      entries.map((e) => e.sku),
      entries.map((e) => e.nodeId),
      entries.map((e) => e.type),
      entries.map((e) => e.qty),
      entries.map((e) => e.referenceId),
    ],
  );
}

export interface InventoryRow {
  sku: string;
  nodeId: string;
  initialQty: number;
  onHand: number;
  reserved: number;
  sold: number;
  safetyStock: number;
  free: number;
  sellable: number;
}

export async function listInventory(
  q: Queryable,
  f: { sku?: string; nodeId?: string; limit: number; offset: number },
): Promise<InventoryRow[]> {
  const { rows } = await q.query(
    `SELECT sku, node_id, initial_qty, on_hand, reserved, sold, safety_stock,
            on_hand - reserved AS free,
            GREATEST(0, on_hand - reserved - safety_stock) AS sellable
     FROM inventory
     WHERE ($1::text IS NULL OR sku = $1) AND ($2::text IS NULL OR node_id = $2)
     ORDER BY sku, node_id
     LIMIT $3 OFFSET $4`,
    [f.sku ?? null, f.nodeId ?? null, f.limit, f.offset],
  );
  return rows.map((r) => ({
    sku: r.sku,
    nodeId: r.node_id,
    initialQty: r.initial_qty,
    onHand: r.on_hand,
    reserved: r.reserved,
    sold: r.sold,
    safetyStock: r.safety_stock,
    free: r.free,
    sellable: r.sellable,
  }));
}

/**
 * An operator adjustment moves initial_qty and on_hand by the same amount and leaves sold and
 * reserved alone. It is refused if on_hand would drop below reserved + safety_stock.
 */
export async function adjustStock(
  q: Queryable,
  sku: string,
  nodeId: string,
  delta: number,
): Promise<{ initialQty: number; onHand: number } | null> {
  const { rows } = await q.query(
    `UPDATE inventory SET initial_qty = initial_qty + $1, on_hand = on_hand + $1
     WHERE sku = $2 AND node_id = $3 AND on_hand + $1 >= reserved + safety_stock
     RETURNING initial_qty, on_hand`,
    [delta, sku, nodeId],
  );
  return rows.length === 0 ? null : { initialQty: rows[0].initial_qty, onHand: rows[0].on_hand };
}

export async function stockExists(q: Queryable, sku: string, nodeId: string): Promise<boolean> {
  const { rows } = await q.query(`SELECT 1 FROM inventory WHERE sku = $1 AND node_id = $2`, [
    sku,
    nodeId,
  ]);
  return rows.length > 0;
}
