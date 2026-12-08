import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { metrics } from '../observability/metrics';
import { SagaRunner } from '../checkout/saga.runner';
import { appendStep, claimDue } from '../checkout/saga.repository';
import { loadConfig } from '../common/config';
import { DatabaseService } from '../common/database.service';
import { runWithContext } from '../common/request-context';

const BATCH_SIZE = 10;

/**
 * FR-7 and FR-9 in one worker, running in every replica. Each tick it claims sagas that are not
 * finished and have no live lease: sagas whose replica died (lease expired) and unknown payments
 * waiting for their next reconciliation try. Nothing is kept in memory; the claim is all in
 * PostgreSQL, so a restarted or different replica picks up exactly where the last one stopped.
 */
@Injectable()
export class SagaWorker implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SagaWorker.name);
  private readonly config = loadConfig();
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly db: DatabaseService,
    private readonly runner: SagaRunner,
  ) {}

  onApplicationBootstrap() {
    if (!this.config.recoveryEnabled) return;
    this.timer = setInterval(() => {
      void this.tick().catch((err: Error) =>
        this.logger.error(`saga worker tick failed: ${err.message}`),
      );
    }, this.config.recoveryIntervalMs);
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Claims due sagas and drives each one. Returns how many it claimed. */
  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const me = this.config.replicaId;
      const claimed = await claimDue(this.db.pool, me, this.config.sagaLeaseSeconds, BATCH_SIZE);
      await Promise.all(
        claimed.map(async (s) => {
          if (s.previousOwner && s.previousOwner !== me) {
            // A recovery: record who took over, for the saga timeline.
            this.logger.warn(`saga ${s.orderId}: recovered from ${s.previousOwner} in ${s.state}`);
            metrics.inc('soldonce_saga_recoveries_total');
            await appendStep(this.db.pool, s.orderId, s.state, s.state, me);
          }
          try {
            await runWithContext({ correlationId: `saga:${s.orderId}`, orderId: s.orderId }, () =>
              this.runner.drive(s.orderId, { recovered: true }),
            );
          } catch (err) {
            this.logger.error(`saga ${s.orderId}: ${(err as Error).message}`);
          }
        }),
      );
      return claimed.length;
    } finally {
      this.running = false;
    }
  }
}
