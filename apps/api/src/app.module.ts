import { Module } from '@nestjs/common';
import { DatabaseModule } from './common/database.module';
import { ObservabilityModule } from './observability/observability.module';

@Module({ imports: [DatabaseModule, ObservabilityModule] })
export class AppModule {}
