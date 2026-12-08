import { Module } from '@nestjs/common';
import { HealthController } from './health.controller';
import { MetricsController } from './metrics.controller';
import { ReadyController } from './ready.controller';

@Module({ controllers: [HealthController, ReadyController, MetricsController] })
export class ObservabilityModule {}
