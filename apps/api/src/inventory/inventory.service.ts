import { Injectable } from '@nestjs/common';
import { metrics } from '../observability/metrics';
import { PoolClient } from 'pg';
import { Hold } from '../reservation/planner';
import { randomUUID } from 'node:crypto';
import { ApiError } from '../common/api-error';
import { DatabaseService } from '../common/database.service';
import { AdjustmentInput, InventoryQuery } from './inventory.dto';
import {
  adjustStock,
  appendLedger,
  listInventory,
  releaseStock,
  stockExists,
  tryHold,
} from './inventory.repository';

export interface HeldLine {
  sku: string;
  nodeId: string;
  qty: number;
  /** The reservation this stock was held for; written to the ledger. */
  referenceId: string;
}

@Injectable()
export class InventoryService {
  constructor(private readonly db: DatabaseService) {}

  async list(query: InventoryQuery) {
    const items = await listInventory(this.db.pool, query);
    return { items, limit: query.limit, offset: query.offset };
  }

  /** Operator adjustment. The ledger row is written in the same transaction as the stock change. */
  async adjustIn(client: PoolClient, input: AdjustmentInput) {
    const after = await adjustStock(client, input.sku, input.nodeId, input.delta);
    if (!after) {
      if (!(await stockExists(client, input.sku, input.nodeId))) {
        throw ApiError.notFound(
          'INVENTORY_NOT_FOUND',
          `no stock for ${input.sku} at ${input.nodeId}`,
        );
      }
      throw ApiError.conflict(
        'ADJUSTMENT_REJECTED',
        'on_hand would drop below reserved plus safety stock',
      );
    }
    await appendLedger(client, [
      {
        sku: input.sku,
        nodeId: input.nodeId,
        type: 'ADJUST',
        qty: input.delta,
        referenceId: `adjustment:${randomUUID()}`,
      },
    ]);
    return { sku: input.sku, nodeId: input.nodeId, delta: input.delta, ...after };
  }

  /**
   * Takes every hold, in (sku, nodeId) order so two carts can never wait on each other in a
   * circle. Stops at the first failure and returns false; the caller rolls back to its savepoint.
   */
  async holdAll(client: PoolClient, holds: Hold[], referenceId: string): Promise<boolean> {
    const ordered = [...holds].sort(
      (a, b) => a.sku.localeCompare(b.sku) || a.nodeId.localeCompare(b.nodeId),
    );
    for (const h of ordered) {
      if (!(await tryHold(client, h.sku, h.nodeId, h.qty))) {
        metrics.inc('soldonce_stock_update_conflicts_total', { sku: h.sku });
        return false;
      }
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
