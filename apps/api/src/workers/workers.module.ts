import { Module } from '@nestjs/common';
import { CheckoutModule } from '../checkout/checkout.module';
import { InventoryModule } from '../inventory/inventory.module';
import { ExpirySweeper } from './expiry-sweeper';
import { SagaWorker } from './saga-worker';

@Module({
  imports: [InventoryModule, CheckoutModule],
  providers: [ExpirySweeper, SagaWorker],
  exports: [ExpirySweeper, SagaWorker],
})
export class WorkersModule {}
