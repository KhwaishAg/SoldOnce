import { randomUUID } from 'node:crypto';
import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

export type RequestWithId = Request & { correlationId: string };

/** Gives every request a correlation id: the one nginx sent, or a new one. */
@Injectable()
export class CorrelationMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    const incoming = req.header('x-request-id');
    const id = incoming && incoming.length <= 128 ? incoming : randomUUID();
    (req as RequestWithId).correlationId = id;
    res.setHeader('X-Correlation-Id', id);
    next();
  }
}
