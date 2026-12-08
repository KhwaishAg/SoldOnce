import { Injectable } from '@nestjs/common';
import { metrics } from '../observability/metrics';
import type { IncomingHttpHeaders } from 'node:http';
import { PoolClient } from 'pg';
import { ApiError } from '../common/api-error';
import { loadConfig } from '../common/config';
import { DatabaseService } from '../common/database.service';
import { requestHash } from './canonical';
import { Deferred } from './deferred';
import {
  claimKey,
  completeRecord,
  findRecord,
  RecordKey,
  setResource,
} from './idempotency.repository';

const LOCK_NOT_AVAILABLE = '55P03';
const POLL_START_MS = 50;
const POLL_MAX_MS = 400;
const MAX_KEY_LENGTH = 255;
const MAX_CLIENT_ID_LENGTH = 64;

export interface IdempotentCall {
  headers: IncomingHttpHeaders;
  /** Route template, for example `POST /api/v1/reservations/{id}/release`. */
  route: string;
  /** Everything that defines the request (body and path parameters). It is hashed. */
  request: unknown;
  successStatus: number;
  correlationId: string;
}

export interface IdempotentResult {
  status: number;
  body: unknown;
  replayed: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * FR-4 as a reusable component. `run` is for short writes: the key and the effect commit in one
 * transaction, so a crash leaves both or neither. Checkout (a long saga) uses `claim`, `complete`
 * and `resolveExisting` directly, committing the key as IN_PROGRESS first.
 */
@Injectable()
export class IdempotencyService {
  private readonly config = loadConfig();
  /** Duplicates inside this replica wait here, in memory, instead of holding a pool connection. */
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(private readonly db: DatabaseService) {}

  /** Reads and checks the Idempotency-Key and X-Client-Id headers. */
  identify(headers: IncomingHttpHeaders, route: string): RecordKey {
    const key = headers['idempotency-key'];
    if (typeof key !== 'string' || key.trim().length === 0) {
      throw new ApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'the Idempotency-Key header is required');
    }
    if (key.length > MAX_KEY_LENGTH) {
      throw ApiError.invalid(`Idempotency-Key must be at most ${MAX_KEY_LENGTH} characters`);
    }
    const client = headers['x-client-id'];
    if (
      client !== undefined &&
      (typeof client !== 'string' || client.length < 1 || client.length > MAX_CLIENT_ID_LENGTH)
    ) {
      throw ApiError.invalid(`X-Client-Id must be 1 to ${MAX_CLIENT_ID_LENGTH} characters`);
    }
    return { clientId: client ?? 'anonymous', route, key };
  }

  /**
   * Runs `work` once per key. A replay returns the stored status and body. A business error
   * (an ApiError such as OUT_OF_STOCK) is stored under the key too, with the effect rolled back.
   * Any other error rolls everything back, key included, so the client can safely retry.
   */
  async run<T>(
    call: IdempotentCall,
    work: (client: PoolClient) => Promise<T>,
  ): Promise<IdempotentResult> {
    const rk = this.identify(call.headers, call.route);
    const hash = requestHash(call.request);
    const flightKey = `${rk.clientId}\u0000${rk.route}\u0000${rk.key}`;
    const deadline = Date.now() + this.config.idempotencyWaitMs;

    // A duplicate that reaches the same replica while the first is running waits here.
    for (let flight = this.inFlight.get(flightKey); flight; flight = this.inFlight.get(flightKey)) {
      const left = deadline - Date.now();
      if (left <= 0) throw this.inProgress();
      await Promise.race([flight, sleep(left)]);
    }

    const attempt = this.execute(call, rk, hash, work, deadline);
    const guarded = attempt.catch(() => undefined);
    this.inFlight.set(flightKey, guarded);
    try {
      return await attempt;
    } finally {
      if (this.inFlight.get(flightKey) === guarded) this.inFlight.delete(flightKey);
    }
  }

  private async execute<T>(
    call: IdempotentCall,
    rk: RecordKey,
    hash: string,
    work: (client: PoolClient) => Promise<T>,
    deadline: number,
  ): Promise<IdempotentResult> {
    for (let tries = 0; tries < 3; tries++) {
      let outcome: IdempotentResult | Deferred | 'exists';
      try {
        outcome = await this.db.transaction(async (client) => {
          await client.query(
            `SET LOCAL lock_timeout = ${Math.floor(this.config.idempotencyLockTimeoutMs)}`,
          );
          const claimed = await claimKey(client, rk, hash);
          // The timeout is for waiting on a duplicate's key only. The effect itself may take longer.
          await client.query('SET LOCAL lock_timeout = 0');
          if (!claimed) return 'exists';

          await client.query('SAVEPOINT effect');
          let status = call.successStatus;
          let body: unknown;
          try {
            body = await work(client);
            if (body instanceof Deferred) {
              // A long request: commit the key as IN_PROGRESS, linked to what it created.
              await setResource(client, rk, body.resourceId);
              return body;
            }
          } catch (err) {
            if (!(err instanceof ApiError)) throw err;
            await client.query('ROLLBACK TO SAVEPOINT effect');
            status = err.status;
            body = {
              error: { code: err.code, message: err.message, correlationId: call.correlationId },
            };
          }
          await completeRecord(client, rk, status, body, resourceIdOf(body));
          return { status, body, replayed: false };
        });
      } catch (err) {
        if ((err as { code?: string }).code === LOCK_NOT_AVAILABLE) throw this.inProgress();
        throw err;
      }
      if (outcome instanceof Deferred) return outcome.finish(); // runs after the key committed
      if (outcome !== 'exists') return outcome;

      const existing = await this.resolveExisting(rk, hash, deadline);
      if (existing) return existing;
      // the record vanished (its transaction rolled back): try to claim it again
    }
    throw this.inProgress();
  }

  /**
   * The key already exists. Same request: return the stored response, or poll while it is still
   * IN_PROGRESS (a checkout). Polling takes one short query at a time and holds no connection
   * between polls. A different request under the same key is refused with 422.
   */
  async resolveExisting(
    rk: RecordKey,
    hash: string,
    deadline: number,
  ): Promise<IdempotentResult | null> {
    let delay = POLL_START_MS;
    for (;;) {
      const rec = await findRecord(this.db.pool, rk);
      if (!rec) return null;
      if (rec.requestHash !== hash) {
        throw new ApiError(
          422,
          'IDEMPOTENCY_KEY_REUSED',
          'this Idempotency-Key was used with a different request',
        );
      }
      if (rec.status === 'COMPLETED') {
        metrics.inc('soldonce_idempotency_replays_total');
        return { status: rec.responseCode as number, body: rec.responseBody, replayed: true };
      }
      if (Date.now() + delay > deadline) throw this.inProgress();
      await sleep(delay);
      delay = Math.min(delay * 2, POLL_MAX_MS);
    }
  }

  private inProgress(): ApiError {
    return new ApiError(
      409,
      'REQUEST_IN_PROGRESS',
      'the first request with this key is still running',
      {
        'Retry-After': '1',
      },
    );
  }
}

function resourceIdOf(body: unknown): string | null {
  if (typeof body === 'object' && body !== null) {
    const id =
      (body as Record<string, unknown>).reservationId ?? (body as Record<string, unknown>).orderId;
    if (typeof id === 'string') return id;
  }
  return null;
}
