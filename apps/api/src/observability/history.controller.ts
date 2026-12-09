import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiError } from '../common/api-error';
import { DatabaseService } from '../common/database.service';

const RESERVATION_STATES = ['HELD', 'LOCKED', 'EXPIRED', 'RELEASED', 'CONSUMED'];

function limitOf(raw: string | undefined, fallback: number, max: number): number {
  const n = raw === undefined ? fallback : Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) throw ApiError.invalid(`limit must be 1 to ${max}`);
  return n;
}

/** Read-only history for the dashboard (docs/UI.md 6): reservations, the stock ledger, recent activity. */
@Controller('api/v1')
export class HistoryController {
  constructor(private readonly db: DatabaseService) {}

  /** Paged reservations, newest first, with the database time so countdowns do not trust the browser clock. */
  @Get('reservations')
  async reservations(
    @Query('status') status?: string,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
  ) {
    if (status !== undefined && !RESERVATION_STATES.includes(status)) {
      throw ApiError.invalid(`status must be one of ${RESERVATION_STATES.join(', ')}`);
    }
    const n = limitOf(limit, 50, 200);
    let after: { at: string; id: string } | null = null;
    if (cursor !== undefined) {
      const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
      if (!at || !id || Number.isNaN(Date.parse(at))) throw ApiError.invalid('cursor is not valid');
      after = { at, id };
    }
    const { rows } = await this.db.pool.query(
      `SELECT r.id, r.customer_id, r.status, r.expires_at, r.created_at,
              COALESCE(sum(l.qty), 0)::int AS units, count(l.*)::int AS lines
       FROM reservations r LEFT JOIN reservation_lines l ON l.reservation_id = r.id
       WHERE ($1::text IS NULL OR r.status = $1)
         AND ($2::timestamptz IS NULL OR (r.created_at, r.id) < ($2::timestamptz, $3::uuid))
       GROUP BY r.id
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT $4`,
      [status ?? null, after?.at ?? null, after?.id ?? null, n + 1],
    );
    const counts = await this.db.pool.query(
      `SELECT status, count(*)::int AS n FROM reservations GROUP BY status`,
    );
    const now = await this.db.pool.query(`SELECT clock_timestamp() AS now`);
    const page = rows.slice(0, n);
    const last = page[page.length - 1];
    return {
      now: now.rows[0].now,
      items: page.map((r) => ({
        reservationId: r.id,
        customerId: r.customer_id,
        status: r.status,
        expiresAt: r.expires_at,
        createdAt: r.created_at,
        units: r.units,
        lines: r.lines,
      })),
      counts: Object.fromEntries(counts.rows.map((c) => [c.status, c.n])),
      nextCursor:
        rows.length > n && last
          ? Buffer.from(`${new Date(last.created_at).toISOString()}|${last.id}`).toString(
              'base64url',
            )
          : null,
    };
  }

  /** Every stock movement of one SKU at one node, newest first (FR-12). */
  @Get('inventory/:sku/:nodeId/ledger')
  async ledger(
    @Param('sku') sku: string,
    @Param('nodeId') nodeId: string,
    @Query('limit') limit?: string,
  ) {
    const n = limitOf(limit, 100, 500);
    const exists = await this.db.pool.query(
      `SELECT 1 FROM inventory WHERE sku = $1 AND node_id = $2`,
      [sku, nodeId],
    );
    if (exists.rowCount === 0)
      throw ApiError.notFound('INVENTORY_NOT_FOUND', `no stock for ${sku} at ${nodeId}`);
    const { rows } = await this.db.pool.query(
      `SELECT id, type, qty, reference_id, created_at FROM stock_ledger
       WHERE sku = $1 AND node_id = $2 ORDER BY id DESC LIMIT $3`,
      [sku, nodeId, n],
    );
    return {
      sku,
      nodeId,
      items: rows.map((r) => ({
        id: Number(r.id),
        type: r.type,
        qty: r.qty,
        referenceId: r.reference_id,
        at: r.created_at,
      })),
    };
  }

  /** The latest saga steps and stock movements, merged by time. */
  @Get('activity')
  async activity(@Query('limit') limit?: string) {
    const n = limitOf(limit, 30, 200);
    const { rows } = await this.db.pool.query(
      `SELECT * FROM (
         (SELECT 'saga' AS kind, at, order_id::text AS ref, from_state, to_state, replica,
                 NULL::text AS sku, NULL::text AS node_id, NULL::int AS qty, NULL::text AS type
          FROM saga_steps ORDER BY id DESC LIMIT $1)
         UNION ALL
         (SELECT 'stock', created_at, reference_id, NULL, NULL, NULL, sku, node_id, qty, type
          FROM stock_ledger ORDER BY id DESC LIMIT $1)
       ) a ORDER BY at DESC LIMIT $1`,
      [n],
    );
    return {
      items: rows.map((r) =>
        r.kind === 'saga'
          ? {
              kind: 'saga',
              at: r.at,
              orderId: r.ref,
              from: r.from_state,
              to: r.to_state,
              replica: r.replica,
            }
          : {
              kind: 'stock',
              at: r.at,
              referenceId: r.ref,
              type: r.type,
              sku: r.sku,
              nodeId: r.node_id,
              qty: r.qty,
            },
      ),
    };
  }
}
