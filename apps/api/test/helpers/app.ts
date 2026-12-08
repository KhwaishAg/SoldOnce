import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';

export interface AppOptions {
  replicaId?: string;
  ttlSeconds?: number;
  sweeper?: boolean;
  sweepIntervalMs?: number;
  idempotencyWaitMs?: number;
  idempotencyLockTimeoutMs?: number;
  paymentUrl?: string;
  paymentTimeoutMs?: number;
  leaseSeconds?: number;
}

/**
 * Starts one API instance against `databaseUrl`. Services read their settings while the module
 * compiles, so each call can be given its own replica id and timings.
 */
export async function createApp(
  databaseUrl: string,
  opts: AppOptions = {},
): Promise<INestApplication> {
  process.env.DATABASE_URL = databaseUrl;
  process.env.REPLICA_ID = opts.replicaId ?? 'R1';
  process.env.RESERVATION_TTL_SECONDS = String(opts.ttlSeconds ?? 300);
  process.env.SWEEPER_ENABLED = String(opts.sweeper ?? false);
  process.env.SWEEP_INTERVAL_MS = String(opts.sweepIntervalMs ?? 200);
  process.env.IDEMPOTENCY_WAIT_MS = String(opts.idempotencyWaitMs ?? 10000);
  process.env.IDEMPOTENCY_LOCK_TIMEOUT_MS = String(opts.idempotencyLockTimeoutMs ?? 10000);
  process.env.PAYMENT_URL = opts.paymentUrl ?? 'http://127.0.0.1:9';
  process.env.PAYMENT_TIMEOUT_MS = String(opts.paymentTimeoutMs ?? 800);
  process.env.SAGA_LEASE_SECONDS = String(opts.leaseSeconds ?? 30);
  const { AppModule } = await import('../../src/app.module');
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  app.enableShutdownHooks();
  await app.init();
  return app;
}

export const http = (app: INestApplication) => request(app.getHttpServer());

export const customer = { lat: 0, lng: 0 };

/** A POST with a fresh Idempotency-Key, which every write needs. */
export function post(app: INestApplication, path: string, key: string = randomUUID()) {
  return http(app).post(path).set('Idempotency-Key', key);
}

export function reserve(
  app: INestApplication,
  items: Array<{ sku: string; quantity: number }>,
  id = 'C-1',
  key: string = randomUUID(),
) {
  return post(app, '/api/v1/reservations', key).send({ customerId: id, location: customer, items });
}
