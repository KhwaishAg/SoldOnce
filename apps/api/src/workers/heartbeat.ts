import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { loadConfig } from '../common/config';
import { DatabaseService } from '../common/database.service';

const INTERVAL_MS = 2000;

/** Writes this replica's heartbeat row every 2 s, using the database clock. */
@Injectable()
export class Heartbeat implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(Heartbeat.name);
  private readonly replica = loadConfig().replicaId;
  private timer?: NodeJS.Timeout;

  constructor(private readonly db: DatabaseService) {}

  onApplicationBootstrap() {
    void this.beat(true);
    this.timer = setInterval(() => void this.beat(false), INTERVAL_MS);
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async beat(starting: boolean): Promise<void> {
    try {
      await this.db.pool.query(
        `INSERT INTO replica_heartbeats (replica, started_at, last_seen)
         VALUES ($1, clock_timestamp(), clock_timestamp())
         ON CONFLICT (replica) DO UPDATE
           SET last_seen = clock_timestamp(),
               started_at = CASE WHEN $2 THEN clock_timestamp() ELSE replica_heartbeats.started_at END`,
        [this.replica, starting],
      );
    } catch (err) {
      this.logger.warn(`heartbeat failed: ${(err as Error).message}`);
    }
  }
}
