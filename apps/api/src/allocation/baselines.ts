import {
  AllocationInput,
  assign,
  Candidate,
  candidates,
  canCover,
  Plan,
  PlanLine,
  toPlan,
} from './model';

/**
 * Baseline 1, nearest node per line: each line takes from its nearest nodes in turn. This is what
 * splits orders into several shipments during a flash sale.
 */
export function perLineGreedy(input: AllocationInput): Plan | null {
  const cands = candidates(input);
  const left = cands.map((c) => [...c.stock]);
  const lines: PlanLine[] = [];
  for (const [j, d] of input.demand.entries()) {
    let need = d.qty;
    for (const [i, c] of cands.entries()) {
      if (need === 0) break;
      const take = Math.min(need, left[i][j]);
      if (take > 0) {
        lines.push({ sku: d.sku, nodeId: c.id, qty: take, distanceKm: c.km });
        left[i][j] -= take;
        need -= take;
      }
    }
    if (need > 0) return null;
  }
  return toPlan(lines);
}

/**
 * Baseline 2, set-cover greedy: repeatedly take the node that covers the most of what is still
 * needed (nearer node on a tie). Better than per-line greedy, but not always the fewest nodes.
 */
export function setCoverGreedy(input: AllocationInput): Plan | null {
  const cands = candidates(input);
  if (!canCover(cands, input.demand)) return null;
  const need = input.demand.map((d) => d.qty);
  const chosen: Candidate[] = [];
  const unused = [...cands];
  while (need.some((q) => q > 0)) {
    let bestIdx = -1;
    let bestCover = 0;
    for (const [i, c] of unused.entries()) {
      const cover = c.stock.reduce((s, q, j) => s + Math.min(q, Math.max(0, need[j])), 0);
      if (cover > bestCover) {
        bestCover = cover;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) return null;
    const [c] = unused.splice(bestIdx, 1);
    chosen.push(c);
    c.stock.forEach((q, j) => (need[j] -= q));
  }
  return assign(input, chosen);
}

/**
 * Reference answer for tests and the benchmark: tries every set of nodes, smallest first.
 * Exponential, so only for small cases.
 */
export function exhaustiveSearch(input: AllocationInput): Plan | null {
  const cands = candidates(input);
  if (!canCover(cands, input.demand)) return null;
  for (let k = 1; k <= cands.length; k++) {
    let best: { set: Candidate[]; km: number } | null = null;
    const pick = (start: number, set: Candidate[]) => {
      if (set.length === k) {
        if (!canCover(set, input.demand)) return;
        const km = set.reduce((s, c) => s + c.km, 0);
        if (!best || km < best.km - 1e-9) best = { set: [...set], km };
        return;
      }
      for (let i = start; i < cands.length; i++) pick(i + 1, [...set, cands[i]]);
    };
    pick(0, []);
    if (best) return assign(input, (best as { set: Candidate[] }).set);
  }
  return null;
}
