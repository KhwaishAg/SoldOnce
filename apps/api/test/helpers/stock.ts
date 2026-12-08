import { Client } from 'pg';

export interface StockSpec {
  nodes: Array<{ id: string; type?: 'WAREHOUSE' | 'STORE'; km: number }>;
  rows: Array<{ sku: string; node: string; initial: number; safety?: number }>;
}

const KM_PER_DEGREE = (2 * Math.PI * 6371) / 360;

/** Replaces all data with a small hand-made stock layout. Nodes sit on the equator, km from (0, 0). */
export async function seedStock(client: Client, spec: StockSpec): Promise<void> {
  await client.query('TRUNCATE products, nodes, reservations, idempotency_records CASCADE');
  const skus = [...new Set(spec.rows.map((r) => r.sku))];
  for (const sku of skus) {
    await client.query(`INSERT INTO products (sku, name, price_minor) VALUES ($1, $1, 1000)`, [
      sku,
    ]);
  }
  for (const n of spec.nodes) {
    await client.query(`INSERT INTO nodes (id, type, lat, lng) VALUES ($1, $2, 0, $3)`, [
      n.id,
      n.type ?? 'STORE',
      n.km / KM_PER_DEGREE,
    ]);
  }
  for (const r of spec.rows) {
    const safety = r.safety ?? 0;
    await client.query(
      `INSERT INTO inventory (sku, node_id, initial_qty, on_hand, reserved, sold, safety_stock)
       VALUES ($1, $2, $3, $3, 0, 0, $4)`,
      [r.sku, r.node, r.initial, safety],
    );
    await client.query(
      `INSERT INTO stock_ledger (sku, node_id, type, qty, reference_id) VALUES ($1, $2, 'SEED', $3, 'seed')`,
      [r.sku, r.node, r.initial],
    );
  }
}

export async function stockOf(client: Client, sku: string, node: string) {
  const { rows } = await client.query(
    `SELECT initial_qty, on_hand, reserved, sold, safety_stock FROM inventory WHERE sku = $1 AND node_id = $2`,
    [sku, node],
  );
  const r = rows[0];
  return {
    initial: r.initial_qty as number,
    onHand: r.on_hand as number,
    reserved: r.reserved as number,
    sold: r.sold as number,
    safety: r.safety_stock as number,
  };
}

export async function totalReserved(client: Client, sku?: string): Promise<number> {
  const { rows } = await client.query(
    `SELECT COALESCE(sum(reserved), 0)::int AS n FROM inventory WHERE $1::text IS NULL OR sku = $1`,
    [sku ?? null],
  );
  return rows[0].n;
}

/** I1 to I5 for stock and holds. Returns a list of problems, empty when everything holds. */
export async function stockInvariantProblems(client: Client): Promise<string[]> {
  const problems: string[] = [];
  const check = async (name: string, sql: string) => {
    const { rows } = await client.query(sql);
    if (rows.length > 0) problems.push(`${name}: ${JSON.stringify(rows.slice(0, 3))}`);
  };
  await check(
    'I1-I3',
    `SELECT sku, node_id FROM inventory
     WHERE sold + reserved + (on_hand - reserved) <> initial_qty OR on_hand < reserved
        OR reserved < 0 OR sold < 0 OR on_hand - reserved < safety_stock`,
  );
  await check(
    'I4 reserved equals open hold lines',
    `SELECT i.sku, i.node_id FROM inventory i
     WHERE i.reserved <> COALESCE((SELECT sum(l.qty) FROM reservation_lines l
                                   JOIN reservations r ON r.id = l.reservation_id
                                   WHERE l.sku = i.sku AND l.node_id = i.node_id
                                     AND r.status IN ('HELD', 'LOCKED')), 0)`,
  );
  await check(
    'I5 ledger replays to stock',
    `SELECT i.sku, i.node_id FROM inventory i
     CROSS JOIN LATERAL (
       SELECT COALESCE(sum(CASE WHEN type IN ('SEED','ADJUST') THEN qty WHEN type = 'SALE' THEN -qty ELSE 0 END), 0)::int AS on_hand,
              COALESCE(sum(CASE WHEN type IN ('HOLD','MOVE') THEN qty WHEN type IN ('RELEASE','SALE') THEN -qty ELSE 0 END), 0)::int AS reserved,
              COALESCE(sum(CASE WHEN type = 'SALE' THEN qty ELSE 0 END), 0)::int AS sold
       FROM stock_ledger l WHERE l.sku = i.sku AND l.node_id = i.node_id) r
     WHERE (i.on_hand, i.reserved, i.sold) IS DISTINCT FROM (r.on_hand, r.reserved, r.sold)`,
  );
  return problems;
}
