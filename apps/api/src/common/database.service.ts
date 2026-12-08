import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { loadConfig } from './config';

/** A pool or a client inside a transaction: both can run a query. */
export type Queryable = Pick<Pool | PoolClient, 'query'>;

const DEADLOCK_DETECTED = '40P01';
const MAX_DEADLOCK_RETRIES = 2;

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  readonly pool = new Pool({
    connectionString: loadConfig().databaseUrl,
    max: 20,
    connectionTimeoutMillis: 10000,
  });
  private readonly logger = new Logger(DatabaseService.name);

  constructor() {
    // An idle client can fail when the database restarts. Without a handler this would crash the process.
    this.pool.on('error', (err) => this.logger.error(`idle database client error: ${err.message}`));
  }

  async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Runs `work` in one transaction. A deadlock is retried a bounded number of times, because
   * the database has already rolled that attempt back. `work` must therefore be safe to run again.
   */
  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        const deadlock = (err as { code?: string }).code === DEADLOCK_DETECTED;
        if (!deadlock || attempt >= MAX_DEADLOCK_RETRIES) throw err;
        this.logger.warn(`deadlock detected, retrying (attempt ${attempt + 1})`);
      } finally {
        client.release();
      }
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
