import { perLineGreedy, setCoverGreedy } from './baselines';
import {
  AllocationInput,
  assign,
  Candidate,
  candidates,
  canCover,
  nodeIds,
  Plan,
  PlanLine,
} from './model';

export type { AllocationInput, PlanLine } from './model';

export interface AllocationOptions {
  /** Time budget for the search. */
  budgetMs: number;
  /** Only this many nearest useful nodes are searched; if more exist the result is not optimal. */
  maxCandidates: number;
  /** Stop after this many search nodes (deterministic budget, for tests). */
  maxExplored?: number;
  now?: () => number;
}

export interface AllocationResult extends Plan {
  algorithm: 'bnb-v1' | 'set-cover-greedy';
  /** True only if the search finished and no candidate limit cut it. */
  optimal: boolean;
  selected: Array<{ node: string; reason: string }>;
  rejected: Array<{ nodes: string[]; reason: string }>;
  nodesExplored: number;
  durationMs: number;
}

interface Found {
  set: number[];
  km: number;
}

/**
 * FR-8. Lexicographic objective: fewest shipments (nodes), then the smallest total distance.
 * Searches plans of 1 node, then 2, and so on. Within a size it is a depth-first branch and
 * bound over nodes sorted nearest first:
 *  - a node that supplies nothing still needed is skipped;
 *  - a partial plan is cut when even the best remaining nodes cannot cover what is left;
 *  - a partial plan is cut when its distance already reaches the best (and runner-up) plan.
 * It never drops a node just because a nearer node stocks more, since a split can need both.
 * Pure: no I/O. Returns null only when the stock cannot cover the order at all.
 */
export function allocate(input: AllocationInput, opts: AllocationOptions): AllocationResult | null {
  const now = opts.now ?? (() => performance.now());
  const started = now();
  const all = candidates(input);
  if (!canCover(all, input.demand)) return null;
  const cands = all.slice(0, opts.maxCandidates);
  const truncated = cands.length < all.length;
  const n = cands.length;

  let explored = 0;
  let cut = false;
  const outOfBudget = () =>
    (opts.maxExplored !== undefined && explored >= opts.maxExplored) ||
    (explored % 64 === 0 && now() - started > opts.budgetMs);

  let best: Found | null = null;
  let runnerUp: Found | null = null;
  let size = 0;
  let smallerSizesExhausted = true;

  const record = (set: number[], km: number) => {
    if (!best || km < best.km - 1e-9) {
      runnerUp = best;
      best = { set: [...set], km };
    } else if (!runnerUp || km < runnerUp.km - 1e-9) {
      runnerUp = { set: [...set], km };
    }
  };

  /** Most units of line j that `slots` nodes from index `from` on could still give. */
  const topSum = (from: number, j: number, slots: number) =>
    cands
      .slice(from)
      .map((c) => c.stock[j])
      .sort((a, b) => b - a)
      .slice(0, slots)
      .reduce((a, b) => a + b, 0);

  const dfs = (start: number, set: number[], km: number, need: number[], k: number) => {
    if (need.every((q) => q <= 0)) return record(set, km);
    const slots = k - set.length;
    if (slots === 0) return;
    for (let i = start; i < n; i++) {
      if (cut) return;
      if (outOfBudget()) {
        cut = true;
        return;
      }
      explored++;
      const c = cands[i];
      const nextKm = km + c.km;
      // Nodes are nearest first, so every later node only makes the plan longer.
      if (
        best &&
        nextKm >= (best as Found).km - 1e-9 &&
        runnerUp &&
        nextKm >= (runnerUp as Found).km - 1e-9
      )
        return;
      if (!need.some((q, j) => q > 0 && c.stock[j] > 0)) continue;
      const left = need.map((q, j) => q - c.stock[j]);
      if (left.some((q, j) => q > 0 && topSum(i + 1, j, slots - 1) < q)) continue;
      dfs(i + 1, [...set, i], nextKm, left, k);
    }
  };

  for (size = 1; size <= n && !cut; size++) {
    dfs(
      0,
      [],
      0,
      input.demand.map((d) => d.qty),
      size,
    );
    if (best) break;
  }
  if (cut && !best) smallerSizesExhausted = false;

  const greedy = perLineGreedy(input);
  const elapsed = () => Math.round((now() - started) * 1000) / 1000;

  const found = best as Found | null;
  if (found) {
    const chosen = found.set.map((i) => cands[i]);
    const plan = assign(input, chosen);
    if (plan) {
      const second = runnerUp as Found | null;
      return {
        ...plan,
        algorithm: 'bnb-v1',
        optimal: !cut && !truncated,
        selected: explainSelected(input, plan),
        rejected: explainRejected(
          plan,
          size,
          smallerSizesExhausted,
          second ? second.set.map((i) => cands[i]) : null,
          second?.km,
          greedy,
        ),
        nodesExplored: explored,
        durationMs: elapsed(),
      };
    }
  }

  // Budget ran out before any plan, or the candidate limit hid the answer: fall back.
  const fallback = setCoverGreedy(input);
  if (!fallback) return null;
  return {
    ...fallback,
    algorithm: 'set-cover-greedy',
    optimal: false,
    selected: explainSelected(input, fallback),
    rejected: [],
    nodesExplored: explored,
    durationMs: elapsed(),
  };
}

function explainSelected(input: AllocationInput, plan: Plan): AllocationResult['selected'] {
  const ids = nodeIds(plan);
  if (ids.length === 1) {
    const reason =
      input.demand.length === 1
        ? 'covers the line in one shipment'
        : `covers all ${input.demand.length} lines in one shipment`;
    return [{ node: ids[0], reason }];
  }
  return ids.map((id) => ({
    node: id,
    reason: `supplies ${[...new Set(plan.lines.filter((l) => l.nodeId === id).map((l) => l.sku))].join(', ')}`,
  }));
}

/** Reasons from comparisons the search really made, with the real numbers. */
function explainRejected(
  plan: Plan,
  size: number,
  smallerSizesExhausted: boolean,
  runnerUp: Candidate[] | null,
  runnerUpKm: number | undefined,
  greedy: Plan | null,
): AllocationResult['rejected'] {
  const out: AllocationResult['rejected'] = [];
  if (size > 1 && smallerSizesExhausted) {
    out.push({
      nodes: [],
      reason:
        size === 2 ? 'no single node covers every line' : `no ${size - 1} nodes cover every line`,
    });
  }
  if (runnerUp && runnerUpKm !== undefined) {
    out.push({
      nodes: runnerUp.map((c) => c.id).sort(),
      reason: `same shipments, ${(runnerUpKm - plan.totalDistanceKm).toFixed(1)} km farther`,
    });
  }
  if (greedy) {
    const g = nodeIds(greedy);
    const ours = nodeIds(plan);
    if (g.join() !== ours.join()) {
      const reason =
        greedy.shipments > plan.shipments
          ? `${greedy.shipments} shipments (nearest node per line)`
          : `same shipments, ${(greedy.totalDistanceKm - plan.totalDistanceKm).toFixed(1)} km farther (nearest node per line)`;
      if (!out.some((r) => r.nodes.join() === g.join())) out.push({ nodes: g, reason });
    }
  }
  return out;
}

export type { PlanLine as AllocatedLine };
