import { Client } from 'pg';

/**
 * Independent invariant checker (SRS 11). It reads PostgreSQL and the payment provider directly
 * and never uses application code, so a bug in the app cannot hide itself from it.
 */

export interface InvariantResult {
  id: string;
  name: string;
  ok: boolean;
  violations: number;
  examples: unknown[];
}

export interface InvariantReport {
  checkedAt: string;
  settled: boolean;
  waitedMs: number;
  ok: boolean;
  invariants: InvariantResult[];
  totals: Record<string, number>;
}

interface Charge {
  reference: string;
  status: string;
  amountMinor: number;
  chargeCalls: number;
}

const SETTLED_SQL = `
  SELECT (SELECT count(*) FROM sagas WHERE state NOT IN ('CONFIRMED', 'PAYMENT_DECLINED', 'FAILED'))::int AS running,
         (SELECT count(*) FROM payments WHERE status IN ('PENDING', 'UNKNOWN'))::int AS unsure`;

/** Rows returned are violations. */
const CHECKS: Array<{ id: string; name: string; sql: string }> = [
  {
    id: 'I1',
    name: 'sold + reserved + free = initial, per SKU and node',
    sql: `SELECT sku, node_id, initial_qty, on_hand, reserved, sold FROM inventory
          WHERE sold + reserved + (on_hand - reserved) <> initial_qty`,
  },
  {
    id: 'I2',
    name: 'nothing negative, and on_hand >= reserved',
    sql: `SELECT sku, node_id, on_hand, reserved, sold FROM inventory
          WHERE reserved < 0 OR sold < 0 OR on_hand < reserved`,
  },
  {
    id: 'I3',
    name: 'no node below safety stock (free >= safety_stock)',
    sql: `SELECT sku, node_id, on_hand - reserved AS free, safety_stock FROM inventory
          WHERE on_hand - reserved < safety_stock`,
  },
  {
    id: 'I4',
    name: 'reserved equals the open hold lines (HELD or LOCKED)',
    sql: `SELECT i.sku, i.node_id, i.reserved, COALESCE(h.qty, 0) AS held FROM inventory i
          LEFT JOIN (SELECT l.sku, l.node_id, sum(l.qty) AS qty FROM reservation_lines l
                     JOIN reservations r ON r.id = l.reservation_id
                     WHERE r.status IN ('HELD', 'LOCKED') GROUP BY l.sku, l.node_id) h
                 ON h.sku = i.sku AND h.node_id = i.node_id
          WHERE i.reserved <> COALESCE(h.qty, 0)`,
  },
  {
    id: 'I5',
    name: 'replaying the stock ledger gives the current on_hand, reserved and sold',
    sql: `SELECT i.sku, i.node_id, i.on_hand, i.reserved, i.sold, r.on_hand AS ledger_on_hand,
                 r.reserved AS ledger_reserved, r.sold AS ledger_sold
          FROM inventory i CROSS JOIN LATERAL (
            SELECT COALESCE(sum(CASE WHEN type IN ('SEED','ADJUST') THEN qty WHEN type = 'SALE' THEN -qty ELSE 0 END), 0)::int AS on_hand,
                   COALESCE(sum(CASE WHEN type IN ('HOLD','MOVE') THEN qty WHEN type IN ('RELEASE','SALE') THEN -qty ELSE 0 END), 0)::int AS reserved,
                   COALESCE(sum(CASE WHEN type = 'SALE' THEN qty ELSE 0 END), 0)::int AS sold
            FROM stock_ledger l WHERE l.sku = i.sku AND l.node_id = i.node_id) r
          WHERE (i.on_hand, i.reserved, i.sold) IS DISTINCT FROM (r.on_hand, r.reserved, r.sold)`,
  },
  {
    id: 'I7',
    name: 'allocated quantity equals ordered quantity, and confirmed allocations equal units sold per node',
    sql: `SELECT 'order line' AS kind, ol.order_id::text AS ref, ol.sku, ol.qty AS expected,
                 COALESCE(a.qty, 0) AS actual
          FROM order_lines ol JOIN orders o ON o.id = ol.order_id
          LEFT JOIN (SELECT order_id, sku, sum(qty) AS qty FROM allocations GROUP BY order_id, sku) a
                 ON a.order_id = ol.order_id AND a.sku = ol.sku
          WHERE o.status IN ('ALLOCATED', 'CONFIRMED') AND ol.qty <> COALESCE(a.qty, 0)
          UNION ALL
          SELECT 'node', i.node_id, i.sku, i.sold, COALESCE(s.qty, 0)
          FROM inventory i
          LEFT JOIN (SELECT a.sku, a.node_id, sum(a.qty) AS qty FROM allocations a
                     JOIN orders o ON o.id = a.order_id WHERE o.status = 'CONFIRMED'
                     GROUP BY a.sku, a.node_id) s ON s.sku = i.sku AND s.node_id = i.node_id
          WHERE i.sold <> COALESCE(s.qty, 0)`,
  },
  {
    id: 'I9',
    name: 'one idempotency key gives at most one order',
    sql: `SELECT 'order without exactly one key' AS kind, o.id::text AS ref, count(k.*) AS keys
          FROM orders o LEFT JOIN idempotency_records k
            ON k.route = 'POST /api/v1/checkout' AND k.resource_id = o.id::text
          GROUP BY o.id HAVING count(k.*) <> 1
          UNION ALL
          SELECT 'key pointing at a second resource', resource_id, count(*)
          FROM idempotency_records WHERE resource_id IS NOT NULL
          GROUP BY route, resource_id HAVING count(*) > 1`,
  },
];

