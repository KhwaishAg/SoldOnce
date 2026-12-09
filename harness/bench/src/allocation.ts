import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { loadData } from '../../data-generator/src/load';
import { Rng } from '../../data-generator/src/rng';
import { InventoryRow, NodeRow, ProductRow } from '../../data-generator/src/types';

/**
 * Allocation benchmark (SRS D3, 11). Each case is loaded into the real database and checked out
 * through the real API; the API's own explanation says how many shipments it chose and whether it
 * proved the plan optimal. The harness computes its own baselines independently: nearest node per
 * line, set-cover greedy, and exhaustive search over every set of nodes.
 */

interface Case {
  products: ProductRow[];
  nodes: NodeRow[];
  inventory: InventoryRow[];
  demand: Array<{ sku: string; qty: number }>;
}

export interface BenchReport {
  kind: 'random' | 'trap';
  cases: number;
  /** In how many orders ours used strictly fewer (or more) shipments than each baseline. */
  oursFewerShipmentsThan: { perLineGreedy: number; setCoverGreedy: number };
  oursMoreShipmentsThan: { perLineGreedy: number; setCoverGreedy: number };
  ok: boolean;
  splitRate: { perLineGreedy: number; setCoverGreedy: number; ours: number; exhaustive: number };
  avgShipments: { perLineGreedy: number; setCoverGreedy: number; ours: number; exhaustive: number };
  ours: {
    optimal: number;
    matchedExhaustiveWhenOptimal: number;
    mismatches: unknown[];
    maxSearchMs: number;
    avgSearchMs: number;
  };
  errors: unknown[];
}

