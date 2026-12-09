import { Module } from '@nestjs/common';
import { DashboardController } from './dashboard.controller';
import { HealthController } from './health.controller';
import { HistoryController } from './history.controller';
import { MetricsController } from './metrics.controller';
import { ReadyController } from './ready.controller';

@Module({
  controllers: [
    HealthController,
    ReadyController,
    MetricsController,
    DashboardController,
    HistoryController,
  ],
})
export class ObservabilityModule {}
