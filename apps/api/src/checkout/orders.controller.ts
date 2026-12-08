import { Controller, Get, Param, Query } from '@nestjs/common';
import { AllocationStore } from '../allocation/allocation.store';
import { ApiError } from '../common/api-error';
import { DatabaseService } from '../common/database.service';
import { isUuid } from '../reservation/reservation.dto';

const ORDER_STATES = [
  'PAYMENT_PENDING',
  'PAYMENT_UNKNOWN',
  'PAID',
  'ALLOCATED',
  'CONFIRMED',
  'PAYMENT_DECLINED',
  'COMPENSATING',
  'FAILED',
  'NEEDS_REVIEW',
];

/** Read side for orders and sagas: GET /orders, GET /orders/{id}, GET /sagas, GET /sagas/{orderId}. */
@Controller('api/v1')
export class OrdersController {
  constructor(
    private readonly db: DatabaseService,
    private readonly allocation: AllocationStore,
  ) {}

  /** FR-10: which nodes ship the order, and why the other plans lost. */
  @Get('orders/:id/allocation')
  async allocationOf(@Param('id') id: string) {
    const why = isUuid(id) ? await this.allocation.explanation(id) : null;
    if (!why) throw ApiError.notFound('ALLOCATION_NOT_FOUND', `no allocation for order ${id}`);
    return why;
  }

  /**
   * Paged order list for the dashboard (docs/UI.md 6), newest first, with an optional state
   * filter and the count of orders in every state. Keyset paging: `cursor` is opaque.
   */
  @Get('orders')
  async orders(
    @Query('status') status?: string,
    @Query('limit') limit?: string,
    @Query('cursor') cursor?: string,
  ) {
    if (status !== undefined && !ORDER_STATES.includes(status)) {
      throw ApiError.invalid(`status must be one of ${ORDER_STATES.join(', ')}`);
    }
    const n = limit === undefined ? 50 : Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) throw ApiError.invalid('limit must be 1 to 200');
    let after: { at: string; id: string } | null = null;
    if (cursor !== undefined) {
      const [at, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
      if (!at || !id || !isUuid(id) || Number.isNaN(Date.parse(at)))
        throw ApiError.invalid('cursor is not valid');
      after = { at, id };
    }
    const { rows } = await this.db.pool.query(
      `SELECT o.id, o.status, o.total_minor, o.created_at, o.reservation_id,
              s.state, s.lease_owner, s.lease_until, s.attempts
       FROM orders o LEFT JOIN sagas s ON s.order_id = o.id
       WHERE ($1::text IS NULL OR o.status = $1)
         AND ($2::timestamptz IS NULL OR (o.created_at, o.id) < ($2::timestamptz, $3::uuid))
       ORDER BY o.created_at DESC, o.id DESC
       LIMIT $4`,
      [status ?? null, after?.at ?? null, after?.id ?? null, n + 1],
    );
    const counts = await this.db.pool.query(
      `SELECT status, count(*)::int AS n FROM orders GROUP BY status`,
    );
    const page = rows.slice(0, n);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        orderId: r.id,
        status: r.status,
        totalMinor: Number(r.total_minor),
        createdAt: r.created_at,
        reservationId: r.reservation_id,
        saga: {
          state: r.state,
          leaseOwner: r.lease_owner,
          leaseUntil: r.lease_until,
          attempts: r.attempts,
        },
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

  @Get('orders/:id')
  async order(@Param('id') id: string) {
    if (!isUuid(id)) throw ApiError.notFound('ORDER_NOT_FOUND', `no order ${id}`);
    const { rows } = await this.db.pool.query(
      `SELECT o.id, o.reservation_id, o.status, o.total_minor, o.created_at, p.reference, p.status AS payment_status
       FROM orders o LEFT JOIN payments p ON p.order_id = o.id WHERE o.id = $1`,
      [id],
    );
    if (rows.length === 0) throw ApiError.notFound('ORDER_NOT_FOUND', `no order ${id}`);
    const lines = await this.db.pool.query(
      `SELECT sku, qty FROM order_lines WHERE order_id = $1 ORDER BY sku`,
      [id],
    );
    const allocations = await this.db.pool.query(
      `SELECT sku, node_id, qty, distance_km FROM allocations WHERE order_id = $1 ORDER BY sku, node_id`,
      [id],
    );
    const o = rows[0];
    return {
      orderId: o.id,
      reservationId: o.reservation_id,
      status: o.status,
      totalMinor: Number(o.total_minor),
      createdAt: o.created_at,
      lines: lines.rows.map((l) => ({ sku: l.sku, quantity: l.qty })),
      payment: { reference: o.reference, status: o.payment_status },
      allocations: allocations.rows.map((a) => ({
        sku: a.sku,
        nodeId: a.node_id,
        quantity: a.qty,
        distanceKm: Number(a.distance_km),
      })),
    };
  }

  @Get('sagas')
  async sagas(@Query('state') state?: string, @Query('limit') limit?: string) {
    const n = limit === undefined ? 100 : Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 1000)
      throw ApiError.invalid('limit must be 1 to 1000');
    const { rows } = await this.db.pool.query(
      `SELECT order_id, state, version, lease_owner, lease_until, attempts FROM sagas
       WHERE $1::text IS NULL OR state = $1 ORDER BY next_run_at DESC LIMIT $2`,
      [state ?? null, n],
    );
    return { items: rows.map(sagaView) };
  }

  @Get('sagas/:orderId')
  async saga(@Param('orderId') orderId: string) {
    if (!isUuid(orderId)) throw ApiError.notFound('SAGA_NOT_FOUND', `no saga ${orderId}`);
    const { rows } = await this.db.pool.query(
      `SELECT order_id, state, version, lease_owner, lease_until, attempts FROM sagas WHERE order_id = $1`,
      [orderId],
    );
    if (rows.length === 0) throw ApiError.notFound('SAGA_NOT_FOUND', `no saga ${orderId}`);
    const steps = await this.db.pool.query(
      `SELECT from_state, to_state, replica, at FROM saga_steps WHERE order_id = $1 ORDER BY id`,
      [orderId],
    );
    return {
      ...sagaView(rows[0]),
      steps: steps.rows.map((s) => ({
        from: s.from_state,
        to: s.to_state,
        replica: s.replica,
        at: s.at,
      })),
    };
  }
}

function sagaView(r: Record<string, unknown>) {
  return {
    orderId: r.order_id,
    state: r.state,
    version: r.version,
    leaseOwner: r.lease_owner,
    leaseUntil: r.lease_until,
    attempts: r.attempts,
  };
}
