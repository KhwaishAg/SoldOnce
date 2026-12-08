import type { IdempotentResult } from './idempotency.service';

/**
 * Returned by the work of a long request (checkout). The key is committed as IN_PROGRESS with
 * `resourceId` set, and `finish` runs after that commit. Whoever reaches a response point later
 * (the request itself or a recovery worker) stores the response under the key.
 */
export class Deferred {
  constructor(
    readonly resourceId: string,
    readonly finish: () => Promise<IdempotentResult>,
  ) {}
}
