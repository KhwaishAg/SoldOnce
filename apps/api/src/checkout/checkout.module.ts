import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { PaymentClient } from '../payment/payment.client';
import { ReservationModule } from '../reservation/reservation.module';
import { CheckoutController } from './checkout.controller';
import { CheckoutService } from './checkout.service';
import { OrdersController } from './orders.controller';
import { SagaRunner } from './saga.runner';

@Module({
  imports: [InventoryModule, ReservationModule],
  controllers: [CheckoutController, OrdersController],
  providers: [CheckoutService, SagaRunner, PaymentClient],
  exports: [SagaRunner, PaymentClient],
})
export class CheckoutModule {}
