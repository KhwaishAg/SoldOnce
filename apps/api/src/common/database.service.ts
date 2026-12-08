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
      // Set when the connection can no longer be trusted, so release() destroys it instead of
      // handing it to the next request.
      let broken: Error | undefined;
      // A connection can fail while we hold it (database restart, killed backend). Without a
      // listener that 'error' event would crash the process.
      const onError = (err: Error) => {
        broken ??= err;
        this.logger.error(`database connection failed during a transaction: ${err.message}`);
      };
      client.on('error', onError);
      try {
        await client.query('BEGIN');
        const result = await work(client);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackErr) {
          broken = rollbackErr as Error;
        }
        const deadlock = (err as { code?: string }).code === DEADLOCK_DETECTED;
        if (!deadlock || attempt >= MAX_DEADLOCK_RETRIES) throw err;
        this.logger.warn(`deadlock detected, retrying (attempt ${attempt + 1})`);
      } finally {
        // A healthy client goes back to the pool without our listener. A broken one keeps it,
        // because its socket can still report errors after release() has destroyed it.
        if (!broken) client.off('error', onError);
        client.release(broken);
      }
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
