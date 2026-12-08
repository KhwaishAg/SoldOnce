import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from '../common/database.service';

@Controller()
export class ReadyController {
  constructor(private readonly db: DatabaseService) {}

  @Get('ready')
  async ready() {
    if (!(await this.db.ping())) {
      throw new ServiceUnavailableException({ status: 'unavailable', database: 'down' });
    }
    return { status: 'ready', database: 'up' };
  }
}
