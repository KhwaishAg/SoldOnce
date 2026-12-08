import { randomUUID } from 'node:crypto';
import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { runWithContext } from './request-context';

export type RequestWithId = Request & { correlationId: string };

/**
 * Gives every request a correlation id (the one nginx sent, or a new one) and runs the rest of
 * the request inside a context that the JSON logger reads.
 */
@Injectable()
export class CorrelationMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    const incoming = req.header('x-request-id');
    const id = incoming && incoming.length <= 128 ? incoming : randomUUID();
    (req as RequestWithId).correlationId = id;
    res.setHeader('X-Correlation-Id', id);
    runWithContext({ correlationId: id }, next);
  }
}
