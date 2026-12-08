import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { parseAdjustment, parseInventoryQuery } from './inventory.dto';
import { InventoryService } from './inventory.service';

@Controller('api/v1/inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get()
  list(@Query() query: Record<string, unknown>) {
    return this.inventory.list(parseInventoryQuery(query));
  }

  @Post('adjustments')
  adjust(@Body() body: unknown) {
    return this.inventory.adjust(parseAdjustment(body));
  }
}
