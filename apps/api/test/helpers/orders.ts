import { Client } from 'pg';
import { MockCharge } from './payment';

/**
 * Order-level invariants checked in tests: I6 (a confirmed order has exactly one successful
 * charge, at our end and at the provider), I7 (allocated quantity equals ordered quantity) and
 * I9 (one checkout key, at most one order). Returns a list of problems, empty when all hold.
 */
export async function orderInvariantProblems(
  client: Client,
  charges: MockCharge[],
): Promise<string[]> {
  const problems: string[] = [];
  const byRef = new Map(charges.map((c) => [c.reference, c]));

  const confirmed = await client.query(
    `SELECT o.id, count(p.*) FILTER (WHERE p.status = 'CHARGED')::int AS charged, max(p.reference) AS reference
     FROM orders o LEFT JOIN payments p ON p.order_id = o.id
     WHERE o.status = 'CONFIRMED' GROUP BY o.id`,
  );
  for (const o of confirmed.rows) {
    if (o.charged !== 1) problems.push(`I6: order ${o.id} has ${o.charged} charged payments`);
    if (byRef.get(o.reference)?.status !== 'CHARGED')
      problems.push(`I6: provider has no charge for ${o.reference}`);
  }

  const i7 = await client.query(
    `SELECT ol.order_id, ol.sku FROM order_lines ol JOIN orders o ON o.id = ol.order_id
     WHERE o.status IN ('ALLOCATED', 'CONFIRMED')
       AND ol.qty <> COALESCE((SELECT sum(a.qty) FROM allocations a WHERE a.order_id = ol.order_id AND a.sku = ol.sku), 0)`,
  );
  for (const r of i7.rows)
    problems.push(`I7: order ${r.order_id} sku ${r.sku} allocated quantity differs`);

  const i9 = await client.query(
    `SELECT (SELECT count(*) FROM orders)::int AS orders,
            (SELECT count(DISTINCT resource_id) FROM idempotency_records
             WHERE route = 'POST /api/v1/checkout' AND resource_id IS NOT NULL
               AND resource_id IN (SELECT id::text FROM orders))::int AS keyed`,
  );
  if (i9.rows[0].orders !== i9.rows[0].keyed) {
    problems.push(
      `I9: ${i9.rows[0].orders} orders but ${i9.rows[0].keyed} checkout keys point at them`,
    );
  }
  return problems;
}

/**
 * I8, checked only once the system is settled: every successful, unrefunded charge at the
 * provider belongs to a confirmed order. Uses the provider's own records, not ours.
 */
export async function i8Problems(client: Client, charges: MockCharge[]): Promise<string[]> {
  const problems: string[] = [];
  const unsettled = await client.query(
    `SELECT count(*)::int AS n FROM sagas WHERE state NOT IN ('CONFIRMED', 'PAYMENT_DECLINED', 'FAILED')`,
  );
  if (unsettled.rows[0].n > 0) return [`not settled: ${unsettled.rows[0].n} sagas still running`];
  for (const c of charges.filter((x) => x.status === 'CHARGED')) {
    const { rows } = await client.query(
      `SELECT o.status FROM payments p JOIN orders o ON o.id = p.order_id WHERE p.reference = $1`,
      [c.reference],
    );
    if (rows[0]?.status !== 'CONFIRMED') {
      problems.push(`I8: charge ${c.reference} has order status ${rows[0]?.status ?? 'none'}`);
    }
  }
  return problems;
}
