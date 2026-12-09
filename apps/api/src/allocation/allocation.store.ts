import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService, Queryable } from '../common/database.service';
import { haversineKm } from '../common/geo';
import { appendLedger } from '../inventory/inventory.repository';
import type { AllocationResult } from './allocate';
import { AllocationInput, PlanLine } from './model';

/** The database side of allocation: read the snapshot, move holds, store the plan and its reasons. */
@Injectable()
export class AllocationStore {
  constructor(private readonly db: DatabaseService) {}

  /**
   * What the search needs for one order: its lines, the customer, its current holds, and for every
   * node with stock of an ordered SKU what that node can give this order: sellable stock (never
   * safety stock) plus what this order already holds there. Read without locks; the move below
   * re-checks every unit it takes.
   */
  async snapshot(q: Queryable, orderId: string, reservationId: string): Promise<AllocationInput> {
    const demand = await q.query(
      `SELECT sku, qty FROM order_lines WHERE order_id = $1 ORDER BY sku`,
      [orderId],
    );
    const res = await q.query(`SELECT lat, lng FROM reservations WHERE id = $1`, [reservationId]);
    const held = await q.query(
      `SELECT sku, node_id, sum(qty)::int AS qty FROM reservation_lines WHERE reservation_id = $1 GROUP BY sku, node_id`,
      [reservationId],
    );
    const skus = demand.rows.map((r) => r.sku as string);
    const stock = await q.query(
      `SELECT i.sku, i.node_id, n.lat, n.lng,
              GREATEST(0, i.on_hand - i.reserved - i.safety_stock) + COALESCE(h.qty, 0) AS available
       FROM inventory i
       JOIN nodes n ON n.id = i.node_id
       LEFT JOIN (SELECT sku, node_id, sum(qty) AS qty FROM reservation_lines
                  WHERE reservation_id = $2 GROUP BY sku, node_id) h
              ON h.sku = i.sku AND h.node_id = i.node_id
       WHERE i.sku = ANY($1::text[])
         AND GREATEST(0, i.on_hand - i.reserved - i.safety_stock) + COALESCE(h.qty, 0) > 0`,
      [skus, reservationId],
    );
    const nodes = new Map<string, AllocationInput['nodes'][number]>();
    for (const r of stock.rows) {
      const n: AllocationInput['nodes'][number] = nodes.get(r.node_id) ?? {
        nodeId: r.node_id,
        lat: r.lat,
        lng: r.lng,
        available: {},
      };
      n.available[r.sku] = Number(r.available);
      nodes.set(r.node_id, n);
    }
    return {
      demand: demand.rows.map((r) => ({ sku: r.sku, qty: r.qty })),
      customer: { lat: res.rows[0].lat, lng: res.rows[0].lng },
      nodes: [...nodes.values()],
      held: held.rows.map((r) => ({ sku: r.sku, nodeId: r.node_id, qty: r.qty })),
    };
  }

  /**
   * Moves the reservation's holds to `lines`, all or nothing. Stock taken at a new node uses the
   * same conditional update as a reservation, applied in (sku, node) order; stock given back at an
   * old node is a plain release. Every change gets a signed MOVE ledger row. If any unit cannot be
   * taken, everything rolls back to the savepoint and it returns false: the original holds stay,
   * and they are already a valid plan.
   */
  async tryMoveHolds(
    reservationId: string,
    lines: PlanLine[],
    client?: PoolClient,
  ): Promise<boolean> {
    if (!client) return this.db.transaction((c) => this.tryMoveHolds(reservationId, lines, c));
    const held = await client.query(
      `SELECT sku, node_id, sum(qty)::int AS qty FROM reservation_lines WHERE reservation_id = $1 GROUP BY sku, node_id`,
      [reservationId],
    );
    const delta = new Map<string, { sku: string; nodeId: string; d: number }>();
    const add = (sku: string, nodeId: string, d: number) => {
      const k = `${sku}\u0000${nodeId}`;
      const e = delta.get(k) ?? { sku, nodeId, d: 0 };
      e.d += d;
      delta.set(k, e);
    };
    for (const h of held.rows) add(h.sku, h.node_id, -h.qty);
    for (const l of lines) add(l.sku, l.nodeId, l.qty);
    const changes = [...delta.values()]
      .filter((e) => e.d !== 0)
      .sort((a, b) => a.sku.localeCompare(b.sku) || a.nodeId.localeCompare(b.nodeId));
    if (changes.length === 0) return true;

    await client.query('SAVEPOINT move_holds');
    for (const ch of changes) {
      if (ch.d > 0) {
        const res = await client.query(
          `UPDATE inventory SET reserved = reserved + $1
           WHERE sku = $2 AND node_id = $3 AND on_hand - reserved - safety_stock >= $1`,
          [ch.d, ch.sku, ch.nodeId],
        );
        if (res.rowCount !== 1) {
          await client.query('ROLLBACK TO SAVEPOINT move_holds');
          return false;
        }
      } else {
        await client.query(
          `UPDATE inventory SET reserved = reserved + $1 WHERE sku = $2 AND node_id = $3`,
          [ch.d, ch.sku, ch.nodeId],
        );
      }
    }
    await client.query(`DELETE FROM reservation_lines WHERE reservation_id = $1`, [reservationId]);
    await client.query(
      `INSERT INTO reservation_lines (reservation_id, sku, node_id, qty)
       SELECT $1, sku, node_id, sum(qty) FROM unnest($2::text[], $3::text[], $4::int[]) AS t(sku, node_id, qty)
       GROUP BY sku, node_id`,
      [reservationId, lines.map((l) => l.sku), lines.map((l) => l.nodeId), lines.map((l) => l.qty)],
    );
    await appendLedger(
      client,
      changes.map((ch) => ({
        sku: ch.sku,
        nodeId: ch.nodeId,
        type: 'MOVE',
        qty: ch.d,
        referenceId: reservationId,
      })),
    );
    return true;
  }

