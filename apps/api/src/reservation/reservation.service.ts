import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { ApiError } from '../common/api-error';
import { loadConfig } from '../common/config';
import { DatabaseService } from '../common/database.service';
import { findCandidates } from '../inventory/inventory.repository';
import { InventoryService } from '../inventory/inventory.service';
import { CreateReservationInput, isUuid } from './reservation.dto';
import { Hold, planHolds } from './planner';
import {
  claimHeld,
  findLines,
  findReservation,
  insertLines,
  insertReservation,
  skusThatExist,
} from './reservation.repository';

const MAX_PLAN_ATTEMPTS = 3;

export interface ReservationView {
  reservationId: string;
  customerId: string;
  status: string;
  expiresAt: string;
  items: Array<{ sku: string; quantity: number }>;
  holds: Array<{ sku: string; nodeId: string; quantity: number }>;
}

@Injectable()
export class ReservationService {
  private readonly ttlSeconds = loadConfig().reservationTtlSeconds;

  constructor(
    private readonly db: DatabaseService,
    private readonly inventory: InventoryService,
  ) {}

  /** FR-2. Everything is held or nothing is: a failed attempt rolls back to a savepoint and re-plans. */
  async create(input: CreateReservationInput) {
    const known = await skusThatExist(
      this.db.pool,
      input.items.map((i) => i.sku),
    );
    const missing = input.items.find((i) => !known.has(i.sku));
    if (missing) throw ApiError.notFound('SKU_NOT_FOUND', `unknown sku ${missing.sku}`);

    const id = randomUUID();
    const expiresAt = await this.db.transaction(async (client) => {
      for (let attempt = 1; attempt <= MAX_PLAN_ATTEMPTS; attempt++) {
        await client.query('SAVEPOINT plan');
        const holds = await this.plan(client, input);
        if (holds === null) break; // not enough stock anywhere: no point retrying
        if (await this.inventory.holdAll(client, holds, id)) {
          const expires = await insertReservation(client, {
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
          return expires;
        }
        // another request took stock between our read and our update: undo and look again
        await client.query('ROLLBACK TO SAVEPOINT plan');
      }
      return null;
    });
    if (expiresAt === null)
      throw ApiError.conflict('OUT_OF_STOCK', 'not enough stock for every line');

    return {
      reservationId: id,
      status: 'HELD',
      expiresAt: expiresAt.toISOString(),
      items: input.items.map((i) => ({ sku: i.sku, quantity: i.quantity })),
    };
  }

  private async plan(client: PoolClient, input: CreateReservationInput): Promise<Hold[] | null> {
    const candidates = await findCandidates(
      client,
      input.items.map((i) => i.sku),
    );
    return planHolds(input.items, input.location, candidates);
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
  async release(id: string) {
    if (!isUuid(id)) throw ApiError.notFound('RESERVATION_NOT_FOUND', `no reservation ${id}`);
    await this.db.transaction(async (client) => {
      if (await claimHeld(client, id, 'RELEASED')) {
        const lines = await findLines(client, id);
        await this.inventory.releaseAll(
          client,
          lines.map((l) => ({ ...l, referenceId: id })),
        );
        return;
      }
      const row = await findReservation(client, id);
      if (!row) throw ApiError.notFound('RESERVATION_NOT_FOUND', `no reservation ${id}`);
      if (row.status === 'EXPIRED')
        throw ApiError.conflict('RESERVATION_EXPIRED', 'the reservation has expired');
      throw ApiError.conflict('RESERVATION_NOT_HELD', `the reservation is ${row.status}, not HELD`);
    });
    return { reservationId: id, status: 'RELEASED' };
  }
}
