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
