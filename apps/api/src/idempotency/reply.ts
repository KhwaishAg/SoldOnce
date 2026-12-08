import type { Response } from 'express';
import { IdempotentResult } from './idempotency.service';

/** Sends a stored or fresh result exactly as it was first answered. */
export function reply(res: Response, result: IdempotentResult): void {
  if (result.replayed) res.setHeader('Idempotency-Replayed', 'true');
  res.status(result.status).json(result.body);
}
