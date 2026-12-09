import { Controller, Get } from '@nestjs/common';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from '../common/config';
import { DatabaseService } from '../common/database.service';

const CACHE_MS = 1000;
const ALIVE_WITHIN_S = 6;

/**
 * Read endpoints for the dashboard (docs/UI.md 6). Read-only: the UI never writes and never
 * controls processes.
 */
@Controller('api/v1')
export class DashboardController {
  private readonly config = loadConfig();
  private cached: { at: number; body: unknown } | null = null;

  constructor(private readonly db: DatabaseService) {}

  /**
   * Stock totals, orders by state, open unknown payments and each replica's last heartbeat.
   * Cached for 1 s per replica so many dashboards cannot load the database; generatedAt says how
   * old it is. Never used for stock decisions.
   */
  @Get('summary')
  async summary() {
    if (this.cached && Date.now() - this.cached.at < CACHE_MS) return this.cached.body;
    const stock = await this.db.pool.query(
      `SELECT COALESCE(sum(initial_qty), 0)::int AS initial,
              COALESCE(sum(sold), 0)::int AS sold,
              COALESCE(sum(reserved), 0)::int AS held,
              COALESCE(sum(LEAST(on_hand - reserved, safety_stock)), 0)::int AS safety,
              COALESCE(sum(GREATEST(0, on_hand - reserved - safety_stock)), 0)::int AS sellable,
              count(DISTINCT sku)::int AS skus, count(DISTINCT node_id)::int AS nodes
       FROM inventory`,
    );
    const orders = await this.db.pool.query(
      `SELECT status, count(*)::int AS n FROM orders GROUP BY status`,
    );
    const holds = await this.db.pool.query(
      `SELECT status, count(*)::int AS n FROM reservations WHERE status IN ('HELD', 'LOCKED') GROUP BY status`,
    );
    const replicas = await this.db.pool.query(
      `SELECT replica, started_at, last_seen,
              EXTRACT(EPOCH FROM clock_timestamp() - last_seen)::float8 AS age_s
       FROM replica_heartbeats ORDER BY replica`,
    );
    const now = await this.db.pool.query(`SELECT clock_timestamp() AS now`);
    const byState = Object.fromEntries(orders.rows.map((r) => [r.status, r.n]));
    const body = {
      generatedAt: now.rows[0].now,
      servedBy: this.config.replicaId,
      stock: stock.rows[0],
      orders: byState,
      unknownPayments: {
        open: byState.PAYMENT_UNKNOWN ?? 0,
        needsReview: byState.NEEDS_REVIEW ?? 0,
      },
      reservations: Object.fromEntries(holds.rows.map((r) => [r.status, r.n])),
      replicas: replicas.rows.map((r) => ({
        replica: r.replica,
        startedAt: r.started_at,
        lastSeen: r.last_seen,
        ageSeconds: Number(r.age_s.toFixed(1)),
        alive: r.age_s < ALIVE_WITHIN_S,
      })),
    };
    this.cached = { at: Date.now(), body };
    return body;
  }

  /**
   * The harness's latest reports, read from its reports folder: the invariant check and the demo
   * summary, each with the time it was written. These are past results, not live claims.
   */
  @Get('reports')
  async reports() {
    const dir = path.resolve(this.config.reportsDir);
    const read = async (name: string) => {
      try {
        const file = path.join(dir, name);
        const [text, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
        return { writtenAt: info.mtime.toISOString(), content: JSON.parse(text) };
      } catch {
        return null;
      }
    };
    let files: string[] = [];
    try {
      files = (await readdir(dir))
        .filter((f) => f.endsWith('.json') || f.endsWith('.txt') || f.endsWith('.md'))
        .sort();
    } catch {
      /* no reports yet */
    }
    return {
      files,
      invariants: await read('invariants.json'),
      demo: await read('demo-summary.json'),
      allocation: await read('allocation-bench.json'),
      hotSku: await read('hot-sku.json'),
    };
  }
}
