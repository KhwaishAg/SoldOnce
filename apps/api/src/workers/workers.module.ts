import { Module } from '@nestjs/common';
import { InventoryModule } from '../inventory/inventory.module';
import { ExpirySweeper } from './expiry-sweeper';

@Module({ imports: [InventoryModule], providers: [ExpirySweeper], exports: [ExpirySweeper] })
export class WorkersModule {}
