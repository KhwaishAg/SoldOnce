import { Client } from 'pg';
import { Rng } from '../../data-generator/src/rng';
import { LoadPlan } from './plan';

export interface ReplayReport {
  sampled: number;
  identical: number;
  mismatches: Array<{ key: string; storedStatus: number; replayStatus: number }>;
  ordersBefore: number;
  ordersAfter: number;
  ok: boolean;
}

/**
 * SRS 11 replay test: resend 500 random checkout keys from the load run, with exactly the same
 * body, and check each answer is identical to the response stored for that key, and that no new
 * order appears.
 */
export async function replay(opts: {
  plan: LoadPlan;
  baseUrl: string;
  databaseUrl: string;
  sample: number;
}): Promise<ReplayReport> {
  const db = new Client({ connectionString: opts.databaseUrl });
  await db.connect();
  try {
    const stored = await db.query(
      `SELECT key, response_code, response_body FROM idempotency_records
       WHERE client_id = 'load' AND route = 'POST /api/v1/checkout' AND status = 'COMPLETED'`,
    );
    const byKey = new Map(stored.rows.map((r) => [r.key as string, r]));
    const bodies = new Map(opts.plan.checkouts.map((c) => [c.key, c.body]));
    const keys = [...byKey.keys()].filter((k) => bodies.has(k)).sort();
    const rng = new Rng(4242);
    const picked = rng.sample(keys, Math.min(opts.sample, keys.length));

    const count = async () =>
      Number((await db.query(`SELECT count(*) AS n FROM orders`)).rows[0].n);
    const ordersBefore = await count();
    const mismatches: ReplayReport['mismatches'] = [];
    for (const key of picked) {
      const res = await fetch(`${opts.baseUrl}/api/v1/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': key,
          'X-Client-Id': 'load',
        },
        body: JSON.stringify(bodies.get(key)),
      });
      const body = await res.json();
      const rec = byKey.get(key);
      const same =
        res.status === rec.response_code &&
        JSON.stringify(sortKeys(body)) === JSON.stringify(sortKeys(rec.response_body));
      if (!same)
        mismatches.push({ key, storedStatus: rec.response_code, replayStatus: res.status });
    }
    const ordersAfter = await count();
    return {
      sampled: picked.length,
      identical: picked.length - mismatches.length,
      mismatches: mismatches.slice(0, 20),
      ordersBefore,
      ordersAfter,
      ok: mismatches.length === 0 && ordersAfter === ordersBefore && picked.length === opts.sample,
    };
  } finally {
    await db.end();
  }
}

/** Key order does not matter for "identical": the stored body is jsonb, which reorders keys. */
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, x]) => [k, sortKeys(x)]),
    );
  }
  return v;
}
