import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { parseCreateReservation } from './reservation.dto';
import { ReservationService } from './reservation.service';

@Controller('api/v1/reservations')
export class ReservationController {
  constructor(private readonly reservations: ReservationService) {}

  @Post()
  create(@Body() body: unknown) {
    return this.reservations.create(parseCreateReservation(body));
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.reservations.get(id);
  }

  @Post(':id/release')
  @HttpCode(200)
  release(@Param('id') id: string) {
    return this.reservations.release(id);
  }
}
