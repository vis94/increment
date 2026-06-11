import { Module } from '@nestjs/common';
import { DbModule } from './db/db.module';
import { HealthModule } from './modules/health/health.module';

// Root module. Feature modules (identity, catalog, ordering, settlement, fulfillment,
// notifications, discovery) are added here as the phases land — each maps 1:1 to a
// bounded context (docs/architecture.md §4) and may only depend on another module's
// public provider, never its internals (HR-2).
@Module({
  imports: [DbModule, HealthModule],
})
export class AppModule {}
