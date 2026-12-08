import { Body, Controller, Get, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { RequestWithId } from '../common/correlation.middleware';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { reply } from '../idempotency/reply';
import { parseCreateReservation } from './reservation.dto';
import { ReservationService } from './reservation.service';

@Controller('api/v1/reservations')
export class ReservationController {
  constructor(
    private readonly reservations: ReservationService,
    private readonly idempotency: IdempotencyService,
  ) {}

  @Post()
  async create(@Req() req: Request, @Res() res: Response, @Body() body: unknown) {
    this.idempotency.identify(req.headers, 'POST /api/v1/reservations'); // the key is checked first
    const input = parseCreateReservation(body);
    const result = await this.idempotency.run(
      {
        headers: req.headers,
        route: 'POST /api/v1/reservations',
        request: body,
        successStatus: 201,
        correlationId: (req as RequestWithId).correlationId,
      },
      (client) => this.reservations.createIn(client, input),
    );
    reply(res, result);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.reservations.get(id);
  }

  @Post(':id/release')
  async release(@Req() req: Request, @Res() res: Response, @Param('id') id: string) {
    const route = 'POST /api/v1/reservations/{id}/release';
    const result = await this.idempotency.run(
      {
        headers: req.headers,
        route,
        request: { id },
        successStatus: 200,
        correlationId: (req as RequestWithId).correlationId,
      },
      (client) => this.reservations.releaseIn(client, id),
    );
    reply(res, result);
  }
}
