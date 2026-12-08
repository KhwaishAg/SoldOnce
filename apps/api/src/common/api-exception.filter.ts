import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import type { Response } from 'express';
import { ApiError } from './api-error';
import type { RequestWithId } from './correlation.middleware';

/** Turns every error into the documented body: { error: { code, message, correlationId } }. */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Http');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<RequestWithId>();
    const res = ctx.getResponse<Response>();

    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = 'Unexpected error';
    if (exception instanceof ApiError) {
      ({ status, code, message } = exception);
      res.set(exception.headers);
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      code = status === 404 ? 'NOT_FOUND' : status === 400 ? 'INVALID_REQUEST' : 'HTTP_ERROR';
      message = exception.message;
    } else {
      this.logger.error(`[${req.correlationId}] ${(exception as Error)?.stack ?? exception}`);
    }
    res.status(status).json({ error: { code, message, correlationId: req.correlationId } });
  }
}
