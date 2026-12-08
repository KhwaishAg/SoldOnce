import { Body, Controller, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { RequestWithId } from '../common/correlation.middleware';
import { reply } from '../idempotency/reply';
import { CheckoutService } from './checkout.service';

@Controller('api/v1/checkout')
export class CheckoutController {
  constructor(private readonly checkout: CheckoutService) {}

  @Post()
  async run(@Req() req: Request, @Res() res: Response, @Body() body: unknown) {
    reply(
      res,
      await this.checkout.checkout(req.headers, body, (req as RequestWithId).correlationId),
    );
  }
}
