import { Body, Controller, Get, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { RequestWithId } from '../common/correlation.middleware';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { reply } from '../idempotency/reply';
import { parseAdjustment, parseInventoryQuery } from './inventory.dto';
import { InventoryService } from './inventory.service';

@Controller('api/v1/inventory')
export class InventoryController {
  constructor(
    private readonly inventory: InventoryService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Get()
  list(@Query() query: Record<string, unknown>) {
    return this.inventory.list(parseInventoryQuery(query));
  }

  @Post('adjustments')
  async adjust(@Req() req: Request, @Res() res: Response, @Body() body: unknown) {
    const route = 'POST /api/v1/inventory/adjustments';
    this.idempotency.identify(req.headers, route); // the key is checked first
    const input = parseAdjustment(body);
    const result = await this.idempotency.run(
      {
        headers: req.headers,
        route,
        request: body,
        successStatus: 201,
        correlationId: (req as RequestWithId).correlationId,
      },
      (client) => this.inventory.adjustIn(client, input),
    );
    reply(res, result);
  }
}
