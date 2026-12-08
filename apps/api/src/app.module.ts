import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ApiExceptionFilter } from './common/api-exception.filter';
import { CorrelationMiddleware } from './common/correlation.middleware';
import { DatabaseModule } from './common/database.module';
import { InventoryModule } from './inventory/inventory.module';
import { ObservabilityModule } from './observability/observability.module';
import { ReservationModule } from './reservation/reservation.module';
import { WorkersModule } from './workers/workers.module';

@Module({
  imports: [DatabaseModule, ObservabilityModule, InventoryModule, ReservationModule, WorkersModule],
  providers: [{ provide: APP_FILTER, useClass: ApiExceptionFilter }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(CorrelationMiddleware).forRoutes({ path: '*path', method: RequestMethod.ALL });
  }
}
