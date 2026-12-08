import { allocate, AllocationInput, AllocationResult } from '../../src/allocation/allocate';
import { exhaustiveSearch, perLineGreedy, setCoverGreedy } from '../../src/allocation/baselines';

const KM_PER_DEGREE = (2 * Math.PI * 6371) / 360;
/** A node on the equator `km` east of the customer at (0, 0). */
const node = (nodeId: string, km: number, available: Record<string, number>) => ({
  nodeId,
  lat: 0,
  lng: km / KM_PER_DEGREE,
  available,
});
const here = { lat: 0, lng: 0 };
const opts = { budgetMs: 1000, maxCandidates: 64 };

/** Every line is fully allocated, never beyond a node's available stock. */
function expectValid(
  input: AllocationInput,
  plan: { lines: Array<{ sku: string; nodeId: string; qty: number }> },
) {
  for (const d of input.demand) {
    const got = plan.lines.filter((l) => l.sku === d.sku).reduce((s, l) => s + l.qty, 0);
    expect(got).toBe(d.qty);
  }
  for (const l of plan.lines) {
    expect(l.qty).toBeGreaterThan(0);
    const n = input.nodes.find((x) => x.nodeId === l.nodeId)!;
    const used = plan.lines
      .filter((x) => x.nodeId === l.nodeId && x.sku === l.sku)
      .reduce((s, x) => s + x.qty, 0);
    expect(used).toBeLessThanOrEqual(n.available[l.sku] ?? 0);
  }
}
const shipments = (plan: { lines: Array<{ nodeId: string }> }) =>
  new Set(plan.lines.map((l) => l.nodeId)).size;

