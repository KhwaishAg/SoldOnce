import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { metrics } from './metrics';

/** Counts requests being served, for the peak in-flight figure the load report needs (NFR-7). */
@Injectable()
export class InFlightMiddleware implements NestMiddleware {
  use(_req: Request, res: Response, next: NextFunction) {
    metrics.requestStarted();
    let ended = false;
    const end = () => {
      if (!ended) metrics.requestEnded();
      ended = true;
    };
    res.on('finish', end);
    res.on('close', end);
    next();
  }
}
