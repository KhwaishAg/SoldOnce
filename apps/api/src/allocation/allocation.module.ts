import { Module } from '@nestjs/common';
import { AllocationStore } from './allocation.store';

@Module({ providers: [AllocationStore], exports: [AllocationStore] })
export class AllocationModule {}