/** Seeded PRNG so every random case is reproducible. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomCase(seed: number, maxNodes: number, maxSkus: number): AllocationInput {
  const r = rng(seed);
  const int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
  const skus = Array.from({ length: int(1, maxSkus) }, (_, i) => `S${i}`);
  const nodes = Array.from({ length: int(2, maxNodes) }, (_, i) => {
    const available: Record<string, number> = {};
    for (const s of skus) if (r() < 0.55) available[s] = int(1, 4);
    return node(`N${i}`, int(1, 200), available);
  });
  const demand = skus
    .map((sku) => ({ sku, qty: int(1, 3) }))
    .filter((d) => nodes.reduce((s, n) => s + (n.available[d.sku] ?? 0), 0) >= d.qty);
  return { demand: demand.length ? demand : [{ sku: skus[0], qty: 1 }], customer: here, nodes };
}

describe('allocation search (pure)', () => {
  it('worked example: W2 alone beats nearest-node-per-line (W1 + S7)', () => {
    const input: AllocationInput = {
      demand: [
        { sku: 'A', qty: 1 },
        { sku: 'B', qty: 1 },
        { sku: 'C', qty: 1 },
      ],
      customer: here,
      nodes: [
        node('W1', 10, { A: 5, B: 5 }),
        node('S7', 5, { C: 5 }),
        node('W2', 40, { A: 5, B: 5, C: 5 }),
      ],
    };
    const plan = allocate(input, opts)!;
    expect(plan).toMatchObject({ algorithm: 'bnb-v1', optimal: true, shipments: 1 });
    expect(plan.totalDistanceKm).toBeCloseTo(40, 1);
    expect(new Set(plan.lines.map((l) => l.nodeId))).toEqual(new Set(['W2']));
    expectValid(input, plan);

    const greedy = perLineGreedy(input)!;
    expect(new Set(greedy.lines.map((l) => l.nodeId))).toEqual(new Set(['W1', 'S7']));

    // The explanation comes from what the search really compared.
    expect(plan.selected).toEqual([{ node: 'W2', reason: 'covers all 3 lines in one shipment' }]);
    expect(plan.rejected).toContainEqual({
      nodes: ['S7', 'W1'],
      reason: '2 shipments (nearest node per line)',
    });
  });

  it('splits a line across nodes when no node has enough', () => {
    const input: AllocationInput = {
      demand: [{ sku: 'A', qty: 5 }],
      customer: here,
      nodes: [node('N1', 5, { A: 3 }), node('N2', 6, { A: 2 }), node('N3', 90, { A: 1 })],
    };
    const plan = allocate(input, opts)!;
    expect(plan.shipments).toBe(2);
    expect(new Set(plan.lines.map((l) => l.nodeId))).toEqual(new Set(['N1', 'N2']));
    expect(plan.rejected).toContainEqual({ nodes: [], reason: 'no single node covers every line' });
    expectValid(input, plan);
  });

  it('keeps a nearer node that stocks less when a split needs it', () => {
    // N3 has more A than N1, but the best two-node plan is N1 + N2, not N3 + anything.
    const input: AllocationInput = {
      demand: [
        { sku: 'A', qty: 3 },
        { sku: 'B', qty: 1 },
      ],
      customer: here,
      nodes: [node('N1', 1, { A: 2 }), node('N2', 2, { A: 1, B: 1 }), node('N3', 50, { A: 3 })],
    };
    const plan = allocate(input, opts)!;
    expect(new Set(plan.lines.map((l) => l.nodeId))).toEqual(new Set(['N1', 'N2']));
    expect(plan.optimal).toBe(true);
  });

  it('chooses the shorter of two plans with the same number of shipments, and says by how much', () => {
    const input: AllocationInput = {
      demand: [{ sku: 'A', qty: 1 }],
      customer: here,
      nodes: [node('FAR', 30, { A: 1 }), node('NEAR', 10, { A: 1 })],
    };
    const plan = allocate(input, opts)!;
    expect(plan.lines).toEqual([expect.objectContaining({ nodeId: 'NEAR', qty: 1 })]);
    expect(plan.rejected).toContainEqual({
      nodes: ['FAR'],
      reason: 'same shipments, 20.0 km farther',
    });
  });

  it('returns null when the stock cannot cover the order', () => {
    const input: AllocationInput = {
      demand: [{ sku: 'A', qty: 9 }],
      customer: here,
      nodes: [node('N1', 5, { A: 2 })],
    };
    expect(allocate(input, opts)).toBeNull();
  });

  it('prefers the nodes the order already holds when it splits a line, so fewer holds move', () => {
    const input: AllocationInput = {
      demand: [{ sku: 'A', qty: 2 }],
      customer: here,
      nodes: [node('N1', 5, { A: 2 })],
      held: [{ sku: 'A', nodeId: 'N1', qty: 2 }],
    };
    expect(allocate(input, opts)!.lines).toEqual([
      expect.objectContaining({ nodeId: 'N1', qty: 2 }),
    ]);
  });

  it('matches exhaustive search on 300 random small cases whenever it says optimal', () => {
    let optimalCount = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const input = randomCase(seed, 8, 4);
      const ours = allocate(input, opts);
      const best = exhaustiveSearch(input);
      if (best === null) {
        expect(ours).toBeNull();
        continue;
      }
      expect(ours).not.toBeNull();
      expectValid(input, ours!);
      if (ours!.optimal) {
        optimalCount++;
        expect(ours!.shipments).toBe(shipments(best));
        expect(ours!.totalDistanceKm).toBeCloseTo(best.totalDistanceKm, 6);
      }
    }
    expect(optimalCount).toBeGreaterThan(250);
  });

  it('when the budget runs out: a valid plan marked optimal: false, then set-cover greedy, never nothing', () => {
    const input = randomCase(77, 40, 6);
    const cut = allocate(input, { ...opts, maxExplored: 3 })!;
    expect(cut.optimal).toBe(false);
    expectValid(input, cut);

    const none = allocate(input, { ...opts, maxExplored: 0 })!;
    expect(none.optimal).toBe(false);
    expect(none.algorithm).toBe('set-cover-greedy');
    expectValid(input, none);
    expect(shipments(none)).toBe(shipments(setCoverGreedy(input)!));
  });

  it('marks a plan non-optimal when the candidate limit cut nodes out', () => {
    const input = randomCase(5, 20, 2);
    const plan = allocate(input, { ...opts, maxCandidates: 3 });
    if (plan) expect(plan.optimal).toBe(false);
  });

  it('records how much it searched', () => {
    const plan = allocate(randomCase(9, 8, 3), opts)!;
    expect(plan.nodesExplored).toBeGreaterThan(0);
    expect(plan.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('split rate on 500 seeded orders is strictly below per-line greedy, and set cover is never better', () => {
    let ours = 0;
    let greedy = 0;
    let cover = 0;
    let n = 0;
    for (let seed = 1000; seed < 1500; seed++) {
      const input = randomCase(seed, 12, 4);
      const a = allocate(input, opts);
      const g = perLineGreedy(input);
      const c = setCoverGreedy(input);
      if (!a || !g || !c) continue;
      n++;
      if (a.shipments > 1) ours++;
      if (shipments(g) > 1) greedy++;
      if (shipments(c) > 1) cover++;
      expect(a.shipments).toBeLessThanOrEqual(shipments(g));
      expect(a.shipments).toBeLessThanOrEqual(shipments(c));
    }
    expect(ours / n).toBeLessThan(greedy / n);
    expect(ours).toBeLessThanOrEqual(cover);
  });
});
