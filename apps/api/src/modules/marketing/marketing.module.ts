import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { MarketingController } from './marketing.controller';
import { MarketingService } from './marketing.service';
import { MARKETING_PROVIDER } from './marketing-provider';

// Marketing context (§4): consent (HR-9), checkout demographics, and the conversion funnel —
// the can't-backfill capture layer activated in Phase 5. Reads catalog through CATALOG_PROVIDER
// (HR-2) to resolve an event's tenant. Binds MarketingService to MARKETING_PROVIDER so ordering
// records through the public write seam only (never marketing's tables directly).
@Module({
  imports: [CatalogModule],
  controllers: [MarketingController],
  providers: [MarketingService, { provide: MARKETING_PROVIDER, useExisting: MarketingService }],
  exports: [MarketingService, MARKETING_PROVIDER],
})
export class MarketingModule {}
