import { Client } from 'pg';
import { InventoryRow, NodeRow, ProductRow } from './types';

export interface Loadable {
  products: ProductRow[];
  nodes: NodeRow[];
  inventory: InventoryRow[];
}

/**
 * Replaces everything in the database with the given data, in one transaction.
 * Each stock row gets a SEED ledger entry, so the ledger replays to the stock (I5).
 */
export async function loadData(client: Client, data: Loadable, label: string): Promise<void> {
  await client.query('BEGIN');
  try {
    await client.query('TRUNCATE products, nodes, reservations, idempotency_records CASCADE');
    await client.query(
      `INSERT INTO products (sku, name, price_minor)
       SELECT * FROM unnest($1::text[], $2::text[], $3::bigint[])`,
      [
        data.products.map((p) => p.sku),
        data.products.map((p) => p.name),
        data.products.map((p) => p.priceMinor),
      ],
    );
    await client.query(
      `INSERT INTO nodes (id, type, lat, lng)
       SELECT * FROM unnest($1::text[], $2::text[], $3::float8[], $4::float8[])`,
      [
        data.nodes.map((n) => n.id),
        data.nodes.map((n) => n.type),
        data.nodes.map((n) => n.lat),
        data.nodes.map((n) => n.lng),
      ],
    );
    const skus = data.inventory.map((r) => r.sku);
    const nodeIds = data.inventory.map((r) => r.nodeId);
    const initial = data.inventory.map((r) => r.initialQty);
    const safety = data.inventory.map((r) => r.safetyStock);
    await client.query(
      `INSERT INTO inventory (sku, node_id, initial_qty, on_hand, reserved, sold, safety_stock)
       SELECT sku, node_id, qty, qty, 0, 0, safety
       FROM unnest($1::text[], $2::text[], $3::int[], $4::int[]) AS t(sku, node_id, qty, safety)`,
      [skus, nodeIds, initial, safety],
    );
    await client.query(
      `INSERT INTO stock_ledger (sku, node_id, type, qty, reference_id)
       SELECT sku, node_id, 'SEED', qty, $5
       FROM unnest($1::text[], $2::text[], $3::int[]) AS t(sku, node_id, qty)
       WHERE qty > 0`,
      [skus, nodeIds, initial, safety, `seed:${label}`],
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}
