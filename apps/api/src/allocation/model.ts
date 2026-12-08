import { haversineKm } from '../common/geo';

export interface AllocationInput {
  demand: Array<{ sku: string; qty: number }>;
  customer: { lat: number; lng: number };
  /**
   * Nodes and what each can give this order: its sellable stock (never safety stock) plus what
   * this order already holds there.
   */
  nodes: Array<{ nodeId: string; lat: number; lng: number; available: Record<string, number> }>;
  /** What the order holds now. Used only to prefer keeping holds where they are. */
  held?: Array<{ sku: string; nodeId: string; qty: number }>;
}

export interface PlanLine {
  sku: string;
  nodeId: string;
  qty: number;
  distanceKm: number;
}

export interface Plan {
  lines: PlanLine[];
  shipments: number;
  totalDistanceKm: number;
}

/** A node prepared for search: distance, and stock per demand line (index matches `demand`). */
export interface Candidate {
  id: string;
  km: number;
  stock: number[];
}

/** Nodes that can supply at least one demanded SKU, nearest first, ties by id. */
export function candidates(input: AllocationInput): Candidate[] {
  return input.nodes
    .map((n) => ({
      id: n.nodeId,
      km: haversineKm(input.customer.lat, input.customer.lng, n.lat, n.lng),
      stock: input.demand.map((d) => Math.max(0, n.available[d.sku] ?? 0)),
    }))
    .filter((c) => c.stock.some((s) => s > 0))
    .sort((a, b) => a.km - b.km || a.id.localeCompare(b.id));
}

export function canCover(cands: Candidate[], demand: AllocationInput['demand']): boolean {
  return demand.every((d, j) => cands.reduce((s, c) => s + c.stock[j], 0) >= d.qty);
}

/**
 * Splits the demand over a chosen set of nodes that can cover it. For each line it takes first
 * from nodes the order already holds that SKU at (so fewer holds move), then nearest first.
 */
export function assign(input: AllocationInput, chosen: Candidate[]): Plan | null {
  const heldAt = (sku: string, nodeId: string) =>
    (input.held ?? [])
      .filter((h) => h.sku === sku && h.nodeId === nodeId)
      .reduce((s, h) => s + h.qty, 0);
  const lines: PlanLine[] = [];
  for (const [j, d] of input.demand.entries()) {
    let left = d.qty;
    const order = [...chosen].sort(
      (a, b) =>
        heldAt(d.sku, b.id) - heldAt(d.sku, a.id) || a.km - b.km || a.id.localeCompare(b.id),
    );
    for (const c of order) {
      if (left === 0) break;
      const take = Math.min(left, c.stock[j]);
      if (take > 0) {
        lines.push({ sku: d.sku, nodeId: c.id, qty: take, distanceKm: c.km });
        left -= take;
      }
    }
    if (left > 0) return null;
  }
  return toPlan(lines);
}

export function toPlan(lines: PlanLine[]): Plan {
  const km = new Map<string, number>();
  for (const l of lines) km.set(l.nodeId, l.distanceKm);
  const total = [...km.values()].reduce((a, b) => a + b, 0);
  return { lines, shipments: km.size, totalDistanceKm: total };
}

export const nodeIds = (plan: { lines: Array<{ nodeId: string }> }) =>
  [...new Set(plan.lines.map((l) => l.nodeId))].sort();
