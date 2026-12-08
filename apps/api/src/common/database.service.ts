import { Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';
import { loadConfig } from './config';

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  readonly pool = new Pool({
    connectionString: loadConfig().databaseUrl,
    max: 20,
    connectionTimeoutMillis: 2000,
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

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