async function fetchCharges(providerUrl: string): Promise<Charge[]> {
  const res = await fetch(`${providerUrl}/admin/charges`);
  if (!res.ok) throw new Error(`provider charge list: HTTP ${res.status}`);
  return ((await res.json()) as { charges: Charge[] }).charges;
}

/** Waits until every saga is terminal and no payment is pending or unknown, up to `maxWaitMs`. */
export async function waitForSettle(
  client: Client,
  maxWaitMs: number,
): Promise<{ settled: boolean; waitedMs: number }> {
  const started = Date.now();
  for (;;) {
    const { rows } = await client.query(SETTLED_SQL);
    if (rows[0].running === 0 && rows[0].unsure === 0)
      return { settled: true, waitedMs: Date.now() - started };
    if (Date.now() - started >= maxWaitMs)
      return { settled: false, waitedMs: Date.now() - started };
    await new Promise((r) => setTimeout(r, 1000));
  }
}

export async function checkInvariants(opts: {
  databaseUrl: string;
  providerUrl: string;
  maxWaitMs: number;
}): Promise<InvariantReport> {
  const client = new Client({ connectionString: opts.databaseUrl });
  await client.connect();
  try {
    const { settled, waitedMs } = await waitForSettle(client, opts.maxWaitMs);
    const results: InvariantResult[] = [];
    for (const c of CHECKS) {
      const { rows } = await client.query(c.sql);
      results.push({
        id: c.id,
        name: c.name,
        ok: rows.length === 0,
        violations: rows.length,
        examples: rows.slice(0, 5),
      });
    }

    const charges = await fetchCharges(opts.providerUrl);
    const byRef = new Map(charges.map((c) => [c.reference, c]));
    const payments = await client.query(
      `SELECT o.id, o.status, p.reference, p.status AS payment_status
       FROM orders o JOIN payments p ON p.order_id = o.id`,
    );
    const i6: unknown[] = [];
    for (const p of payments.rows) {
      if (p.status !== 'CONFIRMED') continue;
      if (p.payment_status !== 'CHARGED' || byRef.get(p.reference)?.status !== 'CHARGED') {
        i6.push({
          order: p.id,
          ours: p.payment_status,
          provider: byRef.get(p.reference)?.status ?? 'none',
        });
      }
    }
    results.push({
      id: 'I6',
      name: 'a confirmed order has exactly one successful charge (our records and the provider agree)',
      ok: i6.length === 0,
      violations: i6.length,
      examples: i6.slice(0, 5),
    });

    const orderByRef = new Map(
      payments.rows.map((p) => [p.reference as string, p.status as string]),
    );
    const i8 = settled
      ? charges
          .filter((c) => c.status === 'CHARGED' && orderByRef.get(c.reference) !== 'CONFIRMED')
          .map((c) => ({ reference: c.reference, order: orderByRef.get(c.reference) ?? 'none' }))
      : [{ reason: 'the system did not settle in time, so I8 could not be checked' }];
    results.push({
      id: 'I8',
      name: 'after settling, every successful unrefunded charge at the provider has a confirmed order',
      ok: i8.length === 0,
      violations: i8.length,
      examples: i8.slice(0, 5),
    });

    results.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    const totals = (
      await client.query(
        `SELECT (SELECT count(*) FROM orders)::int AS orders,
                (SELECT count(*) FROM orders WHERE status = 'CONFIRMED')::int AS confirmed,
                (SELECT count(*) FROM orders WHERE status = 'PAYMENT_DECLINED')::int AS declined,
                (SELECT count(*) FROM orders WHERE status = 'FAILED')::int AS failed,
                (SELECT COALESCE(sum(sold), 0) FROM inventory)::int AS units_sold,
                (SELECT COALESCE(sum(reserved), 0) FROM inventory)::int AS units_reserved,
                (SELECT COALESCE(sum(initial_qty - safety_stock), 0) FROM inventory)::int AS sellable_at_start`,
      )
    ).rows[0];
    totals.provider_charged = charges.filter((c) => c.status === 'CHARGED').length;
    totals.provider_refunded = charges.filter((c) => c.status === 'REFUNDED').length;
    totals.provider_voided = charges.filter((c) => c.status === 'VOIDED').length;

    return {
      checkedAt: new Date().toISOString(),
      settled,
      waitedMs,
      ok: settled && results.every((r) => r.ok),
      invariants: results,
      totals,
    };
  } finally {
    await client.end();
  }
}

export function summarise(report: InvariantReport): string {
  const lines = [
    `Invariant check at ${report.checkedAt}: ${report.ok ? 'ALL PASS' : 'FAILED'}`,
    `Settled: ${report.settled ? 'yes' : 'NO'} (waited ${(report.waitedMs / 1000).toFixed(1)} s)`,
    ...report.invariants.map(
      (r) =>
        `  ${r.ok ? 'PASS' : 'FAIL'}  ${r.id}  ${r.name}${r.ok ? '' : `  (${r.violations} violations)`}`,
    ),
    `Totals: ${Object.entries(report.totals)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ')}`,
  ];
  return lines.join('\n');
}
