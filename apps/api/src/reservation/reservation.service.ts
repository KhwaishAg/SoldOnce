import { randomUUID } from 'node:crypto';
import { metrics } from '../observability/metrics';
import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { ApiError } from '../common/api-error';
import { loadConfig } from '../common/config';
import { DatabaseService } from '../common/database.service';
import { findCandidates, lockCandidates } from '../inventory/inventory.repository';
import { InventoryService } from '../inventory/inventory.service';
import { CreateReservationInput, isUuid } from './reservation.dto';
import { planHolds } from './planner';
import {
  claimHeld,
  findLines,
  findReservation,
  insertLines,
  insertReservation,
  skusThatExist,
} from './reservation.repository';

/** Optimistic attempts before the final, locked one. */
const OPTIMISTIC_ATTEMPTS = 3;

export interface ReservationView {
  reservationId: string;
  customerId: string;
  status: string;
  expiresAt: string;
  items: Array<{ sku: string; quantity: number }>;
  holds: Array<{ sku: string; nodeId: string; quantity: number }>;
}

/**
 * The write methods (`createIn`, `releaseIn`) run inside a transaction they are given, so the
 * idempotency key can commit in the same transaction as the effect.
 */
@Injectable()
export class ReservationService {
  private readonly ttlSeconds = loadConfig().reservationTtlSeconds;
  private readonly hotSkuQueue = loadConfig().hotSkuQueue;

  constructor(
    private readonly db: DatabaseService,
    private readonly inventory: InventoryService,
  ) {}

  /**
   * FR-2. Everything is held or nothing is: a failed attempt rolls back to a savepoint and
   * re-plans. After three lost races the last attempt locks the stock rows first.
   */
  async createIn(client: PoolClient, input: CreateReservationInput) {
    const known = await skusThatExist(
      client,
      input.items.map((i) => i.sku),
    );
    const missing = input.items.find((i) => !known.has(i.sku));
    if (missing) throw ApiError.notFound('SKU_NOT_FOUND', `unknown sku ${missing.sku}`);

    const id = randomUUID();
    const skus = input.items.map((i) => i.sku);
    if (this.hotSkuQueue) {
      // A queue per SKU, shared by every replica: wait for our turn on each SKU (in SKU order,
      // so two carts can never wait on each other), then plan from stock nobody else is taking.
      // The lock is released when this transaction ends.
      for (const sku of [...skus].sort()) {
        await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`sku:${sku}`]);
      }
    }
    for (let attempt = 1; attempt <= OPTIMISTIC_ATTEMPTS + 1; attempt++) {
      const final = attempt > OPTIMISTIC_ATTEMPTS;
      await client.query('SAVEPOINT plan');
      // Optimistic attempts plan from an unlocked read. The final one locks the rows first, so
      // its plan cannot lose a race: if it finds no plan, the stock really is gone.
      const candidates = final
        ? await lockCandidates(client, skus)
        : await findCandidates(client, skus);
      const holds = planHolds(input.items, input.location, candidates);
      if (holds === null) break;
      if (await this.inventory.holdAll(client, holds, id)) {
        const expiresAt = await insertReservation(client, {
          id,
          customerId: input.customerId,
          lat: input.location.lat,
          lng: input.location.lng,
          ttlSeconds: this.ttlSeconds,
        });
        await insertLines(
          client,
          id,
          holds.map((h) => ({ sku: h.sku, nodeId: h.nodeId, qty: h.qty })),
        );
        metrics.inc('soldonce_reservations_total', { result: 'created' });
        return {
          reservationId: id,
          status: 'HELD',
          expiresAt: expiresAt.toISOString(),
          items: input.items.map((i) => ({ sku: i.sku, quantity: i.quantity })),
        };
      }
      if (final) throw new Error('a hold failed on rows this transaction had locked');
      // another request took stock between our read and our update: undo and look again
      await client.query('ROLLBACK TO SAVEPOINT plan');
    }
    metrics.inc('soldonce_reservations_total', { result: 'out_of_stock' });
    throw ApiError.conflict('OUT_OF_STOCK', 'not enough stock for every line');
  }

  async get(id: string): Promise<ReservationView> {
    const row = isUuid(id) ? await findReservation(this.db.pool, id) : null;
    if (!row) throw ApiError.notFound('RESERVATION_NOT_FOUND', `no reservation ${id}`);
    const lines = await findLines(this.db.pool, id);
    const perSku = new Map<string, number>();
    for (const l of lines) perSku.set(l.sku, (perSku.get(l.sku) ?? 0) + l.qty);
    return {
      reservationId: row.id,
      customerId: row.customerId,
      status: row.status,
      expiresAt: row.expiresAt.toISOString(),
      items: [...perSku].map(([sku, quantity]) => ({ sku, quantity })),
      holds: lines.map((l) => ({ sku: l.sku, nodeId: l.nodeId, quantity: l.qty })),
    };
  }

  /** Releases a HELD reservation once. The conditional status change is what makes it once. */
  async releaseIn(client: PoolClient, id: string) {
    if (!isUuid(id)) throw ApiError.notFound('RESERVATION_NOT_FOUND', `no reservation ${id}`);
    if (await claimHeld(client, id, 'RELEASED')) {
      const lines = await findLines(client, id);
      await this.inventory.releaseAll(
        client,
        lines.map((l) => ({ ...l, referenceId: id })),
      );
      return { reservationId: id, status: 'RELEASED' };
    }
    const row = await findReservation(client, id);
    if (!row) throw ApiError.notFound('RESERVATION_NOT_FOUND', `no reservation ${id}`);
    if (row.status === 'EXPIRED')
      throw ApiError.conflict('RESERVATION_EXPIRED', 'the reservation has expired');
    throw ApiError.conflict('RESERVATION_NOT_HELD', `the reservation is ${row.status}, not HELD`);
  }
}
