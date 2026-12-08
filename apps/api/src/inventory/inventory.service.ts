import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Hold } from '../reservation/planner';
import { appendLedger, releaseStock, tryHold } from './inventory.repository';

export interface HeldLine {
  sku: string;
  nodeId: string;
  qty: number;
  /** The reservation this stock was held for; written to the ledger. */
  referenceId: string;
}

@Injectable()
export class InventoryService {
  /**
   * Takes every hold, in (sku, nodeId) order so two carts can never wait on each other in a
   * circle. Stops at the first failure and returns false; the caller rolls back to its savepoint.
   */
  async holdAll(client: PoolClient, holds: Hold[], referenceId: string): Promise<boolean> {
    const ordered = [...holds].sort(
      (a, b) => a.sku.localeCompare(b.sku) || a.nodeId.localeCompare(b.nodeId),
    );
    for (const h of ordered) {
      if (!(await tryHold(client, h.sku, h.nodeId, h.qty))) return false;
    }
    await appendLedger(
      client,
      ordered.map((h) => ({ sku: h.sku, nodeId: h.nodeId, type: 'HOLD', qty: h.qty, referenceId })),
    );
    return true;
  }

  /**
   * Releases held lines. Quantities are summed per (sku, node) and applied in lock order, even
   * when many reservations are released together, so the sweeper cannot deadlock with a request.
   */
  async releaseAll(client: PoolClient, lines: HeldLine[]): Promise<void> {
    const totals = new Map<string, { sku: string; nodeId: string; qty: number }>();
    for (const l of lines) {
      const key = `${l.sku}\u0000${l.nodeId}`;
      const t = totals.get(key) ?? { sku: l.sku, nodeId: l.nodeId, qty: 0 };
      t.qty += l.qty;
      totals.set(key, t);
    }
    const ordered = [...totals.values()].sort(
      (a, b) => a.sku.localeCompare(b.sku) || a.nodeId.localeCompare(b.nodeId),
    );
    for (const t of ordered) await releaseStock(client, t.sku, t.nodeId, t.qty);
    await appendLedger(
      client,
      lines.map((l) => ({
        sku: l.sku,
        nodeId: l.nodeId,
        type: 'RELEASE',
        qty: l.qty,
        referenceId: l.referenceId,
      })),
    );
  }
}
