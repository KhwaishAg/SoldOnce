import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ApiExceptionFilter } from './common/api-exception.filter';
import { CorrelationMiddleware } from './common/correlation.middleware';
import { InFlightMiddleware } from './observability/in-flight.middleware';
import { CheckoutModule } from './checkout/checkout.module';
import { DatabaseModule } from './common/database.module';
import { IdempotencyModule } from './idempotency/idempotency.module';
import { InventoryModule } from './inventory/inventory.module';
import { ObservabilityModule } from './observability/observability.module';
import { ReservationModule } from './reservation/reservation.module';
import { WorkersModule } from './workers/workers.module';

@Module({
  imports: [
    DatabaseModule,
    IdempotencyModule,
    ObservabilityModule,
    InventoryModule,
    ReservationModule,
    WorkersModule,
    CheckoutModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: ApiExceptionFilter }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(CorrelationMiddleware, InFlightMiddleware)
      .forRoutes({ path: '*path', method: RequestMethod.ALL });
  }
}