const R = 6371;
const rad = (d: number) => (d * Math.PI) / 180;
function km(aLat: number, aLng: number, bLat: number, bLng: number) {
  const h =
    Math.sin(rad(bLat - aLat) / 2) ** 2 +
    Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLng - aLng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

type Avail = Map<string, Map<string, number>>; // node -> sku -> sellable

function makeCase(seed: number): Case {
  const rng = new Rng(seed);
  const skus = Array.from({ length: rng.int(2, 4) }, (_, i) => `P${i + 1}`);
  const nodes: NodeRow[] = Array.from({ length: rng.int(5, 8) }, (_, i) => ({
    id: `N${i + 1}`,
    type: i === 0 ? 'WAREHOUSE' : 'STORE',
    lat: Number(rng.float(-0.8, 0.8).toFixed(5)),
    lng: Number(rng.float(-0.8, 0.8).toFixed(5)),
  }));
  const inventory: InventoryRow[] = [];
  for (const n of nodes) {
    for (const sku of skus) {
      if (rng.next() < 0.5) {
        const safety = rng.int(0, 1);
        inventory.push({
          sku,
          nodeId: n.id,
          initialQty: rng.int(1, 3) + safety,
          safetyStock: safety,
        });
      }
    }
  }
  const sellable = (sku: string) =>
    inventory.filter((r) => r.sku === sku).reduce((s, r) => s + r.initialQty - r.safetyStock, 0);
  const demand = skus
    .map((sku) => ({ sku, qty: rng.int(1, 2) }))
    .filter((d) => sellable(d.sku) >= d.qty);
  const products = [...new Set(inventory.map((r) => r.sku))].map((sku) => ({
    sku,
    name: sku,
    priceMinor: 1000,
  }));
  return { products, nodes, inventory, demand };
}

/** A node `km` away from the customer at (0, 0), in a seeded direction. */
function nodeAt(id: string, km: number, rng: Rng, type: NodeRow['type'] = 'STORE'): NodeRow {
  const angle = rng.float(0, Math.PI * 2);
  const deg = km / 111.195;
  return {
    id,
    type,
    lat: Number((deg * Math.sin(angle)).toFixed(5)),
    lng: Number((deg * Math.cos(angle)).toFixed(5)),
  };
}

/**
 * Hard cases for greedy set cover. A nearby "trap" node stocks most of the lines; greedy takes it
 * first because it covers the most units, and then needs two more nodes. The real optimum is two
 * other nodes that split the lines between them. Case 0 is the brief's worked example
 * (W1 + S7 versus W2), which beats nearest-node-per-line but not set cover.
 */
function makeTrapCase(seed: number, index: number): Case {
  const rng = new Rng(seed);
  const product = (sku: string): ProductRow => ({ sku, name: sku, priceMinor: 1000 });
  if (index === 0) {
    const nodes = [
      nodeAt('W1', 10, rng, 'WAREHOUSE'),
      nodeAt('S7', 5, rng),
      nodeAt('W2', 40, rng, 'WAREHOUSE'),
    ];
    const inv = (sku: string, nodeId: string): InventoryRow => ({
      sku,
      nodeId,
      initialQty: 5,
      safetyStock: 0,
    });
    return {
      products: ['A', 'B', 'C'].map(product),
      nodes,
      inventory: [
        inv('A', 'W1'),
        inv('B', 'W1'),
        inv('C', 'S7'),
        inv('A', 'W2'),
        inv('B', 'W2'),
        inv('C', 'W2'),
      ],
      demand: ['A', 'B', 'C'].map((sku) => ({ sku, qty: 1 })),
    };
  }
  const skus = rng.sample(['P1', 'P2', 'P3', 'P4', 'P5', 'P6'], 6);
  const [a, b, c, d, e, f] = skus;
  const qty = rng.int(1, 2);
  const nodes = [
    nodeAt('T', rng.float(3, 15), rng), // covers a, b, c, d: the most units, so greedy takes it
    nodeAt('U', rng.float(20, 60), rng), // a, b, e
    nodeAt('V', rng.float(20, 60), rng), // c, d, f
  ];
  const inventory: InventoryRow[] = [];
  const stock = (nodeId: string, list: string[]) =>
    list.forEach((sku) => inventory.push({ sku, nodeId, initialQty: qty, safetyStock: 0 }));
  stock('T', [a, b, c, d]);
  stock('U', [a, b, e]);
  stock('V', [c, d, f]);
  const distractors = rng.int(1, 3); // single-SKU stores that never help a two-node plan
  for (let i = 0; i < distractors; i++) {
    const id = `D${i + 1}`;
    nodes.push(nodeAt(id, rng.float(5, 80), rng));
    stock(id, [rng.pick([e, f])]);
  }
  return {
    products: skus.map(product),
    nodes,
    inventory,
    demand: skus.map((sku) => ({ sku, qty })),
  };
}

function availability(c: Case): Avail {
  const a: Avail = new Map();
  for (const r of c.inventory) {
    const m = a.get(r.nodeId) ?? new Map<string, number>();
    m.set(r.sku, r.initialQty - r.safetyStock);
    a.set(r.nodeId, m);
  }
  return a;
}

function distances(c: Case) {
  return new Map(c.nodes.map((n) => [n.id, km(0, 0, n.lat, n.lng)]));
}

/** Nearest node per line, splitting a line over the nearest nodes in turn. */
function perLineGreedy(c: Case): string[] {
  const a = availability(c);
  const d = distances(c);
  const used = new Set<string>();
  for (const line of c.demand) {
    let need = line.qty;
    const order = [...a.keys()].sort((x, y) => d.get(x)! - d.get(y)! || x.localeCompare(y));
    for (const n of order) {
      const have = a.get(n)!.get(line.sku) ?? 0;
      const take = Math.min(need, have);
      if (take > 0) {
        a.get(n)!.set(line.sku, have - take);
        used.add(n);
        need -= take;
      }
      if (need === 0) break;
    }
  }
  return [...used];
}

/** Repeatedly the node covering the most remaining units (nearer on a tie). */
function setCoverGreedy(c: Case): string[] {
  const a = availability(c);
  const d = distances(c);
  const need = new Map(c.demand.map((x) => [x.sku, x.qty]));
  const chosen: string[] = [];
  while ([...need.values()].some((q) => q > 0)) {
    let best: string | null = null;
    let bestCover = 0;
    for (const [n, stock] of a) {
      if (chosen.includes(n)) continue;
      // Only what is still needed counts; a line already covered must not count as negative.
      const cover = [...need].reduce(
        (s, [sku, q]) => s + Math.min(Math.max(q, 0), stock.get(sku) ?? 0),
        0,
      );
      if (
        cover > bestCover ||
        (cover === bestCover && cover > 0 && best && d.get(n)! < d.get(best)!)
      ) {
        best = n;
        bestCover = cover;
      }
    }
    if (!best) throw new Error('set-cover greedy could not cover a feasible order');
    chosen.push(best);
    for (const [sku, q] of need) need.set(sku, q - (a.get(best)!.get(sku) ?? 0));
  }
  return chosen;
}

/** Smallest set of nodes that covers the demand, then the shortest total distance. */
function exhaustive(c: Case): { nodes: string[]; km: number } {
  const a = availability(c);
  const d = distances(c);
  const ids = [...a.keys()];
  const covers = (set: string[]) =>
    c.demand.every((x) => set.reduce((s, n) => s + (a.get(n)!.get(x.sku) ?? 0), 0) >= x.qty);
  for (let k = 1; k <= ids.length; k++) {
    let best: { nodes: string[]; km: number } | null = null;
    const walk = (start: number, set: string[]) => {
      if (set.length === k) {
        if (covers(set)) {
          const total = set.reduce((s, n) => s + d.get(n)!, 0);
          if (!best || total < best.km - 1e-9) best = { nodes: [...set], km: total };
        }
        return;
      }
      for (let i = start; i < ids.length; i++) walk(i + 1, [...set, ids[i]]);
    };
    walk(0, []);
    if (best) return best;
  }
  return { nodes: [], km: 0 };
}

export async function runAllocationBench(opts: {
  baseUrl: string;
  databaseUrl: string;
  cases: number;
  seed?: number;
  /** random: small random cases; trap: cases built so that greedy set cover goes wrong. */
  kind?: 'random' | 'trap';
}): Promise<BenchReport> {
  const db = new Client({ connectionString: opts.databaseUrl });
  await db.connect();
  const rows: Array<{
    greedy: number;
    cover: number;
    ours: number;
    best: number;
    optimal: boolean;
    match: boolean;
    ms: number;
  }> = [];
  const errors: unknown[] = [];
  const mismatches: unknown[] = [];
  try {
    for (let i = 0; i < opts.cases; i++) {
      const seed = (opts.seed ?? 9000) + i;
      const c = opts.kind === 'trap' ? makeTrapCase(seed, i) : makeCase(seed);
      if (c.demand.length === 0) continue;
      await loadData(db, c, `bench:${seed}`);
      const res = await fetch(`${opts.baseUrl}/api/v1/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': randomUUID(),
          'X-Client-Id': 'bench',
        },
        body: JSON.stringify({
          customerId: `bench-${seed}`,
          location: { lat: 0, lng: 0 },
          items: c.demand.map((d) => ({ sku: d.sku, quantity: d.qty })),
        }),
      });
      const body = (await res.json()) as { orderId?: string };
      if (res.status !== 201 || !body.orderId) {
        errors.push({ seed, status: res.status, body });
        continue;
      }
      const why = (await (
        await fetch(`${opts.baseUrl}/api/v1/orders/${body.orderId}/allocation`)
      ).json()) as {
        shipments: number;
        totalDistanceKm: number;
        optimal: boolean;
        durationMs: number;
      };
      const best = exhaustive(c);
      const match =
        why.shipments === best.nodes.length && Math.abs(why.totalDistanceKm - best.km) < 0.01;
      if (why.optimal && !match) {
        mismatches.push({
          seed,
          ours: [why.shipments, why.totalDistanceKm],
          exhaustive: [best.nodes.length, best.km],
        });
      }
      rows.push({
        greedy: perLineGreedy(c).length,
        cover: setCoverGreedy(c).length,
        ours: why.shipments,
        best: best.nodes.length,
        optimal: why.optimal,
        match,
        ms: why.durationMs,
      });
    }
  } finally {
    await db.end();
  }
  const n = rows.length || 1;
  const rate = (f: (r: (typeof rows)[number]) => number) =>
    Number((rows.filter((r) => f(r) > 1).length / n).toFixed(4));
  const avg = (f: (r: (typeof rows)[number]) => number) =>
    Number((rows.reduce((s, r) => s + f(r), 0) / n).toFixed(3));
  const splitRate = {
    perLineGreedy: rate((r) => r.greedy),
    setCoverGreedy: rate((r) => r.cover),
    ours: rate((r) => r.ours),
    exhaustive: rate((r) => r.best),
  };
  const optimal = rows.filter((r) => r.optimal);
  return {
    kind: opts.kind ?? 'random',
    cases: rows.length,
    oursFewerShipmentsThan: {
      perLineGreedy: rows.filter((r) => r.ours < r.greedy).length,
      setCoverGreedy: rows.filter((r) => r.ours < r.cover).length,
    },
    oursMoreShipmentsThan: {
      perLineGreedy: rows.filter((r) => r.ours > r.greedy).length,
      setCoverGreedy: rows.filter((r) => r.ours > r.cover).length,
    },
    ok:
      errors.length === 0 &&
      mismatches.length === 0 &&
      rows.every((r) => r.ours <= r.greedy && r.ours <= r.cover) &&
      (opts.kind === 'trap'
        ? rows.some((r) => r.ours < r.cover)
        : splitRate.ours < splitRate.perLineGreedy),
    splitRate,
    avgShipments: {
      perLineGreedy: avg((r) => r.greedy),
      setCoverGreedy: avg((r) => r.cover),
      ours: avg((r) => r.ours),
      exhaustive: avg((r) => r.best),
    },
    ours: {
      optimal: optimal.length,
      matchedExhaustiveWhenOptimal: optimal.filter((r) => r.match).length,
      mismatches,
      maxSearchMs: Math.max(0, ...rows.map((r) => r.ms)),
      avgSearchMs: avg((r) => r.ms),
    },
    errors: errors.slice(0, 10),
  };
}

export function summariseBench(r: BenchReport): string {
  return [
    `Allocation benchmark, ${r.kind === 'trap' ? 'trap cases where greedy set cover goes wrong' : 'small random cases'}: ${r.cases} orders, each checked out through the real API (${r.ok ? 'PASS' : 'FAIL'})`,
    `  split-shipment rate   per-line greedy ${(r.splitRate.perLineGreedy * 100).toFixed(1)}%   set-cover greedy ${(r.splitRate.setCoverGreedy * 100).toFixed(1)}%   ours ${(r.splitRate.ours * 100).toFixed(1)}%   exhaustive ${(r.splitRate.exhaustive * 100).toFixed(1)}%`,
    `  average shipments     per-line greedy ${r.avgShipments.perLineGreedy}   set-cover greedy ${r.avgShipments.setCoverGreedy}   ours ${r.avgShipments.ours}   exhaustive ${r.avgShipments.exhaustive}`,
    `  Level 2 check, split-shipment rate against the brief's greedy baseline (nearest node per line): ours ${(r.splitRate.ours * 100).toFixed(1)}% vs ${(r.splitRate.perLineGreedy * 100).toFixed(1)}%, strictly below: ${r.splitRate.ours < r.splitRate.perLineGreedy ? 'YES' : 'NO'}`,
    `  ours used fewer shipments than per-line greedy in ${r.oursFewerShipmentsThan.perLineGreedy} orders and than set-cover greedy in ${r.oursFewerShipmentsThan.setCoverGreedy}; more than either in ${r.oursMoreShipmentsThan.perLineGreedy + r.oursMoreShipmentsThan.setCoverGreedy}`,
    `  ours proved optimal in ${r.ours.optimal} cases; matched exhaustive search in ${r.ours.matchedExhaustiveWhenOptimal} of them`,
    `  search time: avg ${r.ours.avgSearchMs} ms, max ${r.ours.maxSearchMs} ms (budget 50 ms)`,
    `  errors: ${r.errors.length}`,
  ].join('\n');
}
