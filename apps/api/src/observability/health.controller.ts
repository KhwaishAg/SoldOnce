import { Controller, Get } from '@nestjs/common';
import { loadConfig } from '../common/config';

@Controller()
export class HealthController {
  private readonly replicaId = loadConfig().replicaId;

  @Get('health')
  health() {
    return { status: 'ok', replica: this.replicaId };
  }
}
