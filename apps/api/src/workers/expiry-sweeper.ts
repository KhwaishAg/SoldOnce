import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { metrics } from '../observability/metrics';
import { loadConfig } from '../common/config';
import { DatabaseService } from '../common/database.service';
import { InventoryService } from '../inventory/inventory.service';

const BATCH_SIZE = 50;

/**
 * FR-3. Every replica runs one. Each pass claims a batch of expired holds with
 * FOR UPDATE SKIP LOCKED, so two sweepers never take the same row, and marks them EXPIRED while
 * releasing their stock in the same transaction. No API call is needed.
 */
@Injectable()
export class ExpirySweeper implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(ExpirySweeper.name);
  private readonly config = loadConfig();
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly db: DatabaseService,
    private readonly inventory: InventoryService,
  ) {}

  onApplicationBootstrap() {
    if (!this.config.sweeperEnabled) return;
    this.timer = setInterval(() => {
      void this.tick().catch((err: Error) => this.logger.error(`sweep failed: ${err.message}`));
    }, this.config.sweepIntervalMs);
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Expires every hold that is due, in batches. Returns how many were expired. */
  async tick(): Promise<number> {
    if (this.running) return 0; // never overlap with ourselves
    this.running = true;
    try {
      let total = 0;
      for (;;) {
        const expired = await this.sweepBatch();
        total += expired;
        if (expired < BATCH_SIZE) return total;
      }
    } finally {
      this.running = false;
    }
  }

  private async sweepBatch(): Promise<number> {
    return this.db.transaction(async (client) => {
      const claimed = await client.query(
        `SELECT id FROM reservations
         WHERE status = 'HELD' AND expires_at <= clock_timestamp()
         ORDER BY expires_at
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [BATCH_SIZE],
      );
      if (claimed.rowCount === 0) return 0;
      const ids = claimed.rows.map((r) => r.id as string);
      await client.query(`UPDATE reservations SET status = 'EXPIRED' WHERE id = ANY($1::uuid[])`, [
        ids,
      ]);
      const lines = await client.query(
        `SELECT reservation_id, sku, node_id, qty FROM reservation_lines WHERE reservation_id = ANY($1::uuid[])`,
        [ids],
      );
      await this.inventory.releaseAll(
        client,
        lines.rows.map((l) => ({
          sku: l.sku,
          nodeId: l.node_id,
          qty: l.qty,
          referenceId: l.reservation_id,
        })),
      );
      metrics.inc('soldonce_expired_holds_total', {}, ids.length);
      return ids.length;
    });
  }
}