  /** Stores the chosen lines and the run record with its explanation (FR-10). */
  async save(q: Queryable, orderId: string, result: AllocationResult): Promise<void> {
    await q.query(
      `INSERT INTO allocations (order_id, sku, node_id, qty, distance_km)
       SELECT $1, sku, node_id, sum(qty), max(km)
       FROM unnest($2::text[], $3::text[], $4::int[], $5::float8[]) AS t(sku, node_id, qty, km)
       GROUP BY sku, node_id`,
      [
        orderId,
        result.lines.map((l) => l.sku),
        result.lines.map((l) => l.nodeId),
        result.lines.map((l) => l.qty),
        result.lines.map((l) => l.distanceKm),
      ],
    );
    await q.query(
      `INSERT INTO allocation_runs (order_id, algorithm, optimal, explored, duration_ms, explanation)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        orderId,
        result.algorithm,
        result.optimal,
        result.nodesExplored,
        Math.ceil(result.durationMs),
        JSON.stringify({
          shipments: result.shipments,
          totalDistanceKm: Number(result.totalDistanceKm.toFixed(3)),
          selected: result.selected,
          rejected: result.rejected,
          durationMs: result.durationMs,
        }),
      ],
    );
  }

  /** GET /orders/{id}/allocation: the latest run and its reasons. */
  async explanation(orderId: string) {
    const { rows } = await this.db.pool.query(
      `SELECT algorithm, optimal, explored, explanation FROM allocation_runs WHERE order_id = $1 ORDER BY id DESC LIMIT 1`,
      [orderId],
    );
    if (rows.length === 0) return null;
    const e = rows[0].explanation;
    // Where things are, so the dashboard can draw the plans: the customer and every node named
    // in the chosen or rejected plans, with its real distance to the customer.
    const customer = await this.db.pool.query(
      `SELECT r.lat, r.lng FROM orders o JOIN reservations r ON r.id = o.reservation_id WHERE o.id = $1`,
      [orderId],
    );
    const ids = [
      ...new Set([
        ...(e.selected ?? []).map((s: { node: string }) => s.node),
        ...(e.rejected ?? []).flatMap((r: { nodes: string[] }) => r.nodes),
      ]),
    ];
    const nodes = await this.db.pool.query(
      `SELECT id, type, lat, lng FROM nodes WHERE id = ANY($1::text[])`,
      [ids],
    );
    const c = customer.rows[0];
    return {
      customer: c ? { lat: c.lat, lng: c.lng } : null,
      nodes: nodes.rows.map((n) => ({
        id: n.id,
        type: n.type,
        lat: n.lat,
        lng: n.lng,
        distanceKm: c ? Number(haversineKm(c.lat, c.lng, n.lat, n.lng).toFixed(3)) : null,
      })),
      algorithm: rows[0].algorithm,
      optimal: rows[0].optimal,
      shipments: e.shipments,
      totalDistanceKm: e.totalDistanceKm,
      selected: e.selected,
      rejected: e.rejected,
      nodesExplored: rows[0].explored,
      durationMs: e.durationMs,
    };
  }
}
