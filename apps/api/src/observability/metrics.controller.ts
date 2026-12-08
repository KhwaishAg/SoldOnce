import { Controller, Get, Header } from '@nestjs/common';
import { loadConfig } from '../common/config';
import { DatabaseService } from '../common/database.service';
import { metrics } from './metrics';

@Controller()
export class MetricsController {
  private readonly replica = loadConfig().replicaId;

  constructor(private readonly db: DatabaseService) {}

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4')
  async scrape(): Promise<string> {
    const { rows } = await this.db.pool.query(
      `SELECT (SELECT COALESCE(sum(reserved), 0) FROM inventory)::int AS reserved,
              (SELECT count(*) FROM sagas WHERE state IN ('PAYMENT_UNKNOWN', 'NEEDS_REVIEW'))::int AS unknown,
              (SELECT count(*) FROM sagas WHERE state = 'NEEDS_REVIEW')::int AS review`,
    );
    return metrics.render([
      {
        name: 'soldonce_reserved_units',
        help: 'Units held right now, all nodes',
        value: rows[0].reserved,
      },
      {
        name: 'soldonce_unknown_payments_open',
        help: 'Sagas waiting for reconciliation',
        value: rows[0].unknown,
      },
      { name: 'soldonce_needs_review', help: 'Sagas in NEEDS_REVIEW', value: rows[0].review },
      {
        name: 'soldonce_replica_info',
        help: 'This replica',
        value: 1,
        labels: { replica: this.replica },
      },
    ]);
  }
}
