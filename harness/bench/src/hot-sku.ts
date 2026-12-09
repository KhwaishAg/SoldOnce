import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { compose, databaseUrl } from '../../chaos/docker';
import { loadData } from '../../data-generator/src/load';
import { InventoryRow, NodeRow } from '../../data-generator/src/types';

/**
 * Level 3 hot-SKU benchmark. One SKU everyone wants, its stock spread thinly over 60 nodes
 * (10 units each, 600 in all), and 2,000 shoppers reserving 1 unit each, 200 at a time, through
 * nginx and both replicas. Run with the per-SKU queue off and on, alternating, two rounds each.
 * Reports holds per second, p50/p95 latency and lost races (stock-update conflicts).
 */

const BASE = 'http://localhost:8080';
const REPLICAS = ['http://localhost:3001', 'http://localhost:3002'];
const REQUESTS = Number(process.env.HOT_REQUESTS ?? 2000);
const CONCURRENCY = Number(process.env.HOT_CONCURRENCY ?? 200);

interface Round {
  queue: boolean;
  requests: number;
  held: number;
  outOfStock: number;
  otherStatus: number;
  seconds: number;
  requestsPerSecond: number;
  holdsPerSecond: number;
  p50Ms: number;
  p95Ms: number;
  conflicts: number;
  reservedAfter: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pct = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];

async function waitReady() {
  for (let i = 0; i < 240; i++) {
    try {
      const ok = await Promise.all(
        [`${BASE}/ready`, ...REPLICAS.map((r) => `${r}/health`)].map((u) =>
          fetch(u).then((x) => x.ok),
        ),
      );
      if (ok.every(Boolean)) return;
    } catch {
      /* starting */
    }
    await sleep(500);
  }
  throw new Error('the stack did not come up');
}

async function conflictsNow(): Promise<number> {
  let total = 0;
  for (const r of REPLICAS) {
    const text = await (await fetch(`${r}/metrics`)).text();
    const line = text
      .split(/\r?\n/)
      .find((l) => l.startsWith('soldonce_stock_update_conflicts_total{sku="HOT"} '));
    total += line ? Number(line.split(' ').pop()) : 0;
  }
  return total;
}

function data() {
  const nodes: NodeRow[] = Array.from({ length: 60 }, (_, i) => {
    const angle = (i / 60) * Math.PI * 2;
    const deg = (5 + i * 3) / 111.195; // 5 to 182 km away, all in different directions
    return {
      id: `H${i + 1}`,
      type: 'STORE',
      lat: Number((deg * Math.sin(angle)).toFixed(5)),
      lng: Number((deg * Math.cos(angle)).toFixed(5)),
    };
  });
  const inventory: InventoryRow[] = nodes.map((n) => ({
    sku: 'HOT',
    nodeId: n.id,
    initialQty: 10,
    safetyStock: 0,
  }));
  return { products: [{ sku: 'HOT', name: 'Hot item', priceMinor: 1000 }], nodes, inventory };
}

