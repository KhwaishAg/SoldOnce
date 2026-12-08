import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

export interface AppOptions {
  replicaId?: string;
  ttlSeconds?: number;
  sweeper?: boolean;
  sweepIntervalMs?: number;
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
  const { AppModule } = await import('../../src/app.module');
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  app.enableShutdownHooks();
  await app.init();
  return app;
}

export const http = (app: INestApplication) => request(app.getHttpServer());

export const customer = { lat: 0, lng: 0 };

export function reserve(
  app: INestApplication,
  items: Array<{ sku: string; quantity: number }>,
  id = 'C-1',
) {
  return http(app).post('/api/v1/reservations').send({ customerId: id, location: customer, items });
}
