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
  /** The saga worker (reconciliation and crash recovery). Off by default in tests. */
  recovery?: boolean;
  recoveryIntervalMs?: number;
  reconcileGraceSeconds?: number;
  reconcileMaxAttempts?: number;
  hotSkuQueue?: boolean;
}

/** Environment for an API instance, in-process or as a child process. */
export function appEnv(databaseUrl: string, opts: AppOptions = {}): Record<string, string> {
  return {
    DATABASE_URL: databaseUrl,
    REPLICA_ID: opts.replicaId ?? 'R1',
    RESERVATION_TTL_SECONDS: String(opts.ttlSeconds ?? 300),
    SWEEPER_ENABLED: String(opts.sweeper ?? false),
    SWEEP_INTERVAL_MS: String(opts.sweepIntervalMs ?? 200),
    IDEMPOTENCY_WAIT_MS: String(opts.idempotencyWaitMs ?? 10000),
    IDEMPOTENCY_LOCK_TIMEOUT_MS: String(opts.idempotencyLockTimeoutMs ?? 10000),
    PAYMENT_URL: opts.paymentUrl ?? 'http://127.0.0.1:9',
    PAYMENT_TIMEOUT_MS: String(opts.paymentTimeoutMs ?? 800),
    SAGA_LEASE_SECONDS: String(opts.leaseSeconds ?? 30),
    RECOVERY_ENABLED: String(opts.recovery ?? false),
    RECOVERY_INTERVAL_MS: String(opts.recoveryIntervalMs ?? 200),
    RECONCILE_GRACE_SECONDS: String(opts.reconcileGraceSeconds ?? 1),
    RECONCILE_BASE_DELAY_MS: '100',
    RECONCILE_MAX_DELAY_MS: '500',
    RECONCILE_MAX_ATTEMPTS: String(opts.reconcileMaxAttempts ?? 3),
    TEST_MODE: 'true',
    HOT_SKU_QUEUE: String(opts.hotSkuQueue ?? false),
  };
}

/**
 * Starts one API instance against `databaseUrl`. Services read their settings while the module
 * compiles, so each call can be given its own replica id and timings.
 */
export async function createApp(
  databaseUrl: string,
  opts: AppOptions = {},
): Promise<INestApplication> {
  Object.assign(process.env, appEnv(databaseUrl, opts));
  delete process.env.CRASH_AT; // crash points only ever run in a child process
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