async function round(db: Client, queue: boolean): Promise<Round> {
  process.env.HOT_SKU_QUEUE = String(queue);
  compose('up -d api1 api2', { quiet: true });
  compose('restart nginx', { quiet: true });
  await waitReady();
  await loadData(db, data(), `hot-sku:${queue}`);
  const conflictsBefore = await conflictsNow();

  const latencies: number[] = [];
  const counts = { held: 0, outOfStock: 0, other: 0 };
  let next = 0;
  const started = performance.now();
  const worker = async () => {
    while (next < REQUESTS) {
      const i = next++;
      const t = performance.now();
      const res = await fetch(`${BASE}/api/v1/reservations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': randomUUID(),
          'X-Client-Id': 'hot-bench',
        },
        body: JSON.stringify({
          customerId: `H-${i}`,
          location: { lat: 0, lng: 0 },
          items: [{ sku: 'HOT', quantity: 1 }],
        }),
      });
      await res.arrayBuffer();
      latencies.push(performance.now() - t);
      if (res.status === 201) counts.held++;
      else if (res.status === 409) counts.outOfStock++;
      else counts.other++;
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const seconds = (performance.now() - started) / 1000;
  const sorted = latencies.sort((a, b) => a - b);
  const reserved = await db.query(
    `SELECT COALESCE(sum(reserved), 0)::int AS n FROM inventory WHERE sku = 'HOT'`,
  );
  return {
    queue,
    requests: REQUESTS,
    held: counts.held,
    outOfStock: counts.outOfStock,
    otherStatus: counts.other,
    seconds: Number(seconds.toFixed(2)),
    requestsPerSecond: Number((REQUESTS / seconds).toFixed(1)),
    holdsPerSecond: Number((counts.held / seconds).toFixed(1)),
    p50Ms: Number(pct(sorted, 0.5).toFixed(1)),
    p95Ms: Number(pct(sorted, 0.95).toFixed(1)),
    conflicts: (await conflictsNow()) - conflictsBefore,
    reservedAfter: reserved.rows[0].n,
  };
}

export async function runHotSkuBench(databaseUrl: string, reportsDir: string) {
  const db = new Client({ connectionString: databaseUrl });
  await db.connect();
  const rounds: Round[] = [];
  compose('build api1 api2', { quiet: true }); // measure the code as it is now, not an old image
  try {
    for (const queue of [false, true, false, true]) {
      const r = await round(db, queue);
      rounds.push(r);
      console.log(
        `queue ${queue ? 'on ' : 'off'}: ${r.held} held, ${r.outOfStock} out of stock in ${r.seconds} s; ` +
          `${r.requestsPerSecond} req/s, p95 ${r.p95Ms} ms, ${r.conflicts} lost races`,
      );
    }
  } finally {
    await db.end();
  }
  const mean = (queue: boolean, f: (r: Round) => number) => {
    const xs = rounds.filter((r) => r.queue === queue).map(f);
    return Number((xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(1));
  };
  const summary = {
    off: {
      requestsPerSecond: mean(false, (r) => r.requestsPerSecond),
      p95Ms: mean(false, (r) => r.p95Ms),
      conflicts: mean(false, (r) => r.conflicts),
    },
    on: {
      requestsPerSecond: mean(true, (r) => r.requestsPerSecond),
      p95Ms: mean(true, (r) => r.p95Ms),
      conflicts: mean(true, (r) => r.conflicts),
    },
  };
  const gainPct = Number(
    (
      ((summary.on.requestsPerSecond - summary.off.requestsPerSecond) /
        summary.off.requestsPerSecond) *
      100
    ).toFixed(1),
  );
  // Correct either way: every request answered, exactly 600 held, reserved stock equals holds.
  const correct = rounds.every(
    (r) => r.otherStatus === 0 && r.held === 600 && r.reservedAfter === 600,
  );
  const report = {
    ranAt: new Date().toISOString(),
    requests: REQUESTS,
    concurrency: CONCURRENCY,
    rounds,
    summary,
    throughputGainPct: gainPct,
    correct,
  };
  mkdirSync(reportsDir, { recursive: true });
  writeFileSync(path.join(reportsDir, 'hot-sku.json'), JSON.stringify(report, null, 2));
  const text = [
    `Hot-SKU benchmark: ${REQUESTS} shoppers, ${CONCURRENCY} at a time, one SKU with 600 units over 60 nodes`,
    ...rounds.map(
      (r) =>
        `  queue ${r.queue ? 'on ' : 'off'}: ${r.requestsPerSecond} req/s, ${r.holdsPerSecond} holds/s, p50 ${r.p50Ms} ms, p95 ${r.p95Ms} ms, ${r.conflicts} lost races, ${r.held} held`,
    ),
    `  mean: off ${summary.off.requestsPerSecond} req/s (p95 ${summary.off.p95Ms} ms, ${summary.off.conflicts} lost races); on ${summary.on.requestsPerSecond} req/s (p95 ${summary.on.p95Ms} ms, ${summary.on.conflicts} lost races)`,
    `  throughput change with the queue: ${gainPct > 0 ? '+' : ''}${gainPct}%`,
    `  correct in every round (600 held, every request answered): ${correct ? 'yes' : 'NO'}`,
  ].join('\n');
  writeFileSync(path.join(reportsDir, 'hot-sku.txt'), `${text}\n`);
  console.log(text);
  return report;
}

if (require.main === module) {
  const url = process.env.DATABASE_URL ?? databaseUrl();
  runHotSkuBench(url, path.join(__dirname, '..', '..', 'reports'))
    .then((r) => {
      process.env.HOT_SKU_QUEUE = 'false';
      compose('up -d api1 api2', { quiet: true }); // back to the default
      compose('restart nginx', { quiet: true });
      process.exit(r.correct ? 0 : 1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(2);
    });
}
