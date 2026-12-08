import { haversineKm } from '../common/geo';

export interface StockCandidate {
  sku: string;
  nodeId: string;
  /** Units that can still be sold online: on_hand - reserved - safety_stock, never below 0. */
  sellable: number;
  lat: number;
  lng: number;
}

export interface Hold {
  sku: string;
  nodeId: string;
  qty: number;
}

export interface Line {
  sku: string;
  quantity: number;
}

/**
 * A simple feasible node picker for reservations. For each line it takes the nearest node that
 * can cover the whole quantity, or else fills the line from the nearest nodes in turn. It does
 * not minimise shipments: that is the allocation search, which runs at checkout. The result is
 * sorted by (sku, nodeId), the order in which stock rows must be locked.
 * Returns null if any line cannot be covered, because a cart is held completely or not at all.
 */
export function planHolds(
  lines: Line[],
  customer: { lat: number; lng: number },
  candidates: StockCandidate[],
): Hold[] | null {
  const holds: Hold[] = [];
  for (const line of lines) {
    const nearestFirst = candidates
      .filter((c) => c.sku === line.sku && c.sellable > 0)
      .map((c) => ({ c, km: haversineKm(customer.lat, customer.lng, c.lat, c.lng) }))
      .sort((a, b) => a.km - b.km || a.c.nodeId.localeCompare(b.c.nodeId))
      .map((x) => x.c);

    const single = nearestFirst.find((c) => c.sellable >= line.quantity);
    if (single) {
      holds.push({ sku: line.sku, nodeId: single.nodeId, qty: line.quantity });
      continue;
    }
    let left = line.quantity;
    for (const node of nearestFirst) {
      if (left === 0) break;
      const take = Math.min(left, node.sellable);
      holds.push({ sku: line.sku, nodeId: node.nodeId, qty: take });
      left -= take;
    }
    if (left > 0) return null;
  }
  return holds.sort((a, b) => a.sku.localeCompare(b.sku) || a.nodeId.localeCompare(b.nodeId));
}
